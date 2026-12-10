import { CODE_REVIEW_TEAM_FILES } from '@consola/factory-spec';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Database } from '../adapters/persistence/database.js';
import { createDrizzleStores } from '../adapters/persistence/stores.js';
import {
  makeTestWorkspace,
  openTestDatabase,
} from '../adapters/persistence/database.test-helpers.js';
import type { Caller } from '../domain/caller.js';
import type { Factory } from '../domain/factory.js';
import { NO_RUNS } from '../domain/run.js';
import type { RunWrite } from '../domain/run.js';
import type { Team } from '../domain/team.js';
import type { FactoryStore, RunStore, TeamStore } from './ports.js';
import { listRuns, readRun, recordRun } from './runs.js';
import type { RunsQuery } from './runs.js';
import { callerAs as caller, fakeMembership } from './membership.test-helpers.js';
import type { FakeMembership } from './membership.test-helpers.js';
import { factoryMaking } from '../domain/factory.test-helpers.js';

let db: Database;
let close: () => Promise<void>;
let teams: TeamStore;
let factories: FactoryStore;
let runs: RunStore;
let membership: FakeMembership;

beforeEach(async () => {
  ({ db, close } = await openTestDatabase());
  ({ teams, factories, runs } = createDrizzleStores(db));
  membership = fakeMembership();
});

afterEach(async () => {
  await close();
});

const dana = () => caller('person-dana', 'owner');
const eli = () => caller('person-eli', 'admin');
const fay = () => caller('person-fay', 'member');
const gus = () => caller('person-gus', 'member');

type Acme = { general: Team; platform: Team; site: Factory; infra: Factory };

/**
 * Acme: Dana (owner), Eli (admin), Fay and Gus (members), all in General; Platform holds only
 * Fay. General owns the Site factory, Platform the Infra factory.
 */
async function acme(): Promise<Acme> {
  await makeTestWorkspace(db, membership, 'acme', [
    ['person-dana', 'owner'],
    ['person-eli', 'admin'],
    ['person-fay', 'member'],
    ['person-gus', 'member'],
  ]);
  const platform = await teams.create('acme', 'Platform');
  if (platform === 'name-taken') throw new Error('Platform was taken');
  await teams.addMember('acme', platform.id, 'person-fay');
  const [general] = await teams.list('acme');
  if (!general) throw new Error('Acme has no first team');
  const site = await factories.create('acme', factoryMaking('Site', general.id, 'p'));
  const infra = await factories.create('acme', factoryMaking('Infra', platform.id, 'p'));
  if (typeof site === 'string' || typeof infra === 'string') throw new Error('not made');
  return { general, platform, site, infra };
}

const at = (minutes: number) => new Date(Date.UTC(2026, 10, 20, 10, minutes)).toISOString();

/** An agent run on a pull request's event: its session holds its conversation. */
const agentRun = (id: string, factoryId: string, overrides: Partial<RunWrite> = {}) =>
  ({
    id,
    factoryId,
    factoryVersion: 1,
    agent: 'orchestrator',
    status: 'running',
    trigger: 'event',
    triggerDetail: 'pull_request',
    startedBy: null,
    item: {
      url: `https://github.com/acme/site/pull/${id.length}`,
      title: `Nightly fixes for ${id}`,
      kind: 'pr',
      repo: 'acme/site',
      number: id.length,
    },
    runner: 'cloud',
    request: { text: `Review ${id}.` },
    conversation: id,
    summary: null,
    error: null,
    costUsd: null,
    createdAt: at(0),
    startedAt: null,
    finishedAt: null,
    updatedAt: at(0),
    ...overrides,
  }) satisfies RunWrite;

/** A request a person made in Slack. */
const slackRequest = (id: string, factoryId: string, overrides: Partial<RunWrite> = {}) =>
  agentRun(id, factoryId, {
    triggerDetail: 'slack_mention',
    item: {
      url: 'https://acme.slack.com/archives/C1/p1',
      title: `Do ${id}.`,
      kind: 'slack',
      repo: null,
      number: null,
    },
    request: { text: `Do ${id}.` },
    ...overrides,
  });

