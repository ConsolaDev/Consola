import { createServer, STATUS_CODES } from 'node:http';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { Readable } from 'node:stream';
import type { Duplex } from 'node:stream';
import type { ReadableStream as NodeReadableStream } from 'node:stream/web';
import { inRequest, REQUEST_ID_HEADER, requestIdFrom } from '@consola/logging';
import WebSocket, { WebSocketServer } from 'ws';
import type { RawData } from 'ws';
import type { AccessRoute, Gateway } from '../../application/gateway.js';
import type { Log } from '../../application/ports.js';
import { badGateway, badRequest } from '../../domain/answers.js';
import { SOCKET_BUFFER_MAX_BYTES, SOCKET_FRAME_MAX_BYTES } from '../../domain/limits.js';

/** A `Host` header the gateway reads: a host name, IP literal, and optional port. */
const HOST_HEADER = /^(?:[a-z0-9.-]{1,253}|\[[0-9a-f:.]{2,45}\])(?::\d{1,5})?$/i;

/**
 * The host a request names when the proxy's header (`forwardedHostHeader`) is missing: one under
 * `.invalid`, which is never a host's (RFC 6761), so under none of the gateway's suffixes. Such a
 * request is answered as one to a host the gateway does not serve is: 404, but for the health check.
 */
const NO_HOST = 'no-host.invalid';

/** How long a session's host has to finish a socket's handshake, in milliseconds. */
const HOST_HANDSHAKE_TIMEOUT_MS = 15_000;

/** How the gateway closes the sockets it relays as it stops: t3's client opens them again. */
export const STOPPING_CLOSE = { code: 1001, reason: 'The gateway is restarting.' };

/** How a relayed socket closes when its other side does not keep up. */
const BEHIND_CLOSE = { code: 1013, reason: 'The other side is not keeping up.' };

/**
 * The web-standard request for `incoming`, or null when it cannot be one for a session's address:
 * a host that is no host name, a target that is no path (`absolute-form`, a proxy's), or a header
 * no `Headers` takes. Its URL is the address the browser asked for, so the gateway reads the
 * session from it as any runtime would. The host is `Host`'s, or, behind a proxy that names it
 * (`forwardedHostHeader`), that header's alone, never `Host`'s: a request without it names no host
 * the gateway serves (`NO_HOST`), and the header, the proxy's, is not among the request's.
 */
function requestOf(
  incoming: IncomingMessage,
  withBody: boolean,
  forwardedHostHeader: string | null,
): Request | null {
  const named =
    forwardedHostHeader === null ? incoming.headers.host : incoming.headers[forwardedHostHeader];
  const host = forwardedHostHeader !== null && named === undefined ? NO_HOST : named;
  const target = incoming.url ?? '';
  if (typeof host !== 'string' || !HOST_HEADER.test(host) || !target.startsWith('/')) return null;
  try {
    const url = new URL(`http://${host.toLowerCase()}${target}`);
    const headers = new Headers();
    for (const [name, value] of Object.entries(incoming.headers)) {
      if (value === undefined || name === forwardedHostHeader) continue;
      for (const each of Array.isArray(value) ? value : [value]) headers.append(name, each);
    }
    const method = incoming.method ?? 'GET';
    const body =
      withBody && method !== 'GET' && method !== 'HEAD' ? Readable.toWeb(incoming) : undefined;
    return new Request(url, {
      method,
      headers,
      ...(body === undefined ? {} : { body, duplex: 'half' }),
    } as RequestInit);
  } catch {
    return null;
  }
}

/** The request's id: the caller's `x-request-id` when it is a plain token, else a new one. */
function requestIdOf(incoming: IncomingMessage): string {
  const header = incoming.headers[REQUEST_ID_HEADER];
  return requestIdFrom(typeof header === 'string' ? header : undefined);
}

/** Writes `response` as the answer to `incoming`, its body streamed, naming the request's id. */
async function answer(outgoing: ServerResponse, response: Response, id: string): Promise<void> {
  const headers: Record<string, string | string[]> = {};
  response.headers.forEach((value, name) => {
    if (name !== 'set-cookie') headers[name] = value;
  });
  // Each cookie a header of its own: joined with commas, as `forEach` gives them, they are one
  // broken cookie (a sandbox link's page sets its own, 42.49).
  const cookies = response.headers.getSetCookie();
  if (cookies.length > 0) headers['set-cookie'] = cookies;
  headers[REQUEST_ID_HEADER] = id;
  outgoing.writeHead(response.status, headers);
  if (response.body === null) {
    outgoing.end();
    return;
  }
  const body = Readable.fromWeb(response.body as unknown as NodeReadableStream<Uint8Array>);
  body.on('error', () => outgoing.destroy());
  outgoing.on('close', () => body.destroy());
  body.pipe(outgoing);
}

