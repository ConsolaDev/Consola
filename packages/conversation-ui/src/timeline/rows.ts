/**
 * The rows a timeline draws, from the thread's projection as `conversation-client` keeps it
 * (`ConversationThreadState.stream.projection`, live or folded from a stored record): the
 * host's `visibleTurnItems`, in the order it committed them, one row per item.
 *
 * Kept out, as t3's timeline keeps them out (`session-logic.ts`,
 * `deriveTimelineEntriesFromVisibleTurnItems`, `threadDetail.ts`, and the wire's
 * `createOrchestrationV2TurnItemVisibility`): the items of a rolled-back run, a superseded
 * stop's result, a message still waiting in the queue, which the composer shows (42.29)
 * until its turn starts, (while the composer's usage-limit strip says the same thing) the
 * latest run's usage-limit rows (`withoutUsageLimitNoticeRows`), and (while the composer's
 * worktree setup card says the same) the line of a worktree being prepared for a run that has not
 * started (`hideWorktreeSetup`). Everything else is drawn, checkpoints included. What the list
 * draws of the rows (steps grouped, a finished turn folded, two or more adjacent MCP sign-in
 * notices as one) is `entries.ts`'.
 */
import type {
  OrchestrationV2ThreadProjection,
  OrchestrationV2TurnItem,
} from '@consola/conversation';
import { createOrchestrationV2TurnItemVisibility } from '@consola/conversation/orchestrationV2Timeline';
import {
  deriveUsageLimitNoticeRows,
  withoutUsageLimitNoticeRows,
} from '@consola/conversation-client/state/thread-execution';

import type { TurnItemRef } from '../items/itemSource.ts';
import { isWorktreePreparation } from '../items/worktreePreparation.ts';

export interface TimelineRow {
  /** Stable across updates: the thread the item came from and its id there. */
  readonly key: string;
  readonly item: OrchestrationV2TurnItem;
  /** Where the item is read whole from: the thread it came from and its id there. */
  readonly source: TurnItemRef;
}

export interface TimelineRowsOptions {
  /**
   * Leave out the latest run's usage-limit rows (the limit error, Claude's pause notices and the
   * provider's own limit message) while the composer's usage-limit strip is showing. They return
   * to history once another run starts or the strip goes away.
   */
  readonly hideUsageLimitNotice?: boolean | undefined;
  /**
   * Leave out the line of a worktree being prepared (`items/worktreePreparation.ts`) while its
   * run has not started, because the composer's setup card is showing and says the same. Once the
   * run starts the card goes and the line is the run's first.
   */
  readonly hideWorktreeSetup?: boolean | undefined;
}

export type McpSignInNoticeItem = Extract<OrchestrationV2TurnItem, { type: 'system_notice' }> & {
  readonly mcpSignIn: NonNullable<
    Extract<OrchestrationV2TurnItem, { type: 'system_notice' }>['mcpSignIn']
  >;
};

/**
 * A message item still waiting in the queue, which the timeline leaves out until its turn starts.
 * A message the person queues has no item until then (the composer lists it from its run,
 * `composer/facts.ts`); one re-queued after a restart keeps its item, as `queued_turn`.
 */
export const isQueuedMessage = (item: OrchestrationV2TurnItem): boolean =>
  item.type === 'user_message' && item.inputIntent === 'queued_turn' && item.status === 'pending';

export function isMcpSignInNotice(item: OrchestrationV2TurnItem): item is McpSignInNoticeItem {
  return item.type === 'system_notice' && item.mcpSignIn !== undefined;
}

export function timelineRows(
  projection: OrchestrationV2ThreadProjection | null,
  options?: TimelineRowsOptions,
): readonly TimelineRow[] {
  if (projection === null) return [];
  const rows =
    options?.hideUsageLimitNotice === true
      ? withoutUsageLimitNoticeRows(
          projection.visibleTurnItems,
          deriveUsageLimitNoticeRows(projection),
        )
      : projection.visibleTurnItems;
  const visible = createOrchestrationV2TurnItemVisibility({
    runs: projection.runs,
    attempts: projection.attempts,
    items: rows.map((row) => row.item),
  });
  const unstarted = new Set(
    options?.hideWorktreeSetup === true
      ? projection.runs.flatMap((run) => (run.startedAt === null ? [run.id] : []))
      : [],
  );
  const seen = new Set<string>();
  const drawn: TimelineRow[] = [];
  for (const row of rows) {
    if (!visible(row.item) || isQueuedMessage(row.item)) continue;
    if (
      unstarted.size > 0 &&
      row.item.runId !== null &&
      unstarted.has(row.item.runId) &&
      isWorktreePreparation(row.item)
    ) {
      continue;
    }
    const key = `${row.sourceThreadId}/${row.sourceItemId}`;
    // A key twice would draw one row over the other; the first committed wins.
    if (seen.has(key)) continue;
    seen.add(key);
    drawn.push({
      key,
      item: row.item,
      source: { threadId: row.sourceThreadId, itemId: row.sourceItemId },
    });
  }
  return drawn;
}
