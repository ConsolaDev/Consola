/**
 * The MessagePort driver: how the supervisor reaches a host the app relays a port to, as the
 * desktop's renderer reaches the machine host (42.37, CON-205). Main owns the host's Unix socket
 * and decides who may connect, so there is no pass, no ticket and nothing to renew (the lease has
 * no `renewed`), and no address: the host's routes before the socket are not the renderer's to
 * reach, so `checkHost` answers `unchecked` and a quiet port is left to the session's ping.
 *
 * Each attempt asks the app for a new port (`MessagePortHostOptions.port`): main opens the host's
 * RPC socket (with the client's orchestration protocol and `frameParts=1`) and hands the renderer
 * one end of a `MessageChannel`, relaying every frame both ways as one message, unchanged. A port
 * carries one session and is closed with it: when the session ends or is replaced, the port is
 * closed, and main closes the host's socket behind it; when main closes its end (the host's socket
 * closed, or the host restarted), the port's `close` event ends the session, and the supervisor
 * asks for another port, from which the thread follows on from its last sequence (`followThread`)
 * and a message lost with the port is resent by its `commandId` (`resendAfterSocketLoss`), as over
 * a WebSocket.
 *
 * A port has no frame cap of its own, so this transport holds the one every cloud conversation
 * lives under (`SOCKET_FRAME_MAX_BYTES`, the session gateway's): a frame over it is refused both
 * ways, never posted or read, and the port is closed with `1009` as the gateway closes a socket.
 * A host's long frame comes as parts, each its own message far under the cap, which the session
 * joins (`rpc/session.ts`, `joinSocketFrameParts`) as over a WebSocket.
 *
 * The client names no `MessagePort` and makes no channel: the port is the app's, handed in (a
 * page's or Electron's, or Node's in a test), read only through `HostPort`.
 */
import type * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Socket from "effect/socket/Socket";
import { SOCKET_FRAME_MAX_BYTES, socketFrameFits } from "@consola/conversation/socketFrameParts";

import { ConnectionDriver, type RouteCheck } from "./driver.ts";
import type { ConnectionAttemptError, PreparedConnection } from "./model.ts";
import * as RpcSession from "../rpc/session.ts";

/** What a port's listeners are handed: the message's data, for a `message`. */
export interface HostPortEvent {
  readonly type: string;
  readonly data?: unknown;
}

/** The events the transport listens for: Electron's renderer and Node fire `close` on both ends. */
export type HostPortEventType = "message" | "messageerror" | "close";

/**
 * The part of a `MessagePort` the transport uses: a page's (Electron's renderer's, handed through
 * the preload bridge) or Node's in a test.
 */
export interface HostPort {
  postMessage(message: string | Uint8Array): void;
  start(): void;
  close(): void;
  addEventListener(type: HostPortEventType, listener: (event: HostPortEvent) => void): void;
  removeEventListener(type: HostPortEventType, listener: (event: HostPortEvent) => void): void;
}

/**
 * Where ports come from: an effect that hands a new one, relayed to the host, asked for once per
 * attempt. Its failure is the attempt's, transient or blocked as the app words it (a host that is
 * restarting is transient; the supervisor retries with backoff).
 *
 * The ask is interruptible: the attempt's setup timeout, Retry, Disconnect and the supervisor's
 * scope closing all stop an ask that has not answered (main restarting the host, say). A port
 * that arrives after its ask was interrupted is nobody's, so the provider must close it then
 * (an `Effect.callback` whose cleanup marks the ask abandoned, and closes the port when it comes).
 */
export type PortProvider = Effect.Effect<HostPort, ConnectionAttemptError>;

export interface MessagePortHostOptions {
  readonly port: PortProvider;
}

/** The close code for a frame over the cap: a WebSocket's "message too big". */
export const FRAME_TOO_BIG_CLOSE_CODE = 1009;
const FRAME_TOO_BIG_REASON = "A frame over the port's limit was refused.";
/** The other end closed: no close frame, as a WebSocket that drops reads (`1006`). */
const PORT_CLOSED_CLOSE_CODE = 1006;
const PORT_CLOSED_REASON = "The port closed.";
const PORT_TAKEN_REASON = "A port carries one session.";

