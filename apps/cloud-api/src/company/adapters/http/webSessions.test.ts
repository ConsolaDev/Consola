import { CODE_REVIEW_TEAM_FILES } from '@consola/factory-spec';
import { OpenAPIHono } from '@hono/zod-openapi';
import { sql } from 'drizzle-orm';
import { HTTPException } from 'hono/http-exception';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { ZodType } from 'zod';
import { keepingRunsInStep } from '../../application/agentRuns.js';
import { checkGatewaySockets } from '../../application/gateway.js';
import { fakeMembership } from '../../application/membership.test-helpers.js';
import type { FakeMembership } from '../../application/membership.test-helpers.js';
import type { Offer, PassSigner, RunnerChannel, SessionPool } from '../../application/ports.js';
import { fakePool, REFUSED_BY } from '../../application/sessionPool.test-helpers.js';
import { holdSprocket } from '../../application/slack.test-helpers.js';
import type { WebSessionPorts } from '../../application/webSessions.js';
import type { SignedInPerson } from '../../domain/caller.js';
import type { Factory } from '../../domain/factory.js';
import type { ResolvedServer, ServerProblem } from '../../domain/mcpConnections.js';
import type { StartRefusal } from '../../domain/runnerLease.js';
import { RUN_SERVERS_WORDS } from '../../domain/runServers.js';
import type { Database } from '../persistence/database.js';
import { openTestDatabase } from '../persistence/database.test-helpers.js';
import { createDrizzleStores } from '../persistence/stores.js';
import { socketPool } from '../runner/socketPool.js';
import type { COMPANY_ROUTES } from './app.js';
import { requireCaller, WORKSPACE_HEADER } from './caller.js';
import { cloudSessionRoutes } from './cloudSessions.js';
import {
  getCloudSession,
  getCloudSessionLinks,
  getCloudSessionRecord,
  getRun,
  listCloudSessions,
  listRuns,
  postCloudSessionPass,
  postCloudSessionStop,
  postFactorySession,
} from './contract.js';
import { runRoutes } from './runs.js';
import { webSessionRoutes } from './webSessions.js';

const NOW = 1_795_000_000;
const TEAM_IN_A_REPOSITORY = [
  ...CODE_REVIEW_TEAM_FILES,
  { path: 'factory.yml', content: 'version: 1\nrepos: [sprocket/catalog-portal]\n' },
];

let db: Database;
let close: () => Promise<void>;
let membership: FakeMembership;
let factory: Factory;
let serverProblems: Map<string, ServerProblem[]>;
let serversResolved: Map<string, ResolvedServer[]>;
let pluginsUnread: boolean;

beforeEach(async () => {
  ({ db, close } = await openTestDatabase());
  membership = fakeMembership();
  ({ factory } = await holdSprocket(db, membership, TEAM_IN_A_REPOSITORY));
  // Ann, an admin of Sprocket, and Eve, a member in the factory's team: both see the factory.
  membership.put('sprocket', 'person-ann', 'admin');
  membership.put('sprocket', 'person-eve', 'member');
  await createDrizzleStores(db).teams.addMember('sprocket', factory.teamId, 'person-eve');
  serverProblems = new Map();
  serversResolved = new Map();
  pluginsUnread = false;
});
afterEach(async () => {
  await close();
});

type ContractRoute = (typeof COMPANY_ROUTES)[number];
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

/** As the front door answers what reaches it before a route: a body of the wrong shape, not JSON. */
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

const offer: Offer = {
  runnerId: 'runner-1',
  repositories: ['sprocket/catalog-portal'],
  harnesses: ['claude'],
};

const passes: PassSigner = { sign: async (claims) => `pass-for-${claims.sid}` };

