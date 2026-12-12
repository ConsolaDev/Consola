// @effect-diagnostics nodeBuiltinImport:off - A temporary branch's digits and a command's id are random.
/**
 * A conversation's own worktree (the machine host's, started with a worktrees folder): the host
 * makes it, binds the conversation's thread to it, and lets the thread's run start there.
 *
 * - **A first message that asks for one** (`defer_start`, `@consola/conversation/worktrees`'
 *   `ConversationWorkspaceStart`) is let through only where `decideWorkspaceStart` says
 *   (`OpenWorktrees.check`). The orchestration then holds its run `preparing`, and the session's
 *   watcher (`watch`) prepares it: a new worktree on a temporary `consola/<8 hex>` branch, from the
 *   base (fetched first where `startFromOrigin` asks and a remote has it), in a folder of its own
 *   directly under the worktrees folder, claimed before git makes it; the thread bound to it
 *   (`thread.metadata.update`, compare-and-set on no worktree); the branch renamed from the first
 *   message (the thread's own instance, from the project's root, at most twenty seconds), while it
 *   is still the temporary one; then the run let go (`prepared-run.release`). An existing worktree
 *   must be a worktree of the same repository directly under the worktrees folder, by its real
 *   path; it is bound with its branch and let go. Whatever fails or is cancelled before the run is
 *   let go takes back what this preparation made (the worktree, with `force` since no agent ran in
 *   it, and its branch) and the binding, then fails the run in words, or lets it start in the
 *   session's own folder where the person chose that.
 * - **The setup card's actions** (`OpenWorktrees.act`): cancel, retry, or the current checkout.
 * - **The agent's tools** (`callTool`): `consola_worktree_handoff` moves a conversation in its own
 *   folder to a new worktree and queues its continuation there, one handoff per thread at a time;
 *   `consola_worktree_status` and `consola_worktree_list` read.
 * - **What main reads** (`paths`): every thread's worktree in the record, and the folders a
 *   preparation or a handoff has claimed but not yet bound or removed.
 *
 * The host never writes or reads the orchestration's own worktrees folder setting
 * (`worktreesDirectory`), and never restores a worktree that went missing: every folder is named
 * here, under main's worktrees folder, and only main rebuilds one a session names. Git runs with the
 * repository's hooks off: a hook of a freshly fetched branch never runs.
 */
import { randomBytes, randomUUID } from 'node:crypto';
import { CommandId, MessageId } from '@consola/conversation';
import type {
  ChatAttachment,
  ModelSelection,
  OrchestrationV2Command,
  OrchestrationV2Run,
  OrchestrationV2ThreadProjection,
  ProjectId,
  RunId,
  ThreadId,
} from '@consola/conversation';
import { readConversationWorkspaceStart } from '@consola/conversation/worktrees';
import type {
  WorktreeSetupAction,
  WorktreeSetupActionResult,
  WorktreeSetupStageId,
} from '@consola/conversation/worktrees';
import * as Cause from 'effect/Cause';
import * as Context from 'effect/Context';
import * as Effect from 'effect/Effect';
import * as Fiber from 'effect/Fiber';
import * as FileSystem from 'effect/FileSystem';
import * as Option from 'effect/Option';
import * as Path from 'effect/Path';
import * as Result from 'effect/Result';
import * as Schema from 'effect/Schema';
import type * as Scope from 'effect/Scope';
import * as Semaphore from 'effect/Semaphore';
import * as Stream from 'effect/Stream';
import type * as Types from 'effect/Types';
import * as Orchestrator from '@consola/orchestration/orchestration-v2/Orchestrator.ts';
import * as ProjectionStore from '@consola/orchestration/orchestration-v2/ProjectionStore.ts';
import * as WorktreeSetupTracker from '@consola/orchestration/project/WorktreeSetupTracker.ts';
import * as TextGeneration from '@consola/orchestration/textGeneration/TextGeneration.ts';
import * as GitVcsDriver from '@consola/orchestration/vcs/GitVcsDriver.ts';
import { hostCommandId, hostMessageId } from '../core/commandPolicy.ts';
import { toolError } from '../core/mcpProtocol.ts';
import type { ToolAnswer } from '../core/mcpProtocol.ts';
import {
  BRANCH_NAME_TIMEOUT,
  BRANCH_NAMING,
  consolaBranch,
  decideWorkspaceStart,
  HANDOFF_SETTLE_TIMEOUT,
  handoffAnswer,
  handoffItemIds,
  handoffSettled,
  listAnswer,
  readHandoffArgs,
  readListArgs,
  repositoryFolderName,
  statusAnswer,
  temporaryBranch,
  WORKTREE_HANDOFF_TOOL,
  WORKTREE_LIST_TOOL,
  WORKTREE_STATUS_TOOL,
  WORKTREE_TOOLS,
  worktreeFolderName,
  withCollisionSuffix,
} from '../core/worktrees.ts';
import type { Composition, OpenWorktrees, ThreadHandle } from './threadRuntime.ts';
import type { ExtraTools } from './consolaMcp.ts';

/** Whether a cause is an interruption alone, which then carries none of the effect's failures. */
const interruptsOnly = <E>(cause: Cause.Cause<E>): cause is Cause.Cause<never> =>
  Cause.hasInterruptsOnly(cause);

/** Passes every cause to its handler but an interruption alone, which goes on as it is. */
const exceptInterrupts = <E>(
  cause: Cause.Cause<E>,
): Result.Result<Cause.Cause<E>, Cause.Cause<never>> =>
  interruptsOnly(cause) ? Result.fail(cause) : Result.succeed(cause);

/** A thread's binding to its worktree, as the host dispatches it. */
type ThreadMetadataUpdate = Extract<OrchestrationV2Command, { type: 'thread.metadata.update' }>;

/** What a preparation made and did, which a failure takes back. */
interface PreparationMade {
  folder: string | null;
  branch: string | null;
  claimed: string | null;
  bound: string | null;
  released: boolean;
}

/** What a handoff made, and whether it handed the folder over to the move. */
interface HandoffMade {
  folder: string | null;
  handedOver: boolean;
}

/** One open session, as the worktree host reads it: its thread, its folder and its handle. */
export interface WorktreeSession {
  readonly threadId: ThreadId;
  /** The session's folder: its project's root, which never moves. */
  readonly projectRoot: string;
  readonly handle: ThreadHandle;
}

