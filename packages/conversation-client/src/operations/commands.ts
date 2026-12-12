/**
 * The commands a conversation sends its thread: t3's (`client-runtime`'s
 * `operations/commands.ts`), for the thread a session's host serves. Each is one
 * `orchestration.dispatchCommand` with a `commandId` the client allocates (or the caller names),
 * and a message is resent by that id after a lost socket (`resendAfterSocketLoss`): the host
 * replays a command it already accepted from its receipt, so a resend never runs a turn twice.
 *
 * A session's host serves the thread's live methods and no reads besides (no
 * `getThreadProjection`), so a command that has to look at the thread first (an interrupt with no
 * run named, a checkpoint by its ordinal, stopping the provider sessions) takes the projection the
 * client follows (`state/thread.ts`) rather than asking for one. A side chat's start and the
 * removal of an unused one (`forkSideChat`, `deleteThread` with `onlyIfUnused`, CON-262) are t3's
 * as `/side` sends them; `sideChat.ts` runs a whole start. Left behind with t3's sidebar and
 * projects: creating, launching, archiving, settling, pinning, snoozing and visiting threads,
 * their metadata, other forks and merges, and guest shares, with what they reached of
 * `contracts` and `shared`. Attachments go up before the message that names them, in chunks of
 * their own (`uploadMessageAttachments`, CON-232), never inside the message's frame.
 */
import { msg } from '../i18n.ts';
import { MarkedText, translatableMessage } from '../errors/translatable.ts';
import {
  CheckpointId,
  CheckpointScopeId,
  CommandId,
  ORCHESTRATION_V2_WS_METHODS,
  OrchestrationV2CheckpointUnavailableError,
} from '@consola/conversation';
import type {
  ChatAttachment,
  MessageId,
  ModelSelection,
  NodeId,
  OrchestrationV2Command,
  OrchestrationV2CreationSource,
  OrchestrationV2ThreadProjection,
  PlanId,
  ProviderApprovalDecision,
  ProviderInteractionMode,
  ProviderUserInputAnswers,
  RunId,
  RuntimeMode,
  RuntimeRequestId,
  ThreadId,
} from '@consola/conversation';
import {
  ATTACHMENT_UPLOAD_CHUNK_MAX_BYTES,
  ATTACHMENT_UPLOAD_WS_METHODS,
  attachmentsRefusal,
} from '@consola/conversation/attachmentUpload';
import type {
  AttachmentUploadProgress,
  StoredChatAttachment,
} from '@consola/conversation/attachmentUpload';
import type { ConversationWorkspaceStart } from '@consola/conversation/worktrees';
import { derivePendingBackgroundWork } from '../shared/orchestrationV2PendingBackgroundWork.ts';
import * as SecureRandom from 'effect/crypto/SecureRandom';
import * as Cause from 'effect/Cause';
import * as Effect from 'effect/Effect';
import * as Exit from 'effect/Exit';
import * as Option from 'effect/Option';
import * as Schema from 'effect/Schema';
import * as Stream from 'effect/Stream';
import * as SubscriptionRef from 'effect/SubscriptionRef';

import * as EnvironmentSupervisor from '../connection/supervisor.ts';
import { EnvironmentRpcUnavailableError, isRpcClientError, request } from '../rpc/client.ts';

interface CommandMetadata {
  readonly commandId?: CommandId;
  readonly createdAt?: string;
  readonly creationSource?: OrchestrationV2CreationSource;
}

export interface ThreadCommandInput extends CommandMetadata {
  readonly threadId: ThreadId;
}

/** A command that reads the thread first: the projection the client follows. */
interface WithProjection {
  readonly projection: OrchestrationV2ThreadProjection;
}

export interface SetThreadRuntimeModeInput extends ThreadCommandInput {
  readonly runtimeMode: RuntimeMode;
}

export interface SetThreadInteractionModeInput extends ThreadCommandInput {
  readonly interactionMode: ProviderInteractionMode;
}