function build(connected: Offer | null = offer, onPool?: SessionPool) {
  let next = 0;
  const stores = createDrizzleStores(db);
  const clock = { nowSeconds: () => NOW };
  const report = () => {};
  const runners: RunnerChannel = {
    connected: () => connected,
    startSession: async () => {},
    stopSession: async () => {},
  };
  const pool = onPool ?? socketPool(runners);
  const sessions = keepingRunsInStep(stores.cloudSessions, { runs: stores.runs, clock, report });
  const ports: WebSessionPorts = {
    sessions,
    pool,
    ids: { newId: () => `session-${++next}` },
    clock,
    factories: stores.factories,
    runs: stores.runs,
    serversForRun: async () => ({ resolved: serversResolved, problems: serverProblems }),
    relay: null,
    installedPlugins: async () => {
      if (pluginsUnread) throw new Error('the database went away');
      return [];
    },
    teams: stores.teams,
    gateway: null,
    report,
  };
  let who: SignedInPerson = {
    personId: 'person-fay',
    sessionId: 'browser-1',
    activeWorkspaceId: 'sprocket',
  };
  const router = frontDoor();
  const caller = requireCaller({ whoIsAsking: async () => who, membership });
  cloudSessionRoutes(router, {
    caller,
    ports: {
      sessions,
      pool,
      ids: ports.ids,
      clock,
      passes,
      hosts: { sendFollowUp: async () => 'failed' },
      sessionSecrets: null,
      gateway: null,
      report,
    },
    records: stores.conversationRecords,
    appDocuments: null,
    links: stores.sandboxLinks,
    sandboxLinks: { template: 'http://{link}.links.localhost:3200', grants: null },
  });
  runRoutes(router, {
    caller,
    teams: stores.teams,
    factories: stores.factories,
    runs: stores.runs,
  });
  webSessionRoutes(router, { caller, ports });
  const request = (path: string, init: RequestInit = {}) => {
    const headers = new Headers(init.headers);
    headers.set(WORKSPACE_HEADER, 'sprocket');
    if (init.body !== undefined && !headers.has('content-type')) {
      headers.set('content-type', 'application/json');
    }
    return router.request(path, { ...init, headers });
  };
  return {
    stores,
    sessions,
    as(personId: string) {
      who = { personId, sessionId: `browser-of-${personId}`, activeWorkspaceId: 'sprocket' };
    },
    get: (path: string) => request(path),
    post: (path: string, body?: unknown) =>
      request(path, {
        method: 'POST',
        body: typeof body === 'string' ? body : JSON.stringify(body ?? {}),
      }),
  };
}

const startPath = () => `/api/factories/${factory.id}/sessions`;

