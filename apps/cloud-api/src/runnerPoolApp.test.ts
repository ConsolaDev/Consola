import { generateKeyPairSync } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import type { IncomingMessage, Server, ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { format } from 'node:util';
import {
  conversationRecordHead,
  readRecordAnswer,
  readRenewal,
  readRunnerWork,
  readSessionClaim,
  workQueryParams,
} from '@consola/runner-protocol';
import type { WorkQuery } from '@consola/runner-protocol';
import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ZodType } from 'zod';
import {
  RUNNER_BODY_MAX_BYTES,
  RUNNER_RECORD_BODY_MAX_BYTES,
  RUNNER_ROUTES,
} from './company/adapters/http/runner.js';
import {
  getRunnerWork,
  postRunnerClaim,
  postRunnerRecordBatch,
  postRunnerRecordSeal,
  postRunnerRelease,
  postRunnerRenew,
  postRunnerUpdate,
} from './company/adapters/http/runnerContract.js';
import { getCloudSession, postCloudSession } from './company/adapters/http/contract.js';
import { createGitHubStores } from './company/adapters/persistence/gitHubStores.js';
import { createDrizzleStores } from './company/adapters/persistence/stores.js';
import { cloudSessions, runnerLeases } from './company/adapters/persistence/tables.js';
import { SHARED_POOL } from './company/domain/runnerLease.js';
import type { ROUTES } from './compose.js';
import { POOL_RUNNER_SECRET, POOL_RUNNER_SECRET_PREVIOUS, startApi } from './testing/harness.js';
import type { Harness, Member } from './testing/harness.js';

// The shared pool's runner routes on the app as `main.ts` composes it in pool mode (`startApi`
// with `pool`, through `composeApi`): no `RUNNER_WORKSPACE_ID`, so the leased pool runs every
// start, and a runner reaches it over HTTPS alone. GitHub is stood in for by a `node:http` server
// on loopback (`GITHUB_API_URL`), so a claim mints a real session token through the app's own
// GitHub adapter. Every answer is read with the contract's schema, and the claim, the renewal, the
// work and a record's answers with the protocol's readers too, as the runner reads them.

// Stand-ins, never real credentials.
const MODEL_KEY = 'sk-ant-sprocket-model-key-0123456789';
const INSTALLATION = 11;
const REPOSITORY = { id: 101, fullName: 'sprocket/catalog-portal' };
/** Every token the stand-in GitHub hands out starts so, so a test can look for any of them. */
const TOKEN_PREFIX = 'ghs_sprocket';

type ContractRoute = (typeof ROUTES)[number];
type DeclaredAnswer = { content?: Record<string, { schema: ZodType }> };

/** Every body the runner's routes and the person's answered, as text, with the route. */
let answered: Array<{ route: ContractRoute; text: string }>;
/** Every line the app logged, whatever the level, as `console` would print it. */
let logged: string[];

/** The body of `response`, read with the schema `route` declares for its status. */
async function answerOf(route: ContractRoute, response: Response): Promise<unknown> {
  const declared = (route.responses as Record<number, DeclaredAnswer>)[response.status];
  expect(declared, `${route.method} ${route.path} declares ${response.status}`).toBeDefined();
  const text = await response.text();
  answered.push({ route, text });
  const schema = declared?.content?.['application/json']?.schema;
  if (!schema) {
    expect(text).toBe('');
    return undefined;
  }
  return schema.parse(JSON.parse(text));
}

// GitHub, as far as a session's token needs it: installation 11 covers sprocket/catalog-portal,
// grants contents and pull requests (no workflows), and mints narrowed tokens as asked.
let gitHub: Server;
let mints: number;
let keyFolder: string;
const { privateKey: appKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });

