/**
 * Keeps one host connected: t3's `EnvironmentSupervisor` (`client-runtime`'s
 * `connection/supervisor.ts`), for one host over one driver. It connects when asked, reconnects
 * with backoff when a session is lost (almost at once the first time), probes a live session
 * when the app returns or the network changes instead of replacing a healthy socket, replaces a
 * socket that went silent while its host still answers, and parks on a blocked connection (a
 * refused pass), with no attempt of its own, until the app retries (`retryNow`), a wake-up or a
 * network change. A lease whose credential is renewed before it runs out (`renewed`) is replaced
 * by a session on the new one, at once and with no failure counted. A request's session (`session`) and the state the view shows (`state`) are
 * `SubscriptionRef`s, as in t3.
 *
 * t3's routes are left behind with T3 Connect: a catalog entry's saved routes, the preference for
 * a better one, the routes a host reports and learns, the routes that refused this device, and
 * the relay's tracing and account changes. So are the device's pairing and approval wait.
 */
import { msg } from '../i18n.ts';
import { translatableDetail } from '../errors/translatable.ts';
import * as Cause from 'effect/Cause';
import * as Clock from 'effect/Clock';
import * as Context from 'effect/Context';
import * as Duration from 'effect/Duration';
import * as Effect from 'effect/Effect';
import * as Exit from 'effect/Exit';
import * as Fiber from 'effect/Fiber';
import * as Layer from 'effect/Layer';
import * as Option from 'effect/Option';
import * as Queue from 'effect/Queue';
import * as Random from 'effect/Random';
import * as Ref from 'effect/Ref';
import * as Scope from 'effect/Scope';
import * as Stream from 'effect/Stream';
import * as SubscriptionRef from 'effect/SubscriptionRef';

import * as Connectivity from './connectivity.ts';
import * as ConnectionDriver from './driver.ts';
import { ConnectionTransientError } from './model.ts';
import type {
  ConnectionAttemptError,
  ConnectionTarget,
  NetworkStatus,
  PreparedConnection,
  SupervisorConnectionState,
} from './model.ts';
import type * as RpcSession from '../rpc/session.ts';
import { safeErrorLogAttributes } from '../errors/safeLog.ts';
import * as ConnectionWakeups from './wakeups.ts';

const RETRY_BASE_DELAY_MS = 1_000;
const RETRY_MAX_DELAY_MS = 300_000;
const SESSION_LOSS_RETRY_DELAY_MS = 250;
// A cold server with a large database can take longer than 15 seconds to
// answer, and that is not a reason to drop a working connection.
const CONNECTION_ESTABLISHMENT_TIMEOUT = '15 seconds';
const establishmentTimeout = Duration.fromInputUnsafe(CONNECTION_ESTABLISHMENT_TIMEOUT);
const synchronizationTimeout = Duration.fromInputUnsafe('75 seconds');
const CONNECTION_PROBE_TIMEOUT = '15 seconds';
const QUICK_CONNECTION_PROBE_TIMEOUT = '3 seconds';
// After a long suspension pooled connections are often dead too, so the host
// check can hang with the socket. A replacement is cheaper than the wait.
const LONG_RESUME_PROBE_TIMEOUT = '1500 millis';
// A probe still unanswered this long checks the host with a fresh request. If
// the host answers while the socket stays silent, the socket is dead.
const SILENT_SOCKET_CHECK_AFTER = '500 millis';
const SILENT_SOCKET_RECHECK_EVERY = '1 second';
const FRAME_CHECK_EVERY = '100 millis';
// A request no frame has followed for this long checks the socket, which the
// ping timeout would otherwise leave stalled for 15 seconds or more.
const UNANSWERED_REQUEST_CHECK_EVERY = '1 second';
// Off the LAN one lost packet can stall a live socket for a second, so a remote
// socket must stay silent this long, except after a long resume. It must end
// before QUICK_CONNECTION_PROBE_TIMEOUT so a resume replaces a silent socket
// instead of timing out.
const REMOTE_SILENT_SOCKET_AFTER = '2500 millis';
const BACKOFF_RESET_AFTER_MS = 30_000;

interface SupervisorIntent {
  readonly desired: boolean;
  readonly network: NetworkStatus;
}

type SupervisorSignal =
  | { readonly _tag: 'ConnectRequested' }
  | { readonly _tag: 'DisconnectRequested' }
  | { readonly _tag: 'RetryRequested' }
  | { readonly _tag: 'NetworkChanged'; readonly network: NetworkStatus }
  | { readonly _tag: 'Wakeup'; readonly reason: ConnectionWakeups.ConnectionWakeup };

// What a connected lease reacts to: a queued signal, or its own check finding
// a request that the socket never answered.
type ConnectedLeaseSignal = SupervisorSignal | { readonly _tag: 'RequestUnanswered' };

