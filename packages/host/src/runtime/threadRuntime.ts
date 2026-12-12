// @effect-diagnostics nodeBuiltinImport:off - A session's project is named after its folder, and its saved MCP app documents are read from where the orchestration saved them.
import { constants, open } from 'node:fs/promises';
import { basename, isAbsolute } from 'node:path';
import {
  CommandId,
  OrchestrationV2CommandOutputError,
  ProjectId,
  ThreadId,
} from '@consola/conversation';
import type {
  ChatImageAttachment,
  ModelSelection,
  OrchestrationV2Command,
  OrchestrationV2CommandOutputFrame,
  OrchestrationV2StoredEvent,
  OrchestrationV2SubscribeCommandOutputInput,
  OrchestrationV2ThreadProjection,
  OrchestrationV2ThreadShell,
  OrchestrationV2TurnItem,
  ProviderInstanceId,
  RunId,
  RuntimeMode,
  TurnItemId,
} from '@consola/conversation';
import type { AttachmentReadChunk } from '@consola/conversation/attachmentRead';
import type { SessionSideChat } from '@consola/conversation/sideChats';
import type { TurnItemImage, TurnItemImageChunk } from '@consola/conversation/turnItemImage';
import type {
  WorktreeSetupAction,
  WorktreeSetupActionResult,
  WorktreeSetupSnapshot,
} from '@consola/conversation/worktrees';
import type { AnyProviderDriver } from '@consola/harness-core/server/driver';
import * as Cause from 'effect/Cause';
import * as Clock from 'effect/Clock';
import * as Context from 'effect/Context';
import * as DateTime from 'effect/DateTime';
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
import * as McpAppRequests from '@consola/orchestration/mcpApps/McpAppRequests.ts';
import { isActiveRun } from '@consola/orchestration/orchestration-v2/CommandPolicy.ts';
import { projectTurnItemForDetail } from '@consola/orchestration/orchestration-v2/WireProjection.ts';
import * as CommandOutputHub from '@consola/orchestration/orchestration-v2/CommandOutputHub.ts';
import * as Orchestrator from '@consola/orchestration/orchestration-v2/Orchestrator.ts';
import * as ProviderSessionManager from '@consola/orchestration/orchestration-v2/ProviderSessionManager.ts';
import * as PortScanner from '@consola/orchestration/preview/PortScanner.ts';
import * as ProjectService from '@consola/orchestration/project/ProjectService.ts';
import * as ProviderRegistry from '@consola/orchestration/provider/ProviderRegistry.ts';
import * as ServerSettings from '@consola/orchestration/serverSettings.ts';
import * as WorkspaceEntries from '@consola/orchestration/workspace/WorkspaceEntries.ts';
import {
  claimsHostId,
  decideCommand,
  decideRuntimeModeChange,
  decideSideChatDelete,
  decideSideChatFork,
  otherInstanceNamed,
  decideQueuedRun,
  HOST_ID_PREFIX,
  OFFERED_COMMANDS,
  RUNTIME_MODE_WAITS_FOR_TURN,
  SIDE_CHAT_COMMANDS,
  TURN_TAKES_NO_MESSAGE,
  TURN_WAITS_ON_PERSON,
  waitsOnPerson,
} from '../core/commandPolicy.ts';
import type { SessionSpec } from '../core/sessionSpec.ts';
import { viewedImagePathOf } from '../core/turnItemImage.ts';
import { isThreadAttachmentId, readStoredImage } from './attachmentReads.ts';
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
import { makeCommandStop, makeRunningServers } from './running.ts';
import type { Running } from './running.ts';
import { OutputImages, outputImageOf, readViewedImage } from './turnItemImages.ts';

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
   * Runs one of the commands the session's program offers (`decideCommand` over
   * `OpenPolicy.commands`, with `SIDE_CHAT_COMMANDS` where the session offers side chats) on the
   * session's thread or one of its side chats (`sideChats`); refuses every other, one that names
   * another thread (`ThreadNotServed`), a fork that is not a side chat of the session's thread
   * (`decideSideChatFork`) and a delete of anything but an unused side chat
   * (`decideSideChatDelete`, `SideChatRefused`), one that takes an id the host keeps for its own
   * (`claimsHostId`), a removal, start or send into a turn of a queued run whose message is
   * not a person's (`decideQueuedRun`, `QueuedRunRefused`), one sent into a turn that is not the
   * one under way (`NotTheTurnUnderWay`), a change of the access mode that would end a turn
   * under way (`decideRuntimeModeChange`, `RuntimeModeChangeRefused`), one that names a provider
   * instance other than the thread's own (`otherInstanceNamed`, `InstanceRefused`), a message
   * that defers its start for a worktree (`defer_start`) anywhere but where the program makes
   * worktrees and its check lets it run (`OpenPolicy.worktrees`, `WorkspaceStartRefused`), and every
   * command once the session is closed (`SessionClosed`). Each check that reads a thread reads
   * the thread the command names. Answers t3's dispatch result: the sequence the command's events
   * were stored at (a command id already accepted is not run again, and answers its first
   * sequence).
   */
  dispatch(
    command: OrchestrationV2Command,
  ): Effect.Effect<
    { readonly sequence: number },
    | NotOfferedError
    | HostIdRefused
    | ThreadNotServed
    | SideChatRefused
    | QueuedRunRefused
    | NotTheTurnUnderWay
    | TurnWaitsOnPerson
    | RuntimeModeChangeRefused
    | InstanceRefused
    | WorkspaceStartRefused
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
   * A thread the host serves, read from the record now: `snapshot()` follows the record a moment
   * late, so it may not hold what a client just saw.
   */
  readNow(threadId: ThreadId): Effect.Effect<OrchestrationV2ThreadProjection, ThreadRuntimeError>;
  /**
   * An image's bytes from `offset`, as the host stored it (`readStoredImage`), for a client that
   * draws the message that carries it (`attachments.read`): `image` as the thread's own projection
   * names it, and stored for the session's thread or for `threadId` (a side chat, which shows its
   * parent's messages too). Null when there is nothing to read.
   */
  storedImage(
    threadId: ThreadId,
    image: ChatImageAttachment,
    offset: number,
  ): Effect.Effect<AttachmentReadChunk | null, ThreadRuntimeError>;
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
   * One of the thread's commands' output, for a client that shows its row open (t3's
   * `orchestration.subscribeCommandOutput`, the orchestration's `CommandOutputHub`): the bounded
   * tail, then what the command prints as it runs, then its final output, which ends the stream.
   * With `background` it goes on past a call that left its command running, until that ends.
   * Fails for an item that is not one of the thread's commands.
   */
  commandOutput(
    itemId: TurnItemId,
    background?: OrchestrationV2SubscribeCommandOutputInput['background'],
  ): Stream.Stream<OrchestrationV2CommandOutputFrame, OrchestrationV2CommandOutputError>;
  /**
   * One image of one of the thread's items from `offset` (`turnItems.readImage`,
   * `turnItemImages.ts`): the file its tool opened, at the path the item's own record names, or one
   * of its result's images. Null when there is none to read, whatever the reason.
   */
  turnItemImage(
    itemId: TurnItemId,
    image: TurnItemImage,
    offset: number,
  ): Effect.Effect<TurnItemImageChunk | null, ThreadRuntimeError>;
  /**
   * An MCP app's document as the orchestration saved it (`McpAppSnapshot`, which the tool's item
   * then names by its attachment id), read from where it saved it: its bytes, or null when no
   * document is saved under that id (one that names none, or one removed since), and when the file
   * there cannot be read as one: a link (never followed), not a regular file, or longer than the
   * largest document a record names (`CONVERSATION_RECORD_APP_DOCUMENT_MAX_BYTES`, never read
   * past). The session's record carries it (`session/adapters/stdoutRecord.ts`).
   */
  appDocument(attachmentId: string): Effect.Effect<Uint8Array | null>;
  /** What t3's server-config RPC reads: `ThreadServerView`. */
  readonly server: ThreadServerView;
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
   * The threads the session's own thread started, which its clients may read: what a program
   * added to the session as it opened (`SessionAddition`), such as the session host's agent run
   * and its dispatched agents. Null for a session nothing was added to.
   */
  readonly children: ChildThreads | null;
  /**
   * The side chats `/side` and `/btw` started from the session's thread (CON-262), which its
   * clients may read and write as they do the session's own thread: null for a session that
   * offers none (one a program added threads to, such as an agent run, whose threads stay the
   * host's).
   */
  readonly sideChats: SideChats | null;
  /**
   * What the session's agent has running on this machine (`running.ts`): the servers of its thread
   * and its side chats, and the stop of one of their commands. Null for a session whose program
   * does not list them (`OpenPolicy.running`), or that a program added threads to.
   */
  readonly running: Running | null;
  /**
   * The threads of the session's subagents, which its clients may read and never write: null for
   * a session that offers none (one a program added threads to, as for side chats).
   */
  readonly subagents: SubagentThreads | null;
  /**
   * The session's own worktree setup (`@consola/conversation/worktrees`): the preparation of the
   * worktree its first message asked for, as its stages go, and the setup card's actions. Null for
   * a session whose program makes no worktrees (the session host, a machine host started with no
   * worktrees folder).
   */
  readonly worktrees: SessionWorktrees | null;
};

