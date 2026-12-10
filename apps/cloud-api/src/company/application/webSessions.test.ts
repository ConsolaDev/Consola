import { CODE_REVIEW_TEAM_FILES } from '@consola/factory-spec';
import { and, eq, inArray, sql } from 'drizzle-orm';
import type { AgentRun } from '@consola/runner-protocol';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { memoryLog } from '@consola/logging/testing';
import type { MemoryLog } from '@consola/logging/testing';
import type { Database } from '../adapters/persistence/database.js';
import { openTestDatabase } from '../adapters/persistence/database.test-helpers.js';
import { createDrizzleStores } from '../adapters/persistence/stores.js';
import { cloudSessions } from '../adapters/persistence/tables.js';
import { LIVE_STATUSES } from '../domain/cloudSession.js';
import type { CloudSession } from '../domain/cloudSession.js';
import type { Factory } from '../domain/factory.js';
import type { ServerProblem } from '../domain/mcpConnections.js';
import type { StartRefusal, Waiting } from '../domain/runnerLease.js';
import { WEB_REQUEST_TEXT_MAX } from '../domain/webRequests.js';
import { keepingRunsInStep } from './agentRuns.js';
import { endSessionsOfFormerMember } from './cloudSessions.js';
import { callerAs, fakeMembership } from './membership.test-helpers.js';
import type { FakeMembership } from './membership.test-helpers.js';
import { listRuns, readRun } from './runs.js';
import { fakePool, REFUSED_BY } from './sessionPool.test-helpers.js';
import type { FakeFacts } from './sessionPool.test-helpers.js';
import { holdSprocket } from './slack.test-helpers.js';
import { startWebSession } from './webSessions.js';
import type { WebSessionPorts } from './webSessions.js';
import { codeReviewTeamIn, factoryMaking } from '../domain/factory.test-helpers.js';

const NOW = 1_795_000_000;
const TEAM_IN_A_REPOSITORY = codeReviewTeamIn(['Sprocket/Catalog-Portal']);

let db: Database;
let close: () => Promise<void>;
let membership: FakeMembership;
let factory: Factory;
let hidden: Factory;
/** What the pool was handed to queue, and the ids it was told to stop. */
let queued: Array<{ session: CloudSession; agentRun: AgentRun | null }>;
let stops: string[];
let lines: MemoryLog;
let unreachable: boolean;
let serverProblems: Map<string, ServerProblem[]>;
let sessionIds: number;

beforeEach(async () => {
  ({ db, close } = await openTestDatabase());
  membership = fakeMembership();
  ({ factory, hidden } = await holdSprocket(db, membership, TEAM_IN_A_REPOSITORY));
  queued = [];
  stops = [];
  lines = memoryLog();
  unreachable = false;
  serverProblems = new Map();
  sessionIds = 0;
});
afterEach(async () => {
  await close();
});

/** The ports over a fake pool that answers `facts`, recording what it is handed. */
function ports(facts: Partial<FakeFacts> = {}): WebSessionPorts {
  const held = fakePool(facts);
  held.pool.queue.mockImplementation(async (session, agentRun) => {
    if (unreachable) throw new Error('The pool is closed.');
    queued.push({ session, agentRun });
  });
  held.pool.stop.mockImplementation(async (session) => {
    stops.push(session.id);
  });
  const stores = createDrizzleStores(db);
  const clock = { nowSeconds: () => NOW };
  const log = lines.log;
  return {
    // Every writer of a session moves its run with it, as the composition wires the store.
    sessions: keepingRunsInStep(stores.cloudSessions, { runs: stores.runs, clock, log }),
    pool: held.pool,
    ids: { newId: () => `session-${++sessionIds}` },
    clock,
    factories: stores.factories,
    runs: stores.runs,
    serversForRun: async () => ({ problems: serverProblems }),
    teams: stores.teams,
    gateway: null,
    log,
  };
}

const dana = () => callerAs('person-dana', 'owner', 'sprocket');
const fay = () => callerAs('person-fay', 'member', 'sprocket');
const TEXT = 'Why does the checkout test flake?\nIt failed twice today.';

/**
 * How many live sessions the workspace holds, whoever's: a refused start leaves none. Read from the
 * table, since no store lists a workspace's live sessions.
 */
