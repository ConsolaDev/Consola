import type { OrchestrationV2ThreadProjection } from '@consola/conversation';
import * as Effect from 'effect/Effect';
import * as Stream from 'effect/Stream';
import { isActiveRun } from '@consola/orchestration/orchestration-v2/CommandPolicy.ts';
import type { AgentRunReport, HostLine, HostSessionStatus } from '@consola/runner-protocol';
import { sameReport } from '../core/agentRun.ts';
import type { AgentRunSession, SessionHandle } from '../runtime/agentRunSession.ts';

/**
 * A `HostLine` as printed: one JSON object on one line. The runner reads it with
 * `@consola/runner-protocol`'s `readHostLine`.
 */
export const encodeHostLine = (line: HostLine): string => `${JSON.stringify(line)}\n`;

/**
 * Prints one line's text (`encodeHostLine`'s, its newline included) on stdout and waits until
 * Node has handed it on (a pipe to the runner is asynchronous), so a process that exits right
 * after loses no line, and a writer that waits for each never piles lines up in Node's buffer.
 */
export const writeHostText = (text: string): Effect.Effect<void> =>
  Effect.callback<void>((resume) => {
    process.stdout.write(text, () => resume(Effect.void));
  });

/** Prints one line on stdout and waits until Node has handed it on (`writeHostText`). */
export const writeHostLine = (line: HostLine): Effect.Effect<void> =>
  writeHostText(encodeHostLine(line));

/**
 * The session's status from t3's projection of its thread: a pending runtime request (t3's
 * `runtimeRequests[].status`) is `waiting`, an active run (t3's own `isActiveRun`: preparing,
 * starting, running or waiting) is `working`, and anything else is `idle`.
 */
export function sessionStatusOf(
  projection: Pick<OrchestrationV2ThreadProjection, 'runs' | 'runtimeRequests'>,
): HostSessionStatus {
  if (projection.runtimeRequests.some((request) => request.status === 'pending')) return 'waiting';
  if (projection.runs.some(isActiveRun)) return 'working';
  return 'idle';
}

/**
 * The session's status now: its thread's (`sessionStatusOf`), or for an agent run every thread's
 * (`AgentRunHandle.view`): a child that runs, or a report not yet delivered, keeps it `working`.
 */
export function currentStatus(
  handle: Pick<SessionHandle, 'snapshot' | 'agentRun'>,
): HostSessionStatus {
  const agentRun = handle.agentRun ?? null;
  return agentRun === null ? sessionStatusOf(handle.snapshot()) : agentRun.view().status;
}

/** What the runner was last told of the session: `ready` says idle and the thread's title. */
export type SaidOfSession = { readonly status: HostSessionStatus; readonly title: string };

/**
 * Follows the thread's projection (`handle.snapshots()`, which starts with the current one) and
 * writes a `status` line when the session's status changes and a `title` line when t3 retitles
 * the thread, each only on a change from what was last said, starting from `said`: what `ready`
 * said, read before it was written, so a change in between is said too. For an agent run the
 * status is every thread's, followed from the run's views (`AgentRunHandle.views`).
 */
export const reportSession = (
  handle: SessionHandle,
  write: (line: HostLine) => Effect.Effect<void>,
  said: SaidOfSession,
): Effect.Effect<void> =>
  Effect.gen(function* () {
    let status: HostSessionStatus = said.status;
    let title = said.title;
    const agentRun = handle.agentRun ?? null;
    const sayStatus = (nextStatus: HostSessionStatus) =>
      Effect.suspend(() => {
        if (nextStatus === status) return Effect.void;
        status = nextStatus;
        return write({ type: 'status', status });
      });
    const titles = handle.snapshots().pipe(
      Stream.runForEach((projection) =>
        Effect.gen(function* () {
          if (agentRun === null) yield* sayStatus(sessionStatusOf(projection));
          if (projection.thread.title !== title) {
            title = projection.thread.title;
            yield* write({ type: 'title', title });
          }
        }),
      ),
    );
    if (agentRun === null) return yield* titles;
    yield* Effect.all(
      [titles, agentRun.views().pipe(Stream.runForEach((view) => sayStatus(view.status)))],
      { concurrency: 'unbounded', discard: true },
    );
  });

/**
 * Follows an agent run's report (`AgentRunHandle.views`, which starts with the current one) and
 * writes an `agent-run` line, its report's fields beside `type`, whenever it changes from what was
 * last said (the first one always).
 */
export const reportAgentRun = (
  agentRun: Pick<AgentRunSession, 'views'>,
  write: (line: HostLine) => Effect.Effect<void>,
): Effect.Effect<void> =>
  Effect.gen(function* () {
    let said: AgentRunReport | null = null;
    yield* agentRun.views().pipe(
      Stream.runForEach((view) =>
        Effect.suspend(() => {
          if (said !== null && sameReport(said, view.report)) return Effect.void;
          said = view.report;
          return write({ type: 'agent-run', ...view.report });
        }),
      ),
    );
  });
