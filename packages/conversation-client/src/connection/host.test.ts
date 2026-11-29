/**
 * The WebSocket driver under the supervisor, against a host that answers its routes before the
 * socket (`HttpClient.make`) and a session factory that hands back a session the test closes, on
 * the test clock: the address check, the pass held and renewed, a refused ticket, and where the
 * pass is never written.
 */
import { EnvironmentId } from '@consola/conversation';
import { ORCHESTRATION_PROTOCOL_VERSION } from '@consola/conversation';
import { describe, expect, it } from '@effect/vitest';
import * as Cause from 'effect/Cause';
import * as Clock from 'effect/Clock';
import * as Deferred from 'effect/Deferred';
import * as Effect from 'effect/Effect';
import * as Exit from 'effect/Exit';
import * as Layer from 'effect/Layer';
import * as Logger from 'effect/Logger';
import * as Option from 'effect/Option';
import * as Ref from 'effect/Ref';
import * as References from 'effect/References';
import * as Stream from 'effect/Stream';
import * as SubscriptionRef from 'effect/SubscriptionRef';
import * as Tracer from 'effect/Tracer';
import * as Headers from 'effect/http/Headers';
import * as HttpClient from 'effect/http/HttpClient';
import * as HttpClientError from 'effect/http/HttpClientError';
import * as HttpClientResponse from 'effect/http/HttpClientResponse';
import * as Socket from 'effect/socket/Socket';
import * as TestClock from 'effect/testing/TestClock';

import type { RpcSession } from '../rpc/session.ts';
import { RpcSessionFactory } from '../rpc/session.ts';
import { fakePass, fakePassProvider } from '../testing/fakePass.ts';
import * as Connectivity from './connectivity.ts';
import { ConnectionDriver } from './driver.ts';
import * as HostConnection from './host.ts';
import { ConnectionTransientError, HostConnectionTarget } from './model.ts';
import type { ConnectionAttemptError, SupervisorConnectionState } from './model.ts';
import * as EnvironmentSupervisor from './supervisor.ts';
import * as Wakeups from './wakeups.ts';

const SESSION = 'session-sprocket';
const TAG = '0123456789abcdef0123';
const ADDRESS = 'https://catalog-portal.sprocket.example';
const target = new HostConnectionTarget({
  environmentId: EnvironmentId.make(SESSION),
  label: "Sprocket's host",
});

interface FakeHost {
  /** Each request before the socket: its path and its `Authorization` header. */
  readonly requests: Array<{ readonly path: string; readonly authorization: string | undefined }>;
  /** Passes whose ticket the host refuses (401). */
  readonly refused: Set<string>;
  /** A ticket request fails as a dropped connection when set. */
  dropTickets: boolean;
  /** Each session opened, closed by failing its deferred. */
  readonly sessions: Array<Deferred.Deferred<never, ConnectionAttemptError>>;
}

const makeFakeHost = (): FakeHost => ({
  requests: [],
  refused: new Set(),
  dropTickets: false,
  sessions: [],
});

const json = (
  request: Parameters<typeof HttpClientResponse.fromWeb>[0],
  status: number,
  body: unknown,
) =>
  HttpClientResponse.fromWeb(
    request,
    new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } }),
  );

/** The host's routes before the socket, as the replay host answers them. */
const httpOf = (host: FakeHost) =>
  HttpClient.make((request, url) =>
    Effect.suspend(() => {
      const authorization = request.headers['authorization'];
      host.requests.push({ path: url.pathname, authorization });
      if (url.pathname === '/.well-known/consola/environment') {
        return Effect.succeed(
          json(request, 200, {
            environmentId: SESSION,
            label: 'replay host',
            orchestrationProtocolVersion: ORCHESTRATION_PROTOCOL_VERSION,
          }),
        );
      }
      if (url.pathname === '/api/auth/websocket-ticket/rpc') {
        if (host.dropTickets) {
          return Effect.fail(
            new HttpClientError.HttpClientError({
              reason: new HttpClientError.TransportError({
                request,
                cause: new Error('socket hang up'),
              }),
            }),
          );
        }
        const pass = authorization?.replace(/^Bearer /, '') ?? '';
        if (host.refused.has(pass)) {
          return Effect.succeed(
            json(request, 401, {
              _tag: 'EnvironmentAuthInvalidError',
              code: 'auth_invalid',
              reason: 'invalid_credential',
            }),
          );
        }
        return Effect.succeed(
          json(request, 200, {
            ticket: `ticket-${host.requests.length}`,
            expiresAt: '2026-11-29T00:00:30.000Z',
          }),
        );
      }
      return Effect.succeed(json(request, 404, {}));
    }),
  );

