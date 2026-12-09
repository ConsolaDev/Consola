import { createServer } from 'node:http';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { memoryLog } from '@consola/logging/testing';
import type { ZodType } from 'zod';
import { systemClock } from './company/adapters/clock/systemClock.js';
import { systemWaits } from './company/adapters/clock/systemWaits.js';
import {
  RELAY_CALLS_PATH,
  RELAY_RESOLVE_PATH,
  postRelayCalls,
  postRelayResolve,
} from './company/adapters/http/relayContract.js';
import { randomIds } from './company/adapters/persistence/cloudSessions.js';
import { createConnectionStore } from './company/adapters/persistence/connections.js';
import { mcpCalls } from './company/adapters/persistence/connectionTables.js';
import { createRelayTokenStore } from './company/adapters/persistence/relayTokenStore.js';
import { createDrizzleStores } from './company/adapters/persistence/stores.js';
import { RELAY_PROBE_PATH } from './company/adapters/relay/relayProbe.js';
import { createRelayTokens } from './company/adapters/relay/relayTokens.js';
import { createBoundSealer } from './company/adapters/sealing/secretSealer.js';
import { createMcpCredentials } from './company/application/mcpCredentials.js';
import { createRelayRuns } from './company/application/relayRuns.js';
import type { CloudSession } from './company/domain/cloudSession.js';
import type { ROUTES } from './compose.js';
import { startApi } from './testing/harness.js';
import type { Harness, Member } from './testing/harness.js';

// The relay's routes on the app as `main.ts` composes it (`startApi`, through `composeApi`), with
// the relay's internal door stood in for by a `node:http` server on loopback, so a connection is
// checked as it is saved: what a run token reaches, what a refused request is answered, and the
// calls the relay reports. A run's token is minted as a run's start mints it.

// Stand-ins, never real credentials.
const SECRETS_KEY = 'c3Byb2NrZXQtY29ubmVjdGlvbi1zZWNyZXRzLWtleSE=';
const RELAY_SECRET = 'sprocket-relay-secret-0123456789abcdef';
const API_KEY = 'sprocket-tracker-key-7f3a91c2';
const SERVER_URL = 'https://mcp.tracker.example/mcp';
const CHECKED_HASH = 'a'.repeat(64);
const LIVE_HASH = 'b'.repeat(64);

type ContractRoute = (typeof ROUTES)[number];
type DeclaredAnswer = { content?: Record<string, { schema: ZodType }> };

/** The body of `response`, read with the schema `route` declares for its status. */
async function answerOf(route: ContractRoute, response: Response): Promise<unknown> {
  const declared = (route.responses as Record<number, DeclaredAnswer>)[response.status];
  expect(declared, `${route.method} ${route.path} declares ${response.status}`).toBeDefined();
  const schema = declared?.content?.['application/json']?.schema;
  if (!schema) {
    expect(await response.text()).toBe('');
    return undefined;
  }
  return schema.parse(await response.json());
}

/** Every line the app logged, at any level, from when it is called. */
function captureLogs(): () => string {
  const spies = (['log', 'error', 'warn', 'info', 'debug'] as const).map((level) =>
    vi.spyOn(console, level).mockImplementation(() => {}),
  );
  // What the app logs from now on, and all a harness started after this logs.
  const from = harness;
  const fresh = harness.logged.since();
  const appLogged = () => fresh.text() + (harness === from ? '' : harness.logged.text());
  return () =>
    [appLogged(), ...spies.flatMap((spy) => spy.mock.calls.flat().map(String))].join('\n');
}

let harness: Harness;
let relay: Server;
/** What the stand-in's internal door was asked. */
let probed: Array<{ authorization: string | undefined; body: unknown }>;

beforeEach(async () => {
  probed = [];
  relay = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on('data', (chunk: Buffer) => chunks.push(chunk));
    request.on('end', () => {
      if (request.method !== 'POST' || request.url !== RELAY_PROBE_PATH) {
        response.writeHead(404).end();
        return;
      }
      probed.push({
        authorization: request.headers.authorization,
        body: JSON.parse(Buffer.concat(chunks).toString('utf8')),
      });
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end(
        JSON.stringify({
          kind: 'tools',
          tools: [
            { name: 'list_issues', inputSchema: { type: 'object' }, readOnly: true },
            { name: 'save_comment', inputSchema: { type: 'object' }, readOnly: false },
          ],
          toolsHash: CHECKED_HASH,
        }),
      );
    });
  });
  await new Promise<void>((resolve) => relay.listen(0, '127.0.0.1', resolve));
  const { port } = relay.address() as AddressInfo;
  harness = await startApi({
    environment: {
      CONNECTION_SECRETS_KEY: SECRETS_KEY,
      RELAY_SECRET,
      RELAY_URL: 'http://127.0.0.1:3300',
      LOCAL_SANDBOXES: 'true',
      RELAY_INTERNAL_URL: `http://127.0.0.1:${port}`,
    },
  });
});