/** What a client reads of one thread's items on demand, as the handle answers it for its own. */
export type ThreadItems = Pick<ThreadHandle, 'turnItem' | 'commandOutput' | 'turnItemImage'>;

/**
 * Threads beside the session's own that its clients may read. Whether a thread is one of them is
 * asked of the record on every call.
 */
export type ReadableThreads = {
  /** Whether `threadId` is one of them now. */
  has(threadId: ThreadId): Effect.Effect<boolean, ThreadRuntimeError>;
  /** One of them, as a client reads it (its snapshot read now), or undefined for any other id. */
  readable(threadId: ThreadId): Effect.Effect<ReadableThread | undefined, ThreadRuntimeError>;
  /** The reads of one of them's items, or undefined for any other id. */
  items(threadId: ThreadId): Effect.Effect<ThreadItems | undefined, ThreadRuntimeError>;
};

/**
 * What a program that makes worktrees for its conversations hands each session it opens
 * (`OpenPolicy.worktrees`): the check a message that defers its start for a worktree passes, and
 * the setup's progress and actions for a thread (the machine host's `runtime/worktrees.ts`).
 */
export interface OpenWorktrees {
  /**
   * Whether a `message.dispatch` with `dispatchMode.type` `defer_start` may run: `'run'`, or why
   * not, in words (`decideWorkspaceStart`, and what the folders say on disk).
   */
  readonly check: (input: {
    /** The thread the message is for. */
    readonly threadId: ThreadId;
    /** Whether that is the session's own thread, not a side chat. */
    readonly ownThread: boolean;
    /** The session's folder: its project's root. */
    readonly projectRoot: string;
    readonly command: Extract<OrchestrationV2Command, { readonly type: 'message.dispatch' }>;
    /** The thread, read now. */
    readonly projection: OrchestrationV2ThreadProjection;
  }) => Effect.Effect<'run' | string>;
  /** The thread's setup now, then each change, or null while there is none. */
  readonly setup: (threadId: ThreadId) => Stream.Stream<WorktreeSetupSnapshot | null>;
  /**
   * A Stop (`run.interrupt`) of a run that waits on its worktree: the preparation is stopped and
   * the run failed in words (`'stopped'`), so the setup card can retry it or go on in the
   * session's folder, where an interrupted run that never started would hold every later message
   * with nothing to retry; `'not-preparing'` leaves the Stop to the orchestration.
   */
  readonly stop: (input: {
    readonly threadId: ThreadId;
    readonly runId: RunId;
  }) => Effect.Effect<'stopped' | 'not-preparing'>;
  /** A setup card's action for the thread, answered at once. */
  readonly act: (input: {
    readonly threadId: ThreadId;
    readonly projectRoot: string;
    readonly action: WorktreeSetupAction;
  }) => Effect.Effect<WorktreeSetupActionResult>;
}