/** Sessions that stay up until the test closes them; the socket layer is never built. */
const sessionsOf = (host: FakeHost) =>
  Layer.succeed(
    RpcSessionFactory,
    RpcSessionFactory.of({
      connect: Effect.fn('RpcSessionFactory.connect')(function* () {
        const lost = yield* Deferred.make<never, ConnectionAttemptError>();
        host.sessions.push(lost);
        return {
          initialConfig: Effect.never,
          ready: Effect.void,
          probe: Effect.void,
          inboundFrames: Effect.succeed(0),
          awaitingReply: Effect.succeed(false),
          closed: Deferred.await(lost),
        } as unknown as RpcSession;
      }),
    }),
  );

const clientLayer = (
  host: FakeHost,
  options: Omit<HostConnection.WebSocketHostOptions, 'httpBaseUrl'> & {
    readonly httpBaseUrl?: string;
  },
) =>
  EnvironmentSupervisor.layer(target).pipe(
    Layer.provide(
      Layer.effect(
        ConnectionDriver,
        HostConnection.makeWebSocketDriver({ httpBaseUrl: ADDRESS, ...options }),
      ).pipe(
        Layer.provide(
          Layer.mergeAll(
            sessionsOf(host),
            Layer.succeed(HttpClient.HttpClient, httpOf(host)),
            Layer.succeed(Socket.WebSocketConstructor, () => {
              throw new Error('The fake session opens no socket.');
            }),
          ),
        ),
      ),
    ),
    Layer.provide(Layer.mergeAll(Connectivity.layerUnknown, Wakeups.layerNone)),
  );

/** A provider that signs a new pass of `lifetimeSeconds` at each call, issued now. */
const providerOf = (issued: Ref.Ref<Array<string>>) => fakePassProvider(issued, 300);

/** What a test writes down to look for passes in: JSON, or the value's own string. */
const textOf = (value: unknown): string => JSON.stringify(value) ?? String(value);

const stateWhere = Effect.fn('stateWhere')(function* (
  predicate: (state: SupervisorConnectionState) => boolean,
) {
  const supervisor = yield* EnvironmentSupervisor.EnvironmentSupervisor;
  return yield* SubscriptionRef.changes(supervisor.state).pipe(
    Stream.filter(predicate),
    Stream.runHead,
    Effect.map(Option.getOrThrow),
  );
});

/** Every state the supervisor reports, from now on, into `seen`. */
const recordStates = Effect.fn('recordStates')(function* (seen: Array<SupervisorConnectionState>) {
  const supervisor = yield* EnvironmentSupervisor.EnvironmentSupervisor;
  yield* SubscriptionRef.changes(supervisor.state).pipe(
    Stream.runForEach((state) => Effect.sync(() => seen.push(state))),
    Effect.forkScoped,
  );
});

const ticketPasses = (host: FakeHost) =>
  host.requests
    .filter((request) => request.path === '/api/auth/websocket-ticket/rpc')
    .map((request) => request.authorization?.replace(/^Bearer /, ''));

