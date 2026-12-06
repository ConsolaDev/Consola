import { createHash } from 'node:crypto';
import { OpenAPIHono } from '@hono/zod-openapi';
import { HTTPException } from 'hono/http-exception';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ZodType } from 'zod';
import {
  APP_DOCUMENT_GRANT_PARAM,
  conversationRecordHead,
  readAppDocumentGrantClaims,
} from '@consola/runner-protocol';
import type { AppDocumentGrantClaims } from '@consola/runner-protocol';
import { applyRunnerUpdate } from '../../application/cloudSessions.js';
import { receiveRecordMessage, socketWriter } from '../../application/sessionRecords.js';
import type {
  AppDocumentAddressPorts,
  CloudSessionPorts,
  Offer,
  PassSigner,
  RunnerChannel,
  SessionPool,
} from '../../application/ports.js';
import { fakeMembership } from '../../application/membership.test-helpers.js';
import { fakePool, REFUSED_BY } from '../../application/sessionPool.test-helpers.js';
import type { FakeFacts } from '../../application/sessionPool.test-helpers.js';
import type { SignedInPerson } from '../../domain/caller.js';
import { belongsToRunner } from '../../domain/cloudSession.js';
import type { StartRefusal, Waiting } from '../../domain/runnerLease.js';
import type { Database } from '../persistence/database.js';
import { createCloudSessionStore } from '../persistence/cloudSessions.js';
import { createConversationRecordStore } from '../persistence/conversationRecords.js';
import { createSandboxLinkStore } from '../persistence/sandboxLinks.js';
import { openTestDatabase } from '../persistence/database.test-helpers.js';
import { socketPool } from '../runner/socketPool.js';
import type { COMPANY_ROUTES } from './app.js';
import { requireCaller, WORKSPACE_HEADER } from './caller.js';
import { cloudSessionRoutes } from './cloudSessions.js';
import {
  getCloudSession,
  getCloudSessionOptions,
  getCloudSessionRecord,
  listCloudSessions,
  postCloudSession,
  postCloudSessionAppDocumentAddress,
  postCloudSessionPass,
  postCloudSessionStop,
} from './contract.js';

let db: Database;
let close: () => Promise<void>;
beforeEach(async () => {
  ({ db, close } = await openTestDatabase());
});
afterEach(async () => {
  await close();
});

type ContractRoute = (typeof COMPANY_ROUTES)[number];
type DeclaredAnswer = { content?: Record<string, { schema: ZodType }> };

/**
 * The body of `response`, read with the schema `route` declares for its status, as the HTTP suite
 * reads every answer: a status the contract does not name, or a body with a field
 * its strict schema does not, fails the test.
 */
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

const offer: Offer = {
  runnerId: 'runner-1',
  repositories: ['sprocket/catalog-portal'],
  harnesses: ['claude'],
};

/** Signs nothing: the pass is a stand-in the test can find in what the route answers. */
const passes: PassSigner = { sign: async (claims) => `pass-for-${claims.sid}-until-${claims.exp}` };

/** A session's app origin, as the gateway's addresses make it: its id and a stand-in tag. */
const appOrigin = (sessionId: string) =>
  `http://${sessionId}-0123456789abcdef0123.apps.localhost:3200`;

/**
 * The app's saved app documents, as `compose.ts` wires them, with a grant that is its claims as
 * JSON, so a test reads back what was granted.
 */
const appDocuments: NonNullable<AppDocumentAddressPorts['appDocuments']> = {
  origins: { originOf: appOrigin },
  grants: { sign: async (claims: AppDocumentGrantClaims) => JSON.stringify(claims) },
};

/**
 * An app as the composition builds one around company's routes: a body of the wrong shape is
 * 400 `invalid_request`, one that is not JSON 400 too, and one without a JSON content type 415,
 * as the front door answers them.
 */
function frontDoor(): OpenAPIHono {
  const app = new OpenAPIHono({
    defaultHook: (result, c) =>
      result.success ? undefined : c.json({ error: 'invalid_request' } as const, 400),
  });
  app.onError((error, c) => {
    if (error instanceof HTTPException && error.status === 400) {
      return c.json({ error: 'invalid_request' }, 400);
    }
    if (error instanceof HTTPException && error.status === 415) {
      return c.json({ error: 'unsupported_media_type' }, 415);
    }
    throw error;
  });
  return app;
}

/** The app, asked as the page that shows the asking person's workspace asks it. */
type App = { request(path: string, init?: RequestInit): Promise<Response> };

