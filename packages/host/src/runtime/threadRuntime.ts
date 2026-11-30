// @effect-diagnostics nodeBuiltinImport:off - A session's project is named after its folder, and its saved MCP app documents are read from where the orchestration saved them.
import { constants, open } from 'node:fs/promises';
import { basename } from 'node:path';
import { CommandId, ProjectId, ThreadId } from '@consola/conversation';
import type {
  ModelSelection,
  OrchestrationV2Command,
  OrchestrationV2StoredEvent,
  OrchestrationV2ThreadProjection,
  OrchestrationV2CommandOutputError,
  OrchestrationV2CommandOutputFrame,
  OrchestrationV2ShellSnapshot,
  OrchestrationV2ThreadShell,
  OrchestrationV2TurnItem,
  ProviderInstanceId,
  RuntimeMode,
  TurnItemId,
} from '@consola/conversation';
import type { AnyProviderDriver } from '@consola/harness-core/server/driver';
import * as Cause from 'effect/Cause';
import * as Clock from 'effect/Clock';
import * as Context from 'effect/Context';
import * as Deferred from 'effect/Deferred';
import * as Duration from 'effect/Duration';
import * as Effect from 'effect/Effect';
import * as Layer from 'effect/Layer';
import * as Logger from 'effect/Logger';
import * as Option from 'effect/Option';
import * as Schema from 'effect/Schema';
import type * as Scope from 'effect/Scope';
import * as Semaphore from 'effect/Semaphore';
import * as Stream from 'effect/Stream';
import * as SubscriptionRef from 'effect/SubscriptionRef';
import { resolveAttachmentPathById } from '@consola/orchestration/attachmentStore.ts';
import { CONVERSATION_RECORD_APP_DOCUMENT_MAX_BYTES } from '@consola/runner-protocol';
import * as ServerConfig from '@consola/orchestration/config.ts';
import * as CommandOutputHub from '@consola/orchestration/orchestration-v2/CommandOutputHub.ts';
import * as McpAppRequests from '@consola/orchestration/mcpApps/McpAppRequests.ts';
import { projectTurnItemForDetail } from '@consola/orchestration/orchestration-v2/WireProjection.ts';
import * as Orchestrator from '@consola/orchestration/orchestration-v2/Orchestrator.ts';
import { ORCHESTRATION_V2_PROJECTION_SCHEMA_VERSION } from '@consola/orchestration/orchestration-v2/ProjectionStore.ts';
import * as ProjectService from '@consola/orchestration/project/ProjectService.ts';
import * as ProviderRegistry from '@consola/orchestration/provider/ProviderRegistry.ts';
import * as ServerSettings from '@consola/orchestration/serverSettings.ts';
import {
  claimsHostId,
  decideCommand,
  otherInstanceNamed,
  decideQueuedRun,
  HOST_ID_PREFIX,
} from '../core/commandPolicy.ts';
import type { SessionSpec } from '../core/sessionSpec.ts';
import { dispatchWithStoredAttachments, makeAttachmentUploads } from './attachmentUploads.ts';
import type { AttachmentUploads } from './attachmentUploads.ts';
import { defaultModelSelection, hostDriverFor, titleModelSelection } from './drivers.ts';
import type { HostDriversEnv } from './drivers.ts';
import {
  layerOrchestration,
  layerOrchestrationForTests,
  shutdownOrchestration,
  startOrchestration,
} from './orchestration.ts';
import type { layerComposition } from './orchestration.ts';
import type { OrchestrationOptions } from './orchestration.ts';

/** One stored event of the thread: `{ sequence, event }`, and the command that caused it. */
export type ThreadEvent = OrchestrationV2StoredEvent;

/**
 * A saved MCP app document's bytes at `path`, or null when the file is not a regular file, is
 * longer than `CONVERSATION_RECORD_APP_DOCUMENT_MAX_BYTES` or changed while it is read; it throws
 * for one it cannot open, a link among them (`O_NOFOLLOW`: the id names a file in the attachments
 * folder, never one a link there points to). Never reads past that cap. It opens without waiting
 * (`O_NONBLOCK`, which changes nothing for a regular file): opening a FIFO for reading would
 * otherwise wait for a writer, inside the record's uninterruptible print, for good.
 */
