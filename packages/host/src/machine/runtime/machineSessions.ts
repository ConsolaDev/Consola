/**
 * The machine host's sessions: many on one composition of the orchestration (the core's
 * `buildComposition`, over t3's SQLite file in the state folder), each on the harness instance its
 * harness record becomes (`harnessInstanceOf`), which this writes into the orchestration's settings
 * for t3's settings watcher to hydrate. A session opens once; opening it again while it is open
 * answers it as it is, and after a restart opens it over its record, which still holds its thread.
 * Closing it closes its thread's handle first (no command is taken from then on, and its sockets
 * close: `ThreadHandle.closed`), then lets its provider sessions go, and its side chats' (t3's `detach`, which ends a
 * CLI no other thread uses); its thread stays in the record.
 *
 * Every open keeps the folder-trust rule (`machine/core/folderTrust.ts`): a session loads its
 * folder's own settings only where its CLI's record trusts the folder or the person said yes
 * (`folderAnswer`), opens on the record's instance that loads nothing from the folder where they
 * said no, and is refused with the question to put to them where neither is known.
 */
import * as Context from 'effect/Context';
import * as Duration from 'effect/Duration';
import * as Effect from 'effect/Effect';
import * as Exit from 'effect/Exit';
import * as FileSystem from 'effect/FileSystem';
import * as Option from 'effect/Option';
import * as Path from 'effect/Path';
import * as Schema from 'effect/Schema';
import * as Scope from 'effect/Scope';
import * as Semaphore from 'effect/Semaphore';
import * as ChildProcessSpawner from 'effect/process/ChildProcessSpawner';
import { ThreadId } from '@consola/conversation';
import { FOLDER_QUESTION_TYPE } from '@consola/runner-protocol';
import type { RuntimeMode } from '@consola/conversation';
import * as Orchestrator from '@consola/orchestration/orchestration-v2/Orchestrator.ts';
import * as ProviderSessionManager from '@consola/orchestration/orchestration-v2/ProviderSessionManager.ts';
import * as ProjectService from '@consola/orchestration/project/ProjectService.ts';
import * as ProviderRegistry from '@consola/orchestration/provider/ProviderRegistry.ts';
import * as ServerSettings from '@consola/orchestration/serverSettings.ts';
import type { SessionSpec } from '../../core/sessionSpec.ts';
import { MACHINE_HOST_COMMANDS } from '../../core/commandPolicy.ts';
import {
  buildComposition,
  NOTHING_ADDED,
  openSessionIn,
  ThreadRuntimeError,
} from '../../runtime/threadRuntime.ts';
import type { Composition, CompositionLayer, ThreadHandle } from '../../runtime/threadRuntime.ts';
import type { CompositionOptions } from '../../runtime/orchestration.ts';
import { makeWorktreeHost } from '../../runtime/worktrees.ts';
import type { WorktreeHost } from '../../runtime/worktrees.ts';
import {
  argumentsIntoFolderReason,
  decideCliGate,
  decideFolder,
  decideHeldFolder,
  folderQuestion,
  folderQuestionReason,
} from '../core/folderTrust.ts';
import type { FolderSettings } from '../core/folderTrust.ts';
import {
  folderSettingsOfInstance,
  harnessInstanceOf,
  machineHarnessOf,
  modelSelectionOn,
} from '../core/harnessRecord.ts';
import type { HarnessInstance } from '../core/harnessRecord.ts';
import { openingRuntimeMode } from '../core/openingMode.ts';
import type { OpenRequest, OpenSessionView } from '../core/requests.ts';
import { argumentsIntoFolder, cliTrustsFolder, cliVersion, folderLoads } from './folderTrust.ts';

/**
 * A request the machine host does not carry out, and why, in words; and, when it waits for the
 * person's answer for the folder, the question to put to them (`@consola/runner-protocol`'s
 * `FolderQuestion`).
 */
export class MachineRefused extends Schema.TaggedError<MachineRefused>()('MachineRefused', {
  reason: Schema.String,
  question: Schema.optionalKey(
    Schema.Struct({
      type: Schema.Literal(FOLDER_QUESTION_TYPE),
      cwd: Schema.String,
      harnessId: Schema.String,
      loads: Schema.Array(Schema.String),
    }),
  ),
}) {
  override get message(): string {
    return this.reason;
  }
}

