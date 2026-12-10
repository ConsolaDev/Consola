import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { FactoryStore, RunFilter, RunStore, TeamStore } from '../../application/ports.js';
import type { CloudSession } from '../../domain/cloudSession.js';
import type { Factory } from '../../domain/factory.js';
import { checkRun } from '../../domain/run.js';
import type { RunWrite } from '../../domain/run.js';
import { createCloudSessionStore } from './cloudSessions.js';
import type { Database } from './database.js';
import { createFactoryStore } from './factories.js';
import { createRunStore } from './runs.js';
import { cloudSessions as cloudSessionTable, runs as runTable } from './tables.js';
import { createTeamStore, openWorkspace } from './teams.js';
import { openTestDatabase } from './database.test-helpers.js';
import { factoryMaking } from '../../domain/factory.test-helpers.js';

let db: Database;
let close: () => Promise<void>;
let runs: RunStore;
let factories: FactoryStore;
let teams: TeamStore;

beforeEach(async () => {
  ({ db, close } = await openTestDatabase());
  runs = createRunStore(db);
  factories = createFactoryStore(db);
  teams = createTeamStore(db);
});

afterEach(async () => {
  await close();
});

/** Opens `workspaceId` as making it does, with a factory in its first team. */
async function workspaceWithFactory(workspaceId: string, name = 'Deploys'): Promise<Factory> {
  await db.transaction((tx) => openWorkspace(tx, { workspaceId, ownerId: 'person-dana' }));
  const [first] = await teams.list(workspaceId);
  if (!first) throw new Error(`${workspaceId} has no first team`);
  return madeFactory(workspaceId, name, first.id);
}

async function madeFactory(workspaceId: string, name: string, teamId: string) {
  const factory = await factories.create(workspaceId, factoryMaking(name, teamId, 'person-dana'));
  if (typeof factory === 'string') throw new Error(`${name} was not made: ${factory}`);
  return factory;
}

/** A time `minutes` after a fixed start, as the app writes one. */
const at = (minutes: number) => new Date(Date.UTC(2026, 10, 20, 10, minutes)).toISOString();

let factoryId = '';

/** An agent run an automation started on a pull request's event. */
const agentRun = (id: string, overrides: Partial<RunWrite> = {}): RunWrite => ({
  id,
  factoryId,
  factoryVersion: 1,
  agent: 'orchestrator',
  status: 'running',
  trigger: 'event',
  triggerDetail: 'pull_request',
  startedBy: null,
  item: {
    url: 'https://github.com/acme/api/pull/7',
    title: 'Review the nightly build',
    kind: 'pr',
    repo: 'acme/api',
    number: 7,
  },
  runner: 'cloud',
  request: { text: `Review ${id}.` },
  conversation: id,
  summary: null,
  error: null,
  costUsd: null,
  createdAt: at(0),
  startedAt: at(0),
  finishedAt: null,
  updatedAt: at(0),
  ...overrides,
});

/** A request a person made in Slack or the web app: about no pull request. */
const request = (id: string, overrides: Partial<RunWrite> = {}): RunWrite =>
  agentRun(id, {
    triggerDetail: 'slack_mention',
    startedBy: 'person-dana',
    item: null,
    request: { text: `Do ${id}.` },
    ...overrides,
  });

/** Records `run` in `workspaceId` once it is checked, answering what the store said. */
async function record(run: RunWrite, workspaceId = 'acme') {
  const checked = checkRun(run);
  if (!checked.ok) throw new Error(`not a run: ${JSON.stringify(checked.problems)}`);
  return runs.record(workspaceId, checked.run);
}

const everything = (overrides: Partial<RunFilter> = {}): RunFilter => ({
  factoryIds: [factoryId],
  viewerId: 'person-dana',
  startedBy: null,
  q: null,
  ...overrides,
});

const firstPage: Parameters<RunStore['list']>[2] = { phases: [], after: null, limit: 50 };

async function listedIds(filter: Partial<RunFilter> = {}, page = firstPage) {
  return (await runs.list('acme', everything(filter), page)).runs.map((run) => run.id);
}