/**
 * The folder a session's conversation works in now: its thread's worktree, else the session's
 * folder. What reads the conversation's checkout follows it (Consola's `consola_show_changes`, the
 * composer's `@` menu); the project, and the folder answer, stay keyed on the session's folder.
 */
export const conversationFolder = (session: {
  readonly cwd: string;
  readonly handle: Pick<ThreadHandle, 'snapshot'>;
}): string => session.handle.snapshot().thread.worktreePath ?? session.cwd;

/** What `GET /machine/worktrees` answers desktop main (`paths`). */
export interface MachineWorktrees {
  /** Every thread in the record that names a worktree, archived ones included. */
  readonly worktrees: ReadonlyArray<{
    readonly threadId: string;
    readonly parentThreadId: string | null;
    readonly worktreePath: string;
  }>;
  /** Folders a preparation or a handoff has claimed and not yet bound or removed. */
  readonly preparing: readonly string[];
}

export interface WorktreeHost {
  /** The folder every worktree is made in, directly. */
  readonly worktreesDir: string;
  /** What each session's `OpenPolicy.worktrees` is. */
  readonly open: OpenWorktrees;
  /**
   * Follows a session's thread in the caller's scope (the session's), and prepares each run that
   * turns `preparing`, once per time it does; cancels the preparation of a run the person stopped.
   * A run found `preparing` with no preparation under way (after a restart) is prepared again, or
   * let go where its worktree is bound and there.
   */
  readonly watch: (session: WorktreeSession) => Effect.Effect<void, never, Scope.Scope>;
  /** The worktree tools (`WORKTREE_TOOLS`) for the session that called, if it is one. */
  readonly tools: (sessionOf: (threadId: ThreadId) => WorktreeSession | undefined) => ExtraTools;
  /** What main reads of the worktrees (`MachineWorktrees`). */
  readonly paths: Effect.Effect<MachineWorktrees, ProjectionStore.ProjectionStoreV2Error>;
}

/** A step of a preparation or a handoff that failed, in words. */
class WorktreeStepFailed extends Schema.TaggedError<WorktreeStepFailed>()('WorktreeStepFailed', {
  words: Schema.String,
}) {
  override get message(): string {
    return this.words;
  }
}

/** The longest failure a run or a tool's answer carries. */
const WORDS_MAX = 1000;

/** What went wrong, in words, never empty. */
const wordsOf = (cause: Cause.Cause<unknown>): string => {
  const error = Cause.squash(cause);
  const text =
    error instanceof Error && error.message.trim() !== '' ? error.message.trim() : String(error);
  const clipped = text.length > WORDS_MAX ? `${text.slice(0, WORDS_MAX - 1)}…` : text;
  return clipped.trim() === '' ? 'The worktree could not be made.' : clipped;
};

/** Eight random hex digits, a temporary branch's. */
const hex8 = (): string => randomBytes(4).toString('hex');

/**
 * How a live preparation ends when it is interrupted, by whom asked: the card's cancel, the card's
 * current checkout, the person's Stop of the run (`stop`), or the run interrupted elsewhere.
 */
type Ending = 'none' | 'cancel' | 'current-checkout' | 'stop' | 'stopped';

/** What a run whose preparation the person stopped fails with. */
const STOPPED_WORDS = 'Stopped before the agent started: the worktree was not made.';

type LivePreparation = {
  readonly runId: RunId;
  fiber: Fiber.Fiber<unknown, unknown> | null;
  ending: Ending;
};

/** A run that waited on a worktree that failed or was cancelled: what the card may retry. */
const failedPreparation = (
  projection: OrchestrationV2ThreadProjection,
): OrchestrationV2Run | undefined =>
  projection.runs
    .filter(
      (run) =>
        run.status === 'failed' && run.startedAt === null && run.workspacePreparation !== undefined,
    )
    .sort((left, right) => left.ordinal - right.ordinal)
    .at(-1);

/**
 * The stages a new worktree's card shows: never `submodules`, which no worktree here runs
 * (`NO_SUBMODULES`).
 */
const NEW_WORKTREE_STAGES: readonly WorktreeSetupStageId[] = ['fetch', 'checkout', 'agent'];

/**
 * A worktree the host makes checks out no submodule. Main keeps a tree with a repository nested
 * in it, and never forces a removal git refuses for a submodule, so a checked-out submodule would
 * keep every such tree for good; nor does a freshly fetched `.gitmodules` choose what is cloned
 * from where. An agent that needs them runs `git submodule update --init` itself (and main then
 * keeps that tree, as any with a nested repository).
 */
const NO_SUBMODULES = 'none';

/**
 * Renames a new worktree's temporary branch to `named` while the thread is still bound to it on
 * that branch (`stillBound`), then records it on the thread (`record`, a compare-and-set on both).
 * The name git took (it picks a free one) is remembered (`renamed`) in the same uninterruptible
 * region as the rename, so a cancel takes back the branch that exists. A rename git refuses keeps
 * the temporary branch (null); a record that fails after it is the preparation's failure, which
 * takes back the renamed branch.
 */
export const renameTemporaryBranch = <E1, E2>(
  ports: {
    readonly stillBound: Effect.Effect<boolean>;
    readonly rename: (to: string) => Effect.Effect<string, E1>;
    readonly renamed: (branch: string) => void;
    readonly record: (branch: string) => Effect.Effect<void, E2>;
  },
  named: string,
): Effect.Effect<string | null, E2> =>
  Effect.gen(function* () {
    if (!(yield* ports.stillBound)) return null;
    const branch = yield* ports.rename(named).pipe(
      Effect.tap((taken) => Effect.sync(() => ports.renamed(taken))),
      Effect.uninterruptible,
      Effect.map((taken): string | null => taken),
      Effect.catchCauseFilter(exceptInterrupts, (cause) =>
        Effect.logWarning(
          `A worktree keeps its temporary branch: it could not be renamed to ${named}.`,
          cause,
        ).pipe(Effect.as(null)),
      ),
    );
    if (branch === null) return null;
    yield* ports.record(branch);
    return branch;
  });

/**
 * Takes back a worktree this host made: removes it, then deletes its branch whether or not the
 * removal went through; each failure is logged, never thrown.
 */