export async function readSavedAppDocument(path: string): Promise<Uint8Array | null> {
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = await file.stat();
    if (!stat.isFile() || stat.size > CONVERSATION_RECORD_APP_DOCUMENT_MAX_BYTES) return null;
    // One byte more than it says, to see a file that grew since.
    const buffer = new Uint8Array(stat.size + 1);
    let length = 0;
    while (length < buffer.length) {
      const { bytesRead } = await file.read(buffer, length, buffer.length - length, length);
      if (bytesRead === 0) break;
      length += bytesRead;
    }
    return length === stat.size ? buffer.subarray(0, length) : null;
  } finally {
    await file.close();
  }
}
/** One Consola session, run as one t3 thread whose id is the session id. */
export type ThreadHandle = {
  /**
   * The thread's projection as t3's server reads it (`getThreadSnapshot`), kept current whether
   * or not anything reads `events`. Project it for the wire before sending, as t3's `ws.ts` does.
   */
  snapshot(): OrchestrationV2ThreadProjection;
  /** The last stored event `snapshot()` holds, as t3's snapshot item carries it. */
  snapshotSequence(): number;
  /**
   * `snapshot()` now, then each projection that replaces it: one per refresh, after every stored
   * event and every dispatch, so a reader sees what `snapshot()` would answer at that moment.
   */
  snapshots(): Stream.Stream<OrchestrationV2ThreadProjection>;
  /**
   * The thread's stored events after `afterSequence` (every one when it is omitted), replayed
   * from storage and then live, projected for the wire as t3's `streamStoredEventsFrom` gives
   * them; each run is its own subscription. To join a snapshot, read `snapshotSequence()` and
   * `snapshot()` together, then pass that sequence: no event is missed or repeated.
   */
  events(afterSequence?: number): Stream.Stream<ThreadEvent, ThreadRuntimeError>;
  /**
   * Runs one of the commands the host offers (`decideCommand`); refuses every other, and one that
   * takes an id the host keeps for its own (`claimsHostId`), a removal or start of a queued run
   * whose message is not a person's (`decideQueuedRun`, `QueuedRunRefused`), one that names a
   * provider instance other than the thread's own (`otherInstanceNamed`, `InstanceRefused`), and
   * every command once the session is closed (`SessionClosed`). Answers t3's dispatch result: the sequence the command's events
   * were stored at (a command id already accepted is not run again, and answers its first
   * sequence).
   */
  dispatch(
    command: OrchestrationV2Command,
  ): Effect.Effect<
    { readonly sequence: number },
    | NotOfferedError
    | HostIdRefused
    | QueuedRunRefused
    | InstanceRefused
    | SessionClosed
    | AttachmentRefused
    | ThreadRuntimeError
  >;
  /**
   * The session's uploaded attachments (`attachments.upload`, CON-232): a message or an answer
   * names only the ones stored here for its thread, and `dispatch` carries the host's own copy of
   * each.
   */
  readonly attachments: AttachmentUploads;
  /**
   * The live output of one of the thread's command rows, from t3's `CommandOutputHub` (the one
   * its provider sessions write to), as t3's `subscribeCommandOutput` serves it.
   */
  commandOutput(
    itemId: TurnItemId,
  ): Stream.Stream<OrchestrationV2CommandOutputFrame, OrchestrationV2CommandOutputError>;
  /**
   * What the thread's MCP apps ask of their servers (the orchestration's `McpAppRequests`): a
   * tool call, a tool's definition, a resource read and the app's context for the model, each
   * through the provider session that ran the app's tool, refused for a tool hidden from the app
   * or on another server. The host's socket serves them for the session's own thread alone.
   */
  readonly mcpApps: McpAppRequests.McpAppRequests['Service'];
  /**
   * One of the thread's items as a client reads it on demand (t3's `orchestration.getTurnItem`,
   * `projectTurnItemForDetail`): what the thread's projection leaves out, such as the result an
   * MCP app's tool returned, which its frame hands the app. Null for an item the thread has not.
   */
  turnItem(itemId: TurnItemId): Effect.Effect<OrchestrationV2TurnItem | null, ThreadRuntimeError>;
  /**
   * An MCP app's document as the orchestration saved it (`McpAppSnapshot`, which the tool's item
   * then names by its attachment id), read from where it saved it: its bytes, or null when no
   * document is saved under that id (one that names none, or one removed since), and when the file
   * there cannot be read as one: a link (never followed), not a regular file, or longer than the
   * largest document a record names (`CONVERSATION_RECORD_APP_DOCUMENT_MAX_BYTES`, never read
   * past). The session's record carries it (`session/adapters/stdoutRecord.ts`).
   */
  appDocument(attachmentId: string): Effect.Effect<Uint8Array | null>;
  /** What t3's server-config and provider RPCs read: `ThreadServerView`. */
  readonly server: ThreadServerView;
  /** The thread list's rows for the session, as t3's shell routes read them: `ThreadShellView`. */
  readonly shell: ThreadShellView;
  /** When the thread last did anything: a stored event or a dispatch, in epoch milliseconds. */
  lastActivityMs(): number;
  /**
   * Fails once the stream that keeps `snapshot()` current ends (t3's `streamStoredEvents`, which
   * runs as long as the orchestration does): from then on the snapshot, the status and the title
   * would go stale, so the session must stop. Never succeeds; closing the scope ends it quietly.
   */
  readonly ended: Effect.Effect<never, ThreadStreamEnded>;
  /**
   * Completes once the session is closed (the scope it was opened in closes, or `stop` ran),
   * before anything it opened stops: from then on `dispatch` refuses every command, and a dispatch
   * already under way is waited for (up to `CLOSE_DISPATCH_WAIT`) before the rest closes.
   */
  readonly closed: Effect.Effect<void>;
  /**
   * Stops the session ahead of its scope's close, and answers the last sequence its thread stored
   * once stopped, read from the record (`snapshotSequence()` follows it a moment late). First the
   * session is closed (`closed`: every command refused from then on, one under way waited for);
   * then, where the composition is the session's alone (`OpenPolicy.stop` `composition`), the
   * orchestration is shut down as the composition's close would (`shutdownOrchestration`: its
   * provider sessions released as t3 releases them at shutdown, then reconciled), so what t3 stores
   * as it stops a run is stored now, while the thread is still followed. Nothing a client sends
   * reaches the thread after it, so the session host's record printed through that sequence holds
   * the thread to its end (`session/adapters/stdoutRecord.ts`). Uninterruptible, and run once:
   * again, it answers the same.
   */
  readonly stop: Effect.Effect<number, ThreadRuntimeError>;
  /**
   * The threads the session's own thread started, which its clients may read and its shell lists
   * after it: what a program added to the session as it opened (`SessionAddition`), such as the
   * session host's agent run and its dispatched agents. Null for a session nothing was added to.
   */
  readonly children: ChildThreads | null;
};

