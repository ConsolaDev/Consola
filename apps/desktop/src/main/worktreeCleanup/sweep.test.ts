import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { TerminalStatus } from '../../shared/terminalStatus';
import type { Session, Workspace } from '../../shared/workspace';
import {
  DEFAULT_WORKTREE_CLEANUP_RULES,
  effectiveWorktreeCleanup,
} from '../../shared/worktreeCleanup';
import type { WorktreeCleanupRules } from '../../shared/worktreeCleanup';
import type { MachineWorktrees } from '../machineHost/machineHostClient';
import type { GitProviderDriver } from '../providers/GitProviderDriver';
import type { PullRequestQuery, PullRequestState } from '../providers/pullRequests';
import { WorktreeService } from '../WorktreeService';
import { WorktreeCleanupService } from '.';
import { treeHeldByRun } from './FactGatherer';
import { PathLock } from './PathLock';
import { RemovalsWanted } from './RemovalsWanted';
import type { ProcessEntry } from './ProcessCwdIndex';
import { KEEP_REF, RunOwnedRig } from './runOwned.test-helpers';

/**
 * The rules applied across workspaces, against real git: what a sweep
 * removes, and everything that keeps a worktree where it is.
 */
vi.setConfig({ testTimeout: 30_000, hookTimeout: 30_000 });

const created: string[] = [];
afterAll(() => {
  for (const dir of created) fs.rmSync(dir, { recursive: true, force: true });
});

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', ['-C', cwd, ...args], {
    encoding: 'utf8',
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: 't',
      GIT_AUTHOR_EMAIL: 't@t',
      GIT_COMMITTER_NAME: 't',
      GIT_COMMITTER_EMAIL: 't@t',
    },
  }).trim();
}

const DAY = 24 * 60 * 60_000;
const NOW = Date.now();
const SETTLED: WorktreeCleanupRules = { ...DEFAULT_WORKTREE_CLEANUP_RULES, settledDays: 3 };

class Rig {
  readonly base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'consola-sweep-')));
  readonly origin = path.join(this.base, 'origin.git');
  readonly clone = path.join(this.base, 'app');
  readonly root = path.join(this.base, 'worktrees');
  readonly worktrees = new WorktreeService(this.root);
  global: WorktreeCleanupRules = SETTLED;
  readonly shown = new Set<string>();
  /** The sessions whose conversation main has open on the machine host. */
  readonly openOnHost = new Set<string>();
  /** The folders an automation run holds as its checkout, as the engine names them. */
  readonly heldByRuns = new Set<string>();
  readonly settledAt = new Map<string, number>();
  readonly prs = new Map<string, PullRequestState[]>();
  lookups = 0;
  /** What the machine host answers for its worktrees; null when it does not answer. */
  host: MachineWorktrees | null = { worktrees: [], preparing: [] };
  /** Answers the host's listing at each ask, in place of `host`. */
  hostAnswer: (() => MachineWorktrees | null) | undefined = undefined;
  /** The processes `lsof` would list, read at each snapshot. */
  processes: () => ProcessEntry[] = () => [];
  /** The machine host's process id. */
  hostPid: number | undefined = undefined;
  /** What waiting for a session's conversation to close on the host does. */
  conversationClosed: (sessionId: string) => Promise<void> = async () => undefined;
  /** Time the cleanup waited, on its own clock (its sleeps add to it). */
  elapsed = 0;
  /** The worktrees a delete wanted gone, kept across this rig's services. */
  readonly wanted = new RemovalsWanted();
  /** How many times a delete asked for a sweep soon, for a worktree it wanted gone. */
  retriesAsked = 0;
  /** Each session's status, by its instance; `exited` when absent. */
  readonly statuses = new Map<string, TerminalStatus>();
  readonly workspaces: Workspace[] = [];
  private sequence = 0;

  constructor() {
    created.push(this.base);
    fs.mkdirSync(this.root);
    execFileSync('git', ['init', '-q', '--bare', '-b', 'main', this.origin]);
    execFileSync('git', ['init', '-q', '-b', 'main', this.clone]);
    git(this.clone, 'remote', 'add', 'origin', 'git@github.com:acme/app.git');
    git(this.clone, 'config', 'remote.origin.url', this.origin);
    fs.writeFileSync(path.join(this.clone, 'README'), 'hi');
    git(this.clone, 'add', '.');
    git(this.clone, 'commit', '-q', '-m', 'init');
    git(this.clone, 'push', '-q', 'origin', 'main');
    this.workspace('ws-1');
  }

  workspace(id: string, worktreeCleanup?: Workspace['worktreeCleanup']): Workspace {
    const workspace: Workspace = {
      id,
      name: id,
      defaultHarnessId: 'claude',
      scopes: [{ id: `${id}-scope`, name: 'app', path: this.clone, isGitRepo: true, createdAt: 0 }],
      groups: [],
      provider: { id: 'github', accountLogin: 'me' },
      actions: [],
      sectionDefaults: {},
      sessions: [],
      createdAt: 0,
      updatedAt: 0,
      ...(worktreeCleanup ? { worktreeCleanup } : {}),
    };
    this.workspaces.push(workspace);
    return workspace;
  }

  /** A pushed worktree with a session in it, settled four days ago. */
  tree(branch: string): string {
    const dir = path.join(this.root, `app-session-${++this.sequence}`);
    git(this.clone, 'worktree', 'add', '-q', '-b', branch, dir);
    fs.writeFileSync(path.join(dir, 'work.txt'), branch);
    git(dir, 'add', '.');
    git(dir, 'commit', '-q', '-m', 'work');
    git(dir, 'push', '-q', '-u', 'origin', branch);
    return dir;
  }

  /**
   * A pushed worktree no session names, made `ageMs` ago as its folder's time says: what a
   * session deleted while its worktree was kept leaves behind.
   */
  orphan(branch: string, ageMs = 2 * 60 * 60_000): string {
    const dir = this.tree(branch);
    const then = new Date(Date.now() - ageMs);
    fs.utimesSync(dir, then, then);
    return dir;
  }

  /** A session in `cwd`, or (undefined) in its scope's folder. */
  session(
    name: string,
    cwd: string | undefined,
    workspaceId = 'ws-1',
    extra: Partial<Session> = {},
  ): Session {
    const id = `s-${++this.sequence}`;
    const session: Session = {
      id,
      name,
      workspaceId,
      instanceId: `i-${id}`,
      claudeSessionId: id,
      hasStarted: true,
      harnessId: 'claude',
      scopeId: `${workspaceId}-scope`,
      kind: 'interactive',
      createdAt: 0,
      lastActiveAt: NOW - 5 * DAY,
    };
    if (cwd !== undefined) session.cwd = cwd;
    Object.assign(session, extra);
    this.workspaces.find((workspace) => workspace.id === workspaceId)!.sessions.push(session);
    this.settledAt.set(id, NOW - 4 * DAY);
    return session;
  }

  service(): WorktreeCleanupService {
    const driver = {
      repoOfRemote: () => 'acme/app',
      lookupPullRequests: async (queries: PullRequestQuery[]) => {
        this.lookups++;
        return queries.map((query) => ({
          query,
          pullRequests:
            this.prs.get('number' in query ? `#${query.number}` : `head:${query.headBranch}`) ?? [],
        }));
      },
    } as unknown as GitProviderDriver;
    const sessions = () => this.workspaces.flatMap((workspace) => workspace.sessions);
    return new WorktreeCleanupService({
      getWorkspaces: () => this.workspaces,
      status: (instanceId) => this.statuses.get(instanceId) ?? 'exited',
      isShown: (instanceId) => this.shown.has(instanceId),
      isOpenOnHost: (session) => this.openOnHost.has(session.id),
      heldSessionIds: () => new Set(),
      runHolds: (tree) => this.heldByRuns.has(tree),
      lastActiveAt: (session) => session.lastActiveAt,
      ownProcessIds: () => ({ agents: new Set(), shells: new Set() }),
      worktrees: this.worktrees,
      processes: { snapshot: async () => ({ kind: 'ok', entries: this.processes() }) },
      hostPid: () => this.hostPid,
      conversationClosed: (sessionId) => this.conversationClosed(sessionId),
      lock: new PathLock(),
      stop: () => {},
      recordRemoved: (entries) => {
        for (const { sessionId, removed } of entries) {
          sessions().find((session) => session.id === sessionId)!.removedWorktree = removed;
        }
      },
      clearRemoved: () => {},
      rules: {
        rulesFor: (workspace) => effectiveWorktreeCleanup(this.global, workspace.worktreeCleanup),
        settledAt: (session) => this.settledAt.get(session.id) ?? null,
        runEndedAt: () => undefined,
      },
      removalsWanted: this.wanted,
      onRemovalWanted: () => {
        this.retriesAsked += 1;
      },
      hostWorktrees: async () => {
        const answer = this.hostAnswer ? this.hostAnswer() : this.host;
        return answer ? structuredClone(answer) : null;
      },
      pullRequests: {
        driverFor: () => driver,
        composeEnv: async () => process.env,
      },
      now: () => NOW + this.elapsed,
      sleep: async (ms) => {
        this.elapsed += ms;
      },
    });
  }
}

