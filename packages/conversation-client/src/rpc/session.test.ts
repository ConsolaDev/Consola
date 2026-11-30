/**
 * t3's `rpc/session.test.ts`, over the fork's session: a socket the test hands in (as the driver
 * hands one in), and the host's config read as `hostWire.ts` reads it. t3's cases for config the
 * fork does not read (themes, usage sources, host pressure, the host clock) and for its durable
 * config state are left out.
 */
import { EnvironmentId } from '@consola/conversation';
import {
  SOCKET_JOINED_FRAME_MAX_BYTES,
  splitSocketFrame,
} from '@consola/conversation/socketFrameParts';
import { ServerProvider } from '@consola/harness-core';
import { describe, expect, it } from '@effect/vitest';
import * as Cause from 'effect/Cause';
import * as Deferred from 'effect/Deferred';
import * as Effect from 'effect/Effect';
import * as Exit from 'effect/Exit';
import * as Fiber from 'effect/Fiber';
import * as Layer from 'effect/Layer';
import * as Queue from 'effect/Queue';
import * as Schema from 'effect/Schema';
import * as Stream from 'effect/Stream';
import * as Socket from 'effect/socket/Socket';
import * as TestClock from 'effect/testing/TestClock';

import {
  ConnectionBlockedError,
  ConnectionTransientError,
  HostConnectionTarget,
} from '../connection/model.ts';
import type { PreparedConnection } from '../connection/model.ts';
import { HOST_WS_METHODS, HostConfig } from './hostWire.ts';
import type { HostConfigStreamEvent } from './hostWire.ts';
import * as RpcSession from './session.ts';

type SocketEventType = 'open' | 'message' | 'close' | 'error';
type SocketEvent = {
  readonly code?: number;
  readonly data?: unknown;
  readonly reason?: string;
  readonly type: SocketEventType;
};
type SocketListener = (event: SocketEvent) => void;

class TestWebSocket {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSING = 2;
  static readonly CLOSED = 3;

  readyState = TestWebSocket.CONNECTING;
  readonly sent: string[] = [];
  readonly url: string;
  readonly sentChanges: Queue.Queue<void>;
  private readonly listeners = new Map<SocketEventType, Set<SocketListener>>();

  constructor(url: string, sentChanges: Queue.Queue<void>) {
    this.url = url;
    this.sentChanges = sentChanges;
  }

  addEventListener(type: SocketEventType, listener: SocketListener) {
    const listeners = this.listeners.get(type) ?? new Set<SocketListener>();
    listeners.add(listener);
    this.listeners.set(type, listeners);
  }

  removeEventListener(type: SocketEventType, listener: SocketListener) {
    this.listeners.get(type)?.delete(listener);
  }

  send(data: string) {
    this.sent.push(data);
    Queue.offerUnsafe(this.sentChanges, undefined);
  }

  close(code = 1000, reason = '') {
    if (this.readyState === TestWebSocket.CLOSED) {
      return;
    }
    this.readyState = TestWebSocket.CLOSED;
    this.emit('close', { code, reason, type: 'close' });
  }

  open() {
    this.readyState = TestWebSocket.OPEN;
    this.emit('open', { type: 'open' });
  }

  serverMessage(data: string) {
    this.emit('message', { data, type: 'message' });
  }

  private emit(type: SocketEventType, event: SocketEvent) {
    for (const listener of this.listeners.get(type) ?? []) {
      listener(event);
    }
  }
}

const TARGET = new HostConnectionTarget({
  environmentId: EnvironmentId.make('session-sprocket'),
  label: "Sprocket's host",
});

const PREPARED: PreparedConnection = {
  environmentId: TARGET.environmentId,
  label: TARGET.label,
  target: TARGET,
  httpBaseUrl: 'https://sessions.sprocket.test',
};

const SOCKET_URL = 'wss://sessions.sprocket.test/ws?wsTicket=test&frameParts=1';

const PROVIDER = Schema.decodeSync(ServerProvider)({
  instanceId: 'codex',
  driver: 'codex',
  enabled: true,
  installed: true,
  version: '1.0.0',
  status: 'ready',
  auth: { status: 'authenticated' },
  checkedAt: '2026-04-10T00:00:00.000Z',
  models: [{ slug: 'gpt', name: 'GPT', isCustom: false, capabilities: null }],
  slashCommands: [{ name: 'compact' }],
});