async function heldSessions(): Promise<number> {
  const live = await db
    .select()
    .from(cloudSessions)
    .where(
      and(
        eq(cloudSessions.workspaceId, 'sprocket'),
        inArray(cloudSessions.status, [...LIVE_STATUSES]),
      ),
    );
  return live.length;
}

describe('startWebSession', () => {
  it("starts the factory's orchestrator for the person, as their own session, and its run", async () => {
    const answer = await startWebSession(ports(), fay(), factory.id, `  ${TEXT}  `);
    if (answer.kind !== 'ok') throw new Error(answer.kind);
    const { session } = answer;
    expect(session).toMatchObject({
      id: 'session-1',
      workspaceId: 'sprocket',
      personId: 'person-fay',
      repository: 'sprocket/catalog-portal',
      harness: 'claude',
      status: 'starting',
      title: 'Why does the checkout test flake?',
      runnerId: null,
      origin: {
        kind: 'web',
        factoryId: factory.id,
        factoryName: 'Code review',
        agent: 'orchestrator',
        title: 'Why does the checkout test flake?',
      },
    });
    // The start names the repository as the pool lists it, and the orchestrator's plan.
    expect(queued).toHaveLength(1);
    const [start] = queued;
    expect(start?.session.repository).toBe('sprocket/catalog-portal');
    expect(start?.agentRun?.agent).toBe('orchestrator');
    expect(start?.agentRun?.prompt).toContain('# Request from Consola');
    expect(start?.agentRun?.prompt).toContain(TEXT);
    // Its run is a private request the person started.
    const stores = createDrizzleStores(db);
    const run = await stores.runs.get('sprocket', 'session-1', 'person-fay');
    expect(run?.run).toMatchObject({
      title: 'Why does the checkout test flake?',
      trigger: 'manual',
      triggerDetail: 'web',
      startedBy: 'person-fay',
      item: null,
      status: 'queued',
    });
    expect(run?.conversation).toBe('session-1');
    expect(run?.request?.text).toContain('# Request from Consola');
    // The log hears ids, never the text or the title.
    expect(lines.text()).not.toContain('checkout');
    expect(lines.text()).toContain('session-1');
  });

  it('refuses a message that is empty, too long or holds a NUL, recording nothing', async () => {
    for (const [text, problem] of [
      [' \n ', 'empty'],
      ['a'.repeat(WEB_REQUEST_TEXT_MAX + 1), 'too_long'],
      ['a\u0000b', 'invalid'],
    ] as const) {
      expect(await startWebSession(ports(), fay(), factory.id, text)).toEqual({
        kind: 'invalid_text',
        problem,
      });
    }
    expect(await heldSessions()).toBe(0);
    expect(queued).toEqual([]);
  });

  it('refuses a factory the person does not see as one that does not exist', async () => {
    expect(await startWebSession(ports(), fay(), hidden.id, TEXT)).toEqual({
      kind: 'factory_not_found',
    });
    expect(await startWebSession(ports(), fay(), 'nothing', TEXT)).toEqual({
      kind: 'factory_not_found',
    });
    expect(await heldSessions()).toBe(0);
  });

  it('refuses a factory with no orchestrator, recording nothing', async () => {
    const bare = await createDrizzleStores(db).factories.create(
      'sprocket',
      factoryMaking('Bare', factory.teamId, 'person-dana'),
    );
    if (typeof bare === 'string') throw new Error(bare);
    expect(await startWebSession(ports(), fay(), bare.id, TEXT)).toEqual({
      kind: 'no_orchestrator',
    });
    expect(await heldSessions()).toBe(0);
  });

  it("refuses when an agent's server does not resolve, with the first problem", async () => {
    serverProblems.set('orchestrator', [
      { server: 'linear', code: 'not_connected', message: 'Linear is not connected.' },
    ]);
    expect(await startWebSession(ports(), fay(), factory.id, TEXT)).toEqual({
      kind: 'connections_unresolved',
      message: 'Linear is not connected.',
    });
    expect(await heldSessions()).toBe(0);
  });

  it('refuses with no runner, or one that does not list the repository or run the harness', async () => {
    expect(
      await startWebSession(ports(REFUSED_BY.runners_offline), fay(), factory.id, TEXT),
    ).toEqual({ kind: 'no_runner' });
    expect(
      await startWebSession(ports(REFUSED_BY.repository_not_covered), fay(), factory.id, TEXT),
    ).toEqual({ kind: 'repository_not_offered' });
    expect(
      await startWebSession(ports(REFUSED_BY.harness_not_run), fay(), factory.id, TEXT),
    ).toEqual({ kind: 'harness_not_offered' });
    expect(queued).toEqual([]);
    expect(await createDrizzleStores(db).cloudSessions.find('session-1')).toBeNull();
  });

  it("starts the orchestrator on factory.yml's default harness when its file names none, and asks a key for that one", async () => {
    // The factory's next version runs on Codex by its defaults.
    const files = TEAM_IN_A_REPOSITORY.map((file) =>
      file.path === 'factory.yml'
        ? {
            ...file,
            content: file.content
              .replace('harness: claude', 'harness: codex')
              .replace('model: claude-sonnet-5-5', 'model: gpt-5.1-codex'),
          }
        : file,
    );
    const saved = await createDrizzleStores(db).factories.save('sprocket', factory.id, {
      baseVersion: factory.latestVersion,
      files,
      personId: 'person-dana',
    });
    if (saved.kind !== 'saved') throw new Error(saved.kind);

    expect(
      await startWebSession(
        ports({ harnessesRun: ['claude', 'codex'], harnessesWithKeys: ['claude'] }),
        fay(),
        factory.id,
        TEXT,
      ),
    ).toEqual({ kind: 'no_model_key', harness: 'codex' });
    expect(queued).toEqual([]);

    const answer = await startWebSession(
      ports({ harnessesRun: ['codex'], harnessesWithKeys: ['codex'] }),
      fay(),
      factory.id,
      TEXT,
    );
    if (answer.kind !== 'ok') throw new Error(answer.kind);
    expect(answer.session).toMatchObject({ harness: 'codex', status: 'starting' });
    expect(queued.map(({ session, agentRun }) => [session.harness, agentRun?.model])).toEqual([
      ['codex', 'gpt-5.1-codex'],
    ]);
  });

  it('ends the session failed when its runner cannot be told, and still answers it', async () => {
    unreachable = true;
    const answer = await startWebSession(ports(), fay(), factory.id, TEXT);
    if (answer.kind !== 'ok') throw new Error(answer.kind);
    expect(answer.session).toMatchObject({ status: 'failed', errorCode: 'runner_unreachable' });
    const run = await createDrizzleStores(db).runs.get('sprocket', 'session-1', 'person-fay');
    expect(run?.run.status).toBe('failed');
  });
});

