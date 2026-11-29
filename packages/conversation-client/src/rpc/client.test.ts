/**
 * t3's `client-runtime` `rpc/client.test.ts`, for the fork's requests and subscriptions over the
 * supervisor's current session. Its methods are the conversation's (`subscribeThread`,
 * `subscribeShell`, `searchThreadStream`), in place of t3's terminal metadata and server lifecycle
 * streams. Left behind with what they test: finite streaming commands (`runStream`) and the VCS
 * branch helpers. The last cases are the fork's own, for what t3's file does not check.
 */
import {
  AuthOrchestrationReadScope,
  EnvironmentAuthorizationError,
  EnvironmentId,
  ORCHESTRATION_V2_WS_METHODS,
  ThreadId,
} from '@consola/conversation';
import type {
  OrchestrationV2Command,
  OrchestrationV2ThreadStreamItem,
} from '@consola/conversation';
import { describe, expect, it } from '@effect/vitest';
import * as Cause from 'effect/Cause';
import * as Clock from 'effect/Clock';
import * as Deferred from 'effect/Deferred';
import * as Effect from 'effect/Effect';
import * as Fiber from 'effect/Fiber';
import * as Option from 'effect/Option';
import * as Queue from 'effect/Queue';
import * as Ref from 'effect/Ref';
import * as Schema from 'effect/Schema';
import * as Stream from 'effect/Stream';
import * as SubscriptionRef from 'effect/SubscriptionRef';
import * as TestClock from 'effect/testing/TestClock';
import * as RpcClientError from 'effect/rpc/RpcClientError';

import { AVAILABLE_CONNECTION_STATE, HostConnectionTarget } from '../connection/model.ts';
import type { PreparedConnection, SupervisorConnectionState } from '../connection/model.ts';
import * as EnvironmentSupervisor from '../connection/supervisor.ts';
import {
  EnvironmentRpcUnavailableError,
  request,
  subscribe,
  subscribeDynamicWithInput,
  subscribeDynamicWithSession,
} from './client.ts';
import { HOST_WS_METHODS } from './hostWire.ts';
import type { WsRpcProtocolClient } from './protocol.ts';
import type { RpcSession } from './session.ts';

const TARGET = new HostConnectionTarget({
  environmentId: EnvironmentId.make('session-sprocket'),
  label: "Sprocket's host",
});

const threadId = ThreadId.make('session-sprocket');

const decodeNumber = Schema.decodeUnknownEffect(Schema.Number);

const lostSocket = (message = 'socket closed') =>
  new RpcClientError.RpcClientError({
    reason: new RpcClientError.RpcClientDefect({ message, cause: new Error(message) }),
  });

function session(client: WsRpcProtocolClient): RpcSession {
  return {
    client,
    initialConfig: Effect.never,
    subscribeServerConfig: () => client[HOST_WS_METHODS.subscribeServerConfig]({}),
    ready: Effect.void,
    probe: Effect.void,
    inboundFrames: Effect.succeed(0),
    awaitingReply: Effect.succeed(false),
    closed: Effect.never,
  };
}

const makeHarness = Effect.fn('TestEnvironmentRpc.makeHarness')(function* () {
  const state = yield* SubscriptionRef.make<SupervisorConnectionState>(AVAILABLE_CONNECTION_STATE);
  const activeSession = yield* SubscriptionRef.make<Option.Option<RpcSession>>(Option.none());
  const prepared = yield* SubscriptionRef.make<Option.Option<PreparedConnection>>(Option.none());
  const retryCount = yield* Ref.make(0);
  const supervisor = EnvironmentSupervisor.EnvironmentSupervisor.of({
    target: TARGET,
    state,
    session: activeSession,
    prepared,
    connect: Effect.void,
    disconnect: Effect.void,
    retryNow: Ref.update(retryCount, (count) => count + 1),
  } satisfies EnvironmentSupervisor.EnvironmentSupervisor['Service']);
  return {
    activeSession,
    retryCount,
    supervisor,
  };
});