async function recorded(workspaceId: string, run: RunWrite) {
  const answer = await recordRun(runs, workspaceId, run);
  if (answer.kind !== 'recorded') throw new Error(`${run.id} was not recorded: ${answer.kind}`);
}

const query = (overrides: Partial<RunsQuery> = {}): RunsQuery => ({
  phases: [],
  factoryId: null,
  teamId: null,
  mine: false,
  q: null,
  cursor: null,
  limit: 50,
  ...overrides,
});

async function listedBy(who: Caller, overrides: Partial<RunsQuery> = {}) {
  const answer = await listRuns(teams, factories, runs, who, query(overrides));
  if (answer.kind !== 'listed') throw new Error(`not listed: ${answer.kind}`);
  return answer;
}

const idsListedBy = async (who: Caller, overrides: Partial<RunsQuery> = {}) =>
  (await listedBy(who, overrides)).runs.map((run) => run.id);

/** Acme with a run of each factory: Site's on a pull request, Infra's asked in Slack by Fay. */
async function acmeWithRuns(): Promise<Acme> {
  const made = await acme();
  await recorded('acme', agentRun('site-nightly', made.site.id, { createdAt: at(1) }));
  await recorded(
    'acme',
    slackRequest('infra-ask', made.infra.id, {
      createdAt: at(2),
      startedBy: 'person-fay',
      status: 'waiting',
    }),
  );
  return made;
}

describe('listRuns', () => {
  it("shows owners and admins every factory's runs, and a member their teams' only", async () => {
    await acmeWithRuns();
    expect(await idsListedBy(dana())).toEqual(['infra-ask', 'site-nightly']);
    expect(await idsListedBy(eli())).toEqual(['infra-ask', 'site-nightly']);
    expect(await idsListedBy(fay())).toEqual(['infra-ask', 'site-nightly']);
    expect(await idsListedBy(gus())).toEqual(['site-nightly']);
  });

  it('counts and offers only what the caller sees', async () => {
    const { general, platform, site } = await acmeWithRuns();
    const forGus = await listedBy(gus());
    expect(forGus.counts).toEqual({ ...NO_RUNS, active: 1 });
    expect(forGus.facets).toEqual({
      factories: [{ id: site.id, name: 'Site', teamId: general.id, latestVersion: 1 }],
      teams: [{ id: general.id, name: general.name }],
    });
    const forDana = await listedBy(dana());
    expect(forDana.counts).toEqual({ ...NO_RUNS, active: 1, 'needs-you': 1 });
    expect(forDana.facets.teams.map((team) => team.id)).toEqual([general.id, platform.id]);
  });

  it('narrows to a factory or team, and to nothing for one the caller does not see', async () => {
    const { platform, site, infra } = await acmeWithRuns();
    expect(await idsListedBy(dana(), { factoryId: site.id })).toEqual(['site-nightly']);
    expect(await idsListedBy(dana(), { teamId: platform.id })).toEqual(['infra-ask']);
    const hidden = await listedBy(gus(), { factoryId: infra.id });
    expect(hidden.runs).toEqual([]);
    expect(hidden.counts).toEqual(NO_RUNS);
    expect(await idsListedBy(gus(), { teamId: platform.id })).toEqual([]);
    expect(await idsListedBy(dana(), { factoryId: 'no-such-factory' })).toEqual([]);
  });

  it("lists the caller's own runs for `mine`, and filters by phase and title", async () => {
    await acmeWithRuns();
    expect(await idsListedBy(fay(), { mine: true })).toEqual(['infra-ask']);
    expect(await idsListedBy(dana(), { mine: true })).toEqual([]);
    expect(await idsListedBy(dana(), { phases: ['needs-you'] })).toEqual(['infra-ask']);
    expect(await idsListedBy(dana(), { q: '  NIGHTLY ' })).toEqual(['site-nightly']);
  });

  it('pages with a cursor it handed out, and refuses one it did not', async () => {
    await acmeWithRuns();
    const first = await listedBy(dana(), { limit: 1 });
    expect(first.runs.map((run) => run.id)).toEqual(['infra-ask']);
    expect(first.nextCursor).toEqual(expect.any(String));
    const second = await listedBy(dana(), { limit: 1, cursor: first.nextCursor });
    expect(second.runs.map((run) => run.id)).toEqual(['site-nightly']);
    expect(second.nextCursor).toBeNull();
    expect(await listRuns(teams, factories, runs, dana(), query({ cursor: 'nope!' }))).toEqual({
      kind: 'invalid-cursor',
    });
  });

  it("is empty for a workspace that holds no factory, another's runs aside", async () => {
    await acmeWithRuns();
    await makeTestWorkspace(db, membership, 'sprocket', [['person-dana', 'owner']]);
    expect(await listedBy(caller('person-dana', 'owner', 'sprocket'))).toEqual({
      kind: 'listed',
      runs: [],
      nextCursor: null,
      counts: NO_RUNS,
      facets: {
        factories: [],
        teams: [expect.objectContaining({ id: expect.any(String) })],
      },
    });
  });
});