function build(
  connected: Offer | null = offer,
  passSigner: PassSigner | null = passes,
  documents: AppDocumentAddressPorts['appDocuments'] = appDocuments,
  onPool?: SessionPool,
) {
  let next = 0;
  const channel: RunnerChannel = {
    connected: () => connected,
    startSession: vi.fn(async () => {}),
    stopSession: vi.fn(async () => {}),
  };
  const ports: CloudSessionPorts = {
    sessions: createCloudSessionStore(db),
    pool: onPool ?? socketPool(channel),
    ids: { newId: () => `session-${++next}` },
    clock: { nowSeconds: () => 1000 },
    passes: passSigner,
    hosts: { sendFollowUp: async () => 'failed' },
    sessionSecrets: null,
    gateway: null,
    report: () => {},
  };
  // The routes behind the real caller check: who is signed in, with which workspace active, is
  // whoever the test says, a member there, and every request names that workspace as shown.
  const membership = fakeMembership();
  let who: SignedInPerson | null = {
    personId: 'person-1',
    sessionId: 'session-1',
    activeWorkspaceId: 'acme',
  };
  const as = (personId: string, workspaceId = 'acme') => {
    membership.put(workspaceId, personId, 'member');
    who = { personId, sessionId: `session-of-${personId}`, activeWorkspaceId: workspaceId };
  };
  as('person-1');
  const router = frontDoor();
  const caller = requireCaller({ whoIsAsking: async () => who, membership });
  const records = createConversationRecordStore(db);
  cloudSessionRoutes(router, {
    caller,
    ports,
    records,
    appDocuments: documents,
    links: createSandboxLinkStore(db),
    sandboxLinks: null,
  });
  const app: App = {
    async request(path, init = {}) {
      const headers = new Headers(init.headers);
      if (!headers.has(WORKSPACE_HEADER)) {
        headers.set(WORKSPACE_HEADER, who?.activeWorkspaceId ?? '');
      }
      return router.request(path, { ...init, headers });
    },
  };
  return {
    app,
    router,
    ports,
    records,
    channel,
    membership,
    as,
    signOut: () => {
      who = null;
    },
  };
}

const post = (app: App, path: string, body?: unknown) =>
  app.request(path, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  });

const valid = { repository: 'sprocket/catalog-portal', harness: 'claude' };

describe('the caller check', () => {
  it("answers requireCaller's refusals before any route runs, starting nothing", async () => {
    const { app, router, membership, as, signOut, channel } = build();
    const start = { method: 'POST', headers: { 'content-type': 'application/json' } };
    const ask = (headers: Record<string, string>) =>
      router.request('/api/cloud-sessions', {
        ...start,
        headers: { ...start.headers, ...headers },
        body: JSON.stringify(valid),
      });

    // No workspace shown: the page does not say which it shows.
    let response = await ask({});
    expect([response.status, await answerOf(postCloudSession, response)]).toEqual([
      400,
      { error: 'invalid_request' },
    ]);
    // Another tab switched the session's workspace.
    response = await ask({ [WORKSPACE_HEADER]: 'sprocket' });
    expect([response.status, await answerOf(postCloudSession, response)]).toEqual([
      409,
      { error: 'workspace_switched' },
    ]);
    // No longer a member of the workspace the session has active.
    membership.remove('acme', 'person-1');
    response = await app.request('/api/cloud-sessions', {
      ...start,
      body: JSON.stringify(valid),
    });
    expect([response.status, await answerOf(postCloudSession, response)]).toEqual([
      403,
      { error: 'not_a_member' },
    ]);
    as('person-1');
    signOut();
    response = await ask({ [WORKSPACE_HEADER]: 'acme' });
    expect([response.status, await answerOf(postCloudSession, response)]).toEqual([
      401,
      { error: 'signed_out' },
    ]);
    expect(channel.startSession).not.toHaveBeenCalled();
  });

  it('serves no path but its routes', async () => {
    const { app } = build();
    expect((await app.request('/api/cloud-sessions/session-1/nothing')).status).toBe(404);
  });
});

describe('GET /api/cloud-sessions/options', () => {
  it('answers what the runner offers', async () => {
    const { app } = build();
    const response = await app.request('/api/cloud-sessions/options');
    expect(response.status).toBe(200);
    expect(await answerOf(getCloudSessionOptions, response)).toEqual({
      repositories: ['sprocket/catalog-portal'],
      harnesses: ['claude'],
    });
  });

  it('is 503 no_runner without one', async () => {
    const response = await build(null).app.request('/api/cloud-sessions/options');
    expect(response.status).toBe(503);
    expect(await answerOf(getCloudSessionOptions, response)).toEqual({ error: 'no_runner' });
  });
});