let rig: Rig;
beforeEach(() => {
  rig = new Rig();
});

describe('sweep', () => {
  it('removes a settled worktree, keeps the session, and marks it removed', async () => {
    const dir = rig.tree('consola/session-a');
    const session = rig.session('Done', dir);
    const report = await rig.service().sweep();

    expect(report.removed.map((entry) => entry.tree)).toEqual([dir]);
    expect(report.summary).toBe('Removed 1 worktree.');
    expect(fs.existsSync(dir)).toBe(false);
    expect(session.removedWorktree).toMatchObject({ path: dir, trigger: 'settled' });
    // A removed worktree is nobody's tree any more: the next sweep finds nothing.
    expect((await rig.service().sweep()).removed).toEqual([]);
  });

  it('removes nothing with every rule off, and nothing in a workspace set to Off', async () => {
    const dir = rig.tree('consola/session-a');
    rig.session('Done', dir);
    rig.global = DEFAULT_WORKTREE_CLEANUP_RULES;
    expect(await rig.service().sweep()).toMatchObject({ removed: [], kept: [] });

    rig.global = SETTLED;
    rig.workspaces[0].worktreeCleanup = { mode: 'off' };
    expect((await rig.service().sweep()).removed).toEqual([]);
    expect(fs.existsSync(dir)).toBe(true);

    // Custom rules replace the global ones, in that workspace only.
    rig.global = DEFAULT_WORKTREE_CLEANUP_RULES;
    rig.workspaces[0].worktreeCleanup = { mode: 'custom', rules: SETTLED };
    expect((await rig.service().sweep()).removed).toHaveLength(1);
  });

  it('skips a session open in a window, and one active within the hour', async () => {
    const shown = rig.tree('consola/shown');
    const active = rig.tree('consola/active');
    rig.shown.add(rig.session('Shown', shown).instanceId);
    rig.session('Active', active, 'ws-1', { lastActiveAt: NOW - 10 * 60_000 });
    rig.settledAt.set(rig.workspaces[0].sessions[1].id, NOW - 4 * DAY);

    const preview = await rig.service().scan();
    expect(preview.removable).toBe(0);
    expect(preview.entries.map((entry) => entry.reason)).toEqual([
      '"Shown" is open in a window',
      '"Active" was active 10 minutes ago',
    ]);
    await rig.service().sweep();
    expect(fs.existsSync(shown) && fs.existsSync(active)).toBe(true);
  });

  it('keeps a conversation open on the machine host, until Consola restarts or it is deleted', async () => {
    const dir = rig.tree('consola/open-thread');
    const session = rig.session('Open thread', undefined, 'ws-1', {
      onMachineHost: true,
      agentCwd: dir,
    });
    rig.openOnHost.add(session.id);
    expect((await rig.service().scan()).entries.map((entry) => entry.reason)).toEqual([
      'Its conversation is open; it can be removed after Consola restarts',
    ]);
    expect((await rig.service().sweep()).removed).toEqual([]);
    expect(fs.existsSync(dir)).toBe(true);
    // Not open after a restart: the rule removes it, and the session stays to rebuild it.
    rig.openOnHost.clear();
    expect((await rig.service().sweep()).removed.map((entry) => entry.tree)).toEqual([dir]);
    expect(session.removedWorktree).toMatchObject({ path: dir, trigger: 'settled' });
  });

  it('keeps the checkout of a run parked at a gate, its step session settled for days (3-A code review S1)', async () => {
    const dir = rig.tree('consola/parked');
    rig.session('look', dir, 'ws-1', {
      automation: { name: 'review-gated', runId: 'run-1', step: { id: 'look', attempt: 1 } },
    });
    rig.heldByRuns.add(dir);
    const preview = await rig.service().scan();
    expect(preview.removable).toBe(0);
    expect(preview.entries.map((entry) => entry.reason)).toEqual([
      'An automation run is holding it',
    ]);
    expect((await rig.service().sweep()).removed).toEqual([]);
    expect(fs.existsSync(dir)).toBe(true);
    // Answered and ended, the run lets go: the rule removes it.
    rig.heldByRuns.delete(dir);
    expect((await rig.service().sweep()).removed.map((entry) => entry.tree)).toEqual([dir]);
  });

  it("reads a run's checkout through the tree's own resolution (3-A code review S1)", () => {
    const dir = rig.tree('consola/parked');
    const other = rig.tree('consola/other');
    // The run names its checkout as it built the path: here through a link to the root.
    const linked = path.join(rig.base, 'linked-root');
    fs.symlinkSync(rig.root, linked);
    const named = path.join(linked, path.basename(dir));
    expect(treeHeldByRun(dir, [dir], rig.worktrees)).toBe(true);
    expect(treeHeldByRun(dir, [named], rig.worktrees)).toBe(true);
    fs.mkdirSync(path.join(dir, 'src'));
    expect(treeHeldByRun(dir, [path.join(named, 'src')], rig.worktrees)).toBe(true);
    expect(treeHeldByRun(dir, [other], rig.worktrees)).toBe(false);
    expect(treeHeldByRun(dir, [], rig.worktrees)).toBe(false);
  });

  it('keeps a worktree shared with a session whose workspace is Off', async () => {
    const dir = rig.tree('consola/shared');
    rig.session('Here', dir);
    rig.workspace('ws-off', { mode: 'off' });
    rig.session('There', dir, 'ws-off');
    expect((await rig.service().sweep()).removed).toEqual([]);
    expect(fs.existsSync(dir)).toBe(true);
  });

  it('removes a worktree whose pull request finished, asking the provider once per batch', async () => {
    rig.global = { ...DEFAULT_WORKTREE_CLEANUP_RULES, prFinished: true };
    const merged = rig.tree('feature-a');
    const open = rig.tree('feature-b');
    rig.session('Merged', merged);
    rig.session('Open', open);
    rig.prs.set('head:feature-a', [
      {
        number: 1,
        status: 'merged',
        headOid: git(merged, 'rev-parse', 'HEAD'),
        headBranch: 'feature-a',
        url: 'u',
        createdAt: '2026-11-01T00:00:00Z',
      },
    ]);
    rig.prs.set('head:feature-b', [
      {
        number: 2,
        status: 'open',
        headOid: git(open, 'rev-parse', 'HEAD'),
        headBranch: 'feature-b',
        url: 'u',
        createdAt: '2026-11-01T00:00:00Z',
      },
    ]);
    const service = rig.service();
    const report = await service.sweep({ refreshPullRequests: true });
    expect(report.removed.map((entry) => entry.tree)).toEqual([merged]);
    expect(report.kept.map((entry) => entry.reason)).toEqual(['Pull request #2 is still open']);
    expect(rig.lookups).toBe(1);
    // A fresh answer is reused, not asked for again.
    await service.scan();
    expect(rig.lookups).toBe(1);
  });

  it('previews what turning a rule on would remove, without changing anything', async () => {
    rig.global = DEFAULT_WORKTREE_CLEANUP_RULES;
    const dir = rig.tree('consola/session-a');
    rig.session('Done', dir);
    const preview = await rig.service().scan({ rulesFor: () => SETTLED });
    expect(preview).toMatchObject({ removable: 1, summary: 'Would remove 1 worktree.' });
    expect(fs.existsSync(dir)).toBe(true);
  });
});

