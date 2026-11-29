/**
 * The MessagePort driver against a host the test plays on the far end of each `MessageChannel`
 * (Node's, which, as Electron's renderer does, fires `close` on both ends): a session over a port,
 * a long frame's parts joined, a new port when one closes or errors, and the frame cap both ways.
 * `conversation.test.ts` runs a whole conversation over a port relayed to a replay host.
 */
import {
  EnvironmentId,
  MessageId,
  ORCHESTRATION_V2_WS_METHODS,
  ThreadId,
} from '@consola/conversation';
import { loadReplay } from '@consola/host/src/testing/replay.ts';
import {
  SOCKET_FRAME_MAX_BYTES,
  SOCKET_JOINED_FRAME_MAX_BYTES,
  splitSocketFrame,
} from '@consola/conversation/socketFrameParts';
import { SOCKET_FRAME_MAX_BYTES as GATEWAY_FRAME_MAX_BYTES } from '@consola/session-gateway/src/domain/limits.ts';
import { describe, expect, it } from '@effect/vitest';
import * as Duration from 'effect/Duration';
import * as Effect from 'effect/Effect';
import * as Exit from 'effect/Exit';
import * as Fiber from 'effect/Fiber';
import * as Queue from 'effect/Queue';
import * as Ref from 'effect/Ref';
import * as Layer from 'effect/Layer';
import * as Option from 'effect/Option';
import * as Schema from 'effect/Schema';
import * as Stream from 'effect/Stream';
import * as SubscriptionRef from 'effect/SubscriptionRef';
import * as SecureRandom from 'effect/crypto/SecureRandom';
import * as Socket from 'effect/socket/Socket';
import * as TestClock from 'effect/testing/TestClock';

import * as Connectivity from './connectivity.ts';
import * as MessagePortConnection from './messagePort.ts';
import { HostConnectionTarget } from './model.ts';
import * as EnvironmentSupervisor from './supervisor.ts';
import * as Wakeups from './wakeups.ts';
import { startThreadTurn } from '../operations/commands.ts';
import { getInitialServerConfig } from '../rpc/client.ts';
import { HOST_WS_METHODS, HostConfig } from '../rpc/hostWire.ts';
import * as RpcSession from '../rpc/session.ts';

const WAIT = Duration.seconds(20);