type Frames = Arr.NonEmptyReadonlyArray<string | Uint8Array>;

const closeError = (code: number, closeReason: string) =>
  new Socket.SocketError({ reason: new Socket.SocketCloseError({ code, closeReason }) });
const readError = (message: string) =>
  new Socket.SocketError({ reason: new Socket.SocketReadError({ cause: new Error(message) }) });
const writeError = (cause: unknown) =>
  new Socket.SocketError({ reason: new Socket.SocketWriteError({ cause }) });

/** A message's data as a frame: a string (the host's JSON) or bytes; anything else is none. */
function frameOf(data: unknown): string | Uint8Array | undefined {
  if (typeof data === "string" || data instanceof Uint8Array) return data;
  if (data instanceof ArrayBuffer) return new Uint8Array(data);
  return undefined;
}

const refusedFrame = (direction: "in" | "out") =>
  Effect.logWarning("A frame over the port's limit was refused, and the port closed.", {
    direction,
    limitBytes: SOCKET_FRAME_MAX_BYTES,
  });

/**
 * A socket over `port`, for one session: its reader is acquired once (a second acquisition, which
 * the session's protocol never makes, fails), it starts the port and closes it when its scope
 * closes, and it fails at the port's `close` or `messageerror`. A frame over
 * `SOCKET_FRAME_MAX_BYTES`, either way, is refused and closes the port (`1009`).
 */
export function fromHostPort(port: HostPort): Socket.Socket {
  let ended: Socket.SocketError | undefined;
  /** An inbound frame over the cap ended the socket, which the failing pull logs. */
  let refusedInbound = false;
  let acquired = false;
  let buffer: Array<string | Uint8Array> = [];
  let waiter: ((frames: Effect.Effect<Frames, Socket.SocketError>) => void) | undefined;

  const take = (): Frames => {
    const frames = buffer as unknown as Frames;
    buffer = [];
    return frames;
  };
  const wake = () => {
    if (waiter === undefined) return;
    const resume = waiter;
    if (buffer.length > 0) {
      waiter = undefined;
      resume(Effect.succeed(take()));
    } else if (ended !== undefined) {
      waiter = undefined;
      resume(Effect.fail(ended));
    }
  };

  const onMessage = (event: HostPortEvent) => {
    if (ended !== undefined) return;
    const frame = frameOf(event.data);
    if (frame === undefined) return end(readError("The port carried a message that is no frame."));
    if (!socketFrameFits(frame)) {
      refusedInbound = true;
      return end(closeError(FRAME_TOO_BIG_CLOSE_CODE, FRAME_TOO_BIG_REASON));
    }
    buffer.push(frame);
    wake();
  };
  const onMessageError = () => end(readError("The port carried a message it could not read."));
  const onClose = () => end(closeError(PORT_CLOSED_CLOSE_CODE, PORT_CLOSED_REASON));

  /** Ends the socket once: the port is closed, and a pull waiting is handed what is left. */
  function end(error: Socket.SocketError) {
    if (ended !== undefined) return;
    ended = error;
    if (acquired) {
      port.removeEventListener("message", onMessage);
      port.removeEventListener("messageerror", onMessageError);
      port.removeEventListener("close", onClose);
    }
    port.close();
    wake();
  }

  const pull: Effect.Effect<Frames, Socket.SocketError> = Effect.callback<
    Frames,
    Socket.SocketError
  >((resume) => {
    if (buffer.length > 0) return resume(Effect.succeed(take()));
    if (ended !== undefined) return resume(Effect.fail(ended));
    waiter = resume;
    return Effect.sync(() => {
      if (waiter === resume) waiter = undefined;
    });
  }).pipe(Effect.tapError(() => (refusedInbound ? refusedFrame("in") : Effect.void)));

  const reader: Socket.Socket["reader"] = Effect.gen(function* () {
    if (acquired || ended !== undefined) {
      return yield* ended ?? closeError(PORT_CLOSED_CLOSE_CODE, PORT_TAKEN_REASON);
    }
    acquired = true;
    port.addEventListener("message", onMessage);
    port.addEventListener("messageerror", onMessageError);
    port.addEventListener("close", onClose);
    port.start();
    // Closing the reader's scope fails a pull it left waiting (`Socket.make`'s contract).
    yield* Effect.addFinalizer(() => Effect.sync(() => end(closeError(1000, PORT_CLOSED_REASON))));
    return { pull, upgrade: Socket.SocketUpgradeError.unsupported };
  });

  /** Posts one frame, or says why it was not posted. */
  const post = (frame: string | Uint8Array): Effect.Effect<void, Socket.SocketError> => {
    if (ended !== undefined) return Effect.fail(ended);
    if (!socketFrameFits(frame)) {
      end(closeError(FRAME_TOO_BIG_CLOSE_CODE, FRAME_TOO_BIG_REASON));
      return refusedFrame("out").pipe(
        Effect.andThen(Effect.fail(writeError(new Error(FRAME_TOO_BIG_REASON)))),
      );
    }
    try {
      port.postMessage(frame);
      return Effect.void;
    } catch (cause) {
      const failed = writeError(cause);
      end(failed);
      return Effect.fail(failed);
    }
  };

  const writer: Socket.Writer = {
    write: (chunk) =>
      Effect.suspend(() => {
        if (!Socket.isCloseEvent(chunk)) return post(chunk);
        end(closeError(chunk.code, chunk.reason ?? PORT_CLOSED_REASON));
        return Effect.void;
      }),
    writeAll: (chunks) => Effect.forEach(chunks, post, { discard: true }),
  };

  return Socket.make({ reader, writer: Effect.succeed(writer) });
}