describe('the run store', () => {
  beforeEach(async () => {
    factoryId = (await workspaceWithFactory('acme')).id;
  });

  it('records a run and reads it back, with its factory, first agent, request and conversation', async () => {
    expect(await record(agentRun('nightly', { costUsd: 0.25 }))).toBe('recorded');
    const found = await runs.get('acme', 'nightly', null);
    expect(found).toEqual({
      run: {
        id: 'nightly',
        title: 'Review the nightly build',
        status: 'running',
        phase: 'active',
        factory: { id: factoryId, name: 'Deploys', version: 1 },
        teamId: expect.any(String),
        trigger: 'event',
        triggerDetail: 'pull_request',
        startedBy: null,
        item: agentRun('nightly').item,
        runner: 'cloud',
        summary: null,
        error: null,
        costUsd: 0.25,
        createdAt: at(0),
        startedAt: at(0),
        finishedAt: null,
        updatedAt: at(0),
      },
      agent: 'orchestrator',
      request: { text: 'Review nightly.' },
      conversation: 'nightly',
      // No session holds it here.
      harness: null,
    });
  });

  it("reads the harness its conversation's session runs on, in its own workspace alone", async () => {
    const session = (workspaceId: string, harness: CloudSession['harness']): CloudSession => ({
      id: 'nightly',
      workspaceId,
      personId: null,
      repository: 'acme/api',
      harness,
      status: 'running',
      title: null,
      hostUrl: null,
      error: null,
      errorCode: null,
      runnerId: null,
      createdAt: 1000,
      endedAt: null,
      origin: null,
      agentRun: null,
    });
    expect(await record(agentRun('nightly'))).toBe('recorded');
    const sessions = createCloudSessionStore(db);
    await sessions.insert(session('globex', 'claude'));
    expect((await runs.get('acme', 'nightly', null))?.harness).toBeNull();
    await db.delete(cloudSessionTable);
    await sessions.insert(session('acme', 'codex'));
    expect((await runs.get('acme', 'nightly', null))?.harness).toBe('codex');
  });

  it('lists runs newest first, a page at a time', async () => {
    for (let minute = 0; minute < 5; minute++) {
      await record(agentRun(`run-${minute}`, { createdAt: at(minute), updatedAt: at(minute) }));
    }
    // Two at the same moment are ordered by id, and no page skips or repeats one.
    await record(agentRun('run-4b', { createdAt: at(4), updatedAt: at(4) }));
    await record(request('ship', { createdAt: at(9) }));

    const first = await runs.list('acme', everything(), { phases: [], after: null, limit: 3 });
    expect(first.runs.map((run) => run.id)).toEqual(['ship', 'run-4b', 'run-4']);
    expect(first.next).toEqual({ createdAt: at(4), id: 'run-4' });
    const second = await runs.list('acme', everything(), {
      phases: [],
      after: first.next,
      limit: 3,
    });
    expect(second.runs.map((run) => run.id)).toEqual(['run-3', 'run-2', 'run-1']);
    const third = await runs.list('acme', everything(), {
      phases: [],
      after: second.next,
      limit: 3,
    });
    expect(third).toEqual({ runs: [expect.objectContaining({ id: 'run-0' })], next: null });
  });

  it('filters by phase, starter and title, and counts each phase', async () => {
    await record(agentRun('done', { status: 'completed' }));
    await record(agentRun('broke', { status: 'failed' }));
    await record(request('mine', { startedBy: 'person-fay', status: 'cancelled' }));
    await record(request('ship', { startedBy: 'person-fay', status: 'waiting' }));
    await record(
      agentRun('event', {
        item: {
          url: 'https://github.com/acme/api/pull/8',
          title: '100% faster_builds',
          kind: 'pr',
          repo: 'acme/api',
          number: 8,
        },
      }),
    );

    // Made at one moment, so listed by id, the last first.
    expect(await listedIds({}, { ...firstPage, phases: ['failed', 'needs-you'] })).toEqual([
      'ship',
      'broke',
    ]);
    expect(await listedIds({ startedBy: 'person-fay' })).toEqual(['ship', 'mine']);
    expect(await listedIds({ q: 'NIGHTLY' })).toEqual(['done', 'broke']);
    expect(await listedIds({ q: '100%' })).toEqual(['event']);
    // `_` and `%` are themselves: unescaped, each would match '100% faster_builds'.
    expect(await listedIds({ q: '1_0' })).toEqual([]);
    expect(await listedIds({ q: '1%s' })).toEqual([]);
    expect(await listedIds({ q: 'do ship' })).toEqual(['ship']);

    expect(await runs.count('acme', everything())).toEqual({
      active: 1,
      'needs-you': 1,
      completed: 1,
      failed: 1,
      stopped: 1,
    });
    expect(await runs.count('acme', everything({ startedBy: 'person-fay' }))).toEqual({
      active: 0,
      'needs-you': 1,
      completed: 0,
      failed: 0,
      stopped: 1,
    });
  });

  it("reads only the factories it is given, and never another workspace's runs", async () => {
    const other = await madeFactory('acme', 'Docs', (await teams.list('acme'))[0]?.id ?? '');
    await record(agentRun('deploys-run'));
    await record({ ...agentRun('docs-run'), factoryId: other.id });
    expect(await listedIds({ factoryIds: [other.id] })).toEqual(['docs-run']);
    expect(await listedIds({ factoryIds: [] })).toEqual([]);

    const globex = await workspaceWithFactory('globex');
    await record({ ...agentRun('globex-run'), factoryId: globex.id }, 'globex');
    expect(await runs.get('acme', 'globex-run', null)).toBeNull();
    expect(await listedIds({ factoryIds: [globex.id] })).toEqual([]);
  });

  it('keeps a newer record of a run: an older one changes nothing', async () => {
    await record(agentRun('nightly', { status: 'completed', updatedAt: at(5) }));
    expect(await record(agentRun('nightly', { status: 'running', updatedAt: at(4) }))).toBe(
      'stale',
    );
    expect((await runs.get('acme', 'nightly', null))?.run.status).toBe('completed');
    // The same moment again is the same record: it is taken.
    expect(await record(agentRun('nightly', { status: 'failed', updatedAt: at(5) }))).toBe(
      'recorded',
    );
    expect((await runs.get('acme', 'nightly', null))?.run.status).toBe('failed');
  });

  it("never changes a run's factory, and refuses a version not saved", async () => {
    const other = await madeFactory('acme', 'Docs', (await teams.list('acme'))[0]?.id ?? '');
    await record(agentRun('ship'));
    expect(await record({ ...agentRun('ship', { updatedAt: at(1) }), factoryId: other.id })).toBe(
      'identity-changed',
    );
    expect(await record(agentRun('d', { factoryVersion: 9 }))).toBe('factory-not-found');
    expect(await record({ ...agentRun('e'), factoryId: 'nope' })).toBe('factory-not-found');
    expect(await runs.get('acme', 'd', null)).toBeNull();
  });

  it("refuses a row that breaks the domain's words, should one get past checkRun", async () => {
    const row = {
      workspaceId: 'acme',
      runId: 'raw',
      factoryId,
      factoryVersion: 1,
      agent: 'orchestrator',
      title: 'raw',
      status: 'running' as const,
      phase: 'active' as const,
      trigger: 'event' as const,
      runner: 'cloud',
      requestText: 'Raw.',
      conversationSessionId: 'raw',
      createdAt: new Date(),
      updatedAt: new Date(),
    };
    await expect(
      db.insert(runTable).values({ ...row, status: 'needs-approval' as never }),
    ).rejects.toThrow();
    await expect(
      db.insert(runTable).values({ ...row, trigger: 'cron' as never }),
    ).rejects.toThrow();
    await db.insert(runTable).values(row);
    expect((await runs.get('acme', 'raw', null))?.agent).toBe('orchestrator');
  });
});