/**
 * A thread the session's own thread started (an agent run's dispatched agent, say), read through
 * read-only: no command reaches one from a client.
 */
export type ChildThread = {
  readonly threadId: ThreadId;
  snapshot(): OrchestrationV2ThreadProjection;
  snapshotSequence(): number;
  events(
    afterSequence?: number,
  ): Stream.Stream<OrchestrationV2StoredEvent, Orchestrator.OrchestratorV2Error>;
  commandOutput(
    itemId: TurnItemId,
  ): Stream.Stream<OrchestrationV2CommandOutputFrame, OrchestrationV2CommandOutputError>;
  /** Its row of the shell, `null` when t3 has none. */
  readonly shellRow: Effect.Effect<
    OrchestrationV2ThreadShell | null,
    Orchestrator.OrchestratorV2Error
  >;
};

/** The threads a session's own thread started (`ThreadHandle.children`). */
export type ChildThreads = {
  /** Every one, in the order they were started. */
  children(): readonly ChildThread[];
  /** One of them, or undefined for any other id. */
  child(threadId: string): ChildThread | undefined;
};

/**
 * What the composition hands a program's addition as the session opens (`SessionAddition.open`):
 * the session's thread and project, the model its thread opened on, and the services it may act
 * through.
 */
export type OpenedThread = {
  readonly sessionId: string;
  readonly threadId: ThreadId;
  readonly projectId: ProjectId;
  readonly modelSelection: ModelSelection;
  readonly orchestrator: Orchestrator.OrchestratorV2['Service'];
  readonly providers: ProviderRegistry.ProviderRegistry['Service'];
  readonly commandOutput: CommandOutputHub.CommandOutputHub['Service'];
};

/**
 * What a program adds to a session as it opens it (`ThreadRuntime.openWith`): the session host's
 * agent run, say. The core knows only its shape: the mode its thread opens in, the MCP sessions
 * its provider sessions get, and what it opens once the thread exists, whose threads are the
 * session's children.
 */
export type SessionAddition<A extends ChildThreads | null> = {
  /** The mode the session's thread opens in, in place of the runtime's (`HOST_RUNTIME_MODE`). */
  readonly runtimeMode?: RuntimeMode;
  /**
   * t3's MCP credentials and provider MCP sessions for the session's provider sessions, in place
   * of the stand-in that gives none (`standIns.ts` `layerMcp`).
   */
  readonly mcp?: OrchestrationOptions['mcp'];
  /** Opens it in the session's scope, once the thread is created and followed. */
  readonly open: (
    thread: OpenedThread,
  ) => Effect.Effect<A, Orchestrator.OrchestratorV2Error, Scope.Scope>;
};

/** A session opened with an addition: its handle, and what the addition opened. */
export type OpenedSession<A extends ChildThreads | null> = {
  readonly handle: ThreadHandle;
  readonly added: A;
};

/** `open`'s addition: nothing, so the session has no children. */
export const NOTHING_ADDED: SessionAddition<null> = { open: () => Effect.succeed(null) };

/** What a client may read of a thread: the session's own, or one of its children. */
export type ReadableThread = Pick<
  ThreadHandle,
  'snapshot' | 'snapshotSequence' | 'events' | 'commandOutput'
>;

/**
 * The thread a client may read by `threadId`: the session's own (`sessionId`), or one of its
 * children (`ThreadHandle.children`), read-only (no command reaches one from a client); undefined
 * for any other id.
 */
export function readableThread(
  handle: Pick<ThreadHandle, 'snapshot' | 'snapshotSequence' | 'events' | 'commandOutput'> & {
    readonly children?: ChildThreads | null;
  },
  sessionId: string,
  threadId: string,
): ReadableThread | undefined {
  if (threadId === sessionId) return handle;
  const child = handle.children?.child(threadId);
  if (child === undefined) return undefined;
  return {
    snapshot: child.snapshot,
    snapshotSequence: child.snapshotSequence,
    events: (afterSequence) =>
      child
        .events(afterSequence)
        .pipe(
          Stream.mapError(
            (cause) => new ThreadRuntimeError({ sessionId, operation: 'events', cause }),
          ),
        ),
    commandOutput: child.commandOutput,
  };
}

/**
 * The services of the session's composition that t3's `ws.ts` builds its server config and
 * provider list from, so the host serves them from the same place: nothing here is faked.
 */
