/**
 * A conversation from either of its two sources: the session's host while the session runs
 * (`followThread`), or the record Consola keeps of it once the session has ended, which the app
 * reads for the client (cloud-api's `GET /api/cloud-sessions/{sessionId}/record`, through
 * `ConversationRecordSource`, so this package never names cloud-api). A view draws one
 * projection and does not care which: a live conversation switches to its record once the record
 * is sealed, and the projection stays as it was, because the record is read back as the stream a
 * client joining at the thread's creation would have read (`conversationRecordStream`) and folded
 * with the reducer the live stream is folded with (`applyThreadStreamItem`).
 *
 * What does change once the session has ended: the conversation takes no command (`command`
 * refuses it in words, `ConversationEndedError`), and its state says where its record stands, so
 * a record not sealed yet, never kept, cut off or unreadable shows as such, never as an empty
 * conversation.
 *
 * A record is read only once the session has ended (the app says when, `ended`), then again every
 * `interval` while its route answers `none` or `copying`, until `grace` after the end. Either can
 * stay so for good (no batch was ever kept, or the runner never said `hello` again), so past the
 * grace the reads stop, and the state says the record was never kept. A `sealed` or `unreadable`
 * answer never changes, so it is read once. The grace is measured on the client's own clock, never
 * against a time the server wrote: a browser's clock can be minutes off the server's.
 */
import type { OrchestrationV2ThreadProjection, ThreadId } from '@consola/conversation';
import {
  conversationRecordStream,
  readConversationRecord,
} from '@consola/conversation/conversationRecord';
import type {
  ConversationRecord,
  ConversationRecordAppDocument,
  ConversationRecordCutOff,
  DroppedAppDocument,
} from '@consola/conversation/conversationRecord';
import * as Cause from 'effect/Cause';
import * as Clock from 'effect/Clock';
import * as DateTime from 'effect/DateTime';
import * as Deferred from 'effect/Deferred';
import * as Duration from 'effect/Duration';
import * as Effect from 'effect/Effect';
import * as Exit from 'effect/Exit';
import * as Queue from 'effect/Queue';
import * as Schema from 'effect/Schema';
import type * as Scope from 'effect/Scope';
import * as Stream from 'effect/Stream';
import * as SubscriptionRef from 'effect/SubscriptionRef';

import * as EnvironmentSupervisor from '../connection/supervisor.ts';
import { errorDisplayMessage, MarkedText, translatableMessage } from '../errors/translatable.ts';
import { msg } from '../i18n.ts';
import { followThread } from './thread.ts';
import type { ConversationThread, ConversationThreadStatus } from './thread.ts';
import { applyThreadStreamItem, initialThreadStreamState } from './threadStream.ts';
import type { ThreadStreamState } from './threadStream.ts';

/**
 * The record route's answer (cloud-api's `CloudSessionRecord`), as the app's typed client reads
 * it: the record held in no part (`none`), being copied (`copying`), sealed, or sealed but
 * unreadable (Consola could not put its parts together).
 */
export type ConversationRecordAnswer =
  | { readonly state: 'none' }
  | { readonly state: 'copying' }
  | {
      readonly state: 'sealed';
      /** `runner`: its runner sealed it; `consola`: Consola sealed it itself. */
      readonly sealedBy: 'runner' | 'consola';
      /** Why Consola refused the copy and sealed it (the size cap, say), or null. */
      readonly refusal: string | null;
      /** The record as its sealer wrote it, parsed from JSON and not read yet: the client reads it. */
      readonly record: unknown;
      /** The MCP app documents the seal left out, by their place among those the copy named. */
      readonly droppedAppDocuments: ReadonlyArray<DroppedAppDocument>;
    }
  | { readonly state: 'unreadable'; readonly reason: string };

/** A read of the record that got no answer: the network, the API out, a refusal. In the app's words. */
export class ConversationRecordReadError extends Schema.TaggedError<ConversationRecordReadError>()(
  'ConversationRecordReadError',
  {
    message: Schema.String,
    i18nMessage: Schema.optionalKey(MarkedText),
  },
) {}

/**
 * How the client reads a session's record: the app's own call to its route (cloud-web's typed
 * client for `getCloudSessionRecord`), each `read` one request. A sealed answer is kept by the
 * browser (`ETag`, `Cache-Control: private, immutable`); the client reads one only once anyway.
 */
export interface ConversationRecordSource {
  readonly read: Effect.Effect<ConversationRecordAnswer, ConversationRecordReadError>;
}