export const makeMessagePortDriver = Effect.fn("ConnectionDriver.makeMessagePortDriver")(
  function* (options: MessagePortHostOptions) {
    const sessions = yield* RpcSession.RpcSessionFactory;

    const connect: ConnectionDriver["Service"]["connect"] = Effect.fnUntraced(
      function* (target, reportProgress) {
        yield* reportProgress({ stage: "preparing" });
        // The attempt's scope closes the port, whether or not a session came up on it. The ask
        // itself is interruptible, or a provider that never answers would hold the attempt past
        // its setup timeout, a Retry, a Disconnect and the scope's close.
        const port = yield* Effect.acquireRelease(
          options.port,
          (opened) => Effect.sync(() => opened.close()),
          { interruptible: true },
        );
        const prepared: PreparedConnection = {
          environmentId: target.environmentId,
          label: target.label,
          target,
          httpBaseUrl: null,
        };
        yield* reportProgress({ stage: "opening", prepared });
        // The host's first config must carry the target's environment id, or the session refuses
        // it. That catches a port wired to the wrong host, nothing more: on the machine host, which
        // serves many sessions, the id names the host rather than a conversation, and it is no
        // secret. Whoever answers on the port is main's to decide.
        const session = yield* sessions.connect(
          prepared,
          Layer.succeed(Socket.Socket, fromHostPort(port)),
        );
        yield* reportProgress({ stage: "synchronizing", prepared });
        yield* session.ready;
        return { prepared, session };
      },
    );

    const checkHost = (): Effect.Effect<RouteCheck> => Effect.succeed("unchecked");

    return ConnectionDriver.of({ connect, checkHost });
  },
);

/**
 * The MessagePort driver, with t3's RPC session: each attempt's port comes from `options.port`.
 * The app provides nothing else for it (no `WebSocketConstructor`, no `HttpClient`).
 */
export const layer = (options: MessagePortHostOptions, sessionOptions?: RpcSession.RpcSessionOptions) =>
  Layer.effect(ConnectionDriver, makeMessagePortDriver(options)).pipe(
    Layer.provide(RpcSession.layer(sessionOptions)),
  );
