import { EnvironmentId } from '@consola/conversation';
import { describe, expect, it } from '@effect/vitest';
import * as Cause from 'effect/Cause';
import * as Clock from 'effect/Clock';
import * as Deferred from 'effect/Deferred';
import * as Effect from 'effect/Effect';
import * as Exit from 'effect/Exit';
import * as Fiber from 'effect/Fiber';
import * as Layer from 'effect/Layer';
import * as Logger from 'effect/Logger';
import * as Option from 'effect/Option';
import * as Queue from 'effect/Queue';
import * as Random from 'effect/Random';
import * as Ref from 'effect/Ref';
import * as References from 'effect/References';
import * as Scope from 'effect/Scope';
import * as Stream from 'effect/Stream';
import * as SubscriptionRef from 'effect/SubscriptionRef';
import * as TestClock from 'effect/testing/TestClock';

import type { HostConfig } from '../rpc/hostWire.ts';
import type { WsRpcProtocolClient } from '../rpc/protocol.ts';
import type { RpcSession } from '../rpc/session.ts';
import * as Connectivity from './connectivity.ts';
import { ConnectionDriver } from './driver.ts';
import type { ConnectionDriverProgress, EnvironmentConnectionLease, RouteCheck } from './driver.ts';
import { ConnectionBlockedError, ConnectionTransientError, HostConnectionTarget } from './model.ts';
import type {
  ConnectionAttemptError,
  ConnectionTarget,
  NetworkStatus,
  PreparedConnection,
  SupervisorConnectionPhase,
  SupervisorConnectionState,
} from './model.ts';
import * as EnvironmentSupervisor from './supervisor.ts';
import * as Wakeups from './wakeups.ts';

const target = new HostConnectionTarget({
  environmentId: EnvironmentId.make('session-sprocket'),
  label: "Sprocket's host",
});

/** A session that stays up until `lost` is completed, then closes as a dropped socket. */
const sessionUntil = (lost: Deferred.Deferred<never, ConnectionAttemptError>): RpcSession =>
  ({
    initialConfig: Effect.never,
    ready: Effect.void,
    probe: Effect.void,
    inboundFrames: Effect.succeed(0),
    awaitingReply: Effect.succeed(false),
    closed: Deferred.await(lost),
  }) as unknown as RpcSession;

/**
 * A driver whose attempts answer, in order, from `outcomes` (the last one repeats), counting each
 * attempt in `attempts`.
 */
const driverOf = (
  attempts: Ref.Ref<number>,
  outcomes: ReadonlyArray<ConnectionAttemptError | RpcSession>,
) =>
  Layer.succeed(
    ConnectionDriver,
    ConnectionDriver.of({
      connect: Effect.fn('ConnectionDriver.connect')(function* () {
        const index = yield* Ref.getAndUpdate(attempts, (count) => count + 1);
        const outcome = outcomes[Math.min(index, outcomes.length - 1)]!;
        if (!('closed' in outcome)) return yield* outcome;
        return {
          prepared: {
            environmentId: target.environmentId,
            label: target.label,
            target,
            httpBaseUrl: null,
          },
          session: outcome,
        };
      }),
      // oxlint-disable-next-line require-yield -- an Effect.fn body with nothing to wait for
      checkHost: Effect.fn('ConnectionDriver.checkHost')(function* () {
        return 'unchecked' as const;
      }),
    }),
  );

const supervisorLayer = (driver: Layer.Layer<ConnectionDriver>) =>
  EnvironmentSupervisor.layer(target).pipe(
    Layer.provide(Layer.mergeAll(driver, Connectivity.layerUnknown, Wakeups.layerNone)),
  );

const phaseReached = Effect.fn('phaseReached')(function* (phase: SupervisorConnectionPhase) {
  const supervisor = yield* EnvironmentSupervisor.EnvironmentSupervisor;
  return yield* SubscriptionRef.changes(supervisor.state).pipe(
    Stream.filter((state) => state.phase === phase),
    Stream.runHead,
    Effect.map(Option.getOrThrow),
  );
});

const transient = new ConnectionTransientError({ reason: 'network', detail: 'unreachable' });
const refused = new ConnectionBlockedError({
  reason: 'authentication',
  detail: 'The environment credential is invalid.',
  hop: 'server',
});

// t3's cases (`client-runtime`'s `connection/supervisor.test.ts`), over a harness like t3's: a
// driver whose sessions' `ready`, `probe`, `initialConfig`, `inboundFrames`, `awaitingReply` and
// `closed` each test controls. t3 told its targets apart by route: its own server never parks on
// an offline report, and a loopback or LAN route answers quickly. The fork has one target kind,
// and a host beside the client (`local`) is both, so t3's primary and LAN cases run on `LOCAL`
// where that is what they check, and its relay, tailnet and public ones on `REMOTE`.

const REMOTE = target;
const LOCAL = new HostConnectionTarget({
  environmentId: target.environmentId,
  label: target.label,
  local: true,
});

function preparedFor(connectionTarget: ConnectionTarget): PreparedConnection {
  return {
    environmentId: connectionTarget.environmentId,
    label: connectionTarget.label,
    target: connectionTarget,
    httpBaseUrl: 'https://catalog-portal.sprocket.example.test',
  };
}

// The silent socket check reads the host's config first, so only a session whose config loads is
// ever judged silent (t3's `PROBE_CAPABLE_CONFIG`).
const HOST_CONFIG = {} as HostConfig;

function transientError(message = 'Connection failed.') {
  return new ConnectionTransientError({ reason: 'transport', detail: message });
}

function blockedError(message = 'Authentication required.') {
  return new ConnectionBlockedError({ reason: 'authentication', detail: message });
}

function awaitState(
  state: SubscriptionRef.SubscriptionRef<SupervisorConnectionState>,
  predicate: (value: SupervisorConnectionState) => boolean,
) {
  return SubscriptionRef.changes(state).pipe(
    Stream.filter(predicate),
    Stream.runHead,
    Effect.map(Option.getOrThrow),
  );
}

function recordLogs(logs: unknown[], annotations?: unknown[]) {
  return Logger.layer(
    [
      Logger.make(({ message, fiber }) => {
        logs.push(message);
        annotations?.push(fiber.getRef(References.CurrentLogAnnotations));
      }),
    ],
    { mergeWithExisting: false },
  );
}

const makeHarness = Effect.fn('TestConnectionHarness.make')(function* (options?: {
  readonly networkStatus?: NetworkStatus;
  readonly prepare?: (
    attempt: number,
    target: ConnectionTarget,
  ) => Effect.Effect<PreparedConnection, ConnectionAttemptError>;
  readonly ready?: (session: number) => Effect.Effect<void, ConnectionAttemptError>;
  readonly release?: (session: number) => Effect.Effect<void>;
  readonly probe?: (session: number) => Effect.Effect<void, ConnectionAttemptError>;
  readonly initialConfig?: (session: number) => Effect.Effect<HostConfig, ConnectionAttemptError>;
  readonly checkHost?: (prepared: PreparedConnection) => Effect.Effect<RouteCheck>;
  readonly inboundFrames?: Effect.Effect<number>;
  readonly awaitingReply?: (session: number) => Effect.Effect<boolean>;
}) {
  const networkStatus = yield* SubscriptionRef.make<NetworkStatus>(
    options?.networkStatus ?? 'online',
  );
  const prepareCount = yield* Ref.make(0);
  const sessionCount = yield* Ref.make(0);
  const releaseCount = yield* Ref.make(0);
  const wakeups = yield* SubscriptionRef.make<{
    readonly sequence: number;
    readonly reason: Wakeups.ConnectionWakeup;
  }>({ sequence: 0, reason: 'application-active' });
  const closedSessions = yield* Ref.make<
    ReadonlyArray<Deferred.Deferred<never, ConnectionAttemptError>>
  >([]);

  const connect = Effect.fn('TestConnectionDriver.connect')(function* (
    connectionTarget: ConnectionTarget,
    reportProgress: (progress: ConnectionDriverProgress) => Effect.Effect<void>,
  ) {
    yield* reportProgress({ stage: 'preparing' });
    const attempt = yield* Ref.updateAndGet(prepareCount, (count) => count + 1);
    const prepared = yield* options?.prepare?.(attempt, connectionTarget) ??
      Effect.succeed(preparedFor(connectionTarget));
    yield* reportProgress({ stage: 'opening', prepared });

    const sessionNumber = yield* Ref.updateAndGet(sessionCount, (count) => count + 1);
    const closed = yield* Deferred.make<never, ConnectionAttemptError>();
    yield* Ref.update(closedSessions, (sessions) => [...sessions, closed]);
    const session = yield* Effect.acquireRelease(
      Effect.succeed<RpcSession>({
        client: {} as WsRpcProtocolClient,
        initialConfig:
          options?.initialConfig?.(sessionNumber) ??
          Effect.die(new Error("No test here loads the host's config.")),
        subscribeServerConfig: () => Stream.never,
        ready: options?.ready?.(sessionNumber) ?? Effect.void,
        probe: options?.probe?.(sessionNumber) ?? Effect.void,
        inboundFrames: options?.inboundFrames ?? Effect.succeed(0),
        awaitingReply: options?.awaitingReply?.(sessionNumber) ?? Effect.succeed(false),
        closed: Deferred.await(closed),
      }),
      () =>
        Ref.update(releaseCount, (count) => count + 1).pipe(
          Effect.andThen(options?.release?.(sessionNumber) ?? Effect.void),
        ),
    );

    yield* reportProgress({ stage: 'synchronizing', prepared });
    yield* session.ready;
    return { prepared, session } satisfies EnvironmentConnectionLease;
  });

  const dependencies = Layer.mergeAll(
    Layer.succeed(Random.Random, {
      nextDoubleUnsafe: () => 1 - Number.EPSILON,
      nextIntUnsafe: () => 0,
    }),
    Connectivity.layer({
      status: SubscriptionRef.get(networkStatus),
      changes: SubscriptionRef.changes(networkStatus),
    }),
    Wakeups.layer({
      changes: SubscriptionRef.changes(wakeups).pipe(
        Stream.drop(1),
        Stream.map((event) => event.reason),
      ),
    }),
    Layer.succeed(
      ConnectionDriver,
      ConnectionDriver.of({
        connect,
        checkHost: Effect.fn('TestConnectionDriver.checkHost')(function* (
          prepared: PreparedConnection,
        ) {
          return yield* options?.checkHost?.(prepared) ?? Effect.succeed<RouteCheck>('unchecked');
        }),
      }),
    ),
  );

  return {
    dependencies,
    prepareCount,
    sessionCount,
    releaseCount,
    setNetworkStatus: (status: NetworkStatus) => SubscriptionRef.set(networkStatus, status),
    wake: (reason: Wakeups.ConnectionWakeup) =>
      SubscriptionRef.update(wakeups, (event) => ({ sequence: event.sequence + 1, reason })),
    closeLatestSession: Effect.fn('TestConnectionHarness.closeLatestSession')(function* (
      exit: Exit.Exit<never, ConnectionAttemptError> = Exit.fail(transientError('Session closed.')),
    ) {
      const latest = (yield* Ref.get(closedSessions)).at(-1);
      if (latest) yield* Deferred.done(latest, exit);
    }),
  };
});

