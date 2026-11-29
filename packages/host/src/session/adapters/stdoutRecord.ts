/**
 * The session's record on stdout, for its runner to copy out before the sandbox stops
 * (`@consola/runner-protocol`, "Copying a record out"): `record-head` once, then a `record-event`
 * for each event the session's own thread stores, what is stored when it starts and each new one
 * after, in order, then `record-done` when the session stops. Which line may go next, and what
 * `record-done` says, are `../core/recordCopy.ts`'s.
 *
 * Printing never holds up a turn. The events come from the thread's bounded subscription
 * (`ThreadHandle.events`, t3's `streamStoredEventsFrom`): t3 publishes every event to an unbounded
 * hub and buffers what a subscriber has not taken yet, up to its budget (1,000 events or 8 MiB),
 * and a subscriber that falls past it is failed, never waited for. A line is handed on only once
 * the one before it is written, so a pipe the runner reads slowly slows the copy, never the
 * thread. A copy whose subscription fails stops there and says `fell-behind`.
 *
 * Whole means up to the thread's end, not up to a moment. As the session stops, the thread is
 * stopped first (`ThreadHandle.stop`): no command a client sends reaches it from then on, and t3's
 * shutdown stores what it stores as it stops a run (the run cut off, a request left open); then
 * the copy prints through the last event the thread stored, read fresh, before `record-done`.
 */
import { encodeConversationRecordEvent } from '@consola/conversation/conversationRecord';
import type { OrchestrationV2StoredEvent } from '@consola/conversation';
import { conversationRecordHead } from '@consola/runner-protocol';
import type { HostLine } from '@consola/runner-protocol';
import * as Cause from 'effect/Cause';
import * as DateTime from 'effect/DateTime';
import * as Duration from 'effect/Duration';
import * as Effect from 'effect/Effect';
import * as Fiber from 'effect/Fiber';
import type * as Scope from 'effect/Scope';
import * as Stream from 'effect/Stream';
import type { ThreadHandle } from '../../runtime/threadRuntime.ts';
import {
  admitEvent,
  copyDone,
  fellBehind,
  RECORD_LIMITS,
  startedCopy,
} from '../core/recordCopy.ts';
import type { RecordCopy, RecordLimits } from '../core/recordCopy.ts';
import { encodeHostLine } from './stdoutEvents.ts';

/**
 * How long the copy's end may take: the thread's stop and printing what it stored, together, under
 * the runner's wait for `record-done` (10 s, `@consola/runner`'s `HOST_FINISH_GRACE`). Past it,
 * `record-done` says `fell-behind`; a stop under way is let finish first, since t3's shutdown is
 * not cut short.
 */
export const RECORD_CATCH_UP = Duration.seconds(8);

/** How often the stopping copy looks whether it has caught up. */
const CATCH_UP_POLL = Duration.millis(20);

/** A printed line's length as the pipe carries it: bytes of UTF-8, without its newline. */
const lineBytes = (text: string): number => Buffer.byteLength(text, 'utf8') - 1;

/**
 * The `record-head` line for the session's thread, which started when its first event was stored,
 * or null when the protocol's reader would refuse that head (an id too long to name a record).
 */
const headLine = (sessionId: string, first: OrchestrationV2StoredEvent): string | null => {
  try {
    return encodeHostLine({
      type: 'record-head',
      head: conversationRecordHead({
        threadId: sessionId,
        startedAt: DateTime.formatIso(first.event.occurredAt),
      }),
    });
  } catch {
    return null;
  }
};

/** The record being printed. */
export type RecordPrinter = {
  /**
   * The copy's end: the thread is stopped (`ThreadHandle.stop`: no command reaches it from then
   * on, and what t3's shutdown stores is stored), everything it stored is printed (the stop and
   * this within `RECORD_CATCH_UP`), the copy stops, and `record-done` says whether it is whole and
   * how many lines it printed. Once; again, it does nothing. The printer's scope does it as it
   * closes, so a session that stops however it stops (a signal, a failure) prints it. Nothing of
   * the record is printed after it. A copy that printed no head prints no `record-done`: there is
   * no record.
   */
  readonly done: Effect.Effect<void>;
};

