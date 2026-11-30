/**
 * Follows one thread on its host, the way t3's client keeps a thread it shows
 * (`client-runtime`'s `state/threads.ts`, `followThread`): it subscribes to the thread on the
 * supervisor's session, applies what arrives with the same reducer t3's views read
 * (`threadStream.ts`), and, on every new session, subscribes again from the last sequence it
 * applied (`afterSequence`), so a reconnect resumes the thread rather than reloading it, and
 * nothing is applied twice or missed. A resume the host cannot answer from its events is
 * answered with a snapshot, which replaces the thread.
 *
 * t3's version also loads a thread over HTTP before its socket, keeps it in a cache across
 * visits, pages its older history in and tracks the threads beside it; a conversation's host
 * serves its one thread over the socket alone, so those stay behind.
 */
import { ORCHESTRATION_V2_WS_METHODS } from '@consola/conversation';
import type {
  OrchestrationV2ThreadProjection,
  OrchestrationV2ThreadStreamItem,
  ThreadId,
} from '@consola/conversation';
import * as Cause from 'effect/Cause';
import * as Effect from 'effect/Effect';
import * as Option from 'effect/Option';
import * as Queue from 'effect/Queue';
import * as Ref from 'effect/Ref';
import * as Schema from 'effect/Schema';
import type * as Scope from 'effect/Scope';
import * as Stream from 'effect/Stream';
import * as SubscriptionRef from 'effect/SubscriptionRef';

import * as EnvironmentSupervisor from '../connection/supervisor.ts';
import { subscribeDynamicWithInput } from '../rpc/client.ts';
import { applyThreadStreamItem, initialThreadStreamState } from './threadStream.ts';
import type { ThreadStreamState } from './threadStream.ts';

/**
 * Where the followed thread stands:
 *
 * - `loading`: no snapshot yet;
 * - `synchronizing`: a (re)subscription is catching up, the projection shown is what it last had;
 * - `live`: the host said the thread is caught up (its completion marker), and every event since
 *   is applied as it arrives;
 * - `reconnecting`: the session it was followed on is gone, so nothing arrives until the next
 *   session subscribes again (then `synchronizing`); the projection shown is what it last had;
 * - `failed`: the host refused the thread (an error the client cannot retry by itself, such as a
 *   thread the session does not serve), named in `error`.
 */
export type ConversationThreadStatus =
  | 'loading'
  | 'synchronizing'
  | 'live'
  | 'reconnecting'
  | 'failed';

export interface ConversationThreadState {
  readonly threadId: ThreadId;
  readonly status: ConversationThreadStatus;
  /** The thread as t3's views read it, its sequence and its history window. */
  readonly stream: ThreadStreamState;
  /** How many times a subscription has caught up: one more after each resume. */
  readonly synchronizations: number;
  readonly error: string | null;
}

export interface ConversationThread {
  readonly threadId: ThreadId;
  readonly state: SubscriptionRef.SubscriptionRef<ConversationThreadState>;
  /** The projection once the thread is loaded, as it changes. */
  readonly projections: Stream.Stream<OrchestrationV2ThreadProjection>;
  /** Waits until the thread is live, then answers its projection. */
  readonly live: Effect.Effect<OrchestrationV2ThreadProjection>;
  /**
   * Subscribes again now, on the session there is (a person's Try again once the host refused
   * the thread, `failed`): the next snapshot replaces what was shown. Nothing while there is none.
   */
  readonly resubscribe: Effect.Effect<void>;
}

export const initialConversationThreadState = (threadId: ThreadId): ConversationThreadState => ({
  threadId,
  status: 'loading',
  stream: initialThreadStreamState,
  synchronizations: 0,
  error: null,
});

export interface FollowThreadOptions {
  /**
   * What to keep of the projection after each item that changes it, for a follower that reads a
   * few facts of the thread rather than drawing it: desktop main's (42.38), which follows every
   * conversation open on its host for as long as Consola runs and so keeps only what its facts
   * read, rather than every turn's every item. It sees the whole projection the item made, and
   * the next item is applied to what it kept, so what it keeps must hold every entity the facts
   * read (the reducer upserts each entity whole, so a dropped one comes back with its next
   * update). A view keeps everything: the default.
   */
  readonly retain?: (
    projection: OrchestrationV2ThreadProjection,
  ) => OrchestrationV2ThreadProjection;
}