export type ThreadServerView = {
  /**
   * t3's `ProviderRegistry`: one snapshot per provider instance in the `ProviderInstanceRegistry`
   * the composition hydrated from the session's one driver (`hostDriverFor`), its changes, and
   * its refreshes.
   */
  readonly providers: ProviderRegistry.ProviderRegistry['Service'];
  /** t3's settings, as its settings service reads them, and their changes. */
  readonly settings: ServerSettings.ServerSettingsService['Service']['getSettings'];
  readonly settingsChanges: ServerSettings.ServerSettingsService['Service']['subscribeChanges'];
  /** The session's folder: the thread's project, where its turns run. */
  readonly cwd: string;
  /**
   * The thread's own provider instance, the one it opened on: no command moves the thread off it
   * (`InstanceRefused`), and the provider RPCs refresh no other.
   */
  readonly instanceId: ProviderInstanceId;
  /** t3's config paths a server config names: keybindings (not served) and logs. */
  readonly keybindingsConfigPath: string;
  readonly logsDir: string;
};

/**
 * The session's rows of t3's shell (the thread list t3's client keeps beside a thread), read from
 * the store the thread's projection is read from, so a row says what the thread does. The shell
 * holds the session's project and its thread, and no other: no subagent's, no archived one.
 */
export type ThreadShellView = {
  /**
   * The shell now, at `snapshotSequence()` read before its rows, so each row holds at least every
   * event through that sequence (t3's `loadSubscriberShellSnapshot`, for one thread).
   */
  readonly snapshot: Effect.Effect<OrchestrationV2ShellSnapshot, ThreadRuntimeError>;
  /** The thread's row now (t3's `getThreadShell`), `null` when t3 has none. */
  readonly thread: Effect.Effect<OrchestrationV2ThreadShell | null, ThreadRuntimeError>;
  /**
   * The stored events of every thread the shell lists, after `afterSequence`: the session's
   * (`ThreadHandle.events`), and its children's too (`ThreadHandle.children`).
   */
  events(afterSequence: number): Stream.Stream<ThreadEvent, ThreadRuntimeError>;
  /** A listed thread's row now, `null` for a thread the shell does not list. */
  row(threadId: string): Effect.Effect<OrchestrationV2ThreadShell | null, ThreadRuntimeError>;
};

export class ThreadRuntimeError extends Schema.TaggedError<ThreadRuntimeError>()(
  'ThreadRuntimeError',
  {
    sessionId: Schema.String,
    operation: Schema.Literals([
      'open',
      'dispatch',
      'events',
      'read its shell',
      'read an item',
      'stop',
    ]),
    cause: Schema.Defect(),
  },
) {
  override get message(): string {
    return `Session ${this.sessionId} failed to ${this.operation}.`;
  }
}

/** The stream that keeps a session's snapshot current ended (`ThreadHandle.ended`). */
export class ThreadStreamEnded extends Schema.TaggedError<ThreadStreamEnded>()(
  'ThreadStreamEnded',
  { sessionId: Schema.String },
) {
  override get message(): string {
    return `Session ${this.sessionId} stopped: its thread's event stream ended, so what it shows would go stale.`;
  }
}

export class NotOfferedError extends Schema.TaggedError<NotOfferedError>()('NotOfferedError', {
  commandType: Schema.String,
}) {
  override get message(): string {
    return `This host does not offer ${this.commandType}.`;
  }
}

/** The session is closed: its thread takes no more commands (`ThreadHandle.closed`). */
export class SessionClosed extends Schema.TaggedError<SessionClosed>()('SessionClosed', {
  sessionId: Schema.String,
}) {
  override get message(): string {
    return `Session ${this.sessionId} is closed: it takes no more commands.`;
  }
}

/**
 * A client's `queued-run.cancel` or `queued-run.start` names a queued run whose message is not a
 * person's (`decideQueuedRun`): the host's own, a subagent's report or a provider's notification.
 */
export class QueuedRunRefused extends Schema.TaggedError<QueuedRunRefused>()('QueuedRunRefused', {
  commandType: Schema.String,
}) {
  override get message(): string {
    return 'That queued message is one the host delivers itself (an agent’s report, a follow-up or a notification), so it cannot be removed or run from here.';
  }
}

/**
 * A client's command names a provider instance other than the thread's own (`otherInstanceNamed`):
 * a thread stays on the instance it opened on, so a model of another is refused, never a switch.
 */
export class InstanceRefused extends Schema.TaggedError<InstanceRefused>()('InstanceRefused', {
  commandType: Schema.String,
  instanceId: Schema.String,
  ownInstanceId: Schema.String,
}) {
  override get message(): string {
    return `This session runs on ${this.ownInstanceId} and stays there: ${this.commandType} may not move it to ${this.instanceId}. Start a new session to use another harness.`;
  }
}

/**
 * A client's command named an attachment this host did not store for its thread
 * (`AttachmentUploads.resolve`): one never uploaded here, one another thread's, or one that went
 * unsent long enough to be dropped.
 */
export class AttachmentRefused extends Schema.TaggedError<AttachmentRefused>()(
  'AttachmentRefused',
  { commandType: Schema.String, reason: Schema.String },
) {
  override get message(): string {
    return this.reason;
  }
}

/** A client's command took an id the host keeps for its own commands (`claimsHostId`). */
export class HostIdRefused extends Schema.TaggedError<HostIdRefused>()('HostIdRefused', {
  commandType: Schema.String,
}) {
  override get message(): string {
    return `This host keeps ids that start with ${HOST_ID_PREFIX} for its own commands; send ${this.commandType} with another id.`;
  }
}

/**
 * A host's runtime is configured by its state folder alone. The CLIs inherit the host process's
 * environment, as in t3, which is where each finds its own login.
 */
