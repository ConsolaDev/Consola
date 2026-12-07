import { createHash } from 'node:crypto';
import { OFFER_HOLD_SECONDS } from '@consola/runner-protocol';
import type { AgentRun, WorkQuery } from '@consola/runner-protocol';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { memoryLog } from '@consola/logging/testing';
import type { MemoryLog } from '@consola/logging/testing';
import type {
  CloudSessionStore,
  CoveredRepositories,
  ModelKeyReader,
  PoolPorts,
  RunnerLeaseStore,
  SessionPool,
  SessionRepositories,
} from '../../application/ports.js';
import { claimLease, lookForWork } from '../../application/runnerPool.js';
import type { CloudSession } from '../../domain/cloudSession.js';
import { SHARED_POOL } from '../../domain/runnerLease.js';
import type { PoolSettings } from '../../domain/runnerLease.js';
import { createCloudSessionStore } from '../persistence/cloudSessions.js';
import { createConversationRecordStore } from '../persistence/conversationRecords.js';
import { openTestDatabase } from '../persistence/database.test-helpers.js';
import type { Database } from '../persistence/database.js';
import { createRunnerLeaseStore } from '../persistence/runnerLeases.js';
import { createSandboxLinkStore } from '../persistence/sandboxLinks.js';
import { createLeasedPool } from './leasedPool.js';

/** 2026-11-28T10:20:00Z, in seconds. */
const NOW = 1_795_861_200;

const SETTINGS: PoolSettings = {
  leaseSeconds: 90,
  maxSessionsPerWorkspace: 1,
  startWaitSeconds: 600,
  sweepFrom: 0,
};

const AGENT_RUN: AgentRun = {
  agent: 'orchestrator',
  prompt: 'Review sprocket/catalog-portal#7.',
  agents: [{ name: 'reviewer', description: 'Reviews a change.', instructions: 'You review.' }],
  files: [{ path: 'factory.yml', content: 'repos:\n  - sprocket/catalog-portal\n' }],
};

const QUERY: WorkQuery = { runnerId: 'runner-a', slots: 2, harnesses: ['claude'], takeovers: true };

let db: Database;
let close: () => Promise<void>;
let sessions: CloudSessionStore;
let leases: RunnerLeaseStore;
let now: number;
let lines: MemoryLog;
let wakes: number;
let covered: CoveredRepositories;
let ports: PoolPorts;
let pool: SessionPool;

/** Acme holds a Claude key; no other workspace holds any. A key is never read here. */
const modelKeys: ModelKeyReader = {
  keyFor: () => Promise.reject(new Error('a start never reads a key')),
  harnessesWithKeys: (workspaceId) => Promise.resolve(workspaceId === 'acme' ? ['claude'] : []),
};
const repositories: SessionRepositories = { covered: () => Promise.resolve(covered) };

beforeEach(async () => {
  ({ db, close } = await openTestDatabase());
  sessions = createCloudSessionStore(db);
  leases = createRunnerLeaseStore(db);
  now = NOW;
  lines = memoryLog();
  wakes = 0;
  covered = { kind: 'ok', repositories: ['sprocket/catalog-portal'] };
  ports = {
    leases,
    sessions,
    records: createConversationRecordStore(db),
    links: createSandboxLinkStore(db),
    clock: { nowSeconds: () => now },
    settings: SETTINGS,
    sessionSecrets: null,
    log: lines.log,
    sha256: (bytes) => createHash('sha256').update(bytes).digest('hex'),
    wake: () => {
      wakes += 1;
    },
  };
  pool = createLeasedPool({ ...ports, modelKeys, repositories });
});

afterEach(async () => {
  await close();
});

/** A person's session on Sprocket's repository, recorded `starting` as a start in the pool is. */
async function recorded(id: string): Promise<CloudSession> {
  const session: CloudSession = {
    id,
    workspaceId: 'acme',
    personId: 'person-1',
    repository: 'sprocket/catalog-portal',
    harness: 'claude',
    status: 'starting',
    title: null,
    hostUrl: null,
    error: null,
    errorCode: null,
    runnerId: null,
    createdAt: now,
    endedAt: null,
    origin: null,
    agentRun: null,
  };
  await sessions.insert(session);
  return session;
}

/** `id` recorded, queued, offered to runner-a and claimed by it: its lease is held at 1. */
async function held(id: string): Promise<CloudSession> {
  const session = await recorded(id);
  await pool.queue(session, null);
  expect(await lookForWork(ports, QUERY)).toMatchObject({ kind: 'start', sessionId: id });
  expect(await claimLease(ports, id, { runnerId: 'runner-a', lease: 0 })).toMatchObject({
    kind: 'claimed',
  });
  return session;
}

