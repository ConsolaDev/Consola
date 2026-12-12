import * as fs from 'node:fs';
import type { Session, Workspace } from '../../shared/workspace';
import { anySweepRuleOn, describeTrigger } from '../../shared/worktreeCleanup';
import type {
  Blocker,
  CleanupEntry,
  CleanupPreview,
  CleanupReport,
  RemovedWorktree,
  SessionDeleteOutcome,
  SessionDeletePreview,
  TreeVerdict,
  WorktreeCleanupRules,
} from '../../shared/worktreeCleanup';
import type { MachineWorktrees } from '../machineHost/machineHostClient';
import type { GitProviderDriver } from '../providers/GitProviderDriver';
import type { WorktreeInspection } from '../WorktreeService';
import { FactGatherer } from './FactGatherer';
import type { FactSources, GatherOptions, ResolvedPullRequest } from './FactGatherer';
import type { PathLock } from './PathLock';
import {
  canonicalPath,
  findOrphans,
  folderChangedAt,
  HOST_SILENT,
  hostClaim,
  namedTrees,
  ORPHAN_MIN_AGE_MS,
  ORPHAN_REASON,
  workspacesOfRepository,
} from './orphans';
import { judge, userBlockers } from './policy';
import type { JudgeRequest, TreeFacts } from './policy';
import type { ProcessSnapshot } from './ProcessCwdIndex';
import { passes } from './RemovalsWanted';
import type { RemovalsWanted } from './RemovalsWanted';
import { judgeLookup, PullRequestResolver, toFact } from './PullRequestResolver';
import { indexTrees, treesOfSession, withRunOwnedTrees } from './TreeIndex';
import type { TreeUser } from './TreeIndex';
import { WorktreeExecutor } from './WorktreeExecutor';
import type { Execution, ExecutorDeps } from './WorktreeExecutor';

export interface WorktreeCleanupDeps extends Omit<FactSources, 'lock' | 'worktrees'> {
  lock: Pick<PathLock, 'run' | 'recentlyPrepared'>;
  worktrees: FactSources['worktrees'] &
    ExecutorDeps['worktrees'] & {
      isManagedPath(dir: string): boolean;
      /** Every one of Consola's own worktrees on disk, less runs' own checkouts. */
      managedFolders(): string[];
      /** The clone a linked worktree belongs to, or null. */
      mainRepoOf(dir: string): Promise<string | null>;
    };
  /**
   * The worktrees the machine host's threads name and the folders it is preparing, or null when
   * it did not answer (`ConversationService.hostWorktrees`). An orphan is found only on its
   * answer; absent, there are none.
   */
  hostWorktrees?(): Promise<MachineWorktrees | null>;
  /**
   * Settles once the session's conversation is closed on the machine host, as stopping it asked
   * (`ConversationService.whenClosed`); at once for one not closing. A delete waits for it, so
   * the folder is checked after the conversation's CLI was told to go.
   */
  conversationClosed?(sessionId: string): Promise<void>;
  /**
   * The worktrees a delete wanted gone that a passing guard kept (`RemovalsWanted`): the sweep
   * tries each again. Absent, a kept worktree stays until the person removes it.
   */
  removalsWanted?: Pick<RemovalsWanted, 'list' | 'add' | 'drop' | 'has' | 'size'>;
  /** A delete just wanted a worktree gone that a passing guard kept: sweep again soon. */
  onRemovalWanted?(): void;
  stop(session: Pick<Session, 'id' | 'instanceId'>): void;
  recordRemoved(entries: Array<{ sessionId: string; removed: RemovedWorktree }>): void;
  clearRemoved(worktreePath: string): void;
  recordRunCheckoutRemoved?: ExecutorDeps['recordRunCheckoutRemoved'];
  removed?: ExecutorDeps['removed'];
  /** What the "pull request finished" rule asks the provider with. Absent: the rule never applies. */
  pullRequests?: {
    driverFor(workspace: Workspace): GitProviderDriver | null;
    composeEnv(workspace: Workspace): Promise<NodeJS.ProcessEnv>;
  };
  now(): number;
  sleep?(ms: number): Promise<void>;
}

export interface Evaluation {
  verdict: TreeVerdict;
  facts: TreeFacts;
  inspection: WorktreeInspection | null;
}

export interface SweepOptions {
  /** Only worktrees some session of this workspace uses. */
  workspaceId?: string;
  /** Judge by these rules instead of the stored ones (what turning one on would do). */
  rulesFor?(workspace: Workspace): WorktreeCleanupRules | null;
  /**
   * A preview the person asked for: list the worktrees no session names too (`leftover`), those
   * a delete wanted gone and the orphans Clean up now would remove once confirmed. Never in a
   * preview of rules being turned on, which only says what the rules would do.
   */
  leftovers?: boolean;
  /**
   * Clean up now: the orphans the person confirmed, by folder, which it removes with every guard
   * still applying. No other orphan goes, and none goes in the sweep that runs on its own.
   */
  orphans?: ReadonlySet<string>;
  /** Ask the provider again even when its answer is still fresh. */
  refreshPullRequests?: boolean;
}