function standInGitHub(request: IncomingMessage, response: ServerResponse) {
  const chunks: Buffer[] = [];
  request.on('data', (chunk: Buffer) => chunks.push(chunk));
  request.on('end', () => {
    const url = new URL(request.url ?? '/', 'http://github.test');
    const json = (status: number, body: unknown) => {
      response.writeHead(status, { 'content-type': 'application/json' });
      response.end(JSON.stringify(body));
    };
    const expiresAt = new Date(Date.now() + 3_600_000).toISOString();
    const route = `${request.method} ${url.pathname}`;
    if (route === `GET /app/installations/${INSTALLATION}`) {
      return json(200, {
        permissions: { contents: 'write', pull_requests: 'write', metadata: 'read' },
      });
    }
    if (route === `POST /app/installations/${INSTALLATION}/access_tokens`) {
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as {
        repository_ids?: number[];
        permissions: Record<string, string>;
      };
      mints += 1;
      if (body.repository_ids === undefined) {
        return json(201, { token: `${TOKEN_PREFIX}_listing_${mints}`, expires_at: expiresAt });
      }
      return json(201, {
        token: `${TOKEN_PREFIX}_session_${mints}`,
        expires_at: expiresAt,
        permissions: { ...body.permissions, metadata: 'read' },
        repositories: body.repository_ids.map((id) => ({ id, full_name: REPOSITORY.fullName })),
      });
    }
    if (route === 'GET /installation/repositories') {
      return json(200, {
        total_count: 1,
        repositories: [
          {
            id: REPOSITORY.id,
            full_name: REPOSITORY.fullName,
            private: true,
            html_url: `https://github.com/${REPOSITORY.fullName}`,
          },
        ],
      });
    }
    return json(404, { message: 'Not Found' });
  });
}

let harness: Harness;

beforeEach(async () => {
  answered = [];
  logged = [];
  mints = 0;
  for (const level of ['error', 'warn', 'log', 'info', 'debug'] as const) {
    vi.spyOn(console, level).mockImplementation((...args: unknown[]) => {
      logged.push(format(...args));
    });
  }
  gitHub = createServer(standInGitHub);
  await new Promise<void>((resolve) => gitHub.listen(0, '127.0.0.1', resolve));
  const { port } = gitHub.address() as AddressInfo;
  keyFolder = await mkdtemp(join(tmpdir(), 'consola-pool-'));
  const keyPath = join(keyFolder, 'app.pem');
  await writeFile(keyPath, appKey.export({ type: 'pkcs1', format: 'pem' }));
  harness = await startApi({
    pool: true,
    environment: {
      GITHUB_APP_CLIENT_ID: 'Iv23liSprocketPool',
      GITHUB_APP_CLIENT_SECRET: 'sprocket-pool-client-secret',
      GITHUB_APP_SLUG: 'consola-dev',
      GITHUB_APP_PRIVATE_KEY_PATH: keyPath,
      GITHUB_API_URL: `http://127.0.0.1:${port}`,
      LOCAL_SANDBOXES: 'true',
    },
  });
});

afterEach(async () => {
  // Nothing the app logged, in any test, and no answer but a claim's or a renewal's, holds the
  // workspace's model key or a git token.
  for (const line of logged) {
    expect(line).not.toContain(MODEL_KEY);
    expect(line).not.toContain(TOKEN_PREFIX);
  }
  for (const { route, text } of answered) {
    if (route === postRunnerClaim || route === postRunnerRenew) continue;
    expect([route.path, text]).not.toEqual([route.path, expect.stringContaining(MODEL_KEY)]);
    expect([route.path, text]).not.toEqual([route.path, expect.stringContaining(TOKEN_PREFIX)]);
  }
  vi.restoreAllMocks();
  await harness.close();
  gitHub.closeAllConnections();
  await new Promise<void>((resolve) => gitHub.close(() => resolve()));
  await rm(keyFolder, { recursive: true, force: true });
});

const QUERY: WorkQuery = { runnerId: 'runner-a', slots: 2, harnesses: ['claude'], takeovers: true };

const workPath = (query: Record<string, string> = workQueryParams(QUERY)) =>
  `/api/runner/work?${new URLSearchParams(query).toString()}`;

type RunnerCall = {
  body?: unknown;
  /** The bearer token; null sends no `Authorization`. */
  secret?: string | null;
  headers?: Record<string, string>;
  signal?: AbortSignal;
};