export interface StartThreadTurnInput extends ThreadCommandInput {
  readonly manualContinuationOfRunId?: RunId;
  readonly message: {
    readonly messageId: MessageId;
    readonly role: 'user';
    readonly text: string;
    /**
     * What the message carries: attachments the host already stores, and files to upload, which
     * go up first (`uploadMessageAttachments`) and are named by what the host stored.
     */
    readonly attachments: readonly MessageAttachment[];
    readonly context?: import('@consola/conversation').OrchestrationMessageContext;
    readonly idleCompaction?: import('@consola/conversation').OrchestrationV2IdleCompaction;
  };
  readonly modelSelection?: ModelSelection;
  readonly titleSeed?: string;
  readonly sourceProposedPlan?: { readonly threadId: ThreadId; readonly planId: PlanId };
  readonly dispatchMode?: 'auto' | 'queue' | 'steer' | 'restart' | 'start';
  /** Start a new provider session; needs the server's `freshContext` capability. */
  readonly freshContext?: boolean;
  /**
   * A worktree for the thread, asked for by its first message (`@consola/conversation/worktrees`;
   * needs the host's `worktrees` capability): the message is sent as a deferred start, whatever
   * `dispatchMode` says, and its run waits `preparing` until the host has made the worktree and
   * bound the thread to it. The host refuses it for a thread that has a message or a run already.
   */
  readonly workspace?: ConversationWorkspaceStart;
  /** Defaults to true. Callers with their own retry queue opt out so a dead socket fails fast. */
  readonly resendAfterSocketLoss?: boolean;
}

export interface InterruptThreadTurnInput extends ThreadCommandInput, WithProjection {
  readonly runId?: RunId;
  readonly subagentId?: NodeId;
  readonly turnId?: string;
}

export interface RespondToThreadApprovalInput extends ThreadCommandInput {
  readonly requestId: RuntimeRequestId;
  readonly decision: ProviderApprovalDecision;
  readonly feedback?: string;
}

export interface RespondToThreadUserInputInput extends ThreadCommandInput {
  readonly requestId: RuntimeRequestId;
  readonly answers: ProviderUserInputAnswers;
  readonly attachmentsByQuestionId?: import('@consola/conversation').UserInputAttachments;
}

export interface DismissThreadUserInputInput extends ThreadCommandInput {
  readonly requestId: RuntimeRequestId;
}

export interface RevertThreadCheckpointInput extends ThreadCommandInput, WithProjection {
  readonly restoreFiles?: boolean;
  readonly checkpointId: string;
  readonly scopeId: string;
}

export type StopThreadSessionInput = ThreadCommandInput & WithProjection;

export interface ResumeThreadQueueInput extends ThreadCommandInput {
  readonly runId?: RunId;
}

export interface PromoteQueuedRunInput extends ThreadCommandInput {
  readonly queuedRunId: RunId;
  readonly targetRunId: RunId;
}

export interface CancelQueuedRunInput extends ThreadCommandInput {
  readonly runId: RunId;
}

export interface RetryWorkspacePreparationInput extends ThreadCommandInput {
  readonly runId: RunId;
}

export interface DeleteThreadInput extends ThreadCommandInput {
  /** The server deletes only a thread with no runs and no messages. */
  readonly onlyIfUnused?: boolean;
}

export interface ForkSideChatInput extends CommandMetadata {
  readonly sourceThreadId: ThreadId;
  readonly targetThreadId: ThreadId;
  readonly title?: string;
}

export interface EditQueuedRunInput extends ThreadCommandInput {
  readonly modelSelection?: ModelSelection;
  readonly runId: RunId;
  readonly text: string;
}

const allocateCommandId = Effect.fn('EnvironmentCommands.allocateCommandId')(function* (
  input: CommandMetadata,
) {
  if (input.commandId !== undefined) return input.commandId;
  const random = yield* SecureRandom.SecureRandom;
  return CommandId.make(yield* random.uuidV4());
});

const dispatch = (command: OrchestrationV2Command) =>
  request(ORCHESTRATION_V2_WS_METHODS.dispatchCommand, command);

// The socket can close after the server accepted the frame but before it answered.
// The server replays an accepted commandId from its receipt, so the same command
// waits out reconnect backoff until the supervisor stops trying. The resend cap
// stops a frame that kills the socket from looping.
const MAX_LOST_TRANSPORT_RESENDS = 2;

