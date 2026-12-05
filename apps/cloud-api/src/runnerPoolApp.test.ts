import { generateKeyPairSync } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import type { IncomingMessage, Server, ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { format } from 'node:util';
import {
  conversationRecordHead,
  EMPTY_RECORD_COPY_POINT,
  pointAfter,
  readRecordAnswer,
  readRenewal,
  readRunnerWork,
  readSessionClaim,
  RUNNER_SOCKET_FRAME_LIMIT_BYTES,
  workQueryParams,
} from '@consola/runner-protocol';
import type {
  RecordAnswer,
  RecordBatch,
  RecordSeal,
  Renewal,
  RunnerWork,
  SessionClaim,
  SessionUpdate,
  WorkQuery,
} from '@consola/runner-protocol';
import { serve } from '@hono/node-server';
import type { OpenAPIHono } from '@hono/zod-openapi';
import { eq, sql } from 'drizzle-orm';
import type { SQL } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ZodType } from 'zod';
import {
  getCloudSession,
  getCloudSessionRecord,
  postCloudSession,
  postCloudSessionPass,
  postCloudSessionStop,
} from './company/adapters/http/contract.js';
import {
  RUNNER_BODY_MAX_BYTES,
  RUNNER_RECORD_BODY_MAX_BYTES,
  RUNNER_ROUTES,
  RUNNER_UPDATE_BODY_MAX_BYTES,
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
import { createGitHubStores } from './company/adapters/persistence/gitHubStores.js';
import { cloudSessions, poolRunners, runnerLeases } from './company/adapters/persistence/tables.js';
import type { ROUTES } from './compose.js';
import { POOL_RUNNER_SECRET, POOL_RUNNER_SECRET_PREVIOUS, startApi } from './testing/harness.js';
import type { Harness, Member } from './testing/harness.js';

// The shared pool on the app as `main.ts` composes it in pool mode (`startApi` with `pool`, through
// `composeApi`): no `RUNNER_WORKSPACE_ID`, so the leased pool runs every start, and a runner reaches
// it over HTTP alone. The app is served on a loopback port, as `main.ts` serves it, and a runner is
// plain `fetch` against it; a person is the web app's routes, in process. GitHub is stood in for
// by a `node:http` server on loopback (`GITHUB_API_URL`), so a claim mints a real session token
// through the app's own GitHub adapter. Every answer is read with the contract's schema, and the
// work, the claim, the renewal and a record's answers with the protocol's readers too, as the
// runner reads them. Nothing any test logged, the app's closing included, holds a secret, and no
// answer but a claim's or a renewal's holds the model key or a git token (`afterEach`).

// Stand-ins, never real credentials.
const MODEL_KEY = 'sk-ant-sprocket-model-key-0123456789';
const INSTALLATION = 11;
const REPOSITORY = { id: 101, fullName: 'sprocket/catalog-portal' };
/** Every token the stand-in GitHub hands out starts so, so a test can look for any of them. */
const TOKEN_PREFIX = 'ghs_sprocket';
/** Where a session's host listens, as its runner reports it, and the credential its sandbox needs. */
const HOST_URL = 'https://3000-sbx-sprocket.e2b.app';
const HOST_HEADER = 'e2b-traffic-access-token';
const HOST_CREDENTIAL = 'sprocket-sandbox-traffic-token-0123456789';

type ContractRoute = (typeof ROUTES)[number];
type DeclaredAnswer = { content?: Record<string, { schema: ZodType }> };

/** Every body the runner's routes and the person's answered, as text, with the route. */
let answered: Array<{ route: ContractRoute; text: string }>;
/** Every line the app logged through `console`, whatever the level, as `console` would print it. */
let logged: string[];
/** The process's own streams, watched: a line that went round `console` would land there. */
let written: Array<{ mock: { calls: unknown[][] } }>;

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
// grants contents, pull requests and workflows, and mints narrowed tokens as asked.
let gitHub: Server;
/** A token the stand-in minted: to list an installation's repositories, or for a session's. */
type Mint = { token: string; repositoryIds: number[] | null; permissions: Record<string, string> };
let mints: Mint[];
/** How long the stand-in's tokens last. A test that wants a renewal to bring one shortens it. */
let tokenLifetimeSeconds: number;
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
    const expiresAt = new Date(Date.now() + tokenLifetimeSeconds * 1000).toISOString();
    const route = `${request.method} ${url.pathname}`;
    if (route === `GET /app/installations/${INSTALLATION}`) {
      return json(200, {
        permissions: {
          contents: 'write',
          pull_requests: 'write',
          workflows: 'write',
          metadata: 'read',
        },
      });
    }
    if (route === `POST /app/installations/${INSTALLATION}/access_tokens`) {
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as {
        repository_ids?: number[];
        permissions?: Record<string, string>;
      };
      const repositoryIds = body.repository_ids ?? null;
      const permissions = body.permissions ?? {};
      const kind = repositoryIds === null ? 'listing' : 'session';
      const token = `${TOKEN_PREFIX}_${kind}_${mints.length + 1}`;
      mints.push({ token, repositoryIds, permissions });
      if (repositoryIds === null) return json(201, { token, expires_at: expiresAt });
      return json(201, {
        token,
        expires_at: expiresAt,
        permissions: { ...permissions, metadata: 'read' },
        repositories: repositoryIds.map((id) => ({ id, full_name: REPOSITORY.fullName })),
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

/** The session tokens the stand-in minted, in order. */
const sessionMints = () => mints.filter((mint) => mint.repositoryIds !== null);

/** Every secret of a test: the pool's tokens, the model key, a host's credential, each git token. */
const secrets = () => [
  POOL_RUNNER_SECRET,
  POOL_RUNNER_SECRET_PREVIOUS,
  MODEL_KEY,
  HOST_CREDENTIAL,
  TOKEN_PREFIX,
  ...mints.map((mint) => mint.token),
];

/** What a runner of the pool is handed, in a claim's or a renewal's answer and nowhere else. */
const handedToRunners = () => [MODEL_KEY, TOKEN_PREFIX, ...mints.map((mint) => mint.token)];

/** Every line logged so far: through `console`, and written to the process's streams. */
function linesLogged(): string[] {
  const streamed = written.flatMap((spy) =>
    spy.mock.calls.map(([chunk]) =>
      typeof chunk === 'string' ? chunk : Buffer.from(chunk as Uint8Array).toString('utf8'),
    ),
  );
  return [...logged, ...streamed];
}

/**
 * No line logged holds a secret; no answer holds a pool's token or a host's credential, and none
 * but a claim's or a renewal's holds the model key or a git token. Each is named by the route
 * that answered it, so a failure says where.
 */
function expectNothingLeaked() {
  const held = secrets();
  expect(linesLogged().filter((line) => held.some((secret) => line.includes(secret)))).toEqual([]);
  const neverAnswered = [POOL_RUNNER_SECRET, POOL_RUNNER_SECRET_PREVIOUS, HOST_CREDENTIAL];
  const runnersAlone = handedToRunners();
  const leaking = answered.filter(
    ({ route, text }) =>
      neverAnswered.some((secret) => text.includes(secret)) ||
      (route !== postRunnerClaim &&
        route !== postRunnerRenew &&
        runnersAlone.some((secret) => text.includes(secret))),
  );
  expect(leaking.map(({ route }) => `${route.method} ${route.path}`)).toEqual([]);
}

/** Where a call goes: a path, and the request a runner or a person would send there. */
type Reach = (path: string, init: RequestInit) => Promise<Response>;
/** An app served on `origin`, reached with plain `fetch`, as a runner of the pool reaches it. */
const overHttp =
  (origin: string): Reach =>
  (path, init) =>
    fetch(`${origin}${path}`, init);
/** The app in process (`app.request`). */
const inProcess =
  (app: OpenAPIHono): Reach =>
  async (path, init) =>
    app.request(path, init);

/** Where a runner's calls go unless a call names another: the harness's app, served. */
let reach: Reach;
/** Every server a test started, closed after it. */
let servers: Server[];

/** Serves `app` on a loopback port, as `main.ts` serves it: a runner reaches it with `fetch`. */
async function served(app: OpenAPIHono): Promise<Reach> {
  const server = serve({ fetch: app.fetch, hostname: '127.0.0.1', port: 0 }) as Server;
  servers.push(server);
  await once(server, 'listening');
  return overHttp(`http://127.0.0.1:${(server.address() as AddressInfo).port}`);
}

let harness: Harness;

beforeEach(async () => {
  answered = [];
  logged = [];
  mints = [];
  servers = [];
  tokenLifetimeSeconds = 3600;
  for (const level of ['error', 'warn', 'log', 'info', 'debug', 'trace'] as const) {
    vi.spyOn(console, level).mockImplementation((...args: unknown[]) => {
      logged.push(format(...args));
    });
  }
  written = [vi.spyOn(process.stdout, 'write'), vi.spyOn(process.stderr, 'write')];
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
  reach = await served(harness.app);
});

afterEach(async () => {
  vi.useRealTimers();
  try {
    // Held polls are answered and a sweep in flight ends before the database closes, then the
    // servers go. Whatever that logged is checked with the rest.
    await harness.close();
    for (const server of servers) {
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
    gitHub.closeAllConnections();
    await new Promise<void>((resolve) => gitHub.close(() => resolve()));
    expectNothingLeaked();
  } finally {
    vi.restoreAllMocks();
    await rm(keyFolder, { recursive: true, force: true });
  }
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
  /** Where the call goes, the served app (`reach`) unless named. */
  to?: Reach;
};

type Answer = { status: number; headers: Headers; body: unknown };

/** Asks `route` at `path` as a runner of the pool, and reads its answer by the contract. */
async function asRunner(
  route: ContractRoute,
  path: string,
  init: RunnerCall = {},
): Promise<Answer> {
  const headers = new Headers({ 'content-type': 'application/json', ...init.headers });
  const secret = init.secret === undefined ? POOL_RUNNER_SECRET : init.secret;
  if (secret !== null) headers.set('authorization', `Bearer ${secret}`);
  let body: string | undefined;
  if (init.body !== undefined) {
    body = typeof init.body === 'string' ? init.body : JSON.stringify(init.body);
  }
  const response = await (init.to ?? reach)(path, {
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

/** What a runner says of a session, without the fields every update carries. */
type Said = Omit<SessionUpdate, 'type' | 'sessionId'>;

/** A runner of the pool named `runnerId`, calling the app at `to` (the served app unless named). */
function runner(runnerId: string, to?: Reach) {
  const call = (
    route: ContractRoute,
    sessionId: string,
    path: string,
    body: Record<string, unknown>,
  ) => asRunner(route, sessionPath(sessionId, path), { to, body: { runnerId, ...body } });
  return {
    poll: (query: Partial<WorkQuery> = {}, signal?: AbortSignal) =>
      asRunner(getRunnerWork, workPath(workQueryParams({ ...QUERY, runnerId, ...query })), {
        to,
        signal,
      }),
    claim: (sessionId: string, lease: number) =>
      call(postRunnerClaim, sessionId, 'claim', { lease }),
    renew: (sessionId: string, lease: number) =>
      call(postRunnerRenew, sessionId, 'renew', { lease }),
    update: (sessionId: string, lease: number, said: Said, sandboxId?: string) => {
      const update = { type: 'session.update', sessionId, ...said };
      // The sandbox only when the runner has just started one, as the protocol has it.
      const body = sandboxId === undefined ? { lease, update } : { lease, sandboxId, update };
      return call(postRunnerUpdate, sessionId, 'update', body);
    },
    batch: (lease: number, batch: RecordBatch) =>
      call(postRunnerRecordBatch, batch.sessionId, 'record/batches', { lease, batch }),
    seal: (lease: number, seal: RecordSeal) =>
      call(postRunnerRecordSeal, seal.sessionId, 'record/seal', { lease, seal }),
    release: (sessionId: string, lease: number) =>
      call(postRunnerRelease, sessionId, 'release', { lease }),
  };
}

/** The work a poll answered, as the runner reads it. */
function workOf(answer: Answer): RunnerWork {
  expect(answer.status).toBe(200);
  const read = readRunnerWork(answer.body);
  if (!read.ok) throw new Error(read.reason);
  return read.value;
}

/** A claim's answer, as the runner reads it. */
function claimOf(answer: Answer, sessionId: string): SessionClaim {
  expect(answer.status).toBe(200);
  expect(answer.headers.get('cache-control')).toBe('no-store');
  const read = readSessionClaim(answer.body, sessionId);
  if (!read.ok) throw new Error(read.reason);
  return read.value;
}

/** A renewal's answer, as the runner reads it. */
function renewalOf(answer: Answer): Renewal {
  expect(answer.status).toBe(200);
  const read = readRenewal(answer.body);
  if (!read.ok) throw new Error(read.reason);
  return read.value;
}

/** A batch's or a seal's answer, as the runner reads it. */
function recordAnswerOf(answer: Answer, sessionId: string): RecordAnswer {
  expect(answer.status).toBe(200);
  const read = readRecordAnswer(answer.body, sessionId);
  if (!read.ok) throw new Error(read.reason);
  return read.value;
}

/** A batch of `sessionId`'s record: the first holds the record's head. */
function batchOf(sessionId: string, sequence: number, events: unknown[]): RecordBatch {
  const startedAt = '2026-12-05T10:00:00.000Z';
  const head =
    sequence === 0 ? { head: conversationRecordHead({ threadId: sessionId, startedAt }) } : {};
  return { type: 'record.batch', sessionId, sequence, part: { ...head, events, appDocuments: [] } };
}

/** The seal of `sessionId`'s record, after `sequence` batches. */
const sealOf = (sessionId: string, sequence: number): RecordSeal => ({
  type: 'record.seal',
  sessionId,
  sequence,
  end: { endedAt: '2026-12-05T10:15:00.000Z', cutOff: null },
});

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

/** The rows a raw query answers: both drivers hand them back as `rows`. */
async function rowsOf<Row>(query: SQL): Promise<Row[]> {
  const result: unknown = await harness.db.company.execute(query);
  return (result as { rows: Row[] }).rows;
}

/** `vi.waitFor` with a timeout in line with the suite's own, so a loaded machine does not flake. */
const waitFor = <T>(callback: () => T | Promise<T>) =>
  vi.waitFor(callback, { timeout: 10_000, interval: 25 });

/**
 * Waits until `runnerId`'s poll has said it asked (with `slots` free, when named), so the pool
 * reads it online and its poll is held.
 */
async function noted(runnerId: string, slots?: number): Promise<void> {
  await waitFor(async () => {
    const [row] = await harness.db.company
      .select({ slots: poolRunners.slots })
      .from(poolRunners)
      .where(eq(poolRunners.runnerId, runnerId));
    expect(row).toBeDefined();
    if (slots !== undefined) expect(row?.slots).toBe(slots);
  });
}

/** A cloud session as a person reads it. */
type SessionView = {
  id: string;
  status: string;
  waiting: string | null;
  hostUrl: string | null;
  title: string | null;
  errorCode: string | null;
  runnerId: string | null;
  createdAt: number;
};

/** A person's start on the repository, through the web app's route on `app`. */
async function startAs(owner: Member, app: OpenAPIHono = harness.app) {
  const response = await app.request('/api/cloud-sessions', {
    method: 'POST',
    headers: owner.headers,
    body: JSON.stringify({ repository: REPOSITORY.fullName, harness: 'claude' }),
  });
  return { status: response.status, body: await answerOf(postCloudSession, response) };
}

/** A person's start that the app took: 201, the session. */
async function started(owner: Member, app: OpenAPIHono = harness.app): Promise<SessionView> {
  const { status, body } = await startAs(owner, app);
  expect(status).toBe(201);
  return body as SessionView;
}

/** The session as its person reads it. */
async function sessionAs(owner: Member, id: string, app: OpenAPIHono = harness.app) {
  const response = await app.request(`/api/cloud-sessions/${id}`, { headers: owner.headers });
  expect(response.status).toBe(200);
  return (await answerOf(getCloudSession, response)) as SessionView;
}

/** The person's stop of their session: 202, the session ended. */
async function stoppedBy(owner: Member, id: string): Promise<SessionView> {
  const response = await harness.app.request(`/api/cloud-sessions/${id}/stop`, {
    method: 'POST',
    headers: owner.headers,
  });
  expect(response.status).toBe(202);
  return (await answerOf(postCloudSessionStop, response)) as SessionView;
}

/** The session's lease as the store holds it, or undefined once it is gone. */
async function leaseRow(sessionId: string) {
  const [row] = await harness.db.company
    .select({
      number: runnerLeases.number,
      runnerId: runnerLeases.runnerId,
      takeover: runnerLeases.takeover,
      offeredAt: runnerLeases.offeredAt,
      sandboxId: runnerLeases.sandboxId,
    })
    .from(runnerLeases)
    .where(eq(runnerLeases.sessionId, sessionId));
  return row;
}

/**
 * A session `runnerId` was offered on its held poll and has claimed: the workspace ready, a
 * person's start, the work, and the claim as the runner reads it.
 */
async function claimedBy(runnerId: string) {
  const owner = await workspaceReady();
  const polling = runner(runnerId).poll();
  await noted(runnerId);
  const { id } = await started(owner);
  expect(workOf(await polling)).toEqual({
    kind: 'start',
    sessionId: id,
    lease: 0,
    takeover: false,
  });
  const claim = claimOf(await runner(runnerId).claim(id, 0), id);
  return { owner, id, claim };
}

describe("the runner's routes refuse", () => {
  // In process: a body over every limit is refused unread, and a server on a port then drains it or
  // cuts its connection within half a second. The checks are the same.
  beforeEach(() => {
    reach = inProcess(harness.app);
  });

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

  it('a body over its limit with 413, before it is read', async () => {
    const lease = { runnerId: 'runner-a', lease: 1 };
    for (const [route, path, limit] of [
      [postRunnerClaim, sessionPath('s-1', 'claim'), RUNNER_BODY_MAX_BYTES],
      [postRunnerRenew, sessionPath('s-1', 'renew'), RUNNER_BODY_MAX_BYTES],
      [postRunnerUpdate, sessionPath('s-1', 'update'), RUNNER_UPDATE_BODY_MAX_BYTES],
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
    // An update, what the runner's socket took in one frame.
    expect(RUNNER_UPDATE_BODY_MAX_BYTES).toBe(RUNNER_SOCKET_FRAME_LIMIT_BYTES);
  });

  it('no update as large as an agent run’s report: it is read whole, and answered by the lease', async () => {
    // The host's largest report: its summary at 16,000 characters and 32 dispatched agents at
    // 2,000 each, in characters UTF-8 writes in three bytes. Far over a lease call's 64 KiB.
    const text = (length: number) => '—'.repeat(length);
    const agentRun = {
      state: 'done',
      summary: text(16_000),
      agents: Array.from({ length: 32 }, (_, index) => ({
        id: `conversation-${index}`,
        agent: 'reviewer',
        status: 'done',
        summary: text(2_000),
      })),
    };
    const body = {
      runnerId: 'runner-a',
      lease: 1,
      update: { type: 'session.update', sessionId: 's-1', agentRun },
    };
    expect(Buffer.byteLength(JSON.stringify(body))).toBeGreaterThan(RUNNER_BODY_MAX_BYTES * 3);
    const answer = await asRunner(postRunnerUpdate, sessionPath('s-1', 'update'), { body });
    // Read whole: no runner holds s-1, so the lease refuses it.
    expect([answer.status, answer.body]).toEqual([409, { error: 'lease_lost' }]);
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

  it('stops waiting for work once its runner went away', async () => {
    // In process, so the route's own answer to the aborted request is seen: over a port the
    // runner's `fetch` rejects as it aborts, and nothing comes back.
    const gone = new AbortController();
    const polling = runner('runner-a').poll({}, gone.signal);
    await noted('runner-a');
    const before = Date.now();
    gone.abort();
    expect(await polling).toMatchObject({ status: 204 });
    expect(Date.now() - before).toBeLessThan(5000);
  });
});

describe('the pool end to end over HTTP', () => {
  it('1. a start with no runner online is 503 no_runner, and after one poll it is 201 starting', async () => {
    const owner = await workspaceReady();
    const refused = await startAs(owner);
    expect([refused.status, refused.body]).toEqual([503, { error: 'no_runner' }]);
    expect(await harness.db.company.select().from(cloudSessions)).toEqual([]);

    const polling = runner('runner-a').poll();
    await noted('runner-a');
    const session = await started(owner);
    expect(session).toMatchObject({
      status: 'starting',
      runnerId: null,
      waiting: null,
      errorCode: null,
    });
    expect(workOf(await polling)).toEqual({
      kind: 'start',
      sessionId: session.id,
      lease: 0,
      takeover: false,
    });
  });

  it('2. a held poll hears a start within a second on its own copy, and within two seconds on another copy of the app', async () => {
    const owner = await workspaceReady();

    // This copy's wake: the start wakes the polls the copy that took it holds.
    const a = runner('runner-a');
    const polling = a.poll();
    await noted('runner-a');
    const first = await started(owner);
    const firstTaken = performance.now();
    const firstWork = workOf(await polling);
    expect(performance.now() - firstTaken).toBeLessThan(1000);
    expect(firstWork).toEqual({ kind: 'start', sessionId: first.id, lease: 0, takeover: false });
    // Claimed, so it is offered to no one else.
    claimOf(await a.claim(first.id, 0), first.id);

    // A second copy composed on the same database, its poll held: no wake of the first reaches it,
    // and it looks again every second.
    const other = await harness.restart({});
    const b = runner('runner-b', await served(other.app));
    const pollingOther = b.poll();
    await noted('runner-b');
    const second = await started(owner);
    const secondTaken = performance.now();
    const secondWork = workOf(await pollingOther);
    expect(performance.now() - secondTaken).toBeLessThan(2000);
    expect(secondWork).toEqual({ kind: 'start', sessionId: second.id, lease: 0, takeover: false });
  });

  it('3. a claim hands the runner the start, the model key and a token, and the same claim again gets the same lease', async () => {
    const owner = await workspaceReady();
    const a = runner('runner-a');
    const polling = a.poll();
    await noted('runner-a');
    const { id } = await started(owner);
    expect(workOf(await polling)).toEqual({
      kind: 'start',
      sessionId: id,
      lease: 0,
      takeover: false,
    });

    const claimedAt = Math.floor(Date.now() / 1000);
    const claim = claimOf(await a.claim(id, 0), id);
    const [token] = sessionMints();
    expect(claim).toEqual({
      lease: 1,
      leaseExpiresAt: expect.any(Number),
      start: {
        type: 'session.start',
        sessionId: id,
        workspaceId: owner.workspaceId,
        repository: REPOSITORY.fullName,
        harness: 'claude',
        passPublicKeyPem: expect.stringContaining('BEGIN PUBLIC KEY'),
      },
      modelKey: MODEL_KEY,
      gitToken: { token: token?.token, expiresAt: expect.any(Number) },
      takeover: null,
    });
    const { runner: settings } = harness.config;
    if (settings?.mode.kind !== 'pool') throw new Error('the harness runs the pool');
    expect(claim.leaseExpiresAt - claimedAt).toBeGreaterThanOrEqual(
      settings.mode.pool.leaseSeconds - 1,
    );
    // The token is for the one repository, with workflows, which the installation accepted.
    expect(token).toMatchObject({
      repositoryIds: [REPOSITORY.id],
      permissions: { contents: 'write', pull_requests: 'write', workflows: 'write' },
    });

    // The answer lost on the wire: the runner claims again with the number it was offered, and
    // gets the same lease with the same credentials, a token minted again.
    const again = claimOf(await a.claim(id, 0), id);
    const reminted = sessionMints()[1];
    expect(again).toEqual({
      ...claim,
      gitToken: { token: reminted?.token, expiresAt: expect.any(Number) },
    });
    expect(reminted?.token).not.toBe(token?.token);

    // Another runner's claim at that number is too late.
    expect(await runner('runner-b').claim(id, 0)).toMatchObject({
      status: 409,
      body: { error: 'lease_taken' },
    });
    expect(await leaseRow(id)).toMatchObject({ number: 1, runnerId: 'runner-a' });

    // A renewal holds the lease on; the token has an hour left, so none is due.
    expect(renewalOf(await a.renew(id, 1))).toEqual({
      leaseExpiresAt: expect.any(Number),
      stop: false,
    });
  });

  it('4. a runner runs a session to its seal: running with its host, a pass, two batches and a seal, stopped, then let go', async () => {
    const { owner, id, claim } = await claimedBy('runner-a');
    const a = runner('runner-a');
    const { lease } = claim;

    // Running in its sandbox, at its host's address: the session runs, and its person gets a pass.
    const running = await a.update(
      id,
      lease,
      {
        status: 'running',
        hostUrl: HOST_URL,
        hostHeaders: { [HOST_HEADER]: HOST_CREDENTIAL },
        title: 'Euros',
      },
      'sbx-sprocket-4',
    );
    expect(running.status).toBe(204);
    expect(await leaseRow(id)).toMatchObject({ sandboxId: 'sbx-sprocket-4' });
    expect(await sessionAs(owner, id)).toMatchObject({ status: 'running', hostUrl: HOST_URL });
    const passed = await harness.app.request(`/api/cloud-sessions/${id}/pass`, {
      method: 'POST',
      headers: owner.headers,
    });
    expect(passed.status).toBe(200);
    expect(await answerOf(postCloudSessionPass, passed)).toMatchObject({
      hostUrl: HOST_URL,
      via: 'host',
      pass: expect.any(String),
    });

    // Its record, copied out in two batches and sealed once the session stopped.
    for (const [sequence, events] of [
      [0, [{ n: 0 }]],
      [1, [{ n: 1 }, { n: 2 }]],
    ] as const) {
      expect(recordAnswerOf(await a.batch(lease, batchOf(id, sequence, [...events])), id)).toEqual({
        type: 'record.ack',
        sessionId: id,
        sequence,
      });
    }
    expect(await a.update(id, lease, { status: 'stopped' })).toMatchObject({ status: 204 });
    expect(recordAnswerOf(await a.seal(lease, sealOf(id, 2)), id)).toEqual({
      type: 'record.ack',
      sessionId: id,
      sequence: 2,
    });
    const read = await harness.app.request(`/api/cloud-sessions/${id}/record`, {
      headers: owner.headers,
    });
    expect(read.status).toBe(200);
    expect(await answerOf(getCloudSessionRecord, read)).toMatchObject({
      state: 'sealed',
      sealedBy: 'runner',
      refusal: null,
      record: {
        threadId: id,
        events: [{ n: 0 }, { n: 1 }, { n: 2 }],
        endedAt: '2026-12-05T10:15:00.000Z',
        cutOff: null,
      },
    });

    // Let go: nothing of the lease is left, and the session keeps the end its runner said.
    expect(await a.release(id, lease)).toMatchObject({ status: 204 });
    expect(await leaseRow(id)).toBeUndefined();
    expect(await sessionAs(owner, id)).toMatchObject({ status: 'stopped', errorCode: null });
    for (const answer of [
      await a.renew(id, lease),
      await a.update(id, lease, { status: 'running' }),
      await a.release(id, lease),
    ]) {
      expect(answer).toMatchObject({ status: 409, body: { error: 'lease_lost' } });
    }
    expect(await a.claim(id, 0)).toMatchObject({ status: 410, body: { error: 'session_ended' } });
  });

  it('5. a person stops a held session and its runner hears it on its poll and its renewal; a session still in line leaves nothing to poll', async () => {
    const { owner, id: held, claim } = await claimedBy('runner-a');
    const a = runner('runner-a');

    // A start in line, offered to no poll: stopped, its lease goes at once.
    const waiting = await started(owner);
    expect(await leaseRow(waiting.id)).toMatchObject({ runnerId: null, offeredAt: null });
    expect(await stoppedBy(owner, waiting.id)).toMatchObject({ status: 'stopped' });
    expect(await leaseRow(waiting.id)).toBeUndefined();
    expect(await runner('runner-b').claim(waiting.id, 0)).toMatchObject({
      status: 410,
      body: { error: 'session_ended' },
    });

    // The held one: its runner's held poll answers `stop`, at the lease it holds.
    const polling = a.poll({ slots: 1 });
    await noted('runner-a', 1);
    expect(await stoppedBy(owner, held)).toMatchObject({ status: 'stopped' });
    expect(workOf(await polling)).toEqual({ kind: 'stop', sessionId: held, lease: claim.lease });
    // And its renewal says so too.
    expect(renewalOf(await a.renew(held, claim.lease))).toEqual({
      leaseExpiresAt: expect.any(Number),
      stop: true,
    });

    // Nothing of the stopped start is left in line: a poll held now is offered the next start
    // made, though the stopped one was older and would be offered first.
    const b = runner('runner-b');
    const pollingB = b.poll();
    await noted('runner-b');
    const next = await started(owner);
    expect(workOf(await pollingB)).toEqual({
      kind: 'start',
      sessionId: next.id,
      lease: 0,
      takeover: false,
    });
  });

  it("6. with a workspace's cap of one, a second start waits on the cap and is offered only once the first ends", async () => {
    const capped = await harness.restart({ SHARED_POOL_MAX_SESSIONS: '1' });
    const to = await served(capped.app);
    const owner = await workspaceReady();
    const a = runner('runner-a', to);
    const polling = a.poll();
    await noted('runner-a');
    const first = await started(owner, capped.app);
    expect(workOf(await polling)).toMatchObject({ sessionId: first.id });
    const claim = claimOf(await a.claim(first.id, 0), first.id);
    expect(
      await a.update(first.id, claim.lease, { status: 'running' }, 'sbx-sprocket-6'),
    ).toMatchObject({ status: 204 });

    const second = await started(owner, capped.app);
    expect(second).toMatchObject({ status: 'starting', waiting: 'workspace_cap' });

    // Held meanwhile, a poll is offered nothing: it looks at once on the start, then every second.
    let heard = false;
    const pollingNext = a.poll({ slots: 1 }).then((answer) => {
      heard = true;
      return answer;
    });
    await noted('runner-a', 1);
    await new Promise((resolve) => setTimeout(resolve, 1500));
    expect(heard).toBe(false);
    expect(await leaseRow(second.id)).toMatchObject({ runnerId: null, offeredAt: null });
    // And a claim of it at its number is refused under the cap.
    expect(await runner('runner-b', to).claim(second.id, 0)).toMatchObject({
      status: 409,
      body: { error: 'lease_taken' },
    });

    // The first ends: the held poll is offered the second.
    expect(await a.update(first.id, claim.lease, { status: 'stopped' })).toMatchObject({
      status: 204,
    });
    expect(workOf(await pollingNext)).toEqual({
      kind: 'start',
      sessionId: second.id,
      lease: 0,
      takeover: false,
    });
    expect(claimOf(await a.claim(second.id, 0), second.id)).toMatchObject({ lease: 1 });
    expect(await sessionAs(owner, second.id, capped.app)).toMatchObject({ waiting: null });
  });

  it('7. once a lease runs out and the sweep offers it, its old runner changes nothing, a runner that takes them over gets it, and one that does not gets nothing', async () => {
    const short = await harness.restart({ RUNNER_LEASE_SECONDS: '6' });
    const to = await served(short.app);
    const pool = short.api.pool;
    if (!pool) throw new Error('the pool mode composes a pool');
    const owner = await workspaceReady();
    const old = runner('runner-a', to);
    const polling = old.poll();
    await noted('runner-a');
    const session = await started(owner, short.app);
    const { id } = session;
    workOf(await polling);
    const claim = claimOf(await old.claim(id, 0), id);
    expect(
      await old.update(
        id,
        claim.lease,
        { status: 'running', hostUrl: HOST_URL, title: 'Euros' },
        'sbx-sprocket-7',
      ),
    ).toMatchObject({ status: 204 });
    const firstBatch = batchOf(id, 0, [{ n: 0 }]);
    expect(recordAnswerOf(await old.batch(claim.lease, firstBatch), id)).toMatchObject({
      type: 'record.ack',
    });

    // The runner falls silent past its lease (six seconds), and past the copy's first lease term,
    // so the sweep acts: it offers the session for takeover. Only `Date` is faked: the servers'
    // and the polls' timers run as ever.
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(Date.now() + 7000);
    // A runner that takes no session over is polling.
    const c = runner('runner-c', to);
    let heardC = false;
    const pollingC = c.poll({ takeovers: false, slots: 1 }).then((answer) => {
      heardC = true;
      return answer;
    });
    await noted('runner-c', 1);
    await pool.sweepNow();
    expect(await leaseRow(id)).toMatchObject({ number: 2, runnerId: null, takeover: true });

    // The old runner, still alive, is refused everything, and changes nothing.
    for (const answer of [
      await old.renew(id, claim.lease),
      await old.update(id, claim.lease, { status: 'stopped', title: 'Lost' }),
      await old.batch(claim.lease, batchOf(id, 1, [{ n: 1 }])),
      await old.seal(claim.lease, sealOf(id, 1)),
    ]) {
      expect(answer).toMatchObject({ status: 409, body: { error: 'lease_lost' } });
    }
    expect(await sessionAs(owner, id, short.app)).toMatchObject({
      status: 'running',
      title: 'Euros',
    });
    const record = await short.app.request(`/api/cloud-sessions/${id}/record`, {
      headers: owner.headers,
    });
    expect(await answerOf(getCloudSessionRecord, record)).toEqual({ state: 'copying' });
    expect(await leaseRow(id)).toMatchObject({ number: 2, runnerId: null, takeover: true });

    // A runner that takes sessions over is offered it, and its claim carries the sandbox and where
    // the copy of the record stands.
    const b = runner('runner-b', to);
    expect(workOf(await b.poll())).toEqual({
      kind: 'start',
      sessionId: id,
      lease: 2,
      takeover: true,
    });
    const takeover = claimOf(await b.claim(id, 2), id);
    expect(takeover).toMatchObject({
      lease: 3,
      modelKey: MODEL_KEY,
      gitToken: { token: expect.stringContaining(`${TOKEN_PREFIX}_session_`) },
      takeover: {
        sandboxId: 'sbx-sprocket-7',
        startedAt: session.createdAt,
        copy: pointAfter(EMPTY_RECORD_COPY_POINT, firstBatch),
      },
    });
    expect(await leaseRow(id)).toMatchObject({ number: 3, runnerId: 'runner-b' });

    // The one that takes none over never heard of it: its poll is still held, and the next start
    // is what it is offered.
    expect(heardC).toBe(false);
    const next = await started(owner, short.app);
    expect(workOf(await pollingC)).toEqual({
      kind: 'start',
      sessionId: next.id,
      lease: 0,
      takeover: false,
    });
  });

  it('8. the model key and every token reach a claim and a renewal alone: no log line, other answer or stored row holds one', async () => {
    // A token that runs out within a quarter hour, so the first renewal brings a fresh one.
    tokenLifetimeSeconds = 10 * 60;
    const { owner, id, claim } = await claimedBy('runner-a');
    const a = runner('runner-a');
    const { lease } = claim;
    const renewal = renewalOf(await a.renew(id, lease));
    expect(renewal.gitToken?.token).toBe(sessionMints().at(-1)?.token);
    expect(renewal.gitToken?.token).not.toBe(claim.gitToken?.token);

    // The session runs, is read by its person, copies its record out and ends.
    await a.update(
      id,
      lease,
      { status: 'running', hostUrl: HOST_URL, hostHeaders: { [HOST_HEADER]: HOST_CREDENTIAL } },
      'sbx-sprocket-8',
    );
    await sessionAs(owner, id);
    const passed = await harness.app.request(`/api/cloud-sessions/${id}/pass`, {
      method: 'POST',
      headers: owner.headers,
    });
    await answerOf(postCloudSessionPass, passed);
    recordAnswerOf(await a.batch(lease, batchOf(id, 0, [{ n: 0 }])), id);
    // A call the protocol refuses, carrying the key and a token: logged by its reason alone.
    const refused = await asRunner(postRunnerUpdate, sessionPath(id, 'update'), {
      body: {
        runnerId: 'runner-a',
        lease,
        update: { type: 'session.update', sessionId: id },
        modelKey: MODEL_KEY,
        gitToken: claim.gitToken?.token,
      },
    });
    expect([refused.status, refused.body]).toEqual([400, { error: 'invalid_request' }]);
    expect(logged.some((line) => line.includes("The pool refused a runner's update"))).toBe(true);
    await a.update(id, lease, { status: 'stopped' });
    recordAnswerOf(await a.seal(lease, sealOf(id, 1)), id);
    const read = await harness.app.request(`/api/cloud-sessions/${id}/record`, {
      headers: owner.headers,
    });
    await answerOf(getCloudSessionRecord, read);
    expect(await a.release(id, lease)).toMatchObject({ status: 204 });

    // The search finds them where they belong, and nowhere else.
    expect(
      answered.filter(({ text }) => text.includes(MODEL_KEY)).map(({ route }) => route),
    ).toEqual([postRunnerClaim]);
    expect(
      answered.filter(({ text }) => text.includes(TOKEN_PREFIX)).map(({ route }) => route),
    ).toEqual([postRunnerClaim, postRunnerRenew]);
    expectNothingLeaked();

    // No row of any table holds one: not the session, its lease, its record or a mint's record.
    const held = [
      ...handedToRunners(),
      HOST_CREDENTIAL,
      POOL_RUNNER_SECRET,
      POOL_RUNNER_SECRET_PREVIOUS,
    ];
    const tables = await rowsOf<{ name: string }>(
      sql`select table_name as name from information_schema.tables where table_schema = 'public' and table_type = 'BASE TABLE'`,
    );
    expect(tables.map(({ name }) => name)).toEqual(
      expect.arrayContaining([
        'cloud_session',
        'runner_lease',
        'conversation_record',
        'conversation_record_batch',
        'github_token_mint',
      ]),
    );
    const stored: string[] = [];
    for (const { name } of tables) {
      const rows = await rowsOf<{ row: string }>(
        sql`select row_to_json(t)::text as row from ${sql.identifier(name)} t`,
      );
      for (const { row } of rows) {
        if (held.some((secret) => row.includes(secret))) stored.push(name);
      }
    }
    expect(stored).toEqual([]);
  });

  it('9. in socket mode every pool route is 401, the pool token included: a runner of the pool has no way in', async () => {
    const owner = await harness.member('owner');
    const socket = await harness.restart({
      RUNNER_WORKSPACE_ID: owner.workspaceId,
      RUNNER_SECRET_PREVIOUS: undefined,
      SHARED_POOL_MAX_SESSIONS: undefined,
      SHARED_POOL_START_WAIT_MINUTES: undefined,
      RUNNER_LEASE_SECONDS: undefined,
    });
    expect(socket.config.runner?.mode.kind).toBe('socket');
    const to = await served(socket.app);
    const a = runner('runner-a', to);
    for (const answer of [
      await a.poll(),
      await a.claim('s-1', 0),
      await a.renew('s-1', 1),
      await a.update('s-1', 1, { status: 'running' }),
      await a.batch(1, batchOf('s-1', 0, [])),
      await a.seal(1, sealOf('s-1', 0)),
      await a.release('s-1', 1),
    ]) {
      expect([answer.status, answer.body]).toEqual([401, { error: 'runner_refused' }]);
    }
    expect(answered.map(({ route }) => route)).toEqual(RUNNER_ROUTES);
  });
});

describe("the pool's other answers", () => {
  it('admits the previous token while it is rotated out', async () => {
    const answer = await asRunner(postRunnerClaim, sessionPath('s-nowhere', 'claim'), {
      secret: POOL_RUNNER_SECRET_PREVIOUS,
      body: { runnerId: 'runner-a', lease: 0 },
    });
    expect([answer.status, answer.body]).toEqual([410, { error: 'session_ended' }]);
  });

  it('answers a batch the copy does not take yet as the cell does, and refuses one about another session', async () => {
    const { id, claim } = await claimedBy('runner-a');
    const a = runner('runner-a');

    // A batch past the next one the copy takes is answered `record.resend`, from the first it lacks.
    expect(recordAnswerOf(await a.batch(claim.lease, batchOf(id, 2, [{ n: 2 }])), id)).toEqual({
      type: 'record.resend',
      sessionId: id,
      sequence: 0,
    });

    // A batch about another session than the path names is refused before anything is read.
    const other = await asRunner(postRunnerRecordBatch, sessionPath(id, 'record/batches'), {
      body: {
        runnerId: 'runner-a',
        lease: claim.lease,
        batch: { type: 'record.batch', sessionId: 's-other', sequence: 0, part: { events: [] } },
      },
    });
    expect([other.status, other.body]).toEqual([400, { error: 'invalid_request' }]);
  });
});

describe("the pool's sweep and its end", () => {
  /** A session `running` that no lease holds, which the sweep ends once its grace is over. */
  async function runningWithNoLease(): Promise<string> {
    const owner = await workspaceReady();
    const polling = runner('runner-a').poll();
    await noted('runner-a');
    const { id } = await started(owner);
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
    const { runner: settings } = harness.config;
    if (settings?.mode.kind !== 'pool') throw new Error('the harness runs the pool');
    vi.setSystemTime(Date.now() + settings.mode.pool.leaseSeconds * 1000);
    await pool.sweepNow();
    expect(await statusOf(id)).toBe('failed');
  });

  it('close() answers a held poll 204 at once, and no sweep runs after it', async () => {
    const pool = harness.api.pool;
    if (!pool) throw new Error('the pool mode composes a pool');
    const polling = runner('runner-a').poll();
    await noted('runner-a');
    const before = Date.now();
    await pool.close();
    expect(await polling).toMatchObject({ status: 204 });
    expect(Date.now() - before).toBeLessThan(5000);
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