afterEach(async () => {
  vi.restoreAllMocks();
  await harness.close();
  relay.closeAllConnections();
  await new Promise<void>((resolve) => relay.close(() => resolve()));
});

type Running = {
  owner: Member;
  factoryId: string;
  connectionId: string;
  sessionId: string;
  token: string;
};

const session = (id: string, workspaceId: string): CloudSession => ({
  id,
  workspaceId,
  personId: null,
  repository: 'sprocket/catalog-portal',
  harness: 'claude',
  status: 'running',
  title: null,
  hostUrl: null,
  error: null,
  errorCode: null,
  runnerId: 'runner-1',
  createdAt: Math.floor(Date.now() / 1000),
  endedAt: null,
  origin: null,
  agentRun: null,
});

/**
 * An owner's workspace with a factory, a workspace connection `tracker` granted to it with
 * `write` (checked through the stand-in as it is saved), a running session of the factory, and the
 * run's token, minted for `tracker` with two tools.
 */
async function aRunningRun(): Promise<Running> {
  const owner = await harness.member('owner');
  const teams = await harness.app.request('/api/teams', { headers: owner.headers });
  const { teams: list } = (await teams.json()) as { teams: Array<{ id: string; first: boolean }> };
  const made = await harness.app.request('/api/factories', {
    method: 'POST',
    headers: owner.headers,
    body: JSON.stringify({ name: 'Support desk', teamId: list.find((t) => t.first)?.id }),
  });
  expect(made.status).toBe(201);
  const { id: factoryId } = (await made.json()) as { id: string };
  const added = await harness.app.request('/api/mcp-connections', {
    method: 'POST',
    headers: owner.headers,
    body: JSON.stringify({
      name: 'tracker',
      displayName: 'Tracker',
      url: SERVER_URL,
      apiKey: API_KEY,
      grants: [{ factoryId, access: 'write' }],
    }),
  });
  expect(added.status).toBe(201);
  const connection = (await added.json()) as { connectionId: string; health: string };
  expect(connection.health).toBe('ok');

  const sessionId = 'session-sprocket-1';
  const company = createDrizzleStores(harness.db.company);
  await company.cloudSessions.insert(session(sessionId, owner.workspaceId));
  const runs = createRelayRuns({
    store: createConnectionStore(harness.db.company),
    tokens: createRelayTokenStore(harness.db.company),
    tokenMaker: createRelayTokens(RELAY_SECRET),
    sessions: company.cloudSessions,
    // Only `mint` is used here: what a call carries is the composed app's to work out.
    credentials: createMcpCredentials({
      store: createConnectionStore(harness.db.company),
      sealer: createBoundSealer(SECRETS_KEY),
      relay: null,
      configured: [],
      clock: systemClock,
      ids: randomIds,
      waits: systemWaits,
      log: memoryLog().log,
    }),
    clock: systemClock,
    ids: randomIds,
    log: memoryLog().log,
  });
  const [minted] = await runs.mint({
    workspaceId: owner.workspaceId,
    sessionId,
    factoryId,
    agents: [
      {
        agent: 'orchestrator',
        servers: [
          {
            name: 'tracker',
            connectionId: connection.connectionId,
            tools: ['list_issues', 'save_comment'],
            bare: false,
          },
        ],
      },
    ],
  });
  const token = minted?.token ?? '';
  return { owner, factoryId, connectionId: connection.connectionId, sessionId, token };
}

const asRelay = (secret = RELAY_SECRET) => ({ authorization: `Bearer ${secret}` });

const post = (path: string, body: unknown, headers: Record<string, string> = asRelay()) =>
  harness.app.request(path, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  });

const resolve = (token: string, server = 'tracker') => post(RELAY_RESOLVE_PATH, { token, server });