export interface ThreadRuntimeOptions {
  /** Where t3's server paths live; nothing the host keeps there is a credential. */
  readonly stateDir: string;
}

/** What only a test may change: see `layerForTests`. */
export interface ThreadRuntimeTestSeam {
  /**
   * Drivers in place of the session's guarded driver (`hostDriverFor`), such as Claude's driver
   * on t3's replay adapter.
   */
  readonly drivers?: ReadonlyArray<AnyProviderDriver<HostDriversEnv>>;
  /** The mode a replayed fixture was recorded in, in place of `HOST_RUNTIME_MODE`. */
  readonly runtimeMode?: RuntimeMode;
  /**
   * The stream that keeps the snapshot current ends after this many stored events, as if t3's
   * `streamStoredEvents` had ended (`ThreadHandle.ended`).
   */
  readonly endEventsAfter?: number;
}

/**
 * Every thread opens in t3's mode that asks before a command runs or a file is written. t3's own
 * default (`DEFAULT_RUNTIME_MODE`) is `full-access`, which asks nothing; the host never uses it
 * but where a program's addition asks for it (`SessionAddition.runtimeMode`: the session host's
 * agent runs, which run only in a sandbox).
 */
export const HOST_RUNTIME_MODE: RuntimeMode = 'approval-required';

export class ThreadRuntime extends Context.Service<
  ThreadRuntime,
  {
    /** Opens a session: its orchestration, its project and its thread, in the caller's scope. */
    readonly open: (
      spec: SessionSpec,
    ) => Effect.Effect<ThreadHandle, ThreadRuntimeError, Scope.Scope>;
    /** `open`, with what a program adds to the session (`SessionAddition`). */
    readonly openWith: <A extends ChildThreads | null>(
      spec: SessionSpec,
      addition: SessionAddition<A>,
    ) => Effect.Effect<OpenedSession<A>, ThreadRuntimeError, Scope.Scope>;
  }
>()('@consola/host/runtime/threadRuntime') {}

/** A composition of the orchestration, as `orchestration.ts` makes one (for one session or many). */
export type CompositionLayer = ReturnType<typeof layerComposition>;

/** A built and started composition (`buildComposition`), on which sessions open (`openSessionIn`). */
export type Composition = Context.Context<Layer.Success<CompositionLayer>>;

const toStderr = Effect.provideService(Logger.LogToStderr, true);

/** How long closing a session waits for a dispatch already under way (`ThreadHandle.closed`). */
const CLOSE_DISPATCH_WAIT = Duration.seconds(5);

/** More dispatches than ever run at once: each holds one permit, closing takes them all. */
const DISPATCH_PERMITS = 1_000_000;

/**
 * Builds `composition` in the caller's scope and starts it in t3's order (`startOrchestration`):
 * closing that scope shuts its providers down. A failure to build or start is `failed`'s. t3's
 * logs go to stderr.
 */
export const buildComposition = <E>(
  composition: CompositionLayer,
  failed: (cause: unknown) => E,
): Effect.Effect<Composition, E, Scope.Scope> =>
  Effect.gen(function* () {
    const context = yield* Layer.build(composition).pipe(Effect.mapError(failed), toStderr);
    yield* startOrchestration.pipe(
      Effect.provideContext(context),
      Effect.mapError(failed),
      toStderr,
    );
    return context;
  });

/** How a session opens on its composition (`openSessionIn`). */
export interface OpenPolicy {
  /** The mode its thread opens in, unless its addition names one (`HOST_RUNTIME_MODE`). */
  readonly runtimeMode: RuntimeMode;
  /**
   * Whether the open points the composition's own text model at the session's instance (t3's
   * `textGenerationModelSelection`, Codex by default whatever a thread runs on, which t3's branch
   * names and commit messages also read): `settings` for a composition of one session (the session
   * host's), `none` for one of many sessions on many instances (the machine host's), whose
   * settings the open leaves alone. Either way the thread titles on its own instance (the
   * orchestration's `ThreadTitleModel`, which every composition here fills: `orchestration.ts`).
   */
  readonly textModel: 'settings' | 'none';
  /**
   * What the handle's `stop` ends besides the session's commands: `composition`, the whole
   * orchestration, shut down as the composition's close would (`shutdownOrchestration`), for a
   * composition of one session (the session host's), whose providers are its alone; `commands` for
   * one of many sessions (the machine host's), which lets a closed session's provider sessions go
   * itself.
   */
  readonly stop: 'composition' | 'commands';
  /** For tests: the stream that keeps the snapshot current ends after this many stored events. */
  readonly endEventsAfter?: number;
}

/**
 * Opens a session on a built composition in the caller's scope: points the composition's text
 * model at the session's provider where the composition is the session's alone
 * (`OpenPolicy.textModel`), files the session's folder as its project and creates its thread,
 * unless the record already holds the thread (a session opened again over a record on disk,
 * which is followed as it is), then follows it. Closing that scope stops the stream that
 * keeps the snapshot current and what the addition opened; the composition, its provider
 * sessions and its record are the composition's scope's.
 */