/** How long a pull request's answer counts as fresh. */
export const PULL_REQUEST_FRESH_MS = 15 * 60_000;
/** How long a local sweep may lean on an older answer before treating it as unknown. */
const PULL_REQUEST_STALE_MS = 35 * 60_000;

/** One tree judged for a sweep or a preview, and how it would be removed. */
interface Evaluated {
  tree: string;
  users: TreeUser[];
  verdict: TreeVerdict;
  pullRequests: Map<string, ResolvedPullRequest>;
  env?: NodeJS.ProcessEnv;
  /** A worktree no session names (`orphans.ts`), judged as a deleted session's. */
  leftover?: 'wanted' | 'orphan';
}

/** How long a delete waits for the host to close a deleted conversation. */
export const CONVERSATION_CLOSE_WAIT_MS = 10_000;
/** How long a deleted conversation's CLI gets to leave its folder once closed. */
export const CONVERSATION_EXIT_WAIT_MS = 10_000;

/** Waits for `work`, but no longer than `ms`; a rejection counts as done. */
function within(work: Promise<unknown>, ms: number): Promise<void> {
  return new Promise<void>((resolve) => {
    const timer = setTimeout(resolve, ms);
    timer.unref?.();
    work.then(
      () => {
        clearTimeout(timer);
        resolve();
      },
      () => {
        clearTimeout(timer);
        resolve();
      },
    );
  });
}

/**
 * Removing Consola's worktrees when their work is done.
 *
 * One decision function (`policy.judge`) for every caller — the cleanup
 * tools, the sweep, Preview, the delete dialog — and one executor that
 * touches disk, which judges again under the folder's lock first.
 */
export class WorktreeCleanupService {
  private readonly gatherer: FactGatherer;
  private readonly executor: WorktreeExecutor;
  private readonly resolver?: PullRequestResolver;
  private readonly prCache = new Map<
    string,
    { at: number; resolved: ResolvedPullRequest; env: NodeJS.ProcessEnv }
  >();
  /** Sweeps, scans and person-initiated removals run one at a time. */
  private queue: Promise<unknown> = Promise.resolve();

  constructor(private readonly deps: WorktreeCleanupDeps) {
    this.gatherer = new FactGatherer(deps);
    this.executor = new WorktreeExecutor({
      lock: deps.lock,
      gather: (tree, options) => this.gatherer.gather(tree, options),
      usersNow: (tree, options) => this.gatherer.usersNow(tree, options),
      stop: (session) => deps.stop(session),
      processes: deps.processes,
      worktrees: deps.worktrees,
      recordRemoved: (entries) => deps.recordRemoved(entries),
      clearRemoved: (worktreePath) => deps.clearRemoved(worktreePath),
      recordRunCheckoutRemoved: (runId, removed) => deps.recordRunCheckoutRemoved?.(runId, removed),
      removed: deps.removed,
      now: () => deps.now(),
      sleep: deps.sleep,
    });
    if (deps.pullRequests) {
      this.resolver = new PullRequestResolver({ ...deps.pullRequests, worktrees: deps.worktrees });
    }
  }

  /** The Consola worktree a folder is, or lies in; null for anything else. */
  public treeOf(dir: string | undefined): string | null {
    return dir ? this.deps.worktrees.managedTreeOf(dir) : null;
  }

  /** Every live session using the tree, in any workspace. */
  public users(tree: string): TreeUser[] {
    return this.gatherer.users(tree);
  }

  /**
   * The Consola worktrees a session works in: the one its own folder is in (`cwd`) and the one
   * its agent or its conversation's thread moved it into (`agentCwd`), each once.
   */
  public treesOf(session: Session): string[] {
    return treesOfSession(session, (dir) => this.treeOf(dir));
  }

  /** The session's worktrees no other live session uses, in any workspace. */
  private ownTreesOf(session: Session): string[] {
    return this.treesOf(session).filter((tree) =>
      this.users(tree).every((user) => user.session.id === session.id),
    );
  }

  /** What would happen to one tree right now. Changes nothing. */
  public async evaluateTree(tree: string, options: GatherOptions): Promise<Evaluation> {
    const { facts, inspection } = await this.gatherer.gather(tree, options);
    return { verdict: judge(facts, options.request), facts, inspection };
  }

  /** Remove one tree, if it still qualifies under the folder's lock. */
  public remove(tree: string, options: GatherOptions): Promise<Execution> {
    const { targets } = options.request;
    return this.executor.remove(tree, {
      ...options,
      claim: options.claim ?? this.claimFor(this.anyConversation(targets), targets),
    });
  }