describe('POST /api/cloud-sessions', () => {
  it('is 201 with the session, and starts it once', async () => {
    const { app, channel } = build();
    const response = await post(app, '/api/cloud-sessions', valid);
    expect(response.status).toBe(201);
    expect(await answerOf(postCloudSession, response)).toMatchObject({
      id: 'session-1',
      status: 'starting',
      repository: 'sprocket/catalog-portal',
      harness: 'claude',
      workspaceId: 'acme',
      personId: 'person-1',
    });
    expect(channel.startSession).toHaveBeenCalledTimes(1);
  });

  it('is 503 {"error":"no_runner"} with no runner, and leaves no row', async () => {
    const { app } = build(null);
    const response = await post(app, '/api/cloud-sessions', valid);
    expect(response.status).toBe(503);
    expect(await answerOf(postCloudSession, response.clone())).toEqual({ error: 'no_runner' });
    expect(await response.text()).toBe('{"error":"no_runner"}');
    const listed = await app.request('/api/cloud-sessions');
    expect(await answerOf(listCloudSessions, listed)).toEqual([]);
  });

  it.each([
    ['repository_not_offered', { ...valid, repository: 'sprocket/other' }],
    ['harness_not_offered', { ...valid, harness: 'codex' }],
  ])('is 400 %s and sends nothing', async (code, body) => {
    const { app, channel } = build();
    const response = await post(app, '/api/cloud-sessions', body);
    expect(response.status).toBe(400);
    expect(await answerOf(postCloudSession, response)).toEqual({ error: code });
    expect(channel.startSession).not.toHaveBeenCalled();
  });

  it.each([
    ['not JSON', '{nope'],
    ['an empty body', ''],
    ['an array', '[]'],
    ['missing the harness', '{"repository":"sprocket/catalog-portal"}'],
    ['a harness no runner runs', '{"repository":"sprocket/catalog-portal","harness":"cursor"}'],
    ['a repository that is no owner/name', '{"repository":"sprocket","harness":"claude"}'],
    ['a repository named for a dot folder', '{"repository":"sprocket/.git","harness":"claude"}'],
    [
      'carrying a workspace id',
      '{"repository":"sprocket/catalog-portal","harness":"claude","workspaceId":"sprocket"}',
    ],
  ])('is 400 invalid_request for %s, sending nothing', async (_name, body) => {
    const { app, channel } = build();
    const response = await post(app, '/api/cloud-sessions', body);
    expect(response.status).toBe(400);
    expect(await answerOf(postCloudSession, response)).toEqual({ error: 'invalid_request' });
    expect(channel.startSession).not.toHaveBeenCalled();
  });

  it('is 415 unsupported_media_type for a body not sent as JSON, sending nothing', async () => {
    const { app, channel } = build();
    for (const headers of [
      { 'content-type': 'text/plain' },
      { 'content-type': 'application/xml' },
    ]) {
      const response = await app.request('/api/cloud-sessions', {
        method: 'POST',
        headers,
        body: JSON.stringify(valid),
      });
      expect(response.status).toBe(415);
      expect(await answerOf(postCloudSession, response)).toEqual({
        error: 'unsupported_media_type',
      });
    }
    expect(channel.startSession).not.toHaveBeenCalled();
  });
});

describe('listing and reading', () => {
  it('lists the caller’s sessions, newest first', async () => {
    const { app, as } = build();
    await post(app, '/api/cloud-sessions', valid);
    as('person-2');
    await post(app, '/api/cloud-sessions', valid);
    as('person-1');
    const listed = (await answerOf(
      listCloudSessions,
      await app.request('/api/cloud-sessions'),
    )) as Array<{ id: string }>;
    expect(listed.map((s) => s.id)).toEqual(['session-1']);
  });

  it('is 404 not_found for anything not the caller’s own', async () => {
    const { app, as } = build();
    await post(app, '/api/cloud-sessions', valid);
    const own = await app.request('/api/cloud-sessions/session-1');
    expect(own.status).toBe(200);
    expect(await answerOf(getCloudSession, own)).toMatchObject({ id: 'session-1' });
    for (const [person, workspace] of [
      ['person-2', 'acme'],
      ['person-1', 'sprocket'],
    ] as const) {
      as(person, workspace);
      const response = await app.request('/api/cloud-sessions/session-1');
      expect(response.status).toBe(404);
      expect(await answerOf(getCloudSession, response)).toEqual({ error: 'not_found' });
    }
    const unknown = await app.request('/api/cloud-sessions/unknown');
    expect(unknown.status).toBe(404);
    expect(await answerOf(getCloudSession, unknown)).toEqual({ error: 'not_found' });
  });
});

