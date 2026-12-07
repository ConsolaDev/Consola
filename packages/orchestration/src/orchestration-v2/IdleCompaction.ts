import {
  COMPACTION_SUGGESTION_MIN_TOKENS,
  isCompactionCommandMessage,
  isListedThreadLineage,
} from '@consola/conversation';
import type { OrchestrationV2Run, RunId } from '@consola/conversation';
import * as DateTime from 'effect/DateTime';

import { derivePendingBackgroundWork } from '../shared/orchestrationV2PendingBackgroundWork.ts';
import type { ProjectionRecords } from './ProjectionStore.ts';

const LEAD_MS = 2 * 60_000;

/** What `idleCompactionWindow` reads of a thread. */
export type IdleCompactionRecords = ProjectionRecords<
  | 'runs'
  | 'messages'
  | 'providerThreads'
  | 'providerTurns'
  | 'runtimeRequests'
  | 'turnItems'
  | 'contextTransfers'
>;

/** When an idle thread compacts: from `startMs`, 2 minutes before its cache expires at `endMs`. */
export interface IdleCompactionWindow {
  readonly runId: RunId;
  readonly startMs: number;
  readonly endMs: number;
}

/** The thread's highest-ordinal run, skipping a queued message cancelled before it started. */
export const latestRun = (runs: readonly OrchestrationV2Run[]): OrchestrationV2Run | undefined =>
  runs
    .filter((run) => run.status !== 'cancelled' || run.startedAt !== null)
    .reduce<OrchestrationV2Run | undefined>(
      (latest, run) => (latest === undefined || run.ordinal > latest.ordinal ? run : latest),
      undefined,
    );

/**
 * When an idle Claude thread should compact, or null when it should not. The window ends when the
 * prompt cache of Claude's last request expires (1h on subscriptions, 5m on API keys); compacting
 * after that pays a full uncached read.
 */
export function idleCompactionWindow(
  {
    thread,
    runs,
    messages,
    providerThreads,
    providerTurns,
    runtimeRequests,
    turnItems,
    contextTransfers,
  }: IdleCompactionRecords,
  nowMs: number,
): IdleCompactionWindow | null {
  if (thread.deletedAt !== null || thread.archivedAt !== null) return null;
  if (thread.settledAt !== null || thread.settledOverride === 'settled') return null;
  if (thread.snoozedUntil != null && DateTime.toEpochMillis(thread.snoozedUntil) > nowMs) {
    return null;
  }
  if (!isListedThreadLineage(thread.lineage)) return null;
  const run = latestRun(runs);
  if (run?.status !== 'completed' || run.completedAt === null) return null;
  const message = messages.find((candidate) => candidate.id === run.userMessageId);
  if (message === undefined || isCompactionCommandMessage(message)) return null;
  if (
    runtimeRequests.some((request) => request.status === 'pending') ||
    contextTransfers.some(
      (transfer) =>
        transfer.type === 'merge_back' &&
        transfer.targetThreadId === thread.id &&
        transfer.status === 'pending',
    ) ||
    derivePendingBackgroundWork({
      latestRun: run,
      runs,
      providerThreads,
      turnItems,
      activeProviderThreadId: thread.activeProviderThreadId,
    }).length > 0
  ) {
    return null;
  }
  const providerThread = providerThreads.find(
    (candidate) => candidate.id === thread.activeProviderThreadId,
  );
  if (
    providerThread?.driver !== 'claudeAgent' ||
    providerThread.id !== run.providerThreadId ||
    providerThread.providerInstanceId !== thread.providerInstanceId ||
    run.providerInstanceId !== thread.providerInstanceId
  ) {
    return null;
  }
  const usage = providerTurns
    .filter((turn) => turn.providerThreadId === providerThread.id)
    .flatMap((turn) => (turn.tokenUsage === undefined ? [] : [turn.tokenUsage]))
    .toSorted((left, right) => Date.parse(right.updatedAt) - Date.parse(left.updatedAt))[0];
  if (usage === undefined || usage.usedTokens < COMPACTION_SUGGESTION_MIN_TOKENS) return null;
  const endMs =
    usage.promptCacheExpiresAt === undefined ? Number.NaN : Date.parse(usage.promptCacheExpiresAt);
  if (!Number.isFinite(endMs) || nowMs >= endMs) return null;
  return { runId: run.id, startMs: endMs - LEAD_MS, endMs };
}