  /**
   * What the executor asks right before it stops anything (`GatherOptions.claim`): whether the
   * machine host holds the tree for a live session main's records do not name there yet
   * (`hostClaim`), not counting `deleting` or the sessions on it. When the host does not answer,
   * a conversation's delete keeps the tree (`failClosed`): only the host knows where its threads
   * work. Anything else goes on, since a host thread binds a worktree only for a conversation,
   * which main records within moments. No host to ask, no claim.
   */
  private claimFor(
    failClosed: boolean,
    deleting: ReadonlySet<string> = new Set(),
  ): GatherOptions['claim'] {
    if (!this.deps.hostWorktrees) return undefined;
    return async (tree, users) => {
      const listing = await this.deps.hostWorktrees?.();
      if (!listing) return failClosed ? { kind: 'unknown', detail: HOST_SILENT } : null;
      const ignore = new Set([...deleting, ...users.map((user) => user.id)]);
      return hostClaim(tree, listing, this.deps.getWorkspaces(), ignore, (dir) => this.treeOf(dir));
    };
  }

  /** Whether any of these sessions is a conversation on the machine host. */
  private anyConversation(sessionIds: ReadonlySet<string>): boolean {
    return this.deps
      .getWorkspaces()
      .some((workspace) =>
        workspace.sessions.some(
          (session) => sessionIds.has(session.id) && session.onMachineHost === true,
        ),
      );
  }

  /** Preview: what the rules would remove now, and why everything else stays. */
  public scan(options: SweepOptions = {}): Promise<CleanupPreview> {
    return this.exclusive(async () => {
      const evaluations = await this.evaluateAll(options, false);
      const entries = evaluations.map(({ tree, users, verdict, leftover }) =>
        entryFor(tree, users, verdict, leftover),
      );
      entries.sort((a, b) => Number(b.decision === 'remove') - Number(a.decision === 'remove'));
      const removable = entries.filter((entry) => entry.decision === 'remove').length;
      return {
        entries,
        removable,
        summary:
          entries.length === 0
            ? 'No session runs in a worktree Consola created.'
            : removable === 0
              ? `Nothing to remove now; ${plural(entries.length, 'worktree')} stay.`
              : `Would remove ${plural(removable, 'worktree')}${entries.length > removable ? `; ${entries.length - removable} stay` : ''}.`,
      };
    });
  }

  /**
   * Apply the rules once: the sweep, and "Clean up now". Only worktrees
   * every session on which lives under a rule that is on are even looked at,
   * and those a delete wanted gone (`RemovalsWanted`), tried again. An orphan
   * never goes here on its own.
   */
  public sweep(options: SweepOptions = {}): Promise<CleanupReport> {
    return this.exclusive(async () => {
      const evaluations = await this.evaluateAll(options, true);
      const report: CleanupReport = { removed: [], kept: [], failed: [], summary: '' };
      const ledger = this.deps.removalsWanted;
      for (const { tree, users, verdict, pullRequests, env, leftover } of evaluations) {
        if (verdict.decision === 'keep') {
          report.kept.push(entryFor(tree, users, verdict, leftover));
          // Kept by work in it now, not by something passing: the person's to decide.
          if (leftover === 'wanted' && !passes(verdict.blockers[0])) ledger?.drop(tree);
          continue;
        }
        const execution = await this.executor.remove(tree, {
          request: {
            trigger: leftover ? 'session-deleted' : 'sweep',
            targets: new Set(),
            now: this.deps.now(),
          },
          pullRequests,
          env,
          ...(options.rulesFor ? { rulesFor: options.rulesFor } : {}),
          // A leftover is asked of the host again, under its lock, right before it goes.
          claim: leftover
            ? (candidate) =>
                this.leftoverClaim(candidate, leftover === 'orphan' ? ORPHAN_MIN_AGE_MS : 0)
            : this.claimFor(false),
        });
        if (execution.kind === 'removed') {
          report.removed.push(entryFor(tree, users, execution.verdict, leftover));
          if (leftover === 'wanted') ledger?.drop(tree);
        } else if (execution.kind === 'kept') {
          report.kept.push(entryFor(tree, users, execution.verdict, leftover));
          if (leftover === 'wanted' && !passes(execution.verdict.blockers[0])) ledger?.drop(tree);
        } else {
          report.failed.push({
            ...entryFor(tree, users, verdict, leftover),
            error: execution.error,
          });
          if (leftover === 'wanted') ledger?.drop(tree);
        }
      }
      const parts = [`Removed ${plural(report.removed.length, 'worktree')}`];
      if (report.failed.length) parts.push(`${report.failed.length} could not be removed`);
      if (report.kept.length) parts.push(`${report.kept.length} kept`);
      report.summary = `${parts.join('; ')}.`;
      return report;
    });
  }

