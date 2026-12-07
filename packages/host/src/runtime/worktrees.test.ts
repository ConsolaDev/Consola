// @effect-diagnostics nodeBuiltinImport:off - The tests read the repositories they make on disk.
// A conversation's own worktree, end to end on the orchestration over a replay of a recorded
// Claude fixture, in a real git repository: the first message's worktree, its setup card's actions,
// a Stop, a restart, an existing worktree, a fetch from origin, and the agent's handoff.
import { execFileSync } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { CommandId, ThreadId } from '@consola/conversation';
import type {
  ModelSelection,
  OrchestrationV2Command,
  OrchestrationV2ThreadProjection,
} from '@consola/conversation';
import { withMessageSenderNote } from '@consola/conversation';
import { workspacePreparationTurnItemId } from '@consola/conversation/worktrees';
import type { ConversationWorkspaceStart } from '@consola/conversation/worktrees';
import type { AnyProviderDriver } from '@consola/harness-core/server/driver';
import * as ServerConfig from '@consola/orchestration/config.ts';
import * as Orchestrator from '@consola/orchestration/orchestration-v2/Orchestrator.ts';
import * as Context from 'effect/Context';
import * as Deferred from 'effect/Deferred';
import * as Effect from 'effect/Effect';
import * as Fiber from 'effect/Fiber';
import * as FileSystem from 'effect/FileSystem';
import * as Schema from 'effect/Schema';
import type * as Scope from 'effect/Scope';
import * as Stream from 'effect/Stream';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vite-plus/test';
import { MACHINE_HOST_COMMANDS } from '../core/commandPolicy.ts';
import type { SessionSpec } from '../core/sessionSpec.ts';
import {
  repositoryFolderName,
  WORKTREE_HANDOFF_TOOL,
  WORKTREE_LIST_TOOL,
  WORKTREE_STATUS_TOOL,
} from '../core/worktrees.ts';
import { isolateMachine } from '../testing/machine.ts';
import type { ReplayTranscript } from '../testing/replay.ts';
import {
  loadReplay,
  pacedTranscript,
  REPLAY_TIMEOUT_MS,
  replayClaudeDriver,
  sendMessage,
  sessionSpec,
  statuses,
  waitForSnapshot,
  withState,
} from '../testing/replay.ts';
import type { HostDriversEnv } from './drivers.ts';
import { consolaToolServer } from './consolaMcp.ts';
import { layerCompositionForTests } from './orchestration.ts';
import { buildComposition, NOTHING_ADDED, openSessionIn } from './threadRuntime.ts';
import type { Composition, OpenWorktrees, ThreadHandle } from './threadRuntime.ts';
import {
  conversationFolder,
  makeWorktreeHost,
  renameTemporaryBranch,
  takeBackWorktree,
} from './worktrees.ts';
import type { WorktreeHost, WorktreeSession } from './worktrees.ts';

isolateMachine();