/** The machine host could not build or start its composition. */
export class MachineStartFailed extends Schema.TaggedError<MachineStartFailed>()(
  'MachineStartFailed',
  { cause: Schema.Defect() },
) {
  override get message(): string {
    return 'The machine host could not start its orchestration.';
  }
}

/** An open session: what the list answers, what it takes of its folder, and its thread. */
export type MachineSession = OpenSessionView & {
  readonly folderSettings: FolderSettings;
  readonly handle: ThreadHandle;
};

export interface MachineSessions {
  /**
   * Opens a session, or answers it as it is when it is open on the same harness and folder; one
   * open, or recorded, on another harness or folder is refused (`MachineRefused`).
   */
  readonly open: (
    request: OpenRequest,
  ) => Effect.Effect<MachineSession, MachineRefused | ThreadRuntimeError>;
  /** The open sessions, in the order they opened. */
  readonly list: () => readonly MachineSession[];
  /** An open session, or undefined. */
  readonly get: (sessionId: string) => MachineSession | undefined;
  /** Closes an open session; false when none of that id is open. */
  readonly close: (sessionId: string) => Effect.Effect<boolean>;
  /**
   * A conversation's own worktree (`runtime/worktrees.ts`), where the host was started with a
   * worktrees folder; null where it was not, and then no session offers one.
   */
  readonly worktrees: WorktreeHost | null;
}

/** How the machine host's sessions run beyond their composition. */
export interface MachineSessionsOptions {
  /**
   * The folder every conversation's own worktree is made in, directly (`--worktrees-dir`, main's
   * managed worktrees folder). Absent, the host makes no worktrees: no tools, no capability, and a
   * message that asks for one is refused.
   */
  readonly worktreesDir?: string;
}

/** How long a harness instance just written has to appear in t3's provider list. */
const INSTANCE_WAIT = Duration.seconds(30);

/**
 * The composition the machine host runs: its instances from the settings, its record a file, this
 * machine's ports scanned for the servers its agents start.
 */
export const machineComposition = (stateDir: string): CompositionOptions => ({
  stateDir,
  instances: { fromSettings: true },
  record: 'file',
  ports: 'scanned',
});

const sameConfig = (left: unknown, right: unknown): boolean =>
  JSON.stringify(left) === JSON.stringify(right);

/**
 * The machine host's sessions over `composition` (`layerComposition(machineComposition(...))` in
 * production), built and started in the caller's scope: closing it closes every session, then
 * shuts the orchestration's providers down.
 */