// A live socket can still carry a command the host never answers; the heartbeat
// alone would leave the send pending forever.
const MESSAGE_DISPATCH_TIMEOUT = '60 seconds';

/**
 * Runs `attempt`, and runs it again, as it was, on the next session when the socket it went out
 * on was lost before the host answered: the same command, so the same `commandId`. It stops once
 * the supervisor stops trying (available or blocked) or after `MAX_LOST_TRANSPORT_RESENDS`.
 */
export const resendAfterSocketLoss = Effect.fn('EnvironmentCommands.resendAfterSocketLoss')(
  function* <A, E, R>(attempt: Effect.Effect<A, E, R>) {
    const supervisor = yield* EnvironmentSupervisor.EnvironmentSupervisor;
    for (let resends = 0; ; resends += 1) {
      const attemptSession = yield* SubscriptionRef.get(supervisor.session);
      const exit = yield* Effect.exit(attempt);
      if (Exit.isSuccess(exit)) return exit.value;
      // Closing the session interrupts the request, which can beat the protocol error.
      const lostTransport =
        Cause.hasInterruptsOnly(exit.cause) ||
        exit.cause.reasons.some(
          (reason) => reason._tag === 'Fail' && isRpcClientError(reason.error),
        );
      if (!lostTransport || resends >= MAX_LOST_TRANSPORT_RESENDS) return yield* exit;
      const replacement = yield* Effect.raceFirst(
        SubscriptionRef.changes(supervisor.session).pipe(
          Stream.filter(
            (session) =>
              Option.isSome(session) &&
              !(Option.isSome(attemptSession) && session.value === attemptSession.value),
          ),
          Stream.runHead,
        ),
        SubscriptionRef.changes(supervisor.state).pipe(
          Stream.filter((state) => state.phase === 'available' || state.phase === 'blocked'),
          Stream.runHead,
          Effect.as(Option.none()),
        ),
      );
      if (Option.isNone(replacement)) return yield* exit;
    }
  },
);

const dispatchMessage = Effect.fn('EnvironmentCommands.dispatchMessage')(function* (
  command: Extract<OrchestrationV2Command, { type: 'message.dispatch' }>,
  resend: boolean,
) {
  const supervisor = yield* EnvironmentSupervisor.EnvironmentSupervisor;
  const attempt = dispatch(command).pipe(
    Effect.timeoutOrElse({
      duration: MESSAGE_DISPATCH_TIMEOUT,
      orElse: () =>
        Effect.fail(
          new EnvironmentRpcUnavailableError({
            environmentId: supervisor.target.environmentId,
            ...translatableMessage(
              msg('{host} did not confirm the message within 60 seconds.', {
                host: supervisor.target.label,
              }),
            ),
          }),
        ),
    }),
  );
  return yield* resend ? resendAfterSocketLoss(attempt) : attempt;
});

// An attachment's upload, before the message that names it (CON-232). t3's client persisted a
// message's images inside one request and left files to an HTTP route; a session's host takes
// neither, so the bytes go up in chunks over the conversation's own connection
// (`@consola/conversation/attachmentUpload`), each a request of its own far under the frame's cap,
// through the session gateway with the session's pass or over the port the desktop relays to its
// machine host. The message then names what the host stored, by its id.
//
// What may be attached is checked first (`attachmentsRefusal`: a file too large, images too large
// together, an empty file), and a refusal is said before anything is sent. The upload is named by
// the caller (`uploadId`), as a command is, so a message sent again uploads nothing the host
// already stored: it answers the same attachment for the same id.

/**
 * A file to upload, as the app holds it: what it is, and a way to read its bytes, so a large file
 * is read a chunk at a time rather than held whole (a page's `File`:
 * `read: (offset, length) => file.slice(offset, offset + length).arrayBuffer()`).
 */
export interface AttachmentToUpload {
  /** A version 4 UUID the caller makes and keeps with the message, as it keeps its `commandId`. */
  readonly uploadId: string;
  readonly type: 'image' | 'file';
  readonly name: string;
  readonly mimeType: string;
  readonly sizeBytes: number;
  /** `length` bytes from `offset`. */
  readonly read: (offset: number, length: number) => Promise<Uint8Array>;
}

