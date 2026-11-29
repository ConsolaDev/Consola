import { createHash, createHmac, generateKeyPairSync, hkdfSync, randomBytes } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import { readCellMessage } from '@consola/runner-protocol';
import type { CellMessage } from '@consola/runner-protocol';
import { serve } from '@hono/node-server';
import WebSocket from 'ws';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ZodType } from 'zod';
import {
  getCloudSession,
  listCloudSessions,
  postCloudSession,
  postCloudSessionAppDocumentAddress,
  postCloudSessionPass,
} from './company/adapters/http/contract.js';
import {
  GATEWAY_SOCKET_CHECK_PATH,
  getGatewayAppDocument,
  getGatewayRoute,
  postGatewaySocketCheck,
} from './company/adapters/http/gatewayContract.js';
import type { ROUTES } from './compose.js';
import { startApi } from './testing/harness.js';
import type { Harness, Member, Restarted } from './testing/harness.js';

// The session gateway's routes on the app as `main.ts` composes it (`startApi`, through
// `composeApi`), with a runner on a real socket that reports its session's host and the headers
// its sandbox needs, as `consola-runner` does: the route the gateway is given, the check of
// the sockets it holds, and the address a person's pages are given instead of the sandbox's.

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

type Running = {
  app: Restarted['app'];
  person: Member;
  sessionId: string;
  runner: WebSocket;
  received: CellMessage[];
};

/**
 * The app with a runner serving `person`'s workspace and a gateway configured, served on a real
 * port, its runner connected and saying hello, and a session `person` started reported running at
 * `HOST_URL`, needing `HOST_HEADERS`.
 */
async function sessionRunning(environment: Record<string, string> = {}): Promise<Running> {
  const person = await harness.member('member');
  const restarted = await harness.restart({
    RUNNER_SECRET,
    RUNNER_WORKSPACE_ID: person.workspaceId,
    PASS_PRIVATE_KEY: JSON.stringify(passJwk),
    SESSION_SECRETS_KEY: randomBytes(32).toString('base64'),
    GATEWAY_SECRET,
    SESSION_GATEWAY_URL,
    ...environment,
  });
  const server = await new Promise<ReturnType<typeof serve>>((resolve) => {
    const started = serve({ fetch: restarted.app.fetch, hostname: '127.0.0.1', port: 0 }, () =>
      resolve(started),
    );
    restarted.api.injectWebSocket(started);
  });
  closeServer = () =>
    new Promise<void>((done) => {
      restarted.api.closeRunnerSockets();
      server.close(() => done());
    });
  const port = (server.address() as AddressInfo).port;

  const received: CellMessage[] = [];
  const runner = new WebSocket(`ws://127.0.0.1:${port}/api/runner`, {
    headers: { authorization: `Bearer ${RUNNER_SECRET}` },
  });
  runner.on('message', (data) => {
    const read = readCellMessage(JSON.parse(String(data)));
    if (read.ok) received.push(read.value);
  });
  await new Promise((resolve) => runner.once('open', resolve));
  runner.send(
    JSON.stringify({
      type: 'hello',
      runnerId: 'runner-1',
      repositories: ['sprocket/catalog-portal'],
      harnesses: ['claude'],
      runningSessionIds: [],
      endedSessions: [],
    }),
  );
  await waitFor(async () => {
    const options = await restarted.app.request('/api/cloud-sessions/options', {
      headers: person.headers,
    });
    expect(options.status).toBe(200);
  });
  const started = await restarted.app.request('/api/cloud-sessions', {
    method: 'POST',
    headers: person.headers,
    body: JSON.stringify({ repository: 'sprocket/catalog-portal', harness: 'claude' }),
  });
  expect(started.status).toBe(201);
  const { id: sessionId } = (await answerOf(postCloudSession, started)) as { id: string };
  await waitFor(() => expect(received).toHaveLength(1));
  runner.send(
    JSON.stringify({
      type: 'session.update',
      sessionId,
      status: 'running',
      hostUrl: HOST_URL,
      hostHeaders: HOST_HEADERS,
    }),
  );
  await waitFor(async () => {
    const read = await restarted.app.request(`/api/cloud-sessions/${sessionId}`, {
      headers: person.headers,
    });
    expect(await answerOf(getCloudSession, read)).toMatchObject({ status: 'running' });
  });
  return { app: restarted.app, person, sessionId, runner, received };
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
    const { app, person, sessionId, runner, received } = await sessionRunning();
    const document = {
      attachmentId: `${sessionId}-html-1`,
      sha256,
      bytes: Buffer.byteLength(HTML, 'utf8'),
      csp: { connectDomains: ['https://catalog-portal.sprocket.test'] },
    };
    const chunk = (index: number, text: string) => ({ sha256, index, text });
    runner.send(
      JSON.stringify({
        type: 'record.batch',
        sessionId,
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
      }),
    );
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
    await waitFor(() => expect(received.some((m) => m.type === 'record.ack')).toBe(true));
    expect((await documentOf(document.attachmentId)).status).toBe(404);
    runner.send(
      JSON.stringify({
        type: 'record.seal',
        sessionId,
        sequence: 1,
        end: { endedAt: '2026-11-29T10:05:00.000Z', cutOff: null },
      }),
    );
    await waitFor(() =>
      expect(received.some((m) => m.type === 'record.ack' && m.sequence === 1)).toBe(true),
    );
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
    const { app, person, sessionId, runner, received } = await sessionRunning({
      APP_DOCUMENTS_URL: 'http://{session}.apps.localhost:3200',
    });
    const attachmentId = `${sessionId}-html-1`;
    runner.send(
      JSON.stringify({
        type: 'record.batch',
        sessionId,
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
      }),
    );
    runner.send(
      JSON.stringify({
        type: 'record.seal',
        sessionId,
        sequence: 1,
        end: { endedAt: '2026-11-29T10:05:00.000Z', cutOff: null },
      }),
    );
    await waitFor(() =>
      expect(received.some((m) => m.type === 'record.ack' && m.sequence === 1)).toBe(true),
    );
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
