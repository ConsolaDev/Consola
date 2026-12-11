import { createServer } from 'node:http';
import type { IncomingMessage, Server, ServerResponse } from 'node:http';
import { REQUEST_ID_HEADER, inRequest, requestIdFrom } from '@consola/logging';
import type { Log } from '../../application/ports.js';
import { CannotListen } from '../../domain/doors.js';
import type { DoorName } from '../../domain/doors.js';
import { LIMITS } from '../../domain/limits.js';
import { hasUnsafeRawPath } from '../../domain/sessionProxy.js';
import { HEALTH_PATH } from './health.js';

/**
 * The relay's two listeners on Node's HTTP server (`AGENTS.md`, "Two doors"): the run door, for
 * sandboxes, and the internal door, for the API alone, each on a port of its own so a firewall
 * can tell them apart. They only carry bytes: each request becomes a web-standard `Request` for
 * its door's handler, and its `Response` is streamed back as it comes (an event stream stays open
 * as long as its handler keeps it).
 *
 * - **A body is read up to its door's cap**, counted in bytes as it arrives: a `Content-Length`
 *   past it is a 413 at once, with nothing read, and a body that passes it stops being read.
 * - **An answer given before the body arrived** (a refusal from the headers alone) ends the
 *   connection with it (`Connection: close`), so a sender cannot hold a connection by never
 *   finishing a body.
 * - **A caller that hangs up** aborts its request's `signal`, and lets its answer go.
 * - **Every request has an id** (`x-request-id`: the caller's when it is a plain token, else a new
 *   one), on its answer and on every line logged while it runs, and one access line once its
 *   answer has gone: the door, the method, the route's template, the status and how long it took.
 *   The health check is not logged.
 * - **A handler that fails** is a 500, and the log has the failure as `err`, which the logger
 *   scrubs of every secret the relay holds.
 * - **A door that cannot listen** stops the other, and the error says which one it was
 *   (`CannotListen`).
 *
 * Nothing here logs a header, a body, an answer or a request's address.
 */

/** A door's handler: one request, its answer. */
export type Handler = (request: Request) => Promise<Response>;

/**
 * One listener: where it listens, what answers it, the most of a body it reads, and the route a
 * path takes there, for its access line (a template, never the path).
 */
export type Door = {
  host: string;
  port: number;
  handle: Handler;
  maxBytes: number | ((pathname: string) => number);
  route(path: string): string;
};

/** The address each door really listens on (`localhost` becomes one), and how to stop both. */
export type Served = {
  runHost: string;
  runPort: number;
  internalHost: string;
  internalPort: number;
  close(): Promise<void>;
};

/** Where requests are said to arrive: a door reads a request's path and headers, never its host. */
const ORIGIN = 'http://relay.invalid';

/**
 * A body's text, read up to `max` bytes: `too_large` past them (or past the listener's own cap),
 * `unreadable` if it broke off.
 */
export type CappedBody = { kind: 'text'; text: string } | { kind: 'too_large' | 'unreadable' };

/**
 * Reads `request`'s body as text, counting its bytes as they arrive and stopping the moment they
 * pass `max`: never more than `max` bytes are held, whatever the body says of itself.
 */
export async function readCapped(request: Request, max: number): Promise<CappedBody> {
  const declared = Number(request.headers.get('content-length') ?? Number.NaN);
  if (Number.isFinite(declared) && declared > max) return { kind: 'too_large' };
  const reader = request.body?.getReader();
  if (reader === undefined) return { kind: 'text', text: '' };
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const step = await reader.read();
      if (step.done) break;
      size += step.value.byteLength;
      if (size > max) {
        await reader.cancel().catch(() => undefined);
        return { kind: 'too_large' };
      }
      chunks.push(step.value);
    }
  } catch (error) {
    // The listener ends a body past its cap with a `RangeError` (`bodyOf`).
    return { kind: error instanceof RangeError ? 'too_large' : 'unreadable' };
  }
  const bytes = new Uint8Array(size);
  let at = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, at);
    at += chunk.byteLength;
  }
  return { kind: 'text', text: new TextDecoder().decode(bytes) };
}