describe('POST /api/factories/{factoryId}/sessions', () => {
  it('starts a session with the factory, private to the caller, answered as a session', async () => {
    const app = build();
    const response = await app.post(startPath(), { text: 'Price the catalog.\nIn euros.' });
    expect(response.status).toBe(201);
    expect(await answerOf(postFactorySession, response)).toMatchObject({
      id: 'session-1',
      personId: 'person-fay',
      status: 'starting',
      title: 'Price the catalog.',
      origin: { kind: 'web', factoryId: factory.id, title: 'Price the catalog.' },
    });
  });

  it.each([
    [{ text: '  ' }, { error: 'invalid_text', problem: 'empty' }],
    [{ text: 'a\u0000b' }, { error: 'invalid_text', problem: 'invalid' }],
    [{ words: 'Price it.' }, { error: 'invalid_request' }],
    [{ text: 7 }, { error: 'invalid_request' }],
  ])('refuses %j with 400', async (body, error) => {
    const app = build();
    const response = await app.post(startPath(), body);
    expect(response.status).toBe(400);
    expect(await answerOf(postFactorySession, response)).toEqual(error);
  });

  it('answers each refusal in its own words, recording nothing', async () => {
    const app = build();
    const answered = async (path: string, status: number, error: unknown, built = app) => {
      const response = await built.post(path, { text: 'Price it.' });
      expect(response.status).toBe(status);
      expect(await answerOf(postFactorySession, response)).toEqual(error);
    };
    await answered('/api/factories/nothing/sessions', 404, { error: 'factory_not_found' });
    await answered(startPath(), 503, { error: 'no_runner' }, build(null));
    await answered(
      startPath(),
      400,
      { error: 'repository_not_offered' },
      build({ ...offer, repositories: [] }),
    );
    serverProblems.set('orchestrator', [
      { server: 'linear', code: 'not_connected', message: 'Linear is not connected.' },
    ]);
    await answered(startPath(), 409, {
      error: 'connections_unresolved',
      message: 'Linear is not connected.',
    });
    serverProblems.clear();
    // Its servers resolve, but this deployment has no relay to reach one through.
    serversResolved.set('review', [
      { name: 'tracker', connectionId: 'connection-tracker', tools: ['list_issues'], bare: true },
    ]);
    await answered(startPath(), 409, {
      error: 'connections_unresolved',
      message: RUN_SERVERS_WORDS.noRelay,
    });
    serversResolved.clear();
    const bare = await app.stores.factories.create('sprocket', {
      name: 'Bare',
      teamId: factory.teamId,
      personId: 'person-dana',
    });
    if (typeof bare === 'string') throw new Error(bare);
    await answered(`/api/factories/${bare.id}/sessions`, 409, { error: 'no_orchestrator' });
    // None of them left a session behind.
    expect(await answerOf(listRuns, await app.get('/api/runs'))).toMatchObject({ runs: [] });
  });

  it('is 503 plugins_unread when the installed plugins cannot be read, with no row left', async () => {
    const app = build();
    pluginsUnread = true;
    const refused = await app.post(startPath(), { text: 'Price it.' });
    expect(refused.status).toBe(503);
    expect(await answerOf(postFactorySession, refused)).toEqual({ error: 'plugins_unread' });
    expect((await app.get('/api/cloud-sessions/session-1')).status).toBe(404);
    expect(await answerOf(listRuns, await app.get('/api/runs'))).toMatchObject({ runs: [] });
    pluginsUnread = false;
    expect((await app.post(startPath(), { text: 'Price it.' })).status).toBe(201);
  });

  it('is 503 not_saved when the run cannot be saved, with no row left, and starts once it can', async () => {
    const app = build();
    await db.execute(sql`alter table run add constraint refused check (false) not valid`);
    const refused = await app.post(startPath(), { text: 'Price it.' });
    expect(refused.status).toBe(503);
    // The code alone: nothing of what the database said.
    expect(await refused.clone().text()).toBe('{"error":"not_saved"}');
    expect(await answerOf(postFactorySession, refused)).toEqual({ error: 'not_saved' });
    expect((await app.get('/api/cloud-sessions/session-1')).status).toBe(404);
    expect(await answerOf(listRuns, await app.get('/api/runs'))).toMatchObject({ runs: [] });

    await db.execute(sql`alter table run drop constraint refused`);
    expect((await app.post(startPath(), { text: 'Price it.' })).status).toBe(201);
  });

  it('refuses a body that is not JSON', async () => {
    const app = build();
    const response = await app.post(startPath(), 'text=hi');
    expect(response.status).toBe(400);
  });
});