/** An attachment a message carries: one the host already stores, or one to upload first. */
export type MessageAttachment = ChatAttachment | AttachmentToUpload;

export const isAttachmentToUpload = (
  attachment: MessageAttachment,
): attachment is AttachmentToUpload => 'uploadId' in attachment && 'read' in attachment;

/** What may not be attached was not sent: the reason, said before anything left the client. */
export class AttachmentRefusedError extends Schema.TaggedError<AttachmentRefusedError>()(
  'AttachmentRefusedError',
  {
    message: Schema.String,
    i18nMessage: Schema.optionalKey(MarkedText),
  },
) {}

// A chunk is far smaller than a message, so a minute without an answer is a host that is stuck.
const CHUNK_TIMEOUT = '60 seconds';

/**
 * Uploads `attachment` for `threadId`, chunk by chunk, and answers what the host stored. A host
 * that does not offer uploads (an older bundle) is said in words, never as its defect.
 */
export const uploadAttachment = Effect.fn('EnvironmentCommands.uploadAttachment')(function* (
  threadId: ThreadId,
  attachment: AttachmentToUpload,
) {
  const supervisor = yield* EnvironmentSupervisor.EnvironmentSupervisor;
  const host = supervisor.target.label;
  const stuck = (sentence: ReturnType<typeof msg>) =>
    new EnvironmentRpcUnavailableError({
      environmentId: supervisor.target.environmentId,
      ...translatableMessage(sentence),
    });
  const description = {
    threadId,
    uploadId: attachment.uploadId,
    name: attachment.name,
    sizeBytes: attachment.sizeBytes,
    ...(attachment.type === 'image'
      ? { type: 'image' as const, mimeType: attachment.mimeType.toLowerCase() as never }
      : { type: 'file' as const, mimeType: attachment.mimeType }),
  };
  // The first request sends no bytes: it asks how much the host holds, so a message sent again
  // uploads nothing twice.
  let offset = 0;
  let data: Uint8Array = new Uint8Array(0);
  for (;;) {
    const sent = data.length;
    const chunk = request(ATTACHMENT_UPLOAD_WS_METHODS.upload, {
      ...description,
      offset,
      data,
    }).pipe(
      Effect.timeoutOrElse({
        duration: CHUNK_TIMEOUT,
        orElse: () =>
          Effect.fail(
            stuck(
              msg('{host} did not confirm a part of an attachment within 60 seconds.', { host }),
            ),
          ),
      }),
      Effect.catchDefect((defect) =>
        typeof defect === 'object' &&
        defect !== null &&
        '_tag' in defect &&
        defect._tag === 'NotOfferedByHost'
          ? Effect.fail(stuck(msg('{host} does not take attachments.', { host })))
          : Effect.die(defect),
      ),
    );
    // A chunk lost with its socket goes again on the next one: the host answers how far it got.
    const progress: AttachmentUploadProgress = yield* resendAfterSocketLoss(chunk);
    if (progress.status === 'stored') return progress.attachment;
    const received = progress.receivedBytes;
    if (received >= attachment.sizeBytes || (sent > 0 && received === offset)) {
      return yield* stuck(msg('{host} stopped taking an attachment part-way.', { host }));
    }
    offset = received;
    const length = Math.min(ATTACHMENT_UPLOAD_CHUNK_MAX_BYTES, attachment.sizeBytes - offset);
    data = yield* Effect.tryPromise({
      try: () => attachment.read(offset, length),
      catch: () =>
        new AttachmentRefusedError(
          translatableMessage(
            msg('"{name}" could not be read, so it was not sent.', { name: attachment.name }),
          ),
        ),
    });
    if (data.length !== length) {
      return yield* new AttachmentRefusedError(
        translatableMessage(
          msg('"{name}" changed while it was attached. Attach it again.', {
            name: attachment.name,
          }),
        ),
      );
    }
  }
});

/**
 * The attachments a message names, every one the host stores: refused as a whole, before anything
 * is sent, when one of them may not be attached; otherwise each to upload uploaded in turn.
 */
