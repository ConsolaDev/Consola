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
 * client follows (`state/thread.ts`) rather than asking for one. Left behind with t3's sidebar and
 * projects: creating, launching, archiving, settling, pinning, snoozing and visiting threads,
 * their metadata, side chats, forks and merges, guest shares, and uploading attachments (the host
 * stores no asset), with what they reached of `contracts` and `shared`.
 */
import { msg } from "../i18n.ts";
import { translatableMessage } from "../errors/translatable.ts";
import {
  CheckpointId,
  CheckpointScopeId,
  CommandId,
  ORCHESTRATION_V2_WS_METHODS,
  OrchestrationV2CheckpointUnavailableError,
  type ChatAttachment,
  type MessageId,
  type ModelSelection,
  type NodeId,
  type OrchestrationV2Command,
  type OrchestrationV2CreationSource,
  type OrchestrationV2ThreadProjection,
  type PlanId,
  type ProviderApprovalDecision,
  type ProviderInteractionMode,
  type ProviderUserInputAnswers,
  type RunId,
  type RuntimeMode,
  type RuntimeRequestId,
  type ThreadId,
} from "@consola/conversation";
import { derivePendingBackgroundWork } from "../shared/orchestrationV2PendingBackgroundWork.ts";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";

import * as EnvironmentSupervisor from "../connection/supervisor.ts";
import { EnvironmentRpcUnavailableError, isRpcClientError, request } from "../rpc/client.ts";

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
    readonly role: "user";
    readonly text: string;
    /** Attachments the host already stores; this client uploads none. */
    readonly attachments: ReadonlyArray<ChatAttachment>;
    readonly context?: import("@consola/conversation").OrchestrationMessageContext;
    readonly idleCompaction?: import("@consola/conversation").OrchestrationV2IdleCompaction;
  };
  readonly modelSelection?: ModelSelection;
  readonly titleSeed?: string;
  readonly sourceProposedPlan?: { readonly threadId: ThreadId; readonly planId: PlanId };
  readonly dispatchMode?: "auto" | "queue" | "steer" | "restart" | "start";
  /** Start a new provider session; needs the server's `freshContext` capability. */
  readonly freshContext?: boolean;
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
  readonly attachmentsByQuestionId?: import("@consola/conversation").UserInputAttachments;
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

export interface EditQueuedRunInput extends ThreadCommandInput {
  readonly modelSelection?: ModelSelection;
  readonly runId: RunId;
  readonly text: string;
}

const allocateCommandId = Effect.fn("EnvironmentCommands.allocateCommandId")(function* (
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
const MESSAGE_DISPATCH_TIMEOUT = "60 seconds";

/**
 * Runs `attempt`, and runs it again, as it was, on the next session when the socket it went out
 * on was lost before the host answered: the same command, so the same `commandId`. It stops once
 * the supervisor stops trying (available or blocked) or after `MAX_LOST_TRANSPORT_RESENDS`.
 */
export const resendAfterSocketLoss = Effect.fn("EnvironmentCommands.resendAfterSocketLoss")(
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
          (reason) => reason._tag === "Fail" && isRpcClientError(reason.error),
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
          Stream.filter((state) => state.phase === "available" || state.phase === "blocked"),
          Stream.runHead,
          Effect.as(Option.none()),
        ),
      );
      if (Option.isNone(replacement)) return yield* exit;
    }
  },
);

const dispatchMessage = Effect.fn("EnvironmentCommands.dispatchMessage")(function* (
  command: Extract<OrchestrationV2Command, { type: "message.dispatch" }>,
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
              msg("{host} did not confirm the message within 60 seconds.", {
                host: supervisor.target.label,
              }),
            ),
          }),
        ),
    }),
  );
  return yield* resend ? resendAfterSocketLoss(attempt) : attempt;
});

export const setThreadRuntimeMode = Effect.fn("EnvironmentCommands.setThreadRuntimeMode")(
  function* (input: SetThreadRuntimeModeInput) {
    return yield* dispatch({
      type: "thread.runtime-mode.set",
      commandId: yield* allocateCommandId(input),
      threadId: input.threadId,
      runtimeMode: input.runtimeMode,
    });
  },
);