describe('a session and its run are saved together, or nothing starts', () => {
  /** Nothing was handed to the runner, no row of the start is held, and no log says what it said. */
  async function nothingStarted() {
    const stores = createDrizzleStores(db);
    expect(queued).toEqual([]);
    expect(await stores.cloudSessions.find('session-1')).toBeNull();
    expect(await stores.runs.get('sprocket', 'session-1', null)).toBeNull();
    expect(await heldSessions()).toBe(0);
    expect(lines.text()).toContain('session-1');
    expect(lines.text()).not.toContain('checkout');
  }

  it('hands the start to the runner only once both are held', async () => {
    const stores = createDrizzleStores(db);
    const held: unknown[] = [];
    const built = ports();
    const pool = {
      ...built.pool,
      queue: async (session: CloudSession, agentRun: AgentRun | null) => {
        held.push((await stores.cloudSessions.find(session.id))?.status);
        held.push((await stores.runs.get('sprocket', session.id, null))?.run.status);
        await built.pool.queue(session, agentRun);
      },
    };
    const answer = await startWebSession({ ...built, pool }, fay(), factory.id, TEXT);
    expect(answer.kind).toBe('ok');
    expect(held).toEqual(['starting', 'queued']);
    expect(queued).toHaveLength(1);
  });

  it.each(['run', 'cloud_session'])(
    'starts nothing when the %s row cannot be written',
    async (table) => {
      const refuse = sql.identifier(table);
      await db.execute(sql`alter table ${refuse} add constraint refused check (false) not valid`);
      expect(await startWebSession(ports(), fay(), factory.id, TEXT)).toEqual({
        kind: 'not_saved',
      });
      await nothingStarted();
      // Sent again once the database takes it, the same message starts.
      await db.execute(sql`alter table ${refuse} drop constraint refused`);
      expect((await startWebSession(ports(), fay(), factory.id, TEXT)).kind).toBe('ok');
      expect(queued).toHaveLength(1);
    },
  );

  it('starts nothing when the run is refused', async () => {
    const built = ports();
    const sessions = { ...built.sessions, insertWithRun: async () => 'factory-not-found' as const };
    expect(await startWebSession({ ...built, sessions }, fay(), factory.id, TEXT)).toEqual({
      kind: 'not_saved',
    });
    await nothingStarted();
    expect(lines.text()).toContain('factory-not-found');
  });

  it('starts nothing, and never throws, while the database does not answer', async () => {
    const built = ports();
    const down = async () => {
      // As Drizzle words a failed query: its parameters, the message among them, in its own text.
      throw new Error(`Failed query: insert into "run"\nparams: ${TEXT}`, {
        cause: new Error('Connection terminated'),
      });
    };
    const sessions = { ...built.sessions, insertWithRun: down, update: down };
    expect(await startWebSession({ ...built, sessions }, fay(), factory.id, TEXT)).toEqual({
      kind: 'not_saved',
    });
    await nothingStarted();
    // The cause is logged whole, but for the query's parameters, which hold the person's text.
    expect(lines.text()).toContain('Connection terminated');
    expect(lines.text()).toContain('Failed query: insert into');
    expect(lines.text()).not.toContain('checkout');
  });

  it('ends what the database kept when only its answer was lost', async () => {
    const built = ports();
    const sessions = {
      ...built.sessions,
      insertWithRun: async (...saved: Parameters<typeof built.sessions.insertWithRun>) => {
        await built.sessions.insertWithRun(...saved);
        throw new Error('Connection terminated');
      },
    };
    expect(await startWebSession({ ...built, sessions }, fay(), factory.id, TEXT)).toEqual({
      kind: 'not_saved',
    });
    expect(queued).toEqual([]);
    const stores = createDrizzleStores(db);
    expect(await stores.cloudSessions.find('session-1')).toMatchObject({
      status: 'failed',
      errorCode: 'runner_unreachable',
      endedAt: NOW,
    });
    expect((await stores.runs.get('sprocket', 'session-1', 'person-fay'))?.run.status).toBe(
      'failed',
    );
    expect(await heldSessions()).toBe(0);
  });
});