export const uploadMessageAttachments = Effect.fn('EnvironmentCommands.uploadMessageAttachments')(
  function* (threadId: ThreadId, attachments: readonly MessageAttachment[]) {
    const refusal = attachmentsRefusal(
      attachments.map((attachment) => ({
        type: attachment.type === 'image' ? 'image' : 'file',
        name: attachment.name,
        mimeType: attachment.mimeType,
        sizeBytes: attachment.sizeBytes,
      })),
    );
    if (refusal !== undefined) return yield* new AttachmentRefusedError({ message: refusal });
    const stored: ChatAttachment[] = [];
    for (const attachment of attachments) {
      stored.push(
        isAttachmentToUpload(attachment)
          ? ((yield* uploadAttachment(threadId, attachment)) satisfies StoredChatAttachment)
          : attachment,
      );
    }
    return stored;
  },
);

export const setThreadRuntimeMode = Effect.fn('EnvironmentCommands.setThreadRuntimeMode')(
  function* (input: SetThreadRuntimeModeInput) {
    return yield* dispatch({
      type: 'thread.runtime-mode.set',
      commandId: yield* allocateCommandId(input),
      threadId: input.threadId,
      runtimeMode: input.runtimeMode,
    });
  },
);

/** t3's: removes a thread; with `onlyIfUnused`, only one with no runs and no messages. */
export const deleteThread = Effect.fn('EnvironmentCommands.deleteThread')(function* (
  input: DeleteThreadInput,
) {
  return yield* dispatch({
    type: 'thread.delete',
    commandId: yield* allocateCommandId(input),
    threadId: input.threadId,
    ...(input.onlyIfUnused === undefined ? {} : { onlyIfUnused: input.onlyIfUnused }),
  });
});

/** t3's: forks the thread's latest stable point into a hidden side chat; works while it runs. */
export const forkSideChat = Effect.fn('EnvironmentCommands.forkSideChat')(function* (
  input: ForkSideChatInput,
) {
  return yield* dispatch({
    type: 'thread.fork',
    commandId: yield* allocateCommandId(input),
    createdBy: 'user',
    creationSource: input.creationSource ?? 'web',
    sourceThreadId: input.sourceThreadId,
    targetThreadId: input.targetThreadId,
    sourcePoint: { type: 'latest_stable' },
    sideChat: true,
    ...(input.title === undefined ? {} : { title: input.title }),
  });
});

export const setThreadInteractionMode = Effect.fn('EnvironmentCommands.setThreadInteractionMode')(
  function* (input: SetThreadInteractionModeInput) {
    return yield* dispatch({
      type: 'thread.interaction-mode.set',
      commandId: yield* allocateCommandId(input),
      threadId: input.threadId,
      interactionMode: input.interactionMode,
    });
  },
);

const MANUAL_CONTINUATION_FALLBACK_TEXT = 'Continue where you left off.';

type MessageDispatchCommand = Extract<OrchestrationV2Command, { type: 'message.dispatch' }>;

/** The optional fields a first message that waits on its worktree carries, each only when set. */
type DeferredStartFields = {
  -readonly [K in
    | 'context'
    | 'idleCompaction'
    | 'titleSeed'
    | 'modelSelection'
    | 'sourcePlanRef'
    | 'freshContext']?: MessageDispatchCommand[K];
};