/** Sent to a conversation whose session has ended: it can be read, and takes no command. */
export class ConversationEndedError extends Schema.TaggedError<ConversationEndedError>()(
  'ConversationEndedError',
  {
    threadId: Schema.String,
    message: Schema.String,
    i18nMessage: Schema.optionalKey(MarkedText),
  },
) {}

/** How long between two reads of a record not sealed yet. */
export const RECORD_READ_INTERVAL = Duration.seconds(5);

/** How long after the session's end a record not sealed yet is still read. */
export const RECORD_READ_GRACE = Duration.minutes(5);

/**
 * How long one read may take before it counts as a failed one, so a stalled request never holds
 * the reads past the grace, nor a person's `readRecordNow` behind it.
 */
export const RECORD_READ_TIMEOUT = Duration.seconds(30);

export interface ConversationRecordOptions {
  readonly source: ConversationRecordSource;
  /** `RECORD_READ_INTERVAL` when left out. */
  readonly interval?: Duration.Input;
  /** `RECORD_READ_GRACE` when left out. */
  readonly grace?: Duration.Input;
  /** `RECORD_READ_TIMEOUT` when left out. */
  readonly readTimeout?: Duration.Input;
}

/** An MCP app document the record leaves out: its tool shows as a plain row. */
export interface ConversationDroppedAppDocument extends DroppedAppDocument {
  /**
   * `sealer`: left out as the record was sealed (`index` among the documents its copy named);
   * `reader`: left out as this client read the sealed record (`index` in its `appDocuments`).
   */
  readonly by: 'sealer' | 'reader';
}

/**
 * Where the conversation's record stands:
 *
 * - `not-read`: the session runs, and its host is the source;
 * - `waiting`: the session has ended and its record is not sealed yet, so it is read again every
 *   `interval` until the grace passes. `answer` is the last answer (null before the first), and
 *   `error` the last read's failure, when it failed;
 * - `never-kept`: the grace passed and the record was never sealed (`none`: no part of it was
 *   ever kept; `copying`: its copy was never sealed). The reads stop; `readRecordNow` asks again;
 * - `unavailable`: the grace passed and the last read got no answer (`error`). The reads stop;
 *   `readRecordNow` asks again;
 * - `unreadable`: sealed, but it cannot be read: Consola could not put its parts together
 *   (`consola`), or this client's reader refused it (`reader`). The reason names a field, never
 *   what it held;
 * - `sealed`: sealed and read. `cutOff` is null for a whole record, else why it is not
 *   (`copy-fell-behind`, `too-large`, `unfinished`): what it holds is the thread's first events.
 */
export type ConversationRecordState =
  | { readonly kind: 'not-read' }
  | {
      readonly kind: 'waiting';
      readonly answer: 'none' | 'copying' | null;
      readonly error: string | null;
    }
  | { readonly kind: 'never-kept'; readonly answer: 'none' | 'copying' }
  | { readonly kind: 'unavailable'; readonly error: string }
  | { readonly kind: 'unreadable'; readonly by: 'consola' | 'reader'; readonly reason: string }
  | {
      readonly kind: 'sealed';
      readonly sealedBy: 'runner' | 'consola';
      readonly refusal: string | null;
      readonly cutOff: ConversationRecordCutOff | null;
      /** When the session started and ended, UTC times in ISO form. */
      readonly startedAt: string;
      readonly endedAt: string;
      /** The MCP app documents the record names, kept beside it by their hash. */
      readonly appDocuments: ReadonlyArray<ConversationRecordAppDocument>;
      readonly droppedAppDocuments: ReadonlyArray<ConversationDroppedAppDocument>;
    };

/**
 * - `live`: the session runs; the projection is its host's, and `thread` says how following it
 *   stands. The conversation takes commands.
 * - `ended`: the session has ended; the projection is what was seen of it live, if anything,
 *   while its record is read (`record`). It takes no command.
 * - `stored`: its record is sealed and read. It takes no command.
 */
export type ConversationPhase = 'live' | 'ended' | 'stored';

export interface ConversationState {
  readonly threadId: ThreadId;
  readonly phase: ConversationPhase;
  /** How following the host stands (`followThread`), while live; null once ended, or stored. */
  readonly thread: ConversationThreadStatus | null;
  /**
   * What the host said when it refused the thread (`thread` is `failed`), in its words, while
   * live; null otherwise. `followAgain` asks the host again.
   */
  readonly error: string | null;
  readonly record: ConversationRecordState;
  /**
   * Where the projection came from: the host, or the record. A sealed record replaces what was
   * seen live once it holds at least as much (its last sequence is at least the live one's), which
   * a whole record always does; a cut-off record that holds less leaves what was seen in place.
   * Null while there is none.
   */
  readonly projectionFrom: 'host' | 'record' | null;
  /** The thread as t3's views read it, its sequence and its history window. */
  readonly stream: ThreadStreamState;
}

