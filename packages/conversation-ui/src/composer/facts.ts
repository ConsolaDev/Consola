/**
 * What the composer reads from the thread's projection (`ConversationThreadState.stream.projection`):
 * whether a turn runs (so a message queues and Stop is offered), the messages waiting in the queue
 * (queued runs and their messages, which the timeline does not draw until their turn starts), and
 * what a turn waits on the person for: an approval, or an agent's questions. The timeline draws
 * those as read only; answering them is the composer's.
 */
import type {
  MessageId,
  OrchestrationV2RuntimeRequest,
  OrchestrationV2ThreadProjection,
  ProviderApprovalDecision,
  RunId,
} from '@consola/conversation';
import { createOrchestrationV2TurnItemVisibility } from '@consola/conversation/orchestrationV2Timeline';

import { deriveThreadQueueSteering } from '@consola/conversation-client/state/thread-queue';
import type { QueuedSendNow } from '@consola/conversation-client/state/thread-queue';

import type { ItemOf } from '../items/messages.tsx';

/**
 * How a pending request is answered. Both answerable kinds go through the host the same way
 * (`runtime-request.respond`); they differ in what the orchestrator does with the answer.
 */
export type Answerable =
  /** The provider waits for the answer: every answer it offers is taken. */
  | { readonly by: 'live' }
  /**
   * The provider stopped waiting (an asynchronous question, such as Codex's, or any request still
   * pending when the host restarted, which recovery turns into this), so the orchestrator sends
   * the answer on as the person's next message. A question takes any answer; an approval only a
   * refusal (`MESSAGE_APPROVAL_DECISIONS`), since nothing is left to approve.
   */
  | { readonly by: 'message' }
  /** Not at all: the provider cannot take an answer any more, for `reason`. */
  | { readonly by: 'nobody'; readonly reason: string };

/** The answers an approval the provider no longer waits on takes (t3's orchestrator's rule). */
export const MESSAGE_APPROVAL_DECISIONS: ReadonlySet<ProviderApprovalDecision> = new Set([
  'decline',
  'cancel',
]);

export type PendingRequest =
  | {
      readonly kind: 'approval';
      readonly item: ItemOf<'approval_request'>;
      readonly answerable: Answerable;
    }
  | {
      readonly kind: 'questions';
      readonly item: ItemOf<'user_input_request'>;
      readonly answerable: Answerable;
    };

/** A message the person queued behind a turn, as the host holds it: a queued run and its message. */
export interface QueuedMessage {
  /** The queued run that carries it: what Remove names (`queued-run.cancel`). */
  readonly runId: RunId;
  readonly messageId: MessageId;
  /** As the person wrote it, drawn as text. */
  readonly text: string;
  /** A stop held it (`queueHeld`). */
  readonly held: boolean;
  /**
   * It is a message a person sent (by an id of the client's), not one the host dispatched itself
   * (`HOST_MESSAGE_PREFIX`: an agent run's report of an agent it dispatched, or a follow-up it
   * fenced), which the host refuses to remove or start (its `decideQueuedRun`).
   */
  readonly own: boolean;
  /** What Send now does with it, or null where it is not offered (never on the host's own). */
  readonly sendNow: QueuedSendNow;
}

/**
 * The prefix of every message id the host dispatches itself (`@consola/host`'s `HOST_ID_PREFIX`,
 * which `facts.test.ts` holds this to). A client's ids are UUIDs (`ids.ts`), so none takes it.
 */
export const HOST_MESSAGE_PREFIX = 'consola-host:';

/**
 * The host's words for a message into a turn that takes no more (its `TURN_TAKES_NO_MESSAGE`,
 * which `facts.test.ts` holds this to): the host did not take it.
 */
export const TURN_TAKES_NO_MESSAGE = 'The turn is ending, so it can take no more messages.';

/** What a queued message reads as when the projection does not hold its message. */
export const QUEUED_WITHOUT_TEXT = 'A queued message';

export interface ComposerFacts {
  /** A turn is under way (preparing, starting, running, or waiting on the person). */
  readonly running: boolean;
  /** The run whose turn is under way: what Send now names. */
  readonly activeRunId: RunId | null;
  /** A message being written may join the turn under way (⌘Enter); else it queues. */
  readonly canSteer: boolean;
  /** The person's messages waiting for the running turn to end, in the order they will run. */
  readonly queued: readonly QueuedMessage[];
  /**
   * The queue is held: a stop holds it (`interruptThreadTurn`), and the orchestrator lets it go
   * with the person's next message, which runs after it, or when the person runs it now
   * (`queue.resume`).
   */
  readonly queueHeld: boolean;
  /** What the thread waits on the person for, oldest first, one entry per request. */
  readonly requests: readonly PendingRequest[];
  /** The thread has no turn yet: its first message seeds its title, as t3's chat sends it. */
  readonly firstMessage: boolean;
}