/** `incoming`'s body, as a stream that ends in an error past `max` bytes. */
function bodyOf(incoming: IncomingMessage, max: number): ReadableStream<Uint8Array> {
  let size = 0;
  return new ReadableStream<Uint8Array>({
    start(controller) {
      incoming.on('data', (chunk: Buffer) => {
        size += chunk.byteLength;
        if (size > max) {
          controller.error(new RangeError('The body is larger than the relay reads.'));
          incoming.destroy();
          return;
        }
        controller.enqueue(new Uint8Array(chunk.buffer, chunk.byteOffset, chunk.byteLength));
        // Read on only as fast as the door does.
        if ((controller.desiredSize ?? 0) <= 0) incoming.pause();
      });
      incoming.on('end', () => {
        try {
          controller.close();
        } catch {
          // Already ended in an error.
        }
      });
      incoming.on('error', (error) => {
        try {
          controller.error(error);
        } catch {
          // Already ended.
        }
      });
    },
    pull() {
      incoming.resume();
    },
    cancel() {
      incoming.destroy();
    },
  });
}

/** The web-standard request for `incoming`, or null when its target is no safe path. */
function requestOf(incoming: IncomingMessage, max: number, signal: AbortSignal): Request | null {
  const target = incoming.url ?? '';
  if (!target.startsWith('/')) return null;
  const queryAt = target.indexOf('?');
  const rawPath = queryAt === -1 ? target : target.slice(0, queryAt);
  // Reject dot segments, backslashes, control chars, and encoded traversal BEFORE `new URL`
  // can silently normalize them away.
  if (hasUnsafeRawPath(rawPath)) return null;
  const headers = new Headers();
  for (const [name, value] of Object.entries(incoming.headers)) {
    if (value === undefined) continue;
    for (const each of Array.isArray(value) ? value : [value]) headers.append(name, each);
  }
  const method = incoming.method ?? 'GET';
  const init: RequestInit & { duplex?: 'half' } = { method, headers, signal };
  const hasFramedBody =
    incoming.headers['transfer-encoding'] !== undefined ||
    (incoming.headers['content-length'] !== undefined &&
      incoming.headers['content-length'].trim() !== '0');
  if (method !== 'GET' && method !== 'HEAD') {
    if (hasFramedBody) {
      init.body = bodyOf(incoming, max);
      init.duplex = 'half';
    } else {
      incoming.resume();
    }
  }
  try {
    return new Request(new URL(target, ORIGIN), init);
  } catch {
    return null;
  }
}

/**
 * Writes `response` to `outgoing`, its body as it comes, and lets it go if the caller leaves. A
 * request whose body had not all arrived when it was answered (refused before its body was read)
 * is answered `Connection: close`, so Node ends the connection once the answer is out: a sender
 * that never finishes its body cannot hold the connection open.
 */
async function answer(
  incoming: IncomingMessage,
  outgoing: ServerResponse,
  response: Response,
): Promise<void> {
  const headers: Record<string, string> = {};
  response.headers.forEach((value, name) => {
    headers[name] = value;
  });
  if (!incoming.complete) headers.connection = 'close';
  outgoing.writeHead(response.status, headers);
  const reader = response.body?.getReader();
  if (reader === undefined) {
    outgoing.end();
    return;
  }
  outgoing.on('close', () => {
    void reader.cancel().catch(() => undefined);
  });
  // Every write is sent at once: an event stream's events must not wait in a buffer.
  outgoing.flushHeaders();
  try {
    for (;;) {
      const step = await reader.read();
      if (step.done) break;
      if (outgoing.destroyed) return;
      if (!outgoing.write(step.value)) {
        await new Promise<void>((drained) => {
          const done = () => {
            outgoing.off('drain', done);
            outgoing.off('close', done);
            drained();
          };
          outgoing.on('drain', done);
          outgoing.on('close', done);
        });
      }
    }
    outgoing.end();
  } catch {
    outgoing.destroy();
  }
}

/** How an access line names each door. */
const DOOR_FIELD: Record<DoorName, string> = { 'run door': 'run', 'internal door': 'internal' };