export interface Conversation {
  readonly threadId: ThreadId;
  readonly state: SubscriptionRef.SubscriptionRef<ConversationState>;
  /** The projection once there is one, as it changes. */
  readonly projections: Stream.Stream<OrchestrationV2ThreadProjection>;
  /**
   * Says the session has ended (the app read it ended): from now on the conversation takes no
   * command, its host's connection is let go (the supervisor disconnects), and its record is read,
   * for `grace` from now on the client's clock. Only the first call counts.
   */
  readonly ended: Effect.Effect<void>;
  /** Reads the record again now (a person's Retry): once the session has ended, else nothing. */
  readonly readRecordNow: Effect.Effect<void>;
  /**
   * Follows the thread on its host again now (a person's Try again once the host refused it):
   * while live, else nothing.
   */
  readonly followAgain: Effect.Effect<void>;
  /**
   * Runs one of `operations`' commands on the session's host, while the conversation is live;
   * once its session has ended it fails with `ConversationEndedError`, and nothing is sent.
   */
  readonly command: <A, E, R>(
    command: Effect.Effect<A, E, R>,
  ) => Effect.Effect<
    A,
    E | ConversationEndedError,
    Exclude<R, EnvironmentSupervisor.EnvironmentSupervisor>
  >;
}

/**
 * A record folded as a client folds the live stream: what a client joining at the thread's
 * creation would show once it had applied every event the record holds.
 */
export function foldConversationRecord(record: ConversationRecord): ThreadStreamState {
  let state = initialThreadStreamState;
  for (const item of conversationRecordStream(record)) state = applyThreadStreamItem(state, item);
  return state;
}

/**
 * The state once its sealed record is read (`record`, folded as `stored`): stored, and taking no
 * command. The record's projection replaces the one shown once it holds at least as much (its
 * last sequence is at least the shown one's). A record's events are always its thread's first,
 * so one that holds less (cut off) leaves what was seen live in place.
 */
export function withSealedRecord(
  current: ConversationState,
  stored: ThreadStreamState,
  record: Extract<ConversationRecordState, { readonly kind: 'sealed' }>,
): ConversationState {
  const holdsWhatWasSeen =
    stored.projection !== null &&
    (current.stream.projection === null || stored.sequence >= current.stream.sequence);
  return {
    ...current,
    phase: 'stored',
    thread: null,
    error: null,
    record,
    ...(holdsWhatWasSeen ? { stream: stored, projectionFrom: 'record' as const } : {}),
  };
}

/** `foldConversationRecord`, or null when t3's reducer throws on what the host wrote. */
function foldedOrNull(record: ConversationRecord): ThreadStreamState | null {
  try {
    return foldConversationRecord(record);
  } catch {
    return null;
  }
}

const endedError = (threadId: ThreadId) =>
  new ConversationEndedError({
    threadId,
    ...translatableMessage(
      msg('This session has ended: its conversation can be read, but it takes no more messages.'),
    ),
  });

/** A failed read in words: the app's, else a sentence of ours (a defect's text is not shown). */
const readErrorText = (cause: Cause.Cause<ConversationRecordReadError>): string => {
  const failure = cause.reasons.find(Cause.isFailReason)?.error;
  return (
    (failure === undefined ? null : errorDisplayMessage(failure)) ??
    msg("The conversation's record could not be read.")
  );
};

/** What one read leaves to do: read again after the interval, wait for `readRecordNow`, or stop. */
type ReadOutcome = 'again' | 'stopped' | 'settled';

interface LiveSide {
  readonly supervisor: EnvironmentSupervisor.EnvironmentSupervisor['Service'];
  readonly thread: ConversationThread;
}