export const takeBackWorktree = <E1, E2>(input: {
  readonly removeWorktree: Effect.Effect<void, E1>;
  readonly deleteBranch: Effect.Effect<void, E2> | null;
  readonly folder: string;
}): Effect.Effect<void> =>
  Effect.gen(function* () {
    yield* input.removeWorktree.pipe(
      Effect.catchCause((cause) =>
        Effect.logWarning(
          `The worktree ${input.folder} this host made could not be removed.`,
          cause,
        ),
      ),
    );
    if (input.deleteBranch !== null) {
      yield* input.deleteBranch.pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning(
            `The branch of the worktree ${input.folder} could not be deleted.`,
            cause,
          ),
        ),
      );
    }
  });

/**
 * The worktree host over a built composition (its orchestrator, git driver, text generation and
 * setup tracker), making every worktree directly in `worktreesDir`.
 */
export const makeWorktreeHost = Effect.fn('makeWorktreeHost')(function* (
  context: Composition,
  options: { readonly worktreesDir: string },
) {
  const orchestrator = Context.get(context, Orchestrator.OrchestratorV2);
  const git = Context.get(context, GitVcsDriver.GitVcsDriver);
  const textGeneration = Context.get(context, TextGeneration.TextGeneration);
  const tracker = Context.get(context, WorktreeSetupTracker.WorktreeSetupTracker);
  const projections = Context.get(context, ProjectionStore.ProjectionStoreV2);
  const fileSystem = Context.get(context, FileSystem.FileSystem);
  const path = Context.get(context, Path.Path);
  const worktreesDir = path.resolve(options.worktreesDir);

  /** Folders claimed and not yet bound or removed (`MachineWorktrees.preparing`). */
  const claims = new Set<string>();
  /** The preparation under way for each thread. */
  const live = new Map<ThreadId, LivePreparation>();
  /** Runs whose next preparation lets them start in the session's own folder. */
  const releaseInPlace = new Set<RunId>();
  /** One handoff per thread at a time. */
  const handoffLocks = new Map<ThreadId, Semaphore.Semaphore>();
  /** Threads a handoff answered for and has not yet moved (or taken back). */
  const pendingHandoffs = new Set<ThreadId>();
  /** Where a handoff's move waits for its call to finish: the host's own lifetime. */
  const hostScope = yield* Effect.scope;

  // Every git command here runs with the repository's hooks off.
  const noHooks = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    effect.pipe(Effect.provideService(GitVcsDriver.RepositoryHooks, { _tag: 'none' }));

  /** A git command's trimmed output, or null where it failed. */
  const gitLine = (cwd: string, args: readonly string[]) =>
    noHooks(
      git.execute({
        operation: 'ConsolaWorktrees.read',
        cwd,
        args,
        allowNonZeroExit: true,
        timeoutMs: 10_000,
      }),
    ).pipe(
      Effect.map((result) => (Number(result.exitCode) === 0 ? result.stdout.trim() : null)),
      Effect.orElseSucceed((): string | null => null),
    );

  const realPath = (target: string) =>
    fileSystem.realPath(target).pipe(Effect.orElseSucceed(() => path.resolve(target)));

  const exists = (target: string) =>
    fileSystem.exists(target).pipe(Effect.orElseSucceed(() => false));

  /** A folder's repository as git reads it: its top folder, git folder and common git folder. */
  const repositoryOf = Effect.fn('ConsolaWorktrees.repositoryOf')(function* (folder: string) {
    const [top, gitDir, commonDir] = yield* Effect.all(
      [
        gitLine(folder, ['rev-parse', '--path-format=absolute', '--show-toplevel']),
        gitLine(folder, ['rev-parse', '--path-format=absolute', '--git-dir']),
        gitLine(folder, ['rev-parse', '--path-format=absolute', '--git-common-dir']),
      ],
      { concurrency: 'unbounded' },
    );
    if (top === null || gitDir === null || commonDir === null) return null;
    return {
      top: yield* realPath(top),
      gitDir: yield* realPath(gitDir),
      commonDir: yield* realPath(commonDir),
    };
  });

  /** What the session's folder is to git. */
  const folderKind = Effect.fn('ConsolaWorktrees.folderKind')(function* (folder: string) {
    const repository = yield* repositoryOf(folder);
    if (repository === null) return 'not-a-repository';
    if (repository.top !== (yield* realPath(folder))) return 'below-top-level';
    return repository.gitDir === repository.commonDir ? 'top-level' : 'linked-worktree';
  });

  /**
   * An existing worktree a conversation may start in: a worktree of the project's repository
   * (its own top folder, not the repository's main checkout), directly under the worktrees folder,
   * both by their real paths; with its branch. Else why not, in words.
   */
  const existingWorktree = Effect.fn('ConsolaWorktrees.existingWorktree')(function* (
    projectRoot: string,
    asked: string,
  ) {
    if (!path.isAbsolute(asked)) {
      return { refused: 'An existing worktree is named by its absolute path.' } as const;
    }
    if (!(yield* exists(asked))) return { refused: `There is no folder at ${asked}.` } as const;
    const real = yield* realPath(asked);
    if (path.dirname(real) !== (yield* realPath(worktreesDir))) {
      return {
        refused: `${asked} is not one of Consola's worktrees: it is not directly in ${worktreesDir}.`,
      } as const;
    }
    const [own, root] = yield* Effect.all([repositoryOf(real), repositoryOf(projectRoot)], {
      concurrency: 'unbounded',
    });
    if (
      own === null ||
      root === null ||
      own.top !== real ||
      own.gitDir === own.commonDir ||
      own.commonDir !== root.commonDir
    ) {
      return { refused: `${asked} is not a worktree of this conversation's repository.` } as const;
    }
    const branch = yield* noHooks(git.readCurrentBranch(real)).pipe(
      Effect.orElseSucceed((): string | null => null),
    );
    return { path: real, branch } as const;
  });

  /** Runs a command of the host's own on the thread, its failure in words. */
  const dispatch = (command: OrchestrationV2Command) =>
    orchestrator
      .dispatch(command)
      .pipe(
        Effect.catchCauseFilter(exceptInterrupts, (cause) =>
          Effect.fail(new WorktreeStepFailed({ words: wordsOf(cause) })),
        ),
      );

  /**
   * A branch name for `message`, generated on the thread's own instance from the project's root
   * (a worktree's settings never load for it), under `consola/`; null when none came within
   * `BRANCH_NAME_TIMEOUT`.
   */
  const generatedBranch = (input: {
    readonly projectRoot: string;
    readonly projectId: ProjectId;
    readonly modelSelection: ModelSelection;
    readonly message: string;
    readonly attachments: readonly ChatAttachment[];
  }) =>
    textGeneration
      .generateBranchName({
        naming: BRANCH_NAMING,
        cwd: input.projectRoot,
        message: input.message,
        attachments: input.attachments,
        modelSelection: input.modelSelection,
        projectId: input.projectId,
        instanceOnly: true,
      })
      .pipe(
        // With the composition's services, as the orchestration's own workers run text
        // generation: a harness's may read them from where it runs (Claude's read the file system).
        Effect.provideContext(context),
        Effect.timeoutOption(BRANCH_NAME_TIMEOUT),
        Effect.map((named) => (Option.isSome(named) ? consolaBranch(named.value.branch) : null)),
        Effect.catchCauseFilter(exceptInterrupts, (cause) =>
          Effect.logWarning('A worktree branch name could not be generated.', cause).pipe(
            Effect.as(null),
          ),
        ),
      );

  /** Whether `branch` exists in the repository at `cwd`. */
  const branchExists = (cwd: string, branch: string) =>
    gitLine(cwd, ['rev-parse', '--verify', '--quiet', `refs/heads/${branch}`]).pipe(
      Effect.map((line) => line !== null),
    );

  /**
   * Claims a free folder for a new worktree of `branch`, directly in the worktrees folder: one
   * nothing is at and nothing else here claimed (`-2`, `-3`… past those). Released by the caller,
   * once the folder is bound or removed.
   */
  const claimFolder = Effect.fn('ConsolaWorktrees.claimFolder')(function* (
    projectRoot: string,
    branch: string,
  ) {
    const repository = yield* repositoryOf(projectRoot);
    const name = worktreeFolderName({
      repository: repositoryFolderName(path.basename(projectRoot)),
      branch,
      commonDir: repository?.commonDir ?? projectRoot,
    });
    for (let attempt = 1; ; attempt += 1) {
      const folder = path.join(worktreesDir, withCollisionSuffix(name, attempt));
      if (claims.has(folder) || (yield* exists(folder))) continue;
      claims.add(folder);
      return folder;
    }
  });

  /** The repository's remote base for `baseRef`, fetched, or the local one. */
  const startPoint = Effect.fn('ConsolaWorktrees.startPoint')(function* (
    projectRoot: string,
    baseRef: string,
    startFromOrigin: boolean,
    onFetch?: (
      status: 'running' | 'skipped' | 'done' | 'warning',
      detail?: string,
    ) => Effect.Effect<void>,
  ) {
    const local = { startRef: baseRef, baseRefName: baseRef };
    const remote = startFromOrigin
      ? yield* noHooks(git.resolveWorktreeBaseRemote({ cwd: projectRoot, refName: baseRef }))
      : null;
    if (remote === null) {
      if (onFetch !== undefined) yield* onFetch('skipped');
      return local;
    }
    if (onFetch !== undefined) yield* onFetch('running');
    const fetched = yield* noHooks(
      git.fetchWorktreeBaseCommit({ cwd: projectRoot, refName: baseRef, remote }),
    ).pipe(Effect.result);
    if (fetched._tag === 'Failure') {
      // The remote could not be reached: its branch as last fetched, else the local base, rather
      // than no worktree at all.
      const tracking = `refs/remotes/${remote.remoteName}/${remote.branchName}`;
      const known =
        (yield* gitLine(projectRoot, [
          'rev-parse',
          '--verify',
          '--quiet',
          `${tracking}^{commit}`,
        ])) !== null;
      yield* Effect.logWarning(
        `The base ${baseRef} could not be fetched; the worktree starts from ${known ? tracking : baseRef}.`,
        fetched.failure,
      );
      if (onFetch !== undefined) {
        yield* onFetch(
          'warning',
          `Could not reach ${remote.remoteName}; started from ${known ? 'its last fetched copy' : 'the local branch'}.`,
        );
      }
      return known ? { startRef: tracking, baseRefName: tracking } : local;
    }
    if (onFetch !== undefined) yield* onFetch('done');
    // A base with no counterpart on the remote starts from the local one.
    return fetched.success === null
      ? local
      : {
          startRef: fetched.success.commitSha,
          baseRefName: `refs/remotes/${fetched.success.remoteRefName}`,
        };
  });

  /** Removes a worktree this host made, and its branch; nothing it did not make. */
  const removeMade = (projectRoot: string, folder: string, branch: string | null) =>
    takeBackWorktree({
      removeWorktree: noHooks(git.removeWorktree({ cwd: projectRoot, path: folder, force: true })),
      deleteBranch:
        branch === null
          ? null
          : noHooks(git.deleteLocalBranch({ cwd: projectRoot, refName: branch, force: true })),
      folder,
    });

  /** Whether the run is still waiting on its workspace. */
  const stillPreparing = (threadId: ThreadId, runId: RunId) =>
    orchestrator.getThreadSnapshot(threadId).pipe(
      Effect.map(({ projection }) =>
        projection.runs.some((run) => run.id === runId && run.status === 'preparing'),
      ),
      Effect.orElseSucceed(() => false),
    );

  /** Prepares one `preparing` run of the session's thread (see the module's comment). */
  const runPreparation = (session: WorktreeSession, entry: LivePreparation) =>
    Effect.gen(function* () {
      const { threadId, projectRoot } = session;
      const runId = entry.runId;
      const preparation = randomUUID().slice(0, 8);
      const commandId = (step: string) =>
        CommandId.make(hostCommandId(threadId, `worktree:${runId}:${preparation}:${step}`));
      const release = dispatch({
        type: 'prepared-run.release',
        commandId: commandId('release'),
        threadId,
        runId,
      }).pipe(Effect.uninterruptible);
      const fail = (words: string) =>
        dispatch({
          type: 'prepared-run.fail',
          commandId: commandId('fail'),
          threadId,
          runId,
          failure: { class: 'validation_error', message: words, code: null, retryable: false },
        }).pipe(
          Effect.catchCause((cause) =>
            Effect.logWarning(`Run ${runId}'s worktree failure could not be recorded.`, cause),
          ),
        );
      const unbind = (from: string, step: string) =>
        dispatch({
          type: 'thread.metadata.update',
          commandId: commandId(step),
          threadId,
          worktreePath: null,
          branch: null,
          expectedWorktreePath: from,
        });

      const { projection } = yield* orchestrator.getThreadSnapshot(threadId);
      const run = projection.runs.find((candidate) => candidate.id === runId);
      if (run === undefined || run.status !== 'preparing') return;
      const bound = projection.thread.worktreePath;
      // The person chose the current checkout after the worktree failed.
      if (releaseInPlace.delete(runId)) {
        if (bound !== null) yield* unbind(bound, 'unbind-for-checkout');
        yield* release;
        return;
      }
      const strategy = readConversationWorkspaceStart(run.workspacePreparation);
      if (strategy === null) {
        yield* fail('This host prepares only a new worktree, or an existing one.');
        return;
      }
      if (bound !== null) {
        // Bound before a restart, or by an earlier try: let it go there if it is still there.
        if (yield* exists(bound)) {
          yield* release;
          return;
        }
        yield* unbind(bound, 'unbind-missing');
      }

      const made: PreparationMade = {
        folder: null,
        branch: null,
        claimed: null,
        bound: null,
        released: false,
      };
      const bind = (worktreePath: string, branch: string | null) =>
        dispatch({
          type: 'thread.metadata.update',
          commandId: commandId('bind'),
          threadId,
          worktreePath,
          branch,
          expectedWorktreePath: null,
        }).pipe(
          Effect.tap(() =>
            Effect.sync(() => {
              made.bound = worktreePath;
            }),
          ),
          Effect.uninterruptible,
        );
      const letGo = Effect.gen(function* () {
        yield* tracker.markUncancellable(threadId);
        yield* tracker.stageStatus(threadId, 'agent', 'running');
        yield* release.pipe(
          Effect.tap(() =>
            Effect.sync(() => {
              made.released = true;
            }),
          ),
        );
        if (made.claimed !== null) claims.delete(made.claimed);
        yield* tracker.stageStatus(threadId, 'agent', 'done');
        yield* tracker.finish(threadId, 'done');
      });

      const prepare =
        strategy.type === 'existing_worktree'
          ? Effect.gen(function* () {
              yield* tracker.begin({
                threadId,
                branch: null,
                baseRef: null,
                stages: ['agent'],
                fiber: yield* Effect.fiber,
              });
              const existing = yield* existingWorktree(projectRoot, strategy.worktreePath);
              if ('refused' in existing) {
                return yield* new WorktreeStepFailed({ words: existing.refused });
              }
              yield* bind(existing.path, existing.branch);
              yield* letGo;
            })
          : Effect.gen(function* () {
              const temporary = temporaryBranch(hex8());
              yield* tracker.begin({
                threadId,
                branch: temporary,
                baseRef: strategy.baseRef,
                stages: NEW_WORKTREE_STAGES,
                fiber: yield* Effect.fiber,
              });
              const message = projection.messages.find(
                (candidate) => candidate.id === run.userMessageId,
              );
              // Named while the worktree is made; the run waits for it `BRANCH_NAME_TIMEOUT` at most.
              const naming =
                message === undefined
                  ? null
                  : yield* generatedBranch({
                      projectRoot,
                      projectId: projection.thread.projectId,
                      modelSelection: run.modelSelection,
                      message: message.text,
                      attachments: message.attachments,
                    }).pipe(Effect.forkChild);
              yield* dispatch({
                type: 'prepared-run.progress',
                commandId: commandId('progress'),
                threadId,
                runId,
                phase: 'worktree',
              });
              const { startRef, baseRefName } = yield* startPoint(
                projectRoot,
                strategy.baseRef,
                strategy.startFromOrigin,
                (status, detail) => tracker.stageStatus(threadId, 'fetch', status, detail),
              );
              // Claimed before git makes it, so main never takes it for an orphan.
              const folder = yield* claimFolder(projectRoot, temporary);
              made.claimed = folder;
              yield* tracker.stageStatus(threadId, 'checkout', 'running');
              yield* noHooks(
                git.createWorktree(
                  {
                    cwd: projectRoot,
                    refName: startRef,
                    newRefName: temporary,
                    baseRefName,
                    path: folder,
                  },
                  {
                    // Named here, never read from a project file.
                    submodules: NO_SUBMODULES,
                    progress: {
                      onWorktreeClaimed: (claimed) =>
                        Effect.sync(() => {
                          made.folder = claimed;
                          made.branch = temporary;
                        }),
                      onCheckoutProgress: (progress) =>
                        tracker.stage(threadId, 'checkout', { percent: progress.percent }),
                    },
                  },
                ),
              );
              made.folder = folder;
              made.branch = temporary;
              yield* tracker.update(threadId, (snapshot) => ({
                ...snapshot,
                worktreePath: folder,
                branch: temporary,
              }));
              yield* tracker.stageStatus(threadId, 'checkout', 'done');
              yield* bind(folder, temporary);
              // Renamed from the first message while the branch is still the temporary one.
              const named = naming === null ? null : yield* Fiber.join(naming);
              if (named !== null && named !== temporary) {
                const renamed = yield* renameTemporaryBranch(
                  {
                    stillBound: orchestrator.getThreadSnapshot(threadId).pipe(
                      Effect.map(
                        ({ projection: now }) =>
                          now.thread.branch === temporary && now.thread.worktreePath === folder,
                      ),
                      Effect.orElseSucceed(() => false),
                    ),
                    rename: (to) =>
                      noHooks(
                        git.renameBranch({ cwd: folder, oldBranch: temporary, newBranch: to }),
                      ).pipe(Effect.map((result) => result.branch)),
                    renamed: (taken) => {
                      made.branch = taken;
                    },
                    record: (taken) =>
                      dispatch({
                        type: 'thread.metadata.update',
                        commandId: commandId('rename'),
                        threadId,
                        branch: taken,
                        worktreePath: folder,
                        expectedBranch: temporary,
                        expectedWorktreePath: folder,
                      }).pipe(Effect.asVoid),
                  },
                  named,
                );
                if (renamed !== null) {
                  yield* tracker.update(threadId, (snapshot) => ({ ...snapshot, branch: renamed }));
                }
              }
              yield* letGo;
            });

      yield* prepare.pipe(
        Effect.onError((cause) =>
          Effect.gen(function* () {
            const interrupted = Cause.hasInterruptsOnly(cause);
            yield* tracker.finish(
              threadId,
              interrupted ? 'cancelled' : 'failed',
              interrupted ? null : wordsOf(cause),
            );
            // No agent ran in what this preparation made: take it back, and the binding.
            if (!made.released) {
              if (made.folder !== null) yield* removeMade(projectRoot, made.folder, made.branch);
              if (made.bound !== null) {
                yield* unbind(made.bound, 'unbind').pipe(
                  Effect.catchCause((unbound) =>
                    Effect.logWarning(`Thread ${threadId} stays bound to ${made.bound}.`, unbound),
                  ),
                );
              }
            }
            if (made.claimed !== null) claims.delete(made.claimed);
            if (made.released || !(yield* stillPreparing(threadId, runId))) return;
            if (entry.ending === 'current-checkout') {
              yield* release.pipe(
                Effect.catchCause((released) =>
                  Effect.logWarning(
                    `Run ${runId} could not start in the session's folder.`,
                    released,
                  ),
                ),
              );
            } else if (entry.ending === 'cancel') {
              yield* fail('The worktree was cancelled.');
            } else if (entry.ending === 'stop') {
              yield* fail(STOPPED_WORDS);
            } else if (!interrupted) {
              yield* fail(wordsOf(cause));
            }
            // Interrupted with no ending (the session closed, the host stopping): the run waits,
            // and is prepared again when its session opens.
          }),
        ),
      );
    }).pipe(
      Effect.catchCause((cause) =>
        Cause.hasInterruptsOnly(cause)
          ? Effect.void
          : Effect.logWarning(
              `A worktree preparation of thread ${session.threadId} failed.`,
              cause,
            ),
      ),
    );

  /** Starts preparing `runId` in `scope`, unless the thread has a preparation under way. */
  const startPreparation = Effect.fn('ConsolaWorktrees.startPreparation')(function* (
    session: WorktreeSession,
    runId: RunId,
    scope: Scope.Scope,
  ) {
    if (live.has(session.threadId)) return;
    const entry: LivePreparation = { runId, fiber: null, ending: 'none' };
    live.set(session.threadId, entry);
    entry.fiber = yield* runPreparation(session, entry).pipe(
      Effect.ensuring(
        Effect.sync(() => {
          if (live.get(session.threadId) === entry) live.delete(session.threadId);
        }),
      ),
      Effect.forkIn(scope),
    );
  });

  const watch = Effect.fn('ConsolaWorktrees.watch')(function* (session: WorktreeSession) {
    const scope = yield* Effect.scope;
    const statuses = new Map<RunId, OrchestrationV2Run['status']>();
    yield* session.handle.snapshots().pipe(
      Stream.runForEach((projection) =>
        Effect.gen(function* () {
          for (const run of projection.runs) {
            const before = statuses.get(run.id);
            statuses.set(run.id, run.status);
            if (run.status === 'preparing' && before !== 'preparing') {
              yield* startPreparation(session, run.id, scope);
            } else if (run.status === 'interrupted' && before === 'preparing') {
              // The person stopped the run while its worktree was made.
              const entry = live.get(session.threadId);
              if (entry?.runId === run.id && entry.fiber !== null) {
                entry.ending = 'stopped';
                yield* Fiber.interrupt(entry.fiber).pipe(Effect.forkIn(scope));
              }
            }
          }
        }),
      ),
      Effect.catchCause((cause) =>
        Cause.hasInterruptsOnly(cause)
          ? Effect.void
          : Effect.logError(`Thread ${session.threadId}'s worktree watcher stopped.`, cause),
      ),
      Effect.forkIn(scope),
    );
  });

  /** Interrupts the live preparation as `ending` asks: false when none can be stopped now. */
  const stopPreparation = Effect.fn('ConsolaWorktrees.stopPreparation')(function* (
    threadId: ThreadId,
    ending: Ending,
  ) {
    const entry = live.get(threadId);
    if (entry === undefined) return false;
    const before = entry.ending;
    entry.ending = ending;
    // The tracker refuses once the run is being let go (`markUncancellable`).
    const cancelled = yield* tracker.cancel(threadId);
    if (!cancelled) entry.ending = before;
    return cancelled;
  });

  const stop = Effect.fn('ConsolaWorktrees.stop')(
    function* (input: Parameters<OpenWorktrees['stop']>[0]) {
      const { threadId, runId } = input;
      const { projection } = yield* orchestrator.getThreadSnapshot(threadId);
      const run = projection.runs.find((candidate) => candidate.id === runId);
      if (run?.status !== 'preparing' || run.workspacePreparation === undefined) {
        return 'not-preparing' as const;
      }
      const entry = live.get(threadId);
      if (entry?.runId === runId) {
        // Its preparation takes back what it made, then fails the run (`STOPPED_WORDS`).
        return (yield* stopPreparation(threadId, 'stop'))
          ? ('stopped' as const)
          : ('not-preparing' as const);
      }
      // No preparation under way (before the watcher found it): nothing was made yet.
      yield* dispatch({
        type: 'prepared-run.fail',
        commandId: CommandId.make(
          hostCommandId(threadId, `worktree:${runId}:${randomUUID().slice(0, 8)}:stop`),
        ),
        threadId,
        runId,
        failure: {
          class: 'validation_error',
          message: STOPPED_WORDS,
          code: null,
          retryable: false,
        },
      });
      return 'stopped' as const;
    },
    Effect.orElseSucceed(() => 'not-preparing' as const),
  );

  const act = (input: {
    readonly threadId: ThreadId;
    readonly projectRoot: string;
    readonly action: WorktreeSetupAction;
  }): Effect.Effect<WorktreeSetupActionResult> =>
    Effect.gen(function* () {
      const { threadId, action } = input;
      const refused = (reason: string): WorktreeSetupActionResult => ({ applied: false, reason });
      if (action === 'cancel') {
        return (yield* stopPreparation(threadId, 'cancel'))
          ? { applied: true }
          : refused(
              live.has(threadId)
                ? 'The worktree is ready: the agent is starting.'
                : 'No worktree is being made now.',
            );
      }
      if (live.has(threadId)) {
        if (action === 'retry') return refused('The worktree is still being made.');
        return (yield* stopPreparation(threadId, 'current-checkout'))
          ? { applied: true }
          : refused('The worktree is ready: the agent is starting.');
      }
      const { projection } = yield* orchestrator.getThreadSnapshot(threadId);
      const failed = failedPreparation(projection);
      if (failed === undefined) return refused('There is no worktree setup to try again.');
      if (action === 'current-checkout') releaseInPlace.add(failed.id);
      const retried = yield* dispatch({
        type: 'prepared-run.retry',
        commandId: CommandId.make(
          hostCommandId(threadId, `worktree:${failed.id}:${randomUUID().slice(0, 8)}:retry`),
        ),
        threadId,
        runId: failed.id,
      }).pipe(Effect.result);
      if (retried._tag === 'Failure') {
        releaseInPlace.delete(failed.id);
        return refused(retried.failure.words);
      }
      return { applied: true };
    }).pipe(
      Effect.catchCause((cause) =>
        Effect.succeed<WorktreeSetupActionResult>({ applied: false, reason: wordsOf(cause) }),
      ),
    );

  const check = Effect.fn('ConsolaWorktrees.check')(function* (
    input: Parameters<OpenWorktrees['check']>[0],
  ) {
    const strategy =
      input.command.dispatchMode.type === 'defer_start'
        ? input.command.dispatchMode.workspaceStrategy
        : undefined;
    const facts = {
      offersWorktrees: true,
      ownThread: input.ownThread,
      strategy,
      hasMessages: input.projection.messages.length > 0,
      hasRuns: input.projection.runs.length > 0,
      worktreePath: input.projection.thread.worktreePath,
    };
    // Everything but the folder first, so a refusal asks git nothing.
    const early = decideWorkspaceStart({ ...facts, folder: 'top-level' });
    if (early !== 'run') return early;
    const decision = decideWorkspaceStart({
      ...facts,
      folder: yield* folderKind(input.projectRoot),
    });
    if (decision !== 'run') return decision;
    if (live.has(input.threadId) || pendingHandoffs.has(input.threadId)) {
      return 'This conversation’s worktree is being made now.';
    }
    const start = readConversationWorkspaceStart(strategy);
    if (start?.type === 'existing_worktree') {
      const existing = yield* existingWorktree(input.projectRoot, start.worktreePath);
      if ('refused' in existing) return existing.refused;
    }
    return 'run';
  });

  /** The thread's worktree and branch now, read from the record. */
  const whereNow = (threadId: ThreadId) =>
    orchestrator.getThreadSnapshot(threadId).pipe(Effect.map(({ projection }) => projection));

  const notOwnThread = toolError(
    'The worktree tools work in a conversation’s own thread, not in a side chat or an agent’s thread.',
  );

  const status = Effect.fn('ConsolaWorktrees.status')(function* (session: WorktreeSession) {
    const projection = yield* whereNow(session.threadId);
    const worktreePath = projection.thread.worktreePath;
    const branch =
      worktreePath === null
        ? yield* noHooks(git.readCurrentBranch(session.projectRoot)).pipe(
            Effect.orElseSucceed((): string | null => null),
          )
        : projection.thread.branch;
    return statusAnswer({ projectRoot: session.projectRoot, worktreePath, branch });
  });

  const list = Effect.fn('ConsolaWorktrees.list')(function* (
    session: WorktreeSession,
    args: unknown,
  ) {
    const read = readListArgs(args);
    if (!read.ok) return toolError(read.error);
    const projection = yield* whereNow(session.threadId);
    const listed = yield* noHooks(
      git.listRefs({
        cwd: projection.thread.worktreePath ?? session.projectRoot,
        refKind: 'local',
        limit: read.limit,
        query: read.query,
      }),
    );
    return listAnswer({
      refs: listed.refs.map((ref) => ({
        name: ref.name,
        current: ref.current,
        worktreePath: ref.worktreePath,
      })),
      totalCount: listed.totalCount,
    });
  });

  const handoffLock = (threadId: ThreadId) => {
    const existing = handoffLocks.get(threadId);
    if (existing !== undefined) return existing;
    const made = Semaphore.makeUnsafe(1);
    handoffLocks.set(threadId, made);
    return made;
  };

  /**
   * A handoff's move, once it answered: waits for the turn that called it to record the call as
   * done (or for no turn to run, `handoffSettled`; `HANDOFF_SETTLE_TIMEOUT` at most), then binds
   * the thread to the worktree, compare-and-set on none, its continuation queued in the same
   * commit, which detaches the session and so ends that turn. Moved before the call was recorded,
   * the call would read as stopped. A move that fails, or never comes, takes back the worktree
   * and its branch; the claim and the pending mark go either way.
   */
  const moveWhenSettled = (input: {
    readonly session: WorktreeSession;
    readonly folder: string;
    readonly branch: string;
    readonly continuation?: string | undefined;
    readonly before: ReadonlySet<string>;
  }) => {
    const { session, folder, branch } = input;
    const { threadId, projectRoot } = session;
    let bound = false;
    return Effect.gen(function* () {
      yield* session.handle.snapshots().pipe(
        Stream.filter((thread) => handoffSettled(thread, input.before)),
        Stream.runHead,
        Effect.timeoutOption(HANDOFF_SETTLE_TIMEOUT),
      );
      const handoffId = randomUUID();
      const update: Types.Mutable<ThreadMetadataUpdate> = {
        type: 'thread.metadata.update',
        commandId: CommandId.make(hostCommandId(threadId, `worktree-handoff:${handoffId}`)),
        threadId,
        worktreePath: folder,
        branch,
        expectedWorktreePath: null,
      };
      if (input.continuation !== undefined) {
        update.continuation = {
          messageId: MessageId.make(hostMessageId(threadId, `worktree-continuation:${handoffId}`)),
          text: input.continuation,
        };
      }
      yield* dispatch(update).pipe(Effect.uninterruptible);
      bound = true;
    }).pipe(
      Effect.catchCause((cause) =>
        Cause.hasInterruptsOnly(cause)
          ? Effect.void
          : Effect.logWarning(
              `Thread ${threadId} did not move to the worktree ${folder}; it is taken back.`,
              cause,
            ),
      ),
      Effect.onExit(() =>
        (bound ? Effect.void : removeMade(projectRoot, folder, branch)).pipe(
          Effect.ensuring(
            Effect.sync(() => {
              claims.delete(folder);
              pendingHandoffs.delete(threadId);
            }),
          ),
        ),
      ),
    );
  };

  const handoff = Effect.fn('ConsolaWorktrees.handoff')(
    function* (session: WorktreeSession, args: unknown) {
      const read = readHandoffArgs(args);
      if (!read.ok) return toolError(read.error);
      const { threadId, projectRoot } = session;
      const refusal = (words: string) => Effect.fail(new WorktreeStepFailed({ words }));
      return yield* handoffLock(threadId).withPermits(1)(
        Effect.uninterruptibleMask((restore) =>
          Effect.gen(function* () {
            if (live.has(threadId)) {
              return yield* refusal('This conversation’s worktree is being made now.');
            }
            if (pendingHandoffs.has(threadId)) {
              return yield* refusal('This conversation is already moving to a worktree.');
            }
            const projection = yield* whereNow(threadId);
            if (projection.thread.worktreePath !== null) {
              return yield* refusal(
                `This conversation already works in the worktree ${projection.thread.worktreePath}.`,
              );
            }
            const kind = yield* folderKind(projectRoot);
            if (kind !== 'top-level') {
              const decision = decideWorkspaceStart({
                offersWorktrees: true,
                ownThread: true,
                strategy: { type: 'worktree', baseRef: 'HEAD', startFromOrigin: false },
                hasMessages: false,
                hasRuns: false,
                worktreePath: null,
                folder: kind,
              });
              return yield* refusal(decision);
            }
            if (read.branch !== undefined && (yield* branchExists(projectRoot, read.branch))) {
              return yield* refusal(
                `The branch ${read.branch} already exists. Name another, or leave the name out.`,
              );
            }
            // Named from the continuation where none was given, else a temporary one.
            const generated =
              read.branch !== undefined || read.continuationPrompt === undefined
                ? null
                : yield* restore(
                    generatedBranch({
                      projectRoot,
                      projectId: projection.thread.projectId,
                      modelSelection: projection.thread.modelSelection,
                      message: read.continuationPrompt,
                      attachments: [],
                    }),
                  );
            const branch =
              read.branch ??
              (generated !== null && !(yield* branchExists(projectRoot, generated))
                ? generated
                : temporaryBranch(hex8()));
            const baseRef =
              read.baseRef ??
              (yield* noHooks(git.readCurrentBranch(projectRoot)).pipe(
                Effect.orElseSucceed((): string | null => null),
              )) ??
              'HEAD';
            const { startRef, baseRefName } = yield* restore(
              startPoint(projectRoot, baseRef, read.startFromOrigin ?? true),
            );
            const folder = yield* claimFolder(projectRoot, branch);
            const made: HandoffMade = { folder: null, handedOver: false };
            const moved = yield* Effect.gen(function* () {
              yield* restore(
                noHooks(
                  git.createWorktree(
                    {
                      cwd: projectRoot,
                      refName: startRef,
                      newRefName: branch,
                      baseRefName,
                      path: folder,
                    },
                    {
                      submodules: NO_SUBMODULES,
                      progress: {
                        onWorktreeClaimed: (claimed) =>
                          Effect.sync(() => {
                            made.folder = claimed;
                          }),
                      },
                    },
                  ),
                ),
              );
              made.folder = folder;
              // Bound elsewhere while git made it: nothing moves, and what was made goes.
              const now = yield* whereNow(threadId);
              if (now.thread.worktreePath !== null) {
                return yield* refusal(
                  `This conversation already works in the worktree ${now.thread.worktreePath}.`,
                );
              }
              // The answer goes first; the move waits for this call to finish (`moveWhenSettled`).
              pendingHandoffs.add(threadId);
              made.handedOver = true;
              yield* moveWhenSettled({
                session,
                folder,
                branch,
                continuation: read.continuationPrompt,
                before: handoffItemIds(session.handle.snapshot()),
              }).pipe(Effect.forkIn(hostScope));
              return handoffAnswer({
                worktreePath: folder,
                branch,
                continues: read.continuationPrompt !== undefined,
              });
            }).pipe(
              Effect.onError(() =>
                made.handedOver || made.folder === null
                  ? Effect.void
                  : removeMade(projectRoot, made.folder, branch),
              ),
              Effect.ensuring(
                Effect.sync(() => {
                  if (!made.handedOver) claims.delete(folder);
                }),
              ),
            );
            return moved;
          }),
        ),
      );
    },
    Effect.catchCause((cause) =>
      Cause.hasInterruptsOnly(cause)
        ? Effect.succeed(toolError('The move to a worktree was stopped.'))
        : Effect.succeed(toolError(wordsOf(cause))),
    ),
  );

  const tools = (sessionOf: (threadId: ThreadId) => WorktreeSession | undefined): ExtraTools => ({
    tools: WORKTREE_TOOLS,
    callTool: (caller, name, args) => {
      const session = sessionOf(caller);
      if (session === undefined) return Effect.succeed(notOwnThread);
      const answer: Effect.Effect<ToolAnswer> =
        name === WORKTREE_HANDOFF_TOOL
          ? handoff(session, args)
          : name === WORKTREE_STATUS_TOOL
            ? status(session).pipe(
                Effect.catchCause((cause) => Effect.succeed(toolError(wordsOf(cause)))),
              )
            : name === WORKTREE_LIST_TOOL
              ? list(session, args).pipe(
                  Effect.catchCause((cause) => Effect.succeed(toolError(wordsOf(cause)))),
                )
              : Effect.succeed(toolError(`There is no tool ${name.slice(0, 64)} here.`));
      return answer;
    },
  });

  const paths = Effect.gen(function* () {
    const bound = yield* projections.getThreadWorktreePaths({ includeArchived: true });
    const worktrees = yield* Effect.forEach(bound, ({ threadId, worktreePath }) =>
      orchestrator.getThreadShell(threadId).pipe(
        Effect.map((shell) => shell?.lineage.parentThreadId ?? null),
        Effect.orElseSucceed((): ThreadId | null => null),
        Effect.map((parentThreadId) => ({ threadId, parentThreadId, worktreePath })),
      ),
    );
    return { worktrees, preparing: [...claims] } satisfies MachineWorktrees;
  });

  const host: WorktreeHost = {
    worktreesDir,
    open: { check, setup: (threadId) => tracker.stream(threadId), stop, act },
    watch,
    tools,
    paths,
  };
  return host;
});
