import { isOrchestrationV2WorkActive } from '@consola/conversation';
import type { OrchestrationV2ThreadProjection } from '@consola/conversation';
import {
  latestExecutedRun,
  latestUnheldRun,
} from '@consola/conversation/orchestrationV2ThreadError';
import * as DateTime from 'effect/DateTime';

/**
 * What main's follower keeps of a thread (42.38, CON-206): only what its facts read
 * (`readConversation`), so a conversation followed for days holds a few entities rather than
 * every turn's every item. Main follows every conversation open on the machine host for as long
 * as Consola runs, and a window's whole projection, kept that long, grows without bound.
 *
 * `followThread` applies the next item to what this kept (its `retain`). The reducer upserts each
 * entity whole, so an entity dropped here comes back with its next update; what must stay is
 * every entity a fact reads before its next update arrives:
 *
 * - **Runs:** the first (its message names the session), the latest few by ordinal, every run
 *   not settled, the latest run that ran and the latest one not held (a stop, a failure, a wake
 *   turn owed, background work), and the run of every item kept, so its visibility reads the same.
 * - **Items:** every item still at work (a background subagent or command, a streaming tool) or
 *   waiting for an answer, and of a kept run its errors (a stop's cause), subagents (a wake turn
 *   owed) and interrupts (what shows); the timeline's rows of the same.
 * - **Requests:** those pending, those a kept item asks, and the last one answered.
 * - **Messages:** the first run's, and the person's latest (their latest act).
 * - **Provider sessions:** each instance's last (a failed run's error). **Provider threads:** the
 *   active one, and any holding background work.
 * - Nothing of nodes, subagents, provider turns, plans, checkpoints and handoffs: no fact reads
 *   them. The thread itself (its title) stays whole.
 *
 * `retainForFacts.test.ts` holds that facts read the same of what this keeps as of the whole
 * thread, and that what it keeps stays bounded however long the thread grows.
 */

type Projection = OrchestrationV2ThreadProjection;
type Run = Projection['runs'][number];
type Item = Projection['turnItems'][number] | Projection['visibleTurnItems'][number]['item'];
type Message = Projection['messages'][number];
type Request = Projection['runtimeRequests'][number];

/** A request item that still waits for its answer. */
export const WAITING_ITEM: ReadonlySet<string> = new Set(['pending', 'waiting', 'running']);
/** Where a message the person sends from a composer comes from. */
const PERSON_SOURCES: ReadonlySet<string> = new Set(['web', 'mobile']);
/** How many of the latest runs, by ordinal, are kept. */
const LATEST_RUNS = 5;
/** What a kept run's ended items are kept for: a stop's cause, a wake turn owed, what shows. */
const RUN_ITEM_TYPES: ReadonlySet<string> = new Set([
  'error',
  'subagent',
  'run_interrupt_request',
  'run_interrupt_result',
]);
/** A run that has ended, whatever its end. */
const SETTLED_RUN: ReadonlySet<string> = new Set([
  'cancelled',
  'completed',
  'failed',
  'interrupted',
  'rolled_back',
]);

/** A message the person sent from a composer: never an MCP app's, an agent's or a notification. */
export function isPersonMessage(message: Message): boolean {
  return (
    message.role === 'user' &&
    message.createdBy === 'user' &&
    PERSON_SOURCES.has(message.creationSource) &&
    message.context?.app === undefined &&
    message.notification === undefined
  );
}

/** An approval or a question still waiting for its answer. */
export function waitsForAnswer(item: Item): boolean {
  return (
    (item.type === 'approval_request' || item.type === 'user_input_request') &&
    WAITING_ITEM.has(item.status)
  );
}

/** Whether an item is at work now, or waits for an answer: kept whatever its run. */
const liveItem = (item: Item) => isOrchestrationV2WorkActive(item.status) || waitsForAnswer(item);

/** The one of `entries` that `at` puts last, or undefined. */
function latestBy<A>(entries: ReadonlyArray<A>, at: (entry: A) => number | null): A | undefined {
  let latest: A | undefined;
  let latestAt = Number.NEGATIVE_INFINITY;
  for (const entry of entries) {
    const when = at(entry);
    if (when !== null && when >= latestAt) {
      latest = entry;
      latestAt = when;
    }
  }
  return latest;
}

const millis = (at: DateTime.Utc | null) => (at === null ? null : DateTime.toEpochMillis(at));

/** What main's follower keeps of `projection`: what its facts read, and nothing more. Pure. */
export function retainForFacts(projection: Projection): Projection {
  const byOrdinal = [...projection.runs].sort((a, b) => a.ordinal - b.ordinal);
  const first: Run | undefined = byOrdinal[0];

  const runs = new Set<string>();
  if (first !== undefined) runs.add(first.id);
  for (const run of byOrdinal.slice(-LATEST_RUNS)) runs.add(run.id);
  for (const run of projection.runs) if (!SETTLED_RUN.has(run.status)) runs.add(run.id);
  for (const run of [latestExecutedRun(projection.runs), latestUnheldRun(projection.runs)]) {
    if (run !== null) runs.add(run.id);
  }
  // A live item's run stays, so its visibility, which its run decides, reads the same.
  for (const item of projection.turnItems) {
    if (liveItem(item) && item.runId !== null) runs.add(item.runId);
  }
  for (const { item } of projection.visibleTurnItems) {
    if (liveItem(item) && item.runId !== null) runs.add(item.runId);
  }

  const keepItem = (item: Item) =>
    liveItem(item) || (item.runId !== null && runs.has(item.runId) && RUN_ITEM_TYPES.has(item.type));
  const turnItems = projection.turnItems.filter(keepItem);
  const visibleTurnItems = projection.visibleTurnItems.filter((row) => keepItem(row.item));

  const asked = new Set<string>();
  for (const item of [...turnItems, ...visibleTurnItems.map((row) => row.item)]) {
    if (item.type === 'approval_request' || item.type === 'user_input_request') {
      asked.add(item.requestId);
    }
  }
  const lastAnswered = latestBy(projection.runtimeRequests, (request: Request) =>
    request.status === 'resolved' ? millis(request.resolvedAt) : null,
  );
  const lastPersonMessage = latestBy(projection.messages, (message) =>
    isPersonMessage(message) ? millis(message.createdAt) : null,
  );

  const lastSessionOf = new Map<string, Projection['providerSessions'][number]>();
  for (const session of projection.providerSessions) {
    lastSessionOf.set(session.providerInstanceId, session);
  }
  const lastSessions = new Set(lastSessionOf.values());

  return {
    ...projection,
    runs: projection.runs.filter((run) => runs.has(run.id)),
    attempts: projection.attempts.filter((attempt) => runs.has(attempt.runId)),
    turnItems,
    visibleTurnItems,
    runtimeRequests: projection.runtimeRequests.filter(
      (request) => request.status === 'pending' || asked.has(request.id) || request === lastAnswered,
    ),
    messages: projection.messages.filter(
      (message) => message.id === first?.userMessageId || message === lastPersonMessage,
    ),
    providerSessions: projection.providerSessions.filter((session) => lastSessions.has(session)),
    providerThreads: projection.providerThreads.filter(
      (thread) =>
        thread.id === projection.thread.activeProviderThreadId ||
        (thread.pendingBackgroundTasks?.length ?? 0) > 0,
    ),
    nodes: [],
    subagents: [],
    providerTurns: [],
    plans: [],
    checkpointScopes: [],
    checkpoints: [],
    contextHandoffs: [],
    contextTransfers: [],
  };
}