/** Writes `response` on a socket whose upgrade is refused, naming the request's id, then ends it. */
async function refuseUpgrade(socket: Duplex, response: Response, id: string): Promise<void> {
  const text = await response.text().catch(() => '');
  const lines = [`HTTP/1.1 ${response.status} ${STATUS_CODES[response.status] ?? ''}`];
  response.headers.forEach((value, name) => lines.push(`${name}: ${value}`));
  lines.push(
    `${REQUEST_ID_HEADER}: ${id}`,
    `content-length: ${Buffer.byteLength(text)}`,
    'connection: close',
  );
  if (!socket.destroyed) socket.end(`${lines.join('\r\n')}\r\n\r\n${text}`);
}

/** Whether a close code may be sent in a close frame: 1005 and 1006 say none was. */
const sendable = (code: number): boolean =>
  code === 1000 ||
  (code >= 1001 && code <= 1014 && ![1004, 1005, 1006].includes(code)) ||
  (code >= 3000 && code <= 4999);

/** Ends `socket` as its other side ended: with its code where one can be sent, else abruptly. */
function closeAs(socket: WebSocket, code: number, reason: Buffer): void {
  // Closing already (its own frame over the cap, say): it ends as it began to.
  if (socket.readyState === WebSocket.CLOSED || socket.readyState === WebSocket.CLOSING) return;
  if (socket.readyState !== WebSocket.OPEN) {
    socket.terminate();
    return;
  }
  if (sendable(code)) socket.close(code, reason.toString('utf8'));
  else if (code === 1005) socket.close();
  else socket.terminate();
}

/**
 * The gateway on Node's HTTP server: every request, through `gateway.handle`, and every socket's
 * upgrade, through `gateway.upgrade`, then relayed with `ws`, frame by frame, to the session's
 * host, with the headers its sandbox needs on the upgrade. A frame over `SOCKET_FRAME_MAX_BYTES`,
 * from either side, closes the socket (1009); a side that does not keep up closes it too (1013).
 * Each relayed socket is held by the gateway's sockets' check, which closes it when the API no
 * longer lets it stay open. A close's code goes through to the other side as it came (the host's
 * 4401 at a pass's end), and stopping the gateway closes every socket with 1001, which t3's
 * client opens again.
 *
 * A request's host, which names its session, app document or link, is its `Host`, or, with
 * `forwardedHostHeader`, that header's alone (`requestOf`).
 *
 * Every request and upgrade runs as its request's id (`inRequest`), which every line it logs
 * carries and its answer names (`x-request-id`), and logs one access line once it is answered:
 * its method, the kind of origin it is at (`AccessRoute`), its status and how long it took. A
 * health probe logs nothing. Nothing here logs a request's host, path, query or headers, a ticket,
 * a pass or a sandbox's headers: only a session's id, what became of it, and a failure's cause.
 */