describe('a session with a factory is its person’s alone', () => {
  it('is neither listed, counted nor read in Runs by anyone else, an owner included', async () => {
    const answer = await startWebSession(ports(), fay(), factory.id, TEXT);
    if (answer.kind !== 'ok') throw new Error(answer.kind);
    const stores = createDrizzleStores(db);
    const query = {
      phases: [],
      factoryId: null,
      teamId: null,
      mine: false,
      q: null,
      cursor: null,
      limit: 50,
    };
    const listed = async (caller: ReturnType<typeof dana>, factoryId: string | null = null) => {
      const listing = await listRuns(stores.teams, stores.factories, stores.runs, caller, {
        ...query,
        factoryId,
      });
      if (listing.kind !== 'listed') throw new Error(listing.kind);
      return listing;
    };
    const mine = await listed(fay());
    expect(mine.runs.map((run) => run.id)).toEqual(['session-1']);
    expect(mine.counts.active).toBe(1);
    const theirs = await listed(dana());
    expect(theirs.runs).toEqual([]);
    expect(Object.values(theirs.counts).every((count) => count === 0)).toBe(true);
    expect((await listed(dana(), factory.id)).runs).toEqual([]);
    expect(await readRun(stores.teams, stores.factories, stores.runs, dana(), 'session-1')).toEqual(
      { kind: 'not-found' },
    );
    expect(
      (await readRun(stores.teams, stores.factories, stores.runs, fay(), 'session-1')).kind,
    ).toBe('found');
    // Nor found as a session by anyone else.
    expect(await stores.cloudSessions.findSeen('sprocket', 'person-dana', 'session-1')).toBeNull();
  });

  it('is a run the person started by hand, which My runs holds', async () => {
    await startWebSession(ports(), fay(), factory.id, TEXT);
    const stores = createDrizzleStores(db);
    const listing = await listRuns(stores.teams, stores.factories, stores.runs, fay(), {
      phases: [],
      factoryId: null,
      teamId: null,
      mine: true,
      q: null,
      cursor: null,
      limit: 50,
    });
    if (listing.kind !== 'listed') throw new Error(listing.kind);
    expect(listing.runs.map((run) => [run.id, run.trigger])).toEqual([['session-1', 'manual']]);
  });

  it('ends when its person leaves the workspace, and no one else’s does', async () => {
    await startWebSession(ports(), fay(), factory.id, TEXT);
    await startWebSession(ports(), dana(), factory.id, 'Ship the prices.');
    // Neither is one of its person's sessions on a repository.
    const stores = createDrizzleStores(db);
    expect(await stores.cloudSessions.listOwn('sprocket', 'person-fay')).toEqual([]);

    await endSessionsOfFormerMember(ports(), { workspaceId: 'sprocket', personId: 'person-fay' });
    expect((await stores.cloudSessions.find('session-1'))?.status).toBe('stopped');
    expect((await stores.cloudSessions.find('session-2'))?.status).toBe('starting');
  });
});