const make = Effect.fnUntraced(function* (
  threadId: ThreadId,
  options: ConversationRecordOptions,
  live: LiveSide | undefined,
  endedAt: DateTime.Utc | undefined,
): Effect.fn.Return<Conversation, never, Scope.Scope> {
  const interval = options.interval ?? RECORD_READ_INTERVAL;
  const grace = Duration.toMillis(options.grace ?? RECORD_READ_GRACE);
  const readTimeout = options.readTimeout ?? RECORD_READ_TIMEOUT;
  const timedOut = () =>
    new ConversationRecordReadError(
      translatableMessage(
        msg(
          "The conversation's record did not come within {seconds, plural, one {# second} other {# seconds}}.",
          { seconds: Math.round(Duration.toMillis(readTimeout) / 1000) },
        ),
      ),
    );
  const state = yield* SubscriptionRef.make<ConversationState>({
    threadId,
    phase: endedAt === undefined ? 'live' : 'ended',
    thread: endedAt === undefined && live !== undefined ? 'loading' : null,
    error: null,
    record:
      endedAt === undefined ? { kind: 'not-read' } : { kind: 'waiting', answer: null, error: null },
    projectionFrom: null,
    stream: initialThreadStreamState,
  });
  // When the reads stop, on the client's clock. A session that ended before the page opened has
  // only the server's time of its end, so it counts from that, but never from later than now: a
  // browser clock behind the server's must not stretch the reads by the difference.
  const graceEnds = yield* Deferred.make<number>();
  if (endedAt !== undefined) {
    const now = yield* Clock.currentTimeMillis;
    yield* Deferred.succeed(graceEnds, Math.min(DateTime.toEpochMillis(endedAt), now) + grace);
  }
  // One pending wake-up is enough: a read asked for while one is under way reads once more.
  const wakeups = yield* Queue.sliding<void>(1);

  const setRecord = (record: ConversationRecordState) =>
    SubscriptionRef.update(state, (current): ConversationState => ({ ...current, record }));

  /** A sealed answer: read it, fold it, and take its projection when it holds what was seen. */
  const settleSealed = Effect.fnUntraced(function* (
    answer: Extract<ConversationRecordAnswer, { readonly state: 'sealed' }>,
  ) {
    const read = readConversationRecord(answer.record);
    if (!read.ok) {
      return yield* setRecord({ kind: 'unreadable', by: 'reader', reason: read.reason });
    }
    if (read.value.threadId !== threadId) {
      return yield* setRecord({
        kind: 'unreadable',
        by: 'reader',
        reason: "`threadId` is not this conversation's thread",
      });
    }
    const stored = foldedOrNull(read.value);
    if (stored === null) {
      return yield* setRecord({
        kind: 'unreadable',
        by: 'reader',
        reason: "the record's events could not be folded into a thread",
      });
    }
    const record: Extract<ConversationRecordState, { readonly kind: 'sealed' }> = {
      kind: 'sealed',
      sealedBy: answer.sealedBy,
      refusal: answer.refusal,
      cutOff: read.value.cutOff,
      startedAt: read.value.startedAt,
      endedAt: read.value.endedAt,
      appDocuments: read.value.appDocuments,
      droppedAppDocuments: [
        ...answer.droppedAppDocuments.map((dropped) => ({ ...dropped, by: 'sealer' as const })),
        ...read.value.droppedAppDocuments.map((dropped) => ({ ...dropped, by: 'reader' as const })),
      ],
    };
    yield* SubscriptionRef.update(state, (current) => withSealedRecord(current, stored, record));
  });

  const readOnce = Effect.fnUntraced(function* (
    graceEndsAt: number,
  ): Effect.fn.Return<ReadOutcome> {
    const exit = yield* Effect.exit(
      options.source.read.pipe(
        Effect.timeoutOrElse({ duration: readTimeout, orElse: () => Effect.fail(timedOut()) }),
      ),
    );
    const pastGrace = (yield* Clock.currentTimeMillis) >= graceEndsAt;
    if (Exit.isFailure(exit)) {
      const error = readErrorText(exit.cause);
      const current = yield* SubscriptionRef.get(state);
      const answer = current.record.kind === 'waiting' ? current.record.answer : null;
      yield* setRecord(
        pastGrace ? { kind: 'unavailable', error } : { kind: 'waiting', answer, error },
      );
      return pastGrace ? 'stopped' : 'again';
    }
    const answer = exit.value;
    switch (answer.state) {
      case 'none':
      case 'copying':
        yield* setRecord(
          pastGrace
            ? { kind: 'never-kept', answer: answer.state }
            : { kind: 'waiting', answer: answer.state, error: null },
        );
        return pastGrace ? 'stopped' : 'again';
      case 'unreadable':
        yield* setRecord({ kind: 'unreadable', by: 'consola', reason: answer.reason });
        return 'settled';
      case 'sealed':
        yield* settleSealed(answer);
        return 'settled';
      default:
        yield* setRecord({
          kind: 'unreadable',
          by: 'reader',
          reason: '`state` is not one this client knows',
        });
        return 'settled';
    }
  });

  // The reads, from the session's end until the record settles.
  yield* Effect.gen(function* () {
    const graceEndsAt = yield* Deferred.await(graceEnds);
    while (true) {
      const outcome = yield* readOnce(graceEndsAt);
      if (outcome === 'settled') return;
      if (outcome === 'stopped') yield* Queue.take(wakeups);
      else {
        yield* Queue.take(wakeups).pipe(
          Effect.timeoutOrElse({ duration: interval, orElse: () => Effect.void }),
        );
      }
    }
  }).pipe(Effect.forkScoped);

  // While the host is the source, the projection is the follower's.
  if (live !== undefined) {
    yield* SubscriptionRef.changes(live.thread.state).pipe(
      Stream.runForEach((followed) =>
        SubscriptionRef.update(
          state,
          (current): ConversationState =>
            current.projectionFrom === 'record'
              ? current
              : {
                  ...current,
                  thread: current.phase === 'live' ? followed.status : null,
                  error:
                    current.phase === 'live' && followed.status === 'failed'
                      ? followed.error
                      : null,
                  stream: followed.stream,
                  projectionFrom: followed.stream.projection === null ? null : 'host',
                },
        ),
      ),
      Effect.forkScoped,
    );
  }

  const ended = Effect.gen(function* () {
    if (yield* Deferred.isDone(graceEnds)) return;
    yield* SubscriptionRef.update(
      state,
      (current): ConversationState =>
        current.phase === 'live'
          ? {
              ...current,
              phase: 'ended',
              thread: null,
              error: null,
              record: { kind: 'waiting', answer: null, error: null },
            }
          : current,
    );
    // From now, on the client's clock: the app learned the end just now, whatever time the server
    // wrote for it.
    yield* Deferred.succeed(graceEnds, (yield* Clock.currentTimeMillis) + grace);
    // Nothing is left to connect to: no reconnect, and no pass asked for.
    if (live !== undefined) yield* live.supervisor.disconnect;
  });

  const readRecordNow = Effect.gen(function* () {
    if (yield* Deferred.isDone(graceEnds)) yield* Queue.offer(wakeups, undefined);
  });
  const followAgain = Effect.gen(function* () {
    if (live !== undefined && (yield* SubscriptionRef.get(state)).phase === 'live') {
      yield* live.thread.resubscribe;
    }
  });

  const command = <A, E, R>(
    effect: Effect.Effect<A, E, R>,
  ): Effect.Effect<
    A,
    E | ConversationEndedError,
    Exclude<R, EnvironmentSupervisor.EnvironmentSupervisor>
  > =>
    Effect.flatMap(
      SubscriptionRef.get(state),
      (
        current,
      ): Effect.Effect<
        A,
        E | ConversationEndedError,
        Exclude<R, EnvironmentSupervisor.EnvironmentSupervisor>
      > =>
        current.phase === 'live' && live !== undefined
          ? Effect.provideService(
              effect,
              EnvironmentSupervisor.EnvironmentSupervisor,
              live.supervisor,
            )
          : Effect.fail(endedError(threadId)),
    );

  const projections = SubscriptionRef.changes(state).pipe(
    Stream.map((current) => current.stream.projection),
    Stream.filter(
      (projection): projection is OrchestrationV2ThreadProjection => projection !== null,
    ),
    Stream.changes,
  );

  return {
    threadId,
    state,
    projections,
    ended,
    readRecordNow,
    followAgain,
    command,
  } satisfies Conversation;
});