  /**
   * What deleting this session would do to its worktree.
   *
   * A session whose worktree is its own (no other live session works in it) and could go now is
   * offered a choice: whether the worktree goes too, checked when the "you delete the session"
   * rule is on. The sentence then says what removing it does. One its own guards would keep
   * whatever the person chose (uncommitted work, a run holding it) is offered nothing, and the
   * sentence says why it stays. A worktree another session uses is never offered: under the rule
   * the sentence says it stays, and without it the delete is just a delete. So is a session whose
   * worktree a rule already removed, whose branch goes under the rule.
   */
  public async previewDelete(
    workspace: Workspace,
    session: Session,
  ): Promise<SessionDeletePreview> {
    const ruleOn = this.rulesFor(workspace)?.sessionDeleted === true;
    if (session.removedWorktree) {
      if (!ruleOn) return { worktree: null };
      const branch = await this.removedBranchFate(workspace, session);
      return {
        worktree: branch
          ? `Its worktree was already removed; branch ${branch} will be deleted too.`
          : null,
      };
    }
    const trees = this.treesOf(session);
    if (trees.length === 0) return { worktree: null };
    const own = this.ownTreesOf(session);
    const tree = own[0] ?? trees[0];
    if (own.length === 0 && !ruleOn) return { worktree: null };
    const { pullRequests, env } = await this.pullRequestOf(workspace, session);
    const { verdict, facts } = await this.evaluateTree(tree, {
      request: { trigger: 'session-deleted', targets: new Set([session.id]), now: this.deps.now() },
      pullRequests,
      env,
      // A conversation's CLI runs under the host, in its folder: the delete closes it first.
      excuseHost: session.onMachineHost === true,
    });
    const branch = facts.disk.branch ?? null;
    if (own.length === 0) {
      return {
        worktree:
          verdict.decision === 'keep'
            ? `Its worktree stays: ${verdict.blockers[0].detail}.`
            : `Its worktree will be removed too${branch ? `; branch ${branch} stays` : ''}.`,
      };
    }
    if (verdict.decision === 'keep') {
      return { worktree: `Its worktree stays: ${verdict.blockers[0].detail}.` };
    }
    const claimed = await this.claimFor(session.onMachineHost === true, new Set([session.id]))?.(
      tree,
      this.users(tree).map((user) => user.session),
    );
    if (claimed) return { worktree: `Its worktree stays: ${claimed.detail}.` };
    return {
      worktree:
        verdict.branch === 'delete-at-head' && branch
          ? `Removing its worktree also deletes branch ${branch}.`
          : branch
            ? `Removing its worktree keeps branch ${branch}.`
            : 'Its worktree can be removed with it.',
      choice: { path: tree, branch, defaultRemove: ruleOn },
    };
  }