/** The state after `item`: the reducer's projection, and `live` on the host's completion marker. */
export function applyConversationThreadItem(
  state: ConversationThreadState,
  item: OrchestrationV2ThreadStreamItem,
  retain?: FollowThreadOptions['retain'],
): ConversationThreadState {
  if (item.kind === 'synchronized') {
    return {
      ...state,
      status: 'live',
      synchronizations: state.synchronizations + 1,
      error: null,
    };
  }
  const stream = applyThreadStreamItem(state.stream, item);
  if (stream === state.stream) return state;
  if (retain === undefined || stream.projection === null) return { ...state, stream };
  return { ...state, stream: { ...stream, projection: retain(stream.projection) } };
}

const errorText = (cause: Cause.Cause<unknown>): string => {
  const failure = cause.reasons.find(Cause.isFailReason)?.error;
  return typeof failure === 'object' && failure !== null && 'message' in failure
    ? String(failure.message)
    : Cause.pretty(cause);
};

/**
 * Follows `threadId` on the supervisor's sessions, in the caller's scope: the subscription runs
 * until the scope closes. `options.retain` cuts down what is kept of the thread (above).
 */
export const followThread = Effect.fn('ConversationThread.follow')(function* (
  threadId: ThreadId,
  options: FollowThreadOptions = {},
): Effect.fn.Return<
  ConversationThread,
  never,
  EnvironmentSupervisor.EnvironmentSupervisor | Scope.Scope
> {
  const supervisor = yield* EnvironmentSupervisor.EnvironmentSupervisor;
  const state = yield* SubscriptionRef.make(initialConversationThreadState(threadId));
  // A resume the client could not read (a chunk that failed to decode) asks for a snapshot next.
  const forceSnapshot = yield* Ref.make(false);
  const resubscribes = yield* Queue.unbounded<void>();

  const makeInput = Effect.fn('ConversationThread.makeSubscribeInput')(function* () {
    const current = yield* SubscriptionRef.get(state);
    const canResume =
      current.stream.projection !== null && !(yield* Ref.getAndSet(forceSnapshot, false));
    yield* SubscriptionRef.update(
      state,
      (previous): ConversationThreadState => ({
        ...previous,
        status: previous.stream.projection === null ? 'loading' : 'synchronizing',
      }),
    );
    return {
      threadId,
      ...(canResume ? { afterSequence: current.stream.sequence } : {}),
      requestCompletionMarker: true as const,
    };
  });

  yield* subscribeDynamicWithInput(ORCHESTRATION_V2_WS_METHODS.subscribeThread, makeInput, {
    resubscribe: Stream.fromQueue(resubscribes),
    onDefect: Effect.fn('ConversationThread.onDefect')(function* (cause) {
      // An unreadable chunk ends only that stream; the snapshot it asks for next replaces it.
      if (
        cause.reasons.some((reason) => reason._tag === 'Die' && Schema.isSchemaError(reason.defect))
      ) {
        yield* Ref.set(forceSnapshot, true);
      }
      yield* Queue.offer(resubscribes, undefined);
    }),
    onExpectedFailure: (cause) =>
      SubscriptionRef.update(state, (previous) => ({
        ...previous,
        status: 'failed' as const,
        error: errorText(cause),
      })),
  }).pipe(
    Stream.runForEach(([_input, item]) =>
      SubscriptionRef.update(state, (current) =>
        applyConversationThreadItem(current, item, options.retain),
      ),
    ),
    Effect.forkScoped,
  );

  // A thread is live only while the session it caught up on is: once that session is gone (its
  // socket dropped, or the app disconnected), it is reconnecting until the next one subscribes.
  yield* SubscriptionRef.changes(supervisor.session).pipe(
    Stream.filter(Option.isNone),
    Stream.runForEach(() =>
      SubscriptionRef.update(
        state,
        (previous): ConversationThreadState =>
          previous.status === 'live' || previous.status === 'synchronizing'
            ? { ...previous, status: 'reconnecting' }
            : previous,
      ),
    ),
    Effect.forkScoped,
  );

  const projections = SubscriptionRef.changes(state).pipe(
    Stream.map((current) => current.stream.projection),
    Stream.filter(
      (projection): projection is OrchestrationV2ThreadProjection => projection !== null,
    ),
    Stream.changes,
  );
  const live = SubscriptionRef.changes(state).pipe(
    Stream.map((current) => (current.status === 'live' ? current.stream.projection : null)),
    Stream.filter(
      (projection): projection is OrchestrationV2ThreadProjection => projection !== null,
    ),
    Stream.runHead,
    // The state's changes never end, so the head is there once it arrives.
    Effect.flatMap(Option.match({ onNone: () => Effect.never, onSome: Effect.succeed })),
  );

  const resubscribe = Queue.offer(resubscribes, undefined).pipe(Effect.asVoid);

  return { threadId, state, projections, live, resubscribe } satisfies ConversationThread;
});
