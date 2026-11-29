/**
 * The WebSocket driver: how the supervisor reaches a host at an address, the way t3's client
 * reaches a bearer environment (`connection/resolver.ts`'s `authorizeBearer`, then the socket):
 * the host's descriptor (asked with no pass, so a host that serves another session is refused
 * before any pass is sent), a socket ticket for a pass, then the socket that ticket opens.
 *
 * Every attempt asks for its pass again (`pass`), so a reconnect after the pass expired asks the
 * app for a fresh one, and a refused ticket is a blocked connection the app answers with one
 * (42.25 renews it before it runs out). The socket comes from `Socket.WebSocketConstructor` and
 * the requests from `HttpClient.HttpClient`, both the app's to provide (a page's `WebSocket` and
 * `fetch`), so the driver itself reaches no network.
 */
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as HttpClient from "effect/http/HttpClient";
import * as Socket from "effect/socket/Socket";
import { SOCKET_FRAME_PARTS_QUERY_PARAM } from "@consola/conversation/socketFrameParts";

import {
  fetchRemoteEnvironmentDescriptor,
  resolveRemoteWebSocketConnectionUrl,
  rpcSocketUrl,
} from "../authorization/remote.ts";
import { appendOrchestrationProtocol, orchestrationProtocolCompatibilityError } from "./compatibility.ts";
import { ConnectionDriver, type RouteCheck } from "./driver.ts";
import { environmentMismatchError, mapRemoteEnvironmentError } from "./errors.ts";
import type { ConnectionAttemptError, PreparedConnection } from "./model.ts";
import * as RpcSession from "../rpc/session.ts";

/** How long t3's driver lets a host take to open its socket. */
const SOCKET_OPEN_TIMEOUT = "15 seconds";
/** How long a quiet socket's host check waits for the host's descriptor (t3's route check). */
const HOST_CHECK_TIMEOUT_MS = 2_500;

export interface WebSocketHostOptions {
  /**
   * The host's address: an `http:` or `https:` URL whose origin is the host, either the session
   * gateway's address for the session or a sandbox's own. Only its origin is used.
   */
  readonly httpBaseUrl: string;
  /**
   * The pass a ticket is asked with, read again for every connection attempt. A host that takes
   * no pass (a test host on loopback, a `--dev` host's own pass handed in) still needs one: the
   * host opens a socket with a ticket alone.
   */
  readonly pass: Effect.Effect<string, ConnectionAttemptError>;
}

/** The address's origin, as `http(s)://host:port`. Throws, as `new URL` does, on a non-URL. */
export const hostHttpOrigin = (address: string): string => new URL(address).origin;

export const makeWebSocketDriver = Effect.fn("ConnectionDriver.makeWebSocketDriver")(function* (
  options: WebSocketHostOptions,
) {
  const httpBaseUrl = hostHttpOrigin(options.httpBaseUrl);
  const sessions = yield* RpcSession.RpcSessionFactory;
  const webSocketConstructor = yield* Socket.WebSocketConstructor;
  const httpClient = yield* HttpClient.HttpClient;
  const provideHttp = Effect.provideService(HttpClient.HttpClient, httpClient);

  const connect: ConnectionDriver["Service"]["connect"] = Effect.fnUntraced(
    function* (target, reportProgress) {
      yield* reportProgress({ stage: "preparing" });
      const descriptor = yield* fetchRemoteEnvironmentDescriptor({ httpBaseUrl }).pipe(
        provideHttp,
        Effect.mapError(mapRemoteEnvironmentError),
      );
      if (descriptor.environmentId !== target.environmentId) {
        return yield* environmentMismatchError({
          expected: target.environmentId,
          actual: descriptor.environmentId,
        });
      }
      const incompatible = orchestrationProtocolCompatibilityError(descriptor);
      if (incompatible !== null) return yield* incompatible;

      const pass = yield* options.pass;
      const ticketed = yield* resolveRemoteWebSocketConnectionUrl({
        httpBaseUrl,
        bearerToken: pass,
      }).pipe(provideHttp, Effect.mapError(mapRemoteEnvironmentError));
      const socketUrl = new URL(appendOrchestrationProtocol(ticketed));
      socketUrl.searchParams.set(SOCKET_FRAME_PARTS_QUERY_PARAM, "1");

      const prepared: PreparedConnection = {
        environmentId: target.environmentId,
        label: target.label,
        target,
        httpBaseUrl,
        descriptor,
      };
      yield* reportProgress({ stage: "opening", prepared });
      const session = yield* sessions.connect(
        prepared,
        Socket.layerWebSocket(socketUrl.toString(), { openTimeout: SOCKET_OPEN_TIMEOUT }).pipe(
          Layer.provide(Layer.succeed(Socket.WebSocketConstructor, webSocketConstructor)),
        ),
      );
      yield* reportProgress({ stage: "synchronizing", prepared });
      yield* session.ready;
      return { prepared, session };
    },
  );

  const checkHost = (prepared: PreparedConnection): Effect.Effect<RouteCheck> =>
    fetchRemoteEnvironmentDescriptor({
      httpBaseUrl: prepared.httpBaseUrl ?? httpBaseUrl,
      timeoutMs: HOST_CHECK_TIMEOUT_MS,
    }).pipe(
      provideHttp,
      Effect.as("answered" as const),
      Effect.orElseSucceed(() => "silent" as const),
    );

  return ConnectionDriver.of({ connect, checkHost });
});

/**
 * The WebSocket driver for the host at `options.httpBaseUrl`, with t3's RPC session. The app
 * provides `Socket.WebSocketConstructor` and `HttpClient.HttpClient`.
 */
export const layerWebSocket = (
  options: WebSocketHostOptions,
  sessionOptions?: RpcSession.RpcSessionOptions,
) =>
  Layer.effect(ConnectionDriver, makeWebSocketDriver(options)).pipe(
    Layer.provide(RpcSession.layer(sessionOptions)),
  );

export { rpcSocketUrl };