describe('environment RPC', () => {
  it.effect('switches durable subscriptions when the supervisor replaces the session', () =>
    Effect.gen(function* () {
      const subscriptions: string[] = [];
      const subscriptionChanges = yield* Queue.make<void>();
      const firstClient = {
        [ORCHESTRATION_V2_WS_METHODS.subscribeShell]: () => {
          subscriptions.push('first');
          Queue.offerUnsafe(subscriptionChanges, undefined);
          return Stream.never;
        },
      } as unknown as WsRpcProtocolClient;
      const secondClient = {
        [ORCHESTRATION_V2_WS_METHODS.subscribeShell]: () => {
          subscriptions.push('second');
          Queue.offerUnsafe(subscriptionChanges, undefined);
          return Stream.never;
        },
      } as unknown as WsRpcProtocolClient;
      const { activeSession, retryCount, supervisor } = yield* makeHarness();
      const awaitSubscriptions = Effect.fn('TestEnvironmentRpc.awaitSubscriptions')(function* (
        count: number,
      ) {
        for (;;) {
          if (subscriptions.length >= count) {
            return;
          }
          yield* Queue.take(subscriptionChanges);
        }
      });

      const subscriptionFiber = yield* subscribe(
        ORCHESTRATION_V2_WS_METHODS.subscribeShell,
        {},
      ).pipe(
        Stream.runDrain,
        Effect.provideService(EnvironmentSupervisor.EnvironmentSupervisor, supervisor),
        Effect.forkChild,
      );
      yield* SubscriptionRef.set(activeSession, Option.some(session(firstClient)));
      yield* awaitSubscriptions(1);
      yield* SubscriptionRef.set(activeSession, Option.some(session(secondClient)));
      yield* awaitSubscriptions(2);
      yield* Fiber.interrupt(subscriptionFiber);

      expect(subscriptions).toEqual(['first', 'second']);
      expect(yield* Ref.get(retryCount)).toBe(0);
    }),
  );

  it.effect('keeps the producer session on an old value buffered across a session switch', () =>
    Effect.gen(function* () {
      const firstSubscribed = yield* Deferred.make<void>();
      const secondSubscribed = yield* Deferred.make<void>();
      const firstValueBlocked = yield* Deferred.make<void>();
      const releaseFirstValue = yield* Deferred.make<void>();
      const firstValue = {
        source: 'first',
        index: 1,
      } as unknown as OrchestrationV2ThreadStreamItem;
      const bufferedFirstValue = {
        source: 'first',
        index: 2,
      } as unknown as OrchestrationV2ThreadStreamItem;
      const secondValue = {
        source: 'second',
        index: 1,
      } as unknown as OrchestrationV2ThreadStreamItem;
      const firstClient = {
        [ORCHESTRATION_V2_WS_METHODS.subscribeThread]: () =>
          Stream.fromEffect(Deferred.succeed(firstSubscribed, undefined)).pipe(
            Stream.drain,
            Stream.concat(Stream.fromIterable([firstValue, bufferedFirstValue])),
            Stream.concat(Stream.never),
          ),
      } as unknown as WsRpcProtocolClient;
      const secondClient = {
        [ORCHESTRATION_V2_WS_METHODS.subscribeThread]: () =>
          Stream.fromEffect(Deferred.succeed(secondSubscribed, undefined)).pipe(
            Stream.drain,
            Stream.concat(Stream.make(secondValue)),
            Stream.concat(Stream.never),
          ),
      } as unknown as WsRpcProtocolClient;
      const firstSession = session(firstClient);
      const secondSession = session(secondClient);
      const { activeSession, supervisor } = yield* makeHarness();

      const resultFiber = yield* subscribeDynamicWithSession(
        ORCHESTRATION_V2_WS_METHODS.subscribeThread,
        () => Effect.succeed({ threadId }),
      ).pipe(
        Stream.mapEffect(([producerSession, value]) =>
          value === firstValue
            ? Deferred.succeed(firstValueBlocked, undefined).pipe(
                Effect.andThen(Deferred.await(releaseFirstValue)),
                Effect.as([producerSession, value] as const),
              )
            : Effect.succeed([producerSession, value] as const),
        ),
        Stream.take(3),
        Stream.runCollect,
        Effect.provideService(EnvironmentSupervisor.EnvironmentSupervisor, supervisor),
        Effect.forkChild,
      );

      yield* SubscriptionRef.set(activeSession, Option.some(firstSession));
      yield* Deferred.await(firstSubscribed);
      yield* Deferred.await(firstValueBlocked);
      yield* SubscriptionRef.set(activeSession, Option.some(secondSession));
      yield* Deferred.await(secondSubscribed);
      yield* Deferred.succeed(releaseFirstValue, undefined);

      const result = yield* Fiber.join(resultFiber);
      expect(result).toEqual([
        [firstSession, firstValue],
        [firstSession, bufferedFirstValue],
        [secondSession, secondValue],
      ]);
    }),
  );

  it.effect('keeps durable subscriptions alive across a transport failure and new session', () =>
    Effect.gen(function* () {
      const subscriptions: string[] = [];
      const subscriptionChanges = yield* Queue.make<void>();
      const firstClient = {
        [ORCHESTRATION_V2_WS_METHODS.subscribeShell]: () => {
          subscriptions.push('first');
          Queue.offerUnsafe(subscriptionChanges, undefined);
          return Stream.fail(lostSocket());
        },
      } as unknown as WsRpcProtocolClient;
      const secondClient = {
        [ORCHESTRATION_V2_WS_METHODS.subscribeShell]: () => {
          subscriptions.push('second');
          Queue.offerUnsafe(subscriptionChanges, undefined);
          return Stream.never;
        },
      } as unknown as WsRpcProtocolClient;
      const { activeSession, retryCount, supervisor } = yield* makeHarness();

      const subscriptionFiber = yield* subscribe(
        ORCHESTRATION_V2_WS_METHODS.subscribeShell,
        {},
      ).pipe(
        Stream.runDrain,
        Effect.provideService(EnvironmentSupervisor.EnvironmentSupervisor, supervisor),
        Effect.forkChild,
      );
      yield* SubscriptionRef.set(activeSession, Option.some(session(firstClient)));
      while (subscriptions.length < 1) {
        yield* Queue.take(subscriptionChanges);
      }
      yield* SubscriptionRef.set(activeSession, Option.none());
      yield* SubscriptionRef.set(activeSession, Option.some(session(secondClient)));

      while (subscriptions.length < 2) {
        yield* Queue.take(subscriptionChanges);
      }
      // The pending same-session retry must not resubscribe the replaced session.
      yield* TestClock.adjust('1 minute');
      yield* Fiber.interrupt(subscriptionFiber);

      expect(subscriptions).toEqual(['first', 'second']);
      expect(yield* Ref.get(retryCount)).toBe(0);
    }),
  );

  // The session stays healthy (`closed` never resolves), as when one stream chunk fails to decode,
  // so the supervisor will not replace it and only resubscribing restores delivery.
  const resumesOnTheSameSession = Effect.fn('TestEnvironmentRpc.resumesOnTheSameSession')(
    function* (streamFailure: Stream.Stream<never, unknown>) {
      const resumedValue = { source: 'resumed' } as unknown as OrchestrationV2ThreadStreamItem;
      const firstSubscribed = yield* Deferred.make<void>();
      let subscriptions = 0;
      const client = {
        [ORCHESTRATION_V2_WS_METHODS.subscribeThread]: () => {
          subscriptions += 1;
          return subscriptions === 1
            ? Stream.fromEffect(Deferred.succeed(firstSubscribed, undefined)).pipe(
                Stream.drain,
                Stream.concat(streamFailure),
              )
            : Stream.make(resumedValue).pipe(Stream.concat(Stream.never));
        },
      } as unknown as WsRpcProtocolClient;
      const { activeSession, retryCount, supervisor } = yield* makeHarness();

      yield* SubscriptionRef.set(activeSession, Option.some(session(client)));
      const resultFiber = yield* subscribe(ORCHESTRATION_V2_WS_METHODS.subscribeThread, {
        threadId,
      }).pipe(
        Stream.runHead,
        Effect.timeoutOption('2 seconds'),
        Effect.provideService(EnvironmentSupervisor.EnvironmentSupervisor, supervisor),
        Effect.forkChild,
      );
      yield* Deferred.await(firstSubscribed);
      yield* TestClock.adjust('2 seconds');

      expect(
        yield* Fiber.join(resultFiber),
        'durable subscription stopped delivering after its stream ended on a healthy session',
      ).toEqual(Option.some(Option.some(resumedValue)));
      expect(subscriptions).toBe(2);
      expect(yield* Ref.get(retryCount)).toBe(0);
    },
  );

  it.effect('resubscribes on the same session after a transport failure', () =>
    resumesOnTheSameSession(Stream.fail(lostSocket('stream failed'))),
  );

  it.effect('resubscribes on the same session after a stream chunk fails to decode', () =>
    // Mirrors RpcClient, which decodes each chunk with `Effect.orDie`.
    resumesOnTheSameSession(
      Stream.fromEffect(decodeNumber('not a number').pipe(Effect.orDie)).pipe(Stream.drain),
    ),
  );

  it.effect(
    'backs off a same-session stream that keeps failing to decode after its first value',
    () =>
      Effect.gen(function* () {
        // Like the thread's stream: a valid value (a snapshot) arrives, then a chunk fails to decode.
        const value = { source: 'snapshot' } as unknown as OrchestrationV2ThreadStreamItem;
        const decodeDefect = decodeNumber('not a number').pipe(Effect.orDie);
        const subscriptions = yield* Queue.unbounded<{
          readonly session: 'first' | 'second';
          readonly at: number;
        }>();
        let secondSubscriptions = 0;
        const failingClient = (name: 'first' | 'second') =>
          ({
            [ORCHESTRATION_V2_WS_METHODS.subscribeThread]: () =>
              Stream.unwrap(
                Effect.gen(function* () {
                  yield* Queue.offer(subscriptions, {
                    session: name,
                    at: yield* Clock.currentTimeMillis,
                  });
                  if (name === 'second' && ++secondSubscriptions > 2) return Stream.never;
                  return Stream.make(value).pipe(
                    Stream.concat(Stream.fromEffect(decodeDefect).pipe(Stream.drain)),
                  );
                }),
              ),
          }) as unknown as WsRpcProtocolClient;
        const { activeSession, retryCount, supervisor } = yield* makeHarness();

        yield* SubscriptionRef.set(activeSession, Option.some(session(failingClient('first'))));
        const subscriptionFiber = yield* subscribe(
          ORCHESTRATION_V2_WS_METHODS.subscribeThread,
          { threadId },
          {
            onExpectedFailure: () => Effect.void,
            retryExpectedFailureAfter: '250 millis',
          },
        ).pipe(
          Stream.runDrain,
          Effect.provideService(EnvironmentSupervisor.EnvironmentSupervisor, supervisor),
          Effect.forkChild,
        );

        const expectedFirstSessionDelays = [250, 500, 1_000, 2_000, 4_000, 8_000, 16_000, 30_000];
        const firstSessionDelays: number[] = [];
        let previous = yield* Queue.take(subscriptions);
        for (const delay of expectedFirstSessionDelays) {
          yield* TestClock.adjust(delay);
          const next = yield* Queue.take(subscriptions);
          firstSessionDelays.push(next.at - previous.at);
          previous = next;
        }

        // A replacement session starts a fresh backoff.
        yield* SubscriptionRef.set(activeSession, Option.some(session(failingClient('second'))));
        const replaced = yield* Queue.take(subscriptions);
        yield* TestClock.adjust(250);
        const retried = yield* Queue.take(subscriptions);
        yield* Fiber.interrupt(subscriptionFiber);

        expect(
          firstSessionDelays,
          'same-session decode retries back off even though every attempt delivers a first value',
        ).toEqual(expectedFirstSessionDelays);
        expect([replaced.session, retried.session]).toEqual(['second', 'second']);
        expect(retried.at - replaced.at).toBe(250);
        expect(yield* Ref.get(retryCount)).toBe(0);
      }),
  );

  it.effect('surfaces domain subscription failures without reconnecting', () =>
    Effect.gen(function* () {
      const domainError = new Error('thread subscription rejected');
      const client = {
        [ORCHESTRATION_V2_WS_METHODS.subscribeShell]: () => Stream.fail(domainError),
      } as unknown as WsRpcProtocolClient;
      const { activeSession, retryCount, supervisor } = yield* makeHarness();

      yield* SubscriptionRef.set(activeSession, Option.some(session(client)));
      const error = yield* subscribe(ORCHESTRATION_V2_WS_METHODS.subscribeShell, {}).pipe(
        Stream.runDrain,
        Effect.provideService(EnvironmentSupervisor.EnvironmentSupervisor, supervisor),
        Effect.flip,
      );

      expect(error).toBe(domainError);
      expect(yield* Ref.get(retryCount)).toBe(0);
    }),
  );

  it.effect('keeps handled domain failures dormant until a replacement session arrives', () =>
    Effect.gen(function* () {
      const domainError = new Error('thread subscription rejected');
      const subscriptions: string[] = [];
      const subscriptionChanges = yield* Queue.make<void>();
      const observedFailures: Error[] = [];
      const failureObserved = yield* Deferred.make<void>();
      const firstClient = {
        [ORCHESTRATION_V2_WS_METHODS.subscribeShell]: () => {
          subscriptions.push('first');
          Queue.offerUnsafe(subscriptionChanges, undefined);
          return Stream.fail(domainError);
        },
      } as unknown as WsRpcProtocolClient;
      const secondClient = {
        [ORCHESTRATION_V2_WS_METHODS.subscribeShell]: () => {
          subscriptions.push('second');
          Queue.offerUnsafe(subscriptionChanges, undefined);
          return Stream.never;
        },
      } as unknown as WsRpcProtocolClient;
      const { activeSession, retryCount, supervisor } = yield* makeHarness();

      yield* SubscriptionRef.set(activeSession, Option.some(session(firstClient)));
      const subscriptionFiber = yield* subscribe(
        ORCHESTRATION_V2_WS_METHODS.subscribeShell,
        {},
        {
          onExpectedFailure: (cause) =>
            Effect.sync(() => {
              observedFailures.push(Cause.squash(cause) as Error);
              Deferred.doneUnsafe(failureObserved, Effect.void);
            }),
        },
      ).pipe(
        Stream.runDrain,
        Effect.provideService(EnvironmentSupervisor.EnvironmentSupervisor, supervisor),
        Effect.forkChild,
      );
      yield* Deferred.await(failureObserved);

      expect(subscriptions).toEqual(['first']);
      expect(observedFailures).toEqual([domainError]);

      yield* SubscriptionRef.set(activeSession, Option.some(session(secondClient)));
      while (subscriptions.length < 2) {
        yield* Queue.take(subscriptionChanges);
      }
      yield* Fiber.interrupt(subscriptionFiber);

      expect(subscriptions).toEqual(['first', 'second']);
      expect(yield* Ref.get(retryCount)).toBe(0);
    }),
  );

  it.effect.each(['input', 'stream'] as const)(
    'reports %s subscription defects and resubscribes on the next session',
    (where) =>
      Effect.gen(function* () {
        const defect = new Error('subscription invariant failed');
        let expectedFailureCount = 0;
        let inputs = 0;
        let streams = 0;
        const observedDefects: unknown[] = [];
        const defectObserved = yield* Deferred.make<void>();
        const resubscribed = yield* Deferred.make<void>();
        const firstClient = {
          [ORCHESTRATION_V2_WS_METHODS.subscribeShell]: () => {
            streams += 1;
            return where === 'stream' ? Stream.die(defect) : Stream.never;
          },
        } as unknown as WsRpcProtocolClient;
        const secondClient = {
          [ORCHESTRATION_V2_WS_METHODS.subscribeShell]: () => {
            Deferred.doneUnsafe(resubscribed, Effect.void);
            return Stream.never;
          },
        } as unknown as WsRpcProtocolClient;
        const { activeSession, supervisor } = yield* makeHarness();

        yield* SubscriptionRef.set(activeSession, Option.some(session(firstClient)));
        const subscriptionFiber = yield* subscribeDynamicWithSession(
          ORCHESTRATION_V2_WS_METHODS.subscribeShell,
          () =>
            Effect.suspend(() => {
              inputs += 1;
              return where === 'input' && inputs === 1 ? Effect.die(defect) : Effect.succeed({});
            }),
          {
            onDefect: (cause) =>
              Effect.sync(() => {
                observedDefects.push(Cause.squash(cause));
                Deferred.doneUnsafe(defectObserved, Effect.void);
              }),
            onExpectedFailure: () =>
              Effect.sync(() => {
                expectedFailureCount += 1;
              }),
            retryExpectedFailureAfter: '250 millis',
          },
        ).pipe(
          Stream.runDrain,
          Effect.provideService(EnvironmentSupervisor.EnvironmentSupervisor, supervisor),
          Effect.forkChild,
        );
        yield* Deferred.await(defectObserved);

        expect(inputs).toBe(1);
        expect(streams).toBe(where === 'input' ? 0 : 1);
        expect(expectedFailureCount).toBe(0);
        expect(observedDefects).toEqual([defect]);

        // Let the defect settle before the next session arrives, as it does on a real device.
        yield* TestClock.adjust('1 second');
        expect(subscriptionFiber.pollUnsafe()).toBeUndefined();
        yield* SubscriptionRef.set(activeSession, Option.some(session(secondClient)));
        yield* Deferred.await(resubscribed);
        yield* Fiber.interrupt(subscriptionFiber);

        expect(inputs).toBe(2);
      }),
  );
});

