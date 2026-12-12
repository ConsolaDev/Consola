import { createServer } from 'node:http';
import type { IncomingMessage, Server, ServerResponse } from 'node:http';

/**
 * A stand-in for the API's relay routes (`apps/cloud-api`, "The relay"), for the tests alone, on
 * loopback: `POST /api/relay/resolve` answers what each run's token reaches as the test sets it,
 * and `POST /api/relay/calls` records the calls, holding them to the API's reader
 * (`readRelayCalls`): exactly the fields of a call, a start as `toISOString` writes it, whole
 * counts. Both refuse anything without the relay's secret, as the API does.
 */

/** The relay's secret, as the API and the relay share it: a stand-in. */
export const RELAY_SECRET = 'sprocket-relay-secret-0123456789abcdefghij';

/** What a token reaches on one server: the API's answer, less `until`, which it sets itself. */
export type FakeReach = {
  sessionId: string;
  workspaceId: string;
  factoryId: string;
  connectionId: string;
  url: string;
  headers: Record<string, string>;
  tools: string[];
};

/** A run, as the API holds its token: its servers, and whether it ended. */
export type FakeRun = { servers: Map<string, FakeReach>; ended: boolean };

/** A cloud session's model/git credentials, as the API resolves them for the session proxy. */
export type FakeSession = {
  sessionId: string;
  workspaceId: string;
  ended: boolean;
  model?: { harness: 'claude' | 'codex'; apiKey: string };
  git?: { repository: string; token: string; expiresInMs?: number };
};

/** A call as the API's reader takes it. */
export type FakeCall = {
  workspaceId: string;
  sessionId: string;
  connectionId: string;
  server: string;
  tool: string | null;
  startedAt: string;
  durationMs: number;
  outcome: string;
  refusal: string | null;
  responseBytes: number;
  liveHash: string | null;
};

export type FakeApi = {
  readonly apiUrl: string;
  /** Each run, by its token. */
  readonly runs: Map<string, FakeRun>;
  /** Each cloud session for `/api/relay/session/resolve`, by its token. */
  readonly sessions: Map<string, FakeSession>;
  /** The resolves asked, and the calls recorded, in order. */
  readonly asked: Array<{ token: string; server: string }>;
  readonly sessionAsked: Array<{ token: string; target: 'model' | 'git' }>;
  readonly calls: FakeCall[];
  /** How many requests came without the secret. */
  refusedSecrets: number;
  /** Answers every request with this status (and an empty JSON object), when set. */
  failWith: number | undefined;
  /** Answers resolves with this body as it is, when set. */
  resolveBody: string | undefined;
  /** Answers session resolves with this body as it is, when set. */
  sessionResolveBody: string | undefined;
  /** Answers each resolve this many milliseconds late, when set: an API under load. */
  resolveDelayMs: number | undefined;
  close(): Promise<void>;
};

const CALL_FIELDS = [
  'workspaceId',
  'sessionId',
  'connectionId',
  'server',
  'tool',
  'startedAt',
  'durationMs',
  'outcome',
  'refusal',
  'responseBytes',
  'liveHash',
] as const;
const START = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
const OUTCOMES = new Set([
  'ok',
  'tool_error',
  'refused',
  'upstream_unreachable',
  'timeout',
  'too_large',
]);

const isRecord = (value: unknown): value is object =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const isCount = (value: unknown): boolean =>
  typeof value === 'number' && Number.isInteger(value) && value >= 0;

/** A call as the API's `readRelayCalls` reads one, or null. */
function readCall(value: unknown): FakeCall | null {
  if (!isRecord(value)) return null;
  const keys = Object.keys(value);
  if (keys.length !== CALL_FIELDS.length || !CALL_FIELDS.every((name) => keys.includes(name))) {
    return null;
  }
  if (
    !(
      'startedAt' in value &&
      'tool' in value &&
      'refusal' in value &&
      'liveHash' in value &&
      'outcome' in value &&
      'server' in value &&
      'durationMs' in value &&
      'responseBytes' in value
    )
  ) {
    return null;
  }
  const { startedAt, tool, refusal, liveHash, outcome, server } = value;
  if (typeof startedAt !== 'string' || !START.test(startedAt)) return null;
  if (new Date(Date.parse(startedAt)).toISOString() !== startedAt) return null;
  if (!isCount(value.durationMs) || !isCount(value.responseBytes)) return null;
  if (tool !== null && (typeof tool !== 'string' || tool === '' || tool.length > 128)) return null;
  if (
    refusal !== null &&
    (typeof refusal !== 'string' || !/^[a-z][a-z0-9_]{0,63}$/.test(refusal))
  ) {
    return null;
  }
  if (liveHash !== null && (typeof liveHash !== 'string' || !/^[0-9a-f]{64}$/.test(liveHash))) {
    return null;
  }
  if (typeof outcome !== 'string' || !OUTCOMES.has(outcome)) return null;
  if (typeof server !== 'string' || !/^[a-z][a-z0-9-]{0,63}$/.test(server)) return null;
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- every field was read above
  return value as FakeCall;
}

function readText(request: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    request.on('data', (chunk: Buffer) => chunks.push(chunk));
    request.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    request.on('error', reject);
  });
}

const json = (response: ServerResponse, status: number, value: unknown): void => {
  response.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' });
  response.end(JSON.stringify(value));
};

/**
 * Starts the fake API on `127.0.0.1`, on a port of its own. `now` is its clock, for the `until`
 * it answers (a minute from now): a test that moves the relay's clock moves the API's with it.
 */