describe('deleting a session', () => {
  const ON: WorktreeCleanupRules = { ...DEFAULT_WORKTREE_CLEANUP_RULES, sessionDeleted: true };

  /** Delete through the facade, the record removed the way main removes it. */
  async function remove(session: Session, options?: { removeWorktree?: boolean }) {
    const workspace = rig.workspaces.find((candidate) => candidate.id === session.workspaceId)!;
    let settled: (value: unknown) => void = () => {};
    const done = new Promise((resolve) => {
      settled = resolve;
    });
    const outcome = await rig.service().deleteForPerson(
      workspace,
      session,
      () => {
        workspace.sessions = workspace.sessions.filter((candidate) => candidate.id !== session.id);
      },
      (final) => settled(final),
      options,
    );
    return { outcome, final: outcome.worktree === 'removing' ? await done : undefined };
  }

  it('is a plain delete while the rule is off, and offers the session’s own worktree unchecked', async () => {
    rig.global = DEFAULT_WORKTREE_CLEANUP_RULES;
    const dir = rig.tree('consola/session-a');
    const session = rig.session('Done', dir);
    const workspace = rig.workspaces[0];
    expect(await rig.service().previewDelete(workspace, session)).toEqual({
      worktree: 'Removing its worktree also deletes branch consola/session-a.',
      choice: { path: dir, branch: 'consola/session-a', defaultRemove: false },
    });
    expect((await remove(session)).outcome).toEqual({ worktree: 'none', branch: 'none' });
    expect(rig.workspaces[0].sessions).toEqual([]);
    expect(fs.existsSync(dir)).toBe(true);
  });

  it('takes the worktree of a conversation open on the host when the person deletes it', async () => {
    rig.global = ON;
    const dir = rig.tree('consola/deleted-open');
    const session = rig.session('Open', undefined, 'ws-1', { onMachineHost: true, agentCwd: dir });
    rig.openOnHost.add(session.id);
    const { final } = await remove(session);
    expect(final).toMatchObject({ worktree: 'removed' });
    expect(fs.existsSync(dir)).toBe(false);
  });

  describe('a conversation open on the machine host', () => {
    const HOST = 900;
    const CLI = 901;
    /** The conversation's CLI, the host's child, in `dir` until it has been polled `after` more times once closed. */
    function cliIn(dir: string, after: number) {
      let closed = false;
      let polls = 0;
      rig.hostPid = HOST;
      rig.conversationClosed = async () => {
        closed = true;
      };
      rig.processes = () => {
        if (closed) polls += 1;
        const host = { pid: HOST, ppid: 1, command: 'Electron', cwd: '/' };
        return closed && polls > after
          ? [host]
          : [host, { pid: CLI, ppid: HOST, command: 'claude', cwd: dir }];
      };
    }

    it('offers its worktree though its CLI runs there, and removes it once the CLI has left', async () => {
      rig.global = ON;
      const dir = rig.tree('consola/open-cli');
      const session = rig.session('Open', undefined, 'ws-1', {
        onMachineHost: true,
        agentCwd: dir,
      });
      rig.openOnHost.add(session.id);
      cliIn(dir, 3);
      // The delete closes the conversation first, so its own CLI is no reason to keep it.
      expect(await rig.service().previewDelete(rig.workspaces[0], session)).toEqual({
        worktree: 'Removing its worktree also deletes branch consola/open-cli.',
        choice: { path: dir, branch: 'consola/open-cli', defaultRemove: true },
      });
      const { final } = await remove(session, { removeWorktree: true });
      expect(final).toMatchObject({ worktree: 'removed', branch: 'deleted' });
      expect(fs.existsSync(dir)).toBe(false);
    });

    it('keeps its worktree, and says so, when the CLI never leaves', async () => {
      rig.global = ON;
      const dir = rig.tree('consola/stuck-cli');
      const session = rig.session('Stuck', undefined, 'ws-1', {
        onMachineHost: true,
        agentCwd: dir,
      });
      cliIn(dir, Number.POSITIVE_INFINITY);
      const { final } = await remove(session, { removeWorktree: true });
      expect(final).toMatchObject({
        worktree: 'kept',
        message: 'Deleted “Stuck”. Its worktree stays: claude is still running in it.',
      });
      expect(fs.existsSync(dir)).toBe(true);
      // It waited, on its own clock, but not for ever.
      expect(rig.elapsed).toBeGreaterThan(3000);
    });

    it('never excuses the host’s processes for a terminal session', async () => {
      rig.global = ON;
      const dir = rig.tree('consola/terminal-cli');
      const session = rig.session('Terminal', dir);
      cliIn(dir, Number.POSITIVE_INFINITY);
      expect(await rig.service().previewDelete(rig.workspaces[0], session)).toEqual({
        worktree: 'Its worktree stays: claude is still running in it.',
      });
    });
  });

  describe('a worktree a conversation on the host works in', () => {
    it('stays when another live session’s thread works in it, though main has not recorded it yet', async () => {
      rig.global = ON;
      const dir = rig.tree('consola/shared-by-thread');
      const going = rig.session('Going', dir);
      // Started in "the previous worktree": the host bound its thread before main followed it.
      const picker = rig.session('Picker', undefined, 'ws-1', { onMachineHost: true });
      rig.host = {
        worktrees: [{ threadId: picker.claudeSessionId, parentThreadId: null, worktreePath: dir }],
        preparing: [],
      };
      expect(await rig.service().previewDelete(rig.workspaces[0], going)).toEqual({
        worktree: 'Its worktree stays: "Picker" works in it through its conversation.',
      });
      const { final } = await remove(going, { removeWorktree: true });
      expect(final).toMatchObject({
        worktree: 'kept',
        message:
          'Deleted “Going”. Its worktree stays: "Picker" works in it through its conversation.',
      });
      expect(fs.existsSync(dir)).toBe(true);
    });

    it('stays while the host is preparing it', async () => {
      rig.global = ON;
      const dir = rig.tree('consola/claimed');
      const going = rig.session('Going', dir);
      rig.host = { worktrees: [], preparing: [dir] };
      const { final } = await remove(going);
      expect(final).toMatchObject({ worktree: 'kept' });
      expect(fs.existsSync(dir)).toBe(true);
    });

    it('stays when a conversation is deleted while the host cannot say who works in it', async () => {
      rig.global = ON;
      const dir = rig.tree('consola/unknown-host');
      const going = rig.session('Thread', undefined, 'ws-1', {
        onMachineHost: true,
        agentCwd: dir,
      });
      rig.host = null;
      expect(await rig.service().previewDelete(rig.workspaces[0], going)).toEqual({
        worktree:
          'Its worktree stays: the machine host could not say whether a conversation works in it.',
      });
      const { final } = await remove(going, { removeWorktree: true });
      expect(final).toMatchObject({ worktree: 'kept' });
      expect(fs.existsSync(dir)).toBe(true);
    });

    it('goes with a terminal session though the host cannot answer: no conversation is involved', async () => {
      rig.global = ON;
      const dir = rig.tree('consola/terminal-only');
      const going = rig.session('Terminal', dir);
      rig.host = null;
      const { final } = await remove(going);
      expect(final).toMatchObject({ worktree: 'removed' });
    });
  });

  it('removes the worktree when the person asks, the rule off', async () => {
    rig.global = DEFAULT_WORKTREE_CLEANUP_RULES;
    const dir = rig.tree('consola/asked');
    const session = rig.session('Asked', dir);
    const { outcome, final } = await remove(session, { removeWorktree: true });
    expect(outcome).toEqual({ worktree: 'removing', branch: 'none' });
    expect(final).toMatchObject({ worktree: 'removed', branch: 'deleted' });
    expect(fs.existsSync(dir)).toBe(false);
  });

  it('keeps the worktree when the person unchecks it, the rule on', async () => {
    rig.global = ON;
    const dir = rig.tree('consola/unchecked');
    const session = rig.session('Unchecked', dir);
    expect((await remove(session, { removeWorktree: false })).outcome).toEqual({
      worktree: 'none',
      branch: 'none',
    });
    expect(rig.workspaces[0].sessions).toEqual([]);
    expect(fs.existsSync(dir)).toBe(true);
    expect(git(rig.clone, 'branch', '--list', 'consola/unchecked')).not.toBe('');
  });

  it('judges the worktree a conversation’s thread moved into, its own folder the scope’s', async () => {
    rig.global = ON;
    const dir = rig.tree('consola/thread');
    // A conversation launched in the scope folder: its thread's worktree is `agentCwd` alone.
    const session = rig.session('Thread', undefined, 'ws-1', {
      onMachineHost: true,
      agentCwd: dir,
    });
    expect(await rig.service().previewDelete(rig.workspaces[0], session)).toEqual({
      worktree: 'Removing its worktree also deletes branch consola/thread.',
      choice: { path: dir, branch: 'consola/thread', defaultRemove: true },
    });
    const { final } = await remove(session);
    expect(final).toMatchObject({ worktree: 'removed', branch: 'deleted' });
    expect(fs.existsSync(dir)).toBe(false);
  });

  it('offers no choice for a worktree another session works in, through its thread or its folder', async () => {
    rig.global = DEFAULT_WORKTREE_CLEANUP_RULES;
    const dir = rig.tree('consola/visited');
    const going = rig.session('Going', dir);
    rig.session('Visitor', rig.clone, 'ws-1', { agentCwd: dir });
    expect(await rig.service().previewDelete(rig.workspaces[0], going)).toEqual({
      worktree: null,
    });
    // Asked anyway, the worktree stays: another session still uses it.
    const { final } = await remove(going, { removeWorktree: true });
    expect(final).toMatchObject({ worktree: 'kept' });
    expect(fs.existsSync(dir)).toBe(true);
  });

  it('says what will happen, then takes the worktree and a consola/ branch with it', async () => {
    rig.global = ON;
    const dir = rig.tree('consola/session-a');
    const session = rig.session('Done', dir, 'ws-1', { lastActiveAt: NOW });
    rig.shown.add(session.instanceId);
    expect(await rig.service().previewDelete(rig.workspaces[0], session)).toEqual({
      worktree: 'Removing its worktree also deletes branch consola/session-a.',
      choice: { path: dir, branch: 'consola/session-a', defaultRemove: true },
    });

    const { outcome, final } = await remove(session);
    expect(outcome).toEqual({ worktree: 'removing', branch: 'none' });
    expect(final).toEqual({
      worktree: 'removed',
      branch: 'deleted',
      message: 'Deleted “Done”, its worktree and branch consola/session-a.',
    });
    expect(fs.existsSync(dir)).toBe(false);
    expect(git(rig.clone, 'branch', '--list', 'consola/session-a')).toBe('');
  });

  it('keeps a person’s own branch, and a worktree with changes', async () => {
    rig.global = ON;
    const own = rig.tree('feature/mine');
    const ownSession = rig.session('Mine', own);
    expect(await rig.service().previewDelete(rig.workspaces[0], ownSession)).toEqual({
      worktree: 'Removing its worktree keeps branch feature/mine.',
      choice: { path: own, branch: 'feature/mine', defaultRemove: true },
    });

    const dirty = rig.tree('consola/dirty');
    fs.writeFileSync(path.join(dirty, 'wip.txt'), 'unsaved');
    const dirtySession = rig.session('Dirty', dirty);
    // Its own, but kept whatever the person chose: no choice is offered, and the sentence says why.
    expect(await rig.service().previewDelete(rig.workspaces[0], dirtySession)).toEqual({
      worktree: 'Its worktree stays: 1 file has uncommitted changes.',
    });
    const { final } = await remove(dirtySession);
    expect(final).toMatchObject({
      worktree: 'kept',
      message: 'Deleted “Dirty”. Its worktree stays: 1 file has uncommitted changes.',
    });
    expect(fs.existsSync(path.join(dirty, 'wip.txt'))).toBe(true);
    // The session is gone either way: deleting is what the person asked for.
    expect(rig.workspaces[0].sessions.map((session) => session.name)).toEqual(['Mine']);
  });

  it('keeps a worktree another session still uses', async () => {
    rig.global = ON;
    const dir = rig.tree('consola/shared');
    const going = rig.session('Going', dir);
    rig.session('Staying', dir);
    expect(await rig.service().previewDelete(rig.workspaces[0], going)).toEqual({
      worktree: 'Its worktree stays: "Staying" still uses it.',
    });
    const { final } = await remove(going);
    expect(final).toMatchObject({ worktree: 'kept' });
    expect(fs.existsSync(dir)).toBe(true);
  });

  it('keeps the checkout a run holds when its step session is deleted (3-A code review S1)', async () => {
    rig.global = ON;
    const dir = rig.tree('consola/parked');
    const step = rig.session('look', dir, 'ws-1', {
      automation: { name: 'review-gated', runId: 'run-1', step: { id: 'look', attempt: 1 } },
    });
    rig.heldByRuns.add(dir);
    expect(await rig.service().previewDelete(rig.workspaces[0], step)).toEqual({
      worktree: 'Its worktree stays: an automation run is holding it.',
    });
    const { final } = await remove(step);
    expect(final).toMatchObject({ worktree: 'kept' });
    expect(fs.existsSync(dir)).toBe(true);
  });

  it('deletes the branch of a session whose worktree a rule already removed', async () => {
    const dir = rig.tree('consola/session-z');
    const session = rig.session('Settled', dir);
    await rig.service().sweep();
    expect(session.removedWorktree).toBeDefined();

    rig.global = ON;
    expect(await rig.service().previewDelete(rig.workspaces[0], session)).toEqual({
      worktree: 'Its worktree was already removed; branch consola/session-z will be deleted too.',
    });
    const { outcome } = await remove(session);
    expect(outcome).toMatchObject({ branch: 'deleted' });
    expect(git(rig.clone, 'branch', '--list', 'consola/session-z')).toBe('');
  });
});

