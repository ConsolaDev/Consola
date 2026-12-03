/**
 * A thread's subagents as a list of them draws them (an app's info panel): one per thread, the
 * newest turn's first, each turn's in the order they started. `latestByChildThread` is t3's
 * `client-runtime` `state/threadRelationships.ts` `selectLatestSubagentsByChildThread`; the rest is
 * Consola's. Everything in a subagent's record was written by an agent: it is text, never markup.
 */
import { isOrchestrationV2WorkActive } from '@consola/conversation';
import type {
  OrchestrationV2Subagent,
  OrchestrationV2ThreadProjection,
} from '@consola/conversation';
import * as DateTime from 'effect/DateTime';

import { formatSubagentDisplayTitle } from './subagentDisplay.ts';
import { promptTitle } from './subagentRuntime.ts';

/** One subagent of a thread, as its record stands now. */
export interface ThreadSubagent
  extends Pick<
    OrchestrationV2Subagent,
    | 'id'
    | 'childThreadId'
    | 'driver'
    | 'providerInstanceId'
    | 'status'
    | 'startedAt'
    | 'completedAt'
    | 'result'
  > {
  /** Its name, else the start of its task, else `Subagent`. */
  readonly title: string;
  /** What it last said it was doing. */
  readonly progress: string | null;
}

type ProjectedSubagents = Pick<OrchestrationV2ThreadProjection, 'runs' | 'subagents'>;

const startedAtMs = (subagent: OrchestrationV2Subagent): number =>
  DateTime.toEpochMillis(subagent.startedAt ?? subagent.updatedAt);

/**
 * The records of `subagents`, one per thread: of several on one thread (a subagent asked again),
 * the one at work, else the newest. A record with no thread stands for itself.
 */
function latestByChildThread(
  subagents: readonly OrchestrationV2Subagent[],
): OrchestrationV2Subagent[] {
  // A queued follow-up is stamped startedAt while still pending; only its status says it waits.
  const isRunning = (subagent: OrchestrationV2Subagent) =>
    subagent.status !== 'pending' && isOrchestrationV2WorkActive(subagent.status);
  const latest = new Map<string, OrchestrationV2Subagent>();
  for (const subagent of subagents) {
    const key = subagent.childThreadId ?? subagent.id;
    const previous = latest.get(key);
    if (previous === undefined) {
      latest.set(key, subagent);
      continue;
    }
    const previousRunning = isRunning(previous);
    const nextRunning = isRunning(subagent);
    if (previousRunning && !nextRunning) continue;
    if ((!previousRunning && nextRunning) || startedAtMs(subagent) >= startedAtMs(previous)) {
      latest.set(key, subagent);
    }
  }
  return [...latest.values()];
}

/** The thread's subagents, but those of a turn that was rolled back. */
export function deriveThreadSubagents({
  runs,
  subagents,
}: ProjectedSubagents): readonly ThreadSubagent[] {
  if (subagents.length === 0) return [];
  const runsById = new Map(runs.map((run) => [run.id, run]));
  const turnOf = (subagent: OrchestrationV2Subagent) =>
    subagent.runId === null ? undefined : runsById.get(subagent.runId);
  // A subagent's own thread has no runs: its subagents are all of one turn.
  const ordinalOf = (subagent: OrchestrationV2Subagent) => turnOf(subagent)?.ordinal ?? 0;
  return latestByChildThread(
    subagents.filter((subagent) => turnOf(subagent)?.status !== 'rolled_back'),
  )
    .sort(
      (left, right) =>
        ordinalOf(right) - ordinalOf(left) ||
        startedAtMs(left) - startedAtMs(right) ||
        left.id.localeCompare(right.id),
    )
    .map((subagent) => ({
      id: subagent.id,
      childThreadId: subagent.childThreadId,
      driver: subagent.driver,
      providerInstanceId: subagent.providerInstanceId,
      status: subagent.status,
      startedAt: subagent.startedAt,
      completedAt: subagent.completedAt,
      result: subagent.result,
      title:
        formatSubagentDisplayTitle(subagent.title?.trim() || promptTitle(subagent.prompt.trim())) ||
        'Subagent',
      progress: subagent.progress?.trim() || null,
    }));
}