export const openSessionIn = Effect.fn('ThreadRuntime.openSessionIn')(function* <
  A extends ChildThreads | null,
>(context: Composition, spec: SessionSpec, addition: SessionAddition<A>, policy: OpenPolicy) {
  const { runtimeMode, endEventsAfter } = policy;
  const sessionId = spec.sessionId;
  const threadId = ThreadId.make(sessionId);
  const failed = (operation: ThreadRuntimeError['operation']) => (cause: unknown) =>
    new ThreadRuntimeError({ sessionId, operation, cause });
  const orchestrator = Context.get(context, Orchestrator.OrchestratorV2);
  const projects = Context.get(context, ProjectService.ProjectService);
  const commandOutput = Context.get(context, CommandOutputHub.CommandOutputHub);
  const settings = Context.get(context, ServerSettings.ServerSettingsService);
  const config = Context.get(context, ServerConfig.ServerConfig);
  // The session's uploads, in its own scope: closing the session drops its partial files. On the
  // machine host every session shares the composition's attachments folder, and each has a store
  // of its own, so its limits hold per session.
  const attachments = yield* makeAttachmentUploads(config.attachmentsDir);

  const modelSelection = spec.modelSelection ?? defaultModelSelection(spec.harness);
  // A record on disk may hold the thread already (the session opened before a restart): it is
  // followed as it is, in its own project, never filed again. A new thread goes in its folder's
  // project: one the record already holds for the folder (t3 keeps one project per folder, so
  // another session there filed it), else one of the session's own.
  const recorded = yield* orchestrator
    .getThreadShell(threadId)
    .pipe(Effect.mapError(failed('open')));
  const folderProject =
    recorded === null
      ? yield* projects.getByWorkspaceRoot(spec.cwd).pipe(Effect.mapError(failed('open')))
      : Option.none();
  const projectId =
    recorded?.projectId ??
    Option.match(folderProject, {
      onNone: () => ProjectId.make(`project:${sessionId}`),
      onSome: (project) => project.id,
    });

  // t3's text model, Codex by default whatever the thread runs on, goes to the session's own
  // instance where the composition is the session's alone (`OpenPolicy.textModel`); a selection
  // already on that instance, the state folder's own, is kept. Titles go to the thread's own
  // instance in any composition (`ThreadTitleModel`).
  if (policy.textModel === 'settings') {
    const titles = titleModelSelection(spec);
    const settingsNow = yield* settings.getSettings.pipe(Effect.mapError(failed('open')));
    if (settingsNow.textGenerationModelSelection.instanceId !== titles.instanceId) {
      yield* settings
        .updateSettings({ textGenerationModelSelection: titles })
        .pipe(Effect.mapError(failed('open')), toStderr);
    }
  }

  if (recorded === null) {
    if (Option.isNone(folderProject)) {
      yield* projects
        .create({
          commandId: CommandId.make(`command:${sessionId}:project.create`),
          projectId,
          title: basename(spec.cwd) || spec.cwd,
          workspaceRoot: spec.cwd,
        })
        .pipe(Effect.mapError(failed('open')), toStderr);
    }
    yield* orchestrator
      .dispatch({
        type: 'thread.create',
        createdBy: 'user',
        creationSource: 'web',
        commandId: CommandId.make(`command:${sessionId}:thread.create`),
        threadId,
        projectId,
        title: 'New thread',
        modelSelection,
        runtimeMode: addition.runtimeMode ?? runtimeMode,
        interactionMode: 'default',
        branch: null,
        worktreePath: null,
      })
      .pipe(Effect.mapError(failed('open')), toStderr);
  }

  let current = yield* orchestrator
    .getThreadSnapshot(threadId)
    .pipe(Effect.mapError(failed('open')));
  let lastActivity = yield* Clock.currentTimeMillis;
  const projections = yield* SubscriptionRef.make(current.projection);
  const reading = yield* Semaphore.make(1);
  // Reads the projection again; a slower read never replaces a newer one.
  const refresh = reading.withPermits(1)(
    Effect.gen(function* () {
      const next = yield* orchestrator.getThreadSnapshot(threadId);
      if (next.snapshotSequence >= current.snapshotSequence) {
        current = next;
        yield* SubscriptionRef.set(projections, next.projection);
      }
      lastActivity = yield* Clock.currentTimeMillis;
    }),
  );

  // Every stored event refreshes the snapshot, so a request waits there with no one
  // watching. `streamStoredEvents` is the unbounded subscription t3 gives its workers: it
  // ends only with the orchestration, so its end, or its failure, ends the session
  // (`ended`). Its interruption, as the scope closes, is the session's own stop, and quiet.
  const streamEnded = yield* Deferred.make<never, ThreadStreamEnded>();
  const storedEvents =
    endEventsAfter === undefined
      ? orchestrator.streamStoredEvents
      : orchestrator.streamStoredEvents.pipe(Stream.take(endEventsAfter));
  yield* storedEvents.pipe(
    Stream.filter((stored) => stored.sequence > current.snapshotSequence),
    Stream.runForEachArray(() =>
      refresh.pipe(
        Effect.catchCause((cause) => Effect.logError('Session snapshot refresh failed.', cause)),
      ),
    ),
    Effect.catchCauseIf(
      (cause) => !Cause.hasInterruptsOnly(cause),
      (cause) => Effect.logError('Session event stream failed.', cause),
    ),
    Effect.andThen(Deferred.fail(streamEnded, new ThreadStreamEnded({ sessionId }))),
    toStderr,
    Effect.forkScoped,
  );

  // What the program adds, opened once the thread is created and followed: its threads are
  // the session's children.
  const added = yield* addition
    .open({
      sessionId,
      threadId,
      projectId,
      modelSelection,
      orchestrator,
      providers: Context.get(context, ProviderRegistry.ProviderRegistry),
      commandOutput,
    })
    .pipe(Effect.mapError(failed('open')), toStderr);
  const children: ChildThreads | null = added;

  const threadEvents = (afterSequence?: number) =>
    orchestrator
      .streamStoredEventsFrom({
        threadId,
        ...(afterSequence === undefined ? {} : { afterSequence }),
      })
      .pipe(Stream.mapError(failed('events')));
  const threadShell = orchestrator
    .getThreadShell(threadId)
    .pipe(Effect.mapError(failed('read its shell')));
  const shell: ThreadShellView = {
    snapshot: Effect.gen(function* () {
      const snapshotSequence = current.snapshotSequence;
      const thread = yield* threadShell;
      const project = yield* projects
        .getShell(projectId)
        .pipe(Effect.mapError(failed('read its shell')));
      // The session's children follow its thread, read-only (`rpcServer.ts`).
      const childRows: OrchestrationV2ThreadShell[] = [];
      for (const child of children?.children() ?? []) {
        const row = yield* child.shellRow.pipe(Effect.mapError(failed('read its shell')));
        if (row !== null && row.archivedAt === null) childRows.push(row);
      }
      const snapshot: OrchestrationV2ShellSnapshot = {
        schemaVersion: ORCHESTRATION_V2_PROJECTION_SCHEMA_VERSION,
        snapshotSequence,
        projects: Option.toArray(project),
        threads: [...(thread === null || thread.archivedAt !== null ? [] : [thread]), ...childRows],
        archivedThreads: [],
      };
      return snapshot;
    }),
    thread: threadShell,
    events: (afterSequence) =>
      children === null
        ? threadEvents(afterSequence)
        : orchestrator.streamStoredEventsFrom({ afterSequence }).pipe(
            Stream.filter(
              (stored) =>
                stored.event.threadId === threadId ||
                children.child(stored.event.threadId) !== undefined,
            ),
            Stream.mapError(failed('events')),
          ),
    row: (id) => {
      if (id === threadId) return threadShell;
      const child = children?.child(id);
      return child === undefined
        ? Effect.succeed(null)
        : child.shellRow.pipe(Effect.mapError(failed('read its shell')));
    },
  };

  // Closing the session refuses every command from then on, and waits for one under way, before
  // anything else the session opened stops (this finalizer, added last, runs first). `stop` does
  // it earlier, then shuts the orchestration down where it is the session's alone.
  const closed = yield* Deferred.make<void>();
  let isClosed = false;
  const dispatching = yield* Semaphore.make(DISPATCH_PERMITS);
  const closeSession = Effect.gen(function* () {
    isClosed = true;
    yield* Deferred.succeed(closed, undefined);
    yield* dispatching
      .withPermits(DISPATCH_PERMITS)(Effect.void)
      .pipe(Effect.timeoutOption(CLOSE_DISPATCH_WAIT));
  });
  yield* Effect.addFinalizer(() => closeSession);
  const stop = yield* Effect.cached(
    Effect.gen(function* () {
      yield* closeSession;
      if (policy.stop === 'composition') {
        yield* shutdownOrchestration.pipe(Effect.provideContext(context), toStderr);
      }
      const stored = yield* orchestrator
        .getThreadSnapshot(threadId)
        .pipe(Effect.mapError(failed('stop')));
      return stored.snapshotSequence;
    }).pipe(Effect.uninterruptible),
  );

  const handle: ThreadHandle = {
    snapshot: () => current.projection,
    snapshotSequence: () => current.snapshotSequence,
    snapshots: () => SubscriptionRef.changes(projections),
    events: threadEvents,
    dispatch: Effect.fn('ThreadHandle.dispatch')(function* (command) {
      if (decideCommand(command.type) === 'not-offered') {
        return yield* new NotOfferedError({ commandType: command.type });
      }
      if (claimsHostId(command)) {
        return yield* new HostIdRefused({ commandType: command.type });
      }
      const other = otherInstanceNamed(command, modelSelection.instanceId);
      if (other !== null) {
        return yield* new InstanceRefused({
          commandType: command.type,
          instanceId: other,
          ownInstanceId: modelSelection.instanceId,
        });
      }
      return yield* dispatching.withPermits(1)(
        Effect.gen(function* () {
          if (isClosed) return yield* new SessionClosed({ sessionId });
          if (command.type === 'queued-run.cancel' || command.type === 'queued-run.start') {
            // Read now, not from `snapshot()`, which may not hold a run the client just saw queued.
            const { projection } = yield* orchestrator
              .getThreadSnapshot(threadId)
              .pipe(Effect.mapError(failed('dispatch')));
            const run = projection.runs.find((candidate) => candidate.id === command.runId);
            const message = projection.messages.find(
              (candidate) => candidate.id === run?.userMessageId,
            );
            // A run the thread does not hold is t3's to refuse.
            if (
              run !== undefined &&
              decideQueuedRun({
                messageId: run.userMessageId,
                delegatedCompletion: message?.delegatedCompletion !== undefined,
                notification: message?.notification !== undefined,
              }) === 'not-the-persons'
            ) {
              return yield* new QueuedRunRefused({ commandType: command.type });
            }
          }
          // The attachments it names are held from the moment they are resolved, and kept once
          // the orchestration has (or may have) taken the command (`dispatchWithStoredAttachments`).
          const dispatched = yield* dispatchWithStoredAttachments(attachments, command, (stored) =>
            orchestrator.dispatch(stored).pipe(Effect.mapError(failed('dispatch')), toStderr),
          );
          if (!dispatched.ok) {
            return yield* new AttachmentRefused({
              commandType: command.type,
              reason: dispatched.message,
            });
          }
          yield* refresh.pipe(Effect.mapError(failed('dispatch')), toStderr);
          return { sequence: dispatched.result.sequence };
        }),
      );
    }),
    commandOutput: (itemId) => commandOutput.subscribe({ threadId, itemId }),
    attachments,
    mcpApps: Context.get(context, McpAppRequests.McpAppRequests),
    turnItem: (itemId) =>
      orchestrator.getTurnItem({ threadId, itemId }).pipe(
        Effect.map((item) => (item === null ? null : projectTurnItemForDetail(item))),
        Effect.mapError(failed('read an item')),
      ),
    appDocument: (attachmentId) => {
      const path = resolveAttachmentPathById({
        attachmentsDir: config.attachmentsDir,
        attachmentId,
      });
      if (path === null) return Effect.succeed(null);
      // Nothing to read there is no document, and so is a file that cannot be read.
      return Effect.tryPromise({ try: () => readSavedAppDocument(path), catch: () => null }).pipe(
        Effect.orElseSucceed(() => null),
      );
    },
    server: {
      providers: Context.get(context, ProviderRegistry.ProviderRegistry),
      settings: settings.getSettings,
      settingsChanges: settings.subscribeChanges,
      cwd: spec.cwd,
      instanceId: modelSelection.instanceId,
      keybindingsConfigPath: config.keybindingsConfigPath,
      logsDir: config.logsDir,
    },
    shell,
    lastActivityMs: () => lastActivity,
    ended: Deferred.await(streamEnded),
    closed: Deferred.await(closed),
    stop,
    children,
  };
  const opened: OpenedSession<A> = { handle, added };
  return opened;
});

