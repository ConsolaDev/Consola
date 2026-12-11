import { createServer } from 'node:http';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { memoryLog } from '@consola/logging/testing';
import type { ZodType } from 'zod';
import { systemClock } from './company/adapters/clock/systemClock.js';
import {
  RELAY_CALLS_PATH,
  RELAY_RESOLVE_PATH,
  RELAY_SESSION_RESOLVE_PATH,
  postRelayCalls,
  postRelayResolve,
  postRelaySessionResolve,
} from './company/adapters/http/relayContract.js';
import { randomIds } from './company/adapters/persistence/cloudSessions.js';
import { createConnectionStore } from './company/adapters/persistence/connections.js';
import { mcpCalls, relayTokens } from './company/adapters/persistence/connectionTables.js';
import { createGitHubStores } from './company/adapters/persistence/gitHubStores.js';
import { createRelayTokenStore } from './company/adapters/persistence/relayTokenStore.js';
import { createDrizzleStores } from './company/adapters/persistence/stores.js';
import { runnerLeases } from './company/adapters/persistence/tables.js';
import { RELAY_PROBE_PATH } from './company/adapters/relay/relayProbe.js';
import { createRelayTokens } from './company/adapters/relay/relayTokens.js';
import { createBoundSealer } from './company/adapters/sealing/secretSealer.js';
import { createRelayRuns } from './company/application/relayRuns.js';
import type { CloudSession } from './company/domain/cloudSession.js';
import { RELAY_TOKEN_MAX_AGE_SECONDS } from './company/domain/relay.js';
import type { ROUTES } from './compose.js';
import { startApi } from './testing/harness.js';
import type { Harness, Member } from './testing/harness.js';
import {
  MODEL_KEY,
  REPOSITORY,
  TOKEN_PREFIX,
  readyWorkspace,
  startStandInGitHub,
} from './testing/standInGitHub.js';

// The relay's routes on the app as `main.ts` composes it (`startApi`, through `composeApi`), with
// the relay's internal door stood in for by a `node:http` server on loopback, so a connection is
// checked as it is saved: what a run token reaches, what a refused request is answered, and the
// calls the relay reports. A run's token is minted as step 7 will at a run's start.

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
    body: JSON.stringify({
      name: 'Support desk',
      alias: 'support-desk',
      teamId: list.find((t) => t.first)?.id,
    }),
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
    sealer: createBoundSealer(SECRETS_KEY),
    clock: systemClock,
    ids: randomIds,
    log: memoryLog().log,
  });
  const { token } = await runs.mint({
    workspaceId: owner.workspaceId,
    sessionId,
    factoryId,
    servers: [
      {
        name: 'tracker',
        connectionId: connection.connectionId,
        tools: ['list_issues', 'save_comment'],
        bare: false,
      },
    ],
  });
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
    expect(await answerOf(postRelayResolve, answer)).toEqual({ error: 'ended' });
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
      [postRelaySessionResolve, RELAY_SESSION_RESOLVE_PATH, { token: run.token, target: 'model' }],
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
      [postRelaySessionResolve, RELAY_SESSION_RESOLVE_PATH, { token: run.token }],
      [postRelaySessionResolve, RELAY_SESSION_RESOLVE_PATH, { token: run.token, target: 'mcp' }],
      [
        postRelaySessionResolve,
        RELAY_SESSION_RESOLVE_PATH,
        { token: run.token, target: 'model', more: 1 },
      ],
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
  for (const [route, path] of [
    [postRelayCalls, RELAY_CALLS_PATH],
    [postRelaySessionResolve, RELAY_SESSION_RESOLVE_PATH],
  ] as const) {
    const answer = await harness.app.request(path, {
      method: 'POST',
      headers: { 'content-type': 'text/plain', ...asRelay() },
      body: 'calls',
    });
    expect(answer.status).toBe(415);
    expect(answer.headers.get('cache-control')).toBe('no-store');
    expect(await answerOf(route, answer)).toEqual({ error: 'unsupported_media_type' });
  }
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