describe("the WebSocket driver's pass", () => {
  it.effect(
    'asks for a pass once, renews it before it runs out, and opens the next session with it',
    () =>
      Effect.gen(function* () {
        const host = makeFakeHost();
        const issued = yield* Ref.make<Array<string>>([]);
        const seen: Array<SupervisorConnectionState> = [];
        yield* Effect.gen(function* () {
          yield* stateWhere((state) => state.phase === 'connected');
          yield* recordStates(seen);
          expect(yield* Ref.get(issued)).toHaveLength(1);

          // 30 seconds before the five minutes run out, and not before.
          yield* TestClock.adjust('269 seconds');
          expect(yield* Ref.get(issued)).toHaveLength(1);
          expect(host.sessions).toHaveLength(1);
          yield* TestClock.adjust('1 second');
          const renewed = yield* stateWhere(
            (state) => state.phase === 'connected' && state.generation === 2,
          );
          expect(renewed.attempt).toBe(1);
          expect(host.sessions).toHaveLength(2);

          // The renewed pass is renewed in its turn, 270 seconds after it came.
          yield* TestClock.adjust('270 seconds');
          yield* stateWhere((state) => state.phase === 'connected' && state.generation === 3);
          const passes = yield* Ref.get(issued);
          expect(passes).toHaveLength(3);
          expect(ticketPasses(host)).toEqual(passes);
        }).pipe(Effect.provide(clientLayer(host, { pass: providerOf(issued) })), Effect.scoped);
        // A renewal replaces the session as nothing that failed: no backoff, no failure.
        expect(seen.some((state) => state.phase === 'backoff' || state.phase === 'blocked')).toBe(
          false,
        );
        expect(seen.every((state) => state.lastFailure === null)).toBe(true);
      }),
  );

  it.effect(
    'replaces a session no more often than every five seconds, however short its passes',
    () =>
      Effect.gen(function* () {
        const host = makeFakeHost();
        const issued = yield* Ref.make<Array<string>>([]);
        yield* Effect.gen(function* () {
          yield* stateWhere((state) => state.phase === 'connected');
          // Passes of one second would be renewed every 750 ms: 80 sessions in a minute.
          for (let second = 0; second < 60; second++) yield* TestClock.adjust('1 second');
          yield* stateWhere((state) => state.phase === 'connected');
        }).pipe(
          Effect.provide(clientLayer(host, { pass: fakePassProvider(issued, 1) })),
          Effect.scoped,
        );
        expect(host.sessions.length).toBeGreaterThanOrEqual(12);
        expect(host.sessions.length).toBeLessThanOrEqual(13);
      }),
  );

  it.effect(
    'asks the app once more when the host refuses a ticket, and connects on its answer',
    () =>
      Effect.gen(function* () {
        const host = makeFakeHost();
        const issued = yield* Ref.make<Array<string>>([]);
        const seen: Array<SupervisorConnectionState> = [];
        host.refused.add(fakePass({ serial: 1, issuedAtSeconds: 0, lifetimeSeconds: 300 }));
        yield* Effect.gen(function* () {
          yield* recordStates(seen);
          yield* stateWhere((state) => state.phase === 'connected');
          const passes = yield* Ref.get(issued);
          expect(passes).toHaveLength(2);
          expect(ticketPasses(host)).toEqual(passes);
        }).pipe(Effect.provide(clientLayer(host, { pass: providerOf(issued) })), Effect.scoped);
        expect(seen.some((state) => state.phase === 'blocked')).toBe(false);
      }),
  );

  it.effect('parks once the next pass is refused too, and asks the app again on a retry', () =>
    Effect.gen(function* () {
      const host = makeFakeHost();
      const issued = yield* Ref.make<Array<string>>([]);
      for (const serial of [1, 2]) {
        host.refused.add(fakePass({ serial, issuedAtSeconds: 0, lifetimeSeconds: 300 }));
      }
      yield* Effect.gen(function* () {
        const blocked = yield* stateWhere((state) => state.phase === 'blocked');
        expect(blocked.lastFailure).toMatchObject({
          _tag: 'ConnectionBlockedError',
          reason: 'authentication',
          httpStatus: 401,
        });
        expect(yield* Ref.get(issued)).toHaveLength(2);
        expect(host.sessions).toHaveLength(0);

        // Parked: the clock asks nothing of the app.
        yield* TestClock.adjust('10 minutes');
        expect(yield* Ref.get(issued)).toHaveLength(2);

        const supervisor = yield* EnvironmentSupervisor.EnvironmentSupervisor;
        yield* supervisor.retryNow;
        yield* stateWhere((state) => state.phase === 'connected');
        expect(yield* Ref.get(issued)).toHaveLength(3);
      }).pipe(Effect.provide(clientLayer(host, { pass: providerOf(issued) })), Effect.scoped);
    }),
  );

  it.effect('parks without a second ticket when the app hands back the refused pass', () =>
    Effect.gen(function* () {
      const host = makeFakeHost();
      const pass = fakePass({ serial: 1, issuedAtSeconds: 0, lifetimeSeconds: 300 });
      host.refused.add(pass);
      const asked = yield* Ref.make(0);
      yield* Effect.gen(function* () {
        yield* stateWhere((state) => state.phase === 'blocked');
        expect(yield* Ref.get(asked)).toBe(2);
        expect(ticketPasses(host)).toEqual([pass]);
      }).pipe(
        Effect.provide(
          clientLayer(host, {
            pass: Ref.update(asked, (count) => count + 1).pipe(Effect.as(pass)),
          }),
        ),
        Effect.scoped,
      );
    }),
  );
});