/**
 * A conversation whose session runs: followed on the supervisor's sessions, in the caller's
 * scope, until `ended` says the session ended; then read from its record, and switched to it
 * once it is sealed.
 */
export const openLiveConversation = Effect.fn('Conversation.openLive')(function* (
  threadId: ThreadId,
  options: ConversationRecordOptions,
): Effect.fn.Return<
  Conversation,
  never,
  EnvironmentSupervisor.EnvironmentSupervisor | Scope.Scope
> {
  const supervisor = yield* EnvironmentSupervisor.EnvironmentSupervisor;
  const thread = yield* followThread(threadId);
  return yield* make(threadId, options, { supervisor, thread }, undefined);
});

/**
 * A conversation whose session has ended (at `endedAt`, the server's time of it): read from its
 * record alone, with no host and no pass, in the caller's scope. It takes no command. The reads stop
 * `grace` after `endedAt` or after now on the client's clock, whichever is earlier: a browser clock
 * ahead of the server's shortens them by the difference, as no time but the server's says how long
 * ago the session ended.
 */
export const openStoredConversation = Effect.fn('Conversation.openStored')(function* (
  threadId: ThreadId,
  options: ConversationRecordOptions & { readonly endedAt: DateTime.Utc },
): Effect.fn.Return<Conversation, never, Scope.Scope> {
  return yield* make(threadId, options, undefined, options.endedAt);
});