/** Asks `route` at `path` as a runner of the pool, and reads its answer by the contract. */
async function asRunner(route: ContractRoute, path: string, init: RunnerCall = {}) {
  const headers = new Headers({ 'content-type': 'application/json', ...init.headers });
  const secret = init.secret === undefined ? POOL_RUNNER_SECRET : init.secret;
  if (secret !== null) headers.set('authorization', `Bearer ${secret}`);
  let body: string | undefined;
  if (init.body !== undefined) {
    body = typeof init.body === 'string' ? init.body : JSON.stringify(init.body);
  }
  const response = await harness.app.request(path, {
    method: route.method.toUpperCase(),
    headers,
    body,
    signal: init.signal,
  });
  return {
    status: response.status,
    headers: response.headers,
    body: await answerOf(route, response),
  };
}

const sessionPath = (sessionId: string, call: string) =>
  `/api/runner/sessions/${encodeURIComponent(sessionId)}/${call}`;

/** The workspace's owner, with a model key for Claude and installation 11 connected. */
async function workspaceReady(): Promise<Member> {
  const owner = await harness.member('owner');
  const set = await harness.app.request('/api/model-keys/claude', {
    method: 'PUT',
    headers: owner.headers,
    body: JSON.stringify({ key: MODEL_KEY }),
  });
  expect(set.status).toBe(200);
  expect(await set.text()).not.toContain(MODEL_KEY);
  await createGitHubStores(harness.db.company).installations.connect({
    installation: {
      id: INSTALLATION,
      account: { id: 9011, login: 'sprocket', type: 'Organization' },
    },
    workspaceId: owner.workspaceId,
    connectedBy: owner.personId,
    at: new Date(),
  });
  return owner;
}

/** `vi.waitFor` with a timeout in line with the suite's own, so a loaded machine does not flake. */
const waitFor = <T>(callback: () => T | Promise<T>) =>
  vi.waitFor(callback, { timeout: 10_000, interval: 25 });

/** Waits until runner-a's poll has said it asked, so the pool reads online. */
async function runnerOnline(): Promise<void> {
  const leases = createDrizzleStores(harness.db.company).runnerLeases;
  await waitFor(async () => {
    const online = await leases.onlineRunners(SHARED_POOL, Math.floor(Date.now() / 1000) - 60);
    expect(online.map((runner) => runner.runnerId)).toEqual(['runner-a']);
  });
}

/** A person's start on the repository, through the web app's route. */
async function started(owner: Member): Promise<string> {
  const response = await harness.app.request('/api/cloud-sessions', {
    method: 'POST',
    headers: owner.headers,
    body: JSON.stringify({ repository: REPOSITORY.fullName, harness: 'claude' }),
  });
  const body = (await answerOf(postCloudSession, response)) as { id: string };
  expect(response.status).toBe(201);
  return body.id;
}