/** Sends the person's message to the thread, resent by its `commandId` after a lost socket. */
export const startThreadTurn = Effect.fn('EnvironmentCommands.startThreadTurn')(function* (
  input: StartThreadTurnInput,
) {
  const commandId = yield* allocateCommandId(input);
  const attachments = yield* uploadMessageAttachments(input.threadId, input.message.attachments);
  const context = input.message.context;
  const resend = input.resendAfterSocketLoss ?? true;

  const requestedMode = input.dispatchMode ?? 'auto';
  if (input.workspace !== undefined) {
    // Each field the message does not carry is left out, not sent as undefined.
    const fields: DeferredStartFields = {};
    if (context) fields.context = context;
    if (input.message.idleCompaction !== undefined) {
      fields.idleCompaction = input.message.idleCompaction;
    }
    if (input.titleSeed !== undefined) fields.titleSeed = input.titleSeed;
    if (input.modelSelection !== undefined) fields.modelSelection = input.modelSelection;
    if (input.sourceProposedPlan !== undefined) fields.sourcePlanRef = input.sourceProposedPlan;
    if (input.freshContext) fields.freshContext = true;
    // No delivery intent: on a thread with no active run, an intent starts the message at once,
    // and the worktree would never be made.
    return yield* dispatchMessage(
      {
        type: 'message.dispatch',
        commandId,
        createdBy: 'user',
        creationSource: input.creationSource ?? 'web',
        threadId: input.threadId,
        messageId: input.message.messageId,
        text: input.message.text,
        attachments,
        ...fields,
        dispatchMode: { type: 'defer_start', workspaceStrategy: input.workspace },
      },
      resend,
    );
  }
  if (requestedMode === 'start') {
    return yield* dispatchMessage(
      {
        type: 'message.dispatch',
        commandId,
        createdBy: 'user',
        creationSource: input.creationSource ?? 'web',
        threadId: input.threadId,
        messageId: input.message.messageId,
        ...(input.manualContinuationOfRunId === undefined
          ? {}
          : { manualContinuationOfRunId: input.manualContinuationOfRunId }),
        text:
          input.manualContinuationOfRunId !== undefined &&
          input.message.text.trim().length === 0 &&
          attachments.length === 0
            ? MANUAL_CONTINUATION_FALLBACK_TEXT
            : input.message.text,
        ...(context ? { context } : {}),
        ...(input.message.idleCompaction === undefined
          ? {}
          : { idleCompaction: input.message.idleCompaction }),
        attachments,
        ...(input.titleSeed === undefined ? {} : { titleSeed: input.titleSeed }),
        ...(input.modelSelection === undefined ? {} : { modelSelection: input.modelSelection }),
        ...(input.sourceProposedPlan === undefined
          ? {}
          : { sourcePlanRef: input.sourceProposedPlan }),
        ...(input.freshContext ? { freshContext: true } : {}),
        dispatchMode: { type: 'start_immediately' },
      },
      resend,
    );
  }

  const dispatchMode =
    requestedMode === 'queue'
      ? ({ type: 'queue_after_active' } as const)
      : ({ type: 'start_immediately' } as const);
  return yield* dispatchMessage(
    {
      type: 'message.dispatch',
      commandId,
      createdBy: 'user',
      creationSource: input.creationSource ?? 'web',
      threadId: input.threadId,
      messageId: input.message.messageId,
      text: input.message.text,
      ...(context ? { context } : {}),
      ...(input.message.idleCompaction === undefined
        ? {}
        : { idleCompaction: input.message.idleCompaction }),
      attachments,
      ...(input.titleSeed === undefined ? {} : { titleSeed: input.titleSeed }),
      ...(input.modelSelection === undefined ? {} : { modelSelection: input.modelSelection }),
      ...(input.sourceProposedPlan === undefined
        ? {}
        : { sourcePlanRef: input.sourceProposedPlan }),
      ...(input.freshContext ? { freshContext: true } : {}),
      ...(requestedMode !== 'queue' ? { deliveryIntent: requestedMode } : {}),
      dispatchMode,
    },
    resend,
  );
});

/**
 * Stops the thread's work: the run named, else the one in flight in `projection`, else the run
 * whose background work is still pending; a subagent's task through its parent's run.
 */
export const interruptThreadTurn = Effect.fn('EnvironmentCommands.interruptThreadTurn')(function* (
  input: InterruptThreadTurnInput,
) {
  const projection = input.projection;
  if (input.subagentId !== undefined) {
    const subagent = projection.subagents.find((agent) => agent.id === input.subagentId);
    if (subagent?.runId == null) return { sequence: 0 };
    return yield* dispatch({
      type: 'subagent.stop',
      commandId: yield* allocateCommandId(input),
      threadId: input.threadId,
      runId: subagent.runId,
      subagentId: subagent.id,
    });
  }
  let runId = input.runId ?? (input.turnId as RunId | undefined);
  if (runId === undefined) {
    runId = projection.runs.findLast(
      (run) =>
        run.status === 'preparing' ||
        run.status === 'starting' ||
        run.status === 'running' ||
        run.status === 'waiting',
    )?.id;
  }
  if (runId === undefined) {
    const latestRun = projection.runs.at(-1);
    if (
      derivePendingBackgroundWork({
        latestRun,
        providerThreads: projection.providerThreads,
        turnItems: projection.turnItems,
        activeProviderThreadId: projection.thread.activeProviderThreadId,
        runs: projection.runs,
      }).length > 0
    ) {
      runId = latestRun?.id;
    }
  }
  if (runId === undefined) return { sequence: 0 };
  return yield* dispatch({
    type: 'run.interrupt',
    commandId: yield* allocateCommandId(input),
    threadId: input.threadId,
    runId,
    holdQueue: true,
  });
});