  /**
   * A person deleting a session. The record always goes, first, exactly as
   * it did before any rule existed (`removeRecord` throws, and nothing else
   * happens, when it cannot). When the person asked for its worktree to go
   * (`removeWorktree`, their answer to the preview's choice), or, unasked,
   * the "you delete the session" rule is on, each worktree the session works
   * in follows — after the record, in the background, so the delete itself
   * never waits on git — and `settled` hears how that went. Removal judges
   * every worktree again, so one another session uses, or that git would
   * refuse, stays whatever was asked.
   */
  public async deleteForPerson(
    workspace: Workspace,
    session: Session,
    removeRecord: () => void,
    settled: (outcome: SessionDeleteOutcome) => void,
    options: { removeWorktree?: boolean } = {},
  ): Promise<SessionDeleteOutcome> {
    const none: SessionDeleteOutcome = { worktree: 'none', branch: 'none' };
    const removing = options.removeWorktree ?? this.rulesFor(workspace)?.sessionDeleted === true;
    const trees = this.treesOf(session);
    if (!removing || (trees.length === 0 && !session.removedWorktree)) {
      removeRecord();
      return none;
    }
    const name = `“${session.name}”`;

    if (session.removedWorktree) {
      const removed = session.removedWorktree;
      const branch = await this.removedBranchFate(workspace, session);
      removeRecord();
      if (!branch) return none;
      const deleted = await this.deps.worktrees.deleteBranchAt(
        removed.mainRepo,
        branch,
        removed.commit,
      );
      return deleted.deleted
        ? { worktree: 'none', branch: 'deleted', message: `Deleted ${name} and branch ${branch}.` }
        : {
            worktree: 'none',
            branch: 'kept',
            message: `Deleted ${name}. Branch ${branch} kept: ${deleted.reason}.`,
          };
    }

    // The session's own state first, before its record is gone: a busy or
    // held session keeps its worktree, deleted or not.
    const request = {
      trigger: 'session-deleted' as const,
      targets: new Set([session.id]),
      now: this.deps.now(),
    };
    const own = userBlockers(this.gatherer.userFactsFor(workspace, session, { request }), request);
    removeRecord();
    // A tree the delete wanted gone that only something passing kept: the sweep tries it again.
    const want = (tree: string, blocker: Blocker | undefined) => {
      if (!this.deps.removalsWanted || !passes(blocker)) return;
      this.deps.removalsWanted.add(tree, session.name, this.deps.now());
      this.deps.onRemovalWanted?.();
    };
    if (own.blockers.length > 0) {
      for (const tree of trees) want(tree, own.blockers[0]);
      return {
        worktree: 'kept',
        branch: 'none',
        message: `Deleted ${name}. Its worktree stays: ${own.blockers[0].detail}.`,
      };
    }

    const conversation = session.onMachineHost === true;
    void (async () => {
      let outcome: SessionDeleteOutcome;
      try {
        // Stopping it asked the host to close its conversation: its CLI leaves the folder once
        // closed, so the folder is judged with the host's processes excused, then checked again
        // with nothing excused, for a while, before anything is removed.
        if (conversation && this.deps.conversationClosed) {
          await within(this.deps.conversationClosed(session.id), CONVERSATION_CLOSE_WAIT_MS);
        }
        const { pullRequests, env } = await this.pullRequestOf(workspace, session);
        const finished = pullRequests.get(session.id)?.fact.kind === 'finished';
        const executions: Execution[] = [];
        for (const tree of trees) {
          const options: GatherOptions = {
            request: { ...request, targets: new Set(), finishedPullRequest: finished },
            pullRequests,
            env,
            claim: this.claimFor(conversation, new Set([session.id])),
          };
          if (conversation) {
            options.excuseHost = true;
            options.exitWaitMs = CONVERSATION_EXIT_WAIT_MS;
          }
          executions.push(await this.executor.remove(tree, options));
        }
        executions.forEach((execution, index) => {
          if (execution.kind === 'kept') want(trees[index], execution.verdict.blockers[0]);
        });
        outcome = outcomeOfAll(name, executions);
      } catch (error) {
        outcome = {
          worktree: 'kept',
          branch: 'none',
          message: `Deleted ${name}. Its worktree could not be removed: ${error instanceof Error ? error.message : String(error)}`,
        };
      }
      settled(outcome);
    })();
    return { worktree: 'removing', branch: 'none' };
  }

  /**
   * Whether the sweep has anything to do on its own: a workspace's rule that removes worktrees by
   * itself, or a worktree a delete wanted gone and a passing guard kept. "You delete the session"
   * alone removes nothing until a session is deleted.
   */
  public anySweepRuleOn(rulesFor: (workspace: Workspace) => WorktreeCleanupRules | null): boolean {
    return (
      (this.deps.removalsWanted?.size ?? 0) > 0 ||
      this.deps.getWorkspaces().some((workspace) => anySweepRuleOn(rulesFor(workspace)))
    );
  }

  private rulesFor(workspace: Workspace): WorktreeCleanupRules | null {
    return this.deps.rules?.rulesFor(workspace) ?? null;
  }

  /** The session's pull request, when the provider can say, and the env it was asked with. */
  private async pullRequestOf(workspace: Workspace, session: Session) {
    const pullRequests = new Map<string, ResolvedPullRequest>();
    if (!this.resolver) return { pullRequests, env: process.env };
    const { pr, env } = await this.resolver.prFor(workspace, session);
    if (pr) {
      pullRequests.set(
        session.id,
        pr.status === 'open'
          ? { fact: { kind: 'open', number: pr.number }, state: pr }
          : { fact: { kind: 'finished', number: pr.number, status: pr.status }, state: pr },
      );
    }
    return { pullRequests, env };
  }

  /**
   * For a session whose worktree a rule already removed: the branch deleting
   * it takes too — only when no other session still names that folder, and
   * only a branch Consola made or one whose pull request is finished.
   */
  private async removedBranchFate(workspace: Workspace, session: Session): Promise<string | null> {
    const removed = session.removedWorktree;
    if (!removed?.branch) return null;
    const shared = this.deps
      .getWorkspaces()
      .some((candidate) =>
        candidate.sessions.some(
          (other) => other.id !== session.id && other.removedWorktree?.path === removed.path,
        ),
      );
    if (shared) return null;
    if (removed.branch.startsWith('consola/')) return removed.branch;
    const { pullRequests } = await this.pullRequestOf(workspace, session).catch(() => ({
      pullRequests: new Map<string, ResolvedPullRequest>(),
    }));
    return pullRequests.get(session.id)?.fact.kind === 'finished' ? removed.branch : null;
  }

  /** Run `work` after everything queued before it. */
  public exclusive<T>(work: () => Promise<T>): Promise<T> {
    const run = this.queue.then(work, work);
    this.queue = run.catch(() => undefined);
    return run;
  }