describe('a worktree a delete wanted gone', () => {
  const ON: WorktreeCleanupRules = { ...DEFAULT_WORKTREE_CLEANUP_RULES, sessionDeleted: true };
  const exists = (dir: string) => fs.existsSync(dir);
  const rulesFor = (workspace: Workspace) =>
    effectiveWorktreeCleanup(rig.global, workspace.worktreeCleanup);

  /** Delete through the facade, the record removed the way main removes it. */
  async function remove(session: Session, options?: { removeWorktree?: boolean }) {
    const workspace = rig.workspaces.find((candidate) => candidate.id === session.workspaceId)!;
    let settled: (value: unknown) => void = () => {};
    const done = new Promise((resolve) => {
      settled = resolve;
    });
    const outcome = await rig.service().deleteForPerson(
      workspace,
      session,
      () => {
        workspace.sessions = workspace.sessions.filter((candidate) => candidate.id !== session.id);
      },
      (final) => settled(final),
      options,
    );
    return { outcome, final: outcome.worktree === 'removing' ? await done : undefined };
  }

  it('is tried again by a later sweep, once the process that kept it has left', async () => {
    // The person ticked the box; no rule would remove anything on its own.
    rig.global = DEFAULT_WORKTREE_CLEANUP_RULES;
    const dir = rig.tree('consola/held');
    const session = rig.session('Held', dir);
    let running = true;
    rig.processes = () => (running ? [{ pid: 4242, ppid: 1, command: 'vite', cwd: dir }] : []);
    const { final } = await remove(session, { removeWorktree: true });
    expect(final).toMatchObject({ worktree: 'kept' });
    expect(rig.wanted.list()).toEqual([
      expect.objectContaining({ path: dir, sessionName: 'Held' }),
    ]);
    // Main sweeps again soon, and keeps sweeping while one is wanted.
    expect(rig.retriesAsked).toBe(1);
    expect(rig.service().anySweepRuleOn(rulesFor)).toBe(true);

    const still = await rig.service().sweep();
    expect(still.kept).toEqual([
      expect.objectContaining({ tree: dir, reason: 'Vite is still running in it' }),
    ]);
    expect(rig.wanted.has(dir)).toBe(true);

    running = false;
    const report = await rig.service().sweep();
    expect(report.removed).toEqual([
      expect.objectContaining({ tree: dir, reason: 'Its session was deleted' }),
    ]);
    expect(exists(dir)).toBe(false);
    expect(git(rig.clone, 'branch', '--list', 'consola/held')).toBe('');
    expect(rig.wanted.size).toBe(0);
    expect(rig.service().anySweepRuleOn(rulesFor)).toBe(false);
  });

  it('is wanted when "You delete the session" decided with no box, and a busy session kept it', async () => {
    rig.global = ON;
    const dir = rig.tree('consola/busy');
    const session = rig.session('Busy', dir);
    rig.statuses.set(session.instanceId, 'working');
    expect((await remove(session)).outcome).toMatchObject({ worktree: 'kept' });
    expect(rig.wanted.has(dir)).toBe(true);
    // Its session is gone, so nothing busy keeps it any more.
    expect((await rig.service().sweep()).removed.map((entry) => entry.tree)).toEqual([dir]);
  });

  it('records nothing when the person unticks the box, so the folder stays whatever rule is on', async () => {
    rig.global = { ...ON, settledDays: 3 };
    const dir = rig.tree('consola/kept-on-purpose');
    const session = rig.session('Kept', dir);
    expect((await remove(session, { removeWorktree: false })).outcome).toEqual({
      worktree: 'none',
      branch: 'none',
    });
    expect(rig.wanted.size).toBe(0);
    // Hours later, no session names it: still nobody's to remove but the person's.
    const then = new Date(Date.now() - 2 * 60 * 60_000);
    fs.utimesSync(dir, then, then);
    expect((await rig.service().sweep()).removed).toEqual([]);
    expect(exists(dir)).toBe(true);
  });

  it('is forgotten once a session names it again, or once work in it keeps it', async () => {
    rig.global = DEFAULT_WORKTREE_CLEANUP_RULES;
    const named = rig.tree('consola/named-again');
    const dirty = rig.tree('consola/work-in-it');
    rig.wanted.add(named, 'Gone', NOW);
    rig.wanted.add(dirty, 'Also gone', NOW);
    rig.session('Picked it up', named);
    fs.writeFileSync(path.join(dirty, 'wip.txt'), 'unsaved');
    const report = await rig.service().sweep();
    expect(report.removed).toEqual([]);
    expect(report.kept).toEqual([
      expect.objectContaining({ tree: dirty, reason: '1 file has uncommitted changes' }),
    ]);
    expect(rig.wanted.size).toBe(0);
    expect(exists(named) && exists(dirty)).toBe(true);
  });

  it('stays wanted while the host prepares it or is silent, and is forgotten once a live thread works in it', async () => {
    rig.global = DEFAULT_WORKTREE_CLEANUP_RULES;
    const preparing = rig.tree('consola/preparing');
    const bound = rig.tree('consola/bound');
    for (const dir of [preparing, bound]) rig.wanted.add(dir, 'Gone', NOW);
    // A conversation started in "the previous worktree": its thread works there now.
    const live = rig.session('Live', undefined, 'ws-1', { onMachineHost: true });
    rig.host = {
      worktrees: [{ threadId: live.claudeSessionId, parentThreadId: null, worktreePath: bound }],
      preparing: [preparing],
    };
    const first = await rig.service().sweep();
    expect(first.removed).toEqual([]);
    expect(first.kept.map((entry) => entry.reason).sort()).toEqual([
      '"Live" works in it through its conversation',
      'The machine host is preparing it for a conversation',
    ]);
    expect(rig.wanted.list().map((entry) => entry.path)).toEqual([preparing]);
    rig.host = null;
    expect((await rig.service().sweep()).removed).toEqual([]);
    expect(rig.wanted.has(preparing)).toBe(true);
    // Once the host lets it go, it does; the one a thread took is that thread's.
    rig.host = { worktrees: [], preparing: [] };
    expect((await rig.service().sweep()).removed.map((entry) => entry.tree)).toEqual([preparing]);
    expect(rig.wanted.size).toBe(0);
    expect(exists(bound)).toBe(true);
  });

  it('is asked of the host again right before it goes, so one bound meanwhile stays', async () => {
    rig.global = DEFAULT_WORKTREE_CLEANUP_RULES;
    const first = rig.tree('consola/first');
    const second = rig.tree('consola/second');
    rig.wanted.add(first, 'First', NOW);
    rig.wanted.add(second, 'Second', NOW);
    const live = rig.session('Live', undefined, 'ws-1', { onMachineHost: true });
    rig.hostAnswer = () => ({
      worktrees: fs.existsSync(first)
        ? []
        : [{ threadId: live.claudeSessionId, parentThreadId: null, worktreePath: second }],
      preparing: [],
    });
    const report = await rig.service().sweep();
    expect(report.removed.map((entry) => entry.tree)).toEqual([first]);
    expect(report.kept).toEqual([
      expect.objectContaining({
        tree: second,
        reason: '"Live" works in it through its conversation',
      }),
    ]);
    expect(exists(second)).toBe(true);
    // A thread works in it now: no longer a worktree anyone wants gone.
    expect(rig.wanted.has(second)).toBe(false);
  });
});