describe('a session with a factory, through the session pool', () => {
  /** The ports over a fake pool that answers `facts`, and says `waiting` of its ids. */
  function onPool(facts: Partial<FakeFacts> = {}, waiting = new Map<string, Waiting>()) {
    const held = fakePool(facts, waiting);
    return { ...held, ports: { ...ports(), pool: held.pool } };
  }

  const refused: Array<[StartRefusal, unknown]> = [
    ['runners_offline', { kind: 'no_runner' }],
    ['github_unavailable', { kind: 'github_unavailable' }],
    ['repository_not_covered', { kind: 'repository_not_offered' }],
    ['no_model_key', { kind: 'no_model_key', harness: 'claude' }],
    ['harness_not_run', { kind: 'harness_not_offered' }],
  ];
  it.each(refused)('answers %s as %o, recording and queueing nothing', async (refusal, answer) => {
    const { ports: onIt, queued, pool } = onPool(REFUSED_BY[refusal]);
    expect(await startWebSession(onIt, fay(), factory.id, TEXT)).toEqual(answer);
    expect(pool.startFacts).toHaveBeenCalledWith('sprocket');
    expect(queued).toEqual([]);
    expect(await createDrizzleStores(db).cloudSessions.find('session-1')).toBeNull();
    expect(await heldSessions()).toBe(0);
  });

  it('queues the orchestrator’s start on no runner, and answers why it waits', async () => {
    const { ports: onIt, queued } = onPool({}, new Map([['session-1', 'workspace_cap']]));
    const answer = await startWebSession(onIt, fay(), factory.id, TEXT);
    expect(answer).toMatchObject({
      kind: 'ok',
      session: {
        id: 'session-1',
        status: 'starting',
        runnerId: null,
        repository: 'sprocket/catalog-portal',
        waiting: 'workspace_cap',
      },
    });
    expect(queued).toHaveLength(1);
    expect(queued[0]?.agentRun).toMatchObject({ agent: 'orchestrator' });
  });

  it('starts a factory that lists no repository while GitHub does not answer', async () => {
    const stores = createDrizzleStores(db);
    const saved = await stores.factories.save('sprocket', factory.id, {
      baseVersion: factory.latestVersion,
      files: CODE_REVIEW_TEAM_FILES,
      personId: 'person-dana',
    });
    if (saved.kind !== 'saved') throw new Error(saved.kind);
    const plain = { ...factory, latestVersion: saved.version.version };
    const { ports: onIt, queued } = onPool(REFUSED_BY.github_unavailable);
    expect(await startWebSession(onIt, fay(), plain.id, TEXT)).toMatchObject({
      kind: 'ok',
      session: { status: 'starting', repository: null, waiting: null },
    });
    expect(queued).toHaveLength(1);
  });

  it('ends a start the pool cannot take failed, runner_unreachable, and still answers it', async () => {
    const { ports: onIt, state } = onPool();
    state.unreachable = true;
    expect(await startWebSession(onIt, fay(), factory.id, TEXT)).toMatchObject({
      kind: 'ok',
      session: { status: 'failed', errorCode: 'runner_unreachable', waiting: null },
    });
  });
});
