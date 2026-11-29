import { msg } from '../i18n.ts';
import { translatableDetail } from '../errors/translatable.ts';
import * as Cause from 'effect/Cause';
import * as Context from 'effect/Context';
import * as Deferred from 'effect/Deferred';
import * as Duration from 'effect/Duration';
import * as Effect from 'effect/Effect';
import * as Exit from 'effect/Exit';
import * as Layer from 'effect/Layer';
import * as Option from 'effect/Option';
import * as PubSub from 'effect/PubSub';
import * as Ref from 'effect/Ref';
import * as Schedule from 'effect/Schedule';
import * as Schema from 'effect/Schema';
import type * as Scope from 'effect/Scope';
import * as Stream from 'effect/Stream';
import type * as Rpc from 'effect/rpc/Rpc';
import * as RpcClient from 'effect/rpc/RpcClient';
import * as RpcClientError from 'effect/rpc/RpcClientError';
import * as RpcSerialization from 'effect/rpc/RpcSerialization';
import * as Socket from 'effect/socket/Socket';
import { joinSocketFrameParts } from '@consola/conversation/socketFrameParts';

import { makeWsRpcProtocolClient, PING_TIMEOUT } from './protocol.ts';
import type { WsRpcProtocolClient } from './protocol.ts';
import { HOST_WS_METHODS } from './hostWire.ts';
import type { HostConfig, HostConfigStreamEvent, WsSubscribeServerConfigRpc } from './hostWire.ts';
import { UNRESPONSIVE_HOST_HINT } from '../errors/network.ts';
import type {
  ConnectionAttemptError,
  ConnectionTransientError,
  PreparedConnection,
} from '../connection/model.ts';
import {
  ConnectionBlockedError,
  ConnectionTransientError as ConnectionTransientErrorClass,
} from '../connection/model.ts';
import { environmentMismatchError } from '../connection/errors.ts';

/**
 * One socket's RPC session with a host: t3's (`client-runtime`'s `rpc/session.ts`), over the
 * socket its driver hands in rather than a WebSocket it opens itself, and with the host's config
 * read as far as a conversation reads it (`hostWire.ts`). It is ready once the config
 * subscription's first snapshot arrives, as t3's is, and it ends when that subscription ends.
 */
export interface RpcSession {
  readonly client: WsRpcProtocolClient;
  readonly initialConfig: Effect.Effect<HostConfig, ConnectionAttemptError>;
  readonly subscribeServerConfig: () => ServerConfigSubscription;
  readonly ready: Effect.Effect<void, ConnectionAttemptError>;
  readonly probe: Effect.Effect<void, ConnectionAttemptError>;
  /** Frames received so far: proof the socket is alive that needs no reply. */
  readonly inboundFrames: Effect.Effect<number>;
  /** Whether a request went out after the last frame came in. */
  readonly awaitingReply: Effect.Effect<boolean>;
  readonly closed: Effect.Effect<never, ConnectionAttemptError>;
}

export interface RpcSessionOptions {
  readonly pingInterval?: Duration.Input;
}

export class RpcSessionFactory extends Context.Service<
  RpcSessionFactory,
  {
    /** Opens a session over `socket`, one socket the driver opened for this connection. */
    readonly connect: (
      connection: PreparedConnection,
      socket: Layer.Layer<Socket.Socket>,
    ) => Effect.Effect<RpcSession, ConnectionAttemptError, Scope.Scope>;
  }
>()('@consola/conversation-client/rpc/session/RpcSessionFactory') {}

type ProbeError = Effect.Error<ReturnType<WsRpcProtocolClient[typeof HOST_WS_METHODS.serverProbe]>>;
type ServerConfigSubscriptionError =
  | Rpc.ErrorExit<typeof WsSubscribeServerConfigRpc>
  | RpcClientError.RpcClientError;
type ServerConfigSubscription = Stream.Stream<HostConfigStreamEvent, ServerConfigSubscriptionError>;

interface ServerConfigReplayState {
  readonly config: HostConfig;
  readonly revision: number;
}

interface BufferedServerConfigEvent {
  readonly event: HostConfigStreamEvent;
  readonly replay: ServerConfigReplayState;
  readonly revision: number;
}

/** The config after `event`, or none when the event changes nothing a conversation reads. */
function applyHostConfigEvent(
  current: Option.Option<HostConfig>,
  event: HostConfigStreamEvent,
): Option.Option<HostConfig> {
  switch (event.type) {
    case 'snapshot':
      return Option.some(event.config);
    case 'providerStatuses':
      return Option.map(current, (config) => ({ ...config, providers: event.payload.providers }));
    default:
      return Option.none();
  }
}