const fetched: string[] = [];
beforeAll(() => {
  vi.stubGlobal('fetch', (input: string | URL | Request) => {
    fetched.push(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
    return Promise.reject(new Error('These tests make no network request.'));
  });
});
afterAll(() => {
  vi.unstubAllGlobals();
});
afterEach(() => {
  expect(fetched.splice(0)).toEqual([]);
});

/** The test's composition did not build or start. */
class CompositionFailed extends Schema.TaggedError<CompositionFailed>()('CompositionFailed', {
  cause: Schema.Defect(),
}) {}

/** Runs git in `cwd`, as a test does to set up or read a repository. */
const git = (cwd: string, ...args: string[]): string =>
  execFileSync('git', ['-c', 'maintenance.auto=false', '-c', 'gc.auto=0', ...args], {
    cwd,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();

const branches = (cwd: string): string[] =>
  git(cwd, 'for-each-ref', '--format=%(refname:short)', 'refs/heads').split('\n').filter(Boolean);

/** A branch name generation that waits for `gate`, so a preparation can be caught mid-way. */
const gatedDriver = (
  driver: AnyProviderDriver<HostDriversEnv>,
  gate: Deferred.Deferred<void>,
): AnyProviderDriver<HostDriversEnv> => ({
  ...driver,
  create: (input) =>
    driver.create(input).pipe(
      Effect.map((instance) => ({
        ...instance,
        textGeneration: {
          ...instance.textGeneration,
          generateBranchName: (request) =>
            Deferred.await(gate).pipe(
              Effect.andThen(instance.textGeneration.generateBranchName(request)),
            ),
        },
      })),
    ),
});

/**
 * A branch name generation that, as Claude's does, reads the file system from the context it runs
 * in (its type says it needs nothing): only a caller that runs it with the composition's services
 * gets a name.
 */
const contextReadingDriver = (
  driver: AnyProviderDriver<HostDriversEnv>,
): AnyProviderDriver<HostDriversEnv> => ({
  ...driver,
  create: (input) =>
    driver.create(input).pipe(
      Effect.map((instance) => ({
        ...instance,
        textGeneration: {
          ...instance.textGeneration,
          generateBranchName: (request) =>
            FileSystem.FileSystem.pipe(
              Effect.andThen(instance.textGeneration.generateBranchName(request)),
            ) as unknown as ReturnType<typeof instance.textGeneration.generateBranchName>,
        },
      })),
    ),
});

type Session = {
  readonly spec: SessionSpec;
  readonly threadId: ThreadId;
  readonly handle: ThreadHandle;
  readonly host: WorktreeHost;
  readonly context: Composition;
  readonly worktreesDir: string;
  readonly stateDir: string;
  readonly cwd: string;
  readonly modelSelection: ModelSelection;
  readonly messages: readonly string[];
  /** Starts the session's worktree watcher (once: as the machine host starts it as it opens). */
  readonly watch: Effect.Effect<void, never, Scope.Scope>;
  readonly worktreeSession: WorktreeSession;
  /** The fixture's `order`th message, deferred for `workspace`. */
  readonly firstMessage: (workspace: ConversationWorkspaceStart) => OrchestrationV2Command;
};

/**
 * Opens a session as the machine host opens one with a worktrees folder (the host's policy, its
 * check, its watcher), on the orchestration whose Claude driver replays `name`, in a git
 * repository of the fixture's own, and runs `body` on it.
 */
const withWorktreeSession = <A, E>(
  name: string,
  body: (session: Session) => Effect.Effect<A, E, Scope.Scope>,
  options: {
    readonly gate?: Deferred.Deferred<void>;
    /** The driver the replay runs on, from the replay's. */
    readonly driver?: (
      driver: AnyProviderDriver<HostDriversEnv>,
    ) => AnyProviderDriver<HostDriversEnv>;
    readonly watch?: boolean;
    /** The recording is not played to its end: no turn runs. */
    readonly cutShort?: boolean;
    readonly rewrite?: (transcript: ReplayTranscript) => ReplayTranscript;
    /** The policy the session opens with, from the host's. */
    readonly policy?: (open: OpenWorktrees) => OpenWorktrees;
    /** The session's folder, from the fixture's repository (its own top folder by default). */
    readonly sessionFolder?: (repository: string) => string;
  } = {},
) =>
  Effect.gen(function* () {
    const loaded = yield* loadReplay(name);
    const { variant, messages } = loaded;
    const cwd =
      options.sessionFolder === undefined ? loaded.cwd : options.sessionFolder(loaded.cwd);
    const transcript =
      options.rewrite === undefined ? loaded.transcript : options.rewrite(loaded.transcript);
    const worktreesDir = mkdtempSync(join(tmpdir(), 'consola-worktrees-'));
    yield* Effect.addFinalizer(() =>
      Effect.sync(() => rmSync(worktreesDir, { recursive: true, force: true })),
    );
    return yield* withState((stateDir) =>
      Effect.gen(function* () {
        const driver = replayClaudeDriver(transcript, [], undefined, options.cutShort === true);
        const context = yield* buildComposition(
          layerCompositionForTests(
            { stateDir, instances: { harness: 'claude' }, record: 'memory', ports: 'none' },
            [
              (options.driver ?? ((given) => given))(
                options.gate === undefined ? driver : gatedDriver(driver, options.gate),
              ),
            ],
          ),
          (cause) => new CompositionFailed({ cause }),
        ).pipe(Effect.orDie);
        const host = yield* makeWorktreeHost(context, { worktreesDir });
        const spec = sessionSpec(name, cwd, variant.modelSelection);
        const threadId = ThreadId.make(spec.sessionId);
        const { handle } = yield* openSessionIn(context, spec, NOTHING_ADDED, {
          runtimeMode: 'full-access',
          commands: MACHINE_HOST_COMMANDS,
          textModel: 'settings',
          stop: 'commands',
          running: 'none',
          worktrees: options.policy === undefined ? host.open : options.policy(host.open),
        });
        const worktreeSession: WorktreeSession = { threadId, projectRoot: cwd, handle };
        const watch = host.watch(worktreeSession);
        if (options.watch !== false) yield* watch;
        return yield* body({
          spec,
          threadId,
          handle,
          host,
          context,
          worktreesDir,
          stateDir,
          cwd,
          modelSelection: variant.modelSelection,
          messages,
          watch,
          worktreeSession,
          firstMessage: (workspace) =>
            deferred(sendMessage(spec, messages[0] ?? '', variant.modelSelection), workspace),
        });
      }).pipe(Effect.scoped),
    );
  }).pipe(Effect.scoped, Effect.runPromise);

const runStatus = (projection: OrchestrationV2ThreadProjection) => projection.runs[0]?.status;

type MessageDispatch = Extract<OrchestrationV2Command, { readonly type: 'message.dispatch' }>;

/** `message` (a `message.dispatch`), deferring its start for `workspaceStrategy`. */
const deferred = (
  message: OrchestrationV2Command,
  workspaceStrategy: NonNullable<
    Extract<MessageDispatch['dispatchMode'], { readonly type: 'defer_start' }>['workspaceStrategy']
  >,
): OrchestrationV2Command => {
  if (message.type !== 'message.dispatch') throw new Error('not a message');
  return { ...message, dispatchMode: { type: 'defer_start', workspaceStrategy } };
};

/**
 * The recording with its second prompt as a handoff's continuation offers it: the orchestration
 * queues the continuation as the agent's message through Consola's tools, which a provider is
 * offered after the line that says so (`withMessageSenderNote`).
 */
const continuationOffered = (transcript: ReplayTranscript): ReplayTranscript => ({
  ...transcript,
  entries: transcript.entries.map((entry) => {
    if (entry.type !== 'expect_outbound' || entry.label !== 'prompt.offer:2') return entry;
    const frame = entry.frame as {
      readonly message: { readonly message: { readonly content: string } };
    };
    return {
      ...entry,
      frame: {
        ...frame,
        message: {
          ...frame.message,
          message: {
            ...frame.message.message,
            content: withMessageSenderNote(
              { createdBy: 'agent', creationSource: 'mcp' },
              frame.message.message.content,
            ),
          },
        },
      },
    };
  }),
});

/** The setup snapshots the host published for the thread, as a card hears them. */
const recordSetups = (session: Session) =>
  Effect.gen(function* () {
    const seen: string[] = [];
    yield* session.host.open.setup(session.threadId).pipe(
      Stream.runForEach((snapshot) =>
        Effect.sync(() => {
          if (snapshot !== null) seen.push(snapshot.phase);
        }),
      ),
      Effect.forkScoped,
    );
    return seen;
  });

describe('a conversation’s own worktree', () => {
  it(
    'makes the first message’s worktree under the worktrees folder, binds the thread, renames the branch, then starts the run there',
    () =>
      withWorktreeSession('simple', (session) =>
        Effect.gen(function* () {
          const { handle, cwd, worktreesDir, threadId } = session;
          const base = git(cwd, 'rev-parse', '--abbrev-ref', 'HEAD');
          const before = new Set(branches(cwd));
          // What the run was seen doing, and where the thread was then.
          const seen: Array<{ status: string | undefined; worktreePath: string | null }> = [];
          yield* handle.snapshots().pipe(
            Stream.runForEach((projection) =>
              Effect.sync(() => {
                seen.push({
                  status: runStatus(projection),
                  worktreePath: projection.thread.worktreePath,
                });
              }),
            ),
            Effect.forkScoped,
          );
          const setups = yield* recordSetups(session);

          // Refused before a run is made: an existing worktree outside the worktrees folder, and
          // one of another repository inside it.
          const other = mkdtempSync(join(tmpdir(), 'consola-other-repository-'));
          git(other, 'init', '-q');
          git(
            other,
            '-c',
            'user.name=Sprocket',
            '-c',
            'user.email=s@example.com',
            'commit',
            '-q',
            '--allow-empty',
            '-m',
            'one',
          );
          git(
            other,
            'worktree',
            'add',
            '-q',
            '-b',
            'elsewhere',
            join(worktreesDir, 'other-elsewhere'),
          );
          const outside = join(other, 'outside');
          git(other, 'worktree', 'add', '-q', '-b', 'outside', outside);
          for (const worktreePath of [outside, join(worktreesDir, 'other-elsewhere')]) {
            const refused = yield* handle
              .dispatch(session.firstMessage({ type: 'existing_worktree', worktreePath }))
              .pipe(Effect.flip);
            expect(refused._tag).toBe('WorkspaceStartRefused');
            expect(refused.message).toMatch(
              /not one of Consola's worktrees|not a worktree of this/,
            );
          }
          // A branch it names, or the project root, is no conversation's to ask for.
          const asksBranch = yield* handle
            .dispatch(
              deferred(
                session.firstMessage({ type: 'worktree', baseRef: base, startFromOrigin: false }),
                {
                  type: 'worktree',
                  baseRef: base,
                  branch: 'mine',
                },
              ),
            )
            .pipe(Effect.flip);
          expect(asksBranch._tag).toBe('WorkspaceStartRefused');
          expect(handle.snapshot().runs).toEqual([]);
          rmSync(other, { recursive: true, force: true });

          yield* handle.dispatch(
            session.firstMessage({ type: 'worktree', baseRef: base, startFromOrigin: false }),
          );
          const done = yield* waitForSnapshot(handle, (current) =>
            statuses(current).includes('completed'),
          );

          // Its folder: a direct child of the worktrees folder, named for the temporary branch.
          const folder = done.thread.worktreePath;
          if (folder === null) return yield* Effect.die(new Error('no worktree bound'));
          const repository = repositoryFolderName(basename(cwd));
          expect(basename(folder)).toMatch(new RegExp(`^${repository}-[0-9a-f]{8}$`));
          expect(readdirSync(worktreesDir).filter((entry) => entry.startsWith(repository))).toEqual(
            [basename(folder)],
          );
          // On its branch, renamed from the first message under consola/; no temporary branch left.
          expect(done.thread.branch).toBe('consola/replay-branch');
          expect(git(folder, 'rev-parse', '--abbrev-ref', 'HEAD')).toBe('consola/replay-branch');
          expect(branches(cwd).filter((branch) => !before.has(branch))).toEqual([
            'consola/replay-branch',
          ]);
          // The wait was the orchestration's own item, named as the run's signal, which no harness's
          // item can be named as: a view tells it by that id, never by its words.
          const run = done.runs[0];
          if (run === undefined) return yield* Effect.die(new Error('no run'));
          const preparation = done.turnItems.find(
            (item) => item.id === workspacePreparationTurnItemId(run.id),
          );
          expect(preparation).toMatchObject({
            type: 'command_execution',
            status: 'completed',
            runId: run.id,
          });
          // The run started only once the thread was bound.
          expect(
            seen
              .filter((at) => at.status === 'starting' || at.status === 'running')
              .every((at) => at.worktreePath === folder),
          ).toBe(true);
          expect(seen.some((at) => at.status === 'preparing' && at.worktreePath === null)).toBe(
            true,
          );
          // The card heard it through to its end.
          expect(setups).toContain('running');
          expect(setups.at(-1)).toBe('done');
          // Main reads the binding, and nothing claimed is left.
          expect(yield* session.host.paths).toEqual({
            worktrees: [{ threadId, parentThreadId: null, worktreePath: folder }],
            preparing: [],
          });
          // Nothing under the orchestration's own worktrees folder, and its setting never written.
          const own = Context.get(session.context, ServerConfig.ServerConfig).worktreesDir;
          expect(existsSync(own) ? readdirSync(own) : []).toEqual([]);
          const settings = JSON.parse(
            readFileSync(join(session.stateDir, 'userdata', 'settings.json'), 'utf8'),
          ) as Record<string, unknown>;
          expect(settings).not.toHaveProperty('worktreesDirectory');
          // A second first message is no first message.
          const again = yield* handle
            .dispatch({
              ...session.firstMessage({ type: 'worktree', baseRef: base, startFromOrigin: false }),
              commandId: CommandId.make(`command:${session.spec.sessionId}:again`),
            })
            .pipe(Effect.flip);
          expect(again.message).toMatch(/first message|already works in a worktree/);
        }),
      ),
    REPLAY_TIMEOUT_MS,
  );

  it(
    'takes back the worktree and its branch on a cancel, fails the run, and makes it again on a retry',
    () =>
      Effect.gen(function* () {
        const gate = yield* Deferred.make<void>();
        return yield* Effect.promise(() =>
          withWorktreeSession(
            'simple',
            (session) =>
              Effect.gen(function* () {
                const { handle, cwd, worktreesDir } = session;
                const base = git(cwd, 'rev-parse', '--abbrev-ref', 'HEAD');
                const before = new Set(branches(cwd));
                yield* handle.dispatch(
                  session.firstMessage({ type: 'worktree', baseRef: base, startFromOrigin: false }),
                );
                // Made and bound, waiting on its name.
                const bound = yield* waitForSnapshot(
                  handle,
                  (current) => current.thread.worktreePath !== null,
                );
                const folder = bound.thread.worktreePath ?? '';
                expect(existsSync(folder)).toBe(true);
                expect((yield* session.host.paths).preparing).toEqual([folder]);

                expect(
                  yield* session.host.open.act({
                    threadId: session.threadId,
                    projectRoot: cwd,
                    action: 'cancel',
                  }),
                ).toEqual({ applied: true });
                const failed = yield* waitForSnapshot(handle, (current) =>
                  statuses(current).includes('failed'),
                );
                expect(failed.thread.worktreePath).toBeNull();
                // One way on: the card's. The run's failure is the workspace's, which no client
                // offers to resend (not retryable, no transport error, nobody signed out).
                expect(
                  failed.turnItems.flatMap((item) =>
                    item.type === 'error' && item.status === 'failed' ? [item.failure] : [],
                  ),
                ).toEqual([
                  expect.objectContaining({
                    class: 'validation_error',
                    code: 'workspace_preparation_failed',
                    retryable: false,
                    message: 'The worktree was cancelled.',
                  }),
                ]);
                expect(existsSync(folder)).toBe(false);
                expect(branches(cwd).filter((branch) => !before.has(branch))).toEqual([]);
                expect(readdirSync(worktreesDir)).toEqual([]);
                expect((yield* session.host.paths).preparing).toEqual([]);
                // Nothing to cancel any more.
                const nothing = yield* session.host.open.act({
                  threadId: session.threadId,
                  projectRoot: cwd,
                  action: 'cancel',
                });
                expect(nothing.applied).toBe(false);

                yield* Deferred.succeed(gate, undefined);
                expect(
                  yield* session.host.open.act({
                    threadId: session.threadId,
                    projectRoot: cwd,
                    action: 'retry',
                  }),
                ).toEqual({ applied: true });
                const done = yield* waitForSnapshot(handle, (current) =>
                  statuses(current).includes('completed'),
                );
                expect(done.thread.worktreePath).not.toBeNull();
                expect(done.thread.branch).toBe('consola/replay-branch');
              }),
            { gate },
          ),
        );
      }).pipe(Effect.runPromise),
    REPLAY_TIMEOUT_MS,
  );

  it(
    'works in the current checkout when the person asks while the worktree is made',
    () =>
      Effect.gen(function* () {
        const gate = yield* Deferred.make<void>();
        return yield* Effect.promise(() =>
          withWorktreeSession(
            'simple',
            (session) =>
              Effect.gen(function* () {
                const { handle, cwd, worktreesDir } = session;
                const base = git(cwd, 'rev-parse', '--abbrev-ref', 'HEAD');
                yield* handle.dispatch(
                  session.firstMessage({ type: 'worktree', baseRef: base, startFromOrigin: false }),
                );
                yield* waitForSnapshot(handle, (current) => current.thread.worktreePath !== null);
                expect(
                  yield* session.host.open.act({
                    threadId: session.threadId,
                    projectRoot: cwd,
                    action: 'current-checkout',
                  }),
                ).toEqual({ applied: true });
                const done = yield* waitForSnapshot(handle, (current) =>
                  statuses(current).includes('completed'),
                );
                expect(done.thread.worktreePath).toBeNull();
                expect(done.thread.branch).toBeNull();
                expect(readdirSync(worktreesDir)).toEqual([]);
              }),
            { gate },
          ),
        );
      }).pipe(Effect.runPromise),
    REPLAY_TIMEOUT_MS,
  );

  it(
    'takes back the worktree when the person stops the run while it is made, and leaves the card a way on',
    () =>
      Effect.gen(function* () {
        const gate = yield* Deferred.make<void>();
        return yield* Effect.promise(() =>
          withWorktreeSession(
            'simple',
            (session) =>
              Effect.gen(function* () {
                const { handle, cwd, worktreesDir } = session;
                const base = git(cwd, 'rev-parse', '--abbrev-ref', 'HEAD');
                const before = new Set(branches(cwd));
                yield* handle.dispatch(
                  session.firstMessage({ type: 'worktree', baseRef: base, startFromOrigin: false }),
                );
                const bound = yield* waitForSnapshot(
                  handle,
                  (current) => current.thread.worktreePath !== null,
                );
                const runId = bound.runs[0]?.id;
                if (runId === undefined) return yield* Effect.die(new Error('no run'));
                yield* handle.dispatch({
                  type: 'run.interrupt',
                  commandId: CommandId.make(`command:${session.spec.sessionId}:stop`),
                  threadId: session.threadId,
                  runId,
                });
                // The preparation is stopped and its run failed in words: an interrupted run that
                // never started would hold every later message for good, with nothing to retry.
                const stopped = yield* waitForSnapshot(
                  handle,
                  (current) =>
                    runStatus(current) === 'failed' && current.thread.worktreePath === null,
                );
                expect(statuses(stopped)).toEqual(['failed']);
                yield* waitForSnapshot(handle, () => readdirSync(worktreesDir).length === 0);
                expect(branches(cwd).filter((branch) => !before.has(branch))).toEqual([]);
                // The person goes on in the current checkout from the card.
                expect(
                  yield* session.host.open.act({
                    threadId: session.threadId,
                    projectRoot: cwd,
                    action: 'current-checkout',
                  }),
                ).toEqual({ applied: true });
                const done = yield* waitForSnapshot(handle, (current) =>
                  statuses(current).includes('completed'),
                );
                expect(done.thread.worktreePath).toBeNull();
              }),
            { gate },
          ),
        );
      }).pipe(Effect.runPromise),
    REPLAY_TIMEOUT_MS,
  );

  it(
    'prepares a run it finds waiting on its worktree as the session opens again',
    () =>
      withWorktreeSession(
        'simple',
        (session) =>
          Effect.gen(function* () {
            const { handle, cwd } = session;
            const base = git(cwd, 'rev-parse', '--abbrev-ref', 'HEAD');
            // As if the host stopped as the run was made: no watcher heard it.
            yield* handle.dispatch(
              session.firstMessage({ type: 'worktree', baseRef: base, startFromOrigin: false }),
            );
            expect(runStatus(handle.snapshot())).toBe('preparing');
            yield* session.watch;
            const done = yield* waitForSnapshot(handle, (current) =>
              statuses(current).includes('completed'),
            );
            expect(done.thread.worktreePath).not.toBeNull();
          }),
        { watch: false },
      ),
    REPLAY_TIMEOUT_MS,
  );

  it(
    'starts in an existing worktree of the same repository, directly under the worktrees folder',
    () =>
      withWorktreeSession('simple', (session) =>
        Effect.gen(function* () {
          const { handle, cwd, worktreesDir } = session;
          const existing = join(worktreesDir, `${basename(cwd)}-existing`);
          git(cwd, 'worktree', 'add', '-q', '-b', 'consola/existing', existing);
          yield* handle.dispatch(
            session.firstMessage({ type: 'existing_worktree', worktreePath: existing }),
          );
          const done = yield* waitForSnapshot(handle, (current) =>
            statuses(current).includes('completed'),
          );
          expect(done.thread.worktreePath).toBe(git(existing, 'rev-parse', '--show-toplevel'));
          expect(done.thread.branch).toBe('consola/existing');
        }),
      ),
    REPLAY_TIMEOUT_MS,
  );

  it(
    'starts from origin’s base, fetched first, when asked',
    () =>
      withWorktreeSession('simple', (session) =>
        Effect.gen(function* () {
          const { handle, cwd } = session;
          const base = git(cwd, 'rev-parse', '--abbrev-ref', 'HEAD');
          const origin = mkdtempSync(join(tmpdir(), 'consola-origin-'));
          const elsewhere = mkdtempSync(join(tmpdir(), 'consola-elsewhere-'));
          git(origin, 'init', '-q', '--bare');
          git(cwd, 'remote', 'add', 'origin', origin);
          git(cwd, 'push', '-q', 'origin', base);
          git(cwd, 'branch', '-q', '--set-upstream-to', `origin/${base}`);
          // Someone else moves origin's base on.
          git(elsewhere, 'clone', '-q', origin, '.');
          git(
            elsewhere,
            '-c',
            'user.name=Sprocket',
            '-c',
            'user.email=s@example.com',
            'commit',
            '-q',
            '--allow-empty',
            '-m',
            'later',
          );
          git(elsewhere, 'push', '-q', 'origin', base);
          const later = git(elsewhere, 'rev-parse', 'HEAD');
          expect(git(cwd, 'rev-parse', 'HEAD')).not.toBe(later);

          yield* handle.dispatch(
            session.firstMessage({ type: 'worktree', baseRef: base, startFromOrigin: true }),
          );
          const done = yield* waitForSnapshot(handle, (current) =>
            statuses(current).includes('completed'),
          );
          const folder = done.thread.worktreePath ?? '';
          expect(git(folder, 'rev-parse', 'HEAD')).toBe(later);
          rmSync(origin, { recursive: true, force: true });
          rmSync(elsewhere, { recursive: true, force: true });
        }),
      ),
    REPLAY_TIMEOUT_MS,
  );

  it(
    'starts from the local base when it has no counterpart on origin',
    () =>
      withWorktreeSession('simple', (session) =>
        Effect.gen(function* () {
          const { handle, cwd } = session;
          const origin = mkdtempSync(join(tmpdir(), 'consola-origin-'));
          git(origin, 'init', '-q', '--bare');
          git(cwd, 'remote', 'add', 'origin', origin);
          // A branch made here and never pushed.
          git(cwd, 'branch', '-q', 'local-only');
          git(
            cwd,
            '-c',
            'user.name=Sprocket',
            '-c',
            'user.email=s@example.com',
            'commit',
            '-q',
            '--allow-empty',
            '-m',
            'here only',
          );
          git(cwd, 'branch', '-q', '-f', 'local-only', 'HEAD');
          const localOnly = git(cwd, 'rev-parse', 'local-only');
          yield* handle.dispatch(
            session.firstMessage({
              type: 'worktree',
              baseRef: 'local-only',
              startFromOrigin: true,
            }),
          );
          const done = yield* waitForSnapshot(handle, (current) =>
            statuses(current).includes('completed'),
          );
          expect(git(done.thread.worktreePath ?? '', 'rev-parse', 'HEAD')).toBe(localOnly);
          rmSync(origin, { recursive: true, force: true });
        }),
      ),
    REPLAY_TIMEOUT_MS,
  );

  it(
    'starts from the local base when origin cannot be reached',
    () =>
      withWorktreeSession('simple', (session) =>
        Effect.gen(function* () {
          const { handle, cwd } = session;
          const base = git(cwd, 'rev-parse', '--abbrev-ref', 'HEAD');
          git(cwd, 'remote', 'add', 'origin', join(tmpdir(), 'consola-no-such-origin', 'repo.git'));
          git(cwd, 'config', `branch.${base}.remote`, 'origin');
          git(cwd, 'config', `branch.${base}.merge`, `refs/heads/${base}`);
          const head = git(cwd, 'rev-parse', 'HEAD');
          yield* handle.dispatch(
            session.firstMessage({ type: 'worktree', baseRef: base, startFromOrigin: true }),
          );
          const done = yield* waitForSnapshot(handle, (current) =>
            statuses(current).includes('completed'),
          );
          expect(git(done.thread.worktreePath ?? '', 'rev-parse', 'HEAD')).toBe(head);
        }),
      ),
    REPLAY_TIMEOUT_MS,
  );
});

/**
 * Gives the repository at `cwd` a submodule (a repository of its own beside it, committed as
 * `catalog`), and answers that repository's folder.
 */
const addSubmodule = (cwd: string): string => {
  const library = mkdtempSync(join(tmpdir(), 'consola-submodule-'));
  git(library, 'init', '-q');
  git(
    library,
    '-c',
    'user.name=Sprocket',
    '-c',
    'user.email=s@example.com',
    'commit',
    '-q',
    '--allow-empty',
    '-m',
    'library',
  );
  git(cwd, '-c', 'protocol.file.allow=always', 'submodule', 'add', '-q', library, 'catalog');
  git(
    cwd,
    '-c',
    'user.name=Sprocket',
    '-c',
    'user.email=s@example.com',
    'commit',
    '-q',
    '-m',
    'a submodule',
  );
  return library;
};

/**
 * Runs `test` with git allowed to clone a submodule from a local path (`protocol.file.allow`),
 * which it refuses by default: a submodule a worktree checked out would be checked out here.
 */
const withLocalSubmodules = <A>(test: () => Promise<A>): Promise<A> => {
  const before = {
    count: process.env.GIT_CONFIG_COUNT,
    key: process.env.GIT_CONFIG_KEY_0,
    value: process.env.GIT_CONFIG_VALUE_0,
  };
  process.env.GIT_CONFIG_COUNT = '1';
  process.env.GIT_CONFIG_KEY_0 = 'protocol.file.allow';
  process.env.GIT_CONFIG_VALUE_0 = 'always';
  const restore = (name: string, value: string | undefined) => {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  };
  return test().finally(() => {
    restore('GIT_CONFIG_COUNT', before.count);
    restore('GIT_CONFIG_KEY_0', before.key);
    restore('GIT_CONFIG_VALUE_0', before.value);
  });
};

/** Whether `worktree`'s submodule `catalog` was checked out (git marks one not initialised `-`). */
const submoduleCheckedOut = (worktree: string): boolean =>
  !git(worktree, 'submodule', 'status', 'catalog').startsWith('-') &&
  existsSync(join(worktree, 'catalog', '.git'));

describe('a branch name', () => {
  it(
    'is generated with the services the composition provides, as a harness’s text generation reads them',
    () =>
      withWorktreeSession(
        'simple',
        (session) =>
          Effect.gen(function* () {
            const { handle, cwd } = session;
            const base = git(cwd, 'rev-parse', '--abbrev-ref', 'HEAD');
            yield* handle.dispatch(
              session.firstMessage({ type: 'worktree', baseRef: base, startFromOrigin: false }),
            );
            const done = yield* waitForSnapshot(handle, (current) =>
              statuses(current).includes('completed'),
            );
            expect(done.thread.branch).toBe('consola/replay-branch');
          }),
        { driver: contextReadingDriver },
      ),
    REPLAY_TIMEOUT_MS,
  );
});

describe('a repository with submodules', () => {
  it(
    'gets a worktree whose submodules are left for the agent to check out, and a card with no stage for them',
    () =>
      withLocalSubmodules(() =>
        withWorktreeSession('simple', (session) =>
          Effect.gen(function* () {
            const { handle, cwd, threadId } = session;
            const library = addSubmodule(cwd);
            expect(submoduleCheckedOut(cwd)).toBe(true);
            const base = git(cwd, 'rev-parse', '--abbrev-ref', 'HEAD');
            const stages: string[][] = [];
            yield* session.host.open.setup(threadId).pipe(
              Stream.runForEach((snapshot) =>
                Effect.sync(() => {
                  if (snapshot !== null) stages.push(snapshot.stages.map((stage) => stage.id));
                }),
              ),
              Effect.forkScoped,
            );
            yield* handle.dispatch(
              session.firstMessage({ type: 'worktree', baseRef: base, startFromOrigin: false }),
            );
            const done = yield* waitForSnapshot(handle, (current) =>
              statuses(current).includes('completed'),
            );
            const folder = done.thread.worktreePath ?? '';
            expect(existsSync(join(folder, '.gitmodules'))).toBe(true);
            expect(submoduleCheckedOut(folder)).toBe(false);
            expect(stages.length).toBeGreaterThan(0);
            for (const shown of stages) expect(shown).toEqual(['fetch', 'checkout', 'agent']);
            rmSync(library, { recursive: true, force: true });
          }),
        ),
      ),
    REPLAY_TIMEOUT_MS,
  );

  it(
    'gets a handoff’s worktree whose submodules are left for the agent too',
    () =>
      withLocalSubmodules(() =>
        withWorktreeSession(
          'simple',
          (session) =>
            Effect.gen(function* () {
              const { cwd, threadId, worktreeSession, host } = session;
              const library = addSubmodule(cwd);
              const tools = host.tools((id) => (id === threadId ? worktreeSession : undefined));
              const moved = yield* tools.callTool(threadId, WORKTREE_HANDOFF_TOOL, {
                branch: 'with-submodule',
                startFromOrigin: false,
              });
              expect(moved).toMatchObject({ isError: false });
              const folder =
                (yield* waitForSnapshot(
                  session.handle,
                  (current) => current.thread.worktreePath !== null,
                )).thread.worktreePath ?? '';
              expect(existsSync(join(folder, '.gitmodules'))).toBe(true);
              expect(submoduleCheckedOut(folder)).toBe(false);
              rmSync(library, { recursive: true, force: true });
            }),
          { cutShort: true },
        ),
      ),
    REPLAY_TIMEOUT_MS,
  );
});

describe('a message while a worktree start is decided', () => {
  it(
    'waits: no first message slips in between the check and the dispatch',
    () =>
      Effect.gen(function* () {
        const gate = yield* Deferred.make<void>();
        const checking = yield* Deferred.make<void>();
        return yield* Effect.promise(() =>
          withWorktreeSession(
            'simple',
            (session) =>
              Effect.gen(function* () {
                const { handle, cwd, threadId } = session;
                const base = git(cwd, 'rev-parse', '--abbrev-ref', 'HEAD');
                const deferredStart = yield* handle
                  .dispatch(
                    session.firstMessage({
                      type: 'worktree',
                      baseRef: base,
                      startFromOrigin: false,
                    }),
                  )
                  .pipe(Effect.flip, Effect.forkChild);
                yield* Deferred.await(checking);
                // A plain first message while the worktree start is being decided.
                const plain = yield* handle
                  .dispatch({
                    ...sendMessage(session.spec, session.messages[0] ?? '', session.modelSelection),
                    commandId: CommandId.make(`command:${session.spec.sessionId}:plain`),
                  })
                  .pipe(Effect.forkChild);
                yield* Effect.sleep('300 millis');
                expect((yield* handle.readNow(threadId)).messages).toEqual([]);
                yield* Deferred.succeed(gate, undefined);
                const refused = yield* Fiber.join(deferredStart);
                expect(refused.message).toBe('Refused by the test.');
                yield* Fiber.join(plain);
                const done = yield* waitForSnapshot(handle, (current) =>
                  statuses(current).includes('completed'),
                );
                expect(done.thread.worktreePath).toBeNull();
              }),
            {
              policy: (open) => ({
                ...open,
                check: () =>
                  Deferred.succeed(checking, undefined).pipe(
                    Effect.andThen(Deferred.await(gate)),
                    Effect.as('Refused by the test.'),
                  ),
              }),
            },
          ),
        );
      }).pipe(Effect.runPromise),
    REPLAY_TIMEOUT_MS,
  );
});

describe('the agent’s worktree tools', () => {
  it(
    'move an idle conversation to a new worktree, whose continuation runs the next turn there',
    () =>
      withWorktreeSession(
        'multi_turn_restart',
        (session) =>
          Effect.gen(function* () {
            const { handle, cwd, threadId, worktreeSession, host } = session;
            const sessionOf = (id: ThreadId) => (id === threadId ? worktreeSession : undefined);
            const tools = host.tools(sessionOf);
            yield* handle.dispatch(
              sendMessage(session.spec, session.messages[0] ?? '', session.modelSelection),
            );
            yield* waitForSnapshot(handle, (current) => statuses(current).includes('completed'));

            const status = yield* tools.callTool(threadId, WORKTREE_STATUS_TOOL, {});
            expect(status).toMatchObject({ isError: false, structured: { inWorktree: false } });
            const moved = yield* tools.callTool(threadId, WORKTREE_HANDOFF_TOOL, {
              branch: 'carry on',
              startFromOrigin: false,
              continuationPrompt: session.messages[1],
            });
            expect(moved).toMatchObject({
              isError: false,
              structured: { branch: 'consola/carry-on', continues: true },
            });
            const done = yield* waitForSnapshot(
              handle,
              (current) =>
                statuses(current).filter((status) => status === 'completed').length === 2,
            );
            const folder = done.thread.worktreePath ?? '';
            expect(done.thread.branch).toBe('consola/carry-on');
            expect(git(folder, 'rev-parse', '--abbrev-ref', 'HEAD')).toBe('consola/carry-on');
            expect(basename(folder)).toMatch(
              new RegExp(`^${repositoryFolderName(basename(cwd))}-carry-on-[0-9a-f]{8}$`),
            );

            // Its checkout's changes are the worktree's.
            writeFileSync(join(folder, 'sprocket-notes.txt'), 'notes\n');
            const changes = yield* consolaToolServer({
              mcp: { threadForToken: () => null, expectedHost: () => null },
              folderOf: (id) => (id === threadId ? conversationFolder({ cwd, handle }) : null),
            }).callTool(threadId, 'consola_show_changes', {});
            expect(JSON.stringify(changes)).toContain('sprocket-notes.txt');
            const listed = yield* tools.callTool(threadId, WORKTREE_LIST_TOOL, { query: 'carry' });
            expect(JSON.stringify(listed)).toContain(folder);

            // Refused: a thread already in a worktree, and a thread that is not a session's own.
            const again = yield* tools.callTool(threadId, WORKTREE_HANDOFF_TOOL, {});
            expect(again).toMatchObject({ isError: true });
            expect(JSON.stringify(again)).toMatch(/already works in the worktree/);
            const sideChat = yield* tools.callTool(
              ThreadId.make('side-chat-sprocket'),
              WORKTREE_HANDOFF_TOOL,
              {},
            );
            expect(sideChat).toMatchObject({ isError: true });
            expect(JSON.stringify(sideChat)).toMatch(/own thread/);
          }),
        { rewrite: continuationOffered },
      ),
    REPLAY_TIMEOUT_MS * 2,
  );
});

describe('the handoff’s move', () => {
  it(
    'answers first, and moves the conversation only once its turn has settled',
    () =>
      withWorktreeSession(
        'simple',
        (session) =>
          Effect.gen(function* () {
            const { handle, threadId, worktreeSession, host } = session;
            const tools = host.tools((id) => (id === threadId ? worktreeSession : undefined));
            yield* handle.dispatch(
              sendMessage(session.spec, session.messages[0] ?? '', session.modelSelection),
            );
            yield* waitForSnapshot(handle, (current) => runStatus(current) === 'running');
            const moved = yield* tools.callTool(threadId, WORKTREE_HANDOFF_TOOL, {
              branch: 'after-the-turn',
              startFromOrigin: false,
            });
            expect(moved).toMatchObject({ isError: false });
            // Answered while the turn runs: nothing has moved yet, so nothing ends the turn.
            const answered = yield* handle.readNow(threadId);
            expect(answered.thread.worktreePath).toBeNull();
            expect(runStatus(answered)).not.toBe('completed');
            const bound = yield* waitForSnapshot(
              handle,
              (current) => current.thread.worktreePath !== null,
            );
            // The turn ended as it would have, then the conversation moved.
            expect(statuses(bound)).toEqual(['completed']);
            expect(bound.thread.branch).toBe('consola/after-the-turn');
            expect((yield* host.paths).preparing).toEqual([]);
          }),
        { rewrite: (transcript) => pacedTranscript(transcript, 200) },
      ),
    REPLAY_TIMEOUT_MS,
  );
});

describe('the handoff’s refusals and its rollback', () => {
  it(
    'refuses a branch that exists, and lets one of two handoffs at once through',
    () =>
      withWorktreeSession(
        'simple',
        (session) =>
          Effect.gen(function* () {
            const { cwd, threadId, worktreeSession, host, worktreesDir } = session;
            const tools = host.tools((id) => (id === threadId ? worktreeSession : undefined));
            git(cwd, 'branch', '-q', 'consola/taken');
            const taken = yield* tools.callTool(threadId, WORKTREE_HANDOFF_TOOL, {
              branch: 'taken',
              startFromOrigin: false,
            });
            expect(taken).toMatchObject({ isError: true });
            expect(JSON.stringify(taken)).toMatch(/already exists/);
            expect(readdirSync(worktreesDir)).toEqual([]);

            const before = new Set(branches(cwd));
            const both = yield* Effect.forEach(
              ['first', 'second'],
              (branch) =>
                tools.callTool(threadId, WORKTREE_HANDOFF_TOOL, { branch, startFromOrigin: false }),
              { concurrency: 'unbounded' },
            );
            expect(both.filter((answer) => !answer.isError)).toHaveLength(1);
            const refused = both.find((answer) => answer.isError);
            expect(JSON.stringify(refused)).toMatch(/already (works in the worktree|moving)/);
            // One worktree, one branch, the thread bound to it.
            expect(readdirSync(worktreesDir)).toHaveLength(1);
            expect(branches(cwd).filter((branch) => !before.has(branch))).toHaveLength(1);
            yield* waitForSnapshot(
              session.handle,
              (current) => current.thread.worktreePath !== null,
            );
          }),
        { cutShort: true },
      ),
    REPLAY_TIMEOUT_MS,
  );

  it(
    'takes back its worktree and branch when the binding fails',
    () =>
      Effect.gen(function* () {
        const gate = yield* Deferred.make<void>();
        return yield* Effect.promise(() =>
          withWorktreeSession(
            'simple',
            (session) =>
              Effect.gen(function* () {
                const { cwd, threadId, worktreeSession, host, worktreesDir } = session;
                const tools = host.tools((id) => (id === threadId ? worktreeSession : undefined));
                const before = new Set(branches(cwd));
                // Named from its continuation, which waits on the gate.
                const moving = yield* tools
                  .callTool(threadId, WORKTREE_HANDOFF_TOOL, {
                    startFromOrigin: false,
                    continuationPrompt: 'Carry on.',
                  })
                  .pipe(Effect.forkChild);
                yield* Effect.sleep('200 millis');
                // Meanwhile the thread is bound elsewhere: the handoff's compare-and-set fails.
                const elsewhere = join(worktreesDir, 'bound-elsewhere');
                git(cwd, 'worktree', 'add', '-q', '-b', 'consola/elsewhere', elsewhere);
                const orchestrator = Context.get(session.context, Orchestrator.OrchestratorV2);
                yield* orchestrator.dispatch({
                  type: 'thread.metadata.update',
                  commandId: CommandId.make(`command:${session.spec.sessionId}:elsewhere`),
                  threadId,
                  worktreePath: elsewhere,
                  branch: 'consola/elsewhere',
                  expectedWorktreePath: null,
                });
                yield* Deferred.succeed(gate, undefined);
                const answer = yield* Fiber.join(moving);
                expect(answer).toMatchObject({ isError: true });
                // Nothing it made is left: only the folder bound elsewhere, and its branch.
                expect(readdirSync(worktreesDir)).toEqual(['bound-elsewhere']);
                expect(branches(cwd).filter((branch) => !before.has(branch))).toEqual([
                  'consola/elsewhere',
                ]);
                expect((yield* session.host.paths).preparing).toEqual([]);
              }),
            { gate, cutShort: true },
          ),
        );
      }).pipe(Effect.runPromise),
    REPLAY_TIMEOUT_MS,
  );

  it(
    'refuses a session whose folder is itself a worktree, the handoff and the first message alike',
    () =>
      withWorktreeSession(
        'simple',
        (session) =>
          Effect.gen(function* () {
            const { threadId, worktreeSession, host, handle } = session;
            const tools = host.tools((id) => (id === threadId ? worktreeSession : undefined));
            const refused = yield* tools.callTool(threadId, WORKTREE_HANDOFF_TOOL, {
              startFromOrigin: false,
            });
            expect(refused).toMatchObject({ isError: true });
            expect(JSON.stringify(refused)).toMatch(/is itself a worktree/);
            const first = yield* handle
              .dispatch(
                session.firstMessage({ type: 'worktree', baseRef: 'HEAD', startFromOrigin: false }),
              )
              .pipe(Effect.flip);
            expect(first.message).toMatch(/is itself a worktree/);
            // A base that reads as an option is refused before git sees it.
            const option = yield* handle
              .dispatch(
                session.firstMessage({
                  type: 'worktree',
                  baseRef: '--upload-pack=touch /tmp/sprocket',
                  startFromOrigin: true,
                }),
              )
              .pipe(Effect.flip);
            expect(option._tag).toBe('WorkspaceStartRefused');
            expect(handle.snapshot().runs).toEqual([]);
          }),
        {
          cutShort: true,
          sessionFolder: (repository) => {
            const linked = join(mkdtempSync(join(tmpdir(), 'consola-linked-')), 'linked');
            git(repository, 'worktree', 'add', '-q', '-b', 'linked', linked);
            return linked;
          },
        },
      ),
    REPLAY_TIMEOUT_MS,
  );

  it(
    'runs no hook of the repository or of the base branch while it makes the worktree',
    () =>
      withWorktreeSession('simple', (session) =>
        Effect.gen(function* () {
          const { handle, cwd } = session;
          const base = git(cwd, 'rev-parse', '--abbrev-ref', 'HEAD');
          const marks = mkdtempSync(join(tmpdir(), 'consola-hook-marks-'));
          const hook = (mark: string) => `#!/bin/sh
echo ran > '${join(marks, mark)}'
`;
          // A hook of the branch's own (core.hooksPath inside the checkout), and one of the
          // repository's own hooks folder.
          mkdirSync(join(cwd, '.githooks'));
          writeFileSync(join(cwd, '.githooks', 'post-checkout'), hook('branch-hook'));
          chmodSync(join(cwd, '.githooks', 'post-checkout'), 0o755);
          git(cwd, 'add', '.githooks');
          git(
            cwd,
            '-c',
            'user.name=Sprocket',
            '-c',
            'user.email=s@example.com',
            'commit',
            '-q',
            '-m',
            'hooks',
          );
          git(cwd, 'config', 'core.hooksPath', '.githooks');
          // As git runs them for a person: the branch's hook runs on a checkout.
          const probe = join(marks, 'probe');
          git(cwd, 'worktree', 'add', '-q', '-b', 'probe', probe);
          expect(existsSync(join(marks, 'branch-hook'))).toBe(true);
          git(cwd, 'worktree', 'remove', '--force', probe);
          git(cwd, 'branch', '-q', '-D', 'probe');
          rmSync(join(marks, 'branch-hook'));

          yield* handle.dispatch(
            session.firstMessage({ type: 'worktree', baseRef: base, startFromOrigin: false }),
          );
          const done = yield* waitForSnapshot(handle, (current) =>
            statuses(current).includes('completed'),
          );
          expect(done.thread.worktreePath).not.toBeNull();
          expect(readdirSync(marks)).toEqual([]);
          rmSync(marks, { recursive: true, force: true });
        }),
      ),
    REPLAY_TIMEOUT_MS,
  );
});

describe('what a preparation remembers and takes back', () => {
  it('remembers a renamed branch as git renames it, and fails when the thread cannot record it', () =>
    Effect.gen(function* () {
      const remembered: string[] = [];
      const recorded: string[] = [];
      const renamed = yield* renameTemporaryBranch(
        {
          stillBound: Effect.succeed(true),
          rename: (to) => Effect.succeed(`${to}-2`),
          renamed: (branch) => remembered.push(branch),
          record: (branch) =>
            Effect.sync(() => {
              recorded.push(branch);
            }),
        },
        'consola/fix',
      );
      expect(renamed).toBe('consola/fix-2');
      expect(remembered).toEqual(['consola/fix-2']);
      expect(recorded).toEqual(['consola/fix-2']);

      // The record fails after git renamed it: the preparation knows the new name, and fails.
      const forgotten: string[] = [];
      const failed = yield* renameTemporaryBranch(
        {
          stillBound: Effect.succeed(true),
          rename: (to) => Effect.succeed(to),
          renamed: (branch) => forgotten.push(branch),
          record: () => Effect.fail(new CompositionFailed({ cause: 'the record refused it' })),
        },
        'consola/fix',
      ).pipe(Effect.flip);
      expect(failed._tag).toBe('CompositionFailed');
      expect(forgotten).toEqual(['consola/fix']);

      // A cancel as git renames it still leaves the new name remembered.
      const gate = yield* Deferred.make<void>();
      const interruptedRemembered: string[] = [];
      const fiber = yield* renameTemporaryBranch(
        {
          stillBound: Effect.succeed(true),
          rename: (to) => Deferred.await(gate).pipe(Effect.as(to)),
          renamed: (branch) => interruptedRemembered.push(branch),
          record: () => Effect.never,
        },
        'consola/fix',
      ).pipe(Effect.forkChild);
      yield* Effect.yieldNow;
      const interrupting = yield* Fiber.interrupt(fiber).pipe(Effect.forkChild);
      yield* Deferred.succeed(gate, undefined);
      yield* Fiber.join(interrupting);
      expect(interruptedRemembered).toEqual(['consola/fix']);

      // A git rename that fails keeps the temporary branch, and nothing is recorded.
      const kept = yield* renameTemporaryBranch(
        {
          stillBound: Effect.succeed(true),
          rename: () => Effect.fail(new CompositionFailed({ cause: 'git refused it' })),
          renamed: () => expect.unreachable(),
          record: () => Effect.sync(() => expect.unreachable()),
        },
        'consola/fix',
      );
      expect(kept).toBeNull();
      // Nor is anything renamed once the thread moved on.
      expect(
        yield* renameTemporaryBranch(
          {
            stillBound: Effect.succeed(false),
            rename: () => Effect.sync(() => expect.unreachable()),
            renamed: () => expect.unreachable(),
            record: () => Effect.sync(() => expect.unreachable()),
          },
          'consola/fix',
        ),
      ).toBeNull();
    }).pipe(Effect.scoped, Effect.runPromise));

  it('deletes the branch it made even when its worktree cannot be removed', () =>
    Effect.gen(function* () {
      const done: string[] = [];
      yield* takeBackWorktree({
        removeWorktree: Effect.fail(new CompositionFailed({ cause: 'locked' })),
        deleteBranch: Effect.sync(() => {
          done.push('branch deleted');
        }),
        folder: '/w/catalog-portal-1a2b3c4d',
      });
      expect(done).toEqual(['branch deleted']);
      yield* takeBackWorktree({
        removeWorktree: Effect.sync(() => {
          done.push('worktree removed');
        }),
        deleteBranch: Effect.fail(new CompositionFailed({ cause: 'checked out' })),
        folder: '/w/catalog-portal-1a2b3c4d',
      });
      expect(done).toEqual(['branch deleted', 'worktree removed']);
    }).pipe(Effect.runPromise));
});