describe('a worktree no session names any more', () => {
  const ON: WorktreeCleanupRules = { ...DEFAULT_WORKTREE_CLEANUP_RULES, sessionDeleted: true };
  const exists = (dir: string) => fs.existsSync(dir);
  const rulesFor = (workspace: Workspace) =>
    effectiveWorktreeCleanup(rig.global, workspace.worktreeCleanup);

  it('is never removed by a sweep, whatever rule is on', async () => {
    const dir = rig.orphan('consola/left-behind');
    rig.global = ON;
    // "You delete the session" removes nothing until a session is deleted.
    expect(rig.service().anySweepRuleOn(rulesFor)).toBe(false);
    rig.global = { ...ON, settledDays: 3, prFinished: true };
    expect((await rig.service().sweep()).removed).toEqual([]);
    expect(exists(dir)).toBe(true);
  });

  it('is listed by the preview the person asks for, not by one of rules being turned on', async () => {
    rig.global = DEFAULT_WORKTREE_CLEANUP_RULES;
    const dir = rig.orphan('consola/listed');
    expect((await rig.service().scan({ leftovers: true })).entries).toEqual([
      expect.objectContaining({
        tree: dir,
        sessions: [],
        decision: 'remove',
        reason: 'No session uses it any more',
        leftover: 'orphan',
      }),
    ]);
    expect((await rig.service().scan()).entries).toEqual([]);
    expect((await rig.service().scan({ rulesFor: () => ON })).entries).toEqual([]);
  });

  it('is listed only while every guard lets it go, and says why one stays', async () => {
    rig.global = DEFAULT_WORKTREE_CLEANUP_RULES;
    const used = rig.orphan('consola/used');
    rig.session('Thread', undefined, 'ws-1', { onMachineHost: true, agentCwd: used });
    const preparing = rig.orphan('consola/preparing');
    const bound = rig.orphan('consola/bound');
    const deleted = rig.orphan('consola/deleted');
    const young = rig.orphan('consola/young', 10 * 60_000);
    const dirty = rig.orphan('consola/dirty');
    fs.writeFileSync(path.join(dirty, 'wip.txt'), 'unsaved');
    const then = new Date(Date.now() - 2 * 60 * 60_000);
    fs.utimesSync(dirty, then, then);
    const live = rig.session('Live', undefined, 'ws-1', { onMachineHost: true });
    rig.host = {
      worktrees: [
        { threadId: live.claudeSessionId, parentThreadId: null, worktreePath: bound },
        { threadId: 'thread-of-a-deleted-session', parentThreadId: null, worktreePath: deleted },
      ],
      preparing: [preparing],
    };
    const leftovers = (await rig.service().scan({ leftovers: true })).entries.filter(
      (entry) => entry.leftover === 'orphan',
    );
    expect(leftovers.map((entry) => [path.basename(entry.tree), entry.decision])).toEqual([
      [path.basename(deleted), 'remove'],
      [path.basename(dirty), 'keep'],
    ]);
    for (const dir of [used, preparing, bound, young]) expect(exists(dir)).toBe(true);
    // The host silent: none at all.
    rig.host = null;
    expect(
      (await rig.service().scan({ leftovers: true })).entries.filter((entry) => entry.leftover),
    ).toEqual([]);
  });
});