export async function startFakeApi(options: { now?: () => number } = {}): Promise<FakeApi> {
  const now = options.now ?? (() => Date.now());
  const runs = new Map<string, FakeRun>();
  const sessions = new Map<string, FakeSession>();
  const api: FakeApi = {
    apiUrl: '',
    runs,
    sessions,
    asked: [],
    sessionAsked: [],
    calls: [],
    refusedSecrets: 0,
    failWith: undefined,
    resolveBody: undefined,
    sessionResolveBody: undefined,
    resolveDelayMs: undefined,
    close: async () => undefined,
  };

  const handle = async (request: IncomingMessage, response: ServerResponse): Promise<void> => {
    if (request.headers.authorization !== `Bearer ${RELAY_SECRET}`) {
      api.refusedSecrets += 1;
      response.setHeader('www-authenticate', 'Bearer');
      json(response, 401, { error: 'relay_refused' });
      return;
    }
    const text = await readText(request);
    if (api.failWith !== undefined) {
      json(response, api.failWith, {});
      return;
    }
    if (request.headers['content-type'] !== 'application/json') {
      json(response, 415, { error: 'unsupported_media_type' });
      return;
    }
    let body: unknown;
    try {
      body = JSON.parse(text);
    } catch {
      json(response, 400, { error: 'invalid_request' });
      return;
    }
    if (request.method === 'POST' && request.url === '/api/relay/resolve') {
      if (
        !isRecord(body) ||
        Object.keys(body).length !== 2 ||
        !('token' in body && 'server' in body) ||
        typeof body.token !== 'string' ||
        typeof body.server !== 'string'
      ) {
        json(response, 400, { error: 'invalid_request' });
        return;
      }
      api.asked.push({ token: body.token, server: body.server });
      if (api.resolveDelayMs !== undefined) {
        await new Promise((later) => setTimeout(later, api.resolveDelayMs));
      }
      if (api.resolveBody !== undefined) {
        response.writeHead(200, { 'content-type': 'application/json' }).end(api.resolveBody);
        return;
      }
      const run = runs.get(body.token);
      if (run?.ended === true) {
        json(response, 410, { error: 'ended' });
        return;
      }
      const reach = run?.servers.get(body.server);
      if (reach === undefined) {
        json(response, 404, { error: 'not_found' });
        return;
      }
      json(response, 200, { ...reach, until: new Date(now() + 60_000).toISOString() });
      return;
    }
    if (request.method === 'POST' && request.url === '/api/relay/session/resolve') {
      if (
        !isRecord(body) ||
        Object.keys(body).length !== 2 ||
        !('token' in body && 'target' in body) ||
        typeof body.token !== 'string' ||
        (body.target !== 'model' && body.target !== 'git')
      ) {
        json(response, 400, { error: 'invalid_request' });
        return;
      }
      api.sessionAsked.push({ token: body.token, target: body.target });
      if (api.resolveDelayMs !== undefined) {
        await new Promise((later) => setTimeout(later, api.resolveDelayMs));
      }
      if (api.sessionResolveBody !== undefined) {
        response.writeHead(200, { 'content-type': 'application/json' }).end(api.sessionResolveBody);
        return;
      }
      const session = sessions.get(body.token);
      if (session === undefined) {
        json(response, 404, { error: 'not_found' });
        return;
      }
      if (session.ended) {
        json(response, 410, { error: 'ended' });
        return;
      }
      if (body.target === 'model') {
        if (session.model === undefined) {
          json(response, 404, { error: 'not_found' });
          return;
        }
        json(response, 200, {
          target: 'model',
          sessionId: session.sessionId,
          workspaceId: session.workspaceId,
          harness: session.model.harness,
          apiKey: session.model.apiKey,
          until: new Date(now() + 60_000).toISOString(),
        });
        return;
      }
      if (session.git === undefined) {
        json(response, 404, { error: 'not_found' });
        return;
      }
      const expiresAtMs = now() + (session.git.expiresInMs ?? 60 * 60 * 1000);
      const untilMs = Math.min(now() + 60_000, expiresAtMs - 60_000);
      json(response, 200, {
        target: 'git',
        sessionId: session.sessionId,
        workspaceId: session.workspaceId,
        repository: session.git.repository,
        token: session.git.token,
        expiresAt: new Date(expiresAtMs).toISOString(),
        until: new Date(Math.max(now(), untilMs)).toISOString(),
      });
      return;
    }
    if (request.method === 'POST' && request.url === '/api/relay/calls') {
      if (
        !isRecord(body) ||
        Object.keys(body).length !== 1 ||
        !('calls' in body) ||
        !Array.isArray(body.calls)
      ) {
        json(response, 400, { error: 'invalid_request' });
        return;
      }
      const read: FakeCall[] = [];
      for (const each of body.calls as unknown[]) {
        const call = readCall(each);
        if (call === null) {
          json(response, 400, { error: 'invalid_request' });
          return;
        }
        read.push(call);
      }
      api.calls.push(...read);
      response.writeHead(204, { 'cache-control': 'no-store' }).end();
      return;
    }
    json(response, 404, { error: 'not_found' });
  };

  const server: Server = createServer((request, response) => {
    handle(request, response).catch(() => {
      if (!response.headersSent) response.writeHead(500);
      response.end();
    });
  });
  await new Promise<void>((listening) => server.listen(0, '127.0.0.1', listening));
  const address = server.address();
  if (address === null || typeof address === 'string') throw new Error('The fake API has no port.');
  Object.assign(api, {
    apiUrl: `http://127.0.0.1:${address.port}`,
    close: async () => {
      server.closeAllConnections();
      await new Promise<void>((closed) => server.close(() => closed()));
    },
  });
  return api;
}
