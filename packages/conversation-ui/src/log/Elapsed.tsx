/**
 * How long something has gone on, by the second. Each draws itself again as it counts, and nothing
 * around it. A screen reader hears none of the counting: its row says that it runs.
 */
import { workedFor } from '@consola/conversation-client/work-log/turn';
import { useEffect, useState } from 'react';

/** A step shorter than this says no time: most steps end before it. */
const WORTH_SAYING_MS = 2000;

/** The milliseconds since `from`, counted by the second. */
function useElapsed(from: number): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  return Math.max(0, now - from);
}

/** How long a turn has worked. */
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