describe("the relay's resolve", () => {
  it("resolves a running run's server with its credential and tools", async () => {
    const logs = captureLogs();
    const run = await aRunningRun();
    // The connection was checked through the relay's internal door, with its secret and the key.
    expect(probed).toEqual([
      {
        authorization: `Bearer ${RELAY_SECRET}`,
        body: { url: SERVER_URL, headers: { authorization: `Bearer ${API_KEY}` } },
      },
    ]);
    const listed = await harness.app.request('/api/mcp-connections', {
      headers: run.owner.headers,
    });
    expect(await listed.json()).toMatchObject({ relayConfigured: true });

    const before = Date.now();
    const answer = await resolve(run.token);
    expect(answer.status).toBe(200);
    expect(answer.headers.get('cache-control')).toBe('no-store');
    const body = (await answerOf(postRelayResolve, answer)) as { until: string };
    expect(body).toEqual({
      sessionId: run.sessionId,
      workspaceId: run.owner.workspaceId,
      factoryId: run.factoryId,
      connectionId: run.connectionId,
      url: SERVER_URL,
      headers: { authorization: `Bearer ${API_KEY}` },
      tools: ['list_issues', 'save_comment'],
      auth: 'api_key',
      until: expect.any(String),
    });
    const until = Date.parse(body.until);
    expect(until).toBeGreaterThan(before + 55_000);
    expect(until).toBeLessThanOrEqual(Date.now() + 61_000);

    const logged = logs();
    for (const secret of [API_KEY, run.token, RELAY_SECRET]) expect(logged).not.toContain(secret);
  });

  it('answers 410 once the session stopped', async () => {
    const run = await aRunningRun();
    const { cloudSessions } = createDrizzleStores(harness.db.company);
    await cloudSessions.update(run.sessionId, 'running', {
      status: 'stopped',
      endedAt: Math.floor(Date.now() / 1000),
    });
    const answer = await resolve(run.token);
    expect(answer.status).toBe(410);
    expect(answer.headers.get('cache-control')).toBe('no-store');
    expect(await answerOf(postRelayResolve, answer)).toEqual({
      error: 'ended',
      workspaceId: run.owner.workspaceId,
      sessionId: run.sessionId,
    });
  });

  it('answers 404 for a server the run does not have, and a token the app did not make', async () => {
    const run = await aRunningRun();
    for (const answer of [await resolve(run.token, 'sentry'), await resolve('made-up-token')]) {
      expect(answer.status).toBe(404);
      expect(await answerOf(postRelayResolve, answer)).toEqual({ error: 'not_found' });
    }
  });

  it('answers 404 once the grant is removed', async () => {
    const run = await aRunningRun();
    expect((await resolve(run.token)).status).toBe(200);
    const removed = await harness.app.request(`/api/mcp-connections/${run.connectionId}/grants`, {
      method: 'PUT',
      headers: run.owner.headers,
      body: JSON.stringify({ grants: [] }),
    });
    expect(removed.status).toBe(200);
    const answer = await resolve(run.token);
    expect(answer.status).toBe(404);
    expect(await answerOf(postRelayResolve, answer)).toEqual({ error: 'not_found' });
  });

  it('answers 404 for a removed connection', async () => {
    const run = await aRunningRun();
    const removed = await harness.app.request(`/api/mcp-connections/${run.connectionId}`, {
      method: 'DELETE',
      headers: run.owner.headers,
    });
    expect(removed.status).toBe(204);
    const answer = await resolve(run.token);
    expect(answer.status).toBe(404);
    expect(await answerOf(postRelayResolve, answer)).toEqual({ error: 'not_found' });
  });
});