describe("the runner's routes refuse", () => {
  /** Every pool route, with a path and a body each accepts in shape. */
  const calls: Array<[ContractRoute, string, unknown]> = [
    [getRunnerWork, workPath(), undefined],
    [postRunnerClaim, sessionPath('s-1', 'claim'), { runnerId: 'runner-a', lease: 0 }],
    [postRunnerRenew, sessionPath('s-1', 'renew'), { runnerId: 'runner-a', lease: 1 }],
    [
      postRunnerUpdate,
      sessionPath('s-1', 'update'),
      { runnerId: 'runner-a', lease: 1, update: { type: 'session.update', sessionId: 's-1' } },
    ],
    [
      postRunnerRecordBatch,
      sessionPath('s-1', 'record/batches'),
      {
        runnerId: 'runner-a',
        lease: 1,
        batch: { type: 'record.batch', sessionId: 's-1', sequence: 0, part: { events: [] } },
      },
    ],
    [
      postRunnerRecordSeal,
      sessionPath('s-1', 'record/seal'),
      {
        runnerId: 'runner-a',
        lease: 1,
        seal: { type: 'record.seal', sessionId: 's-1', sequence: 0, end: {} },
      },
    ],
    [postRunnerRelease, sessionPath('s-1', 'release'), { runnerId: 'runner-a', lease: 1 }],
  ];

  it('are the seven the contract declares', () => {
    expect(RUNNER_ROUTES).toEqual(calls.map(([route]) => route));
  });

  it('a caller with no pool token, a wrong one or a session cookie, before anything is read', async () => {
    const owner = await harness.member('owner');
    for (const [route, path, body] of calls) {
      for (const presented of [
        { secret: null },
        { secret: 'sprocket-not-the-runner-secret-0123456789' },
        { secret: null, headers: Object.fromEntries(owner.headers.entries()) },
        { secret: null, headers: { authorization: `Basic ${POOL_RUNNER_SECRET}` } },
        // A refused caller's body is never read: one over every limit changes nothing.
        { secret: null, body: 'x'.repeat(RUNNER_RECORD_BODY_MAX_BYTES + 1) },
      ]) {
        const sent = { body, ...presented };
        if (route === getRunnerWork) sent.body = undefined;
        const answer = await asRunner(route, path, sent);
        expect([route.path, answer.status, answer.body]).toEqual([
          route.path,
          401,
          { error: 'runner_refused' },
        ]);
        expect(answer.headers.get('www-authenticate')).toBe('Bearer');
        expect(answer.headers.get('cache-control')).toBe('no-store');
      }
    }
  });

  it('every call in socket mode, the runner secret included: a runner of the pool has no way in', async () => {
    const owner = await harness.member('owner');
    const socket = await harness.restart({
      RUNNER_WORKSPACE_ID: owner.workspaceId,
      RUNNER_SECRET_PREVIOUS: undefined,
      SHARED_POOL_MAX_SESSIONS: undefined,
      SHARED_POOL_START_WAIT_MINUTES: undefined,
      RUNNER_LEASE_SECONDS: undefined,
    });
    expect(socket.config.runner?.mode.kind).toBe('socket');
    for (const [route, path, body] of calls) {
      const response = await socket.app.request(path, {
        method: route.method.toUpperCase(),
        headers: {
          authorization: `Bearer ${POOL_RUNNER_SECRET}`,
          'content-type': 'application/json',
        },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      expect([route.path, response.status]).toEqual([route.path, 401]);
      expect(await answerOf(route, response)).toEqual({ error: 'runner_refused' });
    }
  });

  it('a body over its limit with 413, before it is read', async () => {
    const lease = { runnerId: 'runner-a', lease: 1 };
    for (const [route, path, limit] of [
      [postRunnerClaim, sessionPath('s-1', 'claim'), RUNNER_BODY_MAX_BYTES],
      [postRunnerRenew, sessionPath('s-1', 'renew'), RUNNER_BODY_MAX_BYTES],
      [postRunnerUpdate, sessionPath('s-1', 'update'), RUNNER_BODY_MAX_BYTES],
      [postRunnerRecordBatch, sessionPath('s-1', 'record/batches'), RUNNER_RECORD_BODY_MAX_BYTES],
      [postRunnerRecordSeal, sessionPath('s-1', 'record/seal'), RUNNER_BODY_MAX_BYTES],
      [postRunnerRelease, sessionPath('s-1', 'release'), RUNNER_BODY_MAX_BYTES],
    ] as const) {
      const padded = JSON.stringify({ ...lease, padding: 'x'.repeat(limit) });
      const answer = await asRunner(route, path, { body: padded });
      expect([route.path, answer.status, answer.body]).toEqual([
        route.path,
        413,
        { error: 'too_large' },
      ]);
    }
    // A batch may be a record's whole batch: far over what a lease call may be.
    expect(RUNNER_RECORD_BODY_MAX_BYTES).toBeGreaterThan(4 * 1024 * 1024);
  });

  it('a query or a body the protocol does not read with 400, logging why on one line', async () => {
    for (const query of [
      { ...workQueryParams(QUERY), slots: '-1' },
      { ...workQueryParams(QUERY), harnesses: 'claude,claude' },
      { ...workQueryParams(QUERY), extra: '1' },
    ]) {
      const answer = await asRunner(getRunnerWork, workPath(query));
      expect([query, answer.status, answer.body]).toEqual([
        query,
        400,
        { error: 'invalid_request' },
      ]);
    }
    expect(logged.filter((line) => line.includes('`slots`'))).toHaveLength(1);

    // A field the runner named is quoted in the reason: on one line, and cut.
    const named = `evil\n\u001b[31m${'x'.repeat(400)}`;
    logged.length = 0;
    const answer = await asRunner(postRunnerClaim, sessionPath('s-1', 'claim'), {
      body: { runnerId: 'runner-a', lease: 0, [named]: true },
    });
    expect([answer.status, answer.body]).toEqual([400, { error: 'invalid_request' }]);
    expect(logged).toHaveLength(1);
    const [line] = logged;
    expect(line).not.toMatch(/\p{Cc}/u);
    expect(line).not.toContain('x'.repeat(250));
  });

  it('a body that is not JSON with 400 or 415', async () => {
    const path = sessionPath('s-1', 'claim');
    expect(await asRunner(postRunnerClaim, path, { body: '{' })).toMatchObject({
      status: 400,
      body: { error: 'invalid_request' },
    });
    expect(
      await asRunner(postRunnerClaim, path, {
        body: '{}',
        headers: { 'content-type': 'text/plain' },
      }),
    ).toMatchObject({ status: 415, body: { error: 'unsupported_media_type' } });
  });
});

describe("a session's way through the pool", () => {
  it('admits the previous token while it is rotated out', async () => {
    const answer = await asRunner(postRunnerClaim, sessionPath('s-nowhere', 'claim'), {
      secret: POOL_RUNNER_SECRET_PREVIOUS,
      body: { runnerId: 'runner-a', lease: 0 },
    });
    expect([answer.status, answer.body]).toEqual([410, { error: 'session_ended' }]);
  });

  it('stops waiting for work once its runner went away', async () => {
    const gone = new AbortController();
    const polling = asRunner(getRunnerWork, workPath(), { signal: gone.signal });
    await runnerOnline();
    const before = Date.now();
    gone.abort();
    expect(await polling).toMatchObject({ status: 204 });
    expect(Date.now() - before).toBeLessThan(5000);
  });

  it('starts, claims, renews, reports, copies its record and lets go, each answer as the runner reads it', async () => {
    const owner = await workspaceReady();

    // A runner asks for work and waits; the person's start wakes it.
    const polling = asRunner(getRunnerWork, workPath());
    await runnerOnline();
    const sessionId = await started(owner);
    const work = await polling;
    expect(work.status).toBe(200);
    expect(readRunnerWork(work.body)).toEqual({
      ok: true,
      value: { kind: 'start', sessionId, lease: 0, takeover: false },
    });

    // The claim: the lease, the start, the model key and a token for the repository.
    const claimed = await asRunner(postRunnerClaim, sessionPath(sessionId, 'claim'), {
      body: { runnerId: 'runner-a', lease: 0 },
    });
    expect(claimed.status).toBe(200);
    expect(claimed.headers.get('cache-control')).toBe('no-store');
    const claim = readSessionClaim(claimed.body, sessionId);
    if (!claim.ok) throw new Error(claim.reason);
    expect(claim.value).toMatchObject({
      lease: 1,
      start: {
        type: 'session.start',
        sessionId,
        workspaceId: owner.workspaceId,
        repository: REPOSITORY.fullName,
        harness: 'claude',
      },
      modelKey: MODEL_KEY,
      gitToken: { token: expect.stringContaining(`${TOKEN_PREFIX}_session_`) },
      takeover: null,
    });
    expect(claim.value.start.passPublicKeyPem).toContain('BEGIN PUBLIC KEY');

    // Another runner's claim of it is taken; one of a session the app does not hold has ended.
    expect(
      await asRunner(postRunnerClaim, sessionPath(sessionId, 'claim'), {
        body: { runnerId: 'runner-b', lease: 0 },
      }),
    ).toMatchObject({ status: 409, body: { error: 'lease_taken' } });

    const lease = { runnerId: 'runner-a', lease: 1 };
    const renewed = await asRunner(postRunnerRenew, sessionPath(sessionId, 'renew'), {
      body: lease,
    });
    expect(renewed.status).toBe(200);
    const renewal = readRenewal(renewed.body);
    expect(renewal).toMatchObject({ ok: true, value: { stop: false } });
    // The token has an hour left: none is due.
    expect(renewal.ok && 'gitToken' in renewal.value).toBe(false);

    const reported = await asRunner(postRunnerUpdate, sessionPath(sessionId, 'update'), {
      body: {
        ...lease,
        sandboxId: 'sbx-sprocket-1',
        update: { type: 'session.update', sessionId, status: 'running', title: 'Euros' },
      },
    });
    expect(reported.status).toBe(204);
    const seen = await harness.app.request(`/api/cloud-sessions/${sessionId}`, {
      headers: owner.headers,
    });
    expect(await answerOf(getCloudSession, seen)).toMatchObject({ status: 'running' });

    const kept = await asRunner(postRunnerRecordBatch, sessionPath(sessionId, 'record/batches'), {
      body: {
        ...lease,
        batch: {
          type: 'record.batch',
          sessionId,
          sequence: 0,
          part: {
            head: conversationRecordHead({
              threadId: sessionId,
              startedAt: '2026-12-05T10:00:00.000Z',
            }),
            events: [{ n: 0 }],
            appDocuments: [],
          },
        },
      },
    });
    expect([kept.status, readRecordAnswer(kept.body, sessionId)]).toEqual([
      200,
      { ok: true, value: { type: 'record.ack', sessionId, sequence: 0 } },
    ]);

    const ended = await asRunner(postRunnerUpdate, sessionPath(sessionId, 'update'), {
      body: { ...lease, update: { type: 'session.update', sessionId, status: 'stopped' } },
    });
    expect(ended.status).toBe(204);
    const sealed = await asRunner(postRunnerRecordSeal, sessionPath(sessionId, 'record/seal'), {
      body: {
        ...lease,
        seal: {
          type: 'record.seal',
          sessionId,
          sequence: 1,
          end: { endedAt: '2026-12-05T10:15:00.000Z', cutOff: null },
        },
      },
    });
    expect([sealed.status, readRecordAnswer(sealed.body, sessionId)]).toEqual([
      200,
      { ok: true, value: { type: 'record.ack', sessionId, sequence: 1 } },
    ]);

    expect(
      await asRunner(postRunnerRelease, sessionPath(sessionId, 'release'), { body: lease }),
    ).toMatchObject({ status: 204 });

    // Let go: every call under the lease is lost now, and changes nothing.
    for (const [route, call, body] of [
      [postRunnerRenew, 'renew', lease],
      [
        postRunnerUpdate,
        'update',
        { ...lease, update: { type: 'session.update', sessionId, status: 'running' } },
      ],
      [postRunnerRelease, 'release', lease],
    ] as const) {
      expect(await asRunner(route, sessionPath(sessionId, call), { body })).toMatchObject({
        status: 409,
        body: { error: 'lease_lost' },
      });
    }
    const after = await harness.app.request(`/api/cloud-sessions/${sessionId}`, {
      headers: owner.headers,
    });
    expect(await answerOf(getCloudSession, after)).toMatchObject({ status: 'stopped' });
    expect(
      await asRunner(postRunnerClaim, sessionPath(sessionId, 'claim'), {
        body: { runnerId: 'runner-a', lease: 0 },
      }),
    ).toMatchObject({ status: 410, body: { error: 'session_ended' } });
  });

  it('answers a batch the copy does not take yet as the cell does, and refuses one about another session', async () => {
    const owner = await workspaceReady();
    const polling = asRunner(getRunnerWork, workPath());
    await runnerOnline();
    const sessionId = await started(owner);
    expect((await polling).status).toBe(200);
    await asRunner(postRunnerClaim, sessionPath(sessionId, 'claim'), {
      body: { runnerId: 'runner-a', lease: 0 },
    });
    const lease = { runnerId: 'runner-a', lease: 1 };

    // A batch past the next one the copy takes is answered `record.resend`, from the first it lacks.
    const ahead = await asRunner(postRunnerRecordBatch, sessionPath(sessionId, 'record/batches'), {
      body: {
        ...lease,
        batch: {
          type: 'record.batch',
          sessionId,
          sequence: 2,
          part: { events: [{ n: 2 }], appDocuments: [] },
        },
      },
    });
    expect([ahead.status, readRecordAnswer(ahead.body, sessionId)]).toEqual([
      200,
      { ok: true, value: { type: 'record.resend', sessionId, sequence: 0 } },
    ]);

    // A batch about another session than the path names is refused before anything is read.
    const other = await asRunner(postRunnerRecordBatch, sessionPath(sessionId, 'record/batches'), {
      body: {
        ...lease,
        batch: { type: 'record.batch', sessionId: 's-other', sequence: 0, part: { events: [] } },
      },
    });
    expect([other.status, other.body]).toEqual([400, { error: 'invalid_request' }]);
  });
});

describe("the pool's sweep and its end", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  /** A session `running` that no lease holds, which the sweep ends once its grace is over. */
  async function runningWithNoLease(): Promise<string> {
    const owner = await workspaceReady();
    const polling = asRunner(getRunnerWork, workPath());
    await runnerOnline();
    const id = await started(owner);
    await polling;
    await harness.db.company.delete(runnerLeases).where(eq(runnerLeases.sessionId, id));
    await harness.db.company
      .update(cloudSessions)
      .set({ status: 'running' })
      .where(eq(cloudSessions.id, id));
    return id;
  }

  const statusOf = async (id: string) =>
    (
      await harness.db.company
        .select({ status: cloudSessions.status })
        .from(cloudSessions)
        .where(eq(cloudSessions.id, id))
    )[0]?.status;

  it('is null in socket mode', async () => {
    const owner = await harness.member('owner');
    const socket = await harness.restart({
      RUNNER_WORKSPACE_ID: owner.workspaceId,
      RUNNER_SECRET_PREVIOUS: undefined,
      SHARED_POOL_MAX_SESSIONS: undefined,
      SHARED_POOL_START_WAIT_MINUTES: undefined,
      RUNNER_LEASE_SECONDS: undefined,
    });
    expect(socket.api.pool).toBeNull();
  });

  it('takes nothing over before sweepFrom, and ends the session once it has passed', async () => {
    const id = await runningWithNoLease();
    const pool = harness.api.pool;
    if (!pool) throw new Error('the pool mode composes a pool');
    vi.useFakeTimers({ toFake: ['Date'] });
    await pool.sweepNow();
    expect(await statusOf(id)).toBe('running');
    const { runner } = harness.config;
    if (runner?.mode.kind !== 'pool') throw new Error('the harness runs the pool');
    vi.setSystemTime(Date.now() + runner.mode.pool.leaseSeconds * 1000);
    await pool.sweepNow();
    expect(await statusOf(id)).toBe('failed');
  });

  it('close() answers a held poll 204 at once, and no sweep runs after it', async () => {
    const pool = harness.api.pool;
    if (!pool) throw new Error('the pool mode composes a pool');
    const polling = asRunner(getRunnerWork, workPath());
    await runnerOnline();
    const before = Date.now();
    await pool.close();
    expect(await polling).toMatchObject({ status: 204 });
    expect(Date.now() - before).toBeLessThan(5_000);
    // Idempotent, and sweeping after it does nothing.
    await pool.close();
    const id = await runningWithNoLease();
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(Date.now() + 10_000_000);
    await pool.sweepNow();
    expect(await statusOf(id)).toBe('running');
  });

  it('startSweeping twice sets one timer that never holds the process open', async () => {
    const pool = harness.api.pool;
    if (!pool) throw new Error('the pool mode composes a pool');
    const set = vi.spyOn(globalThis, 'setInterval');
    pool.startSweeping();
    pool.startSweeping();
    expect(set).toHaveBeenCalledTimes(1);
    expect(set.mock.results[0]?.value.hasRef()).toBe(false);
    await pool.close();
  });
});