describe('Clean up now and a worktree no session names', () => {
  const exists = (dir: string) => fs.existsSync(dir);

  it('removes it only once the person confirmed it, by its folder', async () => {
    rig.global = DEFAULT_WORKTREE_CLEANUP_RULES;
    const confirmed = rig.orphan('consola/confirmed');
    const unlisted = rig.orphan('consola/unlisted');
    // A press with nothing confirmed applies the rules alone.
    expect((await rig.service().sweep({ refreshPullRequests: true })).removed).toEqual([]);
    const report = await rig.service().sweep({ orphans: new Set([confirmed]) });
    expect(report.removed).toEqual([
      expect.objectContaining({
        tree: confirmed,
        reason: 'No session uses it any more',
        leftover: 'orphan',
      }),
    ]);
    expect(report.summary).toBe('Removed 1 worktree.');
    expect(exists(confirmed)).toBe(false);
    expect(git(rig.clone, 'branch', '--list', 'consola/confirmed')).toBe('');
    expect(exists(unlisted)).toBe(true);
  });

  it('keeps a confirmed one a session or a live thread took since, or the host cannot vouch for', async () => {
    rig.global = DEFAULT_WORKTREE_CLEANUP_RULES;
    const first = rig.orphan('consola/first');
    const second = rig.orphan('consola/second');
    const silent = rig.orphan('consola/silent');
    const live = rig.session('Live', undefined, 'ws-1', { onMachineHost: true });
    // Once the first is gone, the host binds the second to a live thread ("previous worktree").
    rig.hostAnswer = () => ({
      worktrees: fs.existsSync(first)
        ? []
        : [{ threadId: live.claudeSessionId, parentThreadId: null, worktreePath: second }],
      preparing: [],
    });
    const report = await rig.service().sweep({ orphans: new Set([first, second]) });
    expect(report.removed.map((entry) => entry.tree)).toEqual([first]);
    expect(report.kept).toEqual([
      expect.objectContaining({
        tree: second,
        reason: '"Live" works in it through its conversation',
      }),
    ]);
    rig.hostAnswer = () => null;
    expect((await rig.service().sweep({ orphans: new Set([silent]) })).removed).toEqual([]);
    expect(exists(second) && exists(silent)).toBe(true);
  });
});

