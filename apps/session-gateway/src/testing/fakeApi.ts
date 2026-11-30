// A stand-in for the API's gateway routes (`apps/cloud-api`, "The session gateway"), for the
// tests alone: a route per session the test says runs, and a check of sockets the test decides.
// It can stop and start again on the same port, as an API deploy does.

import { createServer } from 'node:http';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { ConversationRecordAppDocument } from '@consola/runner-protocol';
import type { HostRoute, LinkRoute, SocketCheck } from '../application/ports.js';

/** A saved app document, as the API answers it: its entry and its text. */
export type FakeAppDocument = ConversationRecordAppDocument & { readonly text: string };

/** A link's route asked for a person. */
export type LinkCheck = {
  readonly sessionId: string;
  readonly port: number;
  readonly personId: string;
};

/** The gateway's secret, as the API and the gateway share it: a stand-in. */
export const GATEWAY_SECRET = 'sprocket-gateway-secret-0123456789abcdef';

export type FakeApi = {
  readonly apiUrl: string;
  /** Where each running session's host is; any other id is 404. */
  readonly routes: Map<string, HostRoute>;
  /** Whether a socket may stay open: true unless the test says otherwise. */
  keep: (check: SocketCheck) => boolean;
  /** Each ended session's saved app documents, by session and attachment id; others are 404. */
  readonly documents: Map<string, Map<string, FakeAppDocument>>;
  /** Whether a person may see a session's documents: true unless the test says otherwise. */
  sees: (check: SocketCheck) => boolean;
  /** Each sandbox link's route, by `<session id>:<port>` (42.49); others are 404. */
  readonly links: Map<string, LinkRoute>;
  /** Whether a person may open a link: true unless the test says otherwise. */
  opens: (check: LinkCheck) => boolean;
  /** Answers every link's route with this status instead, when set (a 503, say). */
  linkStatus: number | null;
  /** How many route lookups and checks it answered, and every check's sockets. */
  readonly asked: {
    routes: string[];
    checks: SocketCheck[][];
    documents: Array<SocketCheck & { attachmentId: string }>;
    links: LinkCheck[];
    refusedSecrets: number;
  };
  /** Stops answering: the port refuses connections, as an API mid-deploy. */
  stop(): Promise<void>;
  /** Answers again, on the same port. */
  start(): Promise<void>;
};

export async function startFakeApi(): Promise<FakeApi> {
  const routes = new Map<string, HostRoute>();
  const documents = new Map<string, Map<string, FakeAppDocument>>();
  const links = new Map<string, LinkRoute>();
  const asked: FakeApi['asked'] = {
    routes: [],
    checks: [],
    documents: [],
    links: [],
    refusedSecrets: 0,
  };
  const api: FakeApi = {
    apiUrl: '',
    routes,
    keep: () => true,
    documents,
    sees: () => true,
    links,
    opens: () => true,
    linkStatus: null,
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
        const url = new URL(request.url ?? '/', 'http://api');
        const document = /^\/api\/gateway\/sessions\/([^/]+)\/app-documents\/([^/]+)$/.exec(
          url.pathname,
        );
        if (request.method === 'GET' && document) {
          const sessionId = decodeURIComponent(document[1] ?? '');
          const attachmentId = decodeURIComponent(document[2] ?? '');
          const personId = url.searchParams.get('personId') ?? '';
          asked.documents.push({ sessionId, attachmentId, personId });
          if (personId === '') {
            json(400, { error: 'invalid_request' });
            return;
          }
          const found = documents.get(sessionId)?.get(attachmentId);
          if (found === undefined || !api.sees({ sessionId, personId })) {
            json(404, { error: 'not_found' });
          } else {
            json(200, found);
          }
          return;
        }
        const link = /^\/api\/gateway\/sessions\/([^/]+)\/links\/([^/]+)$/.exec(url.pathname);
        if (request.method === 'GET' && link) {
          const sessionId = decodeURIComponent(link[1] ?? '');
          const port = Number(link[2]);
          const personId = url.searchParams.get('personId') ?? '';
          asked.links.push({ sessionId, port, personId });
          if (api.linkStatus !== null) {
            json(api.linkStatus, { error: 'unavailable' });
            return;
          }
          if (personId === '') {
            json(400, { error: 'invalid_request' });
            return;
          }
          const found = links.get(`${sessionId}:${port}`);
          if (found === undefined || !api.opens({ sessionId, port, personId })) {
            json(404, { error: 'not_found' });
          } else {
            json(200, { url: found.url, headers: found.headers });
          }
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