type ConnectedLease = ConnectionDriver.EnvironmentConnectionLease & {
  readonly generation: number;
};

type AttemptOutcome =
  | {
      readonly _tag: 'Interrupted';
      readonly established: boolean;
      readonly stable: boolean;
      readonly resetRetry: boolean;
    }
  | {
      readonly _tag: 'Failure';
      readonly established: boolean;
      readonly stable: boolean;
      readonly failure: ConnectionAttemptError;
    };

type EstablishmentEvent =
  | {
      readonly _tag: 'Completed';
      readonly exit: Exit.Exit<ConnectionDriver.EnvironmentConnectionLease, ConnectionAttemptError>;
    }
  | { readonly _tag: 'Interrupted'; readonly resetRetry: boolean }
  | { readonly _tag: 'TimedOut' };

export interface EnvironmentSupervisorOptions {
  readonly initiallyDesired?: boolean;
}

function retryDelayMs(failureCount: number, random: number): number {
  const ceiling = Math.min(RETRY_MAX_DELAY_MS, RETRY_BASE_DELAY_MS * 2 ** (failureCount + 1));
  return Math.round(ceiling / 2 + (ceiling / 2) * random);
}

function annotateTarget(target: ConnectionTarget) {
  return Effect.annotateCurrentSpan({
    'environment.id': target.environmentId,
    'environment.label': target.label,
  });
}

function availableState(intent: SupervisorIntent, generation: number): SupervisorConnectionState {
  return {
    desired: false,
    network: intent.network,
    phase: 'available',
    stage: null,
    attempt: 0,
    generation,
    lastFailure: null,
    retryAt: null,
  };
}

function offlineState(
  intent: SupervisorIntent,
  generation: number,
  attempt: number,
  lastFailure: ConnectionAttemptError | null,
): SupervisorConnectionState {
  return {
    desired: true,
    network: intent.network,
    phase: 'offline',
    stage: null,
    attempt,
    generation,
    lastFailure,
    retryAt: null,
  };
}

function connectingState(
  intent: SupervisorIntent,
  generation: number,
  attempt: number,
  lastFailure: ConnectionAttemptError | null,
  stage: SupervisorConnectionState['stage'] = 'preparing',
): SupervisorConnectionState {
  return {
    desired: true,
    network: intent.network,
    phase: 'connecting',
    stage,
    attempt,
    generation,
    lastFailure,
    retryAt: null,
  };
}

function failureFromCause(
  target: ConnectionTarget,
  cause: Cause.Cause<ConnectionAttemptError>,
  established: boolean,
  stable: boolean,
) {
  return {
    _tag: 'Failure',
    established,
    stable,
    failure: cause.reasons.find(Cause.isFailReason)?.error ?? unexpectedFailure(target),
  } satisfies AttemptOutcome;
}

function unexpectedFailure(target: ConnectionTarget): ConnectionAttemptError {
  return new ConnectionTransientError({
    reason: 'transport',
    ...translatableDetail(msg('{host} connection failed unexpectedly.', { host: target.label })),
  });
}

export class EnvironmentSupervisor extends Context.Service<
  EnvironmentSupervisor,
  {
    readonly target: ConnectionTarget;
    readonly state: SubscriptionRef.SubscriptionRef<SupervisorConnectionState>;
    readonly session: SubscriptionRef.SubscriptionRef<Option.Option<RpcSession.RpcSession>>;
    readonly prepared: SubscriptionRef.SubscriptionRef<Option.Option<PreparedConnection>>;
    readonly connect: Effect.Effect<void>;
    readonly disconnect: Effect.Effect<void>;
    readonly retryNow: Effect.Effect<void>;
  }
>()('@consola/conversation-client/connection/supervisor/EnvironmentSupervisor') {}