export const respondToThreadApproval = Effect.fn('EnvironmentCommands.respondToThreadApproval')(
  function* (input: RespondToThreadApprovalInput) {
    return yield* dispatch({
      type: 'runtime-request.respond',
      commandId: yield* allocateCommandId(input),
      threadId: input.threadId,
      requestId: input.requestId,
      decision: input.decision,
      ...(input.feedback === undefined ? {} : { feedback: input.feedback }),
    });
  },
);

export const respondToThreadUserInput = Effect.fn('EnvironmentCommands.respondToThreadUserInput')(
  function* (input: RespondToThreadUserInputInput) {
    return yield* dispatch({
      type: 'runtime-request.respond',
      commandId: yield* allocateCommandId(input),
      threadId: input.threadId,
      requestId: input.requestId,
      answers: input.answers,
      ...(input.attachmentsByQuestionId === undefined
        ? {}
        : { attachmentsByQuestionId: input.attachmentsByQuestionId }),
    });
  },
);

export const dismissThreadUserInput = Effect.fn('EnvironmentCommands.dismissThreadUserInput')(
  function* (input: DismissThreadUserInputInput) {
    return yield* dispatch({
      type: 'thread.user-input.dismiss',
      commandId: yield* allocateCommandId(input),
      threadId: input.threadId,
      requestId: input.requestId,
    });
  },
);

/** Rolls the thread back to a checkpoint of `projection`, refused when it cannot be restored. */
export const revertThreadCheckpoint = Effect.fn('EnvironmentCommands.revertThreadCheckpoint')(
  function* (input: RevertThreadCheckpointInput) {
    const checkpoint = input.projection.checkpoints.find(
      (candidate) => candidate.id === input.checkpointId && candidate.scopeId === input.scopeId,
    );
    if (
      checkpoint === undefined ||
      // Missing or failed snapshots support conversation rewind only.
      (checkpoint.status !== 'ready' &&
        !(input.restoreFiles === false && checkpoint.status !== 'stale'))
    ) {
      return yield* new OrchestrationV2CheckpointUnavailableError({
        threadId: input.threadId,
        target: `checkpoint ${input.checkpointId}`,
      });
    }
    return yield* dispatch({
      type: 'checkpoint.rollback',
      ...(input.restoreFiles === undefined ? {} : { restoreFiles: input.restoreFiles }),
      commandId: yield* allocateCommandId(input),
      threadId: input.threadId,
      scopeId: CheckpointScopeId.make(input.scopeId),
      checkpointId: CheckpointId.make(input.checkpointId),
    });
  },
);

/** Detaches every provider session of `projection`. */
export const stopThreadSession = Effect.fn('EnvironmentCommands.stopThreadSession')(function* (
  input: StopThreadSessionInput,
) {
  const commandId = yield* allocateCommandId(input);
  let result = { sequence: 0 };
  for (const session of input.projection.providerSessions) {
    result = yield* dispatch({
      type: 'provider-session.detach',
      commandId: CommandId.make(`${commandId}:detach:${session.id}`),
      threadId: input.threadId,
      providerSessionId: session.id,
      reason: 'client-requested',
    });
  }
  return result;
});

export const resumeThreadQueue = Effect.fn('EnvironmentCommands.resumeThreadQueue')(function* (
  input: ResumeThreadQueueInput,
) {
  return yield* resendAfterSocketLoss(
    dispatch({
      ...(input.runId === undefined
        ? { type: 'queue.resume' as const }
        : { type: 'queued-run.start' as const, runId: input.runId }),
      commandId: yield* allocateCommandId(input),
      threadId: input.threadId,
    }),
  );
});

