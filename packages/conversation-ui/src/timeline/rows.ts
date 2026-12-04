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
 * started (`hideWorktreeSetup`). Everything else is drawn, checkpoints included, with two or more
 * adjacent MCP sign-in notices collapsed into one expandable row (`groupTimelineRows`).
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

import { isWorktreePreparation } from '../items/worktreePreparation.ts';

export interface TimelineRow {
  /** Stable across updates: the thread the item came from and its id there. */
  readonly key: string;
  readonly item: OrchestrationV2TurnItem;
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

export type TimelineEntry =
  | { readonly kind: 'item'; readonly key: string; readonly item: OrchestrationV2TurnItem }
  | {
      readonly kind: 'mcp_sign_in_group';
      readonly key: string;
      readonly items: readonly McpSignInNoticeItem[];
    };

/**
 * A message item still waiting in the queue, which the timeline leaves out until its turn starts.
 * A message the person queues has no item until then (the composer lists it from its run,
 * `composer/facts.ts`); one re-queued after a restart keeps its item, as `queued_turn`.
 */
export const isQueuedMessage = (item: OrchestrationV2TurnItem): boolean =>
  item.type === 'user_message' && item.inputIntent === 'queued_turn' && item.status === 'pending';

function isMcpSignInNotice(item: OrchestrationV2TurnItem): item is McpSignInNoticeItem {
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
    drawn.push({ key, item: row.item });
  }
  return drawn;
}

/**
 * Collapses two or more adjacent MCP sign-in notices from the same run into one expandable row
 * (matching t3code #40785). A single sign-in notice stays an ordinary item row.
 */
export function groupTimelineRows(rows: readonly TimelineRow[]): readonly TimelineEntry[] {
  const entries: TimelineEntry[] = [];
  let index = 0;
  while (index < rows.length) {
    const first = rows[index];
    if (first === undefined) break;
    if (!isMcpSignInNotice(first.item)) {
      entries.push({ kind: 'item', key: first.key, item: first.item });
      index += 1;
      continue;
    }
    const items: McpSignInNoticeItem[] = [first.item];
    let next = index + 1;
    while (next < rows.length) {
      const candidate = rows[next];
      if (
        candidate === undefined ||
        !isMcpSignInNotice(candidate.item) ||
        candidate.item.runId !== first.item.runId
      ) {
        break;
      }
      items.push(candidate.item);
      next += 1;
    }
    if (items.length === 1) {
      entries.push({ kind: 'item', key: first.key, item: first.item });
    } else {
      entries.push({ kind: 'mcp_sign_in_group', key: first.key, items });
    }
    index = next;
  }
  return entries;
}