describe("the WebSocket driver's address", () => {
  it.effect('refuses an address that is no origin over https, before any request or pass', () =>
    Effect.gen(function* () {
      for (const address of [
        `${ADDRESS}/sessions/${SESSION}`,
        `${ADDRESS}/?pass=from-the-page`,
        'https://person:secret@catalog-portal.sprocket.example',
        'wss://catalog-portal.sprocket.example',
        'http://catalog-portal.sprocket.example',
        'catalog-portal',
      ]) {
        const host = makeFakeHost();
        const asked = yield* Ref.make(0);
        const blocked = yield* stateWhere((state) => state.phase === 'blocked').pipe(
          Effect.provide(
            clientLayer(host, {
              httpBaseUrl: address,
              pass: Ref.update(asked, (count) => count + 1).pipe(Effect.as('pass')),
            }),
          ),
          Effect.scoped,
        );
        expect(blocked.lastFailure, address).toMatchObject({
          _tag: 'ConnectionBlockedError',
          reason: 'configuration',
        });
        expect(blocked.lastFailure?.message).toContain("Sprocket's host");
        expect(blocked.lastFailure?.message).not.toContain('sprocket.example');
        expect(blocked.lastFailure?.message).not.toContain('secret');
        expect(host.requests, address).toEqual([]);
        expect(yield* Ref.get(asked), address).toBe(0);
      }
    }),
  );

  it.effect("takes the session gateway's address for its session, and refuses another's", () =>
    Effect.gen(function* () {
      const host = makeFakeHost();
      const issued = yield* Ref.make<Array<string>>([]);
      const gatewayAddress = `https://${SESSION}-${TAG}.sessions.sprocket.example`;
      const up = yield* stateWhere(
        (state) => state.phase === 'connected' || state.phase === 'blocked',
      ).pipe(
        Effect.provide(
          clientLayer(host, {
            httpBaseUrl: gatewayAddress,
            gateway: true,
            pass: providerOf(issued),
          }),
        ),
        Effect.scoped,
      );
      expect(up.phase).toBe('connected');

      const another = makeFakeHost();
      const blocked = yield* stateWhere((state) => state.phase === 'blocked').pipe(
        Effect.provide(
          clientLayer(another, {
            httpBaseUrl: `https://session-other-${TAG}.sessions.sprocket.example`,
            gateway: true,
            pass: providerOf(issued),
          }),
        ),
        Effect.scoped,
      );
      expect(blocked.lastFailure?.message).toBe(
        "The address of Sprocket's host is not the session gateway's address for its session.",
      );
      expect(another.requests).toEqual([]);
    }),
  );
});

/**
 * Where in `value` the text `needle` is held: every string reachable through its own properties
 * (named, symbol and hidden), arrays, maps and sets, so a `Headers` object or a request kept
 * anywhere is found whatever its rendering redacts. A `Redacted` value keeps its value out of
 * reach, so it holds nothing.
 */
const pathsHolding = (
  value: unknown,
  needle: string,
  path = '',
  seen = new WeakSet<object>(),
): Array<string> => {
  if (typeof value === 'string') return value.includes(needle) ? [path] : [];
  if (typeof value !== 'object' || value === null || seen.has(value)) return [];
  seen.add(value);
  const children: Array<[string, unknown]> =
    value instanceof Map
      ? [...value].flatMap(([key, entry], index) => [
          [`${path}<key ${index}>`, key],
          [`${path}.${String(key)}`, entry],
        ])
      : value instanceof Set
        ? [...value].map((entry, index) => [`${path}[${index}]`, entry])
        : Reflect.ownKeys(value).map((key) => {
            try {
              return [`${path}.${String(key)}`, (value as Record<PropertyKey, unknown>)[key]];
            } catch {
              return [`${path}.${String(key)}`, undefined];
            }
          });
  return children.flatMap(([childPath, child]) => pathsHolding(child, needle, childPath, seen));
};

/** The app's provider: a pass of five minutes, but none while cloud-api is away (260 s to 299 s). */
const providerAwayAtRenewal = (issued: Ref.Ref<Array<string>>) =>
  Effect.flatMap(Clock.currentTimeMillis, (now) =>
    now >= 260_000 && now < 300_000
      ? Effect.fail(
          new ConnectionTransientError({ reason: 'network', detail: 'cloud-api did not answer.' }),
        )
      : providerOf(issued),
  );