describe('a session with a factory, seen by anyone else', () => {
  /** Fay's session with the factory, running, its host reported. */
  async function faysRunningSession(app: ReturnType<typeof build>): Promise<string> {
    app.as('person-fay');
    const started = await app.post(startPath(), { text: 'Price the catalog.' });
    const { id } = (await started.json()) as { id: string };
    await app.sessions.update(id, 'starting', {
      status: 'running',
      hostUrl: 'https://49982-sandbox.e2b.app',
    });
    return id;
  }

  it.each(['person-dana', 'person-ann', 'person-eve'])(
    'is not found by %s, an owner, an admin or a member of its team, on any route',
    async (personId) => {
      const app = build();
      const id = await faysRunningSession(app);
      app.as(personId);
      const notFound = { error: 'not_found' };
      let response = await app.get(`/api/cloud-sessions/${id}`);
      expect([response.status, await answerOf(getCloudSession, response)]).toEqual([404, notFound]);
      response = await app.get(`/api/cloud-sessions/${id}/record`);
      expect([response.status, await answerOf(getCloudSessionRecord, response)]).toEqual([
        404,
        notFound,
      ]);
      response = await app.post(`/api/cloud-sessions/${id}/pass`);
      expect([response.status, await answerOf(postCloudSessionPass, response)]).toEqual([
        404,
        notFound,
      ]);
      response = await app.get(`/api/cloud-sessions/${id}/links`);
      expect([response.status, await answerOf(getCloudSessionLinks, response)]).toEqual([
        404,
        notFound,
      ]);
      response = await app.post(`/api/cloud-sessions/${id}/stop`);
      expect([response.status, await answerOf(postCloudSessionStop, response)]).toEqual([
        404,
        notFound,
      ]);
      // Nor in their list.
      expect(await answerOf(listCloudSessions, await app.get('/api/cloud-sessions'))).toEqual([]);

      // Its run is not listed or counted, and its page is not found.
      for (const query of ['', `?factoryId=${factory.id}`, `?teamId=${factory.teamId}`]) {
        const listed = (await answerOf(listRuns, await app.get(`/api/runs${query}`))) as {
          runs: unknown[];
          counts: Record<string, number>;
        };
        expect(listed.runs).toEqual([]);
        expect(Object.values(listed.counts).every((count) => count === 0)).toBe(true);
      }
      response = await app.get(`/api/runs/${id}`);
      expect([response.status, await answerOf(getRun, response)]).toEqual([
        404,
        { error: 'run_not_found' },
      ]);

      // The gateway closes their socket to it, and keeps its person's.
      expect(
        await checkGatewaySockets({ sessions: app.sessions, membership }, [
          { sessionId: id, personId },
          { sessionId: id, personId: 'person-fay' },
        ]),
      ).toEqual([
        { sessionId: id, personId, keep: false },
        { sessionId: id, personId: 'person-fay', keep: true },
      ]);

      // And it still runs for Fay, who sees all of it.
      app.as('person-fay');
      expect((await app.get(`/api/cloud-sessions/${id}`)).status).toBe(200);
      expect((await app.post(`/api/cloud-sessions/${id}/pass`)).status).toBe(200);
      const own = (await answerOf(listRuns, await app.get('/api/runs'))) as {
        runs: Array<{ id: string; triggerDetail: string | null }>;
      };
      expect(own.runs.map((run) => [run.id, run.triggerDetail])).toEqual([[id, 'web']]);
      expect((await app.get(`/api/runs/${id}`)).status).toBe(200);
      // A session with a factory is not one of the person's sessions on a repository.
      expect(await answerOf(listCloudSessions, await app.get('/api/cloud-sessions'))).toEqual([]);
    },
  );
});

describe('POST /api/factories/{factoryId}/sessions, through the session pool', () => {
  const refused: Array<[StartRefusal, number, unknown]> = [
    ['runners_offline', 503, { error: 'no_runner' }],
    ['github_unavailable', 503, { error: 'github_unavailable' }],
    ['repository_not_covered', 400, { error: 'repository_not_offered' }],
    ['no_model_key', 409, { error: 'no_model_key', harness: 'claude' }],
    ['harness_not_run', 400, { error: 'harness_not_offered' }],
  ];
  it.each(refused)('answers %s with %i %o, leaving no row', async (refusal, status, body) => {
    const { pool, queued } = fakePool(REFUSED_BY[refusal]);
    const app = build(offer, pool);
    const response = await app.post(startPath(), { text: 'Price the catalog.' });
    expect(response.status).toBe(status);
    expect(await answerOf(postFactorySession, response)).toEqual(body);
    expect(queued).toEqual([]);
    expect(await app.stores.cloudSessions.find('session-1')).toBeNull();
  });

  it('answers the session with why it waits', async () => {
    const { pool } = fakePool({}, new Map([['session-1', 'runner_room']]));
    const response = await build(offer, pool).post(startPath(), { text: 'Price the catalog.' });
    expect(response.status).toBe(201);
    expect(await answerOf(postFactorySession, response)).toMatchObject({
      status: 'starting',
      runnerId: null,
      waiting: 'runner_room',
    });
  });
});