export const setThreadInteractionMode = Effect.fn("EnvironmentCommands.setThreadInteractionMode")(
  function* (input: SetThreadInteractionModeInput) {
    return yield* dispatch({
      type: "thread.interaction-mode.set",
      commandId: yield* allocateCommandId(input),
      threadId: input.threadId,
      interactionMode: input.interactionMode,
    });
  },
);

const MANUAL_CONTINUATION_FALLBACK_TEXT = "Continue where you left off.";

/** Sends the person's message to the thread, resent by its `commandId` after a lost socket. */
export const startThreadTurn = Effect.fn("EnvironmentCommands.startThreadTurn")(function* (
  input: StartThreadTurnInput,
) {
  const commandId = yield* allocateCommandId(input);
  const attachments = input.message.attachments;
  const context = input.message.context;
  const resend = input.resendAfterSocketLoss ?? true;

  const requestedMode = input.dispatchMode ?? "auto";
  if (requestedMode === "start") {
    return yield* dispatchMessage(
      {
        type: "message.dispatch",
        commandId,
        createdBy: "user",
        creationSource: input.creationSource ?? "web",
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
        dispatchMode: { type: "start_immediately" },
      },
      resend,
    );
  }

  const dispatchMode =
    requestedMode === "queue"
      ? ({ type: "queue_after_active" } as const)
      : ({ type: "start_immediately" } as const);
  return yield* dispatchMessage(
    {
      type: "message.dispatch",
      commandId,
      createdBy: "user",
      creationSource: input.creationSource ?? "web",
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
      ...(requestedMode !== "queue" ? { deliveryIntent: requestedMode } : {}),
      dispatchMode,
    },
    resend,
  );
});

/**
 * Stops the thread's work: the run named, else the one in flight in `projection`, else the run
 * whose background work is still pending; a subagent's task through its parent's run.
 */