describe('the leased pool: a start’s facts', () => {
  it('are offline before any runner asked for work', async () => {
    expect(await pool.startFacts('acme')).toEqual({
      runners: 'offline',
      harnessesRun: [],
      harnessesWithKeys: ['claude'],
      repositories: ['sprocket/catalog-portal'],
    });
  });

  it('are online once a runner asked, with the harnesses it runs and the workspace’s keys', async () => {
    await lookForWork(ports, { ...QUERY, harnesses: ['claude', 'codex'] });
    expect(await pool.startFacts('acme')).toEqual({
      runners: 'online',
      harnessesRun: ['claude', 'codex'],
      harnessesWithKeys: ['claude'],
      repositories: ['sprocket/catalog-portal'],
    });
    expect(await pool.startFacts('globex')).toMatchObject({ harnessesWithKeys: [] });
  });

  it('say the repositories are unavailable when GitHub does not answer', async () => {
    covered = { kind: 'unavailable' };
    expect(await pool.startFacts('acme')).toMatchObject({ repositories: 'unavailable' });
  });
});

describe('the leased pool: queue', () => {
  it('puts the start in line as its lease, with the agent run, and wakes the polls', async () => {
    const session = await recorded('s-1');
    await pool.queue(session, AGENT_RUN);
    expect(await leases.ofPool(SHARED_POOL)).toEqual([
      expect.objectContaining({
        workspaceId: 'acme',
        sessionId: 's-1',
        harness: 'claude',
        number: 0,
        runnerId: null,
        queuedAt: NOW,
      }),
    ]);
    expect(wakes).toBe(1);
    // The agent run is the claim's to read.
    expect(await lookForWork(ports, QUERY)).toMatchObject({ kind: 'start', sessionId: 's-1' });
    expect(await claimLease(ports, 's-1', { runnerId: 'runner-a', lease: 0 })).toMatchObject({
      kind: 'claimed',
      claimed: { agentRun: AGENT_RUN },
    });
  });

  it('rejects when the line cannot be written, for the caller to end the session', async () => {
    const failing = createLeasedPool({
      ...ports,
      leases: { ...leases, queue: () => Promise.reject(new Error('the database went away')) },
      modelKeys,
      repositories,
    });
    await expect(failing.queue(await recorded('s-1'), null)).rejects.toThrow();
  });
});

describe('the leased pool: stop', () => {
  it('marks a held lease, so its holder hears stop', async () => {
    const session = await held('s-1');
    await sessions.update('s-1', 'starting', { status: 'stopped', endedAt: now });
    await pool.stop(session);
    expect(await leases.ofPool(SHARED_POOL)).toEqual([
      expect.objectContaining({ sessionId: 's-1', runnerId: 'runner-a', stopAsked: true }),
    ]);
    expect(await lookForWork(ports, QUERY)).toEqual({ kind: 'stop', sessionId: 's-1', lease: 1 });
  });

  it('removes a start nobody holds, so nothing ever claims it', async () => {
    const session = await recorded('s-1');
    await pool.queue(session, null);
    await sessions.update('s-1', 'starting', { status: 'stopped', endedAt: now });
    await pool.stop(session);
    expect(await leases.ofPool(SHARED_POOL)).toEqual([]);
  });

  it('never throws, and says what it could not ask by the session’s id alone', async () => {
    const failing = createLeasedPool({
      ...ports,
      leases: { ...leases, askStop: () => Promise.reject(new Error('the database went away')) },
      modelKeys,
      repositories,
    });
    await expect(failing.stop(await recorded('s-1'))).resolves.toBeUndefined();
    expect(lines.messages()).toHaveLength(1);
    expect(lines.messages()[0]).toContain('s-1');
    expect(lines.messages()[0]).not.toContain('the database went away');
  });
});

describe('the leased pool: waiting', () => {
  it('reads why each start still waits from its lease', async () => {
    await held('s-1');
    // The workspace's one slot is taken: the next start waits for it.
    await pool.queue(await recorded('s-2'), null);
    expect(await pool.waiting(['s-1', 's-2'])).toEqual(
      new Map([
        ['s-1', null],
        ['s-2', 'workspace_cap'],
      ]),
    );
  });

  it('says a start with room waits for a runner once its offer was held long enough', async () => {
    await pool.queue(await recorded('s-1'), null);
    expect(await pool.waiting(['s-1'])).toEqual(new Map([['s-1', null]]));
    now += OFFER_HOLD_SECONDS + 1;
    expect(await pool.waiting(['s-1'])).toEqual(new Map([['s-1', 'runner_room']]));
  });

  it('says nothing of a session with no lease', async () => {
    expect((await pool.waiting(['s-unknown'])).size).toBe(0);
  });
});