/** A listener for one door. */
function listenerFor(door: Door, name: DoorName, log: Log): Server {
  const server = createServer((incoming, outgoing) => {
    const started = performance.now();
    const asked = incoming.headers[REQUEST_ID_HEADER];
    const requestId = requestIdFrom(typeof asked === 'string' ? asked : undefined);
    outgoing.setHeader(REQUEST_ID_HEADER, requestId);
    const path = (incoming.url ?? '').split('?')[0] ?? '';
    if (path !== HEALTH_PATH) {
      outgoing.on('close', () => {
        inRequest(requestId, () =>
          log.info('answered a request', {
            door: DOOR_FIELD[name],
            method: incoming.method,
            route: door.route(path),
            // A caller that hung up before any answer got none: `statusCode` is still Node's 200.
            ...(outgoing.headersSent ? { status: outgoing.statusCode } : { aborted: true }),
            ms: Math.round(performance.now() - started),
          }),
        );
      });
    }
    inRequest(requestId, () => serve(door, name, log, incoming, outgoing));
  });
  // Allow long-running streaming responses and large git uploads (bounded by per-request timeouts).
  server.requestTimeout = LIMITS.sessionProxyTimeoutMs;
  return server;
}

/** Answers one request to `door`. */
function serve(
  door: Door,
  name: DoorName,
  log: Log,
  incoming: IncomingMessage,
  outgoing: ServerResponse,
): void {
  const path = (incoming.url ?? '').split('?')[0] ?? '';
  const maxBytes = typeof door.maxBytes === 'function' ? door.maxBytes(path) : door.maxBytes;
  const declared = Number(incoming.headers['content-length'] ?? Number.NaN);
  if (Number.isFinite(declared) && declared > maxBytes) {
    // Nothing of the body is read; the connection goes with the answer.
    outgoing.writeHead(413, { 'content-type': 'text/plain', connection: 'close' });
    outgoing.end('The body is larger than the relay reads.');
    return;
  }
  const hungUp = new AbortController();
  outgoing.on('close', () => {
    if (!outgoing.writableFinished) hungUp.abort();
  });
  const request = requestOf(incoming, maxBytes, hungUp.signal);
  if (request === null) {
    outgoing.writeHead(400, { 'content-type': 'text/plain', connection: 'close' });
    outgoing.end('Bad request.');
    return;
  }
  door
    .handle(request)
    .then((response) => answer(incoming, outgoing, response))
    .catch((error: unknown) => {
      log.error(`a request to the ${name} failed in the relay`, { err: error });
      if (!outgoing.headersSent) {
        outgoing.writeHead(
          500,
          incoming.complete
            ? { 'content-type': 'text/plain' }
            : { 'content-type': 'text/plain', connection: 'close' },
        );
      }
      outgoing.end();
    });
}

/** An error's code (`EADDRINUSE`…), when it has one. */
const codeOf = (error: unknown): string | null =>
  typeof error === 'object' && error !== null && 'code' in error && typeof error.code === 'string'
    ? error.code
    : null;

/** Listens for a door, and answers the address it really has. */
async function listen(
  server: Server,
  name: DoorName,
  { host, port }: Door,
): Promise<{ host: string; port: number }> {
  try {
    return await new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(port, host, () => {
        server.off('error', reject);
        const address = server.address();
        resolve(
          typeof address === 'object' && address !== null
            ? { host: address.address, port: address.port }
            : { host, port },
        );
      });
    });
  } catch (error) {
    throw new CannotListen(name, host, port, codeOf(error));
  }
}

const stop = (server: Server): Promise<void> =>
  new Promise((resolve) => {
    server.close(() => resolve());
    server.closeAllConnections();
  });

/**
 * Both doors, each listening on its own host and port: the run door and the internal door.
 * Closing stops both and ends every connection still open (the caller ends its sessions first).
 * When one cannot listen, neither is left listening, and the error is that door's `CannotListen`.
 */
export async function serveRelay(options: {
  run: Door;
  internal: Door;
  log: Log;
}): Promise<Served> {
  const run = listenerFor(options.run, 'run door', options.log);
  const internal = listenerFor(options.internal, 'internal door', options.log);
  const runAt = await listen(run, 'run door', options.run);
  let internalAt: { host: string; port: number };
  try {
    internalAt = await listen(internal, 'internal door', options.internal);
  } catch (error) {
    await stop(run);
    throw error;
  }
  return {
    runHost: runAt.host,
    runPort: runAt.port,
    internalHost: internalAt.host,
    internalPort: internalAt.port,
    close: async () => {
      await Promise.all([stop(run), stop(internal)]);
    },
  };
}
