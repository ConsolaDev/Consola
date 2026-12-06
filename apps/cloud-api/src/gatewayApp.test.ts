import {
  createHash,
  createHmac,
  createPrivateKey,
  createPublicKey,
  generateKeyPairSync,
  hkdfSync,
  randomBytes,
  verify,
} from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import type { IncomingMessage, Server, ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  readRecordAnswer,
  readRunnerWork,
  readSessionClaim,
  workQueryParams,
} from '@consola/runner-protocol';
import type { RecordAnswer } from '@consola/runner-protocol';
import { serve } from '@hono/node-server';
import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ZodType } from 'zod';
import {
  getCloudSession,
  getCloudSessionLinks,
  listCloudSessions,
  postCloudSession,
  postCloudSessionAppDocumentAddress,
  postCloudSessionLinkAddress,
  postCloudSessionPass,
  putCloudSessionLinkScope,
} from './company/adapters/http/contract.js';
import {
  GATEWAY_SOCKET_CHECK_PATH,
  getGatewayAppDocument,
  getGatewayRoute,
  getGatewaySandboxLink,
  postGatewaySocketCheck,
} from './company/adapters/http/gatewayContract.js';
import { createGitHubStores } from './company/adapters/persistence/gitHubStores.js';
import { poolRunners } from './company/adapters/persistence/tables.js';
import type { ROUTES } from './compose.js';
import { startApi } from './testing/harness.js';
import type { Harness, Member, Restarted } from './testing/harness.js';

// The session gateway's routes on the app as `main.ts` composes it (`startApi`, through
// `composeApi`), with a runner of the shared pool that reports its session's host and the headers
// its sandbox needs, as `consola-runner` does, over the pool's HTTPS routes (plain `fetch` against
// the served app, with a stand-in GitHub on loopback for the session's token): the route the
// gateway is given, the check of the sockets it holds, and the address a person's pages are given
// instead of the sandbox's.

// Stand-ins, never real credentials.
const RUNNER_SECRET = 'sprocket-runner-secret-0123456789abcdef';
const GATEWAY_SECRET = 'sprocket-gateway-secret-0123456789abcdef';
const SESSION_GATEWAY_URL = 'http://{session}.sessions.localhost:3200';
const HOST_URL = 'https://7420-sbx-sprocket-1.e2b.app';
const HOST_HEADERS = { 'e2b-traffic-access-token': 'traffic-token-of-sbx-sprocket-1' };
const passJwk = generateKeyPairSync('ed25519').privateKey.export({ format: 'jwk' });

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
  return () => spies.flatMap((spy) => spy.mock.calls.flat().map(String)).join('\n');
}

const waitFor = <T>(callback: () => T | Promise<T>) =>
  vi.waitFor(callback, { timeout: 10_000, interval: 25 });

const asGateway = (secret = GATEWAY_SECRET) => ({ authorization: `Bearer ${secret}` });

let harness: Harness;
let closeServer: (() => Promise<void>) | null = null;

beforeEach(async () => {
  harness = await startApi();
});

afterEach(async () => {
  vi.restoreAllMocks();
  await closeServer?.();
  closeServer = null;
  await harness.close();
});

/** The model key the workspace holds, and the prefix of every token the stand-in GitHub mints. */
const MODEL_KEY = 'sk-ant-sprocket-model-key-0123456789';
const TOKEN_PREFIX = 'ghs_sprocket';
/** An installation belongs to one workspace, so each `sessionRunning` connects the next one. */
let installations = 10;
const REPOSITORY = { id: 101, fullName: 'sprocket/catalog-portal' };
/** Each `sessionRunning` is a runner of its own, so a poll is never answered about an earlier session. */
let runners = 0;