// t3's harness for a socket that goes quiet: the first session's probe never answers, what was
// sent on it stays unanswered, its config loads, and its host answers a fresh request.
const makeSilentSocketHarness = Effect.fn('TestConnectionHarness.makeSilentSocket')(
  function* (options?: {
    readonly probe?: (session: number) => Effect.Effect<void, ConnectionAttemptError>;
    readonly checkHost?: (check: number) => RouteCheck;
    readonly awaitingReply?: (session: number) => boolean;
  }) {
    const hostChecks = yield* Ref.make<readonly string[]>([]);
    const harness = yield* makeHarness({
      initialConfig: () => Effect.succeed(HOST_CONFIG),
      probe: options?.probe ?? ((session) => (session === 1 ? Effect.never : Effect.void)),
      awaitingReply: (session) =>
        Effect.succeed(options?.awaitingReply?.(session) ?? session === 1),
      checkHost: (prepared) =>
        Ref.updateAndGet(hostChecks, (checks) => [...checks, prepared.target._tag]).pipe(
          Effect.map((checks) => options?.checkHost?.(checks.length) ?? 'answered'),
        ),
    });
    return { ...harness, hostChecks };
  },
);

describe('EnvironmentSupervisor', () => {
  it.effect('backs off after a failed attempt and connects on the next', () =>
    Effect.gen(function* () {
      const attempts = yield* Ref.make(0);
      const lost = yield* Deferred.make<never, ConnectionAttemptError>();
      yield* Effect.gen(function* () {
        const backoff = yield* phaseReached('backoff');
        expect(backoff.lastFailure).toBe(transient);
        expect(backoff.retryAt).not.toBeNull();
        yield* TestClock.adjust('3 seconds');
        const up = yield* phaseReached('connected');
        expect(up.attempt).toBe(2);
        const supervisor = yield* EnvironmentSupervisor.EnvironmentSupervisor;
        expect(Option.isSome(yield* SubscriptionRef.get(supervisor.session))).toBe(true);
      }).pipe(Effect.provide(supervisorLayer(driverOf(attempts, [transient, sessionUntil(lost)]))));
      expect(yield* Ref.get(attempts)).toBe(2);
    }),
  );

  it.effect('reconnects almost at once when a live session is lost', () =>
    Effect.gen(function* () {
      const attempts = yield* Ref.make(0);
      const lost = yield* Deferred.make<never, ConnectionAttemptError>();
      const next = yield* Deferred.make<never, ConnectionAttemptError>();
      yield* Effect.gen(function* () {
        yield* phaseReached('connected');
        yield* Deferred.fail(lost, transient);
        yield* phaseReached('backoff');
        yield* TestClock.adjust('250 millis');
        const again = yield* phaseReached('connected');
        expect(again.generation).toBe(2);
      }).pipe(
        Effect.provide(
          supervisorLayer(driverOf(attempts, [sessionUntil(lost), sessionUntil(next)])),
        ),
      );
      expect(yield* Ref.get(attempts)).toBe(2);
    }),
  );

  it.effect('parks on a refused pass until the app retries', () =>
    Effect.gen(function* () {
      const attempts = yield* Ref.make(0);
      const lost = yield* Deferred.make<never, ConnectionAttemptError>();
      yield* Effect.gen(function* () {
        const blocked = yield* phaseReached('blocked');
        expect(blocked.lastFailure).toBe(refused);
        yield* TestClock.adjust('10 minutes');
        expect(yield* Ref.get(attempts)).toBe(1);
        const supervisor = yield* EnvironmentSupervisor.EnvironmentSupervisor;
        yield* supervisor.retryNow;
        yield* phaseReached('connected');
      }).pipe(Effect.provide(supervisorLayer(driverOf(attempts, [refused, sessionUntil(lost)]))));
      expect(yield* Ref.get(attempts)).toBe(2);
    }),
  );

  it.effect('does not attempt a connection until it is desired', () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness();
      const supervisor = yield* EnvironmentSupervisor.make(REMOTE).pipe(
        Effect.provide(harness.dependencies),
      );

      expect((yield* SubscriptionRef.get(supervisor.state)).phase).toBe('available');
      expect(yield* Ref.get(harness.prepareCount)).toBe(0);
    }),
  );

  it.effect('does not let the initial connect signal cancel the first attempt', () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness();
      const supervisor = yield* EnvironmentSupervisor.make(REMOTE).pipe(
        Effect.provide(harness.dependencies),
      );

      yield* supervisor.connect;
      yield* awaitState(supervisor.state, (state) => state.phase === 'connected');

      expect(yield* Ref.get(harness.sessionCount)).toBe(1);
      expect(yield* Ref.get(harness.releaseCount)).toBe(0);
    }),
  );

  // Not one of t3's: a disconnect ends the session and clears what it published, and the next
  // connect starts a session of the next generation.
  it.effect('connects again after a disconnect, on the next generation', () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness();
      const supervisor = yield* EnvironmentSupervisor.make(REMOTE, {
        initiallyDesired: true,
      }).pipe(Effect.provide(harness.dependencies));

      yield* awaitState(
        supervisor.state,
        (state) => state.phase === 'connected' && state.generation === 1,
      );
      expect(Option.isSome(yield* SubscriptionRef.get(supervisor.session))).toBe(true);
      expect(Option.isSome(yield* SubscriptionRef.get(supervisor.prepared))).toBe(true);

      yield* supervisor.disconnect;
      const available = yield* awaitState(supervisor.state, (state) => state.phase === 'available');
      expect(available).toMatchObject({ desired: false, attempt: 0, generation: 1 });
      expect(Option.isNone(yield* SubscriptionRef.get(supervisor.session))).toBe(true);
      expect(Option.isNone(yield* SubscriptionRef.get(supervisor.prepared))).toBe(true);
      expect(yield* Ref.get(harness.releaseCount)).toBe(1);

      yield* supervisor.connect;
      const again = yield* awaitState(supervisor.state, (state) => state.phase === 'connected');
      expect(again).toMatchObject({ attempt: 1, generation: 2 });
      expect(yield* Ref.get(harness.sessionCount)).toBe(2);
      const session = Option.getOrThrow(yield* SubscriptionRef.get(supervisor.session));
      expect(yield* session.inboundFrames).toBe(0);
    }),
  );

  it.effect('waits while offline and connects immediately when the network returns', () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness({ networkStatus: 'offline' });
      const supervisor = yield* EnvironmentSupervisor.make(REMOTE, {
        initiallyDesired: true,
      }).pipe(Effect.provide(harness.dependencies));

      yield* awaitState(supervisor.state, (state) => state.phase === 'offline');
      expect(yield* Ref.get(harness.prepareCount)).toBe(0);

      yield* harness.setNetworkStatus('online');
      const ready = yield* awaitState(supervisor.state, (state) => state.phase === 'connected');

      expect(ready).toMatchObject({
        desired: true,
        network: 'online',
        phase: 'connected',
        attempt: 1,
        generation: 1,
        lastFailure: null,
      });
      expect(yield* Ref.get(harness.prepareCount)).toBe(1);
    }),
  );

  it.effect('explicit retry connects while the network still reports offline', () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness({
        networkStatus: 'offline',
        prepare: (_attempt, connectionTarget) =>
          Effect.sleep('1 second').pipe(Effect.as(preparedFor(connectionTarget))),
      });
      const supervisor = yield* EnvironmentSupervisor.make(REMOTE, {
        initiallyDesired: true,
      }).pipe(Effect.provide(harness.dependencies));

      yield* awaitState(supervisor.state, (state) => state.phase === 'offline');
      // The loop wakes on the earlier signal and takes the retry's flag while
      // RetryRequested is still queued, so that signal must not cancel the attempt.
      yield* supervisor.connect;
      yield* supervisor.retryNow;
      yield* TestClock.adjust('1 second');
      const settled = yield* awaitState(
        supervisor.state,
        (state) => state.phase === 'connected' || state.phase === 'offline',
      );

      expect(settled.phase).toBe('connected');
      expect(yield* Ref.get(harness.prepareCount)).toBe(1);
      expect(yield* Ref.get(harness.releaseCount)).toBe(0);
    }),
  );

  it.effect.each([
    { label: 'cancels connection setup', retry: false, phase: 'offline', sessions: 0 },
    { label: 'does not cancel an explicit retry', retry: true, phase: 'connected', sessions: 1 },
  ])('an offline report during setup $label', ({ retry, phase, sessions }) =>
    Effect.gen(function* () {
      const firstAttemptStarted = yield* Deferred.make<void>();
      const harness = yield* makeHarness({
        prepare: (_attempt, connectionTarget) =>
          Deferred.succeed(firstAttemptStarted, undefined).pipe(
            Effect.andThen(Effect.sleep('1 second')),
            Effect.as(preparedFor(connectionTarget)),
          ),
      });
      const supervisor = yield* EnvironmentSupervisor.make(REMOTE, {
        initiallyDesired: true,
      }).pipe(Effect.provide(harness.dependencies));

      yield* Deferred.await(firstAttemptStarted);
      if (retry) {
        yield* supervisor.retryNow;
      }
      yield* harness.setNetworkStatus('offline');
      yield* TestClock.adjust('1 second');
      const settled = yield* awaitState(
        supervisor.state,
        (state) => state.phase === 'connected' || state.phase === 'offline',
      );

      expect(settled.phase).toBe(phase);
      expect(yield* Ref.get(harness.sessionCount)).toBe(sessions);
    }),
  );

  // t3: "connects to the primary environment while the device reports offline".
  it.effect('connects to a local host while the device reports offline', () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness({ networkStatus: 'offline' });
      const supervisor = yield* EnvironmentSupervisor.make(LOCAL, {
        initiallyDesired: true,
      }).pipe(Effect.provide(harness.dependencies));

      const settled = yield* awaitState(
        supervisor.state,
        (state) => state.phase === 'connected' || state.phase === 'offline',
      );

      expect(settled).toMatchObject({
        phase: 'connected',
        network: 'unknown',
        attempt: 1,
        lastFailure: null,
      });
      expect(yield* Ref.get(harness.prepareCount)).toBe(1);
    }),
  );

  // t3: "keeps a primary attempt through an offline report and restarts it when the network returns".
  it.effect(
    "keeps a local host's attempt through an offline report and restarts it when the network returns",
    () =>
      Effect.gen(function* () {
        const started = yield* Deferred.make<void>();
        const harness = yield* makeHarness({
          prepare: (attempt, connectionTarget) =>
            attempt === 1
              ? Deferred.succeed(started, undefined).pipe(Effect.andThen(Effect.never))
              : Effect.succeed(preparedFor(connectionTarget)),
        });
        const supervisor = yield* EnvironmentSupervisor.make(LOCAL, {
          initiallyDesired: true,
        }).pipe(Effect.provide(harness.dependencies));

        yield* Deferred.await(started);
        yield* harness.setNetworkStatus('offline');
        yield* TestClock.adjust('1 second');
        expect(yield* Ref.get(harness.prepareCount)).toBe(1);

        yield* harness.setNetworkStatus('online');
        yield* awaitState(supervisor.state, (state) => state.phase === 'connected');
        expect(yield* Ref.get(harness.prepareCount)).toBe(2);
      }).pipe(Effect.provide(TestClock.layer())),
  );

  it.effect('keeps the latest failure visible throughout the next connection attempt', () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness({
        prepare: (attempt) =>
          attempt === 1 ? Effect.fail(transientError('The host timed out.')) : Effect.never,
      });
      const supervisor = yield* EnvironmentSupervisor.make(REMOTE, {
        initiallyDesired: true,
      }).pipe(Effect.provide(harness.dependencies));

      yield* awaitState(
        supervisor.state,
        (state) => state.phase === 'backoff' && state.attempt === 1,
      );
      yield* TestClock.adjust('3 seconds');

      const retrying = yield* awaitState(
        supervisor.state,
        (state) =>
          state.phase === 'connecting' && state.stage === 'preparing' && state.attempt === 2,
      );
      expect(retrying).toMatchObject({
        phase: 'connecting',
        stage: 'preparing',
        attempt: 2,
        lastFailure: {
          _tag: 'ConnectionTransientError',
          reason: 'transport',
          message: 'The host timed out.',
        },
      });
    }).pipe(Effect.provide(TestClock.layer())),
  );

  // Not one of t3's (its ladder test is the approval wait's): each failed attempt counts, and the
  // wait doubles from two seconds up to the five-minute ceiling.
  it.effect('backs off on a doubling ladder up to five minutes, counting each attempt', () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness({ prepare: () => Effect.fail(transientError()) });
      const supervisor = yield* EnvironmentSupervisor.make(REMOTE, {
        initiallyDesired: true,
      }).pipe(Effect.provide(harness.dependencies));

      const delays: number[] = [];
      for (let attempt = 1; attempt <= 10; attempt++) {
        const waiting = yield* awaitState(
          supervisor.state,
          (state) => state.phase === 'backoff' && state.attempt === attempt,
        );
        const delay = (waiting.retryAt ?? 0) - (yield* Clock.currentTimeMillis);
        delays.push(delay);
        yield* TestClock.adjust(delay - 1);
        expect(yield* Ref.get(harness.prepareCount)).toBe(attempt);
        yield* TestClock.adjust(1);
      }
      expect(delays).toEqual([
        2000, 4000, 8000, 16_000, 32_000, 64_000, 128_000, 256_000, 300_000, 300_000,
      ]);
    }).pipe(Effect.provide(TestClock.layer())),
  );

  it.effect('converts unexpected driver defects into retryable failures', () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness({
        prepare: (attempt, connectionTarget) =>
          attempt === 1
            ? Effect.die(new Error('Native transport defect.'))
            : Effect.succeed(preparedFor(connectionTarget)),
      });
      const logs: unknown[] = [];
      const annotations: unknown[] = [];
      const supervisor = yield* EnvironmentSupervisor.make(REMOTE, {
        initiallyDesired: true,
      }).pipe(Effect.provide(Layer.merge(harness.dependencies, recordLogs(logs, annotations))));

      const failed = yield* awaitState(
        supervisor.state,
        (state) => state.phase === 'backoff' && state.attempt === 1,
      );
      expect(failed).toMatchObject({
        lastFailure: {
          _tag: 'ConnectionTransientError',
          reason: 'transport',
          message: "Sprocket's host connection failed unexpectedly.",
        },
      });
      expect(logs).toEqual([['Connection attempt failed with an unexpected defect.']]);
      expect(annotations).toMatchObject([
        { 'environment.id': REMOTE.environmentId, errorName: 'Error' },
      ]);

      yield* TestClock.adjust('3 seconds');
      yield* awaitState(supervisor.state, (state) => state.phase === 'connected');
      expect(yield* Ref.get(harness.prepareCount)).toBe(2);
    }).pipe(Effect.provide(TestClock.layer())),
  );

  it.effect.each([
    {
      label: "the attempt's network-status read dies",
      firstPrepare: Effect.never,
      statusDefect: true,
      log: 'Connection attempt failed with an unexpected defect.',
    },
    {
      label: 'an attempt interrupts itself',
      firstPrepare: Effect.interrupt,
      statusDefect: false,
      log: 'Connection attempt failed with an unexpected interruption.',
    },
  ])('retries after $label', ({ firstPrepare, statusDefect, log }) =>
    Effect.gen(function* () {
      const harness = yield* makeHarness({
        prepare: (attempt, connectionTarget) =>
          attempt === 1 ? firstPrepare : Effect.succeed(preparedFor(connectionTarget)),
      });
      const statusReads = yield* Ref.make(0);
      const logs: unknown[] = [];
      const annotations: Array<Record<string, unknown>> = [];
      const supervisor = yield* EnvironmentSupervisor.make(REMOTE, {
        initiallyDesired: true,
      }).pipe(
        Effect.provideService(
          Connectivity.Connectivity,
          Connectivity.Connectivity.of({
            // The supervisor reads once at startup; the second read belongs to the first attempt.
            status: Ref.updateAndGet(statusReads, (count) => count + 1).pipe(
              Effect.flatMap((count) =>
                statusDefect && count === 2
                  ? Effect.die(new Error('Platform connectivity defect.'))
                  : Effect.succeed('online' as const),
              ),
            ),
            changes: Stream.never,
          }),
        ),
        Effect.provide(Layer.merge(harness.dependencies, recordLogs(logs, annotations))),
      );

      const failed = yield* awaitState(
        supervisor.state,
        (state) => state.phase === 'backoff' && state.attempt === 1,
      );
      expect(failed).toMatchObject({
        generation: 0,
        lastFailure: { _tag: 'ConnectionTransientError', reason: 'transport' },
      });
      expect(logs).toEqual([[log]]);
      expect(Object.hasOwn(annotations[0]!, 'errorType')).toBe(statusDefect);

      yield* TestClock.adjust('999 millis');
      expect(yield* Ref.get(harness.prepareCount)).toBe(1);
      yield* TestClock.adjust('2 seconds');
      yield* awaitState(supervisor.state, (state) => state.phase === 'connected');
      expect(yield* Ref.get(harness.prepareCount)).toBe(2);
    }).pipe(Effect.provide(TestClock.layer())),
  );

  it.effect.each([
    {
      label: 'is interrupted',
      closed: Exit.interrupt(),
      releaseDefect: false,
      log: 'Connection attempt failed with an unexpected interruption.',
    },
    {
      label: 'fails while interrupted',
      closed: Exit.failCause(
        Cause.combine(Cause.fail(transientError('Session closed.')), Cause.interrupt()),
      ),
      releaseDefect: false,
      log: null,
    },
    {
      label: 'closes while its release defects',
      closed: Exit.fail(transientError('Session closed.')),
      releaseDefect: true,
      log: 'Connection release failed with an unexpected defect.',
    },
  ])('reconnects soon after a stable session $label', ({ closed, releaseDefect, log }) =>
    Effect.gen(function* () {
      const harness = yield* makeHarness({
        prepare: (attempt, connectionTarget) =>
          attempt === 1
            ? Effect.fail(transientError())
            : Effect.succeed(preparedFor(connectionTarget)),
        release: (session) =>
          releaseDefect && session === 1
            ? Effect.die(new Error('Session release defect.'))
            : Effect.void,
      });
      const logs: unknown[] = [];
      const supervisor = yield* EnvironmentSupervisor.make(REMOTE, {
        initiallyDesired: true,
      }).pipe(Effect.provide(Layer.merge(harness.dependencies, recordLogs(logs))));

      yield* awaitState(supervisor.state, (state) => state.phase === 'backoff');
      yield* TestClock.adjust('2 seconds');
      yield* awaitState(
        supervisor.state,
        (state) => state.phase === 'connected' && state.generation === 1,
      );
      yield* TestClock.adjust('1 minute');
      yield* harness.closeLatestSession(closed);
      const lost = yield* awaitState(supervisor.state, (state) => state.phase !== 'connected');
      expect(logs).toEqual(log === null ? [] : [[log]]);
      expect(lost).toMatchObject({ phase: 'backoff', generation: 1 });
      expect(lost.retryAt).toBeLessThanOrEqual((yield* Clock.currentTimeMillis) + 250);

      yield* TestClock.adjust('250 millis');
      const replaced = yield* awaitState(supervisor.state, (state) => state.phase === 'connected');
      expect(replaced.generation).toBe(2);
    }).pipe(Effect.provide(TestClock.layer())),
  );

  it.effect(
    "does not reuse a live session's generation when its attempt defects after going live",
    () =>
      Effect.gen(function* () {
        const harness = yield* makeHarness({
          prepare: (attempt, connectionTarget) =>
            attempt === 1
              ? Effect.fail(transientError())
              : Effect.succeed(preparedFor(connectionTarget)),
        });
        let logCalls = 0;
        const supervisor = yield* EnvironmentSupervisor.make(REMOTE, {
          initiallyDesired: true,
        }).pipe(
          Effect.provide(
            Layer.merge(
              harness.dependencies,
              Logger.layer(
                [
                  // Logging the lost session's interruption throws, so the attempt itself defects.
                  Logger.make(() => {
                    logCalls += 1;
                    if (logCalls === 1) throw new Error('Logger defect.');
                  }),
                ],
                { mergeWithExisting: false },
              ),
            ),
          ),
        );

        yield* awaitState(supervisor.state, (state) => state.phase === 'backoff');
        yield* TestClock.adjust('2 seconds');
        yield* awaitState(
          supervisor.state,
          (state) => state.phase === 'connected' && state.generation === 1,
        );
        yield* harness.closeLatestSession(Exit.interrupt());
        const backoff = yield* awaitState(supervisor.state, (state) => state.phase === 'backoff');
        expect(backoff).toMatchObject({ generation: 1, lastFailure: null });

        yield* TestClock.adjust('4 seconds');
        const replaced = yield* awaitState(
          supervisor.state,
          (state) => state.phase === 'connected',
        );
        expect(replaced.generation).toBe(2);
      }).pipe(Effect.provide(TestClock.layer())),
  );

  it.effect('restarts the loop after a defect outside an attempt', () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness();
      const logs: unknown[] = [];
      let randomReads = 0;
      const supervisor = yield* EnvironmentSupervisor.make(REMOTE, {
        initiallyDesired: true,
      }).pipe(
        Effect.provideService(Random.Random, {
          // Both session losses below die here, so the second reaches the restart handler again.
          nextDoubleUnsafe: () => {
            randomReads += 1;
            if (randomReads <= 2) throw new Error('Random defect.');
            return 1 - Number.EPSILON;
          },
          nextIntUnsafe: () => 0,
        }),
        Effect.provide(Layer.merge(harness.dependencies, recordLogs(logs))),
      );

      yield* awaitState(
        supervisor.state,
        (state) => state.phase === 'connected' && state.generation === 1,
      );
      yield* harness.closeLatestSession();
      const restarted = yield* awaitState(supervisor.state, (state) => state.phase === 'backoff');
      expect(logs).toEqual([['Connection loop failed with an unexpected defect.']]);
      expect(restarted).toMatchObject({
        attempt: 1,
        generation: 1,
        lastFailure: { _tag: 'ConnectionTransientError', reason: 'transport' },
        retryAt: (yield* Clock.currentTimeMillis) + 300_000,
      });

      yield* TestClock.adjust('299999 millis');
      expect(yield* Ref.get(harness.sessionCount)).toBe(1);
      yield* TestClock.adjust('1 millis');
      const reconnected = yield* awaitState(
        supervisor.state,
        (state) => state.phase === 'connected',
      );
      expect(reconnected.generation).toBe(2);

      yield* harness.setNetworkStatus('offline');
      yield* harness.closeLatestSession();
      const offline = yield* awaitState(supervisor.state, (state) => state.phase !== 'connected');
      expect(offline).toMatchObject({
        phase: 'offline',
        attempt: 1,
        lastFailure: { _tag: 'ConnectionTransientError', reason: 'transport' },
      });

      yield* supervisor.retryNow;
      const retried = yield* awaitState(supervisor.state, (state) => state.phase === 'connected');
      expect(retried.generation).toBe(3);
    }).pipe(Effect.provide(TestClock.layer())),
  );

  it.effect.each(['connecting', 'connected'] as const)(
    'stops attempting when its scope closes while %s',
    (phase) =>
      Effect.gen(function* () {
        const preparing = yield* Deferred.make<void>();
        const harness = yield* makeHarness({
          prepare: (_attempt, connectionTarget) =>
            Deferred.succeed(preparing, undefined).pipe(
              Effect.andThen(
                phase === 'connected'
                  ? Effect.succeed(preparedFor(connectionTarget))
                  : Effect.never,
              ),
            ),
        });
        const logs: unknown[] = [];
        const scope = yield* Scope.make();
        const supervisor = yield* EnvironmentSupervisor.make(REMOTE, {
          initiallyDesired: true,
        }).pipe(
          Effect.provide(Layer.merge(harness.dependencies, recordLogs(logs))),
          Scope.provide(scope),
        );

        yield* Deferred.await(preparing);
        yield* awaitState(supervisor.state, (state) => state.phase === phase);
        // Yielding between finalizers lets the loop run if the queue shuts down before its interrupt.
        yield* Scope.close(scope, Exit.void).pipe(
          Effect.provideService(References.MaxOpsBeforeYield, 1),
        );
        yield* TestClock.adjust('10 minutes');
        expect(logs).toEqual([]);
        expect(yield* Ref.get(harness.prepareCount)).toBe(1);
      }).pipe(Effect.provide(TestClock.layer())),
  );

  it.effect('explicit retry interrupts the current backoff', () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness({
        prepare: (attempt, connectionTarget) =>
          attempt === 1
            ? Effect.fail(transientError())
            : Effect.succeed(preparedFor(connectionTarget)),
      });
      const supervisor = yield* EnvironmentSupervisor.make(REMOTE, {
        initiallyDesired: true,
      }).pipe(Effect.provide(harness.dependencies));

      yield* awaitState(supervisor.state, (state) => state.phase === 'backoff');
      yield* supervisor.retryNow;
      yield* awaitState(supervisor.state, (state) => state.phase === 'connected');

      expect(yield* Ref.get(harness.prepareCount)).toBe(2);
    }),
  );

  it.effect.each([
    { label: 'fails', cause: Cause.fail(blockedError()) },
    {
      label: 'fails while interrupted',
      cause: Cause.combine(Cause.fail(blockedError()), Cause.interrupt()),
    },
  ])(
    'keeps a blocked host that $label idle until an external signal requests another attempt',
    ({ cause }) =>
      Effect.gen(function* () {
        const harness = yield* makeHarness();
        const driver = yield* ConnectionDriver.pipe(Effect.provide(harness.dependencies));
        const connects = yield* Ref.make(0);
        const supervisor = yield* EnvironmentSupervisor.make(REMOTE, {
          initiallyDesired: true,
        }).pipe(
          // The driver keeps only the typed error of a failed attempt, so the cause is mixed here.
          Effect.provideService(ConnectionDriver, {
            ...driver,
            connect: (connectionTarget, reportProgress) =>
              Ref.updateAndGet(connects, (count) => count + 1).pipe(
                Effect.flatMap((count) =>
                  count === 1
                    ? Effect.failCause(cause)
                    : driver.connect(connectionTarget, reportProgress),
                ),
              ),
          }),
          Effect.provide(harness.dependencies),
        );

        const failed = yield* awaitState(supervisor.state, (state) => state.lastFailure !== null);
        expect(failed).toMatchObject({
          phase: 'blocked',
          lastFailure: { _tag: 'ConnectionBlockedError', detail: 'Authentication required.' },
        });
        yield* TestClock.adjust('1 hour');
        expect(yield* Ref.get(connects)).toBe(1);

        yield* supervisor.retryNow;
        yield* awaitState(supervisor.state, (state) => state.phase === 'connected');
        expect(yield* Ref.get(connects)).toBe(2);
      }).pipe(Effect.provide(TestClock.layer())),
  );

  it.effect('retries a blocked connection when platform credentials change', () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness({
        prepare: (attempt, connectionTarget) =>
          attempt === 1
            ? Effect.fail(blockedError())
            : Effect.succeed(preparedFor(connectionTarget)),
      });
      const supervisor = yield* EnvironmentSupervisor.make(REMOTE, {
        initiallyDesired: true,
      }).pipe(Effect.provide(harness.dependencies));

      yield* awaitState(supervisor.state, (state) => state.phase === 'blocked');
      yield* harness.wake('credentials-changed');
      yield* awaitState(supervisor.state, (state) => state.phase === 'connected');

      expect(yield* Ref.get(harness.prepareCount)).toBe(2);
    }),
  );

  // Not one of t3's: a network change is the third signal that ends a blocked connection's wait.
  it.effect('retries a blocked connection when the network changes', () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness({
        prepare: (attempt, connectionTarget) =>
          attempt === 1
            ? Effect.fail(blockedError())
            : Effect.succeed(preparedFor(connectionTarget)),
      });
      const supervisor = yield* EnvironmentSupervisor.make(REMOTE, {
        initiallyDesired: true,
      }).pipe(Effect.provide(harness.dependencies));

      yield* awaitState(supervisor.state, (state) => state.phase === 'blocked');
      yield* TestClock.adjust('1 hour');
      expect(yield* Ref.get(harness.prepareCount)).toBe(1);

      yield* harness.setNetworkStatus('offline');
      yield* awaitState(supervisor.state, (state) => state.phase === 'offline');
      expect(yield* Ref.get(harness.prepareCount)).toBe(1);
      yield* harness.setNetworkStatus('online');
      yield* awaitState(supervisor.state, (state) => state.phase === 'connected');
      expect(yield* Ref.get(harness.prepareCount)).toBe(2);
    }).pipe(Effect.provide(TestClock.layer())),
  );

  it.effect('does not let platform wakeups reset an in-flight attempt', () =>
    Effect.gen(function* () {
      const firstAttemptStarted = yield* Deferred.make<void>();
      const harness = yield* makeHarness({
        prepare: () =>
          Deferred.succeed(firstAttemptStarted, undefined).pipe(Effect.andThen(Effect.never)),
      });
      const supervisor = yield* EnvironmentSupervisor.make(REMOTE, {
        initiallyDesired: true,
      }).pipe(Effect.provide(harness.dependencies));

      yield* Deferred.await(firstAttemptStarted);
      yield* Effect.all(
        [
          harness.wake('credentials-changed'),
          harness.wake('application-active'),
          harness.wake('credentials-changed'),
        ],
        { concurrency: 'unbounded' },
      );
      yield* Effect.yieldNow;

      expect(yield* Ref.get(harness.prepareCount)).toBe(1);

      yield* TestClock.adjust('15 seconds');
      const retrying = yield* awaitState(
        supervisor.state,
        (state) => state.phase === 'backoff' && state.attempt === 1,
      );

      expect(retrying).toMatchObject({
        lastFailure: {
          _tag: 'ConnectionTransientError',
          reason: 'timeout',
          message: "Sprocket's host did not respond during connection setup.",
        },
      });
      expect(yield* Ref.get(harness.prepareCount)).toBe(1);
      expect(yield* Ref.get(harness.sessionCount)).toBe(0);
    }).pipe(Effect.provide(TestClock.layer())),
  );

  // t3: "times out an SSH route that stops answering after a slow preparation". The fork has no
  // SSH clock that pauses while preparing, but an attempt that reached synchronizing still gets
  // the snapshot's 75 seconds on top of the setup's 15.
  it.effect('times out a host that stops answering while it synchronizes', () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness({ ready: () => Effect.never });
      const supervisor = yield* EnvironmentSupervisor.make(REMOTE, {
        initiallyDesired: true,
      }).pipe(Effect.provide(harness.dependencies));

      yield* awaitState(
        supervisor.state,
        (state) => state.phase === 'connecting' && state.stage === 'synchronizing',
      );
      yield* TestClock.adjust('89999 millis');
      expect((yield* SubscriptionRef.get(supervisor.state)).phase).toBe('connecting');

      const firstFailure = yield* awaitState(
        supervisor.state,
        (state) => state.phase === 'backoff',
      ).pipe(Effect.forkChild({ startImmediately: true }));
      yield* TestClock.adjust('1 millis');

      expect(yield* Fiber.join(firstFailure)).toMatchObject({
        attempt: 1,
        lastFailure: {
          _tag: 'ConnectionTransientError',
          reason: 'timeout',
          message: "Sprocket's host did not respond during connection setup.",
        },
      });
      expect(yield* Ref.get(harness.releaseCount)).toBe(1);
    }).pipe(Effect.provide(TestClock.layer())),
  );

  it.effect('treats an involuntary session close as transient and reconnects', () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness();
      const supervisor = yield* EnvironmentSupervisor.make(REMOTE, {
        initiallyDesired: true,
      }).pipe(Effect.provide(harness.dependencies));

      yield* awaitState(supervisor.state, (state) => state.phase === 'connected');
      yield* harness.closeLatestSession();
      yield* awaitState(
        supervisor.state,
        (state) => state.phase === 'backoff' && state.attempt === 1,
      );
      expect(Option.isNone(yield* SubscriptionRef.get(supervisor.prepared))).toBe(true);
      expect(Option.isNone(yield* SubscriptionRef.get(supervisor.session))).toBe(true);

      yield* TestClock.adjust('250 millis');
      yield* awaitState(
        supervisor.state,
        (state) => state.phase === 'connected' && state.generation === 2,
      );

      expect(yield* Ref.get(harness.sessionCount)).toBe(2);
      expect(Option.isSome(yield* SubscriptionRef.get(supervisor.prepared))).toBe(true);
      expect(Option.isSome(yield* SubscriptionRef.get(supervisor.session))).toBe(true);
    }).pipe(Effect.provide(TestClock.layer())),
  );

  // t3 reads this through its `presentConnectionState`, which the fork leaves behind: a view shows
  // no error while the state carries no failure.
  it.effect('does not report a session lost while suspended as a failed connection', () =>
    Effect.gen(function* () {
      const allowReconnect = yield* Deferred.make<void>();
      const harness = yield* makeHarness({
        prepare: (attempt, connectionTarget) =>
          attempt === 2
            ? Deferred.await(allowReconnect).pipe(Effect.as(preparedFor(connectionTarget)))
            : Effect.succeed(preparedFor(connectionTarget)),
      });
      const supervisor = yield* EnvironmentSupervisor.make(REMOTE, {
        initiallyDesired: true,
      }).pipe(Effect.provide(harness.dependencies));

      yield* awaitState(supervisor.state, (state) => state.phase === 'connected');
      // The OS killed the socket while the app was suspended; its close arrives
      // before the app reports it is active again.
      yield* harness.closeLatestSession();
      const waiting = yield* awaitState(supervisor.state, (state) => state.phase === 'backoff');
      expect(waiting.lastFailure).toBeNull();

      yield* harness.wake('application-active');
      const replacing = yield* awaitState(
        supervisor.state,
        (state) => state.phase === 'connecting' && state.stage === 'preparing',
      );
      expect(replacing.lastFailure).toBeNull();

      yield* Deferred.succeed(allowReconnect, undefined);
      yield* awaitState(
        supervisor.state,
        (state) => state.phase === 'connected' && state.generation === 2,
      );
    }).pipe(Effect.provide(TestClock.layer())),
  );

  // t3 ran this on a LAN route, which answers quickly; here that is a host beside the client.
  it.effect('restarts the retry ladder when a resume replaces a silent socket', () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness({
        initialConfig: () => Effect.succeed(HOST_CONFIG),
        probe: (session) => (session === 2 ? Effect.never : Effect.void),
        checkHost: () => Effect.succeed('answered'),
      });
      const supervisor = yield* EnvironmentSupervisor.make(LOCAL, {
        initiallyDesired: true,
      }).pipe(Effect.provide(harness.dependencies));

      yield* awaitState(supervisor.state, (state) => state.phase === 'connected');
      yield* harness.closeLatestSession();
      yield* awaitState(
        supervisor.state,
        (state) => state.phase === 'backoff' && state.attempt === 1,
      );
      yield* TestClock.adjust('2 seconds');
      yield* awaitState(
        supervisor.state,
        (state) => state.phase === 'connected' && state.generation === 2 && state.attempt === 2,
      );

      yield* harness.wake('application-active-long');
      yield* TestClock.adjust('500 millis');
      yield* awaitState(
        supervisor.state,
        (state) => state.phase === 'connected' && state.generation === 3 && state.attempt === 1,
      );
    }).pipe(Effect.provide(TestClock.layer())),
  );

  it.effect('restarts the retry ladder when a long resume interrupts connection setup', () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness({
        prepare: (attempt, connectionTarget) =>
          attempt === 2 ? Effect.never : Effect.succeed(preparedFor(connectionTarget)),
      });
      const supervisor = yield* EnvironmentSupervisor.make(REMOTE, {
        initiallyDesired: true,
      }).pipe(Effect.provide(harness.dependencies));

      yield* awaitState(supervisor.state, (state) => state.phase === 'connected');
      yield* harness.closeLatestSession();
      yield* awaitState(
        supervisor.state,
        (state) => state.phase === 'backoff' && state.attempt === 1,
      );
      yield* TestClock.adjust('3 seconds');
      yield* awaitState(
        supervisor.state,
        (state) => state.phase === 'connecting' && state.attempt === 2,
      );

      yield* harness.wake('application-active-long');
      yield* awaitState(
        supervisor.state,
        (state) => state.phase === 'connected' && state.generation === 2 && state.attempt === 1,
      );
    }).pipe(Effect.provide(TestClock.layer())),
  );

  it.effect('probes the active session without reconnecting on application activation', () =>
    Effect.gen(function* () {
      const probeCount = yield* Ref.make(0);
      const probeCalled = yield* Deferred.make<void>();
      const harness = yield* makeHarness({
        probe: () =>
          Ref.update(probeCount, (count) => count + 1).pipe(
            Effect.andThen(Deferred.succeed(probeCalled, undefined)),
          ),
      });
      const supervisor = yield* EnvironmentSupervisor.make(REMOTE, {
        initiallyDesired: true,
      }).pipe(Effect.provide(harness.dependencies));

      yield* awaitState(supervisor.state, (state) => state.phase === 'connected');
      yield* harness.wake('application-active');
      yield* Deferred.await(probeCalled);

      expect(yield* Ref.get(probeCount)).toBe(1);
      expect(yield* Ref.get(harness.sessionCount)).toBe(1);
      expect(yield* Ref.get(harness.releaseCount)).toBe(0);
      expect((yield* SubscriptionRef.get(supervisor.state)).phase).toBe('connected');
    }),
  );

  // t3: "keeps a live mobile session after a long background resume".
  it.effect('keeps a live session after a long background resume', () =>
    Effect.gen(function* () {
      const probeCount = yield* Ref.make(0);
      const harness = yield* makeHarness({
        probe: () => Ref.update(probeCount, (count) => count + 1),
      });
      const supervisor = yield* EnvironmentSupervisor.make(REMOTE, {
        initiallyDesired: true,
      }).pipe(Effect.provide(harness.dependencies));

      yield* awaitState(supervisor.state, (state) => state.phase === 'connected');
      yield* harness.wake('application-active-long');
      yield* TestClock.adjust('5 seconds');

      expect(yield* Ref.get(probeCount)).toBe(1);
      expect(yield* Ref.get(harness.sessionCount)).toBe(1);
      expect(yield* SubscriptionRef.get(supervisor.state)).toMatchObject({
        phase: 'connected',
        generation: 1,
      });
    }).pipe(Effect.provide(TestClock.layer())),
  );

  // t3: "replaces a LAN socket that stays silent while its host answers afresh (%s)".
  it.effect.each(['application-active-probe', 'application-active-long'] as const)(
    "replaces a local host's socket that stays silent while its host answers afresh (%s)",
    (wakeup) =>
      Effect.gen(function* () {
        const harness = yield* makeSilentSocketHarness();
        const supervisor = yield* EnvironmentSupervisor.make(LOCAL, {
          initiallyDesired: true,
        }).pipe(Effect.provide(harness.dependencies));

        yield* awaitState(supervisor.state, (state) => state.phase === 'connected');
        yield* harness.wake(wakeup);
        yield* TestClock.adjust('499 millis');
        expect(yield* Ref.get(harness.sessionCount)).toBe(1);

        yield* TestClock.adjust('1 millis');
        yield* awaitState(
          supervisor.state,
          (state) => state.phase === 'connected' && state.generation === 2,
        );
        expect(yield* Ref.get(harness.hostChecks)).toEqual(['HostConnectionTarget']);
        expect(yield* Ref.get(harness.releaseCount)).toBe(1);
      }).pipe(Effect.provide(TestClock.layer())),
  );

  it.effect('replaces a remote socket only after 2.5 seconds of silence', () =>
    Effect.gen(function* () {
      const harness = yield* makeSilentSocketHarness();
      const supervisor = yield* EnvironmentSupervisor.make(REMOTE, {
        initiallyDesired: true,
      }).pipe(Effect.provide(harness.dependencies));

      yield* awaitState(supervisor.state, (state) => state.phase === 'connected');
      yield* harness.wake('application-active-probe');
      yield* TestClock.adjust('2499 millis');
      expect(yield* Ref.get(harness.sessionCount)).toBe(1);

      yield* TestClock.adjust('1 millis');
      yield* awaitState(
        supervisor.state,
        (state) => state.phase === 'connected' && state.generation === 2,
      );
      expect(yield* Ref.get(harness.hostChecks)).toEqual(['HostConnectionTarget']);
    }).pipe(Effect.provide(TestClock.layer())),
  );

  // A socket stalls in the foreground (no wakeup, retry or network change) while its host keeps
  // answering fresh requests. t3: "replaces a tailnet socket that goes silent while connected,
  // before the ping timeout".
  it.effect(
    'replaces a remote socket that goes silent while connected, before the ping timeout',
    () =>
      Effect.gen(function* () {
        const harness = yield* makeSilentSocketHarness();
        const supervisor = yield* EnvironmentSupervisor.make(REMOTE, {
          initiallyDesired: true,
        }).pipe(Effect.provide(harness.dependencies));

        yield* awaitState(supervisor.state, (state) => state.phase === 'connected');
        // Well under PING_TIMEOUT (15 s), which is all that catches it otherwise.
        yield* TestClock.adjust('10 seconds');

        expect(yield* Ref.get(harness.hostChecks)).toContain('HostConnectionTarget');
        expect(yield* Ref.get(harness.sessionCount)).toBe(2);
      }).pipe(Effect.provide(TestClock.layer())),
  );

  it.effect('replaces a silent remote socket without the wait after a long resume', () =>
    Effect.gen(function* () {
      const harness = yield* makeSilentSocketHarness();
      const supervisor = yield* EnvironmentSupervisor.make(REMOTE, {
        initiallyDesired: true,
      }).pipe(Effect.provide(harness.dependencies));

      yield* awaitState(supervisor.state, (state) => state.phase === 'connected');
      yield* harness.wake('application-active-long');
      yield* TestClock.adjust('499 millis');
      expect(yield* Ref.get(harness.sessionCount)).toBe(1);

      yield* TestClock.adjust('1 millis');
      yield* awaitState(
        supervisor.state,
        (state) => state.phase === 'connected' && state.generation === 2,
      );
    }).pipe(Effect.provide(TestClock.layer())),
  );

  // t3 ran this on a LAN route, which parks on an offline report and answers quickly. A host that
  // parks is a remote one here, so the socket must stay silent its 2.5 seconds first.
  it.effect('replaces a silent socket even while the network reports offline', () =>
    Effect.gen(function* () {
      const harness = yield* makeSilentSocketHarness();
      const supervisor = yield* EnvironmentSupervisor.make(REMOTE, {
        initiallyDesired: true,
      }).pipe(Effect.provide(harness.dependencies));

      yield* awaitState(supervisor.state, (state) => state.phase === 'connected');
      yield* harness.setNetworkStatus('offline');
      yield* TestClock.adjust('2499 millis');
      expect(yield* Ref.get(harness.sessionCount)).toBe(1);

      yield* TestClock.adjust('1 millis');
      const replaced = yield* awaitState(
        supervisor.state,
        (state) => state.phase === 'connected' && state.generation === 2,
      );
      expect(replaced.network).toBe('offline');
    }).pipe(Effect.provide(TestClock.layer())),
  );

  // t3: "checks the primary environment's socket when the device reports offline".
  it.effect("checks a local host's socket when the device reports offline", () =>
    Effect.gen(function* () {
      const harness = yield* makeSilentSocketHarness();
      const supervisor = yield* EnvironmentSupervisor.make(LOCAL, {
        initiallyDesired: true,
      }).pipe(Effect.provide(harness.dependencies));

      yield* awaitState(supervisor.state, (state) => state.phase === 'connected');
      yield* harness.setNetworkStatus('offline');
      yield* TestClock.adjust('500 millis');
      yield* awaitState(
        supervisor.state,
        (state) => state.phase === 'connected' && state.generation === 2,
      );
    }).pipe(Effect.provide(TestClock.layer())),
  );

  it.effect('replaces a remote socket after a long resume while the network reports offline', () =>
    Effect.gen(function* () {
      const harness = yield* makeSilentSocketHarness();
      const supervisor = yield* EnvironmentSupervisor.make(REMOTE, {
        initiallyDesired: true,
      }).pipe(Effect.provide(harness.dependencies));

      yield* awaitState(supervisor.state, (state) => state.phase === 'connected');
      yield* harness.setNetworkStatus('offline');
      yield* harness.wake('application-active-long');
      yield* TestClock.adjust('2500 millis');
      yield* awaitState(
        supervisor.state,
        (state) => state.phase === 'connected' && state.generation === 2,
      );
    }).pipe(Effect.provide(TestClock.layer())),
  );

  it.effect('checks the host afresh when the network changes after a frame', () =>
    Effect.gen(function* () {
      const frames = yield* Ref.make(0);
      const harness = yield* makeHarness({
        initialConfig: () => Effect.succeed(HOST_CONFIG),
        probe: (session) => (session === 1 ? Effect.never : Effect.void),
        inboundFrames: Ref.get(frames),
        checkHost: () => Effect.succeed('answered'),
      });
      const supervisor = yield* EnvironmentSupervisor.make(REMOTE, {
        initiallyDesired: true,
      }).pipe(Effect.provide(harness.dependencies));

      yield* awaitState(supervisor.state, (state) => state.phase === 'connected');
      yield* harness.wake('application-active-probe');
      yield* TestClock.adjust('1 second');
      yield* harness.wake('network-changed');
      yield* TestClock.adjust('500 millis');
      yield* Ref.update(frames, (count) => count + 1);
      // The running check sees the frame at 1.6 s, so a fresh one starts then.
      yield* TestClock.adjust('2599 millis');
      expect(yield* Ref.get(harness.sessionCount)).toBe(1);

      yield* TestClock.adjust('1 millis');
      yield* awaitState(
        supervisor.state,
        (state) => state.phase === 'connected' && state.generation === 2,
      );
    }).pipe(Effect.provide(TestClock.layer())),
  );

  it.effect("keeps a running check's window when the network changes during a long resume", () =>
    Effect.gen(function* () {
      const harness = yield* makeSilentSocketHarness();
      const supervisor = yield* EnvironmentSupervisor.make(REMOTE, {
        initiallyDesired: true,
      }).pipe(Effect.provide(harness.dependencies));

      yield* awaitState(supervisor.state, (state) => state.phase === 'connected');
      yield* harness.wake('application-active-long');
      yield* TestClock.adjust('1 second');
      yield* harness.wake('network-changed');
      yield* harness.setNetworkStatus('offline');
      yield* TestClock.adjust('1500 millis');
      yield* awaitState(
        supervisor.state,
        (state) => state.phase === 'connected' && state.generation === 2,
      );
    }).pipe(Effect.provide(TestClock.layer())),
  );

  // t3 ran this and the four below on a LAN route; a host beside the client answers as quickly.
  it.effect('checks the host again when one check goes unanswered', () =>
    Effect.gen(function* () {
      const harness = yield* makeSilentSocketHarness({
        checkHost: (check) => (check === 1 ? 'silent' : 'answered'),
      });
      const supervisor = yield* EnvironmentSupervisor.make(LOCAL, {
        initiallyDesired: true,
      }).pipe(Effect.provide(harness.dependencies));

      yield* awaitState(supervisor.state, (state) => state.phase === 'connected');
      yield* harness.wake('application-active-probe');
      yield* TestClock.adjust('1499 millis');
      expect(yield* Ref.get(harness.sessionCount)).toBe(1);

      yield* TestClock.adjust('1 millis');
      yield* awaitState(
        supervisor.state,
        (state) => state.phase === 'connected' && state.generation === 2,
      );
      expect(yield* Ref.get(harness.hostChecks)).toHaveLength(2);
    }).pipe(Effect.provide(TestClock.layer())),
  );

  it.effect('leaves a web or desktop foreground probe to its own deadline', () =>
    Effect.gen(function* () {
      const harness = yield* makeSilentSocketHarness({
        probe: (session) => (session === 1 ? Effect.sleep('4 seconds') : Effect.void),
        // The probe's late answer is a frame, so nothing stays unanswered.
        awaitingReply: () => false,
      });
      const supervisor = yield* EnvironmentSupervisor.make(LOCAL, {
        initiallyDesired: true,
      }).pipe(Effect.provide(harness.dependencies));

      yield* awaitState(supervisor.state, (state) => state.phase === 'connected');
      yield* harness.wake('application-active');
      yield* TestClock.adjust('20 seconds');

      expect(yield* Ref.get(harness.hostChecks)).toEqual([]);
      expect(yield* Ref.get(harness.sessionCount)).toBe(1);
    }).pipe(Effect.provide(TestClock.layer())),
  );

  it.effect('checks the host when a network change arrives during a foreground probe', () =>
    Effect.gen(function* () {
      const harness = yield* makeSilentSocketHarness();
      const supervisor = yield* EnvironmentSupervisor.make(LOCAL, {
        initiallyDesired: true,
      }).pipe(Effect.provide(harness.dependencies));

      yield* awaitState(supervisor.state, (state) => state.phase === 'connected');
      yield* harness.wake('application-active');
      yield* TestClock.adjust('100 millis');
      yield* harness.wake('network-changed');
      yield* TestClock.adjust('499 millis');
      expect(yield* Ref.get(harness.sessionCount)).toBe(1);

      yield* TestClock.adjust('1 millis');
      yield* awaitState(
        supervisor.state,
        (state) => state.phase === 'connected' && state.generation === 2,
      );
    }).pipe(Effect.provide(TestClock.layer())),
  );

  it.effect.each(['application-active-probe', 'application-active-long'] as const)(
    'keeps waiting for the probe when a frame arrives during the host check (%s)',
    (wakeup) =>
      Effect.gen(function* () {
        const frames = yield* Ref.make(0);
        const harness = yield* makeHarness({
          initialConfig: () => Effect.succeed(HOST_CONFIG),
          probe: (session) => (session === 1 ? Effect.sleep('2 seconds') : Effect.void),
          inboundFrames: Ref.get(frames),
          checkHost: () => Ref.update(frames, (count) => count + 1).pipe(Effect.as('answered')),
        });
        const supervisor = yield* EnvironmentSupervisor.make(LOCAL, {
          initiallyDesired: true,
        }).pipe(Effect.provide(harness.dependencies));

        yield* awaitState(supervisor.state, (state) => state.phase === 'connected');
        yield* harness.wake(wakeup);
        yield* TestClock.adjust('5 seconds');

        expect(yield* Ref.get(harness.sessionCount)).toBe(1);
        expect((yield* SubscriptionRef.get(supervisor.state)).generation).toBe(1);
      }).pipe(Effect.provide(TestClock.layer())),
  );

  it.effect('keeps a long-resume socket that delivers a frame during a slow host check', () =>
    Effect.gen(function* () {
      const frames = yield* Ref.make(0);
      const harness = yield* makeHarness({
        initialConfig: () => Effect.succeed(HOST_CONFIG),
        probe: (session) => (session === 1 ? Effect.sleep('2500 millis') : Effect.void),
        inboundFrames: Ref.get(frames),
        checkHost: () => Effect.sleep('2 seconds').pipe(Effect.as('answered')),
      });
      const supervisor = yield* EnvironmentSupervisor.make(REMOTE, {
        initiallyDesired: true,
      }).pipe(Effect.provide(harness.dependencies));

      yield* awaitState(supervisor.state, (state) => state.phase === 'connected');
      yield* harness.wake('application-active-long');
      yield* TestClock.adjust('700 millis');
      yield* Ref.update(frames, (count) => count + 1);
      yield* TestClock.adjust('5 seconds');

      expect(yield* Ref.get(harness.sessionCount)).toBe(1);
      expect((yield* SubscriptionRef.get(supervisor.state)).generation).toBe(1);
    }).pipe(Effect.provide(TestClock.layer())),
  );

  // t3: "waits out a LAN resume probe when the host does not answer a fresh request".
  it.effect(
    "waits out a local host's resume probe when the host does not answer a fresh request",
    () =>
      Effect.gen(function* () {
        const harness = yield* makeHarness({
          initialConfig: () => Effect.succeed(HOST_CONFIG),
          probe: (session) => (session === 1 ? Effect.never : Effect.void),
          checkHost: () => Effect.succeed('silent'),
        });
        const supervisor = yield* EnvironmentSupervisor.make(LOCAL, {
          initiallyDesired: true,
        }).pipe(Effect.provide(harness.dependencies));

        yield* awaitState(supervisor.state, (state) => state.phase === 'connected');
        yield* harness.wake('application-active-probe');
        yield* TestClock.adjust('2999 millis');
        expect(yield* Ref.get(harness.sessionCount)).toBe(1);

        yield* TestClock.adjust('1 millis');
        yield* awaitState(
          supervisor.state,
          (state) => state.phase === 'connected' && state.generation === 2,
        );
      }).pipe(Effect.provide(TestClock.layer())),
  );

  it.effect.each(['application-active-probe', 'network-changed'] as const)(
    'gives a live remote socket 15 seconds to answer a %s probe',
    (wakeup) =>
      Effect.gen(function* () {
        // A slow path delays the fresh request as much as the probe.
        const harness = yield* makeSilentSocketHarness({
          probe: (session) => (session === 1 ? Effect.sleep('4 seconds') : Effect.void),
          checkHost: () => 'silent',
        });
        const supervisor = yield* EnvironmentSupervisor.make(REMOTE, {
          initiallyDesired: true,
        }).pipe(Effect.provide(harness.dependencies));

        yield* awaitState(supervisor.state, (state) => state.phase === 'connected');
        yield* harness.wake(wakeup);
        yield* TestClock.adjust('20 seconds');

        expect(yield* Ref.get(harness.sessionCount)).toBe(1);
        expect((yield* SubscriptionRef.get(supervisor.state)).generation).toBe(1);
      }).pipe(Effect.provide(TestClock.layer())),
  );

  // t3 ran this on a LAN route, which parks on an offline report; a remote host parks here.
  it.effect('replaces an unanswered long resume probe even while the network reports offline', () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness({
        probe: (session) => (session === 1 ? Effect.never : Effect.void),
      });
      const supervisor = yield* EnvironmentSupervisor.make(REMOTE, {
        initiallyDesired: true,
      }).pipe(Effect.provide(harness.dependencies));

      yield* awaitState(supervisor.state, (state) => state.phase === 'connected');
      yield* harness.wake('application-active-long');
      yield* harness.setNetworkStatus('offline');
      yield* TestClock.adjust('1499 millis');
      expect(yield* Ref.get(harness.sessionCount)).toBe(1);

      yield* TestClock.adjust('1 millis');
      const reconnected = yield* awaitState(
        supervisor.state,
        (state) => state.phase === 'connected' && state.generation === 2,
      );
      expect(reconnected.lastFailure).toBeNull();
    }).pipe(Effect.provide(TestClock.layer())),
  );

  it.effect('reconnects immediately when the session closes during a resume probe', () =>
    Effect.gen(function* () {
      const probeStarted = yield* Deferred.make<void>();
      const harness = yield* makeHarness({
        probe: (session) =>
          session === 1
            ? Deferred.succeed(probeStarted, undefined).pipe(Effect.andThen(Effect.never))
            : Effect.void,
      });
      const supervisor = yield* EnvironmentSupervisor.make(REMOTE, {
        initiallyDesired: true,
      }).pipe(Effect.provide(harness.dependencies));

      yield* awaitState(supervisor.state, (state) => state.phase === 'connected');
      yield* harness.wake('application-active-probe');
      yield* Deferred.await(probeStarted);
      yield* harness.closeLatestSession();

      const reconnected = yield* awaitState(
        supervisor.state,
        (state) => state.phase === 'connected' && state.generation === 2,
      );
      expect(reconnected.attempt).toBe(1);
      expect(yield* Ref.get(harness.sessionCount)).toBe(2);
    }).pipe(Effect.provide(TestClock.layer())),
  );

  it.effect('reconnects immediately when the foreground liveness probe fails', () =>
    Effect.gen(function* () {
      const allowReconnect = yield* Deferred.make<void>();
      const harness = yield* makeHarness({
        prepare: (attempt, connectionTarget) =>
          attempt === 2
            ? Deferred.await(allowReconnect).pipe(Effect.as(preparedFor(connectionTarget)))
            : Effect.succeed(preparedFor(connectionTarget)),
        probe: (session) =>
          session === 1 ? Effect.fail(transientError('The live session is stale.')) : Effect.void,
      });
      const supervisor = yield* EnvironmentSupervisor.make(REMOTE, {
        initiallyDesired: true,
      }).pipe(Effect.provide(harness.dependencies));

      yield* awaitState(supervisor.state, (state) => state.phase === 'connected');
      yield* harness.wake('application-active');
      const reconnecting = yield* awaitState(
        supervisor.state,
        (state) => state.phase === 'connecting',
      );
      expect(reconnecting.attempt).toBe(1);
      expect(reconnecting.lastFailure).toBeNull();
      expect(Option.isNone(yield* SubscriptionRef.get(supervisor.session))).toBe(true);

      yield* Deferred.succeed(allowReconnect, undefined);
      yield* awaitState(
        supervisor.state,
        (state) => state.phase === 'connected' && state.generation === 2 && state.attempt === 1,
      );

      expect(yield* Ref.get(harness.sessionCount)).toBe(2);
      expect(yield* Ref.get(harness.releaseCount)).toBe(1);
    }).pipe(Effect.provide(TestClock.layer())),
  );

  it.effect('honors an explicit disconnect while a foreground probe is stalled', () =>
    Effect.gen(function* () {
      const probeStarted = yield* Deferred.make<void>();
      const harness = yield* makeHarness({
        probe: () => Deferred.succeed(probeStarted, undefined).pipe(Effect.andThen(Effect.never)),
      });
      const supervisor = yield* EnvironmentSupervisor.make(REMOTE, {
        initiallyDesired: true,
      }).pipe(Effect.provide(harness.dependencies));

      yield* awaitState(supervisor.state, (state) => state.phase === 'connected');
      yield* harness.wake('application-active');
      yield* Deferred.await(probeStarted);
      yield* supervisor.disconnect;
      yield* awaitState(supervisor.state, (state) => state.phase === 'available');

      expect(yield* Ref.get(harness.releaseCount)).toBe(1);
    }),
  );

  it.effect(
    'keeps a live session when the automatic follow-up to a slow foreground probe answers',
    () =>
      Effect.gen(function* () {
        const probeCount = yield* Ref.make(0);
        const probeStarted = yield* Queue.unbounded<number>();
        const harness = yield* makeHarness({
          probe: () =>
            Ref.updateAndGet(probeCount, (count) => count + 1).pipe(
              Effect.tap((call) => Queue.offer(probeStarted, call)),
              Effect.flatMap((call) => (call === 1 ? Effect.never : Effect.void)),
            ),
        });
        const supervisor = yield* EnvironmentSupervisor.make(REMOTE, {
          initiallyDesired: true,
        }).pipe(Effect.provide(harness.dependencies));

        yield* awaitState(
          supervisor.state,
          (state) => state.phase === 'connected' && state.generation === 1,
        );
        yield* harness.wake('application-active');
        expect(yield* Queue.take(probeStarted)).toBe(1);
        // A busy server misses the foreground probe deadline once while the
        // socket stays open; the supervisor asks again on its own.
        yield* TestClock.adjust('15 seconds');
        expect(yield* Queue.take(probeStarted)).toBe(2);
        yield* TestClock.adjust('30 seconds');

        expect(yield* Ref.get(harness.releaseCount)).toBe(0);
        expect(yield* Ref.get(harness.sessionCount)).toBe(1);
        expect(yield* SubscriptionRef.get(supervisor.state)).toMatchObject({
          phase: 'connected',
          generation: 1,
        });
      }).pipe(Effect.provide(TestClock.layer())),
  );

  it.effect('replaces a session when the automatic follow-up probe also goes unanswered', () =>
    Effect.gen(function* () {
      const probeCount = yield* Ref.make(0);
      const harness = yield* makeHarness({
        probe: () =>
          Ref.update(probeCount, (count) => count + 1).pipe(Effect.andThen(Effect.never)),
      });
      const supervisor = yield* EnvironmentSupervisor.make(REMOTE, {
        initiallyDesired: true,
      }).pipe(Effect.provide(harness.dependencies));

      yield* awaitState(
        supervisor.state,
        (state) => state.phase === 'connected' && state.generation === 1,
      );
      // One foreground event and no other signal: the follow-up's miss alone
      // replaces the session.
      yield* harness.wake('application-active');
      yield* TestClock.adjust('15 seconds');
      yield* TestClock.adjust('15 seconds');
      yield* awaitState(
        supervisor.state,
        (state) => state.phase === 'connected' && state.generation === 2,
      );

      expect(yield* Ref.get(probeCount)).toBe(2);
      expect(yield* Ref.get(harness.releaseCount)).toBe(1);
    }).pipe(Effect.provide(TestClock.layer())),
  );

  it.effect('replaces a session when a retry lands late in a slow foreground probe', () =>
    Effect.gen(function* () {
      const probeStarted = yield* Deferred.make<void>();
      const harness = yield* makeHarness({
        probe: () => Deferred.succeed(probeStarted, undefined).pipe(Effect.andThen(Effect.never)),
      });
      const supervisor = yield* EnvironmentSupervisor.make(REMOTE, {
        initiallyDesired: true,
      }).pipe(Effect.provide(harness.dependencies));

      yield* awaitState(
        supervisor.state,
        (state) => state.phase === 'connected' && state.generation === 1,
      );
      yield* harness.wake('application-active');
      yield* Deferred.await(probeStarted);
      yield* TestClock.adjust('13 seconds');
      // The retry's own deadline falls after the foreground one, but it still
      // asks for a definite answer, so the first miss is not forgiven.
      yield* supervisor.retryNow;
      yield* TestClock.adjust('5 seconds');
      yield* awaitState(
        supervisor.state,
        (state) => state.phase === 'connected' && state.generation === 2,
      );
      expect(yield* Ref.get(harness.releaseCount)).toBe(1);
    }).pipe(Effect.provide(TestClock.layer())),
  );

  it.effect('does not churn a healthy session when credentials change', () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness();
      const supervisor = yield* EnvironmentSupervisor.make(REMOTE, {
        initiallyDesired: true,
      }).pipe(Effect.provide(harness.dependencies));

      yield* awaitState(supervisor.state, (state) => state.phase === 'connected');
      yield* harness.wake('credentials-changed');
      yield* Effect.yieldNow;

      expect(yield* Ref.get(harness.sessionCount)).toBe(1);
      expect(yield* Ref.get(harness.releaseCount)).toBe(0);
      expect((yield* SubscriptionRef.get(supervisor.state)).phase).toBe('connected');
    }),
  );

  it.effect('does not lose an explicit disconnect among concurrent wakeup signals', () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness();
      const supervisor = yield* EnvironmentSupervisor.make(REMOTE, {
        initiallyDesired: true,
      }).pipe(Effect.provide(harness.dependencies));

      yield* awaitState(supervisor.state, (state) => state.phase === 'connected');
      yield* Effect.all(
        [
          supervisor.disconnect,
          harness.wake('credentials-changed'),
          harness.wake('application-active'),
          harness.wake('credentials-changed'),
        ],
        { concurrency: 'unbounded' },
      );
      yield* awaitState(supervisor.state, (state) => state.phase === 'available');

      expect(yield* Ref.get(harness.releaseCount)).toBe(1);
      expect(Option.isNone(yield* SubscriptionRef.get(supervisor.session))).toBe(true);
    }),
  );
});