export const interruptThreadTurn = Effect.fn("EnvironmentCommands.interruptThreadTurn")(function* (
  input: InterruptThreadTurnInput,
) {
  const projection = input.projection;
  if (input.subagentId !== undefined) {
    const subagent = projection.subagents.find((agent) => agent.id === input.subagentId);
    if (subagent?.runId == null) return { sequence: 0 };
    return yield* dispatch({
      type: "subagent.stop",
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
        run.status === "preparing" ||
        run.status === "starting" ||
        run.status === "running" ||
        run.status === "waiting",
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
    type: "run.interrupt",
    commandId: yield* allocateCommandId(input),
    threadId: input.threadId,
    runId,
    holdQueue: true,
  });
});

export const respondToThreadApproval = Effect.fn("EnvironmentCommands.respondToThreadApproval")(
  function* (input: RespondToThreadApprovalInput) {
    return yield* dispatch({
      type: "runtime-request.respond",
      commandId: yield* allocateCommandId(input),
      threadId: input.threadId,
      requestId: input.requestId,
      decision: input.decision,
      ...(input.feedback === undefined ? {} : { feedback: input.feedback }),
    });
  },
);

export const respondToThreadUserInput = Effect.fn("EnvironmentCommands.respondToThreadUserInput")(
  function* (input: RespondToThreadUserInputInput) {
    return yield* dispatch({
      type: "runtime-request.respond",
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

export const dismissThreadUserInput = Effect.fn("EnvironmentCommands.dismissThreadUserInput")(
  function* (input: DismissThreadUserInputInput) {
    return yield* dispatch({
      type: "thread.user-input.dismiss",
      commandId: yield* allocateCommandId(input),
      threadId: input.threadId,
      requestId: input.requestId,
    });
  },
);

/** Rolls the thread back to a checkpoint of `projection`, refused when it cannot be restored. */
export const revertThreadCheckpoint = Effect.fn("EnvironmentCommands.revertThreadCheckpoint")(
  function* (input: RevertThreadCheckpointInput) {
    const checkpoint = input.projection.checkpoints.find(
      (candidate) => candidate.id === input.checkpointId && candidate.scopeId === input.scopeId,
    );
    if (
      checkpoint === undefined ||
      // Missing or failed snapshots support conversation rewind only.
      (checkpoint.status !== "ready" &&
        !(input.restoreFiles === false && checkpoint.status !== "stale"))
    ) {
      return yield* new OrchestrationV2CheckpointUnavailableError({
        threadId: input.threadId,
        target: `checkpoint ${input.checkpointId}`,
      });
    }
    return yield* dispatch({
      type: "checkpoint.rollback",
      ...(input.restoreFiles === undefined ? {} : { restoreFiles: input.restoreFiles }),
      commandId: yield* allocateCommandId(input),
      threadId: input.threadId,
      scopeId: CheckpointScopeId.make(input.scopeId),
      checkpointId: CheckpointId.make(input.checkpointId),
    });
  },
);

/** Detaches every provider session of `projection`. */
export const stopThreadSession = Effect.fn("EnvironmentCommands.stopThreadSession")(function* (
  input: StopThreadSessionInput,
) {
  const commandId = yield* allocateCommandId(input);
  let result = { sequence: 0 };
  for (const session of input.projection.providerSessions) {
    result = yield* dispatch({
      type: "provider-session.detach",
      commandId: CommandId.make(`${commandId}:detach:${session.id}`),
      threadId: input.threadId,
      providerSessionId: session.id,
      reason: "client-requested",
    });
  }
  return result;
});

export const resumeThreadQueue = Effect.fn("EnvironmentCommands.resumeThreadQueue")(function* (
  input: ResumeThreadQueueInput,
) {
  return yield* resendAfterSocketLoss(
    dispatch({
      ...(input.runId === undefined
        ? { type: "queue.resume" as const }
        : { type: "queued-run.start" as const, runId: input.runId }),
      commandId: yield* allocateCommandId(input),
      threadId: input.threadId,
    }),
  );
});

export const promoteQueuedRun = Effect.fn("EnvironmentCommands.promoteQueuedRun")(function* (
  input: PromoteQueuedRunInput,
) {
  return yield* resendAfterSocketLoss(
    dispatch({
      type: "queued-message.promote-to-steer",
      commandId: yield* allocateCommandId(input),
      threadId: input.threadId,
      queuedRunId: input.queuedRunId,
      targetRunId: input.targetRunId,
    }),
  );
});

export const cancelQueuedRun = Effect.fn("EnvironmentCommands.cancelQueuedRun")(function* (
  input: CancelQueuedRunInput,
) {
  return yield* dispatch({
    type: "queued-run.cancel",
    commandId: yield* allocateCommandId(input),
    threadId: input.threadId,
    runId: input.runId,
  });
});

export const retryWorkspacePreparation = Effect.fn("EnvironmentCommands.retryWorkspacePreparation")(
  function* (input: RetryWorkspacePreparationInput) {
    return yield* dispatch({
      type: "prepared-run.retry",
      commandId: yield* allocateCommandId(input),
      threadId: input.threadId,
      runId: input.runId,
    });
  },
);

export const editQueuedRun = Effect.fn("EnvironmentCommands.editQueuedRun")(function* (
  input: EditQueuedRunInput,
) {
  return yield* dispatch({
    type: "queued-run.edit",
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
 * `queued-run.start`) and removes a queued message (`remove-queued-message`, `queued-run.cancel`).
 */
export type ComposerCommand =
  | { readonly type: "send-message"; readonly input: StartThreadTurnInput }
  | { readonly type: "interrupt"; readonly input: InterruptThreadTurnInput }
  | { readonly type: "answer-approval"; readonly input: RespondToThreadApprovalInput }
  | { readonly type: "answer-questions"; readonly input: RespondToThreadUserInputInput }
  | { readonly type: "resume-queue"; readonly input: ResumeThreadQueueInput }
  | { readonly type: "remove-queued-message"; readonly input: CancelQueuedRunInput };

/** Runs the operation a composer's command names, with its input (`ComposerCommand`). */
export const composerCommand = Effect.fn("EnvironmentCommands.composerCommand")(function* (
  command: ComposerCommand,
) {
  switch (command.type) {
    case "send-message":
      return yield* startThreadTurn(command.input);
    case "interrupt":
      return yield* interruptThreadTurn(command.input);
    case "answer-approval":
      return yield* respondToThreadApproval(command.input);
    case "answer-questions":
      return yield* respondToThreadUserInput(command.input);
    case "resume-queue":
      return yield* resumeThreadQueue(command.input);
    case "remove-queued-message":
      return yield* cancelQueuedRun(command.input);
  }
});
