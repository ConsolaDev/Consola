// A stand-in for the API's gateway routes (`apps/cloud-api`, "The session gateway"), for the
// tests alone: a route per session the test says runs, and a check of sockets the test decides.
// It can stop and start again on the same port, as an API deploy does.

import { createServer } from 'node:http';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { HostRoute, SocketCheck } from '../application/ports.js';

/** The gateway's secret, as the API and the gateway share it: a stand-in. */
export const GATEWAY_SECRET = 'sprocket-gateway-secret-0123456789abcdef';

export type FakeApi = {
  readonly apiUrl: string;
  /** Where each running session's host is; any other id is 404. */
  readonly routes: Map<string, HostRoute>;
  /** Whether a socket may stay open: true unless the test says otherwise. */
  keep: (check: SocketCheck) => boolean;
  /** How many route lookups and checks it answered, and every check's sockets. */
  readonly asked: { routes: string[]; checks: SocketCheck[][]; refusedSecrets: number };
  /** Stops answering: the port refuses connections, as an API mid-deploy. */
  stop(): Promise<void>;
  /** Answers again, on the same port. */
  start(): Promise<void>;
};

export async function startFakeApi(): Promise<FakeApi> {
  const routes = new Map<string, HostRoute>();
  const asked: FakeApi['asked'] = { routes: [], checks: [], refusedSecrets: 0 };
  const api: FakeApi = {
    apiUrl: '',
    routes,
    keep: () => true,
    asked,
    stop: async () => undefined,
    start: async () => undefined,
  };

  const make = (): Server =>
    createServer((request, response) => {
      let body = '';
      request.on('data', (chunk: Buffer) => {
        body += chunk.toString('utf8');
      });
      request.on('end', () => {
        const json = (status: number, value: unknown) => {
          response.writeHead(status, { 'content-type': 'application/json' });
          response.end(JSON.stringify(value));
        };
        if (request.headers.authorization !== `Bearer ${GATEWAY_SECRET}`) {
          asked.refusedSecrets += 1;
          json(401, { error: 'gateway_refused' });
          return;
        }
        const route = /^\/api\/gateway\/sessions\/([^/]+)\/route$/.exec(request.url ?? '');
        if (request.method === 'GET' && route) {
          const sessionId = decodeURIComponent(route[1] ?? '');
          asked.routes.push(sessionId);
          const found = routes.get(sessionId);
          if (found === undefined) json(404, { error: 'not_found' });
          else json(200, { hostUrl: found.hostUrl, headers: found.headers });
          return;
        }
        if (request.method === 'POST' && request.url === '/api/gateway/sockets/check') {
          const { sockets } = JSON.parse(body) as { sockets: SocketCheck[] };
          asked.checks.push(sockets);
          json(200, { sockets: sockets.map((each) => ({ ...each, keep: api.keep(each) })) });
          return;
        }
        json(404, { error: 'not_found' });
      });
    });

  let server = make();
  await new Promise<void>((listening) => server.listen(0, '127.0.0.1', listening));
  const { port } = server.address() as AddressInfo;
  Object.assign(api, {
    apiUrl: `http://127.0.0.1:${port}`,
    stop: () =>
      new Promise<void>((closed) => {
        server.close(() => closed());
        server.closeAllConnections();
      }),
    start: async () => {
      server = make();
      await new Promise<void>((listening) => server.listen(port, '127.0.0.1', listening));
    },
  });
  return api;
}