  /** Every tree in scope, judged with fresh facts. `sweepOnly` skips trees no rule could touch. */
  private async evaluateAll(options: SweepOptions, sweepOnly: boolean) {
    const rulesFor = options.rulesFor ?? this.deps.rules?.rulesFor ?? (() => null);
    const workspaces = this.deps.getWorkspaces();
    // A run's own checkout no session uses is its run's workspace's (slice 3-B).
    const runOwned = await this.gatherer.runOwnedTrees();
    const ownerOf = new Map(runOwned.map((entry) => [entry.tree, entry.workspaceId]));
    const owner = (tree: string) =>
      workspaces.find((workspace) => workspace.id === ownerOf.get(tree)) ?? null;
    const indexed = withRunOwnedTrees(
      indexTrees(workspaces, (dir) => this.treeOf(dir)),
      runOwned,
    );
    const trees = [...indexed].filter(
      ([tree, users]) =>
        !options.workspaceId ||
        users.some((user) => user.workspace.id === options.workspaceId) ||
        (users.length === 0 && ownerOf.get(tree) === options.workspaceId),
    );
    const candidates = sweepOnly
      ? trees.filter(([tree, users]) => {
          if (users.length > 0) {
            return users.every((user) => anySweepRuleOn(rulesFor(user.workspace)));
          }
          const workspace = owner(tree);
          return workspace !== null && anySweepRuleOn(rulesFor(workspace));
        })
      : trees;

    const wantsPr = candidates.flatMap(([, users]) =>
      users.filter((user) => rulesFor(user.workspace)?.prFinished),
    );
    const resolved =
      candidates.length === 0
        ? new Map<string, { resolved: ResolvedPullRequest; env: NodeJS.ProcessEnv }>()
        : await this.resolvePullRequests(wantsPr, options.refreshPullRequests ?? false);
    let snapshot: ProcessSnapshot | undefined;
    const snapshotOnce = async () => {
      snapshot ??= await this.deps.processes.snapshot();
      return snapshot;
    };
    const now = this.deps.now();
    const results: Evaluated[] = [];
    for (const [tree, users] of candidates) {
      snapshot ??= await this.deps.processes.snapshot();
      const pullRequests = new Map<string, ResolvedPullRequest>();
      let env: NodeJS.ProcessEnv | undefined;
      for (const user of users) {
        const found = resolved.get(user.session.id);
        if (!found) continue;
        pullRequests.set(user.session.id, found.resolved);
        env ??= found.env;
      }
      const { verdict } = await this.evaluateTree(tree, {
        request: { trigger: 'sweep', targets: new Set(), now },
        pullRequests,
        env,
        processSnapshot: snapshot,
        ...(options.rulesFor ? { rulesFor: options.rulesFor } : {}),
      });
      results.push({ tree, users, verdict, pullRequests, env });
    }
    // What a delete wanted gone, tried again by every sweep and shown in the person's preview;
    // the orphans only in that preview. A preview of rules being turned on shows neither.
    const wanted =
      sweepOnly || options.leftovers === true
        ? await this.evaluateWanted(indexed, options, snapshotOnce)
        : [];
    const orphans =
      options.leftovers === true || (sweepOnly && (options.orphans?.size ?? 0) > 0)
        ? await this.evaluateOrphans(indexed, options, snapshotOnce, sweepOnly)
        : [];
    return [...results, ...wanted, ...orphans];
  }

  /**
   * Each worktree a delete wanted gone (`RemovalsWanted`) in scope, judged as a deleted session's
   * tree with no session on it, so every tree blocker still keeps it, and held by the host's
   * answer as an orphan is, though no age is asked. One gone, no longer Consola's, or named by a
   * session again is forgotten here.
   */
  private async evaluateWanted(
    indexed: ReadonlyMap<string, TreeUser[]>,
    options: SweepOptions,
    snapshot: () => Promise<ProcessSnapshot>,
  ): Promise<Evaluated[]> {
    const ledger = this.deps.removalsWanted;
    if (!ledger || ledger.size === 0) return [];
    const workspaces = this.deps.getWorkspaces();
    const named = namedTrees(workspaces, (dir) => this.treeOf(dir));
    const results: Evaluated[] = [];
    for (const { path: tree } of ledger.list()) {
      if (!fs.existsSync(tree) || !this.deps.worktrees.isManagedPath(tree)) {
        ledger.drop(tree);
        continue;
      }
      if (indexed.has(tree) || named.has(tree)) {
        ledger.drop(tree);
        continue;
      }
      if (!(await this.inScope(tree, options))) continue;
      results.push({
        tree,
        users: [],
        verdict: await this.leftoverVerdict(tree, 0, snapshot),
        pullRequests: new Map(),
        leftover: 'wanted',
      });
    }
    return results;
  }