/**
 * Starts printing the session's record in the caller's scope: the head with the first event (its
 * `startedAt` that event's time, the thread's creation), then every event of `handle.events()`.
 * `write` prints one line's text (its newline included) and returns once it is written, as
 * `writeHostText` does.
 */
export const printRecord = (options: {
  readonly handle: Pick<ThreadHandle, 'events' | 'stop'>;
  readonly sessionId: string;
  readonly write: (text: string) => Effect.Effect<void>;
  /** The protocol's (`RECORD_LIMITS`) unless a test makes them smaller. */
  readonly limits?: RecordLimits;
  /** `RECORD_CATCH_UP` unless a test shortens it. */
  readonly catchUp?: Duration.Input;
}): Effect.Effect<RecordPrinter, never, Scope.Scope> =>
  Effect.gen(function* () {
    const { handle, sessionId, write } = options;
    const limits = options.limits ?? RECORD_LIMITS;
    let copy: RecordCopy | null = null;
    let followed = false;

    // One event's lines, all or nothing: once a line is handed on, it is counted, so an
    // interruption waits for the line in hand rather than leave `record-done`'s counts wrong.
    const printEvent = (stored: OrchestrationV2StoredEvent): Effect.Effect<boolean> =>
      Effect.gen(function* () {
        if (copy === null) {
          const head = headLine(sessionId, stored);
          if (head === null) {
            yield* Effect.logWarning(
              `Session ${sessionId} has no record: its id cannot name a record's thread.`,
            );
            return false;
          }
          copy = startedCopy(lineBytes(head));
          yield* write(head);
        }
        const text = encodeHostLine({
          type: 'record-event',
          event: encodeConversationRecordEvent(stored),
        });
        const next = admitEvent(
          copy,
          { sequence: stored.sequence, lineBytes: lineBytes(text) },
          limits,
        );
        copy = next.copy;
        if (!next.print) {
          yield* Effect.logWarning(
            `The record of session ${sessionId} stops before event ${stored.sequence}: it is too large to copy out.`,
          );
          return false;
        }
        yield* write(text);
        return true;
      }).pipe(Effect.uninterruptible);

    const following = yield* handle.events().pipe(
      Stream.runForEachWhile(printEvent),
      Effect.catchCauseIf(
        (cause) => !Cause.hasInterruptsOnly(cause),
        (cause) =>
          Effect.logWarning(
            `The record of session ${sessionId} could not keep up with its thread, so it stops here.`,
            cause,
          ).pipe(
            Effect.andThen(
              Effect.sync(() => {
                if (copy !== null) copy = fellBehind(copy);
              }),
            ),
          ),
      ),
      Effect.ensuring(Effect.sync(() => (followed = true))),
      Effect.forkScoped,
    );

    let doneAsked = false;
    // The thread's last stored sequence once it is stopped, or null until its stop answers.
    let storedThrough: number | null = null;
    const caughtUp = () =>
      followed ||
      (copy !== null &&
        (copy.stopped !== null || (storedThrough !== null && copy.lastSequence >= storedThrough)));
    const done = Effect.gen(function* () {
      if (doneAsked) return;
      doneAsked = true;
      yield* Effect.gen(function* () {
        storedThrough = yield* handle.stop;
        while (!caughtUp()) yield* Effect.sleep(CATCH_UP_POLL);
      }).pipe(
        Effect.catch((error) =>
          Effect.logWarning(
            `Session ${sessionId}'s thread could not be read as it stopped, so its record cannot be whole.`,
            error,
          ),
        ),
        Effect.timeoutOrElse({
          duration: options.catchUp ?? RECORD_CATCH_UP,
          orElse: () => Effect.void,
        }),
      );
      yield* Fiber.interrupt(following);
      const printed: RecordCopy | null = copy;
      if (printed === null) return;
      const line: HostLine = { type: 'record-done', ...copyDone(printed, storedThrough) };
      yield* write(encodeHostLine(line));
    }).pipe(Effect.uninterruptible);
    yield* Effect.addFinalizer(() => done);
    return { done };
  });
