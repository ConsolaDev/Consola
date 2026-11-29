import { LIMITS } from '../domain/limits.js';
import type { CallReport, Clock, Log, ResolvePort } from './ports.js';

/**
 * The calls the relay made, sent to the API in batches (`POST /api/relay/calls`), so a busy run
 * costs the API one request every few seconds, not one a call:
 *
 * - **Every `LIMITS.reportEveryMs`**, the calls held since the last report go, at most
 *   `LIMITS.reportBatch` to a report; a full batch goes at once.
 * - **A report the API did not take** (it did not answer) is kept, in its order, and sent again
 *   at the next turn; a full batch then waits for that turn too, so an API that is down is asked
 *   once every few seconds, not once a call.
 * - **At most `KEEP_AT_MOST` calls are kept.** Past them the oldest are dropped, and the log says
 *   how many, by count alone.
 * - **A report the API refused as a whole** (400: it is never right as it is) is dropped, by count.
 * - **Closing sends what is held**, once, and takes nothing after.
 *
 * Nothing here logs a call: only counts.
 */

/** The most calls kept while the API takes none. */
export const KEEP_AT_MOST = 1000;

export type Reporter = {
  /** Holds one more call for the next report. */
  add(call: CallReport): void;
  /** Sends what is held now, without waiting for its turn (a report not taken waits for it). */
  flush(): Promise<void>;
  /** Sends what is held now, then stops: the calls go once, or are said lost by count. */
  close(): Promise<void>;
};

export function createReporter(api: Pick<ResolvePort, 'report'>, clock: Clock, log: Log): Reporter {
  const held: CallReport[] = [];
  let stopTimer: (() => void) | undefined;
  let sending: Promise<void> | undefined;
  /** The last report was not taken: the next waits for its turn. */
  let failing = false;
  let dropped = 0;
  let closed = false;

  const keepAtMost = (): void => {
    const over = held.length - KEEP_AT_MOST;
    if (over <= 0) return;
    held.splice(0, over);
    dropped += over;
  };

  const sayDropped = (): void => {
    if (dropped === 0) return;
    log(`dropped the ${dropped} oldest calls the API has not taken, past the ${KEEP_AT_MOST} kept`);
    dropped = 0;
  };

  /** Sends one batch: whether the next may follow at once. */
  const sendOne = async (): Promise<boolean> => {
    const batch = held.splice(0, LIMITS.reportBatch);
    const answer = await api.report(batch);
    if (answer === 'unavailable') {
      held.unshift(...batch);
      keepAtMost();
      if (!failing) {
        log(
          `the API did not take a report of ${batch.length} calls; the relay keeps them and sends them again`,
        );
      }
      failing = true;
      return false;
    }
    if (failing) log('the API takes reports again');
    failing = false;
    if (answer === 'refused') {
      log(`the API refused a report of ${batch.length} calls as a whole; they are dropped`);
    }
    return true;
  };

  const flush = (): Promise<void> => {
    sending ??= (async () => {
      try {
        sayDropped();
        while (held.length > 0 && (await sendOne())) {
          // Each full batch follows the last at once.
        }
      } finally {
        sending = undefined;
        turn();
      }
    })();
    return sending;
  };

  /** Sets the next turn, when calls are held and none is set. */
  function turn(): void {
    if (closed || stopTimer !== undefined || held.length === 0) return;
    stopTimer = clock.after(LIMITS.reportEveryMs, () => {
      stopTimer = undefined;
      void flush();
    });
  }

  return {
    add(call) {
      if (closed) return;
      held.push(call);
      keepAtMost();
      if (!failing && held.length >= LIMITS.reportBatch) void flush();
      else turn();
    },

    flush: () => flush(),

    async close() {
      closed = true;
      stopTimer?.();
      stopTimer = undefined;
      await sending;
      sayDropped();
      while (held.length > 0 && (await sendOne())) {
        // Every batch held goes now, once.
      }
      if (held.length > 0) {
        log(
          `${held.length} calls were not reported, as the API did not take them before the relay stopped`,
        );
        held.length = 0;
      }
    },
  };
}