export const make = Effect.fn('EnvironmentSupervisor.make')(function* (
  target: ConnectionTarget,
  options?: EnvironmentSupervisorOptions,
): Effect.fn.Return<
  EnvironmentSupervisor['Service'],
  never,
  | Connectivity.Connectivity
  | ConnectionDriver.ConnectionDriver
  | Scope.Scope
  | ConnectionWakeups.ConnectionWakeups
> {
  const setupTimeoutDetail = translatableDetail(
    msg('{host} did not respond during connection setup.', { host: target.label }),
  );
  yield* annotateTarget(target);

  const connectivity = yield* Connectivity.Connectivity;
  const driver = yield* ConnectionDriver.ConnectionDriver;
  const wakeups = yield* ConnectionWakeups.ConnectionWakeups;
  // A host beside the client never parks on the device reporting offline (often wrongly). The
  // report still probes its live session, like any other network change.
  const targetNetwork = (network: NetworkStatus): NetworkStatus =>
    network === 'offline' && target.local === true ? 'unknown' : network;
  const initialIntent: SupervisorIntent = {
    desired: options?.initiallyDesired ?? false,
    network: targetNetwork(yield* connectivity.status),
  };
  const intent = yield* Ref.make(initialIntent);
  const signals = yield* Queue.unbounded<SupervisorSignal>();
  const resetRetryState = yield* Ref.make(false);
  const probeUnanswered = yield* Ref.make(false);
  const state = yield* SubscriptionRef.make<SupervisorConnectionState>(
    !initialIntent.desired
      ? availableState(initialIntent, 0)
      : initialIntent.network === 'offline'
        ? offlineState(initialIntent, 0, 0, null)
        : connectingState(initialIntent, 0, 1, null),
  );
  const session = yield* SubscriptionRef.make<Option.Option<RpcSession.RpcSession>>(Option.none());
  const prepared = yield* SubscriptionRef.make<Option.Option<PreparedConnection>>(Option.none());

  const clearLease = Effect.all(
    [SubscriptionRef.set(session, Option.none()), SubscriptionRef.set(prepared, Option.none())],
    { discard: true },
  );

  const setState = Effect.fn('EnvironmentSupervisor.setState')(function* (
    next: SupervisorConnectionState,
  ) {
    yield* SubscriptionRef.set(state, next);
  });

  const signal = Effect.fn('EnvironmentSupervisor.signal')(function* (next: SupervisorSignal) {
    yield* Queue.offer(signals, next);
  });

  const logUnexpectedFailure = (
    failed: 'attempt' | 'release' | 'loop',
    cause: Cause.Cause<ConnectionAttemptError>,
  ) => {
    const died = cause.reasons.find(Cause.isDieReason);
    if (!died && cause.reasons.some(Cause.isFailReason)) return Effect.void;
    return Effect.logError(
      `Connection ${failed} failed with an unexpected ${died ? 'defect' : 'interruption'}.`,
    ).pipe(
      Effect.annotateLogs({
        'environment.id': target.environmentId,
        'environment.label': target.label,
        'cause.reason_count': cause.reasons.length,
        ...(died ? safeErrorLogAttributes(died.defect) : {}),
      }),
    );
  };

  const reportProgress = Effect.fn('EnvironmentSupervisor.reportProgress')(function* (
    attempt: number,
    nextGeneration: number,
    lastFailure: ConnectionAttemptError | null,
    progress: ConnectionDriver.ConnectionDriverProgress,
  ) {
    if ('prepared' in progress) {
      yield* SubscriptionRef.set(prepared, Option.some(progress.prepared));
    }
    yield* setState(
      connectingState(yield* Ref.get(intent), nextGeneration, attempt, lastFailure, progress.stage),
    );
  });

  const establishConnection = Effect.fnUntraced(function* (
    attempt: number,
    nextGeneration: number,
    lastFailure: ConnectionAttemptError | null,
    synchronized: Ref.Ref<boolean>,
  ) {
    return yield* driver.connect(target, (progress) =>
      (progress.stage === 'synchronizing' ? Ref.set(synchronized, true) : Effect.void).pipe(
        Effect.andThen(reportProgress(attempt, nextGeneration, lastFailure, progress)),
      ),
    );
  });

  const waitForEstablishmentInterrupt = Effect.fnUntraced(function* (ignoreOffline: boolean) {
    // A local attempt keeps running through an offline report, so the
    // network returning restarts it in case it stalled meanwhile.
    let deviceOffline = (yield* connectivity.status) === 'offline';
    for (;;) {
      const next = yield* Queue.take(signals);
      switch (next._tag) {
        case 'DisconnectRequested':
          return false;
        case 'RetryRequested':
          // Once the loop has taken this retry's flag, the running attempt is
          // the one the retry asked for.
          if (yield* Ref.get(resetRetryState)) {
            return false;
          }
          break;
        case 'NetworkChanged':
          if (target.local !== true) {
            if (next.network === 'offline' && !ignoreOffline) {
              return false;
            }
          } else if (next.network === 'offline') {
            deviceOffline = true;
          } else if (deviceOffline) {
            return true;
          }
          break;
        case 'ConnectRequested':
          break;
        case 'Wakeup':
          // An attempt that ran into a long suspension is likely stuck.
          if (next.reason === 'application-active-long') {
            return true;
          }
          break;
      }
    }
  });

  const isLongResume = (signal: ConnectedLeaseSignal) =>
    signal._tag === 'Wakeup' && signal.reason === 'application-active-long';

  const answersQuickly = target.local === true;

  const probeTimeoutFor = (next: ConnectedLeaseSignal): Duration.Input | undefined => {
    switch (next._tag) {
      case 'RetryRequested':
        return QUICK_CONNECTION_PROBE_TIMEOUT;
      case 'NetworkChanged':
        return next.network === 'offline' ? QUICK_CONNECTION_PROBE_TIMEOUT : undefined;
      case 'Wakeup':
        if (next.reason === 'application-active') {
          return CONNECTION_PROBE_TIMEOUT;
        }
        // After a long suspension the data on screen is stale, so a slow
        // answer reconnects as quickly as a missing one.
        if (next.reason === 'application-active-long') {
          return LONG_RESUME_PROBE_TIMEOUT;
        }
        if (next.reason !== 'application-active-probe' && next.reason !== 'network-changed') {
          return undefined;
        }
        // Only a host beside the client answers within 3 seconds reliably; a dead
        // remote socket is still caught early by the silent socket check.
        return answersQuickly ? QUICK_CONNECTION_PROBE_TIMEOUT : CONNECTION_PROBE_TIMEOUT;
      case 'RequestUnanswered':
        return CONNECTION_PROBE_TIMEOUT;
      case 'ConnectRequested':
      case 'DisconnectRequested':
        return undefined;
    }
  };

  const isForegroundProbe = (next: ConnectedLeaseSignal) =>
    next._tag === 'Wakeup' && next.reason === 'application-active';

  // Ends "silent" when the host answers a fresh request while the socket
  // delivers nothing, as when iOS kills a suspended socket without a close
  // event, and "alive" once the socket delivers a frame. A slow or
  // unreachable host never ends it.
  const awaitSilentSocket = Effect.fn('EnvironmentSupervisor.awaitSilentSocket')(function* (
    lease: ConnectedLease,
    longResume: boolean,
  ) {
    const startedAt = yield* Clock.monotonicTimeNanos;
    yield* Effect.sleep(SILENT_SOCKET_CHECK_AFTER);
    const configLoaded = yield* lease.session.initialConfig.pipe(
      Effect.as(true),
      Effect.catchCause(() => Effect.succeed(false)),
    );
    if (!configLoaded) return yield* Effect.never;
    // Frames that queued while the app was suspended have drained by now, so
    // a later frame shows the path still works.
    const framesBefore = yield* lease.session.inboundFrames;
    const socketSilent = lease.session.inboundFrames.pipe(
      Effect.map((frames) => frames === framesBefore),
    );
    // The session only counts frames, so a host check slower than the probe
    // deadline would otherwise hide a frame until after the socket is replaced.
    const frameArrives = Effect.sleep(FRAME_CHECK_EVERY).pipe(
      Effect.andThen(socketSilent),
      Effect.repeat({ while: (silent) => silent }),
      Effect.as('alive' as const),
    );
    const hostAnswersWhileSilent = Effect.gen(function* () {
      // A radio still waking up or a stale pooled connection can fail one check.
      for (;;) {
        const check = yield* driver.checkHost(lease.prepared);
        // A transport with no other way to the host cannot tell a dead socket from a slow host.
        if (check === 'unchecked') return yield* Effect.never;
        if (check === 'answered') break;
        yield* Effect.sleep(SILENT_SOCKET_RECHECK_EVERY);
      }
      if (!answersQuickly && !longResume) {
        const silentFor = (yield* Clock.monotonicTimeNanos) - startedAt;
        const remaining = Duration.toNanosUnsafe(REMOTE_SILENT_SOCKET_AFTER) - silentFor;
        if (remaining > 0n) yield* Effect.sleep(Duration.nanos(remaining));
      }
      return (yield* socketSilent) ? ('silent' as const) : ('alive' as const);
    });
    return yield* Effect.race(hostAnswersWhileSilent, frameArrives);
  });

  // Returning to the app, an explicit retry, and the network reporting offline
  // all probe the live session instead of replacing it, so a healthy socket is
  // not torn down (the offline report is often wrong).
  const monitorConnectedLease = Effect.fnUntraced(function* (lease: ConnectedLease) {
    // A probe answers an explicit retry here, so the retry must not also reset
    // the backoff of a later, unrelated failure.
    const takeSignal = Queue.take(signals).pipe(
      Effect.tap((next) =>
        next._tag === 'RetryRequested' ? Ref.set(resetRetryState, false) : Effect.void,
      ),
    );
    // Ends once a request sent before one check still has no frame after the
    // next, so an idle socket is never checked.
    const requestUnanswered = Effect.gen(function* () {
      let awaitingAtFrames: number | undefined;
      for (;;) {
        yield* Effect.sleep(UNANSWERED_REQUEST_CHECK_EVERY);
        const frames = yield* lease.session.inboundFrames;
        if (awaitingAtFrames === frames) {
          return { _tag: 'RequestUnanswered' } as const;
        }
        awaitingAtFrames = (yield* lease.session.awaitingReply) ? frames : undefined;
      }
    });
    for (;;) {
      const next: ConnectedLeaseSignal = yield* Effect.raceFirst(takeSignal, requestUnanswered);
      if (next._tag === 'DisconnectRequested') {
        return false;
      }
      const probeTimeout = probeTimeoutFor(next);
      if (probeTimeout === undefined) {
        continue;
      }
      yield* Ref.set(probeUnanswered, true);
      let probe = yield* Effect.forkChild(lease.session.probe);
      // A busy server can miss one foreground probe while the socket is still
      // healthy, so the first miss asks again and only the follow-up's miss
      // replaces the session.
      let toleratesMiss = isForegroundProbe(next);
      let silentSocket: Fiber.Fiber<'silent' | 'alive'> | undefined;
      // A signal during a running check, such as a network change that kills
      // the socket, needs a fresh check only if the running one sees a frame.
      let recheck = false;
      let longResume = isLongResume(next);
      const startSilentSocketCheck = Effect.gen(function* () {
        silentSocket = yield* Effect.forkChild(awaitSilentSocket(lease, longResume));
        recheck = false;
      });
      // The foreground probe allows a busy host 15 seconds, and a busy host can
      // answer a fresh request before a queued probe.
      const armSilentSocketCheck = Effect.fnUntraced(function* (signal: ConnectedLeaseSignal) {
        if (isForegroundProbe(signal)) return;
        if (silentSocket !== undefined) {
          recheck = true;
          return;
        }
        yield* startSilentSocketCheck;
      });
      yield* armSilentSocketCheck(next);
      const stopProbe = Effect.suspend(() =>
        Effect.all(
          [Fiber.interrupt(probe), silentSocket ? Fiber.interrupt(silentSocket) : Effect.void],
          { discard: true },
        ),
      );
      let longResumeStartedAt = yield* Clock.monotonicTimeNanos;
      let deadline = longResumeStartedAt + Duration.toNanosUnsafe(probeTimeout);
      for (;;) {
        const remaining = deadline - (yield* Clock.monotonicTimeNanos);
        const probeEvent = yield* Effect.raceAllFirst([
          Fiber.await(probe).pipe(
            Effect.map((exit) => ({ _tag: 'ProbeCompleted' as const, exit })),
          ),
          takeSignal.pipe(Effect.map((signal) => ({ _tag: 'Signal' as const, signal }))),
          Effect.sleep(Duration.nanos(remaining > 0n ? remaining : 0n)).pipe(
            Effect.as({ _tag: 'TimedOut' as const }),
          ),
          (silentSocket ? Fiber.join(silentSocket) : Effect.never).pipe(
            Effect.map((check) =>
              check === 'silent'
                ? { _tag: 'SocketSilent' as const }
                : { _tag: 'SocketAlive' as const },
            ),
          ),
        ]);
        if (probeEvent._tag === 'SocketAlive') {
          silentSocket = undefined;
          // A frame shows the socket still works, so its probe gets the usual resume time.
          if (longResume) {
            const aliveDeadline =
              longResumeStartedAt + Duration.toNanosUnsafe(QUICK_CONNECTION_PROBE_TIMEOUT);
            if (aliveDeadline > deadline) deadline = aliveDeadline;
          }
          if (recheck) yield* startSilentSocketCheck;
          continue;
        }
        if (probeEvent._tag === 'SocketSilent') {
          // The host is reachable, so replace the socket at once, even while
          // the network reports offline.
          yield* stopProbe;
          return true;
        }
        if (probeEvent._tag === 'TimedOut') {
          if (toleratesMiss) {
            toleratesMiss = false;
            yield* Fiber.interrupt(probe);
            probe = yield* Effect.forkChild(lease.session.probe);
            deadline = (yield* Clock.monotonicTimeNanos) + Duration.toNanosUnsafe(probeTimeout);
            continue;
          }
          yield* stopProbe;
          // A long suspension leaves the socket suspect even when the network
          // reports offline, so it is replaced like a silent one.
          if (longResume) return true;
          return yield* new ConnectionTransientError({
            reason: 'timeout',
            ...translatableDetail(
              msg('{host} did not respond to a connection health check.', {
                host: target.label,
              }),
            ),
          });
        }
        if (probeEvent._tag === 'ProbeCompleted') {
          if (silentSocket) yield* Fiber.interrupt(silentSocket);
          if (Exit.isSuccess(probeEvent.exit)) {
            yield* Ref.set(probeUnanswered, false);
          }
          yield* probeEvent.exit;
          break;
        }
        if (probeEvent.signal._tag === 'DisconnectRequested') {
          yield* stopProbe;
          return false;
        }
        const signalTimeout = probeTimeoutFor(probeEvent.signal);
        if (signalTimeout !== undefined) {
          // A retry or network signal wants a definite answer, even when its
          // own deadline lands after the foreground one.
          if (!isForegroundProbe(probeEvent.signal)) toleratesMiss = false;
          if (isLongResume(probeEvent.signal) && !longResume) {
            longResume = true;
            longResumeStartedAt = yield* Clock.monotonicTimeNanos;
          }
          yield* armSilentSocketCheck(probeEvent.signal);
          const signalDeadline =
            (yield* Clock.monotonicTimeNanos) + Duration.toNanosUnsafe(signalTimeout);
          if (signalDeadline < deadline) deadline = signalDeadline;
        }
      }
    }
  });

  // Advanced as a session goes live and kept across loop restarts, so no two sessions share one.
  let generation = 0;
  const runAttempt = Effect.fnUntraced(function* (
    attempt: number,
    nextGeneration: number,
    lastFailure: ConnectionAttemptError | null,
    ignoreOffline: boolean,
  ) {
    yield* SubscriptionRef.set(prepared, Option.none());
    const synchronized = yield* Ref.make(false);
    const establishment = yield* Effect.raceAllFirst([
      Effect.exit(establishConnection(attempt, nextGeneration, lastFailure, synchronized)).pipe(
        Effect.map(
          (exit): EstablishmentEvent => ({
            _tag: 'Completed',
            exit,
          }),
        ),
      ),
      waitForEstablishmentInterrupt(ignoreOffline).pipe(
        Effect.map(
          (resetRetry): EstablishmentEvent => ({
            _tag: 'Interrupted',
            resetRetry,
          }),
        ),
      ),
      // The setup gets its time, and an attempt that reached synchronizing adds the
      // snapshot's own budget, so a cold host with a long thread is not cut off.
      Effect.gen(function* () {
        const setup = Duration.toNanosUnsafe(establishmentTimeout);
        let spent = 0n;
        while (true) {
          const extra = (yield* Ref.get(synchronized))
            ? Duration.toNanosUnsafe(synchronizationTimeout)
            : 0n;
          const remaining = setup + extra - spent;
          if (remaining <= 0n) {
            return { _tag: 'TimedOut' } as const satisfies EstablishmentEvent;
          }
          const resumedAt = yield* Clock.monotonicTimeNanos;
          yield* Effect.sleep(Duration.nanos(remaining));
          spent += (yield* Clock.monotonicTimeNanos) - resumedAt;
        }
      }),
    ]);

    if (establishment._tag === 'Interrupted') {
      return {
        _tag: 'Interrupted',
        established: false,
        stable: false,
        resetRetry: establishment.resetRetry,
      } satisfies AttemptOutcome;
    }
    if (establishment._tag === 'TimedOut') {
      return {
        _tag: 'Failure',
        established: false,
        stable: false,
        failure: new ConnectionTransientError({
          reason: 'timeout',
          ...setupTimeoutDetail,
        }),
      } satisfies AttemptOutcome;
    }
    if (Exit.isFailure(establishment.exit)) {
      yield* logUnexpectedFailure('attempt', establishment.exit.cause);
      return failureFromCause(target, establishment.exit.cause, false, false);
    }

    const lease = establishment.exit.value;
    const currentIntent = yield* Ref.get(intent);
    if (!currentIntent.desired || (currentIntent.network === 'offline' && !ignoreOffline)) {
      return {
        _tag: 'Interrupted',
        established: false,
        stable: false,
        resetRetry: false,
      } satisfies AttemptOutcome;
    }

    const connectedLease: ConnectedLease = { ...lease, generation: nextGeneration };
    const connectedAt = yield* Clock.currentTimeMillis;
    generation = nextGeneration;
    yield* SubscriptionRef.set(prepared, Option.some(connectedLease.prepared));
    yield* SubscriptionRef.set(session, Option.some(connectedLease.session));
    yield* setState({
      desired: true,
      network: currentIntent.network,
      phase: 'connected',
      stage: null,
      attempt,
      generation: nextGeneration,
      lastFailure: null,
      retryAt: null,
    });

    // A renewed credential replaces the session as a silent socket is replaced: at once, with
    // the retry ladder reset, since nothing failed.
    const connectedExit = yield* Effect.raceAllFirst([
      connectedLease.session.closed,
      monitorConnectedLease(connectedLease),
      (connectedLease.renewed ?? Effect.never).pipe(Effect.as(true)),
    ]).pipe(Effect.exit);
    const connectedForMs = (yield* Clock.currentTimeMillis) - connectedAt;
    if (Exit.isSuccess(connectedExit)) {
      return {
        _tag: 'Interrupted',
        established: true,
        stable: connectedForMs >= BACKOFF_RESET_AFTER_MS,
        resetRetry: connectedExit.value,
      } satisfies AttemptOutcome;
    }
    yield* logUnexpectedFailure('attempt', connectedExit.cause);
    const outcome = failureFromCause(
      target,
      connectedExit.cause,
      true,
      connectedForMs >= BACKOFF_RESET_AFTER_MS,
    );
    yield* Effect.void.pipe(
      Effect.withSpan('EnvironmentSupervisor.connectionLost', {
        root: true,
        attributes: {
          'environment.id': target.environmentId,
          'environment.label': target.label,
          'connection.connected_ms': connectedForMs,
          'connection.failure.reason': outcome.failure.reason,
          'connection.failure.detail': outcome.failure.detail,
        },
      }),
    );
    return outcome;
  }, Effect.ensuring(clearLease));

  const waitForRetrySignal = Effect.fnUntraced(function* (delayMs: number) {
    // @effect-diagnostics-next-line raceFirstWithSleepToTimeout:off - the sleep is the retry delay (false), not a timeout around the signal loop
    return yield* Effect.raceFirst(
      Effect.sleep(delayMs).pipe(Effect.as(false)),
      Queue.take(signals).pipe(
        Effect.map(
          (next) => next._tag === 'Wakeup' && ConnectionWakeups.resetsRetryBackoff(next.reason),
        ),
      ),
    );
  });

  const waitForSignal = Queue.take(signals).pipe(
    Effect.map(
      (next) => next._tag === 'Wakeup' && ConnectionWakeups.resetsRetryBackoff(next.reason),
    ),
  );

  const run = Effect.fnUntraced(function* () {
    let failureCount = 0;
    let latestFailure: ConnectionAttemptError | null = null;
    const resetRetryLadder = () => {
      failureCount = 0;
    };
    let replacing = false;

    for (;;) {
      const retryRequested = yield* Ref.getAndSet(resetRetryState, false);
      if (retryRequested) {
        failureCount = 0;
        latestFailure = null;
      }
      const currentIntent = yield* Ref.get(intent);
      if (!currentIntent.desired) {
        resetRetryLadder();
        latestFailure = null;
        yield* clearLease;
        yield* setState(availableState(currentIntent, generation));
        yield* waitForSignal;
        continue;
      }
      // The platform's offline report can stay wrong after the network is back,
      // so an explicit retry still tries instead of waiting for it to change.
      const ignoreOffline = replacing || retryRequested;
      if (currentIntent.network === 'offline' && !ignoreOffline) {
        yield* clearLease;
        yield* setState(offlineState(currentIntent, generation, failureCount + 1, latestFailure));
        const applicationActivated = yield* waitForSignal;
        if (applicationActivated) {
          resetRetryLadder();
        }
        continue;
      }

      const attempt = failureCount + 1;
      const nextGeneration = generation + 1;
      const outcome: AttemptOutcome = yield* Effect.acquireUseRelease(
        Scope.make(),
        (scope) =>
          runAttempt(attempt, nextGeneration, latestFailure, ignoreOffline).pipe(
            Scope.provide(scope),
            Effect.catchCause((cause) =>
              logUnexpectedFailure('attempt', cause).pipe(
                Effect.as(failureFromCause(target, cause, generation === nextGeneration, false)),
              ),
            ),
          ),
        (scope, exit) =>
          Scope.close(scope, exit).pipe(
            Effect.catchCause((cause) => logUnexpectedFailure('release', cause)),
          ),
      );
      replacing = false;
      const failedProbe = yield* Ref.getAndSet(probeUnanswered, false);
      if (outcome.established) {
        // A session came up, so no earlier failure describes the connection.
        // Losing a live session is not a failed connection either, for example
        // a socket the OS killed while the app was suspended: its replacement
        // reports no failure until it fails itself.
        latestFailure = null;
        if (outcome.stable) {
          resetRetryLadder();
        }
      }
      if (outcome._tag === 'Interrupted') {
        if (outcome.resetRetry) {
          resetRetryLadder();
          replacing = true;
        }
        continue;
      }

      const error: ConnectionAttemptError = outcome.failure;
      if (!outcome.established) {
        latestFailure = error;
      }
      if (error._tag === 'ConnectionBlockedError') {
        const blockedIntent = yield* Ref.get(intent);
        yield* setState({
          desired: blockedIntent.desired,
          network: blockedIntent.network,
          phase: 'blocked',
          stage: null,
          attempt,
          generation,
          lastFailure: error,
          retryAt: null,
        });
        const applicationActivated = yield* waitForSignal;
        if (applicationActivated) {
          resetRetryLadder();
        }
        continue;
      }

      if (failedProbe) {
        resetRetryLadder();
        yield* setState(connectingState(yield* Ref.get(intent), generation, 1, latestFailure));
        continue;
      }

      // The first loss of a live session retries almost at once; the ladder
      // still counts it, so a host that keeps dropping sessions backs off.
      const firstLoss = outcome.established && failureCount === 0;
      failureCount += 1;
      const delayMs = firstLoss
        ? Math.round(SESSION_LOSS_RETRY_DELAY_MS * (0.5 + (yield* Random.next) / 2))
        : retryDelayMs(failureCount - 1, yield* Random.next);
      const failedIntent = yield* Ref.get(intent);
      yield* setState({
        desired: failedIntent.desired,
        network: failedIntent.network,
        phase: 'backoff',
        stage: null,
        attempt,
        generation,
        lastFailure: latestFailure,
        retryAt: (yield* Clock.currentTimeMillis) + delayMs,
      });
      const applicationActivated = yield* waitForRetrySignal(delayMs);
      if (applicationActivated) {
        resetRetryLadder();
      }
    }
  });

  // Registered before the fibers below so closing the scope interrupts them first.
  // A loop still running when the queue shuts down would report that as a failure.
  yield* Effect.addFinalizer(() => Queue.shutdown(signals).pipe(Effect.andThen(clearLease)));
  // A defect in a background listener would otherwise end it for good, silently.
  // Untraced: a span here would stay open for the supervisor's whole lifetime.
  const keepRunning = Effect.fnUntraced(
    function* (task: string, effect: Effect.Effect<void>, onRestart?: Effect.Effect<void>) {
      let current = effect;
      while (true) {
        const exit = yield* Effect.exit(current);
        if (Exit.isSuccess(exit) || Cause.hasInterruptsOnly(exit.cause)) return yield* exit;
        yield* Effect.logError('Connection supervisor task failed; restarting it.').pipe(
          Effect.annotateLogs({
            'environment.id': target.environmentId,
            'environment.label': target.label,
            task,
            ...safeErrorLogAttributes(exit.cause.reasons.find(Cause.isDieReason)?.defect),
          }),
        );
        yield* Effect.sleep(RETRY_BASE_DELAY_MS);
        current = onRestart ? onRestart.pipe(Effect.andThen(effect)) : effect;
      }
    },
    (task) => Effect.forkScoped(task),
  );

  const applyNetwork = (network: NetworkStatus) =>
    Ref.modify(intent, (current) => {
      const next = targetNetwork(network);
      return current.network === next
        ? [false, current]
        : ([true, { ...current, network: next }] as const);
    }).pipe(
      Effect.flatMap((changed) =>
        changed ? signal({ _tag: 'NetworkChanged', network }) : Effect.void,
      ),
    );
  // A restarted listener may have missed changes while it was down.
  yield* keepRunning(
    'network-listener',
    connectivity.changes.pipe(Stream.runForEach(applyNetwork)),
    connectivity.status.pipe(Effect.flatMap(applyNetwork)),
  );
  yield* keepRunning(
    'wakeup-listener',
    wakeups.changes.pipe(
      Stream.filter(ConnectionWakeups.reachesConnectionSupervisor),
      Stream.runForEach((reason) => signal({ _tag: 'Wakeup', reason })),
    ),
  );
  // A restarted loop has forgotten its retry ladder, so it waits out the
  // ladder's ceiling unless a signal cuts the wait short.
  yield* run().pipe(
    Effect.catchCause((cause) =>
      Effect.gen(function* () {
        yield* logUnexpectedFailure('loop', cause);
        const currentIntent = yield* Ref.get(intent);
        const lastFailure = unexpectedFailure(target);
        yield* setState(
          !currentIntent.desired
            ? availableState(currentIntent, generation)
            : currentIntent.network === 'offline'
              ? offlineState(currentIntent, generation, 1, lastFailure)
              : {
                  desired: true,
                  network: currentIntent.network,
                  phase: 'backoff',
                  stage: null,
                  attempt: 1,
                  generation,
                  lastFailure,
                  retryAt: (yield* Clock.currentTimeMillis) + RETRY_MAX_DELAY_MS,
                },
        );
        yield* waitForRetrySignal(RETRY_MAX_DELAY_MS);
      }),
    ),
    Effect.forever,
    Effect.forkScoped,
  );

  const connect = Ref.update(intent, (current) => ({
    ...current,
    desired: true,
  })).pipe(
    Effect.andThen(signal({ _tag: 'ConnectRequested' })),
    Effect.withSpan('EnvironmentSupervisor.connect'),
  );

  const disconnect = Ref.update(intent, (current) => ({
    ...current,
    desired: false,
  })).pipe(
    Effect.andThen(signal({ _tag: 'DisconnectRequested' })),
    Effect.withSpan('EnvironmentSupervisor.disconnect'),
  );

  const retryNow = Ref.set(resetRetryState, true).pipe(
    Effect.andThen(signal({ _tag: 'RetryRequested' })),
    Effect.withSpan('EnvironmentSupervisor.retryNow'),
  );

  return EnvironmentSupervisor.of({
    target,
    state,
    session,
    prepared,
    connect,
    disconnect,
    retryNow,
  });
});

/** A supervisor for `target`, connecting at once, in the layer's scope. */
export const layer = (target: ConnectionTarget, options?: EnvironmentSupervisorOptions) =>
  Layer.effect(EnvironmentSupervisor, make(target, { initiallyDesired: true, ...options }));