const TARGET = new HostConnectionTarget({
  environmentId: EnvironmentId.make('session-sprocket-port'),
  label: "Sprocket's host",
  local: true,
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

const encodeHostConfig = Schema.encodeSync(HostConfig);

/** A test's own end of a channel, as a `MessagePort` of Node's. */
type PortEnd = InstanceType<typeof MessageChannel>['port2'];

/**
 * The host's end of one channel, played by the test: it pongs pings and answers the config
 * subscription with `config`'s snapshot, split into parts when it is long, as a host told
 * `frameParts=1` sends it, each part a message of its own, as main relays them.
 */
class FakeHost {
  readonly received: Array<unknown> = [];
  /** Answers no ping: a host that sends a frame's parts sends nothing between them. */
  quiet = false;
  readonly sentParts: Array<string> = [];
  readonly closed: Promise<void>;
  readonly port: PortEnd;
  readonly config: HostConfig;

  constructor(port: PortEnd, config: HostConfig) {
    this.port = port;
    this.config = config;
    this.closed = new Promise((resolve) => port.addEventListener('close', () => resolve()));
    port.addEventListener('message', (event) => this.onFrame((event as MessageEvent).data));
    port.start();
  }

  private onFrame(data: unknown) {
    this.received.push(data);
    if (typeof data !== 'string') return;
    let message: { _tag?: string; id?: string; tag?: string };
    try {
      message = JSON.parse(data) as typeof message;
    } catch {
      return; // a frame the test posts only to count it
    }
    if (message._tag === 'Ping' && !this.quiet) {
      this.port.postMessage(JSON.stringify({ _tag: 'Pong' }));
    }
    if (message._tag === 'Request' && message.tag === HOST_WS_METHODS.subscribeServerConfig) {
      const frame = JSON.stringify({
        _tag: 'Chunk',
        requestId: message.id,
        values: [{ version: 1, type: 'snapshot', config: encodeHostConfig(this.config) }],
      });
      for (const part of splitSocketFrame(frame)) {
        this.sentParts.push(part);
        this.port.postMessage(part);
      }
    }
  }
}

/** The app's side: a new channel per attempt, its far end played by a `FakeHost`. */
const makeChannels = (config: HostConfig = HOST_CONFIG) => {
  const hosts: Array<FakeHost> = [];
  const clientEnds: Array<PortEnd> = [];
  const port: MessagePortConnection.PortProvider = Effect.sync(() => {
    const channel = new MessageChannel();
    hosts.push(new FakeHost(channel.port2, config));
    clientEnds.push(channel.port1);
    return channel.port1;
  });
  const closeAll = Effect.sync(() => {
    for (const host of hosts) host.port.close();
  });
  return { hosts, clientEnds, port, closeAll };
};

const supervisorLayer = (port: MessagePortConnection.PortProvider) =>
  EnvironmentSupervisor.layer(TARGET).pipe(
    Layer.provide(MessagePortConnection.layer({ port })),
    Layer.provide(Layer.mergeAll(Connectivity.layerUnknown, Wakeups.layerNone)),
  );

/**
 * The supervisor's next session other than `previous`, once it is connected, retrying at once
 * through any backoff.
 */
const nextSession = Effect.fn('nextSession')(function* (previous?: RpcSession.RpcSession) {
  const supervisor = yield* EnvironmentSupervisor.EnvironmentSupervisor;
  const retry = yield* SubscriptionRef.changes(supervisor.state).pipe(
    Stream.filter((state) => state.phase === 'backoff'),
    Stream.runForEach(() => supervisor.retryNow),
    Effect.forkChild,
  );
  const session = yield* SubscriptionRef.changes(supervisor.session).pipe(
    Stream.filter((current) => Option.isSome(current) && current.value !== previous),
    Stream.runHead,
    Effect.map((current) => Option.getOrThrow(Option.flatten(current))),
  );
  yield* SubscriptionRef.changes(supervisor.state).pipe(
    Stream.filter((state) => state.phase === 'connected'),
    Stream.runHead,
  );
  yield* Fiber.interrupt(retry);
  return session;
});

const closedWithin = (host: FakeHost, within: Duration.Input = WAIT) =>
  Effect.promise(() => host.closed).pipe(
    Effect.timeoutOrElse({
      duration: within,
      orElse: () => Effect.die(new Error('The port stayed open.')),
    }),
  );

describe('the MessagePort driver', () => {
  it("caps frames as the session gateway caps a WebSocket's", () => {
    expect(SOCKET_FRAME_MAX_BYTES).toBe(GATEWAY_FRAME_MAX_BYTES);
  });

  it.live("opens a session over the port, with no pass, joining a long frame's parts", () => {
    // A config over 48 KiB, so the host sends it as parts.
    const config: HostConfig = {
      ...HOST_CONFIG,
      cwd: `/home/sprocket/${'catalog-portal/'.repeat(8_000)}`,
    };
    const channels = makeChannels(config);
    return Effect.gen(function* () {
      const supervisor = yield* EnvironmentSupervisor.EnvironmentSupervisor;
      yield* nextSession();
      expect((yield* SubscriptionRef.get(supervisor.state)).phase).toBe('connected');
      expect(channels.hosts).toHaveLength(1);
      expect(channels.hosts[0]?.sentParts.length).toBeGreaterThan(1);
      expect(yield* getInitialServerConfig()).toEqual(config);
    }).pipe(
      Effect.provide(supervisorLayer(channels.port)),
      Effect.ensuring(channels.closeAll),
      Effect.timeout(WAIT),
    );
  });

  it.effect('gives up on a provider that never answers: the setup timeout, Retry and a close', () =>
    Effect.gen(function* () {
      // Main restarting the host, say: the provider is asked and never answers.
      const asked = yield* Queue.unbounded<void>();
      const interrupted = yield* Ref.make(0);
      const port: MessagePortConnection.PortProvider = Queue.offer(asked, undefined).pipe(
        Effect.andThen(Effect.never),
        Effect.onInterrupt(() => Ref.update(interrupted, (count) => count + 1)),
      );
      yield* Effect.gen(function* () {
        const supervisor = yield* EnvironmentSupervisor.EnvironmentSupervisor;
        yield* Queue.take(asked);

        // The attempt's setup timeout ends the wait, and the supervisor backs off.
        yield* TestClock.adjust('15 seconds');
        const timedOut = yield* SubscriptionRef.changes(supervisor.state).pipe(
          Stream.filter((state) => state.phase === 'backoff'),
          Stream.runHead,
          Effect.map(Option.getOrThrow),
        );
        expect(timedOut.lastFailure).toMatchObject({ reason: 'timeout' });
        expect(yield* Ref.get(interrupted)).toBe(1);

        // Retry asks again at once, and Retry during that ask starts over.
        yield* supervisor.retryNow;
        yield* Queue.take(asked);
        yield* supervisor.retryNow;
        yield* Queue.take(asked);
        expect(yield* Ref.get(interrupted)).toBe(2);
      }).pipe(Effect.provide(supervisorLayer(port)), Effect.scoped);
      // Closing the supervisor's scope interrupted the last ask too.
      expect(yield* Ref.get(interrupted)).toBe(3);
    }).pipe(Effect.provide(TestClock.layer())),
  );

  it.live('asks for a new port when the port closes, and when it errors', () => {
    const channels = makeChannels();
    return Effect.gen(function* () {
      const first = yield* nextSession();

      // Main closes its end (the host's socket closed): the session ends, and a new port comes.
      channels.hosts[0]?.port.close();
      const second = yield* nextSession(first);
      expect(channels.hosts).toHaveLength(2);
      expect(Exit.isFailure(yield* Effect.exit(first.closed))).toBe(true);

      // The port reports a message it could not read: the client closes it and asks again.
      channels.clientEnds[1]?.dispatchEvent(new Event('messageerror'));
      yield* closedWithin(channels.hosts[1]!);
      yield* nextSession(second);
      expect(channels.hosts).toHaveLength(3);
      expect(yield* getInitialServerConfig()).toEqual(HOST_CONFIG);
    }).pipe(
      Effect.provide(supervisorLayer(channels.port)),
      Effect.ensuring(channels.closeAll),
      Effect.timeout(WAIT),
    );
  });

  it.live.each([
    // A frame RpcClient would read and ignore, but for its size.
    {
      refused: 'a frame over the limit',
      frame: () => JSON.stringify({ _tag: 'Pong', sprocket: 'x'.repeat(SOCKET_FRAME_MAX_BYTES) }),
    },
    { refused: 'a message that is no frame', frame: () => ({ sprocket: 'catalog-portal' }) },
  ])('refuses $refused from the host, closes the port and asks for a new one', ({ frame }) => {
    const channels = makeChannels();
    return Effect.gen(function* () {
      const first = yield* nextSession();
      channels.hosts[0]?.port.postMessage(frame());
      yield* closedWithin(channels.hosts[0]!);
      expect(Exit.isFailure(yield* Effect.exit(first.closed))).toBe(true);
      yield* nextSession(first);
      expect(channels.hosts).toHaveLength(2);
    }).pipe(
      Effect.provide(supervisorLayer(channels.port)),
      Effect.ensuring(channels.closeAll),
      Effect.timeout(WAIT),
    );
  });

  it.live(
    "ends the session and closes the port when the host's parts join past the limit",
    () => {
      const channels = makeChannels();
      return Effect.gen(function* () {
        const first = yield* nextSession();
        // Five parts of 15 MiB, each under one frame's cap, none of them a frame's end.
        const part = '\u001e' + 'x'.repeat(15 * 1024 * 1024);
        expect(5 * (part.length - 1)).toBeGreaterThan(SOCKET_JOINED_FRAME_MAX_BYTES);
        const host = channels.hosts[0]!;
        host.quiet = true;
        for (let index = 0; index < 5; index += 1) host.port.postMessage(part);

        // At once, well inside the session's 15-second ping timeout.
        yield* closedWithin(host, Duration.seconds(5));
        const closed = yield* Effect.flip(first.closed);
        expect(closed).toMatchObject({
          reason: 'transport',
          detail: "Sprocket's host disconnected.",
        });
        yield* nextSession(first);
        expect(channels.hosts).toHaveLength(2);
      }).pipe(
        Effect.provide(supervisorLayer(channels.port)),
        Effect.ensuring(channels.closeAll),
        Effect.timeout(Duration.seconds(60)),
      );
    },
    90_000,
  );

  it.live(
    'refuses a message over the limit before it is posted, and resends it twice at most',
    () => {
      const channels = makeChannels();
      return Effect.gen(function* () {
        const { variant } = yield* loadReplay('simple');
        yield* nextSession();
        const sent = yield* Effect.exit(
          startThreadTurn({
            threadId: ThreadId.make(TARGET.environmentId),
            message: {
              messageId: MessageId.make('message:sprocket:huge'),
              role: 'user',
              text: 'x'.repeat(SOCKET_FRAME_MAX_BYTES),
              attachments: [],
            },
            modelSelection: variant.modelSelection,
            titleSeed: 'catalog-portal',
          }),
        );
        expect(Exit.isFailure(sent)).toBe(true);
        // Sent on the first port and resent on two more, each refused there and its port closed;
        // no host ever read it.
        expect(channels.hosts.length).toBeGreaterThanOrEqual(3);
        yield* Effect.forEach(channels.hosts.slice(0, 3), closedWithin, { discard: true });
        const dispatched = channels.hosts.flatMap((host) =>
          host.received.filter(
            (frame) =>
              typeof frame === 'string' &&
              frame.includes(ORCHESTRATION_V2_WS_METHODS.dispatchCommand),
          ),
        );
        expect(dispatched).toEqual([]);
      }).pipe(
        Effect.provide(Layer.merge(supervisorLayer(channels.port), SecureRandom.layerWebCrypto)),
        Effect.ensuring(channels.closeAll),
        Effect.timeout(Duration.seconds(60)),
      );
    },
    90_000,
  );

  it.live('refuses to post a frame over the limit, and closes the port', () =>
    Effect.gen(function* () {
      const channel = new MessageChannel();
      const host = new FakeHost(channel.port2, HOST_CONFIG);
      const socket = MessagePortConnection.fromHostPort(channel.port1);
      const reader = yield* socket.reader;
      const writer = yield* socket.writer;

      // A frame at the limit goes through, one byte more does not.
      yield* writer.write('y'.repeat(SOCKET_FRAME_MAX_BYTES));
      const refused = yield* Effect.flip(writer.write('x'.repeat(SOCKET_FRAME_MAX_BYTES + 1)));
      expect(refused.reason._tag).toBe('SocketWriteError');
      yield* closedWithin(host);
      const ended = yield* Effect.flip(reader.pull);
      expect(ended.reason).toMatchObject({ _tag: 'SocketCloseError', code: 1009 });
      // The host got the frame at the limit, and nothing after it.
      expect(host.received.map((frame) => (frame as string).length)).toEqual([
        SOCKET_FRAME_MAX_BYTES,
      ]);
      // Once ended, the socket posts nothing more.
      expect((yield* Effect.flip(writer.write('{}'))).reason._tag).toBe('SocketCloseError');
    }).pipe(Effect.scoped, Effect.timeout(WAIT)),
  );

  it.live('refuses a host whose config names another environment, in a sentence for a port', () => {
    const channels = makeChannels({
      ...HOST_CONFIG,
      environment: {
        ...HOST_CONFIG.environment,
        environmentId: EnvironmentId.make('sprocket-other'),
      },
    });
    return Effect.gen(function* () {
      const supervisor = yield* EnvironmentSupervisor.EnvironmentSupervisor;
      const blocked = yield* SubscriptionRef.changes(supervisor.state).pipe(
        Stream.filter((state) => state.phase === 'blocked'),
        Stream.runHead,
        Effect.map(Option.getOrThrow),
      );
      expect(blocked.lastFailure).toMatchObject({
        _tag: 'ConnectionBlockedError',
        reason: 'configuration',
        detail: 'This port reaches a host that does not serve session-sprocket-port.',
      });
      yield* closedWithin(channels.hosts[0]!);
    }).pipe(
      Effect.provide(supervisorLayer(channels.port)),
      Effect.ensuring(channels.closeAll),
      Effect.timeout(WAIT),
    );
  });

  it.effect("asks nothing of a quiet port's host: there is no route to check", () =>
    Effect.gen(function* () {
      const channels = makeChannels();
      const driver = yield* MessagePortConnection.makeMessagePortDriver({ port: channels.port });
      const check = yield* driver.checkHost({
        environmentId: TARGET.environmentId,
        label: TARGET.label,
        target: TARGET,
        httpBaseUrl: null,
      });
      expect(check).toBe('unchecked');
      expect(channels.hosts).toHaveLength(0);
    }).pipe(Effect.provide(RpcSession.layer())),
  );

  it.live(
    'carries one session: its reader is acquired once and closes the port with its scope',
    () =>
      Effect.gen(function* () {
        const channel = new MessageChannel();
        const host = new FakeHost(channel.port2, HOST_CONFIG);
        const socket = MessagePortConnection.fromHostPort(channel.port1);
        yield* Effect.scoped(socket.reader);
        yield* closedWithin(host);
        const again = yield* Effect.flip(Effect.scoped(socket.reader));
        expect(again).toBeInstanceOf(Socket.SocketError);
      }).pipe(Effect.timeout(WAIT)),
  );
});