describe('agent runs', () => {
  /** An agent run an automation started in Acme, as `startAgentRun` records it, and reported on. */
  async function anAgentRun(ports: CloudSessionPorts) {
    await ports.sessions.insert({
      id: 'run-1',
      workspaceId: 'acme',
      personId: null,
      repository: 'sprocket/catalog-portal',
      harness: 'claude',
      status: 'starting',
      title: 'review-pull-requests · sprocket/catalog-portal#7 Price the catalog in euros',
      hostUrl: null,
      error: null,
      errorCode: null,
      runnerId: 'runner-1',
      createdAt: 2000,
      endedAt: null,
      origin: {
        kind: 'automation',
        factoryId: 'factory-1',
        factoryName: 'Reviews',
        automation: 'review-pull-requests',
        agent: 'orchestrator',
        item: {
          kind: 'pull_request',
          repository: 'sprocket/catalog-portal',
          number: 7,
          url: 'https://github.com/sprocket/catalog-portal/pull/7',
          title: 'Price the catalog in euros',
          headSha: 'a'.repeat(40),
        },
      },
      agentRun: null,
    });
    await applyRunnerUpdate(
      ports,
      (session) => belongsToRunner(session, { workspaceId: 'acme', runnerId: 'runner-1' }),
      {
        type: 'session.update',
        sessionId: 'run-1',
        status: 'running',
        agentRun: {
          state: 'working',
          summary: 'Dispatched a review.',
          agents: [{ id: 'c-1', agent: 'review', status: 'working' }],
        },
      },
    );
  }

  it("are no one's sessions: the list holds a person's own, in the contract's shape", async () => {
    const { app, ports, as } = build();
    await post(app, '/api/cloud-sessions', valid);
    await anAgentRun(ports);
    as('person-2');
    const listed = await app.request('/api/cloud-sessions');
    expect(listed.status).toBe(200);
    // An agent run is a run of the Runs pages, whose page opens its session as its conversation.
    expect(await answerOf(listCloudSessions, listed)).toEqual([]);
    as('person-1');
    const own = (await answerOf(
      listCloudSessions,
      await app.request('/api/cloud-sessions'),
    )) as Array<{
      id: string;
      origin: unknown;
      agentRun: unknown;
    }>;
    expect(own.map((s) => s.id)).toEqual(['session-1']);
    expect(own[0]).toMatchObject({ origin: null, agentRun: null });
  });

  it("are read by any member in the contract's shape, the runner's report included", async () => {
    const { app, ports, as } = build();
    await anAgentRun(ports);
    as('person-2');
    const read = await app.request('/api/cloud-sessions/run-1');
    expect(await answerOf(getCloudSession, read)).toEqual(
      expect.objectContaining({
        id: 'run-1',
        personId: null,
        status: 'running',
        origin: expect.objectContaining({
          automation: 'review-pull-requests',
          agent: 'orchestrator',
        }),
        agentRun: {
          state: 'working',
          summary: 'Dispatched a review.',
          agents: [{ id: 'c-1', agent: 'review', status: 'working' }],
        },
      }),
    );
  });

  it('are read and stopped by any member, and never by another workspace', async () => {
    const { app, ports, as, channel } = build();
    await anAgentRun(ports);
    as('person-2');
    const read = await app.request('/api/cloud-sessions/run-1');
    expect(read.status).toBe(200);
    expect(await answerOf(getCloudSession, read)).toMatchObject({ id: 'run-1', personId: null });
    const stopped = await post(app, '/api/cloud-sessions/run-1/stop');
    expect(stopped.status).toBe(202);
    expect(await answerOf(postCloudSessionStop, stopped)).toMatchObject({ status: 'stopped' });
    expect(channel.stopSession).toHaveBeenCalledWith('runner-1', 'run-1');
    as('person-2', 'sprocket');
    const elsewhere = await app.request('/api/cloud-sessions/run-1');
    expect(elsewhere.status).toBe(404);
    expect(await answerOf(getCloudSession, elsewhere)).toEqual({ error: 'not_found' });
  });
});