describe("the relay's session resolve", () => {
  const CODEX_KEY = 'sk-proj-sprocket-codex-0123456789';
  const OTHER_SECRETS_KEY = Buffer.alloc(32, 9).toString('base64');

  async function mintFor(
    targetHarness: Harness,
    input: {
      workspaceId: string;
      sessionId: string;
      harness?: 'claude' | 'codex';
      repository?: string | null;
      status?: CloudSession['status'];
    },
  ): Promise<string> {
    const company = createDrizzleStores(targetHarness.db.company);
    await company.cloudSessions.insert({
      ...session(input.sessionId, input.workspaceId),
      harness: input.harness ?? 'claude',
      repository: input.repository === undefined ? REPOSITORY.fullName : input.repository,
      status: input.status ?? 'running',
    });
    const runs = createRelayRuns({
      store: createConnectionStore(targetHarness.db.company),
      tokens: createRelayTokenStore(targetHarness.db.company),
      tokenMaker: createRelayTokens(RELAY_SECRET),
      sessions: company.cloudSessions,
      sealer: null,
      clock: systemClock,
      ids: randomIds,
      log: memoryLog().log,
    });
    const { token } = await runs.mintSession({
      workspaceId: input.workspaceId,
      sessionId: input.sessionId,
    });
    return token;
  }

  const resolveSessionOn = (
    targetHarness: Harness,
    token: string,
    target: 'model' | 'git',
    app = targetHarness.app,
  ) =>
    app.request(RELAY_SESSION_RESOLVE_PATH, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...asRelay() },
      body: JSON.stringify({ token, target }),
    });

  it('resolves workspace model keys for claude and codex, and enforces missing, ended, expired, and unreadable states', async () => {
    const logs = captureLogs();
    const owner = await harness.member('owner');
    const claudeToken = await mintFor(harness, {
      workspaceId: owner.workspaceId,
      sessionId: 'session-claude-1',
      harness: 'claude',
    });
    const codexToken = await mintFor(harness, {
      workspaceId: owner.workspaceId,
      sessionId: 'session-codex-1',
      harness: 'codex',
    });

    // Missing model key -> 404.
    const missing = await resolveSessionOn(harness, claudeToken, 'model');
    expect(missing.status).toBe(404);
    expect(missing.headers.get('cache-control')).toBe('no-store');
    expect(await answerOf(postRelaySessionResolve, missing)).toEqual({ error: 'not_found' });

    // Set both Claude and Codex model keys.
    expect(
      (
        await harness.app.request('/api/model-keys/claude', {
          method: 'PUT',
          headers: owner.headers,
          body: JSON.stringify({ key: MODEL_KEY }),
        })
      ).status,
    ).toBe(200);
    expect(
      (
        await harness.app.request('/api/model-keys/codex', {
          method: 'PUT',
          headers: owner.headers,
          body: JSON.stringify({ key: CODEX_KEY }),
        })
      ).status,
    ).toBe(200);

    const before = Date.now();
    const claudeRes = await resolveSessionOn(harness, claudeToken, 'model');
    expect(claudeRes.status).toBe(200);
    expect(claudeRes.headers.get('cache-control')).toBe('no-store');
    const claudeBody = (await answerOf(postRelaySessionResolve, claudeRes)) as { until: string };
    expect(claudeBody).toEqual({
      target: 'model',
      sessionId: 'session-claude-1',
      workspaceId: owner.workspaceId,
      harness: 'claude',
      apiKey: MODEL_KEY,
      until: expect.any(String),
    });
    expect(Date.parse(claudeBody.until)).toBeGreaterThan(before + 55_000);
    expect(Date.parse(claudeBody.until)).toBeLessThanOrEqual(Date.now() + 61_000);

    const codexRes = await resolveSessionOn(harness, codexToken, 'model');
    expect(codexRes.status).toBe(200);
    expect(await answerOf(postRelaySessionResolve, codexRes)).toMatchObject({
      target: 'model',
      sessionId: 'session-codex-1',
      workspaceId: owner.workspaceId,
      harness: 'codex',
      apiKey: CODEX_KEY,
    });

    // Unknown token -> 404.
    const unknown = await resolveSessionOn(harness, 'token-unknown', 'model');
    expect(unknown.status).toBe(404);
    expect(await answerOf(postRelaySessionResolve, unknown)).toEqual({ error: 'not_found' });

    // Unreadable key after rotating CONNECTION_SECRETS_KEY -> 503.
    const rotated = await harness.restart({ CONNECTION_SECRETS_KEY: OTHER_SECRETS_KEY });
    const unreadable = await resolveSessionOn(harness, claudeToken, 'model', rotated.app);
    expect(unreadable.status).toBe(503);
    expect(unreadable.headers.get('cache-control')).toBe('no-store');
    expect(await answerOf(postRelaySessionResolve, unreadable)).toEqual({ error: 'unavailable' });

    // Token past 12h cap -> 410.
    await harness.db.company
      .update(relayTokens)
      .set({ createdAt: new Date(Date.now() - (RELAY_TOKEN_MAX_AGE_SECONDS + 60) * 1000) })
      .where(eq(relayTokens.sessionId, 'session-claude-1'));
    const expired = await resolveSessionOn(harness, claudeToken, 'model');
    expect(expired.status).toBe(410);
    expect(expired.headers.get('cache-control')).toBe('no-store');
    expect(await answerOf(postRelaySessionResolve, expired)).toEqual({ error: 'ended' });

    // Ended session -> 410.
    await createDrizzleStores(harness.db.company).cloudSessions.update(
      'session-codex-1',
      'running',
      { status: 'stopped', endedAt: Math.floor(Date.now() / 1000) },
    );
    const ended = await resolveSessionOn(harness, codexToken, 'model');
    expect(ended.status).toBe(410);
    expect(await answerOf(postRelaySessionResolve, ended)).toEqual({ error: 'ended' });

    const logged = logs();
    for (const secret of [MODEL_KEY, CODEX_KEY, claudeToken, codexToken, RELAY_SECRET]) {
      expect(logged).not.toContain(secret);
    }
  });

  it('resolves git tokens with DB sealed caching, single-flight coalescing, disconnect fail-closed, and zero secret leaks', async () => {
    const github = await startStandInGitHub();
    const { port } = relay.address() as AddressInfo;
    const poolHarness = await startApi({
      pool: true,
      environment: {
        ...github.environment,
        RELAY_SECRET,
        RELAY_URL: 'http://127.0.0.1:3300',
        RELAY_INTERNAL_URL: `http://127.0.0.1:${port}`,
      },
    });
    try {
      const owner = await poolHarness.member('owner');
      await readyWorkspace(poolHarness, poolHarness.app, owner, 11);

      // Session with no repository -> 404.
      const noRepoToken = await mintFor(poolHarness, {
        workspaceId: owner.workspaceId,
        sessionId: 'session-no-repo',
        repository: null,
      });
      const noRepoRes = await resolveSessionOn(poolHarness, noRepoToken, 'git');
      expect(noRepoRes.status).toBe(404);
      expect(await answerOf(postRelaySessionResolve, noRepoRes)).toEqual({ error: 'not_found' });

      // Session with repository: concurrent first resolves coalesce into ONE GitHub session mint.
      const gitToken = await mintFor(poolHarness, {
        workspaceId: owner.workspaceId,
        sessionId: 'session-git-1',
      });
      const [firstRes, secondRes, thirdRes] = await Promise.all([
        resolveSessionOn(poolHarness, gitToken, 'git'),
        resolveSessionOn(poolHarness, gitToken, 'git'),
        resolveSessionOn(poolHarness, gitToken, 'git'),
      ]);
      expect([firstRes.status, secondRes.status, thirdRes.status]).toEqual([200, 200, 200]);
      expect(firstRes.headers.get('cache-control')).toBe('no-store');
      const firstBody = (await answerOf(postRelaySessionResolve, firstRes)) as {
        target: 'git';
        token: string;
        expiresAt: string;
        until: string;
        repository: string;
      };
      expect(firstBody).toMatchObject({
        target: 'git',
        sessionId: 'session-git-1',
        workspaceId: owner.workspaceId,
        repository: REPOSITORY.fullName,
      });
      expect(firstBody.token.startsWith(TOKEN_PREFIX)).toBe(true);
      expect(github.sessionMints()).toHaveLength(1);
      expect(await answerOf(postRelaySessionResolve, secondRes)).toEqual(firstBody);
      expect(await answerOf(postRelaySessionResolve, thirdRes)).toEqual(firstBody);

      // Subsequent resolve reuses DB sealed cache with zero extra GitHub mints.
      const cachedRes = await resolveSessionOn(poolHarness, gitToken, 'git');
      expect(cachedRes.status).toBe(200);
      expect(await answerOf(postRelaySessionResolve, cachedRes)).toEqual(firstBody);
      expect(github.sessionMints()).toHaveLength(1);

      // A cached token inside GIT_TOKEN_REFRESH_SECONDS triggers an automatic fresh GitHub mint.
      github.tokenLifetimeSeconds = 10 * 60;
      const shortToken = await mintFor(poolHarness, {
        workspaceId: owner.workspaceId,
        sessionId: 'session-git-refresh',
      });
      const shortFirst = (await answerOf(
        postRelaySessionResolve,
        await resolveSessionOn(poolHarness, shortToken, 'git'),
      )) as { token: string };
      expect(github.sessionMints()).toHaveLength(2);
      const shortSecond = (await answerOf(
        postRelaySessionResolve,
        await resolveSessionOn(poolHarness, shortToken, 'git'),
      )) as { token: string };
      expect(github.sessionMints()).toHaveLength(3);
      expect(shortSecond.token).not.toBe(shortFirst.token);
      github.tokenLifetimeSeconds = 3600;

      // Queue a held lease for session-git-1 so we verify disconnect fails the session AND asks its lease to stop.
      const company = createDrizzleStores(poolHarness.db.company);
      await company.runnerLeases.queue({
        workspaceId: owner.workspaceId,
        sessionId: 'session-git-1',
        pool: 'shared',
        harness: 'claude',
        queuedAt: systemClock.nowSeconds(),
        agentRun: null,
      });
      await poolHarness.db.company
        .update(runnerLeases)
        .set({
          number: 1,
          runnerId: 'runner-1',
          expiresAt: systemClock.nowSeconds() + 90,
          renewedAt: systemClock.nowSeconds(),
        })
        .where(eq(runnerLeases.sessionId, 'session-git-1'));

      // Disconnect installation 11 -> next resolve refuses 410, fails session repository_not_offered, asks lease to stop!
      await createGitHubStores(poolHarness.db.company).installations.disconnect({
        workspaceId: owner.workspaceId,
        installationId: 11,
      });
      const disconnectedRes = await resolveSessionOn(poolHarness, gitToken, 'git');
      expect(disconnectedRes.status).toBe(410);
      expect(disconnectedRes.headers.get('cache-control')).toBe('no-store');
      expect(await answerOf(postRelaySessionResolve, disconnectedRes)).toEqual({ error: 'ended' });
      const failedSession = await company.cloudSessions.find('session-git-1');
      expect(failedSession).toMatchObject({
        status: 'failed',
        errorCode: 'repository_not_offered',
      });
      const [leaseRow] = await poolHarness.db.company
        .select({ stopAsked: runnerLeases.stopAsked })
        .from(runnerLeases)
        .where(eq(runnerLeases.sessionId, 'session-git-1'));
      expect(leaseRow?.stopAsked).toBe(true);

      // Stand-in GitHub unreachable on a fresh session -> 503 unavailable (session stays running).
      await createGitHubStores(poolHarness.db.company).installations.connect({
        installation: { id: 12, account: { id: 9012, login: 'sprocket', type: 'Organization' } },
        workspaceId: owner.workspaceId,
        connectedBy: owner.personId,
        at: new Date(),
      });
      const downToken = await mintFor(poolHarness, {
        workspaceId: owner.workspaceId,
        sessionId: 'session-git-down',
      });
      await github.close();
      const downRes = await resolveSessionOn(poolHarness, downToken, 'git');
      expect(downRes.status).toBe(503);
      expect(downRes.headers.get('cache-control')).toBe('no-store');
      expect(await answerOf(postRelaySessionResolve, downRes)).toEqual({ error: 'unavailable' });
      expect((await company.cloudSessions.find('session-git-down'))?.status).toBe('running');

      // Zero secret leakage in logs and raw relay_token rows.
      const rowsJson = JSON.stringify(await poolHarness.db.company.select().from(relayTokens));
      const logged = poolHarness.logged.text();
      for (const secret of [
        MODEL_KEY,
        RELAY_SECRET,
        gitToken,
        shortToken,
        noRepoToken,
        downToken,
        TOKEN_PREFIX,
        ...github.mints.map((m) => m.token),
      ]) {
        expect(logged).not.toContain(secret);
        expect(rowsJson).not.toContain(secret);
      }
    } finally {
      await poolHarness.close();
      await github.close();
    }
  });
});