describe('where the pass is never written', () => {
  it.effect('no error, log line or span holds a pass, refused, dropped or renewed', () =>
    Effect.gen(function* () {
      const host = makeFakeHost();
      const issued = yield* Ref.make<Array<string>>([]);
      const logged: Array<{
        readonly message: unknown;
        readonly annotations: unknown;
        readonly cause: unknown;
      }> = [];
      const spans: Array<Tracer.NativeSpan> = [];
      const tracer = Tracer.make({
        span(options) {
          const span = new Tracer.NativeSpan(options);
          spans.push(span);
          return span;
        },
      });
      const failures: Array<ConnectionAttemptError> = [];
      host.refused.add(fakePass({ serial: 1, issuedAtSeconds: 0, lifetimeSeconds: 300 }));

      // An app that traces every header and redacts none, here and wherever the test renders.
      const rendered = yield* Effect.gen(function* () {
        yield* Effect.gen(function* () {
          yield* stateWhere((state) => state.phase === 'connected');
          // The renewal fails while cloud-api is away (tried again, then logged), so the session
          // lasts until the host closes it as its pass runs out.
          yield* TestClock.adjust('300 seconds');
          expect(host.sessions).toHaveLength(1);
          // The host closes it, and drops the next ticket request.
          host.dropTickets = true;
          yield* Deferred.fail(
            host.sessions[0]!,
            new ConnectionTransientError({
              reason: 'transport',
              detail: 'The socket closed (4401).',
            }),
          );
          // The loss of a live session is retried almost at once, and that attempt fails.
          yield* stateWhere((state) => state.phase === 'backoff');
          yield* TestClock.adjust('1 second');
          const backoff = yield* stateWhere(
            (state) => state.phase === 'backoff' && state.lastFailure !== null,
          );
          failures.push(backoff.lastFailure!);
        }).pipe(
          Effect.provide(
            clientLayer(host, { pass: providerAwayAtRenewal(issued) }).pipe(
              Layer.provide(
                Logger.layer(
                  [
                    Logger.make(({ message, cause, fiber }) => {
                      logged.push({
                        message,
                        annotations: fiber.getRef(References.CurrentLogAnnotations),
                        cause,
                      });
                    }),
                  ],
                  { mergeWithExisting: false },
                ),
              ),
            ),
          ),
          Effect.scoped,
        );
        // Rendered in this fiber, whose list redacts nothing, so a `Headers` object that leaked
        // into any of them would print its pass.
        const texts: Array<string> = [];
        for (const line of logged)
          texts.push(
            textOf(line.message),
            textOf(line.annotations),
            Cause.pretty(line.cause as Cause.Cause<unknown>),
          );
        for (const failure of failures)
          texts.push(failure.message, textOf(failure), String(failure));
        for (const span of spans) {
          texts.push(span.name);
          for (const [key, value] of span.attributes) texts.push(`${key}=${textOf(value)}`);
          for (const [name, , attributes] of span.events) texts.push(name, textOf(attributes));
          if (span.status._tag === 'Ended' && Exit.isFailure(span.status.exit)) {
            texts.push(Cause.pretty(span.status.exit.cause));
          }
        }
        return texts.join('\n');
      }).pipe(
        Effect.provideService(HttpClient.TracerHeaderFilter, () => true),
        Effect.provideService(Headers.CurrentRedactedNames, []),
        Effect.withTracer(tracer),
      );

      expect(logged.map((line) => String(line.message))).toEqual([
        "The session's pass could not be renewed before it runs out; the connection asks again once its host closes the socket.",
      ]);
      const traced = spans.flatMap((span) => {
        const value = span.attributes.get('http.request.header.authorization');
        return value === undefined ? [] : [value];
      });
      expect(traced.length).toBeGreaterThan(0);
      expect(new Set(traced)).toEqual(new Set(['<redacted>']));

      const passes = yield* Ref.get(issued);
      // The refused one, the one that connected, and the one the dropped ticket was asked with.
      expect(passes).toHaveLength(3);
      // Two spans' ends hold a pass as their makers have it: effect's own HTTP client span (the
      // one with `http.request.method`) ends with the client's error, which keeps its request,
      // and rendered (above) it prints no header; the app's provider (`fakePassProvider`) ends
      // with the pass it returns. Every span of the client's, its attributes and events, and
      // everything the client hands the app, holds no pass at all.
      const clientsOwn = (span: Tracer.NativeSpan) =>
        !span.attributes.has('http.request.method') && span.name !== 'fakePassProvider';
      const held = [
        ...logged.map((line, index) => [`log ${index}`, line] as const),
        ...failures.map((failure, index) => [`failure ${index}`, failure] as const),
        ...spans.map(
          (span) =>
            [
              `span ${span.name}`,
              {
                attributes: span.attributes,
                events: span.events,
                exit: clientsOwn(span) && span.status._tag === 'Ended' ? span.status.exit : null,
              },
            ] as const,
        ),
      ];
      expect(spans.filter(clientsOwn).length).toBeGreaterThan(spans.length / 2);
      for (const pass of passes) {
        const signature = pass.split('.')[2]!;
        expect(rendered).not.toContain(signature);
        expect(held.flatMap(([where, value]) => pathsHolding(value, signature, where))).toEqual([]);
      }
    }),
  );
});