describe('GET /api/cloud-sessions/:id/record', () => {
  const RUNNER = { workspaceId: 'acme', runnerId: 'runner-1' };
  const head = (threadId: string) =>
    conversationRecordHead({ threadId, startedAt: '2026-11-28T10:00:00.000Z' });

  /** The record's messages, as runner-1 sends them, kept as the runner socket keeps them. */
  function copying(setup: ReturnType<typeof build>) {
    const ports = {
      sessions: setup.ports.sessions,
      clock: setup.ports.clock,
      records: setup.records,
      report: () => {},
      sha256: (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex'),
    };
    return (message: Parameters<typeof receiveRecordMessage>[2]) =>
      receiveRecordMessage(ports, socketWriter(RUNNER), message);
  }

  const read = async (app: App, id = 'session-1') => {
    const response = await app.request(`/api/cloud-sessions/${id}/record`);
    return { status: response.status, body: await answerOf(getCloudSessionRecord, response) };
  };

  it('says none, then copying, then the record its runner sealed, as its sealer wrote it', async () => {
    const setup = build();
    const { app } = setup;
    await post(app, '/api/cloud-sessions', valid);
    const send = copying(setup);
    expect(await read(app)).toEqual({ status: 200, body: { state: 'none' } });

    const event = { kind: 'message', text: 'Price the catalog in euros', at: '\u0000' };
    await send({
      type: 'record.batch',
      sessionId: 'session-1',
      sequence: 0,
      part: { head: head('session-1'), events: [event], appDocuments: [] },
    });
    expect(await read(app)).toEqual({ status: 200, body: { state: 'copying' } });

    await send({
      type: 'record.seal',
      sessionId: 'session-1',
      sequence: 1,
      end: { endedAt: '2026-11-28T10:15:00.000Z', cutOff: null },
    });
    expect(await read(app)).toEqual({
      status: 200,
      body: {
        state: 'sealed',
        sealedBy: 'runner',
        refusal: null,
        record: {
          ...head('session-1'),
          events: [event],
          appDocuments: [],
          endedAt: '2026-11-28T10:15:00.000Z',
          cutOff: null,
        },
        droppedAppDocuments: [],
      },
    });
  });

  it("names the app documents the record leaves out, and serves an agent run's to any member", async () => {
    const setup = build();
    const { app, ports, as } = setup;
    await ports.sessions.insert({
      id: 'run-1',
      workspaceId: 'acme',
      personId: null,
      repository: null,
      harness: 'claude',
      status: 'running',
      title: 'Reviews · Slack: price the catalog',
      hostUrl: null,
      error: null,
      errorCode: null,
      runnerId: 'runner-1',
      createdAt: 2000,
      endedAt: null,
      origin: {
        kind: 'slack',
        factoryId: 'factory-1',
        factoryName: 'Reviews',
        agent: 'orchestrator',
        via: 'dm',
        message: {
          teamId: 'T1',
          channelId: 'D1',
          threadTs: '1.1',
          messageTs: '1.1',
          permalink: 'https://sprocket.slack.com/archives/D1/p11',
          title: 'price the catalog',
        },
      },
      agentRun: null,
    });
    const send = copying(setup);
    await send({
      type: 'record.batch',
      sessionId: 'run-1',
      sequence: 0,
      part: { head: head('run-1'), events: [], appDocuments: [{ attachmentId: 'a-1' }] },
    });
    await send({
      type: 'record.seal',
      sessionId: 'run-1',
      sequence: 1,
      end: { endedAt: '2026-11-28T10:15:00.000Z', cutOff: null },
    });
    as('person-2');
    const { status, body } = await read(app, 'run-1');
    expect(status).toBe(200);
    expect(body).toMatchObject({
      state: 'sealed',
      record: { threadId: 'run-1', appDocuments: [] },
      droppedAppDocuments: [{ index: 0, reason: expect.stringMatching(/sha256/) }],
    });
  });

  /** A sealed record of session-1: one batch holding `event`, then the runner's seal. */
  async function sealedRecord(setup: ReturnType<typeof build>, event: unknown) {
    await post(setup.app, '/api/cloud-sessions', valid);
    const send = copying(setup);
    await send({
      type: 'record.batch',
      sessionId: 'session-1',
      sequence: 0,
      part: { head: head('session-1'), events: [event], appDocuments: [] },
    });
    await send({
      type: 'record.seal',
      sessionId: 'session-1',
      sequence: 1,
      end: { endedAt: '2026-11-28T10:15:00.000Z', cutOff: null },
    });
  }

  it('serves a sealed record as the very text it keeps, spliced in, which the contract reads', async () => {
    const setup = build();
    const event = { text: 'Price the catalog in euros', nul: '\u0000', lone: '\ud800', n: 1e21 };
    await sealedRecord(setup, event);
    const stored = await setup.records.recordTextOf('acme', 'session-1');
    if (stored === null) throw new Error('the record is not sealed');

    const response = await setup.app.request('/api/cloud-sessions/session-1/record');
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toMatch(/^application\/json/);
    expect(response.headers.get('etag')).toBe('"record-1-2"');
    expect(response.headers.get('cache-control')).toBe('private, immutable');
    const text = await response.text();
    // Byte for byte what the store holds, never parsed and written again.
    expect(text.endsWith(`,"record":${stored}}`)).toBe(true);
    const body = getCloudSessionRecord.responses[200].content['application/json'].schema.parse(
      JSON.parse(text),
    );
    expect(body).toEqual({
      state: 'sealed',
      sealedBy: 'runner',
      refusal: null,
      droppedAppDocuments: [],
      record: expect.objectContaining({ threadId: 'session-1', events: [event] }),
    });
  });

  it('answers a read that names the sealed record by its tag with 304 and no body', async () => {
    const setup = build();
    await sealedRecord(setup, { text: 'hello' });
    const ask = (ifNoneMatch: string) =>
      setup.app.request('/api/cloud-sessions/session-1/record', {
        headers: { 'if-none-match': ifNoneMatch },
      });
    for (const named of ['"record-1-2"', 'W/"record-1-2"', '"other", "record-1-2"', '*']) {
      const response = await ask(named);
      expect([named, response.status]).toEqual([named, 304]);
      expect(response.headers.get('etag')).toBe('"record-1-2"');
      expect(response.headers.get('cache-control')).toBe('private, immutable');
      expect(await answerOf(getCloudSessionRecord, response)).toBeUndefined();
    }
    // Another tag, as an answer of another shape would carry, is answered whole.
    const stale = await ask('"record-0-2"');
    expect(stale.status).toBe(200);
    expect(await answerOf(getCloudSessionRecord, stale)).toMatchObject({ state: 'sealed' });
  });

  it('gives a record that can still change no tag, and never a 304', async () => {
    const setup = build();
    await post(setup.app, '/api/cloud-sessions', valid);
    for (const step of ['none', 'copying'] as const) {
      if (step === 'copying') {
        await copying(setup)({
          type: 'record.batch',
          sessionId: 'session-1',
          sequence: 0,
          part: { head: head('session-1'), events: [], appDocuments: [] },
        });
      }
      const response = await setup.app.request('/api/cloud-sessions/session-1/record', {
        headers: { 'if-none-match': '*' },
      });
      expect(response.status).toBe(200);
      expect(response.headers.get('etag')).toBeNull();
      expect(response.headers.get('cache-control')).toBeNull();
      expect(await answerOf(getCloudSessionRecord, response)).toEqual({ state: step });
    }
  });

  it('is 404, never 304, for a session the caller does not see, whatever tag it names', async () => {
    const setup = build();
    await sealedRecord(setup, { text: 'hello' });
    setup.as('person-2');
    const response = await setup.app.request('/api/cloud-sessions/session-1/record', {
      headers: { 'if-none-match': '"record-1-2"' },
    });
    expect(response.status).toBe(404);
    expect(await answerOf(getCloudSessionRecord, response)).toEqual({ error: 'not_found' });
  });

  it('is 404 not_found for a session not the caller’s own, or none', async () => {
    const setup = build();
    const { app, as } = setup;
    await post(app, '/api/cloud-sessions', valid);
    const send = copying(setup);
    await send({
      type: 'record.batch',
      sessionId: 'session-1',
      sequence: 0,
      part: { head: head('session-1'), events: [], appDocuments: [] },
    });
    for (const [person, workspace] of [
      ['person-2', 'acme'],
      ['person-1', 'sprocket'],
    ] as const) {
      as(person, workspace);
      expect(await read(app)).toEqual({ status: 404, body: { error: 'not_found' } });
    }
    as('person-1');
    expect(await read(app, 'unknown')).toEqual({ status: 404, body: { error: 'not_found' } });
  });
});

describe('POST /api/cloud-sessions/:id/stop', () => {
  it('is 202 with the session, now stopped', async () => {
    const { app, channel } = build();
    await post(app, '/api/cloud-sessions', valid);
    const response = await post(app, '/api/cloud-sessions/session-1/stop');
    expect(response.status).toBe(202);
    expect(await answerOf(postCloudSessionStop, response)).toMatchObject({
      id: 'session-1',
      status: 'stopped',
    });
    expect(channel.stopSession).toHaveBeenCalledWith('runner-1', 'session-1');
  });

  it('is 404 for another person’s session', async () => {
    const { app, as, channel } = build();
    await post(app, '/api/cloud-sessions', valid);
    as('person-2');
    const response = await post(app, '/api/cloud-sessions/session-1/stop');
    expect(response.status).toBe(404);
    expect(await answerOf(postCloudSessionStop, response)).toEqual({ error: 'not_found' });
    expect(channel.stopSession).not.toHaveBeenCalled();
  });

  it('is still 202 while the runner is disconnected', async () => {
    const connected = build();
    await post(connected.app, '/api/cloud-sessions', valid);
    // Same database, an app whose runner has gone.
    const gone = build(null);
    const response = await post(gone.app, '/api/cloud-sessions/session-1/stop');
    expect(response.status).toBe(202);
    expect(await answerOf(postCloudSessionStop, response)).toMatchObject({ status: 'stopped' });
  });
});

describe('POST /api/cloud-sessions/:id/pass', () => {
  async function running(built = build()) {
    await post(built.app, '/api/cloud-sessions', valid);
    await applyRunnerUpdate(
      built.ports,
      (session) => belongsToRunner(session, { workspaceId: 'acme', runnerId: 'runner-1' }),
      {
        type: 'session.update',
        sessionId: 'session-1',
        status: 'running',
        hostUrl: 'https://3000-abc.e2b.example',
      },
    );
    return built;
  }

  it('is 200 with exactly the pass, the host, where it leads and when it expires, never stored', async () => {
    const { app } = await running();
    const response = await post(app, '/api/cloud-sessions/session-1/pass');
    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(await answerOf(postCloudSessionPass, response)).toEqual({
      pass: 'pass-for-session-1-until-1300',
      hostUrl: 'https://3000-abc.e2b.example',
      via: 'host',
      expiresAt: 1300,
    });
  });

  it('is 404 not_found, never stored, for a session not running or not the caller’s', async () => {
    const built = build();
    await post(built.app, '/api/cloud-sessions', valid);
    const starting = await post(built.app, '/api/cloud-sessions/session-1/pass');
    expect(starting.status).toBe(404);
    expect(starting.headers.get('cache-control')).toBe('no-store');
    expect(await answerOf(postCloudSessionPass, starting)).toEqual({ error: 'not_found' });

    // The same app: its runner moves session-1 on (and a second session starts, unused).
    const { app, as } = await running(built);
    as('person-2');
    const others = await post(app, '/api/cloud-sessions/session-1/pass');
    expect(others.status).toBe(404);
    expect(await answerOf(postCloudSessionPass, others)).toEqual({ error: 'not_found' });
    as('person-1');
    const unknown = await post(app, '/api/cloud-sessions/nope/pass');
    expect(unknown.status).toBe(404);
    expect(unknown.headers.get('cache-control')).toBe('no-store');
    expect(await answerOf(postCloudSessionPass, unknown)).toEqual({ error: 'not_found' });
  });

  it('is 503 no_runner when the app has no pass key', async () => {
    const { app } = await running(build(offer, null));
    const response = await post(app, '/api/cloud-sessions/session-1/pass');
    expect(response.status).toBe(503);
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(await answerOf(postCloudSessionPass, response)).toEqual({ error: 'no_runner' });
  });
});

describe('POST /api/cloud-sessions/:id/app-documents/:attachmentId/address', () => {
  const RUNNER = { workspaceId: 'acme', runnerId: 'runner-1' };
  const HTML = '<!doctype html><p>The sprocket catalog</p>';
  const sha256 = (text: string) => createHash('sha256').update(text, 'utf8').digest('hex');
  const entry = (attachmentId: string) => ({
    attachmentId,
    sha256: sha256(HTML),
    bytes: Buffer.byteLength(HTML, 'utf8'),
    csp: { connectDomains: ['https://catalog-portal.sprocket.example'] },
  });

  /** session-1, ended, with a sealed record keeping one whole app document, `doc-1`. */
  async function keeping(built = build()) {
    await post(built.app, '/api/cloud-sessions', valid);
    const ports = {
      sessions: built.ports.sessions,
      clock: built.ports.clock,
      records: built.records,
      report: () => {},
      sha256: (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex'),
    };
    const send = (message: Parameters<typeof receiveRecordMessage>[2]) =>
      receiveRecordMessage(ports, socketWriter(RUNNER), message);
    await send({
      type: 'record.batch',
      sessionId: 'session-1',
      sequence: 0,
      part: {
        head: conversationRecordHead({
          threadId: 'session-1',
          startedAt: '2026-11-28T10:00:00.000Z',
        }),
        events: [],
        appDocuments: [entry('doc-1')],
        appDocumentChunks: [{ sha256: sha256(HTML), index: 0, text: HTML }],
      },
    });
    await send({
      type: 'record.seal',
      sessionId: 'session-1',
      sequence: 1,
      end: { endedAt: '2026-11-28T10:15:00.000Z', cutOff: null },
    });
    await post(built.app, '/api/cloud-sessions/session-1/stop');
    return built;
  }

  const ask = async (app: App, sessionId = 'session-1', attachmentId = 'doc-1') => {
    const response = await post(
      app,
      `/api/cloud-sessions/${sessionId}/app-documents/${encodeURIComponent(attachmentId)}/address`,
    );
    expect(response.headers.get('cache-control')).toBe('no-store');
    return {
      status: response.status,
      body: await answerOf(postCloudSessionAppDocumentAddress, response),
    };
  };

  it("is 200 with the session's app origin, the document and a grant for the caller and it alone", async () => {
    const { app } = await keeping();
    const { status, body } = await ask(app);
    expect(status).toBe(200);
    const { url, expiresAt } = body as { url: string; expiresAt: number };
    const address = new URL(url);
    // Never the page's origin, nor the session's gateway address: an origin of its own.
    expect(address.origin).toBe(appOrigin('session-1'));
    expect(address.pathname).toBe('/doc-1');
    const claims = readAppDocumentGrantClaims(
      JSON.parse(address.searchParams.get(APP_DOCUMENT_GRANT_PARAM) ?? ''),
    );
    expect(claims).toEqual({
      ok: true,
      value: {
        aud: 'consola-app-document',
        sub: 'person-1',
        sid: 'session-1',
        att: 'doc-1',
        iat: 1000,
        exp: 1060,
      },
    });
    expect(expiresAt).toBe(1060);
  });

  it('is 404 not_found for a document the record does not keep, or a session not the caller’s', async () => {
    const built = await keeping();
    expect(await ask(built.app, 'session-1', 'doc-2')).toEqual({
      status: 404,
      body: { error: 'not_found' },
    });
    expect(await ask(built.app, 'nope')).toEqual({ status: 404, body: { error: 'not_found' } });
    built.as('person-2');
    expect(await ask(built.app)).toEqual({ status: 404, body: { error: 'not_found' } });
    built.as('person-1', 'globex');
    expect(await ask(built.app)).toEqual({ status: 404, body: { error: 'not_found' } });
  });

  it('is 404 not_found while the record is not sealed: a live session has no saved copy yet', async () => {
    const { app } = build();
    await post(app, '/api/cloud-sessions', valid);
    expect(await ask(app)).toEqual({ status: 404, body: { error: 'not_found' } });
  });

  it('is 503 no_app_origin when the deployment serves no app documents', async () => {
    const { app } = await keeping(build(offer, passes, null));
    expect(await ask(app)).toEqual({ status: 503, body: { error: 'no_app_origin' } });
  });
});

describe('through the session pool', () => {
  /** The routes over a fake pool that answers `facts`, and says `waiting` of its ids. */
  function onPool(facts: Partial<FakeFacts> = {}, waiting = new Map<string, Waiting>()) {
    const held = fakePool(facts, waiting);
    return { ...build(offer, passes, appDocuments, held.pool), ...held };
  }

  it('offers the harnesses a runner runs that the workspace has a key for', async () => {
    const { app } = onPool({ harnessesRun: ['claude', 'codex'], harnessesWithKeys: ['codex'] });
    const response = await app.request('/api/cloud-sessions/options');
    expect(response.status).toBe(200);
    expect(await answerOf(getCloudSessionOptions, response)).toEqual({
      repositories: ['sprocket/catalog-portal'],
      harnesses: ['codex'],
    });
  });

  it('is 503 github_unavailable for the options when GitHub does not answer', async () => {
    const { app } = onPool(REFUSED_BY.github_unavailable);
    const response = await app.request('/api/cloud-sessions/options');
    expect(response.status).toBe(503);
    expect(await answerOf(getCloudSessionOptions, response)).toEqual({
      error: 'github_unavailable',
    });
  });

  const refused: Array<[StartRefusal, number, unknown]> = [
    ['runners_offline', 503, { error: 'no_runner' }],
    ['github_unavailable', 503, { error: 'github_unavailable' }],
    ['repository_not_covered', 400, { error: 'repository_not_offered' }],
    ['no_model_key', 409, { error: 'no_model_key', harness: 'claude' }],
    ['harness_not_run', 400, { error: 'harness_not_offered' }],
  ];
  it.each(refused)(
    'answers a start %s with %i %o, leaving no row',
    async (refusal, status, body) => {
      const { app, queued } = onPool(REFUSED_BY[refusal]);
      const response = await post(app, '/api/cloud-sessions', valid);
      expect(response.status).toBe(status);
      expect(await answerOf(postCloudSession, response)).toEqual(body);
      expect(queued).toEqual([]);
      expect(await answerOf(listCloudSessions, await app.request('/api/cloud-sessions'))).toEqual(
        [],
      );
    },
  );

  it('answers every session with why it waits, in the contract’s shape', async () => {
    const { app, queued } = onPool({}, new Map([['session-1', 'workspace_cap']]));
    const started = await post(app, '/api/cloud-sessions', valid);
    expect(started.status).toBe(201);
    expect(await answerOf(postCloudSession, started)).toMatchObject({
      id: 'session-1',
      status: 'starting',
      runnerId: null,
      waiting: 'workspace_cap',
    });
    expect(queued).toHaveLength(1);
    const listed = await app.request('/api/cloud-sessions');
    expect(await answerOf(listCloudSessions, listed)).toEqual([
      expect.objectContaining({ id: 'session-1', waiting: 'workspace_cap' }),
    ]);
    const read = await app.request('/api/cloud-sessions/session-1');
    expect(await answerOf(getCloudSession, read)).toMatchObject({ waiting: 'workspace_cap' });
    const stopped = await post(app, '/api/cloud-sessions/session-1/stop');
    expect(stopped.status).toBe(202);
    expect(await answerOf(postCloudSessionStop, stopped)).toMatchObject({
      status: 'stopped',
      waiting: null,
    });
  });

  it('answers a start it recorded and queued 201 with waiting null when the pool cannot say why it waits, logging the ids alone', async () => {
    const { app, ports, pool, queued } = onPool();
    const lines: string[] = [];
    ports.report = (line) => lines.push(line);
    pool.waiting.mockRejectedValue(new Error('the database went away: password=hunter2'));
    const started = await post(app, '/api/cloud-sessions', valid);
    expect(started.status).toBe(201);
    expect(await answerOf(postCloudSession, started)).toMatchObject({
      id: 'session-1',
      status: 'starting',
      waiting: null,
    });
    expect(queued).toHaveLength(1);
    const listed = await app.request('/api/cloud-sessions');
    expect(listed.status).toBe(200);
    expect(await answerOf(listCloudSessions, listed)).toEqual([
      expect.objectContaining({ id: 'session-1', waiting: null }),
    ]);
    const read = await app.request('/api/cloud-sessions/session-1');
    expect(read.status).toBe(200);
    expect(await answerOf(getCloudSession, read)).toMatchObject({ waiting: null });
    expect(lines).toHaveLength(3);
    for (const line of lines) {
      expect(line).toContain('session-1');
      expect(line).not.toContain('database went away');
      expect(line).not.toContain('hunter2');
    }
  });

  it('says nothing waits on the runner’s socket', async () => {
    const { app } = build();
    const started = await post(app, '/api/cloud-sessions', valid);
    expect(await answerOf(postCloudSession, started)).toMatchObject({
      status: 'starting',
      waiting: null,
    });
  });
});
