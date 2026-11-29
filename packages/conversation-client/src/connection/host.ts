/**
 * The WebSocket driver: how the supervisor reaches a host at an address, the way t3's client
 * reaches a bearer environment (`connection/resolver.ts`'s `authorizeBearer`, then the socket):
 * the host's descriptor (asked with no pass, so a host that serves another session is refused
 * before any pass is sent), a socket ticket for a pass, then the socket that ticket opens.
 *
 * The address is checked before anything is sent (`./address.ts`): an origin, over `https:` (or
 * `http:` on loopback), and the session gateway's address for the session when the app says it
 * is one. A refused address is a blocked connection that asks for no pass.
 *
 * The pass comes from the app's provider and is held in memory (`./pass.ts`): asked for once,
 * renewed before it runs out, after which the session is replaced by one opened with the new pass
 * (the lease's `renewed`), and asked for once more when the host refuses a ticket. A second
 * refusal is a blocked connection, which waits for `retryNow`, a wake-up or a network change, and
 * then asks the app again. The socket comes from `Socket.WebSocketConstructor` and the requests
 * from `HttpClient.HttpClient`, both the app's to provide (a page's `WebSocket` and `fetch`), so
 * the driver itself reaches no network.
 */
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import type * as Redacted from "effect/Redacted";
import * as Result from "effect/Result";
import * as HttpClient from "effect/http/HttpClient";
import * as Socket from "effect/socket/Socket";
import { SOCKET_FRAME_PARTS_QUERY_PARAM } from "@consola/conversation/socketFrameParts";

import {
  fetchRemoteEnvironmentDescriptor,
  resolveRemoteWebSocketConnectionUrl,
  rpcSocketUrl,
} from "../authorization/remote.ts";
import { readHostAddress } from "./address.ts";
import { appendOrchestrationProtocol, orchestrationProtocolCompatibilityError } from "./compatibility.ts";
import { ConnectionDriver, type RouteCheck } from "./driver.ts";
import {
  environmentMismatchError,
  hostAddressRefusedError,
  isHostCredentialRefusal,
  mapRemoteEnvironmentError,
} from "./errors.ts";
import type { PreparedConnection } from "./model.ts";
import { makePassKeeper, type PassProvider } from "./pass.ts";
import * as RpcSession from "../rpc/session.ts";

/** How long t3's driver lets a host take to open its socket. */
const SOCKET_OPEN_TIMEOUT = "15 seconds";
/** How long a quiet socket's host check waits for the host's descriptor (t3's route check). */
const HOST_CHECK_TIMEOUT_MS = 2_500;

export interface WebSocketHostOptions {
  /**
   * The host's address: an origin, `https://host[:port]`, or `http://` on loopback alone, either
   * the session gateway's address for the session or a sandbox's own. An address with a path, a
   * query, a fragment or user info, a `ws:` or `wss:` one, or plain `http:` off loopback is
   * refused (`./address.ts`).
   */
  readonly httpBaseUrl: string;
  /**
   * The address is the session gateway's (`<session id>-<tag>.sessions.<domain>`), so its host
   * name must name the target's session as the gateway reads it.
   */
  readonly gateway?: boolean;
  /**
   * Where passes come from: an effect that fetches a fresh one, asked for the first ticket,
   * before the held pass runs out, and once more when the host refuses a ticket. Between those
   * the pass is held in memory and reused. A host that takes no pass of the app's (a `--dev`
   * host's own, handed in) still needs one: the host opens a socket with a ticket alone.
   */
  readonly pass: PassProvider;
}

/**
 * The address's origin, as `http(s)://host:port`. Throws, as `new URL` does, on a non-URL. It
 * checks nothing else: the driver checks the address with `readHostAddress`.
 */
export const hostHttpOrigin = (address: string): string => new URL(address).origin;

export const makeWebSocketDriver = Effect.fn("ConnectionDriver.makeWebSocketDriver")(function* (
  options: WebSocketHostOptions,
) {
  const sessions = yield* RpcSession.RpcSessionFactory;
  const webSocketConstructor = yield* Socket.WebSocketConstructor;
  const httpClient = yield* HttpClient.HttpClient;
  const provideHttp = Effect.provideService(HttpClient.HttpClient, httpClient);
  const passes = yield* makePassKeeper(options.pass);

  const ticketedSocketUrl = (httpBaseUrl: string, pass: Redacted.Redacted<string>) =>
    resolveRemoteWebSocketConnectionUrl({ httpBaseUrl, bearerToken: pass }).pipe(
      provideHttp,
      Effect.mapError(mapRemoteEnvironmentError),
    );

  /**
   * A socket URL with a fresh ticket, and the pass it was issued for: the pass held, or, when the
   * host refuses it, the one the app answers next. A refusal of that one too fails the attempt.
   */
  const ticketed = Effect.fnUntraced(function* (httpBaseUrl: string) {
    const pass = yield* passes.current;
    return yield* ticketedSocketUrl(httpBaseUrl, pass).pipe(
      Effect.map((url) => ({ url, pass })),
      Effect.catchIf(isHostCredentialRefusal, (refusal) =>
        passes.afterRefusal(pass).pipe(
          Effect.flatMap(
            Option.match({
              onNone: () => Effect.fail(refusal),
              onSome: (next) =>
                ticketedSocketUrl(httpBaseUrl, next).pipe(
                  Effect.map((url) => ({ url, pass: next })),
                  Effect.tapError((error) =>
                    isHostCredentialRefusal(error) ? passes.refused(next) : Effect.void,
                  ),
                ),
            }),
          ),
        ),
      ),
    );
  });

  const connect: ConnectionDriver["Service"]["connect"] = Effect.fnUntraced(
    function* (target, reportProgress) {
      yield* reportProgress({ stage: "preparing" });
      const address = readHostAddress(
        options.httpBaseUrl,
        options.gateway === true ? { gatewaySessionId: target.environmentId } : {},
      );
      if (Result.isFailure(address)) {
        return yield* hostAddressRefusedError(target.label, address.failure);
      }
      const httpBaseUrl = address.success;
      const descriptor = yield* fetchRemoteEnvironmentDescriptor({ httpBaseUrl }).pipe(
        provideHttp,
        Effect.mapError(mapRemoteEnvironmentError),
      );
      if (descriptor.environmentId !== target.environmentId) {
        return yield* environmentMismatchError({ expected: target.environmentId });
      }
      const incompatible = orchestrationProtocolCompatibilityError(descriptor, target.label);
      if (incompatible !== null) return yield* incompatible;

      const { url, pass } = yield* ticketed(httpBaseUrl);
      const socketUrl = new URL(appendOrchestrationProtocol(url));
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
      return { prepared, session, renewed: passes.renewed(pass) };
    },
  );

  const checkHost = (prepared: PreparedConnection): Effect.Effect<RouteCheck> =>
    prepared.httpBaseUrl === null
      ? Effect.succeed("unchecked")
      : fetchRemoteEnvironmentDescriptor({
          httpBaseUrl: prepared.httpBaseUrl,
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
