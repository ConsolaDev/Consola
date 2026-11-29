/**
 * The rows a timeline draws, from the thread's projection as `conversation-client` keeps it
 * (`ConversationThreadState.stream.projection`, live or folded from a stored record): the
 * host's `visibleTurnItems`, in the order it committed them, one row per item.
 *
 * Kept out, as t3's timeline keeps them out (`session-logic.ts`,
 * `deriveTimelineEntriesFromVisibleTurnItems`, and the wire's
 * `createOrchestrationV2TurnItemVisibility`): the items of a rolled-back run, a superseded
 * stop's result, and a message still waiting in the queue, which the composer shows (42.29)
 * until its turn starts. Everything else is drawn, checkpoints included.
 */
import type {
  OrchestrationV2ThreadProjection,
  OrchestrationV2TurnItem,
} from '@consola/conversation';
import { createOrchestrationV2TurnItemVisibility } from '@consola/conversation/orchestrationV2Timeline';

export interface TimelineRow {
  /** Stable across updates: the thread the item came from and its id there. */
  readonly key: string;
  readonly item: OrchestrationV2TurnItem;
}

/**
 * A message item still waiting in the queue, which the timeline leaves out until its turn starts.
 * A message the person queues has no item until then (the composer lists it from its run,
 * `composer/facts.ts`); one re-queued after a restart keeps its item, as `queued_turn`.
 */
export const isQueuedMessage = (item: OrchestrationV2TurnItem): boolean =>
  item.type === 'user_message' && item.inputIntent === 'queued_turn' && item.status === 'pending';

export function timelineRows(
  projection: OrchestrationV2ThreadProjection | null,
): readonly TimelineRow[] {
  if (projection === null) return [];
  const rows = projection.visibleTurnItems;
  const visible = createOrchestrationV2TurnItemVisibility({
    runs: projection.runs,
    attempts: projection.attempts,
    items: rows.map((row) => row.item),
  });
  const seen = new Set<string>();
  const drawn: TimelineRow[] = [];
  for (const row of rows) {
    if (!visible(row.item) || isQueuedMessage(row.item)) continue;
    const key = `${row.sourceThreadId}/${row.sourceItemId}`;
    // A key twice would draw one row over the other; the first committed wins.
    if (seen.has(key)) continue;
    seen.add(key);
    drawn.push({ key, item: row.item });
  }
  return drawn;
}