describe('EnvironmentSupervisor background fibers', () => {
  it.effect('hears the network return after its connectivity stream died', () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness();
      const status = yield* SubscriptionRef.make<NetworkStatus>('offline');
      const subscriptions = yield* Ref.make(0);
      const dying = Connectivity.Connectivity.of({
        status: SubscriptionRef.get(status),
        changes: Stream.unwrap(
          Ref.updateAndGet(subscriptions, (count) => count + 1).pipe(
            Effect.map((count) =>
              count === 1
                ? Stream.die(new Error('platform connectivity stream died'))
                : SubscriptionRef.changes(status),
            ),
          ),
        ),
      });
      const supervisor = yield* EnvironmentSupervisor.make(REMOTE, {
        initiallyDesired: true,
      }).pipe(
        Effect.provideService(Connectivity.Connectivity, dying),
        Effect.provide(harness.dependencies),
      );
      yield* TestClock.adjust('10 minutes');
      expect((yield* SubscriptionRef.get(supervisor.state)).phase).toBe('offline');

      yield* SubscriptionRef.set(status, 'online');
      yield* TestClock.adjust('10 minutes');
      expect((yield* SubscriptionRef.get(supervisor.state)).phase).toBe('connected');
    }).pipe(Effect.provide(TestClock.layer())),
  );

  it.effect('replaces a stalled session on return to the app after its wakeup stream died', () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness({ probe: () => Effect.never });
      const returns = yield* SubscriptionRef.make(0);
      const subscriptions = yield* Ref.make(0);
      const dying = Wakeups.ConnectionWakeups.of({
        changes: Stream.unwrap(
          Ref.updateAndGet(subscriptions, (count) => count + 1).pipe(
            Effect.map((count) =>
              count === 1
                ? Stream.die(new Error('platform wakeup stream died'))
                : SubscriptionRef.changes(returns).pipe(
                    Stream.drop(1),
                    Stream.map(() => 'application-active' as const),
                  ),
            ),
          ),
        ),
      });
      const supervisor = yield* EnvironmentSupervisor.make(REMOTE, {
        initiallyDesired: true,
      }).pipe(
        Effect.provideService(Wakeups.ConnectionWakeups, dying),
        Effect.provide(harness.dependencies),
      );
      yield* TestClock.adjust('10 minutes');
      expect(yield* SubscriptionRef.get(supervisor.state)).toMatchObject({
        phase: 'connected',
        generation: 1,
      });

      // The user returns to the app; the session's probe never answers.
      yield* SubscriptionRef.update(returns, (count) => count + 1);
      yield* TestClock.adjust('15 seconds');
      yield* TestClock.adjust('15 seconds');
      yield* TestClock.adjust('10 minutes');
      expect(yield* SubscriptionRef.get(supervisor.state)).toMatchObject({
        phase: 'connected',
        generation: 2,
      });
    }).pipe(Effect.provide(TestClock.layer())),
  );
});