const NO_FACTS: ComposerFacts = {
  running: false,
  activeRunId: null,
  canSteer: false,
  queued: [],
  queueHeld: false,
  requests: [],
  firstMessage: false,
};

const ACTIVE_RUN = new Set(['preparing', 'starting', 'running', 'waiting']);
const WAITING_ITEM = new Set(['pending', 'waiting', 'running']);

/**
 * The person's queued messages, in the order they will run, as t3's chat lists them
 * (`getUserQueuedThreadRuns`, ordered by queue position): every queued run but one carrying a
 * subagent's report or a provider's notification, which waits in the queue too but is not the
 * person's message. A queued message has no turn item until its turn starts: it is a run and a
 * message.
 */
function queuedRuns(
  projection: OrchestrationV2ThreadProjection,
): Array<OrchestrationV2ThreadProjection['runs'][number]> {
  const messages = new Map(projection.messages.map((message) => [message.id, message]));
  return projection.runs
    .filter((run) => {
      if (run.status !== 'queued') return false;
      const message = messages.get(run.userMessageId);
      return message?.delegatedCompletion === undefined && message?.notification === undefined;
    })
    .sort(
      (left, right) =>
        (left.queuePosition ?? left.ordinal) - (right.queuePosition ?? right.ordinal) ||
        left.ordinal - right.ordinal,
    );
}

const answerableBy = (request: OrchestrationV2RuntimeRequest | undefined): Answerable => {
  // A request the projection does not list yet is the provider's live one.
  if (request === undefined) return { by: 'live' };
  const capability = request.responseCapability;
  if (capability.type === 'live') return { by: 'live' };
  if (capability.type === 'message') return { by: 'message' };
  return { by: 'nobody', reason: capability.reason };
};

export function composerFacts(projection: OrchestrationV2ThreadProjection | null): ComposerFacts {
  if (projection === null) return NO_FACTS;
  const items = projection.visibleTurnItems.map((row) => row.item);
  const visible = createOrchestrationV2TurnItemVisibility({
    runs: projection.runs,
    attempts: projection.attempts,
    items,
  });
  const requestsById = new Map(projection.runtimeRequests.map((request) => [request.id, request]));
  const requests: PendingRequest[] = [];
  const seen = new Set<string>();
  /** Whether a request item still waits for its answer, counted once per request. */
  const stillAsked = (item: ItemOf<'approval_request'> | ItemOf<'user_input_request'>) => {
    if (!WAITING_ITEM.has(item.status) || seen.has(item.requestId)) return false;
    const request = requestsById.get(item.requestId);
    if (request !== undefined && request.status !== 'pending') return false;
    seen.add(item.requestId);
    return true;
  };
  for (const item of items) {
    if (!visible(item)) continue;
    if (item.type === 'approval_request' && stillAsked(item)) {
      requests.push({
        kind: 'approval',
        item,
        answerable: answerableBy(requestsById.get(item.requestId)),
      });
    }
    if (
      item.type === 'user_input_request' &&
      item.questionAnswer === undefined &&
      stillAsked(item)
    ) {
      requests.push({
        kind: 'questions',
        item,
        answerable:
          item.responseMode === 'message'
            ? { by: 'message' }
            : answerableBy(requestsById.get(item.requestId)),
      });
    }
  }
  const inOrder = queuedRuns(projection);
  const steering = deriveThreadQueueSteering(projection, {
    waitsOnPerson: requests.some((request) => request.answerable.by === 'live'),
    queuedInOrder: inOrder,
  });
  const messages = new Map(projection.messages.map((message) => [message.id, message]));
  const queued = inOrder.map((run): QueuedMessage => {
    const own = !run.userMessageId.startsWith(HOST_MESSAGE_PREFIX);
    return {
      runId: run.id,
      messageId: run.userMessageId,
      text: messages.get(run.userMessageId)?.text ?? QUEUED_WITHOUT_TEXT,
      held: run.queueHeld === true,
      own,
      sendNow: own ? (steering.sendNow.get(run.id) ?? null) : null,
    };
  });
  return {
    running: projection.runs.some((run) => ACTIVE_RUN.has(run.status)),
    activeRunId: steering.activeRunId,
    canSteer: steering.canSteer,
    queued,
    queueHeld: queued.some((message) => message.held),
    requests,
    firstMessage: projection.runs.length === 0,
  };
}