export const promoteQueuedRun = Effect.fn('EnvironmentCommands.promoteQueuedRun')(function* (
  input: PromoteQueuedRunInput,
) {
  return yield* resendAfterSocketLoss(
    dispatch({
      type: 'queued-message.promote-to-steer',
      commandId: yield* allocateCommandId(input),
      threadId: input.threadId,
      queuedRunId: input.queuedRunId,
      targetRunId: input.targetRunId,
    }),
  );
});

export const cancelQueuedRun = Effect.fn('EnvironmentCommands.cancelQueuedRun')(function* (
  input: CancelQueuedRunInput,
) {
  return yield* dispatch({
    type: 'queued-run.cancel',
    commandId: yield* allocateCommandId(input),
    threadId: input.threadId,
    runId: input.runId,
  });
});

export const retryWorkspacePreparation = Effect.fn('EnvironmentCommands.retryWorkspacePreparation')(
  function* (input: RetryWorkspacePreparationInput) {
    return yield* dispatch({
      type: 'prepared-run.retry',
      commandId: yield* allocateCommandId(input),
      threadId: input.threadId,
      runId: input.runId,
    });
  },
);

export const editQueuedRun = Effect.fn('EnvironmentCommands.editQueuedRun')(function* (
  input: EditQueuedRunInput,
) {
  return yield* dispatch({
    type: 'queued-run.edit',
    commandId: yield* allocateCommandId(input),
    threadId: input.threadId,
    runId: input.runId,
    text: input.text,
    ...(input.modelSelection ? { modelSelection: input.modelSelection } : {}),
  });
});

/**
 * What a conversation's composer asks of its thread (`@consola/conversation-ui`'s
 * `ConversationComposer`), as data: a view that may not load this module (it reaches the socket
 * client) names the operation and its input by type alone, and the app that holds the connection
 * runs it with `composerCommand`, through `Conversation.command`. The composer names every
 * `commandId` itself, so a retry it offers (after the 60-second timeout, or a lost socket the
 * client gave up resending on) runs the same command again, never a second one.
 *
 * Besides a message, a stop and the answers to what a turn waits on, it lets the queue behind a
 * turn go (`resume-queue`: the queue a stop held, `queue.resume`, or with `runId` one run of it,
 * `queued-run.start`), sends a queued message into the turn under way (`send-queued-now`,
 * `queued-message.promote-to-steer`), removes one (`remove-queued-message`, `queued-run.cancel`)
 * and changes the thread's access mode (`set-runtime-mode`, `thread.runtime-mode.set`), which only the
 * desktop's machine host offers.
 */
export type ComposerCommand =
  | { readonly type: 'send-message'; readonly input: StartThreadTurnInput }
  | { readonly type: 'interrupt'; readonly input: InterruptThreadTurnInput }
  | { readonly type: 'answer-approval'; readonly input: RespondToThreadApprovalInput }
  | { readonly type: 'answer-questions'; readonly input: RespondToThreadUserInputInput }
  | { readonly type: 'resume-queue'; readonly input: ResumeThreadQueueInput }
  | { readonly type: 'send-queued-now'; readonly input: PromoteQueuedRunInput }
  | { readonly type: 'remove-queued-message'; readonly input: CancelQueuedRunInput }
  | { readonly type: 'set-runtime-mode'; readonly input: SetThreadRuntimeModeInput };

/** Runs the operation a composer's command names, with its input (`ComposerCommand`). */
export const composerCommand = Effect.fn('EnvironmentCommands.composerCommand')(function* (
  command: ComposerCommand,
) {
  switch (command.type) {
    case 'send-message':
      return yield* startThreadTurn(command.input);
    case 'interrupt':
      return yield* interruptThreadTurn(command.input);
    case 'answer-approval':
      return yield* respondToThreadApproval(command.input);
    case 'answer-questions':
      return yield* respondToThreadUserInput(command.input);
    case 'resume-queue':
      return yield* resumeThreadQueue(command.input);
    case 'send-queued-now':
      return yield* promoteQueuedRun(command.input);
    case 'remove-queued-message':
      return yield* cancelQueuedRun(command.input);
    case 'set-runtime-mode':
      return yield* setThreadRuntimeMode(command.input);
  }
});
