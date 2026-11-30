// A stand-in for a session's host behind a locked sandbox, for the tests alone: the four calls
// t3's client makes (`packages/host/src/adapters/hostHttp.ts`) and its socket, each answered only
// with the sandbox's credential, as E2B answers a locked sandbox's port (403 without it). The
// host's own refusals, the socket's 4401, are as the real host's.

import { randomBytes } from 'node:crypto';
import { createServer } from 'node:http';
import type { IncomingHttpHeaders, IncomingMessage } from 'node:http';
import type { AddressInfo } from 'node:net';
import type WebSocket from 'ws';
import { WebSocketServer } from 'ws';

/** The header a fake locked sandbox asks for, and its value. Stand-ins, never a real token. */
export const SANDBOX_HEADER = 'x-sandbox-token';
export const SANDBOX_TOKEN = 'sandbox-token-of-sprocket-catalog-portal';

export type HeardRequest = {
  readonly method: string;
  readonly path: string;
  readonly headers: IncomingHttpHeaders;
  readonly body: string;
};

export type FakeHost = {
  readonly hostUrl: string;
  /** Every request that reached the host, its upgrades included, in order. */
  readonly heard: HeardRequest[];
  /** The sockets open on the host now. */
  readonly sockets: Set<WebSocket>;
  /** Every message a socket sent the host. */
  readonly received: string[];
  close(): Promise<void>;
};

const locked = (headers: IncomingHttpHeaders) => headers[SANDBOX_HEADER] !== SANDBOX_TOKEN;

export async function startFakeHost(): Promise<FakeHost> {
  const heard: HeardRequest[] = [];
  const tickets = new Set<string>();
  const sockets = new Set<WebSocket>();
  const received: string[] = [];
  const hear = (request: IncomingMessage, body = '') =>
    heard.push({
      method: request.method ?? '',
      path: request.url ?? '',
      headers: request.headers,
      body,
    });

  const server = createServer((request, response) => {
    let body = '';
    request.on('data', (chunk: Buffer) => {
      body += chunk.toString('utf8');
    });
    request.on('end', () => {
      hear(request, body);
      // The sandbox's provider, in front of the host: E2B's own words, and its own headers.
      if (locked(request.headers)) {
        response.writeHead(403, { 'content-type': 'application/json', 'x-e2b-sandbox': 'sbx-1' });
        response.end(JSON.stringify({ message: 'Sandbox is secured with traffic access token' }));
        return;
      }
      const cors = { 'access-control-allow-origin': '*' };
      const json = (status: number, value: unknown, extra: Record<string, string> = {}) => {
        response.writeHead(status, { 'content-type': 'application/json', ...cors, ...extra });
        response.end(JSON.stringify(value));
      };
      const path = (request.url ?? '').split('?')[0];
      if (request.method === 'GET' && path === '/.well-known/consola/environment') {
        json(
          200,
          { environmentId: 'session-1', label: 'Consola host' },
          {
            server: 'fake-edge',
            connection: 'keep-alive, x-hop',
            'x-hop': 'only for this hop',
            'set-cookie': 'sandbox=1',
          },
        );
        return;
      }
      if (request.method === 'POST' && path === '/api/auth/websocket-ticket/rpc') {
        const ticket = randomBytes(16).toString('base64url');
        tickets.add(ticket);
        json(200, { ticket, expiresAt: new Date(Date.now() + 30_000).toISOString() });
        return;
      }
      if (request.method === 'GET' && path === '/api/auth/session') {
        json(200, { authenticated: true });
        return;
      }
      if (request.method === 'POST' && path === '/echo') {
        json(200, { echoed: body });
        return;
      }
      if (request.method === 'GET' && path === '/elsewhere') {
        response.writeHead(302, { location: 'https://7420-sbx-1.e2b.app/somewhere' });
        response.end();
        return;
      }
      response.writeHead(404, cors).end();
    });
  });

  const sockets$ = new WebSocketServer({ noServer: true });
  server.on('upgrade', (request, socket, head) => {
    hear(request);
    if (locked(request.headers)) {
      socket.end('HTTP/1.1 403 Forbidden\r\ncontent-length: 0\r\nconnection: close\r\n\r\n');
      return;
    }
    const ticket = new URL(request.url ?? '/', 'http://host').searchParams.get('wsTicket') ?? '';
    const valid = tickets.delete(ticket);
    sockets$.handleUpgrade(request, socket, head, (client) => {
      if (!valid) {
        client.close(4401, 'A valid socket ticket is required.');
        return;
      }
      sockets.add(client);
      client.on('message', (data, isBinary) => {
        const text = data.toString();
        received.push(text);
        if (text === 'close-4401') {
          client.close(4401, 'The session pass has expired.');
          return;
        }
        if (text.startsWith('big:')) {
          client.send('x'.repeat(Number(text.slice(4))));
          return;
        }
        client.send(isBinary ? data : `echo:${text}`, { binary: isBinary });
      });
      client.on('close', () => sockets.delete(client));
    });
  });

  await new Promise<void>((listening) => server.listen(0, '127.0.0.1', listening));
  const { port } = server.address() as AddressInfo;
  return {
    hostUrl: `http://127.0.0.1:${port}`,
    heard,
    sockets,
    received,
    close: () =>
      new Promise<void>((closed) => {
        for (const client of sockets) client.terminate();
        server.close(() => closed());
        server.closeAllConnections();
      }),
  };
}