/** GitHub, as far as a session's token needs it: installation 11 covers the repository. */
function standInGitHub(request: IncomingMessage, response: ServerResponse) {
  const chunks: Buffer[] = [];
  request.on('data', (chunk: Buffer) => chunks.push(chunk));
  request.on('end', () => {
    const url = new URL(request.url ?? '/', 'http://github.test');
    const json = (status: number, body: unknown) => {
      response.writeHead(status, { 'content-type': 'application/json' });
      response.end(JSON.stringify(body));
    };
    const expiresAt = new Date(Date.now() + 3600 * 1000).toISOString();
    const route = `${request.method} ${url.pathname}`;
    if (/^GET \/app\/installations\/\d+$/.test(route)) {
      return json(200, {
        permissions: {
          contents: 'write',
          pull_requests: 'write',
          workflows: 'write',
          metadata: 'read',
        },
      });
    }
    if (/^POST \/app\/installations\/\d+\/access_tokens$/.test(route)) {
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as {
        repository_ids?: number[];
        permissions?: Record<string, string>;
      };
      const token = `${TOKEN_PREFIX}_${randomBytes(4).toString('hex')}`;
      if (body.repository_ids === undefined) return json(201, { token, expires_at: expiresAt });
      return json(201, {
        token,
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

/** What a runner says of a session, without the fields every update carries. */
type Said = Record<string, unknown>;

/** The runner of the pool that holds a session's lease, and what it says to the app. */
type PoolRunner = {
  /** A session update, as the runner reports it (`status`, `link`, …); the answer is 204. */
  update(said: Said): Promise<Response>;
  /** A batch of the session's record: the answer, as the runner reads it. */
  batch(batch: Record<string, unknown>): Promise<RecordAnswer>;
  /** The seal of the session's record: the answer, as the runner reads it. */
  seal(seal: Record<string, unknown>): Promise<RecordAnswer>;
};

type Running = {
  app: Restarted['app'];
  person: Member;
  sessionId: string;
  runner: PoolRunner;
};

/**
 * The app as the shared pool runs it, with a gateway configured, served on a real port, and a
 * session `person` started, offered to a runner on its held poll, claimed, and reported running
 * at `HOST_URL`, needing `HOST_HEADERS`.
 */
async function sessionRunning(environment: Record<string, string> = {}): Promise<Running> {
  const RUNNER_ID = `runner-${++runners}`;
  const person = await harness.member('member');
  const owner = await harness.member('owner', { workspace: person.workspaceId });
  const gitHub = createServer(standInGitHub);
  await new Promise<void>((resolve) => gitHub.listen(0, '127.0.0.1', resolve));
  const keyFolder = await mkdtemp(join(tmpdir(), 'consola-gateway-'));
  const keyPath = join(keyFolder, 'app.pem');
  await writeFile(
    keyPath,
    generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey.export({
      type: 'pkcs1',
      format: 'pem',
    }),
  );
  const restarted = await harness.restart({
    RUNNER_SECRET,
    PASS_PRIVATE_KEY: JSON.stringify(passJwk),
    SESSION_SECRETS_KEY: randomBytes(32).toString('base64'),
    CONNECTION_SECRETS_KEY: randomBytes(32).toString('base64'),
    GATEWAY_SECRET,
    SESSION_GATEWAY_URL,
    GITHUB_APP_CLIENT_ID: 'Iv23liSprocketGateway',
    GITHUB_APP_CLIENT_SECRET: 'sprocket-gateway-client-secret',
    GITHUB_APP_SLUG: 'consola-dev',
    GITHUB_APP_PRIVATE_KEY_PATH: keyPath,
    GITHUB_API_URL: `http://127.0.0.1:${(gitHub.address() as AddressInfo).port}`,
    LOCAL_SANDBOXES: 'true',
    ...environment,
  });
  const server = await new Promise<ReturnType<typeof serve>>((resolve) => {
    const started = serve({ fetch: restarted.app.fetch, hostname: '127.0.0.1', port: 0 }, () =>
      resolve(started),
    );
  });
  closeServer = async () => {
    for (const each of [server, gitHub] as Server[]) {
      each.closeAllConnections();
      await new Promise<void>((done) => each.close(() => done()));
    }
    await rm(keyFolder, { recursive: true, force: true });
  };
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  // The workspace's model key and its GitHub installation, which a claim needs.
  const set = await restarted.app.request('/api/model-keys/claude', {
    method: 'PUT',
    headers: owner.headers,
    body: JSON.stringify({ key: MODEL_KEY }),
  });
  expect(set.status).toBe(200);
  await createGitHubStores(harness.db.company).installations.connect({
    installation: {
      id: ++installations,
      account: { id: 9000 + installations, login: 'sprocket', type: 'Organization' },
    },
    workspaceId: owner.workspaceId,
    connectedBy: owner.personId,
    at: new Date(),
  });

  const asRunner = (path: string, init: RequestInit = {}) =>
    fetch(`${origin}${path}`, {
      ...init,
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${RUNNER_SECRET}`,
      },
    });
  // The runner's poll is held until the person starts a session, which needs a runner online.
  const query = workQueryParams({
    runnerId: RUNNER_ID,
    slots: 2,
    harnesses: ['claude'],
    takeovers: true,
  });
  const polling = asRunner(`/api/runner/work?${new URLSearchParams(query).toString()}`);
  await waitFor(async () => {
    const rows = await harness.db.company
      .select({ slots: poolRunners.slots })
      .from(poolRunners)
      .where(eq(poolRunners.runnerId, RUNNER_ID));
    expect(rows).toHaveLength(1);
  });
  const started = await restarted.app.request('/api/cloud-sessions', {
    method: 'POST',
    headers: person.headers,
    body: JSON.stringify({ repository: REPOSITORY.fullName, harness: 'claude' }),
  });
  expect(started.status).toBe(201);
  const { id: sessionId } = (await answerOf(postCloudSession, started)) as { id: string };
  const work = readRunnerWork(await (await polling).json());
  expect(work).toMatchObject({ ok: true, value: { kind: 'start', sessionId } });
  const claimed = await asRunner(`/api/runner/sessions/${sessionId}/claim`, {
    method: 'POST',
    body: JSON.stringify({ runnerId: RUNNER_ID, lease: 0 }),
  });
  expect(claimed.status).toBe(200);
  const claim = readSessionClaim(await claimed.json(), sessionId);
  if (!claim.ok) throw new Error(claim.reason);
  const { lease } = claim.value;

  const say = (path: string, body: Record<string, unknown>) =>
    asRunner(`/api/runner/sessions/${sessionId}/${path}`, {
      method: 'POST',
      body: JSON.stringify({ runnerId: RUNNER_ID, lease, ...body }),
    });
  const answerOfRecord = async (response: Response) => {
    expect(response.status).toBe(200);
    const read = readRecordAnswer(await response.json(), sessionId);
    if (!read.ok) throw new Error(read.reason);
    return read.value;
  };
  let sandboxId: string | undefined = 'sbx-sprocket-1';
  const runner: PoolRunner = {
    update: (said) => {
      // The sandbox with the first update only, as the runner sends it when it has just started one.
      const body = { update: { type: 'session.update', sessionId, ...said }, sandboxId };
      sandboxId = undefined;
      return say('update', body);
    },
    batch: async (batch) =>
      answerOfRecord(
        await say('record/batches', { batch: { type: 'record.batch', sessionId, ...batch } }),
      ),
    seal: async (seal) =>
      answerOfRecord(
        await say('record/seal', { seal: { type: 'record.seal', sessionId, ...seal } }),
      ),
  };
  const running = await runner.update({
    status: 'running',
    hostUrl: HOST_URL,
    hostHeaders: HOST_HEADERS,
  });
  expect(running.status).toBe(204);
  await waitFor(async () => {
    const read = await restarted.app.request(`/api/cloud-sessions/${sessionId}`, {
      headers: person.headers,
    });
    expect(await answerOf(getCloudSession, read)).toMatchObject({ status: 'running' });
  });
  return { app: restarted.app, person, sessionId, runner };
}

const routeOf = (app: Running['app'], sessionId: string, headers: Record<string, string>) =>
  app.request(`/api/gateway/sessions/${sessionId}/route`, { headers });

const check = (app: Running['app'], body: unknown, headers: Record<string, string> = asGateway()) =>
  app.request(GATEWAY_SOCKET_CHECK_PATH, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: JSON.stringify(body),
  });

describe("the session gateway's route", () => {
  it("is the running session's host and its sandbox's headers, for the gateway's secret alone", async () => {
    const logs = captureLogs();
    const { app, person, sessionId } = await sessionRunning();

    const cookie = person.headers.get('cookie') ?? '';
    for (const headers of [
      {} as Record<string, string>,
      { cookie },
      asGateway('sprocket-another-secret-0123456789abcdef'),
      { authorization: `Basic ${GATEWAY_SECRET}` },
      { authorization: GATEWAY_SECRET },
    ]) {
      const refused = await routeOf(app, sessionId, headers);
      expect(refused.status).toBe(401);
      expect(refused.headers.get('cache-control')).toBe('no-store');
      expect(await answerOf(getGatewayRoute, refused)).toEqual({ error: 'gateway_refused' });
    }

    const route = await routeOf(app, sessionId, asGateway());
    expect(route.status).toBe(200);
    expect(route.headers.get('cache-control')).toBe('no-store');
    expect(await answerOf(getGatewayRoute, route)).toEqual({
      hostUrl: HOST_URL,
      headers: HOST_HEADERS,
    });

    const unknown = await routeOf(app, 'session-nobody-has', asGateway());
    expect(unknown.status).toBe(404);
    expect(await answerOf(getGatewayRoute, unknown)).toEqual({ error: 'not_found' });

    const said = logs();
    expect(said).not.toContain(GATEWAY_SECRET);
    expect(said).not.toContain(HOST_HEADERS['e2b-traffic-access-token']);
  });

  it('is refused to every gateway when none is configured', async () => {
    const person = await harness.member('member');
    const plain = await harness.restart({});
    const refused = await routeOf(plain.app, 'session-1', asGateway());
    expect(refused.status).toBe(401);
    expect(
      (await check(plain.app, { sockets: [{ sessionId: 'session-1', personId: person.personId }] }))
        .status,
    ).toBe(401);
  });

  it("is not_found for a session that ended, and for a host's address the deployment does not call", async () => {
    const { app, person, sessionId } = await sessionRunning();
    const stopped = await app.request(`/api/cloud-sessions/${sessionId}/stop`, {
      method: 'POST',
      headers: person.headers,
    });
    expect(stopped.status).toBe(202);
    expect((await routeOf(app, sessionId, asGateway())).status).toBe(404);

    await closeServer?.();
    closeServer = null;
    const elsewhere = await sessionRunning({ SANDBOX_HOST_SUFFIXES: 'sandboxes.sprocket.test' });
    const logs = captureLogs();
    const route = await routeOf(elsewhere.app, elsewhere.sessionId, asGateway());
    expect(route.status).toBe(404);
    expect(logs()).toContain(`Session ${elsewhere.sessionId}:`);
  });
});

describe("the session gateway's saved app documents", () => {
  const HTML = '<!doctype html><html><body>Sprocket’s catalog</body></html>';
  const sha256 = createHash('sha256').update(HTML, 'utf8').digest('hex');

  it("serve the document an ended session's record keeps, as its runner carried it out, to the gateway alone", async () => {
    const { app, person, sessionId, runner } = await sessionRunning();
    const document = {
      attachmentId: `${sessionId}-html-1`,
      sha256,
      bytes: Buffer.byteLength(HTML, 'utf8'),
      csp: { connectDomains: ['https://catalog-portal.sprocket.test'] },
    };
    const chunk = (index: number, text: string) => ({ sha256, index, text });
    const batched = await runner.batch({
      sequence: 0,
      part: {
        head: {
          format: 'consola.conversation-record',
          version: 1,
          threadId: sessionId,
          startedAt: '2026-11-29T10:00:00.000Z',
        },
        events: [{ n: 1 }],
        appDocuments: [document],
        appDocumentChunks: [chunk(0, HTML.slice(0, 20)), chunk(1, HTML.slice(20))],
      },
    });
    expect(batched).toMatchObject({ type: 'record.ack' });
    const documentOf = (
      id: string,
      headers: Record<string, string> = asGateway(),
      personId: string | null = person.personId,
    ) =>
      app.request(
        `/api/gateway/sessions/${sessionId}/app-documents/${id}${
          personId === null ? '' : `?personId=${encodeURIComponent(personId)}`
        }`,
        { headers },
      );
    // Not before the record is sealed: what is kept is what the app checked as it sealed it.
    expect((await documentOf(document.attachmentId)).status).toBe(404);
    const sealed = await runner.seal({
      sequence: 1,
      end: { endedAt: '2026-11-29T10:05:00.000Z', cutOff: null },
    });
    expect(sealed).toMatchObject({ type: 'record.ack', sequence: 1 });
    const served = await documentOf(document.attachmentId);
    expect(served.status).toBe(200);
    expect(served.headers.get('cache-control')).toBe('no-store');
    expect(await answerOf(getGatewayAppDocument, served)).toEqual({ ...document, text: HTML });
    // The gateway's secret alone: no person, no other secret.
    for (const headers of [person.headers, asGateway('another-secret'), {}]) {
      const refused = await documentOf(document.attachmentId, headers);
      expect(refused.status).toBe(401);
      expect(await answerOf(getGatewayAppDocument, refused)).toEqual({ error: 'gateway_refused' });
    }
    const unknown = await documentOf(`${sessionId}-html-2`);
    expect(unknown.status).toBe(404);
    expect(await answerOf(getGatewayAppDocument, unknown)).toEqual({ error: 'not_found' });
    // Only for a person who sees the session, read live: another member, someone who is none.
    const other = await harness.member('owner', { workspace: person.workspaceId });
    for (const personId of [other.personId, 'person-nobody-knows']) {
      const unseen = await documentOf(document.attachmentId, asGateway(), personId);
      expect(unseen.status).toBe(404);
      expect(await answerOf(getGatewayAppDocument, unseen)).toEqual({ error: 'not_found' });
    }
    const nobody = await documentOf(document.attachmentId, asGateway(), null);
    expect(nobody.status).toBe(400);
    expect(await answerOf(getGatewayAppDocument, nobody)).toEqual({ error: 'invalid_request' });
    // An id no record keeps is none, never a store's failure (503), which the gateway would retry.
    for (const odd of ['html%00', 'html%ED%A0%80', `h${'x'.repeat(256)}`]) {
      const none = await documentOf(odd);
      expect(none.status).toBe(404);
      expect(await answerOf(getGatewayAppDocument, none)).toEqual({ error: 'not_found' });
    }
    const otherSession = await app.request(
      `/api/gateway/sessions/s%00/app-documents/${document.attachmentId}?personId=${person.personId}`,
      { headers: asGateway() },
    );
    expect(otherSession.status).toBe(404);
  });

  it("give a person's page the document's address on the session's app origin, with a grant the gateway reads", async () => {
    const { app, person, sessionId, runner } = await sessionRunning({
      APP_DOCUMENTS_URL: 'http://{session}.apps.localhost:3200',
    });
    const attachmentId = `${sessionId}-html-1`;
    const batched = await runner.batch({
      sequence: 0,
      part: {
        head: {
          format: 'consola.conversation-record',
          version: 1,
          threadId: sessionId,
          startedAt: '2026-11-29T10:00:00.000Z',
        },
        events: [{ n: 1 }],
        appDocuments: [{ attachmentId, sha256, bytes: Buffer.byteLength(HTML, 'utf8') }],
        appDocumentChunks: [{ sha256, index: 0, text: HTML }],
      },
    });
    expect(batched).toMatchObject({ type: 'record.ack' });
    const sealed = await runner.seal({
      sequence: 1,
      end: { endedAt: '2026-11-29T10:05:00.000Z', cutOff: null },
    });
    expect(sealed).toMatchObject({ type: 'record.ack', sequence: 1 });
    const ask = () =>
      app.request(`/api/cloud-sessions/${sessionId}/app-documents/${attachmentId}/address`, {
        method: 'POST',
        headers: person.headers,
      });
    const answered = await ask();
    expect(answered.status).toBe(200);
    const { url, expiresAt } = (await answerOf(postCloudSessionAppDocumentAddress, answered)) as {
      url: string;
      expiresAt: number;
    };
    // The session's own app origin: its id and the tag its gateway address has, under the app
    // documents' host, never the page's or the session's gateway address.
    const key = Buffer.from(
      hkdfSync('sha256', GATEWAY_SECRET, Buffer.alloc(0), 'consola session gateway address v1', 32),
    );
    const tag = createHmac('sha256', key).update(sessionId).digest('hex').slice(0, 20);
    const address = new URL(url);
    expect(address.origin).toBe(`http://${sessionId}-${tag}.apps.localhost:3200`);
    expect(address.pathname).toBe(`/${attachmentId}`);
    // A grant, never a pass: its own `typ` and `aud`, for this person and this one document.
    const [header = '', payload = ''] = (address.searchParams.get('grant') ?? '').split('.');
    const decoded = (part: string) =>
      JSON.parse(Buffer.from(part, 'base64url').toString('utf8')) as Record<string, unknown>;
    expect(decoded(header)).toEqual({ alg: 'EdDSA', typ: 'consola-app-document+jwt' });
    const claims = decoded(payload);
    expect(claims).toMatchObject({
      aud: 'consola-app-document',
      sub: person.personId,
      sid: sessionId,
      att: attachmentId,
    });
    expect(Number(claims.exp) - Number(claims.iat)).toBe(60);
    expect(expiresAt).toBe(claims.exp);
    // What the gateway then asks, for the grant's person.
    const served = await app.request(
      `/api/gateway/sessions/${sessionId}/app-documents/${attachmentId}?personId=${person.personId}`,
      { headers: asGateway() },
    );
    expect(served.status).toBe(200);

    // Once removed, the person gets no address, and the gateway's read for them finds nothing.
    await harness.removeMember(person.personId, person.workspaceId);
    expect((await ask()).status).toBe(403);
    const gone = await app.request(
      `/api/gateway/sessions/${sessionId}/app-documents/${attachmentId}?personId=${person.personId}`,
      { headers: asGateway() },
    );
    expect(gone.status).toBe(404);
  });
});

describe("a person's pages, with a gateway", () => {
  it("name the session's gateway address, never its sandbox's", async () => {
    const { app, person, sessionId } = await sessionRunning();
    // The label's tag, derived as the gateway derives it, and only it can.
    const key = Buffer.from(
      hkdfSync('sha256', GATEWAY_SECRET, Buffer.alloc(0), 'consola session gateway address v1', 32),
    );
    const tag = createHmac('sha256', key).update(sessionId).digest('hex').slice(0, 20);
    const address = `http://${sessionId}-${tag}.sessions.localhost:3200`;

    const pass = await app.request(`/api/cloud-sessions/${sessionId}/pass`, {
      method: 'POST',
      headers: person.headers,
    });
    expect(pass.status).toBe(200);
    const issued = await answerOf(postCloudSessionPass, pass);
    expect(issued).toMatchObject({ hostUrl: address, via: 'gateway' });

    const read = await app.request(`/api/cloud-sessions/${sessionId}`, { headers: person.headers });
    expect(await answerOf(getCloudSession, read)).toMatchObject({ hostUrl: address });
    const listed = await app.request('/api/cloud-sessions', { headers: person.headers });
    const sessions = await answerOf(listCloudSessions, listed);
    expect(sessions).toEqual([expect.objectContaining({ id: sessionId, hostUrl: address })]);

    for (const answer of [issued, sessions]) {
      expect(JSON.stringify(answer)).not.toContain('e2b.app');
      expect(JSON.stringify(answer)).not.toContain(HOST_HEADERS['e2b-traffic-access-token']);
    }
  });
});

describe("the session gateway's check of its sockets", () => {
  it('keeps a running session for its member, and closes it once the person leaves or it ends', async () => {
    const logs = captureLogs();
    const { app, person, sessionId } = await sessionRunning();
    const sockets = [
      { sessionId, personId: person.personId },
      { sessionId, personId: 'person-who-is-not-them' },
      { sessionId: 'session-nobody-has', personId: person.personId },
    ];

    // Outside the origin check: the gateway sends no Origin, and no cookie.
    const kept = await check(app, { sockets });
    expect(kept.status).toBe(200);
    expect(kept.headers.get('cache-control')).toBe('no-store');
    expect(await answerOf(postGatewaySocketCheck, kept)).toEqual({
      sockets: [
        { ...sockets[0], keep: true },
        { ...sockets[1], keep: false },
        { ...sockets[2], keep: false },
      ],
    });

    await harness.removeMember(person.personId, person.workspaceId);
    const left = await check(app, { sockets: [sockets[0]] });
    expect(await answerOf(postGatewaySocketCheck, left)).toEqual({
      sockets: [{ ...sockets[0], keep: false }],
    });
    expect(logs()).not.toContain(GATEWAY_SECRET);
  });

  it('closes a socket once its session stops', async () => {
    const { app, person, sessionId } = await sessionRunning();
    const socket = { sessionId, personId: person.personId };
    await app.request(`/api/cloud-sessions/${sessionId}/stop`, {
      method: 'POST',
      headers: person.headers,
    });
    const answer = await check(app, { sockets: [socket] });
    expect(await answerOf(postGatewaySocketCheck, answer)).toEqual({
      sockets: [{ ...socket, keep: false }],
    });
  });

  it('checks the secret before the body, and refuses a body that is not a check', async () => {
    const { app, person, sessionId } = await sessionRunning();
    const refused = await app.request(GATEWAY_SOCKET_CHECK_PATH, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{ not json',
    });
    expect(refused.status).toBe(401);
    expect(await answerOf(postGatewaySocketCheck, refused)).toEqual({ error: 'gateway_refused' });

    for (const body of [
      { sockets: 'all' },
      { sockets: [{ sessionId }] },
      { sockets: [{ sessionId: '', personId: person.personId }] },
      { sockets: Array.from({ length: 501 }, () => ({ sessionId, personId: person.personId })) },
    ]) {
      const answer = await check(app, body);
      expect([body, answer.status]).toEqual([body, 400]);
      expect(await answerOf(postGatewaySocketCheck, answer)).toEqual({ error: 'invalid_request' });
    }
    const notJson = await app.request(GATEWAY_SOCKET_CHECK_PATH, {
      method: 'POST',
      headers: { ...asGateway(), 'content-type': 'text/plain' },
      body: 'sessions',
    });
    expect(notJson.status).toBe(415);
  });
});

describe('sandbox links (42.49, CON-217)', () => {
  const SANDBOX_LINKS_URL = 'http://{link}.links.localhost:3200';
  const LINK_URL = 'https://5173-sbx-sprocket-1.e2b.app';
  const LINK_HEADERS = { 'e2b-traffic-access-token': 'traffic-token-of-sbx-sprocket-1' };
  const ENDS_BY = 1_900_000_000;

  /** A running session whose runner reported a link to port 5173, and its links' routes. */
  async function linked(environment: Record<string, string> = { SANDBOX_LINKS_URL }) {
    const running = await sessionRunning(environment);
    const { app, sessionId, runner } = running;
    const reported = await runner.update({
      link: { port: 5173, url: LINK_URL, headers: LINK_HEADERS, endsBy: ENDS_BY },
    });
    expect(reported.status).toBe(204);
    const links = (headers: Headers) =>
      app.request(`/api/cloud-sessions/${sessionId}/links`, { headers });
    const address = (headers: Headers, port: string | number = 5173) =>
      app.request(`/api/cloud-sessions/${sessionId}/links/${port}/address`, {
        method: 'POST',
        headers,
      });
    const share = (headers: Headers, scope: string, port: string | number = 5173) =>
      app.request(`/api/cloud-sessions/${sessionId}/links/${port}/scope`, {
        method: 'PUT',
        headers,
        body: JSON.stringify({ scope }),
      });
    const route = (personId: string, port: string | number = 5173, headers = asGateway()) =>
      app.request(`/api/gateway/sessions/${sessionId}/links/${port}?personId=${personId}`, {
        headers,
      });
    await waitFor(async () => {
      const listed = await links(running.person.headers);
      expect(await answerOf(getCloudSessionLinks, listed)).toMatchObject({
        links: [{ port: 5173 }],
      });
    });
    return { ...running, links, address, share, route };
  }

  it("lists the runner's link at its own origin, never the sandbox's, the person's to open and share", async () => {
    const { person, sessionId, links, route } = await linked();
    const listed = await links(person.headers);
    expect(listed.status).toBe(200);
    expect(listed.headers.get('cache-control')).toBe('no-store');
    const body = await answerOf(getCloudSessionLinks, listed);
    expect(body).toEqual({
      links: [
        {
          port: 5173,
          url: `http://${sessionId}-5173.links.localhost:3200`,
          scope: 'person',
          endsBy: ENDS_BY,
          state: 'open',
          canShare: true,
        },
      ],
    });
    expect(JSON.stringify(body)).not.toContain('e2b.app');
    expect(JSON.stringify(body)).not.toContain(LINK_HEADERS['e2b-traffic-access-token']);
    const routed = await route(person.personId);
    expect(routed.status).toBe(200);
    expect(routed.headers.get('cache-control')).toBe('no-store');
    expect(await answerOf(getGatewaySandboxLink, routed)).toEqual({
      url: LINK_URL,
      headers: LINK_HEADERS,
    });
  });

  it("gives the person a link's address with a grant of its own, signed with the pass key", async () => {
    const { person, sessionId, address } = await linked();
    const answered = await address(person.headers);
    expect(answered.status).toBe(200);
    expect(answered.headers.get('cache-control')).toBe('no-store');
    const { url, expiresAt } = (await answerOf(postCloudSessionLinkAddress, answered)) as {
      url: string;
      expiresAt: number;
    };
    const opened = new URL(url);
    expect(opened.origin).toBe(`http://${sessionId}-5173.links.localhost:3200`);
    expect(opened.pathname).toBe('/');
    const grant = opened.searchParams.get('consola_link_grant') ?? '';
    const [header = '', payload = '', signature = ''] = grant.split('.');
    const decoded = (part: string) =>
      JSON.parse(Buffer.from(part, 'base64url').toString('utf8')) as Record<string, unknown>;
    // Neither a pass nor an app document's grant: a `typ` and an `aud` of its own.
    expect(decoded(header)).toEqual({ alg: 'EdDSA', typ: 'consola-sandbox-link+jwt' });
    const claims = decoded(payload);
    expect(claims).toMatchObject({
      aud: 'consola-sandbox-link',
      sub: person.personId,
      sid: sessionId,
      port: 5173,
    });
    expect(Number(claims.exp) - Number(claims.iat)).toBe(60);
    expect(expiresAt).toBe(claims.exp);
    // Signed with the pass key, as the gateway checks it with the public half.
    const publicKey = createPublicKey(createPrivateKey({ key: passJwk, format: 'jwk' }));
    expect(
      verify(
        null,
        Buffer.from(`${header}.${payload}`),
        publicKey,
        Buffer.from(signature, 'base64url'),
      ),
    ).toBe(true);
  });

  it('opens to a teammate only once the person shared it, never to another workspace, and to nobody removed', async () => {
    const { person, links, address, share, route } = await linked();
    const teammate = await harness.member('member', { workspace: person.workspaceId });
    const outsider = await harness.member('owner');

    // Before: the teammate sees neither the session nor the link.
    expect((await links(teammate.headers)).status).toBe(404);
    expect((await address(teammate.headers)).status).toBe(404);
    expect(await answerOf(getGatewaySandboxLink, await route(teammate.personId))).toEqual({
      error: 'not_found',
    });

    // Only the session's person shares: the teammate cannot, whatever their role.
    await harness.setRole(teammate.personId, person.workspaceId, 'admin');
    const refused = await share(teammate.headers, 'workspace');
    expect(refused.status).toBe(404);
    expect(await answerOf(putCloudSessionLinkScope, refused)).toEqual({ error: 'not_found' });
    const shared = await share(person.headers, 'workspace');
    expect(shared.status).toBe(200);
    expect(await answerOf(putCloudSessionLinkScope, shared)).toMatchObject({
      port: 5173,
      scope: 'workspace',
      canShare: true,
    });

    // After: the teammate opens it; someone of another workspace still cannot.
    expect((await address(teammate.headers)).status).toBe(200);
    expect((await route(teammate.personId)).status).toBe(200);
    expect((await address(outsider.headers)).status).toBe(404);
    expect((await route(outsider.personId)).status).toBe(404);

    // Removed, the teammate gets no address (not a member) and the gateway no route, read live.
    await harness.removeMember(teammate.personId, person.workspaceId);
    expect((await address(teammate.headers)).status).toBe(403);
    expect((await route(teammate.personId)).status).toBe(404);

    // Taken back: the person's alone again.
    const narrowed = await share(person.headers, 'person');
    expect(await answerOf(putCloudSessionLinkScope, narrowed)).toMatchObject({ scope: 'person' });
  });

  it('ends with its session, for everyone, and can no longer be shared', async () => {
    const { app, person, sessionId, runner, links, address, share, route } = await linked();
    expect((await runner.update({ status: 'stopped' })).status).toBe(204);
    await waitFor(async () => {
      const read = await app.request(`/api/cloud-sessions/${sessionId}`, {
        headers: person.headers,
      });
      expect(await answerOf(getCloudSession, read)).toMatchObject({ status: 'stopped' });
    });
    expect(await answerOf(getCloudSessionLinks, await links(person.headers))).toMatchObject({
      links: [{ port: 5173, state: 'ended', canShare: false }],
    });
    expect((await address(person.headers)).status).toBe(404);
    expect((await route(person.personId)).status).toBe(404);
    const late = await share(person.headers, 'workspace');
    expect(late.status).toBe(409);
    expect(await answerOf(putCloudSessionLinkScope, late)).toEqual({ error: 'link_ended' });
  });

  it('refuses a port no link names, a body that is no scope, and a gateway with no secret or person', async () => {
    const { app, person, address, share, route } = await linked();
    for (const port of ['0', '080', '65536', 'x', '3000']) {
      const none = await address(person.headers, port);
      expect([port, none.status]).toEqual([port, 404]);
      expect(await answerOf(postCloudSessionLinkAddress, none)).toEqual({ error: 'not_found' });
    }
    const wrong = await share(person.headers, 'public');
    expect(wrong.status).toBe(400);
    expect(await answerOf(putCloudSessionLinkScope, wrong)).toEqual({ error: 'invalid_request' });
    expect((await route(person.personId, 'x')).status).toBe(404);
    const noPerson = await route('');
    expect(noPerson.status).toBe(400);
    expect(await answerOf(getGatewaySandboxLink, noPerson)).toEqual({ error: 'invalid_request' });
    const noSecret = await route(person.personId, 5173, asGateway('another-secret'));
    expect(noSecret.status).toBe(401);
    expect(await answerOf(getGatewaySandboxLink, noSecret)).toEqual({ error: 'gateway_refused' });
    // An id no link's label holds is none, never a failure the gateway would ask again about.
    for (const odd of ['s%00', 'S-Upper', `s${'x'.repeat(64)}`]) {
      const none = await app.request(
        `/api/gateway/sessions/${odd}/links/5173?personId=${person.personId}`,
        { headers: asGateway() },
      );
      expect([odd, none.status]).toEqual([odd, 404]);
      const asked = await app.request(`/api/cloud-sessions/${odd}/links/5173/address`, {
        method: 'POST',
        headers: person.headers,
      });
      expect([odd, asked.status]).toEqual([odd, 404]);
    }
  });

  it('says the deployment serves no links without SANDBOX_LINKS_URL', async () => {
    const { app, person, sessionId } = await sessionRunning();
    const listed = await app.request(`/api/cloud-sessions/${sessionId}/links`, {
      headers: person.headers,
    });
    expect(listed.status).toBe(503);
    expect(await answerOf(getCloudSessionLinks, listed)).toEqual({ error: 'no_link_origin' });
  });

  it("never logs a link's address or its sandbox's credential", async () => {
    const logs = captureLogs();
    const { person, address, route } = await linked();
    await address(person.headers);
    await route(person.personId);
    expect(logs()).not.toContain(LINK_HEADERS['e2b-traffic-access-token']);
    expect(logs()).not.toContain('consola_link_grant');
  });
});
