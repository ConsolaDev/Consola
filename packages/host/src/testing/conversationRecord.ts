// What the tests of an ended session's record share (`@consola/conversation/conversationRecord`):
// the record a session's stored events make, read back and folded as a client folds the live
// stream, to compare with what a client watching the session folded.
import { OrchestrationV2ThreadProjection } from '@consola/conversation';
import type { OrchestrationV2ThreadStreamItem } from '@consola/conversation';
import {
  conversationRecordStream,
  encodeConversationRecord,
  readConversationRecord,
} from '@consola/conversation/conversationRecord';
import {
  applyThreadStreamItem,
  initialThreadStreamState,
} from '@t3tools/client-runtime/state/thread-stream';
import * as DateTime from 'effect/DateTime';
import * as Duration from 'effect/Duration';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';
import * as Stream from 'effect/Stream';
import type { ThreadHandle } from '../runtime/threadRuntime.ts';

/** Folds thread stream items as t3's client folds the live stream (`applyThreadStreamItem`). */
export const foldThreadStream = (
  items: Iterable<OrchestrationV2ThreadStreamItem>,
): OrchestrationV2ThreadProjection | null => {
  let state = initialThreadStreamState;
  for (const item of items) state = applyThreadStreamItem(state, item);
  return state.projection;
};

/** A projection as a view reads it, in the wire's JSON, so two can be compared as data. */
export const projectionJson = Schema.encodeSync(
  Schema.toCodecJson(Schema.NullOr(OrchestrationV2ThreadProjection)),
);

/**
 * Waits until the thread stores nothing new for a while (a title is still written after the run
 * completes), and answers the last sequence it stored.
 */
export const quietSequence = Effect.fn('quietSequence')(function* (
  handle: Pick<ThreadHandle, 'snapshotSequence'>,
) {
  let seen = handle.snapshotSequence();
  while (true) {
    yield* Effect.sleep(Duration.millis(300));
    const now = handle.snapshotSequence();
    if (now === seen) return now;
    seen = now;
  }
});

/** JSON text both ways, as a record is printed, carried and kept. */
const JsonText = Schema.fromJsonString(Schema.Unknown);

/**
 * The thread's stored events through `through`, as the host replays them (`events()`), kept as
 * an ended session's whole record, in JSON text as it is printed, carried and kept.
 */
export const keptRecord = Effect.fn('keptRecord')(function* (
  handle: Pick<ThreadHandle, 'events'>,
  sessionId: string,
  through: number,
) {
  const events = Array.from(
    yield* handle.events().pipe(
      Stream.takeUntil((stored) => stored.sequence >= through),
      Stream.runCollect,
    ),
  );
  const [created] = events;
  if (created === undefined) return yield* Effect.die(new Error('no event was stored'));
  return yield* Schema.encodeEffect(JsonText)(
    encodeConversationRecord({
      threadId: sessionId,
      startedAt: DateTime.formatIso(created.event.occurredAt),
      events,
      endedAt: DateTime.formatIso(yield* DateTime.now),
      cutOff: null,
    }),
  ).pipe(Effect.orDie);
});

/**
 * The record `keptRecord` keeps, read back and folded: what a client reading the record shows.
 * Dies when the record is refused, with its reason.
 */
export const storedProjection = Effect.fn('storedProjection')(function* (
  handle: Pick<ThreadHandle, 'events'>,
  sessionId: string,
  through: number,
) {
  const kept = yield* keptRecord(handle, sessionId, through);
  const read = readConversationRecord(
    yield* Schema.decodeEffect(JsonText)(kept).pipe(Effect.orDie),
  );
  if (!read.ok) return yield* Effect.die(new Error(read.reason));
  return foldThreadStream(conversationRecordStream(read.value));
});