const HOST_CONFIG: HostConfig = {
  environment: {
    environmentId: TARGET.environmentId,
    label: 'Consola host',
    serverVersion: '0.0.0-test',
  },
  cwd: '/home/sprocket/catalog-portal',
  providers: [],
};

const RpcRequest = Schema.TaggedStruct('Request', {
  id: Schema.Union([Schema.String, Schema.Number]),
  payload: Schema.Unknown,
  tag: Schema.String,
});
const decodeJson = Schema.decodeUnknownSync(Schema.fromJsonString(Schema.Unknown));
const isRpcRequest = Schema.is(RpcRequest);
const encodeJson = Schema.encodeUnknownSync(Schema.fromJsonString(Schema.Unknown));
const encodeHostConfig = Schema.encodeSync(HostConfig);
const encodeDefect = Schema.encodeSync(Schema.Defect());
const ENCODED_HOST_CONFIG = encodeHostConfig(HOST_CONFIG);
const encodeProvider = Schema.encodeSync(ServerProvider);

const providerStatuses = (checkedAt: string): HostConfigStreamEvent => ({
  version: 1,
  type: 'providerStatuses',
  payload: { providers: [{ ...PROVIDER, checkedAt }] },
});
const encodeEvent = (event: HostConfigStreamEvent): unknown =>
  event.type === 'providerStatuses'
    ? {
        ...event,
        payload: { providers: event.payload.providers.map((provider) => encodeProvider(provider)) },
      }
    : event;

const makeFactory = Effect.fn('TestRpcSessionFactory.make')(function* (
  options: RpcSession.RpcSessionOptions = {},
) {
  const sentChanges = yield* Queue.unbounded<void>();
  const sockets = Object.assign([] as TestWebSocket[], { changes: yield* Queue.unbounded<void>() });
  const layerConstructor = Layer.succeed(Socket.WebSocketConstructor, (url) => {
    const socket = new TestWebSocket(url, sentChanges);
    sockets.push(socket);
    Queue.offerUnsafe(sockets.changes, undefined);
    return socket;
  });
  const factory = yield* RpcSession.RpcSessionFactory.pipe(
    Effect.provide(RpcSession.layer(options)),
  );
  // The driver hands the session one socket per connection, as `connection/host.ts` does.
  const connect = (connection: PreparedConnection = PREPARED) =>
    factory.connect(
      connection,
      Socket.layerWebSocket(SOCKET_URL).pipe(Layer.provide(layerConstructor)),
    );
  return { connect, sockets };
});

const awaitSocket = Effect.fn('TestRpcSessionFactory.awaitSocket')(function* (
  sockets: readonly TestWebSocket[] & { readonly changes: Queue.Queue<void> },
  index = 0,
) {
  for (;;) {
    const socket = sockets[index];
    if (socket) {
      return socket;
    }
    yield* Queue.take(sockets.changes);
  }
});

const awaitRequest = Effect.fn('TestRpcSessionFactory.awaitRequest')(function* (
  socket: TestWebSocket,
  index = 0,
) {
  for (;;) {
    const request = socket.sent.map((message) => decodeJson(message)).filter(isRpcRequest)[index];
    if (request) {
      return request;
    }
    yield* Queue.take(socket.sentChanges);
  }
});

const completeInitialConfig = Effect.fn('TestRpcSessionFactory.completeInitialConfig')(function* (
  socket: TestWebSocket,
  config: unknown = ENCODED_HOST_CONFIG,
) {
  const request = yield* awaitRequest(socket);
  expect(request).toMatchObject({
    _tag: 'Request',
    tag: HOST_WS_METHODS.subscribeServerConfig,
    payload: { workspaceSnapshotsOnDemand: true },
  });
  socket.serverMessage(
    encodeJson({
      _tag: 'Chunk',
      requestId: request.id,
      values: [{ version: 1, type: 'snapshot', config }],
    }),
  );
});

const publishConfigEvents = Effect.fn('TestRpcSessionFactory.publishConfigEvents')(function* (
  socket: TestWebSocket,
  events: readonly unknown[],
) {
  const request = yield* awaitRequest(socket);
  socket.serverMessage(encodeJson({ _tag: 'Chunk', requestId: request.id, values: events }));
});