/** The session's own thread's worktree setup (`ThreadHandle.worktrees`). */
export type SessionWorktrees = {
  readonly setup: Stream.Stream<WorktreeSetupSnapshot | null>;
  readonly act: (action: WorktreeSetupAction) => Effect.Effect<WorktreeSetupActionResult>;
};

/**
 * The session's side chats (`ThreadHandle.sideChats`): threads the record says t3 forked from the
 * session's thread as side chats (`lineage.sideChat`, its parent the session's thread) and has not
 * deleted. Each is read from the record whenever it is asked for, so a host restarted over its
 * record finds them again, and nothing else, another session's thread or side chat included, ever
 * reads as one.
 */
export type SideChats = ReadableThreads & {
  /** Them now, oldest first. */
  readonly list: Effect.Effect<readonly SessionSideChat[], ThreadRuntimeError>;
  /** Them now, then again each time a side chat is started, deleted or renamed. */
  readonly changes: Stream.Stream<readonly SessionSideChat[]>;
};

/**
 * The session's subagents' threads (`ThreadHandle.subagents`): threads the record says are a
 * subagent's (`lineage.relationshipToParent`), whose parents lead, through subagents alone, to the
 * session's own thread or one of its side chats. None on the way may be deleted. A subagent's own
 * subagents are among them, at any depth up to `MAX_SUBAGENT_DEPTH`; another session's are not.
 *
 * They are read and never written: no command, upload or MCP app's request reaches one, so nothing
 * asked on one can be answered there. What a subagent asks while the turn that started it runs is
 * mostly asked on the thread that holds that turn, where it can be. Two cases are not: Claude denies
 * a background subagent that asks after that turn ended, and a Codex subagent's question is put on
 * the subagent's own thread.
 */
export type SubagentThreads = ReadableThreads;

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
};

