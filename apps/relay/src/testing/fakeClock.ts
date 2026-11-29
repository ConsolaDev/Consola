import type { Clock } from '../application/ports.js';

/**
 * A clock the tests move by hand: `now` stands still until `advance`, which runs every timer that
 * falls due on the way, in the order they fall due.
 */
export type FakeClock = Clock & {
  /** Moves the time on by `ms`, running the timers due by then; resolves once they have run. */
  advance(ms: number): Promise<void>;
  /** How many timers are set and not yet run or stopped. */
  pending(): number;
};

/** A clock at `start` (a time in 2026, so the API's reader takes its dates). */
export function fakeClock(start = Date.parse('2026-11-29T09:00:00.000Z')): FakeClock {
  let now = start;
  let next = 0;
  const timers = new Map<number, { at: number; run: () => void }>();
  /** Lets every promise the timers started settle, as real timers would between two ticks. */
  const settle = () => new Promise<void>((done) => setImmediate(done));
  return {
    now: () => now,
    after(ms, run) {
      const id = next;
      next += 1;
      timers.set(id, { at: now + Math.max(0, ms), run });
      return () => {
        timers.delete(id);
      };
    },
    async advance(ms) {
      const until = now + ms;
      for (;;) {
        const due = [...timers.entries()]
          .filter(([, timer]) => timer.at <= until)
          .sort(([a, first], [b, second]) => first.at - second.at || a - b)[0];
        if (due === undefined) break;
        const [id, timer] = due;
        timers.delete(id);
        now = Math.max(now, timer.at);
        timer.run();
        await settle();
      }
      now = until;
      await settle();
    },
    pending: () => timers.size,
  };
}