describe("the run store's private runs", () => {
  beforeEach(async () => {
    factoryId = (await workspaceWithFactory('acme')).id;
    // Fay's request from the web app: private. Dana's request and an automation's run are not.
    await record(
      request('fay-web', {
        trigger: 'manual',
        triggerDetail: 'web',
        startedBy: 'person-fay',
        createdAt: at(3),
      }),
    );
    await record(request('dana-ask', { startedBy: 'person-dana', createdAt: at(2) }));
    await record(agentRun('nightly', { createdAt: at(1) }));
  });

  const filterFor = (viewerId: string) => everything({ viewerId });

  it('lists and counts a private run for its starter alone', async () => {
    const listed = async (viewerId: string) =>
      (await runs.list('acme', filterFor(viewerId), firstPage)).runs.map((run) => run.id);
    expect(await listed('person-fay')).toEqual(['fay-web', 'dana-ask', 'nightly']);
    expect(await listed('person-dana')).toEqual(['dana-ask', 'nightly']);
    const total = async (viewerId: string) =>
      Object.values(await runs.count('acme', filterFor(viewerId))).reduce((a, b) => a + b, 0);
    expect(await total('person-fay')).toBe(3);
    expect(await total('person-dana')).toBe(2);
    // Filtered by who started it, another person's private run is still not theirs to see.
    expect(
      (
        await runs.list(
          'acme',
          everything({ viewerId: 'person-dana', startedBy: 'person-fay' }),
          firstPage,
        )
      ).runs,
    ).toEqual([]);
  });

  it('reads a private run for its starter and the app alone', async () => {
    expect((await runs.get('acme', 'fay-web', 'person-fay'))?.run.id).toBe('fay-web');
    expect(await runs.get('acme', 'fay-web', 'person-dana')).toBeNull();
    expect((await runs.get('acme', 'fay-web', null))?.run.id).toBe('fay-web');
  });
});