// The fork's own cases: what its conversation relies on that t3's file does not check.
describe("the conversation's requests and subscriptions", () => {
  it.effect('sends a request over the session live now, and fails while there is none', () =>
    Effect.gen(function* () {
      const sent: string[] = [];
      const clientNamed = (name: string) =>
        ({
          [ORCHESTRATION_V2_WS_METHODS.dispatchCommand]: () =>
            Effect.sync(() => {
              sent.push(name);
              return { sequence: sent.length };
            }),
        }) as unknown as WsRpcProtocolClient;
      const { activeSession, retryCount, supervisor } = yield* makeHarness();
      const dispatch = request(ORCHESTRATION_V2_WS_METHODS.dispatchCommand, {
        type: 'queue.resume',
        commandId: 'command:sprocket:1',
        threadId,
      } as unknown as OrchestrationV2Command).pipe(
        Effect.provideService(EnvironmentSupervisor.EnvironmentSupervisor, supervisor),
      );

      const unavailable = yield* Effect.flip(dispatch);
      expect(unavailable).toBeInstanceOf(EnvironmentRpcUnavailableError);
      expect(unavailable).toMatchObject({
        environmentId: TARGET.environmentId,
        message: "Sprocket's host is not connected.",
      });

      yield* SubscriptionRef.set(activeSession, Option.some(session(clientNamed('first'))));
      expect(yield* dispatch).toEqual({ sequence: 1 });
      yield* SubscriptionRef.set(activeSession, Option.some(session(clientNamed('second'))));
      expect(yield* dispatch).toEqual({ sequence: 2 });

      expect(sent).toEqual(['first', 'second']);
      // A request never asks the supervisor to reconnect.
      expect(yield* Ref.get(retryCount)).toBe(0);
    }),
  );

  it.effect(
    "tags each value with its attempt's input, a resubscribe on the same session included",
    () =>
      Effect.gen(function* () {
        const valueOf = (afterSequence: number) =>
          ({ afterSequence }) as unknown as OrchestrationV2ThreadStreamItem;
        const client = {
          [ORCHESTRATION_V2_WS_METHODS.subscribeThread]: (input: {
            readonly afterSequence?: number;
          }) => Stream.make(valueOf(input.afterSequence ?? 0)).pipe(Stream.concat(Stream.never)),
        } as unknown as WsRpcProtocolClient;
        const { activeSession, supervisor } = yield* makeHarness();
        const resubscribes = yield* Queue.unbounded<void>();
        const delivered = yield* Queue.unbounded<void>();
        // The sequence the follower has applied, as `followThread` keeps it.
        let applied = 0;

        yield* SubscriptionRef.set(activeSession, Option.some(session(client)));
        const resultFiber = yield* subscribeDynamicWithInput(
          ORCHESTRATION_V2_WS_METHODS.subscribeThread,
          () => Effect.sync(() => ({ threadId, afterSequence: applied })),
          { resubscribe: Stream.fromQueue(resubscribes) },
        ).pipe(
          Stream.tap(() =>
            Effect.sync(() => {
              applied += 5;
            }).pipe(Effect.andThen(Queue.offer(delivered, undefined))),
          ),
          Stream.take(3),
          Stream.runCollect,
          Effect.provideService(EnvironmentSupervisor.EnvironmentSupervisor, supervisor),
          Effect.forkChild,
        );
        yield* Queue.take(delivered);
        yield* Queue.offer(resubscribes, undefined);
        yield* Queue.take(delivered);
        yield* Queue.offer(resubscribes, undefined);

        const result = yield* Fiber.join(resultFiber);
        expect(result).toEqual([
          [{ threadId, afterSequence: 0 }, valueOf(0)],
          [{ threadId, afterSequence: 5 }, valueOf(5)],
          [{ threadId, afterSequence: 10 }, valueOf(10)],
        ]);
        // Each attempt's input is its own object, so a caller can tell attempts apart by it.
        expect(new Set(result.map(([input]) => input)).size).toBe(3);
      }),
  );

  it.effect(
    'leaves a search that lost its transport waiting for the next session, not the same one',
    () =>
      Effect.gen(function* () {
        const subscriptions: string[] = [];
        const subscriptionChanges = yield* Queue.unbounded<void>();
        const clientNamed = (name: string, stream: Stream.Stream<never, unknown>) =>
          ({
            [ORCHESTRATION_V2_WS_METHODS.searchThreadStream]: () => {
              subscriptions.push(name);
              Queue.offerUnsafe(subscriptionChanges, undefined);
              return stream;
            },
          }) as unknown as WsRpcProtocolClient;
        const { activeSession, supervisor } = yield* makeHarness();

        yield* SubscriptionRef.set(
          activeSession,
          Option.some(session(clientNamed('first', Stream.fail(lostSocket())))),
        );
        const searchFiber = yield* subscribe(ORCHESTRATION_V2_WS_METHODS.searchThreadStream, {
          threadId,
          query: 'catalog-portal',
        }).pipe(
          Stream.runDrain,
          Effect.provideService(EnvironmentSupervisor.EnvironmentSupervisor, supervisor),
          Effect.forkChild,
        );
        yield* Queue.take(subscriptionChanges);
        yield* TestClock.adjust('1 minute');

        expect(subscriptions).toEqual(['first']);
        expect(searchFiber.pollUnsafe()).toBeUndefined();

        yield* SubscriptionRef.set(
          activeSession,
          Option.some(session(clientNamed('second', Stream.never))),
        );
        yield* Queue.take(subscriptionChanges);
        yield* Fiber.interrupt(searchFiber);

        expect(subscriptions).toEqual(['first', 'second']);
      }),
  );

  it.effect('never retries an authorization failure on its own', () =>
    Effect.gen(function* () {
      let subscriptions = 0;
      const refused = new EnvironmentAuthorizationError({
        message: 'The pass does not grant reading the thread.',
        requiredScope: AuthOrchestrationReadScope,
      });
      const client = {
        [ORCHESTRATION_V2_WS_METHODS.subscribeThread]: () => {
          subscriptions += 1;
          return Stream.fail(refused);
        },
      } as unknown as WsRpcProtocolClient;
      const observed: unknown[] = [];
      const failureObserved = yield* Deferred.make<void>();
      const { activeSession, supervisor } = yield* makeHarness();

      yield* SubscriptionRef.set(activeSession, Option.some(session(client)));
      const subscriptionFiber = yield* subscribe(
        ORCHESTRATION_V2_WS_METHODS.subscribeThread,
        { threadId },
        {
          onExpectedFailure: (cause) =>
            Effect.sync(() => {
              observed.push(Cause.squash(cause));
              Deferred.doneUnsafe(failureObserved, Effect.void);
            }),
          retryExpectedFailureAfter: '250 millis',
        },
      ).pipe(
        Stream.runDrain,
        Effect.provideService(EnvironmentSupervisor.EnvironmentSupervisor, supervisor),
        Effect.forkChild,
      );
      yield* Deferred.await(failureObserved);
      // Without the rule, the retry would subscribe again after 250ms, and again after each wait.
      yield* TestClock.adjust('1 minute');
      yield* Fiber.interrupt(subscriptionFiber);

      expect(subscriptions).toBe(1);
      expect(observed).toEqual([refused]);
    }),
  );

  it.effect("follows the host's config through the session, not the raw client", () =>
    Effect.gen(function* () {
      const snapshot = { type: 'snapshot' };
      const calls: string[] = [];
      const client = {
        [HOST_WS_METHODS.subscribeServerConfig]: () => {
          calls.push('client');
          return Stream.never;
        },
      } as unknown as WsRpcProtocolClient;
      const { activeSession, supervisor } = yield* makeHarness();
      yield* SubscriptionRef.set(
        activeSession,
        Option.some({
          ...session(client),
          subscribeServerConfig: () => {
            calls.push('session');
            return Stream.make(snapshot) as unknown as ReturnType<
              RpcSession['subscribeServerConfig']
            >;
          },
        }),
      );

      const first = yield* subscribe(HOST_WS_METHODS.subscribeServerConfig, {}).pipe(
        Stream.runHead,
        Effect.provideService(EnvironmentSupervisor.EnvironmentSupervisor, supervisor),
      );

      expect(first).toEqual(Option.some(snapshot));
      expect(calls).toEqual(['session']);
    }),
  );
});