  /**
   * Every orphan in scope (`orphans.ts`): a managed worktree no session names and no delete
   * wanted gone, judged as a deleted session's tree with no session on it, so every tree blocker
   * still keeps it. Only the person removes one, from Clean up now: a sweep (`sweepOnly`) judges
   * only the ones they confirmed (`SweepOptions.orphans`).
   */
  private async evaluateOrphans(
    indexed: ReadonlyMap<string, TreeUser[]>,
    options: SweepOptions,
    snapshot: () => Promise<ProcessSnapshot>,
    sweepOnly = false,
  ): Promise<Evaluated[]> {
    if (!this.deps.hostWorktrees) return [];
    const ledger = this.deps.removalsWanted;
    const confirmed = new Set([...(options.orphans ?? [])].map(canonicalPath));
    const orphans = await this.orphansAmong(
      this.deps.worktrees
        .managedFolders()
        .filter(
          (folder) =>
            !indexed.has(folder) &&
            ledger?.has(folder) !== true &&
            (!sweepOnly || confirmed.has(canonicalPath(folder))),
        ),
    );
    const results: Evaluated[] = [];
    for (const tree of orphans) {
      if (!(await this.inScope(tree, options))) continue;
      results.push({
        tree,
        users: [],
        verdict: await this.leftoverVerdict(tree, ORPHAN_MIN_AGE_MS, snapshot),
        pullRequests: new Map(),
        leftover: 'orphan',
      });
    }
    return results;
  }

  /** Whether a leftover is in a sweep's scope: any, or one whose repository the workspace holds. */
  private async inScope(tree: string, options: SweepOptions): Promise<boolean> {
    if (!options.workspaceId) return true;
    const mainRepo = await this.deps.worktrees.mainRepoOf(tree);
    if (!mainRepo) return false;
    return workspacesOfRepository(this.deps.getWorkspaces(), mainRepo).some(
      (workspace) => workspace.id === options.workspaceId,
    );
  }

  /** A leftover judged as a deleted session's tree, then held by the host's answer. */
  private async leftoverVerdict(
    tree: string,
    minAgeMs: number,
    snapshot: () => Promise<ProcessSnapshot>,
  ): Promise<TreeVerdict> {
    const request: JudgeRequest = {
      trigger: 'session-deleted',
      targets: new Set(),
      now: this.deps.now(),
    };
    const { verdict } = await this.evaluateTree(tree, {
      request,
      processSnapshot: await snapshot(),
    });
    if (verdict.decision === 'keep') return verdict;
    const claimed = await this.leftoverClaim(tree, minAgeMs);
    return claimed ? { decision: 'keep', tree, sessionIds: [], blockers: [claimed] } : verdict;
  }

  /** The folders among `folders` that are orphans on the host's answer now; none without one. */
  private async orphansAmong(folders: string[]): Promise<string[]> {
    if (folders.length === 0 || !this.deps.hostWorktrees) return [];
    return findOrphans({
      folders,
      workspaces: this.deps.getWorkspaces(),
      treeOf: (dir) => this.treeOf(dir),
      host: await this.deps.hostWorktrees(),
      changedAt: folderChangedAt,
      now: this.deps.now(),
    });
  }

  /**
   * Why a leftover (a worktree no session names) should stay now, asked of the host again: right
   * before it goes, since the host shares no lock with main and may have bound or claimed it since
   * it was judged. A host that does not answer keeps it, as does a session naming it again, a
   * live thread working in it or the host preparing it (`hostClaim`), or, for an orphan, a folder
   * changed within `minAgeMs`. Null while every guard lets it go.
   */
  private async leftoverClaim(tree: string, minAgeMs: number): Promise<Blocker | null> {
    const host = (await this.deps.hostWorktrees?.()) ?? null;
    if (host === null) return { kind: 'unknown', detail: HOST_SILENT };
    const workspaces = this.deps.getWorkspaces();
    const treeOf = (dir: string) => this.treeOf(dir);
    if (namedTrees(workspaces, treeOf).has(canonicalPath(tree))) {
      return { kind: 'shared', detail: 'a session uses it again' };
    }
    const claimed = hostClaim(tree, host, workspaces, new Set(), treeOf);
    if (claimed) return claimed;
    if (minAgeMs > 0) {
      const changed = folderChangedAt(tree);
      if (changed === null || this.deps.now() - changed < minAgeMs) {
        return { kind: 'recent', detail: 'it changed within the hour' };
      }
    }
    return null;
  }

