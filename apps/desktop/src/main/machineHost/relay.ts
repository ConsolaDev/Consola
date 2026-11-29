import WebSocket from 'ws';
import type { RawData } from 'ws';
import { SESSION_QUERY_PARAM } from './machineHostClient';

/**
 * One relay: a window's `MessagePort` (its other end in the window) joined to one socket of the
 * machine host's, served one open session's thread (`GET /ws?session=<id>`). Each frame goes
 * across as one message, unchanged, both ways, as `@consola/conversation-client`'s MessagePort
 * transport expects (`connection/messagePort.ts`): the host's frames are text, its long ones in
 * parts, and the client's are text too.
 *
 * - **Main's cap is the memory guard.** The window copies a message before it can measure it,
 *   so the cap that matters is here: a frame over `SOCKET_FRAME_MAX_BYTES` either way is refused
 *   and closes the relay (the host's way by `ws`'s `maxPayload`, which closes with `1009`; the
 *   window's by `frameFits`, before it is sent). A message that is neither text nor bytes is
 *   refused the same way.
 * - **Each end closes the other.** The host's socket closing (the session closed, the host
 *   restarted) closes the port, which ends the window's connection, and its client asks for
 *   another; the port closing (the window let go, or went) closes the socket. The session itself
 *   runs on: only main's `DELETE` ends it.
 */

/** `@consola/conversation/socketFrameParts`' cap, which the host and the client hold too (pinned by test). */
export const SOCKET_FRAME_MAX_BYTES = 16 * 1024 * 1024;

/** The client's orchestration protocol (`@consola/conversation`'s `environment.ts`; pinned by test). */
export const ORCHESTRATION_PROTOCOL_QUERY_PARAM = 'orchestrationProtocol';
export const ORCHESTRATION_PROTOCOL_VERSION = 2;

/** Long frames come as parts (`@consola/conversation/socketFrameParts`; pinned by test). */
export const SOCKET_FRAME_PARTS_QUERY_PARAM = 'frameParts';

/** How long the host's socket may take to open. */
const OPEN_TIMEOUT_MS = 15_000;

/** The part of Electron's `MessagePortMain` (or, in a test, an adapted Node port) a relay uses. */
export interface RelayPort {
  postMessage(message: unknown): void;
  start(): void;
  close(): void;
  /** `message` hands the message's data; `close` hands nothing of use. */
  on(event: 'message' | 'close', listener: (event: { data: unknown }) => void): unknown;
}

export interface Relay {
  /** Closes both ends. */
  close(): void;
  /** Settles once both ends are closed, however that came about. */
  readonly closed: Promise<void>;
}

/** The URL `ws` opens for the host's socket on `socketPath`, served `sessionId`. */
export function machineSocketUrl(socketPath: string, sessionId: string): string {
  const query = new URLSearchParams({
    [ORCHESTRATION_PROTOCOL_QUERY_PARAM]: String(ORCHESTRATION_PROTOCOL_VERSION),
    [SOCKET_FRAME_PARTS_QUERY_PARAM]: '1',
    [SESSION_QUERY_PARAM]: sessionId,
  });
  return `ws+unix://${socketPath}:/ws?${query.toString()}`;
}

/** Whether a frame fits `maxBytes` as UTF-8 (`@consola/conversation`'s `socketFrameFits`). */
export function frameFits(frame: string | Uint8Array, maxBytes = SOCKET_FRAME_MAX_BYTES): boolean {
  if (typeof frame !== 'string') return frame.byteLength <= maxBytes;
  // UTF-8 spends at least 1 and at most 3 bytes on a UTF-16 code unit.
  if (frame.length * 3 <= maxBytes) return true;
  if (frame.length > maxBytes) return false;
  return Buffer.byteLength(frame, 'utf8') <= maxBytes;
}

/** A window's message as a frame: text or bytes; anything else is none. */
function frameOf(data: unknown): string | Uint8Array | undefined {
  if (typeof data === 'string' || data instanceof Uint8Array) return data;
  if (data instanceof ArrayBuffer) return new Uint8Array(data);
  return undefined;
}

function bytesOf(data: RawData): Buffer {
  if (Buffer.isBuffer(data)) return data;
  if (Array.isArray(data)) return Buffer.concat(data);
  return Buffer.from(data);
}

/**
 * Opens the host's socket for `sessionId` and joins it to `port`, which is started once the
 * socket is open. Rejects, closing the port, when the socket does not open.
 */
export function openRelay(options: {
  socketPath: string;
  sessionId: string;
  port: RelayPort;
  log?: (line: string) => void;
}): Promise<Relay> {
  const { port } = options;
  const log = options.log ?? ((line: string) => console.warn(`[machine host relay] ${line}`));
  const socket = new WebSocket(machineSocketUrl(options.socketPath, options.sessionId), {
    maxPayload: SOCKET_FRAME_MAX_BYTES,
    perMessageDeflate: false,
    handshakeTimeout: OPEN_TIMEOUT_MS,
  });
  let portClosed = false;
  let socketClosed = false;
  let settle: () => void = () => undefined;
  const closed = new Promise<void>((resolve) => {
    settle = resolve;
  });
  const settleIfDone = () => {
    if (portClosed && socketClosed) settle();
  };
  const closePort = () => {
    if (portClosed) return;
    portClosed = true;
    port.close();
    settleIfDone();
  };
  const closeSocket = (code = 1000, reason = '') => {
    if (socket.readyState === WebSocket.CLOSED) return;
    if (socket.readyState === WebSocket.CONNECTING) socket.terminate();
    else socket.close(code, reason);
  };
  const close = () => {
    closeSocket();
    closePort();
  };

  socket.on('close', () => {
    socketClosed = true;
    closePort();
    settleIfDone();
  });
  // `ws` closes with `1009` on a frame past `maxPayload`, and says so here first.
  socket.on('error', (error) =>
    log(`The host's socket for ${options.sessionId}: ${error.message}`),
  );
  port.on('close', () => {
    portClosed = true;
    closeSocket();
    settleIfDone();
  });

  return new Promise<Relay>((resolve, reject) => {
    const refuse = (why: string) => {
      close();
      reject(new Error(why));
    };
    const onRefused = (_request: unknown, response: { statusCode?: number }) =>
      refuse(
        `The machine host refused the socket for ${options.sessionId} (${response.statusCode}).`,
      );
    const onError = (error: Error) => refuse(`The host's socket did not open: ${error.message}`);
    const onClose = () => refuse(`The host's socket for ${options.sessionId} closed as it opened.`);
    socket.once('unexpected-response', onRefused);
    socket.once('error', onError);
    socket.once('close', onClose);
    socket.once('open', () => {
      socket.off('unexpected-response', onRefused);
      socket.off('error', onError);
      socket.off('close', onClose);
      socket.on('message', (data, isBinary) => {
        if (portClosed) return;
        port.postMessage(isBinary ? new Uint8Array(bytesOf(data)) : bytesOf(data).toString('utf8'));
      });
      port.on('message', (event) => {
        if (socket.readyState !== WebSocket.OPEN) return;
        const frame = frameOf(event.data);
        if (frame === undefined || !frameFits(frame)) {
          log(
            frame === undefined
              ? `A message that is no frame was refused on ${options.sessionId}, and its port closed.`
              : `A frame over ${SOCKET_FRAME_MAX_BYTES} bytes was refused on ${options.sessionId}, and its port closed.`,
          );
          closeSocket(1009, 'A frame over the limit was refused.');
          closePort();
          return;
        }
        socket.send(frame, { binary: typeof frame !== 'string' });
      });
      port.start();
      resolve({ close, closed });
    });
  });
}
