/**
 * Where a thread's turn stands, for a view that draws it: the run under way, when its work started
 * and whether its provider is still starting; and how long a run that ended took. t3's web app
 * reads the same from `deriveThreadActivityRun` and `resolveThreadWorkingStartedAt`.
 */
import type {
  OrchestrationV2Run,
  OrchestrationV2ThreadProjection,
  RunId,
} from '@consola/conversation';
import { orchestrationV2RunWorkStartedAt } from '@consola/conversation';
import * as DateTime from 'effect/DateTime';

import { formatDuration } from '../shared/orchestrationTimingCopy.ts';
import { deriveThreadActivityRun } from '../state/threadExecution.ts';

/** A turn under way. */
export interface ActiveTurn {
  readonly runId: RunId;
  /** When its work started, in epoch milliseconds. */
  readonly startedAt: number;
  /** Its provider's turn ended and the run is being settled, so nothing is generating. */
  readonly ended: boolean;
  /** What to say while its provider is still starting, or null once it runs. */
  readonly startingLabel: string | null;
}

const ACTIVE_STATUSES: ReadonlySet<OrchestrationV2Run['status']> = new Set([
  'preparing',
  'starting',
  'running',
  'waiting',
]);

/** The turn under way, or null when none is. */
export function activeTurnOf(projection: OrchestrationV2ThreadProjection): ActiveTurn | null {
  if (!projection.runs.some((run) => ACTIVE_STATUSES.has(run.status))) return null;
  const summary = deriveThreadActivityRun(projection);
  if (summary === null || !ACTIVE_STATUSES.has(summary.status)) return null;
  const run = projection.runs.find((candidate) => candidate.id === summary.runId);
  if (run === undefined) return null;
  return {
    runId: run.id,
    startedAt: DateTime.toEpochMillis(orchestrationV2RunWorkStartedAt(run)),
    ended: summary.turnEnded === true,
    startingLabel: summary.providerStartingLabel ?? null,
  };
}

/** How long a run that ended took, in milliseconds, or null when it has no such times. */
export function runElapsedMs(
  run: Pick<OrchestrationV2Run, 'startedAt' | 'completedAt'>,
): number | null {
  if (run.startedAt === null || run.completedAt === null) return null;
  return Math.max(
    0,
    DateTime.toEpochMillis(run.completedAt) - DateTime.toEpochMillis(run.startedAt),
  );
}

/** How long a turn under way has worked, as t3 words it: whole seconds, then minutes and seconds. */
export function workedFor(milliseconds: number): string {
  const seconds = Math.max(0, Math.floor(milliseconds / 1000));
  return seconds < 60 ? `${seconds}s` : formatDuration(seconds * 1000);
}