describe("the sweep and a run's own checkout (slice 3-B Task 19)", () => {
  const rigs: RunOwnedRig[] = [];
  afterAll(() => {
    for (const made of rigs) made.dispose();
  });
  async function forgotten(): Promise<RunOwnedRig> {
    const made = await new RunOwnedRig().make();
    rigs.push(made);
    made.push();
    // History dropped its run: only the folder's own config says whose it is.
    made.record = null;
    return made;
  }

  it('the history rule is off by default, and removes one once the person turns it on', async () => {
    const made = await forgotten();
    made.rules = DEFAULT_WORKTREE_CLEANUP_RULES;
    expect(await made.service().sweep()).toMatchObject({ removed: [], kept: [] });
    // Another rule on, this one off: kept, and Preview says why.
    made.rules = {
      ...DEFAULT_WORKTREE_CLEANUP_RULES,
      runFinished: { enabled: true, afterMinutes: 0 },
    };
    expect((await made.service().sweep()).removed).toEqual([]);
    expect((await made.service().scan()).entries).toEqual([
      {
        tree: made.dir,
        sessions: [],
        decision: 'keep',
        reason: 'Its automation run is no longer in history',
      },
    ]);
    expect(fs.existsSync(made.dir)).toBe(true);

    made.rules = { ...DEFAULT_WORKTREE_CLEANUP_RULES, runForgotten: true };
    const report = await made.service().sweep();
    expect(report.removed).toEqual([
      {
        tree: made.dir,
        sessions: [],
        decision: 'remove',
        reason: 'Its automation run is no longer in history',
        trigger: 'run-forgotten',
      },
    ]);
    expect(fs.existsSync(made.dir)).toBe(false);
    expect(made.git(made.source, 'rev-parse', '--verify', KEEP_REF)).toBe(made.head);
  });

  it('never touches one whose run is open, nor one in a workspace whose cleanup is off', async () => {
    const made = await forgotten();
    made.record = { endedAt: null };
    made.rules = {
      ...DEFAULT_WORKTREE_CLEANUP_RULES,
      runFinished: { enabled: true, afterMinutes: 0 },
      runForgotten: true,
    };
    expect((await made.service().scan()).entries[0]).toMatchObject({
      decision: 'keep',
      reason: 'Its automation run is still open',
    });
    expect((await made.service().sweep()).removed).toEqual([]);
    made.record = null;
    made.rules = null;
    expect(await made.service().sweep()).toMatchObject({ removed: [], kept: [] });
    expect(fs.existsSync(made.dir)).toBe(true);
  });
});
