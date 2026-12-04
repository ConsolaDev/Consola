/**
 * How long something has gone on, by the second. Each draws itself again as it counts, and nothing
 * around it. A screen reader hears none of the counting: its row says that it runs.
 */
import { workedFor } from '@consola/conversation-client/work-log/turn';
import { useSyncExternalStore } from 'react';

/** A step shorter than this says no time: most steps end before it. */
const WORTH_SAYING_MS = 2000;

// One clock for every time on the page, so two that count the same step never say different times.
const readers = new Set<() => void>();
let timer: ReturnType<typeof setInterval> | undefined;

const tick = () => {
  for (const read of readers) read();
};

export function subscribeSeconds(read: () => void): () => void {
  // One that joins in the middle of a second reads the time now, so the others do too.
  tick();
  readers.add(read);
  timer ??= setInterval(tick, 1000);
  return () => {
    readers.delete(read);
    if (readers.size > 0) return;
    clearInterval(timer);
    timer = undefined;
  };
}

/** The second that has begun, as every time on the page reads it. */
export const second = (): number => Math.floor(Date.now() / 1000);

/** The milliseconds since `from`, counted by the second. */
function useElapsed(from: number): number {
  return Math.max(0, useSyncExternalStore(subscribeSeconds, second) * 1000 - from);
}

/** How long a turn has worked, or what an app shows of its own has run. */
export function Elapsed({ from }: { readonly from: number }) {
  return <span className="cui-log-elapsed">{workedFor(useElapsed(from))}</span>;
}

/** How long a step has run, at the right of its line. */
export function RanFor({ from }: { readonly from: number }) {
  const elapsed = useElapsed(from);
  return (
    <span aria-hidden="true" className="cui-log-ran">
      {elapsed < WORTH_SAYING_MS ? null : workedFor(elapsed)}
    </span>
  );
}

/** The same in words, where a step that runs is open: `Running for 12s.` */
export function RunningFor({ from }: { readonly from: number }) {
  const elapsed = useElapsed(from);
  return (
    <span className="cui-log-elapsed">
      {elapsed < WORTH_SAYING_MS ? 'Running.' : `Running for ${workedFor(elapsed)}.`}
    </span>
  );
}