  /**
   * Whether each session's pull request is finished: one batched provider
   * call per workspace, answers kept for a while per session. A failed
   * lookup is an unknown, which keeps the worktree.
   */
  private async resolvePullRequests(
    users: TreeUser[],
    refresh: boolean,
  ): Promise<Map<string, { resolved: ResolvedPullRequest; env: NodeJS.ProcessEnv }>> {
    const out = new Map<string, { resolved: ResolvedPullRequest; env: NodeJS.ProcessEnv }>();
    if (!this.resolver || users.length === 0) return out;
    const now = this.deps.now();
    const byWorkspace = new Map<Workspace, TreeUser[]>();
    for (const user of users) {
      const cached = this.prCache.get(user.session.id);
      const age = cached ? now - cached.at : Number.POSITIVE_INFINITY;
      if (cached && age < (refresh ? PULL_REQUEST_FRESH_MS : PULL_REQUEST_STALE_MS)) {
        out.set(user.session.id, cached);
        continue;
      }
      byWorkspace.set(user.workspace, [...(byWorkspace.get(user.workspace) ?? []), user]);
    }
    for (const [workspace, group] of byWorkspace) {
      const attributed = [];
      for (const user of group) {
        const attribution = await this.resolver
          .attribute(workspace, user.session)
          .catch(() => null);
        if (attribution && attribution !== 'no-provider') attributed.push(attribution);
      }
      if (attributed.length === 0) continue;
      try {
        const { env, lookups } = await this.resolver.lookup(
          workspace,
          attributed[0].driver,
          attributed.map((item) => item.query),
        );
        attributed.forEach((item, index) => {
          const judged = judgeLookup(lookups[index]);
          const resolved: ResolvedPullRequest = {
            fact: toFact(judged),
            ...('pr' in judged ? { state: judged.pr } : {}),
          };
          const entry = { at: now, resolved, env };
          this.prCache.set(item.session.id, entry);
          out.set(item.session.id, entry);
        });
      } catch (error) {
        const detail = error instanceof Error ? error.message : String(error);
        for (const item of attributed) {
          out.set(item.session.id, {
            resolved: { fact: { kind: 'unknown', detail } },
            env: process.env,
          });
        }
      }
    }
    return out;
  }
}

function outcomeOf(name: string, execution: Execution): SessionDeleteOutcome {
  if (execution.kind === 'removed') {
    const branch = execution.inspection.branch;
    return {
      worktree: 'removed',
      branch: execution.branch,
      message:
        execution.branch === 'deleted'
          ? `Deleted ${name}, its worktree and branch ${branch}.`
          : `Deleted ${name} and its worktree${branch ? `; branch ${branch} kept` : ''}.`,
    };
  }
  if (execution.kind === 'kept') {
    return {
      worktree: 'kept',
      branch: 'none',
      message: `Deleted ${name}. Its worktree stays: ${execution.verdict.blockers[0]?.detail ?? 'it changed'}.`,
    };
  }
  return {
    worktree: 'kept',
    branch: 'none',
    message: `Deleted ${name}. Its worktree could not be removed: ${execution.error}`,
  };
}

/**
 * What removing each of a deleted session's worktrees did, as one outcome: one worktree's own, or,
 * for several, the first that stayed, else all removed.
 */
function outcomeOfAll(name: string, executions: Execution[]): SessionDeleteOutcome {
  if (executions.length === 1) return outcomeOf(name, executions[0]);
  const stayed = executions.find((execution) => execution.kind !== 'removed');
  if (stayed) return outcomeOf(name, stayed);
  const branches = new Set(
    executions.map((execution) => (execution.kind === 'removed' ? execution.branch : 'none')),
  );
  return {
    worktree: 'removed',
    branch: branches.has('deleted') ? 'deleted' : branches.has('kept') ? 'kept' : 'none',
    message: `Deleted ${name} and its ${executions.length} worktrees.`,
  };
}

function entryFor(
  tree: string,
  users: TreeUser[],
  verdict: TreeVerdict,
  leftover?: 'wanted' | 'orphan',
): CleanupEntry {
  const sessions = users.map(({ session, workspace }) => ({
    id: session.id,
    name: session.name,
    workspaceId: workspace.id,
  }));
  let entry: CleanupEntry;
  if (verdict.decision === 'remove') {
    entry = {
      tree,
      sessions,
      decision: 'remove',
      reason: leftover === 'orphan' ? ORPHAN_REASON : describeTrigger(verdict.trigger),
      trigger: verdict.trigger,
    };
  } else {
    const headline = verdict.blockers[0];
    entry = {
      tree,
      sessions,
      decision: 'keep',
      reason: headline.detail.charAt(0).toUpperCase() + headline.detail.slice(1),
    };
  }
  if (leftover) entry.leftover = leftover;
  return entry;
}

function plural(count: number, word: string): string {
  return `${count} ${word}${count === 1 ? '' : 's'}`;
}

export type { Execution } from './WorktreeExecutor';
export type { GatherOptions, ResolvedPullRequest } from './FactGatherer';