const makeSessions = (
  composition: CompositionLayer,
  options: MachineSessionsOptions,
  recordedIn?: RuntimeMode,
): Effect.Effect<MachineSessions, MachineStartFailed, Scope.Scope> =>
  Effect.gen(function* () {
    const context: Composition = yield* buildComposition(
      composition,
      (cause) => new MachineStartFailed({ cause }),
    );
    const worktrees =
      options.worktreesDir === undefined
        ? null
        : yield* makeWorktreeHost(context, { worktreesDir: options.worktreesDir });
    const machineScope = yield* Effect.scope;
    const lock = yield* Semaphore.make(1);
    const settings = Context.get(context, ServerSettings.ServerSettingsService);
    const providers = Context.get(context, ProviderRegistry.ProviderRegistry);
    const providerSessions = Context.get(context, ProviderSessionManager.ProviderSessionManagerV2);
    const orchestrator = Context.get(context, Orchestrator.OrchestratorV2);
    const projects = Context.get(context, ProjectService.ProjectService);
    const open = new Map<
      string,
      { readonly session: MachineSession; readonly scope: Scope.Closeable }
    >();

    // The record's instance, written into t3's settings when it is not there as it is, then
    // awaited in t3's provider list, which the settings watcher fills.
    const writeInstance = (instance: HarnessInstance) =>
      Effect.gen(function* () {
        const now = yield* settings.getSettings;
        if (!sameConfig(now.providerInstances[instance.instanceId], instance.config)) {
          yield* settings.updateSettings({
            providerInstances: { ...now.providerInstances, [instance.instanceId]: instance.config },
          });
        }
        while (
          !(yield* providers.getProviders).some(
            (provider) => provider.instanceId === instance.instanceId,
          )
        ) {
          yield* Effect.sleep(Duration.millis(20));
        }
      }).pipe(
        Effect.timeoutOrElse({
          duration: INSTANCE_WAIT,
          orElse: () =>
            Effect.fail(
              new MachineRefused({
                reason: `Harness ${instance.config.displayName}'s instance did not come up.`,
              }),
            ),
        }),
        Effect.catchTag('ServerSettingsError', (cause) =>
          Effect.fail(
            new MachineRefused({ reason: `The settings could not be written: ${cause.message}` }),
          ),
        ),
      );

    const closeEntry = Effect.fn('MachineSessions.close')(function* (sessionId: string) {
      const entry = open.get(sessionId);
      if (entry === undefined) return false;
      open.delete(sessionId);
      // Its side chats close with it (CON-262): read from the record before the handle closes.
      const sideChats = entry.session.handle.sideChats;
      const sideChatIds =
        sideChats === null
          ? []
          : yield* sideChats.list.pipe(
              Effect.map((listed) => listed.map((chat) => chat.threadId)),
              Effect.catchCause((cause) =>
                Effect.logWarning(
                  `Session ${sessionId}'s side chats could not be read.`,
                  cause,
                ).pipe(Effect.as([])),
              ),
            );
      // The handle first: it takes no command from then on (one under way is waited for), so no
      // turn starts a CLI after its provider sessions were let go, and its sockets close.
      yield* Scope.close(entry.scope, Exit.void);
      // The session's thread's provider sessions, and each side chat's, let go.
      for (const threadId of [ThreadId.make(sessionId), ...sideChatIds]) {
        // Read from the record, not the handle's last snapshot, which stopped following it.
        const providerThreads = yield* orchestrator.getThreadSnapshot(threadId).pipe(
          Effect.map((snapshot) => snapshot.projection.providerThreads),
          Effect.catchCause((cause) =>
            Effect.logWarning(
              `Session ${sessionId}'s provider sessions could not be read.`,
              cause,
            ).pipe(
              Effect.as(
                threadId === sessionId ? entry.session.handle.snapshot().providerThreads : [],
              ),
            ),
          ),
        );
        const sessionIds = new Set(
          providerThreads.flatMap((thread) =>
            thread.providerSessionId === null ? [] : [thread.providerSessionId],
          ),
        );
        for (const providerSessionId of sessionIds) {
          yield* providerSessions
            .detach({
              providerSessionId,
              threadId,
              detail: 'The session was closed.',
              revokeMcpCredential: true,
            })
            .pipe(
              Effect.catchCause((cause) =>
                Effect.logWarning(`Session ${sessionId}'s provider session did not let go.`, cause),
              ),
            );
        }
      }
      return true;
    });

    const close = (sessionId: string) => lock.withPermits(1)(closeEntry(sessionId));

    // The record's thread of the session, if it holds one: what the record's instance it is on
    // takes of its folder, or why it may not open as `request` asks. The record keeps the
    // thread's instance (one of the harness record's: `harness-<id>` or `nofolder-<id>`) and its
    // folder's project.
    const recordedOn = (request: OpenRequest) =>
      Effect.gen(function* () {
        const thread = yield* orchestrator.getThreadShell(ThreadId.make(request.sessionId));
        if (thread === null) return null;
        // The folder's project as t3 finds it (it normalizes the path), so the same folder matches.
        const folderProject = yield* projects.getByWorkspaceRoot(request.cwd);
        const recordedRoot = Option.match(yield* projects.getById(thread.projectId), {
          onNone: () => 'a folder it no longer has',
          onSome: (project) => project.workspaceRoot,
        });
        const held = folderSettingsOfInstance(request.harness, thread.providerInstanceId);
        if (held === null) {
          return {
            refused: `Session ${request.sessionId} is recorded on ${thread.providerInstanceId} in ${recordedRoot}, not on harness ${request.harness.id}.`,
          };
        }
        if (Option.isNone(folderProject) || folderProject.value.id !== thread.projectId) {
          return {
            refused: `Session ${request.sessionId} is recorded in ${recordedRoot}, not in ${request.cwd}.`,
          };
        }
        return { held };
      }).pipe(
        Effect.mapError(
          (cause) =>
            new ThreadRuntimeError({ sessionId: request.sessionId, operation: 'open', cause }),
        ),
      );

    const fileSystem = Context.get(context, FileSystem.FileSystem);
    const path = Context.get(context, Path.Path);
    const spawner = Context.get(context, ChildProcessSpawner.ChildProcessSpawner);
    const withFiles = <A>(effect: Effect.Effect<A, never, FileSystem.FileSystem | Path.Path>) =>
      effect.pipe(
        Effect.provideService(FileSystem.FileSystem, fileSystem),
        Effect.provideService(Path.Path, path),
      );

    // What the session takes of its folder, by the folder-trust rule, given what it is open or
    // recorded on (`held`); or the refusal, with the question for the person where the rule
    // waits for their answer. A conversation that began without its folder's settings goes on
    // without them, so its CLI's record is not read.
    // A CLI's version as its binary last answered it, by its path: asked again only once the
    // binary changed (its modification time or size), so reopening never waits on it.
    const versions = new Map<string, { readonly stamp: string; readonly version: string | null }>();
    const versionOf = Effect.fn('MachineSessions.versionOf')(function* (
      record: OpenRequest['harness'],
    ) {
      const binary = record.binaryPath;
      const stamp =
        binary === undefined || !binary.startsWith('/')
          ? null
          : yield* fileSystem.stat(binary).pipe(
              Effect.map((info) =>
                JSON.stringify([
                  Option.getOrUndefined(info.mtime)?.getTime(),
                  Number(info.size),
                  record.configDir ?? '',
                ]),
              ),
              Effect.orElseSucceed(() => null),
            );
      const cached = binary === undefined ? undefined : versions.get(binary);
      if (stamp !== null && cached?.stamp === stamp) return cached.version;
      const version = yield* cliVersion(record).pipe(
        Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
      );
      if (binary !== undefined && stamp !== null) versions.set(binary, { stamp, version });
      return version;
    });

    const folderSettingsFor = Effect.fn('MachineSessions.folderSettingsFor')(function* (
      request: OpenRequest,
      held: FolderSettings | null,
      alreadyOpen = false,
    ) {
      const known = machineHarnessOf(request.harness);
      if ('refused' in known) return yield* new MachineRefused({ reason: known.refused });
      const cliTrusts =
        held === 'none' ? false : yield* withFiles(cliTrustsFolder(request.harness, request.cwd));
      // A CLI that keeps an untrusted folder out itself is counted on only from the version whose
      // gate was seen; an older one opens only where its record trusts the folder. A session
      // already open passed it as it opened.
      if (
        known.folderGate === 'cli' &&
        known.cliGateSince !== undefined &&
        !cliTrusts &&
        !alreadyOpen
      ) {
        const gate = decideCliGate({
          harnessId: request.harness.id,
          cwd: request.cwd,
          since: known.cliGateSince,
          cliTrusts,
          version: yield* versionOf(request.harness),
        });
        if (gate !== 'holds') return yield* new MachineRefused({ reason: gate.refused });
      }
      const decision = decideHeldFolder(
        decideFolder({
          gate: known.folderGate,
          cliTrusts,
          ...(request.folderAnswer === undefined ? {} : { answer: request.folderAnswer }),
        }),
        held,
        request.sessionId,
      );
      if ('refused' in decision) return yield* new MachineRefused({ reason: decision.refused });
      if ('ask' in decision) {
        // The folder by its real path, which main keys the person's answer by: an open through a
        // link to it, or by another spelling of it, finds the same answer; what it loads is read
        // from there too, as the CLI sees its working folder.
        const folder = yield* fileSystem
          .realPath(request.cwd)
          .pipe(Effect.orElseSucceed(() => request.cwd));
        const loads = yield* withFiles(folderLoads(request.harness, folder));
        return yield* new MachineRefused({
          reason: folderQuestionReason(folder, request.harness.id),
          question: folderQuestion(folder, request.harness.id, loads),
        });
      }
      return decision.settings;
    });

    const openSession = (request: OpenRequest) =>
      lock.withPermits(1)(
        Effect.gen(function* () {
          const existing = open.get(request.sessionId);
          if (existing !== undefined) {
            if (
              existing.session.harnessId !== request.harness.id ||
              existing.session.cwd !== request.cwd
            ) {
              return yield* new MachineRefused({
                reason: `Session ${request.sessionId} is open on harness ${existing.session.harnessId} in ${existing.session.cwd}.`,
              });
            }
            // As it is, where the folder-trust rule lets it go on.
            yield* folderSettingsFor(request, existing.session.folderSettings, true);
            return existing.session;
          }
          const known = machineHarnessOf(request.harness);
          if ('refused' in known) return yield* new MachineRefused({ reason: known.refused });
          // After a restart the record may hold the thread: it opens only on the harness and in
          // the folder it was recorded on, as an open session does, on the instance it is on.
          const recorded = yield* recordedOn(request);
          if (recorded !== null && 'refused' in recorded) {
            return yield* new MachineRefused({ reason: recorded.refused });
          }
          const folderSettings = yield* folderSettingsFor(request, recorded?.held ?? null);
          // On the instance that loads nothing of the folder, no argument may bring its files in.
          const intoFolder = folderSettings === 'none' ? argumentsIntoFolder(request.harness) : [];
          if (intoFolder.length > 0) {
            return yield* new MachineRefused({
              reason: argumentsIntoFolderReason(request.harness.id, intoFolder),
            });
          }
          const instance = harnessInstanceOf(request.harness, folderSettings);
          if ('refused' in instance) return yield* new MachineRefused({ reason: instance.refused });
          yield* writeInstance(instance);
          const spec: SessionSpec = {
            sessionId: request.sessionId,
            harness: instance.harness,
            cwd: request.cwd,
            modelSelection: modelSelectionOn(instance, request.model),
          };
          // A new thread opens in the mode main asked for (the person's last choice), or the
          // nearest below it the instance offers; a replay, in the mode it was recorded in.
          const offered = (yield* providers.getProviders).find(
            (provider) => provider.instanceId === instance.instanceId,
          )?.supportedRuntimeModes;
          const runtimeMode = recordedIn ?? openingRuntimeMode(request.runtimeMode, offered);
          const scope = yield* Scope.fork(machineScope);
          const { handle } = yield* openSessionIn(context, spec, NOTHING_ADDED, {
            runtimeMode,
            // The person's own sessions: the desktop's switcher may change a running thread's mode.
            commands: MACHINE_HOST_COMMANDS,
            // Many sessions on many instances: each thread titles on its own
            // (`ThreadTitleModel`), and no session's open moves the composition's text model.
            textModel: 'none',
            stop: 'commands',
            running: 'machine',
            ...(worktrees === null ? {} : { worktrees: worktrees.open }),
          }).pipe(
            Scope.provide(scope),
            Effect.onError(() => Scope.close(scope, Exit.void)),
          );
          const session: MachineSession = {
            sessionId: request.sessionId,
            harnessId: request.harness.id,
            instanceId: instance.instanceId,
            cwd: request.cwd,
            folderSettings,
            handle,
          };
          open.set(request.sessionId, { session, scope });
          // Its runs that wait on a worktree are prepared in its own scope.
          if (worktrees !== null) {
            yield* worktrees
              .watch({
                threadId: ThreadId.make(request.sessionId),
                projectRoot: request.cwd,
                handle,
              })
              .pipe(Scope.provide(scope));
          }
          // A thread whose stream ended would show a stale conversation: the session closes.
          yield* handle.ended.pipe(
            Effect.catchCause((cause) =>
              Effect.logError(`Session ${request.sessionId} stopped.`, cause).pipe(
                Effect.andThen(close(request.sessionId).pipe(Effect.forkIn(machineScope))),
              ),
            ),
            Effect.forkIn(scope),
          );
          return session;
        }),
      );

    // Every session closes before the composition does.
    yield* Effect.addFinalizer(() => Effect.forEach([...open.keys()], close, { discard: true }));

    const sessions: MachineSessions = {
      open: openSession,
      list: () => [...open.values()].map((entry) => entry.session),
      get: (sessionId) => open.get(sessionId)?.session,
      close,
      worktrees,
    };
    return sessions;
  });

/**
 * The machine host's sessions: every new thread in the mode main asks for, the person's last
 * choice (`openingRuntimeMode`), `approval-required` until they make one.
 */
export const makeMachineSessions = (
  composition: CompositionLayer,
  options: MachineSessionsOptions = {},
) => makeSessions(composition, options);

/** What only a test may change: the mode a replayed fixture was recorded in. */
export interface MachineSessionsTestSeam extends MachineSessionsOptions {
  readonly runtimeMode?: RuntimeMode;
}

/**
 * `makeMachineSessions` with the seam t3's replays need, for tests only: `boundary.test.ts`
 * refuses every name ending in `ForTests` outside tests and other seams.
 */
export const makeMachineSessionsForTests = (
  composition: CompositionLayer,
  seam: MachineSessionsTestSeam,
) =>
  makeSessions(
    composition,
    seam.worktreesDir === undefined ? {} : { worktreesDir: seam.worktreesDir },
    seam.runtimeMode,
  );