function serverConfigReplayEvents(
  state: ServerConfigReplayState,
): readonly HostConfigStreamEvent[] {
  return [{ version: 1 as const, type: 'snapshot' as const, config: state.config }];
}

const isSocketErrorReason = Schema.is(Socket.SocketErrorReason);
const PING_TIMEOUT_SECONDS = Duration.toSeconds(PING_TIMEOUT);

function mapSessionRpcError(
  error: ProbeError | ServerConfigSubscriptionError | ConnectionAttemptError,
  socketFailure: () => ConnectionTransientError,
): ConnectionAttemptError {
  switch (error._tag) {
    case 'ConnectionBlockedError':
    case 'ConnectionTransientError':
      return error;
    case 'EnvironmentAuthorizationError':
      return new ConnectionBlockedError({
        reason: 'permission',
        detail: error.message,
        hop: 'server',
      });
    case 'RpcClientError':
      return isSocketErrorReason(error.reason)
        ? socketFailure()
        : new ConnectionTransientErrorClass({
            reason: 'transport',
            detail: error.message,
            hop: 'server',
          });
  }
}

/**
 * `socket` with every frame it delivers counted, and the count handed to `onFrame`. The protocol
 * never reopens its socket, so every frame counted is this session's one socket's.
 */
function countingFrames(socket: Socket.Socket, onFrames: (count: number) => void): Socket.Socket {
  return Socket.make({
    reader: Effect.map(socket.reader, (reader) => ({
      upgrade: reader.upgrade,
      pull: Effect.tap(reader.pull, (frames) => Effect.sync(() => onFrames(frames.length))),
    })),
    writer: socket.writer,
  });
}

