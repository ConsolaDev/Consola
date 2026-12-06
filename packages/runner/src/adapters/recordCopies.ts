/**
 * The runner's copies of its sessions' records (`core/recordCopies.ts` decides; this acts): the
 * record lines each session's sandbox prints reach its own copy (`take`, from
 * `sandboxSessions.ts`, keyed by the sandbox's session), its end seals it (`end`), a session let
 * go to another runner drops it without a word to the cell (`drop`), and the
 * messages go out on the cell's socket (`send`, `cellSocket.ts`'s `sendRecord`), whose
 * connections the copies hear of (`onSocket`): `hello` lists the sessions still copying and is
 * followed by the unacknowledged messages, as far as the budget out on a connection goes
 * (`RECORD_IN_FLIGHT_MAX_BYTES`), and a close stops the time connected. The cell's answers come
 * back through `answer`, and each lets more go. `run`, forked for the runner's life, builds the
 * batches whose first line waited, probes a copy whose ack is overdue and gives up what never moves.
 *
 * Every step is one synchronous move of the copies and its sends, so two fibers (a session's
 * lines, the tick, a `hello`) never interleave a copy's messages out of order.
 */
import type { RecordAck, RecordRefusal, RecordResend } from '@consola/runner-protocol';
import * as Clock from 'effect/Clock';
import * as DateTime from 'effect/DateTime';
import * as Duration from 'effect/Duration';
import * as Effect from 'effect/Effect';
import { RecordCopies } from '../core/recordCopies.ts';
import type { RecordCopyLimits, RecordLine, RecordStep } from '../core/recordCopies.ts';

/** How often time is looked at: a waiting batch, an overdue answer, a copy to give up. */
export const RECORD_TICK = Duration.millis(250);

export type RecordCopierOptions = {
  /**
   * Sends one message's JSON on the cell's socket, now: false when no socket that said `hello` is
   * open, and the message then waits for the next one's resend.
   */
  readonly send: (text: string) => boolean;
  /** A line for the runner's log: ids, numbers and reasons, never what a record holds. */
  readonly log: (message: string) => Effect.Effect<void>;
  /** Every secret the runner holds, taken out of what a record line carries before it is held. */
  readonly secretValues: readonly string[];
  /** The protocol's bounds and the runner's timing, unless a test shortens them. */
  readonly limits?: Partial<RecordCopyLimits>;
  /** `RECORD_TICK` unless a test shortens it. */
  readonly tick?: Duration.Input;
};

/** What the cell's socket asks of the copies (`CellHandlers.records`). */
export type RecordsOnSocket = {
  /** The sessions whose record is still being copied, read as `hello` is written. */
  readonly copyingSessionIds: () => readonly string[];
  /** A connection said `hello`: every unacknowledged message goes again, in order. */
  readonly greeted: Effect.Effect<void>;
  /** The connection that said `hello` closed. */
  readonly closed: Effect.Effect<void>;
};

export type RecordCopier = {
  /** One record line `sessionId`'s own sandbox printed. */
  readonly take: (sessionId: string, line: RecordLine) => Effect.Effect<void>;
  /** `sessionId`'s session ended, now: its record is sealed. */
  readonly end: (sessionId: string) => Effect.Effect<void>;
  /**
   * `sessionId`'s session was let go (its lease is another runner's): its copy is dropped, with no
   * seal and no word to the cell (`RecordCopies.abandon`).
   */
  readonly drop: (sessionId: string) => Effect.Effect<void>;
  /** The cell's answer to one of a record's messages. */
  readonly answer: (message: RecordAck | RecordResend | RecordRefusal) => Effect.Effect<void>;
  readonly onSocket: RecordsOnSocket;
  /** Every `tick`, for as long as it runs: fork it for the runner's life. */
  readonly run: Effect.Effect<never>;
  /** What the runner holds of every copy, in bytes, for tests. */
  readonly heldBytes: () => number;
  /** What is out on the current connection and not answered yet, in bytes, for tests. */
  readonly inFlight: () => number;
};

export const makeRecordCopier = (options: RecordCopierOptions): Effect.Effect<RecordCopier> =>
  Effect.sync(() => {
    const copies = new RecordCopies({
      limits: options.limits ?? {},
      secrets: options.secretValues,
    });
    const tick = options.tick ?? RECORD_TICK;

    /** The copies moved once, at the clock's now, their messages sent in the same move. */
    const step = (move: (nowMs: number) => RecordStep): Effect.Effect<void> =>
      Effect.flatMap(Clock.currentTimeMillis, (nowMs) =>
        Effect.flatMap(
          Effect.sync(() => {
            const { send, log } = move(nowMs);
            for (const text of send) options.send(text);
            return log;
          }),
          (lines) => Effect.forEach(lines, options.log, { discard: true }),
        ),
      );

    const copier: RecordCopier = {
      take: (sessionId, line) => step((nowMs) => copies.take(sessionId, line, nowMs)),
      end: (sessionId) =>
        step((nowMs) =>
          copies.end(sessionId, DateTime.formatIso(DateTime.makeUnsafe(nowMs)), nowMs),
        ),
      drop: (sessionId) => step((nowMs) => copies.abandon(sessionId, nowMs)),
      answer: (message) => step((nowMs) => copies.answer(message, nowMs)),
      onSocket: {
        copyingSessionIds: () => copies.copyingSessionIds(),
        greeted: step((nowMs) => copies.greeted(nowMs)),
        closed: Effect.flatMap(Clock.currentTimeMillis, (nowMs) =>
          Effect.sync(() => copies.closed(nowMs)),
        ),
      },
      run: Effect.forever(
        Effect.sleep(tick).pipe(Effect.andThen(step((nowMs) => copies.tick(nowMs)))),
      ),
      heldBytes: () => copies.heldBytes,
      inFlight: () => copies.inFlight,
    };
    return copier;
  });