/** A session whose first config arrived. */
const readySession = Effect.fn('TestRpcSessionFactory.readySession')(function* () {
  const { connect, sockets } = yield* makeFactory();
  const session = yield* connect();
  const readyFiber = yield* Effect.forkChild(session.ready);
  const socket = yield* awaitSocket(sockets);
  socket.open();
  yield* completeInitialConfig(socket);
  yield* Fiber.join(readyFiber);
  return { session, socket, sockets };
});

describe('RpcSessionFactory', () => {
  it.effect.each([
    { established: false, closedWith: { _tag: 'ConnectionBlockedError', reason: 'unsupported' } },
    {
      established: true,
      closedWith: { _tag: 'ConnectionTransientError', reason: 'remote-unavailable' },
    },
  ])(
    'ends the session when config fails to decode, after readiness=$established',
    ({ established, closedWith }) =>
      Effect.gen(function* () {
        const { connect, sockets } = yield* makeFactory();
        const session = yield* connect();
        const ready = yield* session.ready.pipe(Effect.exit, Effect.forkChild);
        const socket = yield* awaitSocket(sockets);
        socket.open();
        if (established) {
          yield* completeInitialConfig(socket);
          yield* Fiber.join(ready);
          yield* completeInitialConfig(socket, { ...ENCODED_HOST_CONFIG, cwd: 42 });
        } else {
          yield* completeInitialConfig(socket, { ...ENCODED_HOST_CONFIG, cwd: 42 });
          expect(yield* Fiber.join(ready)).toMatchObject({
            _tag: 'Failure',
            cause: { reasons: [{ _tag: 'Fail', error: { reason: 'unsupported' } }] },
          });
        }

        expect(yield* Effect.flip(session.closed)).toMatchObject({ ...closedWith, hop: 'server' });
      }).pipe(Effect.scoped),
  );

  it.effect(
    'fails readiness with the disconnect when the socket closes before its first config',
    () =>
      Effect.gen(function* () {
        const { connect, sockets } = yield* makeFactory();
        const session = yield* connect();
        const ready = yield* Effect.forkChild(Effect.flip(session.ready));
        const socket = yield* awaitSocket(sockets);
        socket.open();
        yield* awaitRequest(socket);
        socket.close(1012, 'service restart');

        for (const error of [yield* Fiber.join(ready), yield* Effect.flip(session.closed)]) {
          expect(error).toMatchObject({
            _tag: 'ConnectionTransientError',
            reason: 'transport',
            detail: "Sprocket's host disconnected.",
          });
        }
      }).pipe(Effect.scoped),
  );

  it.effect('joins a large config snapshot the host sends in parts at 4000 bytes per second', () =>
    Effect.gen(function* () {
      const { connect, sockets } = yield* makeFactory();
      const session = yield* connect();
      const readyFiber = yield* Effect.forkChild(session.ready);
      const socket = yield* awaitSocket(sockets);
      socket.open();
      const request = yield* awaitRequest(socket);
      // Multi-byte text, so parts must be sized in UTF-8 bytes and never split a surrogate pair.
      const config = { ...HOST_CONFIG, cwd: '/' + 'é€😀x'.repeat(32 * 1024) };
      const frame = encodeJson({
        _tag: 'Chunk',
        requestId: request.id,
        values: [{ version: 1, type: 'snapshot', config: encodeHostConfig(config) }],
      });
      // Over 48 KiB, so the host (`rpcServer.ts`, `frameParts=1`) sends it as parts.
      expect(new TextEncoder().encode(frame).length).toBeGreaterThan(48 * 1024);
      const parts = splitSocketFrame(frame);
      expect(parts.length).toBeGreaterThan(1);

      for (const part of parts) {
        const bytes = new TextEncoder().encode(part);
        // Each part takes about 12 seconds: the session stays up because each one counts as a
        // frame, short of the 15-second ping timeout.
        yield* TestClock.adjust((bytes.length / 4000) * 1000);
        socket.serverMessage(new TextDecoder().decode(bytes));
      }
      yield* Fiber.join(readyFiber);

      expect(yield* session.initialConfig).toEqual(config);
    }),
  );

  it.effect("ends the session when a host's parts join past the limit of a joined frame", () =>
    Effect.gen(function* () {
      const { session, socket } = yield* readySession();
      // Five parts of 15 MiB, none of them a frame's end: the fifth joins past 64 MiB.
      const part = '\u001e' + 'x'.repeat(15 * 1024 * 1024);
      expect(5 * (part.length - 1)).toBeGreaterThan(SOCKET_JOINED_FRAME_MAX_BYTES);
      for (let index = 0; index < 5; index += 1) socket.serverMessage(part);

      const closed = yield* Effect.flip(session.closed);
      expect(closed).toMatchObject({ _tag: 'ConnectionTransientError', reason: 'transport' });
      expect(socket.readyState).toBe(TestWebSocket.CLOSED);
    }).pipe(Effect.scoped),
  );

  it.effect('owns one scoped socket and exposes readiness, the probe and closure', () =>
    Effect.gen(function* () {
      const { session, socket, sockets } = yield* readySession();

      expect(socket.url).toBe(SOCKET_URL);
      expect(yield* session.initialConfig).toEqual(HOST_CONFIG);
      expect(socket.sent.map((message) => decodeJson(message)).filter(isRpcRequest)).toHaveLength(
        1,
      );

      const probeFiber = yield* Effect.forkChild(session.probe);
      const probeRequest = yield* awaitRequest(socket, 1);
      expect(probeRequest).toMatchObject({
        _tag: 'Request',
        tag: HOST_WS_METHODS.serverProbe,
        payload: {},
      });
      socket.serverMessage(
        encodeJson({
          _tag: 'Exit',
          requestId: probeRequest.id,
          exit: { _tag: 'Success', value: {} },
        }),
      );
      yield* Fiber.join(probeFiber);

      expect(
        socket.sent
          .map((message) => decodeJson(message))
          .filter(isRpcRequest)
          .map((request) => request.tag),
      ).toEqual([HOST_WS_METHODS.subscribeServerConfig, HOST_WS_METHODS.serverProbe]);

      socket.close(1012, 'service restart');
      const error = yield* Effect.flip(session.closed);
      const configStreamError = yield* session
        .subscribeServerConfig()
        .pipe(Stream.runDrain, Effect.flip);

      expect(error).toBeInstanceOf(ConnectionTransientError);
      expect(error).toMatchObject({
        reason: 'transport',
        message: "Sprocket's host disconnected.",
      });
      expect(configStreamError).toMatchObject({ _tag: 'RpcClientError' });
      yield* Effect.yieldNow;
      expect(sockets).toHaveLength(1);
    }),
  );

  it.effect('maps a refused probe to a blocked connection', () =>
    Effect.gen(function* () {
      const { session, socket } = yield* readySession();
      const probeFiber = yield* Effect.forkChild(Effect.flip(session.probe));
      const probeRequest = yield* awaitRequest(socket, 1);
      socket.serverMessage(
        encodeJson({
          _tag: 'Exit',
          requestId: probeRequest.id,
          exit: {
            _tag: 'Failure',
            cause: [
              {
                _tag: 'Fail',
                error: {
                  _tag: 'EnvironmentAuthorizationError',
                  message: 'probe refused',
                  requiredScope: 'orchestration:read',
                },
              },
            ],
          },
        }),
      );

      const error = yield* Fiber.join(probeFiber);
      expect(error).toBeInstanceOf(ConnectionBlockedError);
      expect(error).toMatchObject({ reason: 'permission', hop: 'server' });
    }),
  );

  it.effect('counts every inbound frame, including ones that answer no request', () =>
    Effect.gen(function* () {
      const { session, socket } = yield* readySession();
      const before = yield* session.inboundFrames;

      socket.serverMessage(encodeJson({ _tag: 'Pong' }));

      expect(yield* session.inboundFrames).toBe(before + 1);
    }),
  );

  it.effect('awaits a reply from a request until the next inbound frame', () =>
    Effect.gen(function* () {
      const { session, socket } = yield* readySession();
      expect(yield* session.awaitingReply).toBe(false);

      yield* Effect.forkChild(session.probe);
      yield* awaitRequest(socket, 1);
      expect(yield* session.awaitingReply).toBe(true);

      socket.serverMessage(encodeJson({ _tag: 'Pong' }));
      expect(yield* session.awaitingReply).toBe(false);
    }),
  );

  it.effect('closes the socket when the session scope is released', () =>
    Effect.gen(function* () {
      const { connect, sockets } = yield* makeFactory();

      yield* Effect.scoped(
        Effect.gen(function* () {
          const session = yield* connect();
          const readyFiber = yield* Effect.forkChild(session.ready);
          const socket = yield* awaitSocket(sockets);
          socket.open();
          yield* completeInitialConfig(socket);
          yield* Fiber.join(readyFiber);
        }),
      );

      expect(sockets[0]?.readyState).toBe(TestWebSocket.CLOSED);
    }),
  );

  it.effect('ends a stream at once when its socket closes', () =>
    Effect.gen(function* () {
      const { session, socket } = yield* readySession();
      // Like the supervisor: the closed session interrupts its streams, and a
      // stream interrupt must not wait for a socket that is gone.
      const ended = yield* Effect.forkChild(
        Effect.raceFirst(
          Effect.flip(session.closed),
          session.client[HOST_WS_METHODS.subscribeServerConfig]({}).pipe(
            Stream.runDrain,
            Effect.andThen(Effect.never),
          ),
        ),
      );
      yield* awaitRequest(socket, 1);
      socket.close(1006);
      yield* TestClock.adjust('999 millis');

      expect(ended.pollUnsafe()).toBeDefined();
      // A request made after the close still fails instead of waiting forever.
      const lateProbe = yield* Effect.forkChild(session.probe);
      yield* TestClock.adjust('999 millis');
      expect(lateProbe.pollUnsafe()?._tag).toBe('Failure');
    }).pipe(Effect.scoped, Effect.provide(TestClock.layer())),
  );

  it.effect('replays current config and broadcasts updates to every subscriber', () =>
    Effect.gen(function* () {
      const { session, socket } = yield* readySession();

      const collectTwo = session.subscribeServerConfig().pipe(Stream.take(2), Stream.runCollect);
      const firstSubscriber = yield* Effect.forkChild(collectTwo);
      const secondSubscriber = yield* Effect.forkChild(collectTwo);
      yield* Effect.yieldNow;

      const update = providerStatuses('2026-04-10T00:05:00.000Z');
      yield* publishConfigEvents(socket, [encodeEvent(update)]);

      const firstEvents = Array.from(yield* Fiber.join(firstSubscriber));
      const secondEvents = Array.from(yield* Fiber.join(secondSubscriber));
      expect(firstEvents.map((event) => event.type)).toEqual(['snapshot', 'providerStatuses']);
      expect(secondEvents).toEqual(firstEvents);

      const replay = yield* session.subscribeServerConfig().pipe(Stream.runHead);
      expect(replay).toMatchObject({
        _tag: 'Some',
        value: {
          type: 'snapshot',
          config: { providers: [{ checkedAt: '2026-04-10T00:05:00.000Z' }] },
        },
      });
    }),
  );

  it.effect("keeps the session up through t3's config events a conversation does not read", () =>
    Effect.gen(function* () {
      const { session, socket } = yield* readySession();
      const observed = yield* Queue.unbounded<HostConfigStreamEvent>();
      yield* session.subscribeServerConfig().pipe(
        Stream.runForEach((event) => Queue.offer(observed, event)),
        Effect.forkChild,
      );
      expect((yield* Queue.take(observed)).type).toBe('snapshot');

      const update = providerStatuses('2026-04-10T00:05:00.000Z');
      yield* publishConfigEvents(socket, [
        { version: 1, type: 'keybindingsUpdated', payload: { keybindings: [], issues: [] } },
        { version: 1, type: 'settingsUpdated', payload: { settings: { anything: true } } },
        encodeEvent(update),
      ]);

      // The ignored kinds reach no subscriber, and the update after them arrives as it was sent.
      expect(yield* Queue.take(observed)).toEqual(update);
      expect(yield* Queue.size(observed)).toBe(0);
    }),
  );

  it.effect('recovers a slow subscriber after it misses updates, with a fresh snapshot', () =>
    Effect.gen(function* () {
      const { session, socket } = yield* readySession();

      const slowSubscriberStarted = yield* Deferred.make<void>();
      const releaseSlowSubscriber = yield* Deferred.make<void>();
      const updates = Array.from({ length: 66 }, (_, index) =>
        providerStatuses(`2026-04-10T01:${String(index).padStart(2, '0')}:00.000Z`),
      );
      const last = updates.at(-1)!;
      let firstEvent = true;
      const slowSubscriber = yield* session.subscribeServerConfig().pipe(
        Stream.mapEffect((event) => {
          if (!firstEvent) return Effect.succeed(event);
          firstEvent = false;
          return Deferred.succeed(slowSubscriberStarted, undefined).pipe(
            Effect.andThen(Deferred.await(releaseSlowSubscriber)),
            Effect.as(event),
          );
        }),
        Stream.takeUntil((event) => JSON.stringify(event) === JSON.stringify(last)),
        Stream.runCollect,
        Effect.forkChild,
      );
      yield* Deferred.await(slowSubscriberStarted);

      const observedByFastSubscriber = yield* Queue.unbounded<HostConfigStreamEvent>();
      yield* session.subscribeServerConfig().pipe(
        Stream.runForEach((event) => Queue.offer(observedByFastSubscriber, event)),
        Effect.forkChild,
      );
      expect((yield* Queue.take(observedByFastSubscriber)).type).toBe('snapshot');
      for (const event of updates) {
        yield* publishConfigEvents(socket, [encodeEvent(event)]);
        expect(yield* Queue.take(observedByFastSubscriber)).toEqual(event);
      }
      yield* Deferred.succeed(releaseSlowSubscriber, undefined);

      const recovered = Array.from(yield* Fiber.join(slowSubscriber));
      // It missed more than its buffer holds, so the gap is filled with a snapshot of the config
      // at that point, and the updates after it follow one by one.
      expect(recovered.slice(0, 2).map((event) => event.type)).toEqual(['snapshot', 'snapshot']);
      expect(recovered.length).toBeLessThan(updates.length + 1);
      let providers: readonly ServerProvider[] = [];
      for (const event of recovered) {
        if (event.type === 'snapshot') providers = event.config.providers;
        if (event.type === 'providerStatuses') providers = event.payload.providers;
      }
      expect(providers).toEqual(last.type === 'providerStatuses' ? last.payload.providers : []);
    }),
  );

  it.effect('closes the session when the config source dies', () =>
    Effect.gen(function* () {
      const { session, socket } = yield* readySession();

      const closedFiber = yield* session.closed.pipe(Effect.exit, Effect.forkChild);
      socket.serverMessage(
        encodeJson({
          _tag: 'Defect',
          defect: encodeDefect(new Error('config stream died')),
        }),
      );

      const closed = yield* Fiber.join(closedFiber);
      expect(Exit.isFailure(closed)).toBe(true);
      if (Exit.isFailure(closed)) {
        expect(Cause.hasDies(closed.cause)).toBe(true);
      }
    }),
  );

  it.effect('closes the session when the server interrupts the config stream', () =>
    Effect.gen(function* () {
      const { session, socket } = yield* readySession();

      const closedFiber = yield* Effect.forkChild(Effect.flip(session.closed));
      const request = yield* awaitRequest(socket);
      socket.serverMessage(
        encodeJson({
          _tag: 'Exit',
          requestId: request.id,
          exit: { _tag: 'Failure', cause: [{ _tag: 'Interrupt', fiberId: null }] },
        }),
      );

      expect(yield* Fiber.join(closedFiber)).toMatchObject({
        reason: 'remote-unavailable',
        detail: "Sprocket's host config subscription ended.",
      });
    }),
  );

  it.effect('closes the session as blocked when the host refuses the config subscription', () =>
    Effect.gen(function* () {
      const { session, socket } = yield* readySession();

      const closedFiber = yield* session.closed.pipe(Effect.exit, Effect.forkChild);
      const request = yield* awaitRequest(socket);
      socket.serverMessage(
        encodeJson({
          _tag: 'Exit',
          requestId: request.id,
          exit: {
            _tag: 'Failure',
            cause: [
              {
                _tag: 'Fail',
                error: {
                  _tag: 'EnvironmentAuthorizationError',
                  message: 'config subscription rejected',
                  requiredScope: 'orchestration:read',
                },
              },
            ],
          },
        }),
      );

      const closed = yield* Fiber.join(closedFiber);
      expect(Exit.isFailure(closed)).toBe(true);
      if (Exit.isFailure(closed)) {
        expect(Cause.squash(closed.cause)).toBeInstanceOf(ConnectionBlockedError);
        expect(Cause.squash(closed.cause)).toMatchObject({ reason: 'permission' });
      }
    }),
  );

  it.effect('rejects a host config for another session', () =>
    Effect.gen(function* () {
      const { connect, sockets } = yield* makeFactory();
      const session = yield* connect();
      const readyFiber = yield* Effect.forkChild(Effect.flip(session.ready));
      const configFiber = yield* session
        .subscribeServerConfig()
        .pipe(Stream.runHead, Effect.flip, Effect.forkChild);
      const socket = yield* awaitSocket(sockets);
      socket.open();
      yield* completeInitialConfig(socket, {
        ...ENCODED_HOST_CONFIG,
        environment: { ...ENCODED_HOST_CONFIG.environment, environmentId: 'session-other' },
      });

      const error = yield* Fiber.join(readyFiber);
      expect(error).toMatchObject({
        reason: 'configuration',
        message: 'This address now serves another session, not session-sprocket.',
      });
      // The id the host answered with is the host's to choose; Consola's sentence never says it.
      expect(error.message).not.toContain('session-other');
      expect((yield* Fiber.join(configFiber))._tag).toBe('RpcClientError');
    }),
  );

  it.effect('keeps reading replies after closing a stream with a full buffer', () =>
    Effect.gen(function* () {
      const { session, socket } = yield* readySession();

      const consuming = yield* Deferred.make<void>();
      const streamFiber = yield* session.client[HOST_WS_METHODS.subscribeServerConfig]({}).pipe(
        Stream.runForEach(() =>
          Deferred.succeed(consuming, undefined).pipe(Effect.andThen(Effect.never)),
        ),
        Effect.forkChild,
      );
      const streamRequest = yield* awaitRequest(socket, 1);
      const snapshot = { version: 1, type: 'snapshot', config: ENCODED_HOST_CONFIG };
      socket.serverMessage(
        encodeJson({
          _tag: 'Chunk',
          requestId: streamRequest.id,
          values: Array.from({ length: 64 }, () => snapshot),
        }),
      );
      yield* Deferred.await(consuming);
      yield* Fiber.interrupt(streamFiber);

      const probeFiber = yield* Effect.forkChild(session.probe);
      const probeRequest = yield* awaitRequest(socket, 2);
      expect(probeRequest).toMatchObject({ tag: HOST_WS_METHODS.serverProbe });
      socket.serverMessage(
        encodeJson({
          _tag: 'Exit',
          requestId: probeRequest.id,
          exit: { _tag: 'Success', value: {} },
        }),
      );
      yield* Fiber.join(probeFiber);
    }),
  );

  it.effect('reaches ready when a host sends config members a conversation does not read', () =>
    Effect.gen(function* () {
      const { connect, sockets } = yield* makeFactory();
      const session = yield* connect();
      const readyFiber = yield* Effect.forkChild(session.ready);
      const socket = yield* awaitSocket(sockets);
      socket.open();

      yield* completeInitialConfig(socket, {
        ...ENCODED_HOST_CONFIG,
        environment: {
          ...ENCODED_HOST_CONFIG.environment,
          platform: { os: 'linux', arch: 'x64' },
          capabilities: { repositoryIdentity: true, connectionProbe: true },
        },
        keybindings: [{ command: 'someFuture.toggle', shortcut: { key: 'p' } }],
        availableEditors: ['some-future-editor', 'zed'],
        settings: { anything: true },
        providers: [encodeProvider(PROVIDER), { instanceId: 'future', driver: 42 }],
      });
      yield* Fiber.join(readyFiber);

      // t3's other members are dropped, and a provider this client cannot read is skipped.
      // The environment's capabilities are read as far as a conversation reads them: none of
      // these is `freshContext`.
      expect(yield* session.initialConfig).toEqual({
        ...HOST_CONFIG,
        environment: { ...HOST_CONFIG.environment, capabilities: {} },
        providers: [PROVIDER],
      });
    }),
  );
});