/** @public */
// oxlint-disable-next-line require-yield -- an Effect.fn body with nothing to wait for
export const make = Effect.fn('RpcSessionFactory.make')(function* (
  options: RpcSessionOptions = {},
) {
  // Config state merges the snapshots it fetches back in, so no subscriber needs them broadcast.
  const serverConfigInput = { workspaceSnapshotsOnDemand: true } as const;

  const connect = Effect.fnUntraced(function* (
    connection: PreparedConnection,
    socket: Layer.Layer<Socket.Socket>,
  ) {
    yield* Effect.annotateCurrentSpan({
      'connection.environment.id': connection.environmentId,
    });

    const connected = yield* Deferred.make<void>();
    const disconnected = yield* Deferred.make<never, ConnectionTransientError>();
    let pingTimedOut = false;
    const socketFailure = () =>
      new ConnectionTransientErrorClass({
        reason: 'transport',
        // Once the socket opened, the path worked, and a host that goes quiet is more often
        // overloaded or asleep than blocked.
        ...(!Deferred.isDoneUnsafe(connected)
          ? translatableDetail(
              msg('{host} could not establish a connection.', { host: connection.label }),
            )
          : pingTimedOut
            ? translatableDetail(
                msg('{host} stopped responding for {seconds}s.', {
                  host: connection.label,
                  seconds: String(PING_TIMEOUT_SECONDS),
                }),
                UNRESPONSIVE_HOST_HINT,
              )
            : translatableDetail(msg('{host} disconnected.', { host: connection.label }))),
        hop: 'server',
      });
    const mapRpcError = (error: Parameters<typeof mapSessionRpcError>[0]) =>
      mapSessionRpcError(error, socketFailure);
    const hooks = RpcClient.ConnectionHooks.of({
      onConnect: Deferred.succeed(connected, undefined).pipe(Effect.asVoid),
      onDisconnect: Effect.suspend(() => Deferred.fail(disconnected, socketFailure())).pipe(
        Effect.asVoid,
      ),
    });
    let inboundFrames = 0;
    let awaitingReply = false;
    const layerSocket = Layer.effect(
      Socket.Socket,
      // A host told `frameParts=1` sends a frame longer than one part as `\u001e`-marked parts
      // (`@consola/conversation/socketFrameParts`), which RpcClient cannot read alone. Joining
      // them first hands it whole frames, each held-back part counted as one frame.
      Effect.map(Effect.service(Socket.Socket), (opened) =>
        countingFrames(joinSocketFrameParts(opened), (count) => {
          if (count === 0) return;
          inboundFrames += count;
          awaitingReply = false;
        }),
      ),
    ).pipe(Layer.provide(socket));
    const layerProtocol = Layer.effect(
      RpcClient.Protocol,
      RpcClient.makeProtocolSocket({
        pingInterval: options.pingInterval,
        pingTimeout: PING_TIMEOUT,
        retryTransientErrors: false,
        retryPolicy: Schedule.recurs(0),
        // RpcClient runs this before it fails the open requests.
        onPingTimeout: Effect.sync(() => {
          pingTimedOut = true;
        }),
      }).pipe(
        // Teardown sends an interrupt per open stream, and a write to a closed
        // socket waits out the client's 1s interrupt timeout before reconnecting.
        // Requests still go through, so they fail with the protocol error.
        // `send` is typed as the protocol's own, so an app whose typecheck reads this source
        // (cloud-web's `tsc`) types its parameters without inferring them through `map`.
        Effect.map((protocol) => {
          const send: typeof protocol.send = (clientId, request, transferables) =>
            request._tag === 'Request'
              ? Effect.sync(() => {
                  awaitingReply = true;
                }).pipe(Effect.andThen(protocol.send(clientId, request, transferables)))
              : Deferred.isDoneUnsafe(disconnected)
                ? Effect.void
                : protocol.send(clientId, request, transferables);
          return { ...protocol, send };
        }),
      ),
    ).pipe(
      Layer.provide(
        Layer.mergeAll(
          layerSocket,
          RpcSerialization.layerJson,
          Layer.succeed(RpcClient.ConnectionHooks, hooks),
        ),
      ),
    );
    const protocolContext = yield* Layer.build(layerProtocol).pipe(
      Effect.withSpan('environment.socket.connect'),
    );
    // Building the protocol only starts the socket; this span times the
    // handshake up to the first open, without making `connect` wait for it.
    yield* Deferred.await(connected).pipe(
      Effect.raceFirst(Deferred.await(disconnected)),
      Effect.withSpan('environment.socket.open'),
      Effect.ignore,
      Effect.forkScoped,
    );
    const protocolClient = yield* makeWsRpcProtocolClient.pipe(Effect.provide(protocolContext));
    const initialConfigDeferred = yield* Deferred.make<HostConfig>();
    const serverConfigExit = yield* Deferred.make<
      void,
      ServerConfigSubscriptionError | ConnectionAttemptError
    >();
    const configSubscriptionClosed = yield* Deferred.make<never, ConnectionAttemptError>();
    const serverConfigState = yield* Ref.make(Option.none<ServerConfigReplayState>());
    const serverConfigUpdates = yield* PubSub.sliding<BufferedServerConfigEvent>(64);
    const configSubscriptionEndedError = new ConnectionTransientErrorClass({
      reason: 'remote-unavailable',
      detail: `${connection.label} config subscription ended.`,
    });
    // An interrupt while the session is not closing came from the server; it ends the subscription.
    let closingSession = false;
    const serverConfigSource = protocolClient[HOST_WS_METHODS.subscribeServerConfig](
      serverConfigInput,
    ).pipe(
      Stream.runForEach((event) =>
        Effect.gen(function* () {
          const buffered = yield* Ref.modify(serverConfigState, (current) => {
            const config = applyHostConfigEvent(
              Option.map(current, (state) => state.config),
              event,
            );
            if (Option.isNone(config)) {
              return [Option.none<BufferedServerConfigEvent>(), current] as const;
            }
            const next = {
              config: config.value,
              revision: Option.match(current, {
                onNone: () => 1,
                onSome: (state) => state.revision + 1,
              }),
            } satisfies ServerConfigReplayState;
            return [
              Option.some({ event, replay: next, revision: next.revision }),
              Option.some(next),
            ] as const;
          });
          if (Option.isSome(buffered)) {
            yield* PubSub.publish(serverConfigUpdates, buffered.value);
          }
          if (event.type === 'snapshot') {
            yield* Deferred.succeed(initialConfigDeferred, event.config);
          }
        }),
      ),
      // An unreadable first snapshot means the versions are incompatible. A later
      // unreadable update ends the session, and the reconnect's snapshot decides.
      Effect.catchDefect((defect) =>
        Schema.isSchemaError(defect)
          ? Effect.logWarning('Server configuration failed to decode.', {
              environmentId: connection.environmentId,
              issue: defect.message,
            }).pipe(
              Effect.andThen(
                Effect.fail(
                  Deferred.isDoneUnsafe(initialConfigDeferred)
                    ? new ConnectionTransientErrorClass({
                        reason: 'remote-unavailable',
                        ...translatableDetail(
                          msg(
                            '{host} sent a server configuration update this client could not read.',
                            { host: connection.label },
                          ),
                        ),
                        hop: 'server',
                      })
                    : new ConnectionBlockedError({
                        reason: 'unsupported',
                        ...translatableDetail(
                          msg('{host} sent an incompatible server configuration.', {
                            host: connection.label,
                          }),
                          msg('Update the client and the host to compatible versions.'),
                        ),
                        hop: 'server',
                      }),
                ),
              ),
            )
          : Effect.die(defect),
      ),
      Effect.onExit((exit) => {
        if (Exit.isSuccess(exit) || (Cause.hasInterruptsOnly(exit.cause) && !closingSession)) {
          return Effect.all([
            Deferred.succeed(serverConfigExit, undefined),
            Deferred.fail(configSubscriptionClosed, configSubscriptionEndedError),
          ]).pipe(Effect.asVoid);
        }
        if (Cause.hasInterruptsOnly(exit.cause)) {
          return Effect.void;
        }
        return Effect.all([
          Deferred.failCause(serverConfigExit, exit.cause),
          Deferred.failCause(configSubscriptionClosed, Cause.map(exit.cause, mapRpcError)),
        ]).pipe(Effect.asVoid);
      }),
    );
    yield* serverConfigSource.pipe(Effect.forkScoped);
    // Finalizers run in reverse, so this is set before the fork above is interrupted.
    yield* Effect.addFinalizer(() =>
      Effect.sync(() => {
        closingSession = true;
      }),
    );
    const initialConfig = Effect.raceFirst(
      Deferred.await(initialConfigDeferred),
      Deferred.await(serverConfigExit).pipe(
        Effect.mapError(mapRpcError),
        Effect.flatMap(() => Effect.fail(configSubscriptionEndedError)),
      ),
    ).pipe(
      Effect.filterOrElse(
        (config) => config.environment.environmentId === connection.environmentId,
        () =>
          environmentMismatchError({
            expected: connection.environmentId,
            // A port's connection has no address (`connection/messagePort.ts`).
            overPort: connection.httpBaseUrl === null,
          }),
      ),
      Effect.withSpan('environment.initialSync'),
    );
    const serverConfigEvents = Stream.unwrap(
      Effect.gen(function* () {
        const subscription = yield* PubSub.subscribe(serverConfigUpdates);
        const snapshot = yield* Ref.get(serverConfigState);
        if (Option.isNone(snapshot)) {
          return Stream.empty;
        }
        const updates = Stream.fromSubscription(subscription).pipe(
          Stream.filter((buffered) => buffered.revision > snapshot.value.revision),
          Stream.mapAccum(
            () => snapshot.value.revision,
            (revision, buffered) => [
              buffered.revision,
              buffered.revision === revision + 1
                ? [buffered.event]
                : serverConfigReplayEvents(buffered.replay),
            ],
          ),
        );
        const terminal = Stream.fromEffect(Deferred.await(serverConfigExit)).pipe(Stream.drain);
        return Stream.concat(
          Stream.fromIterable(serverConfigReplayEvents(snapshot.value)),
          Stream.merge(updates, terminal, { haltStrategy: 'either' }),
        );
      }),
    ).pipe(
      Stream.catchCause((cause) => {
        if (Cause.hasInterruptsOnly(cause)) {
          return Stream.failCause(
            Cause.fromReasons<never>(cause.reasons.filter(Cause.isInterruptReason)),
          );
        }
        // The supervisor keeps the original cause. Shared durable consumers
        // need a transport-shaped failure so they wait for its replacement.
        return Stream.fail(
          new RpcClientError.RpcClientError({
            reason: new RpcClientError.RpcClientDefect({
              message: `${connection.label} config subscription failed.`,
              cause,
            }),
          }),
        );
      }),
    );
    const validatedInitialConfig = initialConfig.pipe(
      Effect.mapError(
        (cause) =>
          new RpcClientError.RpcClientError({
            reason: new RpcClientError.RpcClientDefect({
              message: `${connection.label} config subscription failed.`,
              cause,
            }),
          }),
      ),
    );
    const subscribeServerConfig = () =>
      Stream.unwrap(validatedInitialConfig.pipe(Effect.as(serverConfigEvents)));
    const probe = initialConfig.pipe(
      Effect.flatMap(() =>
        protocolClient[HOST_WS_METHODS.serverProbe]({}).pipe(
          Effect.mapError(mapRpcError),
          Effect.asVoid,
        ),
      ),
      Effect.withSpan('conversationClient.connection.rpcSession.probe'),
    );

    return {
      client: protocolClient,
      initialConfig,
      subscribeServerConfig,
      ready: initialConfig.pipe(Effect.asVoid),
      probe,
      inboundFrames: Effect.sync(() => inboundFrames),
      awaitingReply: Effect.sync(() => awaitingReply),
      // The config stream also fails on disconnect, and only it can report a decode failure.
      closed: Deferred.await(configSubscriptionClosed),
    } satisfies RpcSession;
  });

  return RpcSessionFactory.of({ connect });
});

export const layer = (options: RpcSessionOptions = {}) =>
  Layer.effect(RpcSessionFactory, make(options));