/** The threads a session's own thread started (`ThreadHandle.children`). */
export type ChildThreads = {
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

/** What a client may read of a thread: the session's own, or another it may read. */
export type ReadableThread = Pick<ThreadHandle, 'snapshot' | 'snapshotSequence' | 'events'>;

/**
 * The thread a client may read by `threadId`: the session's own (`sessionId`), or one of its
 * children (`ThreadHandle.children`), read-only (no command reaches one from a client); undefined
 * for any other id.
 */
export function readableThread(
  handle: ReadableThread & {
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
  };
}

/**
 * The services of the session's composition that t3's `ws.ts` builds its server config and
 * provider list from, so the host serves them from the same place: nothing here is faked.
 */
export type ThreadServerView = {
  /**
   * t3's `ProviderRegistry`: one snapshot per provider instance in the `ProviderInstanceRegistry`
   * the composition hydrated from the session's one driver (`hostDriverFor`), and its changes.
   */
  readonly providers: ProviderRegistry.ProviderRegistry['Service'];
  /** t3's settings, as its settings service reads them, and their changes. */
  readonly settings: ServerSettings.ServerSettingsService['Service']['getSettings'];
  readonly settingsChanges: ServerSettings.ServerSettingsService['Service']['subscribeChanges'];
  /** The session's folder: the thread's project, where its turns run. */
  readonly cwd: string;
  /**
   * The thread's own provider instance, the one it opened on: no command moves the thread off it
   * (`InstanceRefused`), and `server.refreshProviders` refreshes no other. On the machine host a
   * folder answered no runs on `nofolder-<id>`, whose probe of the folder loads nothing of it.
   */
  readonly instanceId: ProviderInstanceId;
  /**
   * t3's workspace file search (`WorkspaceEntries.search`, over the fff index), which
   * `projects.searchEntries` answers for the session's own folder alone.
   */
  readonly searchEntries: WorkspaceEntries.WorkspaceEntries['Service']['search'];
  /** t3's config paths a server config names: keybindings (not served) and logs. */
  readonly keybindingsConfigPath: string;
  readonly logsDir: string;
};

export class ThreadRuntimeError extends Schema.TaggedError<ThreadRuntimeError>()(
  'ThreadRuntimeError',
  {
    sessionId: Schema.String,
    operation: Schema.Literals([
      'open',
      'dispatch',
      'events',
      'read an item',
      'read an attachment',
      'read an image',
      'read its side chats',
      'read its subagents',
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

/**
 * A client's command names a thread that is neither the session's nor one of its side chats
 * (`ThreadHandle.sideChats`): another session's, a subagent's or an agent run's dispatched agent's
 * (which a client only reads), or none.
 */
export class ThreadNotServed extends Schema.TaggedError<ThreadNotServed>()('ThreadNotServed', {
  commandType: Schema.String,
  threadId: Schema.String,
}) {
  override get message(): string {
    return `This host runs its session’s thread and its side chats, not ${this.threadId}.`;
  }
}

/**
 * A client's `thread.fork` or `thread.delete` that is not a side chat's start or the removal of
 * an unused one (`decideSideChatFork`, `decideSideChatDelete`), in the host's words.
 */
export class SideChatRefused extends Schema.TaggedError<SideChatRefused>()('SideChatRefused', {
  commandType: Schema.String,
  reason: Schema.String,
}) {
  override get message(): string {
    return this.reason;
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

/** Whether a message could join the turn under way, rather than wait for it. */
const mayJoinTurn = (
  command: Extract<OrchestrationV2Command, { readonly type: 'message.dispatch' }>,
): boolean =>
  command.deliveryIntent !== undefined ||
  command.dispatchMode.type === 'steer_active' ||
  command.dispatchMode.type === 'restart_active';

/**
 * A client's `queued-run.cancel`, `queued-run.start` or `queued-message.promote-to-steer` names a
 * queued run whose message is not a
 * person's (`decideQueuedRun`): the host's own, a subagent's report or a provider's notification.
 */
export class QueuedRunRefused extends Schema.TaggedError<QueuedRunRefused>()('QueuedRunRefused', {
  commandType: Schema.String,
}) {
  override get message(): string {
    return 'That queued message is one the host delivers itself (an agent’s report, a follow-up or a notification), so it cannot be removed, run or sent from here.';
  }
}

/**
 * A client's `queued-message.promote-to-steer` names a turn that is not the one under way. The
 * orchestrator checks it for a plain message, but moves a command first whatever run it names.
 */
export class NotTheTurnUnderWay extends Schema.TaggedError<NotTheTurnUnderWay>()(
  'NotTheTurnUnderWay',
  { commandType: Schema.String },
) {
  override get message(): string {
    return TURN_TAKES_NO_MESSAGE;
  }
}

/** A client's `queued-message.promote-to-steer` names a turn that waits on the person. */
export class TurnWaitsOnPerson extends Schema.TaggedError<TurnWaitsOnPerson>()(
  'TurnWaitsOnPerson',
  { commandType: Schema.String },
) {
  override get message(): string {
    return TURN_WAITS_ON_PERSON;
  }
}

/**
 * A client's `thread.runtime-mode.set` would end a turn under way (`decideRuntimeModeChange`): the
 * thread's harness changes its mode only by restarting its session (Claude's).
 */
export class RuntimeModeChangeRefused extends Schema.TaggedError<RuntimeModeChangeRefused>()(
  'RuntimeModeChangeRefused',
  { commandType: Schema.String },
) {
  override get message(): string {
    return RUNTIME_MODE_WAITS_FOR_TURN;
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
 * A message that defers its start for a worktree (`defer_start`) where it may not: a program that
 * makes no worktrees (`OpenPolicy.worktrees` absent), or one whose check refused it, in words.
 * Nothing would prepare such a run, which would wait in `preparing` for good.
 */
export class WorkspaceStartRefused extends Schema.TaggedError<WorkspaceStartRefused>()(
  'WorkspaceStartRefused',
  { commandType: Schema.String, reason: Schema.String },
) {
  override get message(): string {
    return this.reason;
  }
}

/** What a host that makes no worktrees says of a message that asks for one. */
export const MAKES_NO_WORKTREES = 'This host makes no worktrees for its conversations.';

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
  /**
   * The mode its thread opens in, unless its addition names one: `HOST_RUNTIME_MODE` on the
   * session host, the mode desktop main asked for on the machine host. A thread the record holds
   * already keeps its own.
   */
  readonly runtimeMode: RuntimeMode;
  /**
   * The commands a client may send the session (`decideCommand`): `OFFERED_COMMANDS` on the
   * session host, `MACHINE_HOST_COMMANDS` on the machine host, which adds the person's change of
   * the thread's access mode.
   */
  readonly commands: ReadonlySet<string>;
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
  /**
   * Whether a client may see and stop what the agent has running: `machine` on the machine host,
   * whose composition scans this machine's ports (`CompositionOptions.ports`); `none` on the
   * session host, whose does not.
   */
  readonly running: 'machine' | 'none';
  /**
   * What the program does for a conversation's own worktree (`OpenWorktrees`): the machine host's,
   * started with a worktrees folder. Absent, a message that defers its start for a worktree is
   * refused (`WorkspaceStartRefused`) and the handle offers no setup (`worktrees` null).
   */
  readonly worktrees?: OpenWorktrees | undefined;
  /** For tests: the stream that keeps the snapshot current ends after this many stored events. */
  readonly endEventsAfter?: number;
}

/** Two lists of side chats say the same. */
const sameSideChats = (a: readonly SessionSideChat[], b: readonly SessionSideChat[]): boolean =>
  a.length === b.length &&
  a.every(
    (chat, index) =>
      chat.threadId === b[index]?.threadId &&
      chat.title === b[index]?.title &&
      chat.createdAt === b[index]?.createdAt,
  );

/** The events that can change which side chats a session has, or what one is called. */
const SIDE_CHAT_LIST_EVENTS: ReadonlySet<string> = new Set([
  'thread.created',
  'thread.deleted',
  'thread.metadata-updated',
]);

/** The record's own word that a thread is a side chat of `sessionThreadId`. */
const isSideChatOf = (shell: OrchestrationV2ThreadShell, sessionThreadId: ThreadId): boolean =>
  shell.lineage.sideChat === true && shell.lineage.parentThreadId === sessionThreadId;

/** The orchestrator's reads of one thread, which is all a thread a client may read needs. */
type ThreadReader = Pick<
  Orchestrator.OrchestratorV2['Service'],
  'getThreadShell' | 'getThreadSnapshot' | 'streamStoredEventsFrom'
>;

/**
 * The threads `shellOf` answers a shell for, as a client reads them: `shellOf` reads the record,
 * and answers null for a thread that is not one of them.
 */
const makeReadableThreads = (
  orchestrator: ThreadReader,
  shellOf: (
    threadId: ThreadId,
  ) => Effect.Effect<OrchestrationV2ThreadShell | null, ThreadRuntimeError>,
  itemsOf: (threadId: ThreadId) => ThreadItems,
  reading: (cause: unknown) => ThreadRuntimeError,
  failedEvents: (cause: unknown) => ThreadRuntimeError,
): ReadableThreads => ({
  has: (id) => Effect.map(shellOf(id), (shell) => shell !== null),
  readable: Effect.fn('ReadableThreads.readable')(function* (id) {
    const shell = yield* shellOf(id);
    if (shell === null) return undefined;
    // Read together: the live events after this sequence continue this snapshot.
    const read = yield* orchestrator.getThreadSnapshot(shell.id).pipe(Effect.mapError(reading));
    const readable: ReadableThread = {
      snapshot: () => read.projection,
      snapshotSequence: () => read.snapshotSequence,
      events: (afterSequence) =>
        orchestrator
          .streamStoredEventsFrom({
            threadId: shell.id,
            ...(afterSequence === undefined ? {} : { afterSequence }),
          })
          .pipe(Stream.mapError(failedEvents)),
    };
    return readable;
  }),
  items: (id) =>
    Effect.map(shellOf(id), (shell) => (shell === null ? undefined : itemsOf(shell.id))),
});

/** How many subagents deep a thread may be below the session's own and still be read. */
export const MAX_SUBAGENT_DEPTH = 32;

/** The session's subagents' threads (`SubagentThreads`), each asked of the record. */
export const makeSubagentThreads = (
  orchestrator: ThreadReader,
  itemsOf: (threadId: ThreadId) => ThreadItems,
  threadId: ThreadId,
  failed: (operation: ThreadRuntimeError['operation']) => (cause: unknown) => ThreadRuntimeError,
): SubagentThreads => {
  const reading = failed('read its subagents');
  // Null for a deleted thread, so one below it is not read either.
  const shellOf = (id: ThreadId) => orchestrator.getThreadShell(id).pipe(Effect.mapError(reading));
  const subagentOf = Effect.fn('SubagentThreads.subagentOf')(function* (id: ThreadId) {
    const asked = yield* shellOf(id);
    const seen = new Set<ThreadId>();
    let current = asked;
    // A chain that comes back to itself, or is too long, leads nowhere.
    while (current !== null && !seen.has(current.id) && seen.size < MAX_SUBAGENT_DEPTH) {
      seen.add(current.id);
      const { relationshipToParent, parentThreadId } = current.lineage;
      if (relationshipToParent !== 'subagent' || parentThreadId === null) return null;
      if (parentThreadId === threadId) return asked;
      const parent: OrchestrationV2ThreadShell | null = yield* shellOf(parentThreadId);
      if (parent !== null && isSideChatOf(parent, threadId)) return asked;
      current = parent;
    }
    return null;
  });
  return makeReadableThreads(orchestrator, subagentOf, itemsOf, reading, failed('events'));
};

/**
 * The session's side chats (`SideChats`), followed in the caller's scope: listed from the record
 * as the session opens, then listed again whenever a thread is created, or one of them is
 * deleted or renamed. Whether a thread is one of them is asked of the record each time, never of
 * the list, which a client only reads.
 */
const followSideChats = Effect.fn('ThreadRuntime.followSideChats')(function* (
  orchestrator: Orchestrator.OrchestratorV2['Service'],
  itemsOf: (threadId: ThreadId) => ThreadItems,
  threadId: ThreadId,
  failed: (operation: ThreadRuntimeError['operation']) => (cause: unknown) => ThreadRuntimeError,
) {
  const reading = failed('read its side chats');
  // A thread is one of them when t3 forked it from the session's thread as a side chat and has
  // not deleted it (`getThreadShell` answers null for a deleted thread).
  const sideChatOf = (id: ThreadId) =>
    orchestrator.getThreadShell(id).pipe(
      Effect.map((shell) => (shell !== null && isSideChatOf(shell, threadId) ? shell : null)),
      Effect.mapError(reading),
    );
  // t3 keeps a thread's forks among its context transfers (the orchestrator's own
  // `liveSideChatIds` reads them so), in the order they were made.
  const listSideChats = Effect.gen(function* () {
    const { contextTransfers } = yield* orchestrator
      .getThreadRecords(threadId, ['contextTransfers'])
      .pipe(Effect.mapError(reading));
    const seen = new Set<string>();
    const listed: SessionSideChat[] = [];
    for (const transfer of contextTransfers) {
      if (transfer.type !== 'fork' || transfer.sourceThreadId !== threadId) continue;
      if (seen.has(transfer.targetThreadId)) continue;
      seen.add(transfer.targetThreadId);
      const shell = yield* sideChatOf(transfer.targetThreadId);
      if (shell === null) continue;
      listed.push({
        threadId: shell.id,
        title: shell.title,
        createdAt: DateTime.formatIso(shell.createdAt),
      });
    }
    return listed;
  });

  // Read before the list, so an event stored meanwhile is past it and lists them again.
  const lastListedAt = yield* orchestrator
    .getThreadEventSequence(threadId)
    .pipe(Effect.orElseSucceed(() => 0));
  const listed = yield* SubscriptionRef.make(yield* listSideChats);
  let listedIds: ReadonlySet<string> = new Set((yield* SubscriptionRef.get(listed)).map(byId));
  const listAgain = Effect.gen(function* () {
    const next = yield* listSideChats;
    listedIds = new Set(next.map(byId));
    if (!sameSideChats(yield* SubscriptionRef.get(listed), next)) {
      yield* SubscriptionRef.set(listed, next);
    }
  });
  yield* orchestrator.streamStoredEvents.pipe(
    Stream.filter(
      ({ sequence, event }) =>
        sequence > lastListedAt &&
        SIDE_CHAT_LIST_EVENTS.has(event.type) &&
        'threadId' in event &&
        event.threadId !== threadId &&
        (event.type === 'thread.created' || listedIds.has(event.threadId)),
    ),
    Stream.runForEachArray(() =>
      listAgain.pipe(
        Effect.catchCause((cause) => Effect.logError('Listing the side chats failed.', cause)),
      ),
    ),
    Effect.catchCauseIf(
      (cause) => !Cause.hasInterruptsOnly(cause),
      (cause) => Effect.logError('Following the side chats failed.', cause),
    ),
    toStderr,
    Effect.forkScoped,
  );

  const sideChats: SideChats = {
    ...makeReadableThreads(orchestrator, sideChatOf, itemsOf, reading, failed('events')),
    list: listSideChats,
    changes: SubscriptionRef.changes(listed),
  };
  return sideChats;
});

const byId = (chat: SessionSideChat): string => chat.threadId;

/** The session's own thread's worktree setup, where its program makes worktrees. */
const sessionWorktrees = (
  worktrees: OpenWorktrees | undefined,
  threadId: ThreadId,
  projectRoot: string,
): SessionWorktrees | null =>
  worktrees === undefined
    ? null
    : {
        setup: worktrees.setup(threadId),
        act: (action) => worktrees.act({ threadId, projectRoot, action }),
      };

/** Whether the item names the image its tool opened by its whole path, not by one in a folder. */
const opensByWholePath = (item: OrchestrationV2TurnItem): boolean => {
  const path = viewedImagePathOf(item);
  return path !== null && isAbsolute(path);
};

/**
 * The reads of a thread's items for a client. Whether the client may read the thread is the
 * caller's to ask first. A path an item names within a folder is read in `cwd`, the folder the
 * thread works in; with none (a subagent's thread, which may work in a worktree of its own), only
 * a whole path is.
 */
const makeItemReads = (
  orchestrator: Orchestrator.OrchestratorV2['Service'],
  commandOutput: CommandOutputHub.CommandOutputHub['Service'],
  failed: (operation: ThreadRuntimeError['operation']) => (cause: unknown) => ThreadRuntimeError,
  images: OutputImages = new OutputImages(),
) => {
  return (threadId: ThreadId, cwd: string | null): ThreadItems => ({
    turnItem: (itemId) =>
      orchestrator.getTurnItem({ threadId, itemId }).pipe(
        Effect.map((item) => (item === null ? null : projectTurnItemForDetail(item))),
        Effect.mapError(failed('read an item')),
      ),
    commandOutput: (itemId, background) =>
      commandOutput.subscribe({
        threadId,
        itemId,
        ...(background === undefined ? {} : { background }),
      }),
    // Read whole, not projected for detail, which leaves an image's data out.
    turnItemImage: (itemId, image, offset) =>
      Effect.suspend(() => {
        const output = image.kind === 'output' ? image : null;
        const key = `${threadId}/${itemId}/${output?.index ?? ''}`;
        const kept = output === null ? null : images.kept(key, offset);
        if (kept !== null) return Effect.succeed(images.chunk(key, kept, offset));
        return orchestrator.getTurnItem({ threadId, itemId }).pipe(
          Effect.mapError(failed('read an image')),
          Effect.flatMap((item) => {
            if (item === null) return Effect.succeed(null);
            if (output === null) {
              if (cwd === null && !opensByWholePath(item)) return Effect.succeed(null);
              return Effect.tryPromise({
                try: () => readViewedImage(item, offset, cwd ?? '/'),
                catch: failed('read an image'),
              });
            }
            const whole = outputImageOf(item, output.index);
            return Effect.succeed(whole === null ? null : images.chunk(key, whole, offset));
          }),
        );
      }),
  });
};

/** What a client asking for another thread's command is told. */
export const commandOutputRefused = (threadId: ThreadId): OrchestrationV2CommandOutputError =>
  new OrchestrationV2CommandOutputError({
    threadId,
    message: `This host serves one thread, not ${threadId}.`,
  });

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
  // A session's thread is a thread of its own, never one forked from another (a side chat, whose
  // id a client chose): opened as a session, a side chat would be served as another session's.
  if (recorded !== null && recorded.lineage.parentThreadId !== null) {
    return yield* failed('open')(
      `Thread ${sessionId} was forked from another thread, so it is not a session's own.`,
    );
  }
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
    })
    .pipe(Effect.mapError(failed('open')), toStderr);
  const children: ChildThreads | null = added;

  // The session's side chats (CON-262) and its subagents' threads, for a session nothing was added
  // to: an agent run's threads are the host's, and its children read-only.
  const itemsOf = makeItemReads(
    orchestrator,
    Context.get(context, CommandOutputHub.CommandOutputHub),
    failed,
  );
  const sideChats =
    added === null
      ? yield* followSideChats(orchestrator, (id) => itemsOf(id, spec.cwd), threadId, failed)
      : null;
  const subagents =
    added === null
      ? makeSubagentThreads(orchestrator, (id) => itemsOf(id, null), threadId, failed)
      : null;
  // A server or a command is the session's when the agent of its own thread, or of one of its side
  // chats, runs it.
  const ownsThread = (id: ThreadId) =>
    id === threadId || sideChats === null
      ? Effect.succeed(id === threadId)
      : sideChats.has(id).pipe(Effect.orElseSucceed(() => false));
  const stopCommand = makeCommandStop(
    orchestrator,
    Context.get(context, ProviderSessionManager.ProviderSessionManagerV2),
    ownsThread,
  );
  const running: Running | null =
    added === null && policy.running === 'machine'
      ? {
          ...makeRunningServers(
            Context.get(context, PortScanner.PortDiscovery),
            ownsThread,
            stopCommand,
          ),
          stopCommand,
        }
      : null;
  // A side chat's start and the removal of an unused one join the program's commands.
  const offered: ReadonlySet<string> =
    sideChats === null ? policy.commands : new Set([...policy.commands, ...SIDE_CHAT_COMMANDS]);

  const threadEvents = (afterSequence?: number) =>
    orchestrator
      .streamStoredEventsFrom({
        threadId,
        ...(afterSequence === undefined ? {} : { afterSequence }),
      })
      .pipe(Stream.mapError(failed('events')));

  // Closing the session refuses every command from then on, and waits for one under way, before
  // anything else the session opened stops (this finalizer, added last, runs first). `stop` does
  // it earlier, then shuts the orchestration down where it is the session's alone.
  const closed = yield* Deferred.make<void>();
  let isClosed = false;
  const dispatching = yield* Semaphore.make(DISPATCH_PERMITS);
  // A message that defers its start for a worktree holds its check and its dispatch together, and
  // every other message to the session's thread waits for it: no message lands between the check
  // that read the thread as empty and the dispatch that relied on it.
  const deferredStarts = yield* Semaphore.make(1);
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
      if (decideCommand(command.type, offered) === 'not-offered') {
        return yield* new NotOfferedError({ commandType: command.type });
      }
      if (claimsHostId(command)) {
        return yield* new HostIdRefused({ commandType: command.type });
      }
      // The thread the command acts on: the session's, or one of its side chats, read from the
      // record now. A fork names the thread it forks, which must be the session's.
      let target: ThreadId = threadId;
      if (command.type === 'thread.fork') {
        const decision = decideSideChatFork(command, threadId);
        if (decision !== 'run') {
          return yield* new SideChatRefused({ commandType: command.type, reason: decision });
        }
      } else if ('threadId' in command && command.threadId !== threadId) {
        if (sideChats === null || !(yield* sideChats.has(command.threadId))) {
          return yield* new ThreadNotServed({
            commandType: command.type,
            threadId: command.threadId,
          });
        }
        target = command.threadId;
      }
      if (command.type === 'thread.delete') {
        const decision =
          target === threadId
            ? 'This host never deletes its session’s own thread.'
            : decideSideChatDelete(command);
        if (decision !== 'run') {
          return yield* new SideChatRefused({ commandType: command.type, reason: decision });
        }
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
          if (
            command.type === 'queued-run.cancel' ||
            command.type === 'queued-run.start' ||
            command.type === 'queued-message.promote-to-steer'
          ) {
            const named =
              command.type === 'queued-message.promote-to-steer'
                ? command.queuedRunId
                : command.runId;
            // Read now, not from `snapshot()`, which may not hold a run the client just saw queued.
            const { projection } = yield* orchestrator
              .getThreadSnapshot(target)
              .pipe(Effect.mapError(failed('dispatch')));
            const run = projection.runs.find((candidate) => candidate.id === named);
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
            if (
              command.type === 'queued-message.promote-to-steer' &&
              run?.status === 'queued' &&
              projection.runs.findLast(isActiveRun)?.id !== command.targetRunId
            ) {
              return yield* new NotTheTurnUnderWay({ commandType: command.type });
            }
            if (
              command.type === 'queued-message.promote-to-steer' &&
              run?.status === 'queued' &&
              waitsOnPerson(projection.runtimeRequests)
            ) {
              return yield* new TurnWaitsOnPerson({ commandType: command.type });
            }
          }
          if (command.type === 'thread.runtime-mode.set') {
            // Read now, not from `snapshot()`, which may not hold a turn that just started.
            const { projection } = yield* orchestrator
              .getThreadSnapshot(target)
              .pipe(Effect.mapError(failed('dispatch')));
            if (
              decideRuntimeModeChange({
                turnActive: projection.runs.some(isActiveRun),
                endsSession: projection.providerSessions.some(
                  (session) =>
                    session.status !== 'stopped' &&
                    session.status !== 'error' &&
                    !session.capabilities.sessions.supportsRuntimeModeSwitchInSession,
                ),
              }) === 'would-end-turn'
            ) {
              return yield* new RuntimeModeChangeRefused({ commandType: command.type });
            }
          }
          // A Stop of the session's run that waits on its worktree stops the preparation instead,
          // and fails the run in words (`OpenWorktrees.stop`).
          if (
            command.type === 'run.interrupt' &&
            target === threadId &&
            policy.worktrees !== undefined
          ) {
            const stopped = yield* policy.worktrees.stop({ threadId, runId: command.runId });
            if (stopped === 'stopped') {
              yield* refresh.pipe(Effect.mapError(failed('dispatch')), toStderr);
              return { sequence: current.snapshotSequence };
            }
          }
          // A message never joins a turn that waits on the person: it queues behind it instead.
          let running = command;
          if (command.type === 'message.dispatch' && mayJoinTurn(command)) {
            const { projection } = yield* orchestrator
              .getThreadSnapshot(target)
              .pipe(Effect.mapError(failed('dispatch')));
            if (projection.runs.some(isActiveRun) && waitsOnPerson(projection.runtimeRequests)) {
              const { deliveryIntent: _, ...message } = command;
              running = { ...message, dispatchMode: { type: 'queue_after_active' } };
            }
          }
          // The attachments it names are held from the moment they are resolved, and kept once
          // the orchestration has (or may have) taken the command (`dispatchWithStoredAttachments`).
          const dispatchStored = dispatchWithStoredAttachments(attachments, running, (stored) =>
            orchestrator.dispatch(stored).pipe(Effect.mapError(failed('dispatch')), toStderr),
          );
          const deferredStart =
            command.type === 'message.dispatch' && command.dispatchMode.type === 'defer_start'
              ? command
              : undefined;
          const dispatched =
            deferredStart === undefined
              ? command.type === 'message.dispatch' && target === threadId
                ? yield* deferredStarts.withPermits(1)(dispatchStored)
                : yield* dispatchStored
              : yield* deferredStarts.withPermits(1)(
                  Effect.gen(function* () {
                    const worktrees = policy.worktrees;
                    if (worktrees === undefined) {
                      return yield* new WorkspaceStartRefused({
                        commandType: command.type,
                        reason: MAKES_NO_WORKTREES,
                      });
                    }
                    // Read now, not from `snapshot()`, which may not hold a message just sent.
                    const { projection } = yield* orchestrator
                      .getThreadSnapshot(target)
                      .pipe(Effect.mapError(failed('dispatch')));
                    const decision = yield* worktrees.check({
                      threadId: target,
                      ownThread: target === threadId,
                      projectRoot: spec.cwd,
                      command: deferredStart,
                      projection,
                    });
                    if (decision !== 'run') {
                      return yield* new WorkspaceStartRefused({
                        commandType: command.type,
                        reason: decision,
                      });
                    }
                    return yield* dispatchStored;
                  }),
                );
          if (!dispatched.ok) {
            return yield* new AttachmentRefused({
              commandType: command.type,
              reason: dispatched.message,
            });
          }
          // The command is stored: a snapshot that could not be read now says nothing of that, and a
          // refusal would have the client send it again as another. The next event reads it again.
          yield* refresh.pipe(
            Effect.catchCause((cause) =>
              Effect.logError('Session snapshot refresh failed.', cause),
            ),
            toStderr,
          );
          return { sequence: dispatched.result.sequence };
        }),
      );
    }),
    attachments,
    readNow: (asked) =>
      orchestrator.getThreadSnapshot(asked).pipe(
        Effect.map((read) => read.projection),
        Effect.mapError(failed('read an attachment')),
      ),
    storedImage: (asked, image, offset) =>
      isThreadAttachmentId(threadId, image.id) || isThreadAttachmentId(asked, image.id)
        ? Effect.tryPromise({
            try: () => readStoredImage(config.attachmentsDir, image, offset),
            catch: failed('read an attachment'),
          })
        : Effect.succeed(null),
    mcpApps: Context.get(context, McpAppRequests.McpAppRequests),
    ...itemsOf(threadId, spec.cwd),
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
      searchEntries: Context.get(context, WorkspaceEntries.WorkspaceEntries).search,
      keybindingsConfigPath: config.keybindingsConfigPath,
      logsDir: config.logsDir,
    },
    lastActivityMs: () => lastActivity,
    ended: Deferred.await(streamEnded),
    closed: Deferred.await(closed),
    stop,
    children,
    sideChats,
    subagents,
    running,
    worktrees: sessionWorktrees(policy.worktrees, threadId, spec.cwd),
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
      // The session host offers no change of a running thread's access mode: a cloud session's
      // is not set in its chat, and an agent run's is part of its design.
      commands: OFFERED_COMMANDS,
      textModel: 'settings',
      stop: 'composition',
      running: 'none',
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