export async function serveGateway(options: {
  gateway: Gateway;
  port: number;
  host: string;
  /** The header a proxy in front names the browser's host in (`FORWARDED_HOST_HEADER`), or null. */
  forwardedHostHeader: string | null;
  log: Log;
}): Promise<{ port: number; close(): Promise<void> }> {
  const { gateway, forwardedHostHeader, log } = options;
  const sockets = new WebSocketServer({
    noServer: true,
    maxPayload: SOCKET_FRAME_MAX_BYTES,
    perMessageDeflate: false,
    clientTracking: false,
  });
  /** Upstream sockets still opening, ended as the gateway stops. */
  const opening = new Set<WebSocket>();
  /** Each upgrade's request id, for the headers of its `101`. */
  const upgradeIds = new WeakMap<IncomingMessage, string>();
  sockets.on('headers', (headers: string[], incoming: IncomingMessage) => {
    const id = upgradeIds.get(incoming);
    if (id !== undefined) headers.push(`${REQUEST_ID_HEADER}: ${id}`);
  });

  /** Logs a request's access line once it is answered; nothing for a health probe (null). */
  const accessLine = (incoming: IncomingMessage, route: AccessRoute | null) => {
    const began = performance.now();
    return (status: number): void => {
      if (route === null) return;
      const ms = Math.round(performance.now() - began);
      log.info('answered', { method: incoming.method ?? 'GET', route, status, ms });
    };
  };

  const server = createServer((incoming, outgoing) => {
    const id = requestIdOf(incoming);
    inRequest(id, () => {
      const request = requestOf(incoming, true, forwardedHostHeader);
      const answered = accessLine(
        incoming,
        request === null ? 'other' : gateway.accessRouteOf(request),
      );
      const handled = request === null ? Promise.resolve(badRequest()) : gateway.handle(request);
      handled
        .then(async (response) => {
          const sent = answer(outgoing, response, id);
          if (outgoing.headersSent) answered(response.status);
          await sent;
        })
        .catch((error: unknown) => {
          log.error('a request failed in the gateway; answered 500', { err: error });
          if (outgoing.headersSent) {
            outgoing.destroy();
            return;
          }
          outgoing.writeHead(500, { [REQUEST_ID_HEADER]: id }).end();
          answered(500);
        });
    });
  });
  server.on('clientError', (_error, socket) => socket.destroy());

  function relay(
    client: WebSocket,
    upstream: WebSocket,
    socket: { sessionId: string; personId: string },
  ): void {
    const release = gateway.sockets.hold({
      ...socket,
      close: (code, reason) => {
        if (client.readyState === WebSocket.OPEN) client.close(code, reason);
        if (upstream.readyState === WebSocket.OPEN) upstream.close(1000, 'Closed by the gateway.');
      },
    });
    const forward = (to: WebSocket, from: WebSocket) => (data: RawData, isBinary: boolean) => {
      if (to.readyState !== WebSocket.OPEN) return;
      if (to.bufferedAmount > SOCKET_BUFFER_MAX_BYTES) {
        from.close(BEHIND_CLOSE.code, BEHIND_CLOSE.reason);
        to.close(BEHIND_CLOSE.code, BEHIND_CLOSE.reason);
        return;
      }
      to.send(data, { binary: isBinary });
    };
    client.on('message', forward(upstream, client));
    upstream.on('message', forward(client, upstream));
    client.on('close', (code, reason) => {
      release();
      closeAs(upstream, code, reason);
    });
    upstream.on('close', (code, reason) => {
      release();
      closeAs(client, code, reason);
    });
    // `ws` closes a socket whose peer broke the protocol, or sent a frame over its `maxPayload`
    // (1009), and says why here: the close that follows ends the other side.
    client.on('error', () => undefined);
    upstream.on('error', () => undefined);
  }

  server.on('upgrade', (incoming: IncomingMessage, socket: Duplex, head: Buffer) => {
    const id = requestIdOf(incoming);
    inRequest(id, () => serveUpgrade(incoming, socket, head, id));
  });

  function serveUpgrade(incoming: IncomingMessage, socket: Duplex, head: Buffer, id: string): void {
    socket.on('error', () => socket.destroy());
    const request = requestOf(incoming, false, forwardedHostHeader);
    // An upgrade is no health probe: one to `/healthz` is refused, and logged, as any other.
    const answered = accessLine(
      incoming,
      (request === null ? null : gateway.accessRouteOf(request)) ?? 'other',
    );
    const refuse = (response: Response) => {
      answered(response.status);
      void refuseUpgrade(socket, response, id);
    };
    const accept = (then: (client: WebSocket) => void) => {
      upgradeIds.set(incoming, id);
      sockets.handleUpgrade(incoming, socket, head, (client) => {
        answered(101);
        then(client);
      });
    };
    if (request === null || (incoming.headers.upgrade ?? '').toLowerCase() !== 'websocket') {
      refuse(badRequest());
      return;
    }
    void (async () => {
      const decision = await gateway.upgrade(request);
      if (decision.kind === 'refuse') {
        refuse(decision.response);
        return;
      }
      if (decision.kind === 'close') {
        accept((client) => client.close(decision.code, decision.reason));
        return;
      }
      const { sessionId } = decision.socket;
      const upstream = new WebSocket(decision.url, {
        headers: { ...decision.headers },
        maxPayload: SOCKET_FRAME_MAX_BYTES,
        perMessageDeflate: false,
        followRedirects: false,
        handshakeTimeout: HOST_HANDSHAKE_TIMEOUT_MS,
      });
      opening.add(upstream);
      let settled = false;
      const fail = (why: string, fields: { status?: number; err?: unknown }) => {
        if (settled) return;
        settled = true;
        opening.delete(upstream);
        log.warn(`session ${sessionId}: its host's socket did not open (${why})`, {
          sessionId,
          ...fields,
        });
        gateway.doubt(sessionId);
        refuse(badGateway());
      };
      // The sandbox's provider's answer (a 403 for a missing credential, say) is never relayed.
      upstream.once('unexpected-response', (_request, response) => {
        response.resume();
        upstream.terminate();
        const status = response.statusCode;
        fail(`answered ${status ?? 'nothing'}`, status === undefined ? {} : { status });
      });
      upstream.once('error', (error) => {
        upstream.terminate();
        fail('no answer', { err: error });
      });
      socket.once('close', () => {
        if (settled) return;
        settled = true;
        opening.delete(upstream);
        upstream.terminate();
      });
      upstream.once('open', () => {
        opening.delete(upstream);
        if (settled) {
          upstream.terminate();
          return;
        }
        settled = true;
        accept((client) => relay(client, upstream, decision.socket));
      });
    })().catch((error: unknown) => {
      log.error('a socket failed in the gateway before it opened', { err: error });
      socket.destroy();
    });
  }

  await new Promise<void>((listening, failed) => {
    server.once('error', failed);
    server.listen(options.port, options.host, () => {
      server.off('error', failed);
      listening();
    });
  });

  return {
    port: (server.address() as AddressInfo).port,
    close: () =>
      new Promise<void>((closed) => {
        gateway.sockets.closeAll(STOPPING_CLOSE.code, STOPPING_CLOSE.reason);
        for (const upstream of opening) upstream.terminate();
        server.close(() => closed());
        server.closeAllConnections();
      }),
  };
}