/**
 * Each `open` builds t3's production orchestration (`layerOrchestration`) for the session's
 * harness in the caller's scope (the open's, never the layer's: `Layer.succeed` holds no
 * resource), and opens the session on it (`openSessionIn`, the composition's text model on the
 * session's provider). Closing that scope stops the provider session, the stream that keeps the snapshot
 * current and the thread (t3's in-memory store).
 */
const make = (
  options: ThreadRuntimeOptions,
  runtimeMode: RuntimeMode,
  orchestration: typeof layerOrchestration,
  endEventsAfter?: number,
) => {
  const openSession = Effect.fn('ThreadRuntime.openWith')(function* <A extends ChildThreads | null>(
    spec: SessionSpec,
    addition: SessionAddition<A>,
  ) {
    const failed = (cause: unknown) =>
      new ThreadRuntimeError({ sessionId: spec.sessionId, operation: 'open', cause });
    // What the addition gives the provider sessions (an agent run's `/mcp`); else none.
    const mcp = addition.mcp;
    const context = yield* buildComposition(
      orchestration({
        stateDir: options.stateDir,
        harness: spec.harness,
        ...(mcp === undefined ? {} : { mcp }),
      }),
      failed,
    );
    return yield* openSessionIn(context, spec, addition, {
      runtimeMode,
      textModel: 'settings',
      stop: 'composition',
      ...(endEventsAfter === undefined ? {} : { endEventsAfter }),
    });
  });

  return Layer.succeed(
    ThreadRuntime,
    ThreadRuntime.of({
      open: Effect.fn('ThreadRuntime.open')(function* (spec) {
        const { handle } = yield* openSession(spec, NOTHING_ADDED);
        return handle;
      }),
      openWith: openSession,
    }),
  );
};

/**
 * The host's thread runtime: each session on its harness's guarded driver alone, every thread in
 * `HOST_RUNTIME_MODE`. The layer holds nothing of its own, so providing it starts nothing and
 * building it twice costs nothing: each `open` builds its session's orchestration in the scope of
 * whoever calls it (`runSession`'s), and closing that scope, not the layer's, stops the session.
 */
export const layer = (options: ThreadRuntimeOptions): Layer.Layer<ThreadRuntime> =>
  make(options, HOST_RUNTIME_MODE, layerOrchestration);

/**
 * `layer` with the seam t3's replay harness uses, for tests only: `boundary.test.ts` refuses
 * every name ending in `ForTests` outside a test file (but in another seam's own definition, as
 * here), so the host cannot reach it.
 */
export const layerForTests = (
  options: ThreadRuntimeOptions,
  seam: ThreadRuntimeTestSeam,
): Layer.Layer<ThreadRuntime> =>
  make(
    options,
    seam.runtimeMode ?? HOST_RUNTIME_MODE,
    (orchestrationOptions) =>
      layerOrchestrationForTests(
        orchestrationOptions,
        seam.drivers ?? [hostDriverFor(orchestrationOptions.harness)],
      ),
    seam.endEventsAfter,
  );