describe("the relay's routes", () => {
  it("refuse a request without the relay's secret, in constant time, before its body", async () => {
    const logs = captureLogs();
    const run = await aRunningRun();
    const cookie = run.owner.headers.get('cookie') ?? '';
    const routes = [
      [postRelayResolve, RELAY_RESOLVE_PATH, { token: run.token, server: 'tracker' }],
      [postRelayCalls, RELAY_CALLS_PATH, { calls: [] }],
    ] as const;
    for (const [route, path, body] of routes) {
      for (const headers of [
        {} as Record<string, string>,
        { cookie },
        asRelay('sprocket-another-secret-0123456789abcdef'),
        { authorization: `Basic ${RELAY_SECRET}` },
        { authorization: RELAY_SECRET },
      ]) {
        const refused = await post(path, body, headers);
        expect(refused.status).toBe(401);
        expect(refused.headers.get('cache-control')).toBe('no-store');
        expect(refused.headers.get('www-authenticate')).toBe('Bearer');
        expect(await answerOf(route, refused)).toEqual({ error: 'relay_refused' });
      }
      // The secret comes before the body is read: a body too large is refused for the secret.
      const large = await post(path, 'x'.repeat(2 * 1024 * 1024), {});
      expect(large.status).toBe(401);
      const tooLarge = await post(path, `"${'x'.repeat(2 * 1024 * 1024)}"`);
      expect(tooLarge.status).toBe(413);
      expect(await answerOf(route, tooLarge)).toEqual({ error: 'too_large' });
    }
    expect(logs()).not.toContain(RELAY_SECRET);
  });

  it('refuse a body of another shape', async () => {
    const run = await aRunningRun();
    const call = {
      workspaceId: run.owner.workspaceId,
      sessionId: run.sessionId,
      connectionId: run.connectionId,
      server: 'tracker',
      tool: 'list_issues',
      startedAt: new Date().toISOString(),
      durationMs: 1,
      outcome: 'ok',
      refusal: null,
      responseBytes: 1,
      liveHash: null,
    };
    for (const [route, path, body] of [
      [postRelayResolve, RELAY_RESOLVE_PATH, { token: run.token }],
      [postRelayCalls, RELAY_CALLS_PATH, { calls: [{ ...call, outcome: 'exploded' }] }],
      [postRelayCalls, RELAY_CALLS_PATH, { calls: Array.from({ length: 501 }, () => call) }],
      [postRelayResolve, RELAY_RESOLVE_PATH, { token: run.token, server: 'tracker', more: 1 }],
      [postRelayCalls, RELAY_CALLS_PATH, { calls: [], more: 1 }],
      [
        postRelayCalls,
        RELAY_CALLS_PATH,
        { calls: [{ ...call, startedAt: '2019-01-01T00:00:00.000Z' }] },
      ],
      [postRelayCalls, RELAY_CALLS_PATH, { calls: [{ ...call, arguments: { query: 'x' } }] }],
    ] as const) {
      const answer = await post(path, body);
      expect(answer.status).toBe(400);
      expect(answer.headers.get('cache-control')).toBe('no-store');
      expect(await answerOf(route, answer)).toEqual({ error: 'invalid_request' });
    }
  });
});

it('answers a body that is no JSON with 415 and no-store, as the contract declares', async () => {
  const answer = await harness.app.request(RELAY_CALLS_PATH, {
    method: 'POST',
    headers: { 'content-type': 'text/plain', ...asRelay() },
    body: 'calls',
  });
  expect(answer.status).toBe(415);
  expect(answer.headers.get('cache-control')).toBe('no-store');
  expect(await answerOf(postRelayCalls, answer)).toEqual({ error: 'unsupported_media_type' });
});

describe("the relay's calls", () => {
  it('records the calls and notes a changed live tool list', async () => {
    const run = await aRunningRun();
    // A call counts for the live list only when it started after the Check that saved the connection.
    const started = Date.now() + 1000;
    const at = (offsetMs: number) => new Date(started + offsetMs).toISOString();
    const call = (overrides: Record<string, unknown>) => ({
      workspaceId: run.owner.workspaceId,
      sessionId: run.sessionId,
      connectionId: run.connectionId,
      server: 'tracker',
      tool: 'list_issues',
      startedAt: at(0),
      durationMs: 120,
      outcome: 'ok',
      refusal: null,
      responseBytes: 2048,
      liveHash: null,
      ...overrides,
    });
    const reported = await post(RELAY_CALLS_PATH, {
      calls: [
        // A list's report: the one that carries the hash of what it read.
        call({ tool: null, liveHash: LIVE_HASH }),
        call({
          tool: 'delete_issue',
          outcome: 'refused',
          refusal: 'not_granted',
          responseBytes: 0,
          startedAt: at(1000),
        }),
      ],
    });
    expect(reported.status).toBe(204);
    expect(reported.headers.get('cache-control')).toBe('no-store');
    expect(await answerOf(postRelayCalls, reported)).toBeUndefined();

    const rows = await harness.db.company.select().from(mcpCalls).orderBy(mcpCalls.startedAt);
    expect(rows.map((r) => [r.factoryId, r.sessionId, r.tool, r.outcome, r.refusal])).toEqual([
      [run.factoryId, run.sessionId, null, 'ok', null],
      [run.factoryId, run.sessionId, 'delete_issue', 'refused', 'not_granted'],
    ]);
    const listed = await harness.app.request('/api/mcp-connections', {
      headers: run.owner.headers,
    });
    const { connections } = (await listed.json()) as {
      connections: Array<{ tools: { changed: boolean } | null }>;
    };
    expect(connections.map((c) => c.tools?.changed)).toEqual([true]);
  });
});