describe('readRun', () => {
  it('reads a run the caller sees: its first agent, its request and its conversation', async () => {
    await acmeWithRuns();
    expect(await readRun(teams, factories, runs, fay(), 'infra-ask')).toEqual({
      kind: 'found',
      run: expect.objectContaining({ id: 'infra-ask', status: 'waiting', phase: 'needs-you' }),
      agent: 'orchestrator',
      request: { text: 'Do infra-ask.' },
      conversation: 'infra-ask',
      // No session holds a run recorded alone.
      harness: null,
      // Version 1 of a factory holds no files, so no team.
      agents: [],
    });
  });

  it('names the agents of the team, from the version the run started from', async () => {
    const { site } = await acme();
    const saved = await factories.save('acme', site.id, {
      baseVersion: 1,
      files: CODE_REVIEW_TEAM_FILES,
      personId: 'person-dana',
    });
    if (saved.kind !== 'saved') throw new Error(`not saved: ${saved.kind}`);
    await recorded('acme', agentRun('review-v2', site.id, { factoryVersion: 2 }));
    await recorded('acme', agentRun('review-v1', site.id, { factoryVersion: 1 }));

    const v2 = await readRun(teams, factories, runs, gus(), 'review-v2');
    expect(v2.kind === 'found' && v2.agents.map((agent) => agent.name)).toEqual(
      expect.arrayContaining(['orchestrator']),
    );
    const v1 = await readRun(teams, factories, runs, gus(), 'review-v1');
    expect(v1.kind === 'found' && v1.agents).toEqual([]);
  });

  it("finds no run of a factory the caller does not see, nor another workspace's", async () => {
    await acmeWithRuns();
    expect(await readRun(teams, factories, runs, gus(), 'infra-ask')).toEqual({
      kind: 'not-found',
    });
    expect(await readRun(teams, factories, runs, gus(), 'site-nightly')).toEqual(
      expect.objectContaining({ kind: 'found' }),
    );

    await makeTestWorkspace(db, membership, 'sprocket', [['person-dana', 'owner']]);
    const [sprocketTeam] = await teams.list('sprocket');
    const sprocketFactory = await factories.create(
      'sprocket',
      factoryMaking('Sprocket', sprocketTeam?.id ?? '', 'p'),
    );
    if (typeof sprocketFactory === 'string') throw new Error('not made');
    await recorded('sprocket', agentRun('sprocket-run', sprocketFactory.id));
    expect(await readRun(teams, factories, runs, dana(), 'sprocket-run')).toEqual({
      kind: 'not-found',
    });
    expect(
      await readRun(
        teams,
        factories,
        runs,
        caller('person-dana', 'owner', 'sprocket'),
        'sprocket-run',
      ),
    ).toEqual(expect.objectContaining({ kind: 'found' }));
  });
});

describe('recordRun', () => {
  it('records a run only once checkRun finds nothing wrong with it', async () => {
    const { site } = await acme();
    expect(
      await recordRun(
        runs,
        'acme',
        agentRun('bad', site.id, { status: 'needs-approval' as never }),
      ),
    ).toEqual({
      kind: 'invalid',
      problems: [{ field: 'status', message: expect.any(String) }],
    });
    expect(await recordRun(runs, 'acme', agentRun('good', site.id))).toEqual({
      kind: 'recorded',
    });
    expect(await recordRun(runs, 'acme', agentRun('good', 'nope'))).toEqual({
      kind: 'identity-changed',
    });
  });
});
