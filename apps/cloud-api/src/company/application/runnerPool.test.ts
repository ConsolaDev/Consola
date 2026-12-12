import { createHash } from 'node:crypto';
import {
  conversationRecordHead,
  EMPTY_RECORD_COPY_POINT,
  pointAfter,
  readRunnerMessage,
} from '@consola/runner-protocol';
import type {
  AgentRun,
  RecordBatch,
  RecordSeal,
  SandboxLinkReport,
  SessionUpdate,
  UpdateCall,
  WorkQuery,
} from '@consola/runner-protocol';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { memoryLog } from '@consola/logging/testing';
import type { MemoryLog } from '@consola/logging/testing';
import { createCloudSessionStore } from '../adapters/persistence/cloudSessions.js';
import { createConversationRecordStore } from '../adapters/persistence/conversationRecords.js';
import { answeredRecord } from '../adapters/persistence/conversationRecords.test-helpers.js';
import { openTestDatabase } from '../adapters/persistence/database.test-helpers.js';
import type { Database } from '../adapters/persistence/database.js';
import { createRunnerLeaseStore } from '../adapters/persistence/runnerLeases.js';
import { createSandboxLinkStore } from '../adapters/persistence/sandboxLinks.js';
import type { CloudSession } from '../domain/cloudSession.js';
import { SHARED_POOL } from '../domain/runnerLease.js';
import type { PoolSettings } from '../domain/runnerLease.js';
import type {
  CloudSessionStore,
  ConversationRecordStore,
  ModelKeyReader,
  PoolPorts,
  RunnerLeaseStore,
  SandboxLinkStore,
  SessionRepositories,
} from './ports.js';
import {
  applyLeasedUpdate,
  askToStop,
  claimLease,
  giveUpClaim,
  lookForWork,
  poolStartFacts,
  queueStart,
  receiveLeasedRecord,
  releaseLease,
  renewHeldLease,
  createPoolSweeper,
  sweepPool,
} from './runnerPool.js';
import { receiveRecordMessage } from './sessionRecords.js';

let db: Database;
let close: () => Promise<void>;
let sessions: CloudSessionStore;
let records: ConversationRecordStore;
let leases: RunnerLeaseStore;
let links: SandboxLinkStore;
let lines: MemoryLog;
let wakes: number;
let now: number;
let ports: PoolPorts;

/** 2026-11-28T10:20:00Z, in seconds. */
const NOW = 1_795_861_200;

const SETTINGS: PoolSettings = {
  leaseSeconds: 90,
  maxSessionsPerWorkspace: 5,
  startWaitSeconds: 600,
  sweepFrom: 0,
};

const AGENT_RUN: AgentRun = {
  agent: 'orchestrator',
  prompt: 'Review sprocket/catalog-portal#7.',
  agents: [{ name: 'reviewer', description: 'Reviews a change.', instructions: 'You review.' }],
  files: [{ path: 'factory.yml', content: 'repos:\n  - sprocket/catalog-portal\n' }],
};

beforeEach(async () => {
  ({ db, close } = await openTestDatabase());
  sessions = createCloudSessionStore(db);
  records = createConversationRecordStore(db);
  leases = createRunnerLeaseStore(db);
  links = createSandboxLinkStore(db);
  lines = memoryLog();
  wakes = 0;
  now = NOW;
  ports = {
    leases,
    sessions,
    records,
    links,
    clock: { nowSeconds: () => now },
    settings: SETTINGS,
    sessionSecrets: null,
    log: lines.log,
    sha256: (bytes) => createHash('sha256').update(bytes).digest('hex'),
    wake: () => {
      wakes += 1;
    },
  };
});

afterEach(async () => {
  await close();
});

/** A person's session on a repository, started in the shared pool: it names no runner. */
const session = (id: string, over: Partial<CloudSession> = {}): CloudSession => ({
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
  createdAt: NOW - 1200,
  endedAt: null,
  origin: null,
  agentRun: null,
  ...over,
});

/** Records the session and puts its start in line, as a start in the pool does. */
async function queued(id: string, over: Partial<CloudSession> = {}): Promise<CloudSession> {
  const started = session(id, over);
  await sessions.insert(started);
  await queueStart(ports, started, null);
  return started;
}

const QUERY: WorkQuery = { runnerId: 'runner-a', slots: 2, harnesses: ['claude'], takeovers: true };
const asked = (runnerId: string, over: Partial<WorkQuery> = {}): WorkQuery => ({
  ...QUERY,
  runnerId,
  ...over,
});

/** s-1 in line, offered to runner-a and claimed by it: its lease is held at 1. */
async function held(id = 's-1'): Promise<void> {
  await queued(id);
  expect(await lookForWork(ports, QUERY)).toEqual({
    kind: 'start',
    sessionId: id,
    lease: 0,
    takeover: false,
  });
  const claimed = await claimLease(ports, id, { runnerId: 'runner-a', lease: 0 });
  expect(claimed).toMatchObject({ kind: 'claimed', claimed: { lease: { number: 1 } } });
}

const head = (threadId: string) =>
  conversationRecordHead({ threadId, startedAt: '2026-11-28T10:00:00.000Z' });

/** A batch as the runner sends it, read back as the cell reads it. */
function batch(sessionId: string, sequence: number): RecordBatch {
  const events = [{ n: sequence }];
  const part =
    sequence === 0
      ? { head: head(sessionId), events, appDocuments: [] }
      : { events, appDocuments: [] };
  const read = readRunnerMessage(
    JSON.parse(JSON.stringify({ type: 'record.batch', sessionId, sequence, part })),
  );
  if (!read.ok || read.value.type !== 'record.batch') throw new Error('not a batch');
  return read.value;
}

const seal = (sessionId: string, sequence: number): RecordSeal => ({
  type: 'record.seal',
  sessionId,
  sequence,
  end: { endedAt: '2026-11-28T10:15:00.000Z', cutOff: null },
});

const update = (over: Partial<SessionUpdate> = {}): SessionUpdate => ({
  type: 'session.update',
  sessionId: 's-1',
  ...over,
});

const link = (port: number): SandboxLinkReport => ({
  port,
  url: `https://${port}-sbx-sprocket-1.e2b.app`,
  headers: {},
  endsBy: NOW + 3600,
});

describe('queueStart and lookForWork', () => {
  it('puts a start in line and wakes the polls, and a runner that asks is offered it', async () => {
    const started = session('s-1');
    await sessions.insert(started);
    await queueStart(ports, started, AGENT_RUN);
    expect(wakes).toBe(1);
    expect(await leases.ofPool(SHARED_POOL)).toMatchObject([
      {
        workspaceId: 'acme',
        sessionId: 's-1',
        pool: SHARED_POOL,
        harness: 'claude',
        number: 0,
        runnerId: null,
        queuedAt: NOW,
      },
    ]);

    expect(await lookForWork(ports, QUERY)).toEqual({
      kind: 'start',
      sessionId: 's-1',
      lease: 0,
      takeover: false,
    });
    // Offered once: the next look, within the offer's hold, finds nothing.
    expect(await lookForWork(ports, asked('runner-b'))).toBeNull();
    // The claim carries the agent run it was queued with.
    expect(await claimLease(ports, 's-1', { runnerId: 'runner-a', lease: 0 })).toMatchObject({
      kind: 'claimed',
      claimed: { lease: { number: 1 }, agentRun: AGENT_RUN },
    });
  });

  it('offers nothing to a runner that runs none of its harnesses', async () => {
    await queued('s-1', { harness: 'codex' });
    expect(await lookForWork(ports, QUERY)).toBeNull();
    expect(await lookForWork(ports, asked('runner-b', { harnesses: ['codex'] }))).toMatchObject({
      kind: 'start',
      sessionId: 's-1',
    });
  });
});

describe('claimLease', () => {
  it('answers a claim made again (its answer lost on the wire) with the same lease, and another runner taken', async () => {
    await queued('s-1');
    await lookForWork(ports, QUERY);
    const first = await claimLease(ports, 's-1', { runnerId: 'runner-a', lease: 0 });
    expect(first).toEqual({
      kind: 'claimed',
      claimed: {
        lease: expect.objectContaining({
          sessionId: 's-1',
          number: 1,
          runnerId: 'runner-a',
          expiresAt: NOW + 90,
          renewedAt: NOW,
          takeover: false,
        }),
        session: session('s-1'),
        takeover: null,
        agentRun: null,
        gitToken: null,
        relayTokenSealed: null,
      },
    });

    now += 5;
    expect(await claimLease(ports, 's-1', { runnerId: 'runner-a', lease: 0 })).toEqual(first);
    expect(await leases.ofPool(SHARED_POOL)).toHaveLength(1);
    expect(await claimLease(ports, 's-1', { runnerId: 'runner-b', lease: 0 })).toEqual({
      kind: 'taken',
    });
    expect(await claimLease(ports, 's-1', { runnerId: 'runner-b', lease: 1 })).toEqual({
      kind: 'taken',
    });
    expect(await leases.ofPool(SHARED_POOL)).toMatchObject([{ number: 1, runnerId: 'runner-a' }]);
  });

  it('answers ended for a session the app does not hold', async () => {
    expect(await claimLease(ports, 'nope', { runnerId: 'runner-a', lease: 0 })).toEqual({
      kind: 'ended',
    });
  });

  it('answers ended for a session stopped while it waited, and leaves no lease', async () => {
    await queued('s-1');
    await lookForWork(ports, QUERY);
    // The person's stop ended the row as the start was offered, before its lease was let go.
    expect(await sessions.update('s-1', 'starting', { status: 'stopped', endedAt: NOW })).toBe(
      true,
    );
    expect(await claimLease(ports, 's-1', { runnerId: 'runner-a', lease: 0 })).toEqual({
      kind: 'ended',
    });
    expect(await leases.ofPool(SHARED_POOL)).toEqual([]);
  });

  it("answers ended to a claim made again after the person's stop, and lets go of the lease it took", async () => {
    await held();
    expect(await sessions.update('s-1', 'starting', { status: 'stopped', endedAt: NOW })).toBe(
      true,
    );
    await askToStop(ports, session('s-1'));
    expect(await claimLease(ports, 's-1', { runnerId: 'runner-a', lease: 0 })).toEqual({
      kind: 'ended',
    });
    expect(await leases.ofPool(SHARED_POOL)).toEqual([]);
  });

  it("never removes a lease another runner holds for an ended session's claim, at any number: it is asked to stop", async () => {
    await held();
    expect(await sessions.update('s-1', 'starting', { status: 'stopped', endedAt: NOW })).toBe(
      true,
    );
    // Runner-b names the number runner-a holds the lease at, and the one it was offered at.
    for (const lease of [1, 0]) {
      expect(await claimLease(ports, 's-1', { runnerId: 'runner-b', lease })).toEqual({
        kind: 'ended',
      });
      expect(await leases.ofPool(SHARED_POOL)).toMatchObject([
        { number: 1, runnerId: 'runner-a', stopAsked: true },
      ]);
    }
    expect(await leases.heldBy('s-1', 'runner-a', 1)).toMatchObject({ stopAsked: true });
    // Its holder hears the stop.
    expect(await lookForWork(ports, QUERY)).toEqual({ kind: 'stop', sessionId: 's-1', lease: 1 });
  });

  it('hands a takeover the sandbox, when the session started and where its copy stands', async () => {
    await held();
    expect(await leases.setSandbox('s-1', 1, 'sbx-sprocket-1')).toBe(true);
    const kept = await receiveLeasedRecord(ports, 's-1', {
      runnerId: 'runner-a',
      lease: 1,
      batch: batch('s-1', 0),
    });
    expect(kept).toMatchObject({ type: 'record.ack', sequence: 0 });
    expect(await leases.offerTakeover('s-1', 1, NOW + 90)).toBe(true);

    expect(await lookForWork(ports, asked('runner-b'))).toEqual({
      kind: 'start',
      sessionId: 's-1',
      lease: 2,
      takeover: true,
    });
    const taken = await claimLease(ports, 's-1', { runnerId: 'runner-b', lease: 2 });
    expect(taken).toEqual({
      kind: 'claimed',
      claimed: {
        lease: expect.objectContaining({ number: 3, runnerId: 'runner-b', takeover: true }),
        session: session('s-1'),
        takeover: {
          sandboxId: 'sbx-sprocket-1',
          startedAt: NOW - 1200,
          copy: pointAfter(EMPTY_RECORD_COPY_POINT, batch('s-1', 0)),
        },
        agentRun: null,
        gitToken: null,
        relayTokenSealed: null,
      },
    });
    // Made again, the same answer.
    expect(await claimLease(ports, 's-1', { runnerId: 'runner-b', lease: 2 })).toEqual(taken);
  });

  it('never hands over a takeover with no sandbox: it answers taken, and says so', async () => {
    await held();
    expect(await leases.offerTakeover('s-1', 1, NOW + 90)).toBe(true);
    expect(await claimLease(ports, 's-1', { runnerId: 'runner-b', lease: 2 })).toEqual({
      kind: 'taken',
    });
    expect(lines.messages()).toHaveLength(1);
    expect(lines.messages()[0]).toContain('s-1');
  });

  it('ends the claim of a takeover offered for a session the person stopped, and offers it no more', async () => {
    await held();
    expect(await leases.setSandbox('s-1', 1, 'sbx-sprocket-1')).toBe(true);
    expect(await leases.offerTakeover('s-1', 1, NOW + 90)).toBe(true);
    expect(await lookForWork(ports, asked('runner-b'))).toMatchObject({ lease: 2, takeover: true });
    expect(await sessions.update('s-1', 'starting', { status: 'stopped', endedAt: NOW })).toBe(
      true,
    );
    expect(await claimLease(ports, 's-1', { runnerId: 'runner-b', lease: 2 })).toEqual({
      kind: 'ended',
    });
    // Kept, unheld and asked to stop: the sweep seals its record and removes it.
    expect(await leases.ofPool(SHARED_POOL)).toMatchObject([
      { number: 2, runnerId: null, takeover: true, stopAsked: true },
    ]);
    now += 60;
    expect(await lookForWork(ports, asked('runner-c'))).toBeNull();
  });
});

describe('renewHeldLease', () => {
  it("renews the holder's lease at its number, and nobody else's", async () => {
    await held();
    now += 30;
    expect(await renewHeldLease(ports, 's-1', { runnerId: 'runner-a', lease: 1 })).toEqual({
      kind: 'renewed',
      lease: expect.objectContaining({
        number: 1,
        expiresAt: NOW + 30 + 90,
        renewedAt: NOW + 30,
        stopAsked: false,
      }),
      stop: false,
    });
    expect(await renewHeldLease(ports, 's-1', { runnerId: 'runner-a', lease: 0 })).toEqual({
      kind: 'lost',
    });
    expect(await renewHeldLease(ports, 's-1', { runnerId: 'runner-b', lease: 1 })).toEqual({
      kind: 'lost',
    });
    await leases.offerTakeover('s-1', 1, NOW + 120);
    expect(await renewHeldLease(ports, 's-1', { runnerId: 'runner-a', lease: 1 })).toEqual({
      kind: 'lost',
    });
  });

  it('says stop for a session that ended, though nobody asked its lease to stop', async () => {
    await held();
    // The row ended by a change that asked no stop of the lease.
    expect(await sessions.update('s-1', 'starting', { status: 'failed', endedAt: NOW })).toBe(true);
    now += 30;
    expect(await renewHeldLease(ports, 's-1', { runnerId: 'runner-a', lease: 1 })).toEqual({
      kind: 'renewed',
      lease: expect.objectContaining({ number: 1, stopAsked: false, expiresAt: NOW + 120 }),
      stop: true,
    });
  });
});

describe('applyLeasedUpdate', () => {
  it('applies the holder’s update: its status and title, and the sandbox it runs in', async () => {
    await held();
    expect(
      await applyLeasedUpdate(ports, 's-1', {
        runnerId: 'runner-a',
        lease: 1,
        sandboxId: 'sbx-sprocket-1',
        update: update({ status: 'running', title: 'Fix the cart total' }),
      }),
    ).toBe('applied');
    expect(await sessions.find('s-1')).toMatchObject({
      status: 'running',
      title: 'Fix the cart total',
    });
    expect(await leases.heldBy('s-1', 'runner-a', 1)).toMatchObject({
      sandboxId: 'sbx-sprocket-1',
    });
  });

  it('keeps a sandbox link the update carries, for the session the lease holds', async () => {
    await held();
    expect(
      await applyLeasedUpdate(ports, 's-1', {
        runnerId: 'runner-a',
        lease: 1,
        update: update({ status: 'running', link: link(5173) }),
      }),
    ).toBe('applied');
    expect(await links.list('acme', 's-1')).toMatchObject([{ port: 5173 }]);
  });

  it('changes no other session than the one the lease holds', async () => {
    await held();
    await sessions.insert(session('s-2'));
    expect(
      await applyLeasedUpdate(ports, 's-1', {
        runnerId: 'runner-a',
        lease: 1,
        update: update({ sessionId: 's-2', status: 'running', link: link(5173) }),
      }),
    ).toBe('applied');
    expect(await sessions.find('s-2')).toEqual(session('s-2'));
    expect(await sessions.find('s-1')).toEqual(session('s-1'));
    expect(await links.list('acme', 's-1')).toEqual([]);
    expect(await links.list('acme', 's-2')).toEqual([]);
  });

  it('is lost under a stale number or another runner, and changes nothing', async () => {
    await held();
    for (const call of [
      { runnerId: 'runner-a', lease: 0 },
      { runnerId: 'runner-b', lease: 1 },
      { runnerId: 'runner-a', lease: 2 },
    ]) {
      expect(
        await applyLeasedUpdate(ports, 's-1', {
          ...call,
          sandboxId: 'sbx-elsewhere',
          update: update({ status: 'running', title: 'late', link: link(5173) }),
        }),
      ).toBe('lost');
    }
    expect(await sessions.find('s-1')).toEqual(session('s-1'));
    expect(await leases.ofPool(SHARED_POOL)).toMatchObject([{ number: 1, sandboxId: null }]);
    expect(await links.list('acme', 's-1')).toEqual([]);
  });

  it('is lost once the lease was offered for takeover', async () => {
    await held();
    await leases.offerTakeover('s-1', 1, NOW + 90);
    expect(
      await applyLeasedUpdate(ports, 's-1', {
        runnerId: 'runner-a',
        lease: 1,
        update: update({ status: 'running' }),
      }),
    ).toBe('lost');
    expect(await sessions.find('s-1')).toEqual(session('s-1'));
  });
});

describe('receiveLeasedRecord', () => {
  it("keeps the holder's batch and seal, and answers them", async () => {
    await held();
    expect(
      await receiveLeasedRecord(ports, 's-1', {
        runnerId: 'runner-a',
        lease: 1,
        batch: batch('s-1', 0),
      }),
    ).toEqual({ type: 'record.ack', sessionId: 's-1', sequence: 0 });
    expect(
      await receiveLeasedRecord(ports, 's-1', {
        runnerId: 'runner-a',
        lease: 1,
        seal: seal('s-1', 1),
      }),
    ).toEqual({ type: 'record.ack', sessionId: 's-1', sequence: 1 });
    expect(await answeredRecord(records, 'acme', 's-1')).toMatchObject({
      state: 'sealed',
      sealedBy: 'runner',
    });
  });

  it('is lost under a stale number or another runner, and keeps nothing', async () => {
    await held();
    for (const call of [
      { runnerId: 'runner-a', lease: 0 },
      { runnerId: 'runner-b', lease: 1 },
    ]) {
      expect(await receiveLeasedRecord(ports, 's-1', { ...call, batch: batch('s-1', 0) })).toBe(
        'lost',
      );
      expect(await receiveLeasedRecord(ports, 's-1', { ...call, seal: seal('s-1', 0) })).toBe(
        'lost',
      );
    }
    expect(await records.copyOf('s-1')).toBeNull();
  });

  it('is lost for a runner cut off by a takeover, and keeps nothing it sends', async () => {
    await held();
    await receiveLeasedRecord(ports, 's-1', {
      runnerId: 'runner-a',
      lease: 1,
      batch: batch('s-1', 0),
    });
    await leases.offerTakeover('s-1', 1, NOW + 90);
    expect(
      await receiveLeasedRecord(ports, 's-1', {
        runnerId: 'runner-a',
        lease: 1,
        batch: batch('s-1', 1),
      }),
    ).toBe('lost');
    expect(
      await receiveLeasedRecord(ports, 's-1', {
        runnerId: 'runner-a',
        lease: 1,
        seal: seal('s-1', 1),
      }),
    ).toBe('lost');
    expect(await records.pointOf('s-1')).toEqual(
      pointAfter(EMPTY_RECORD_COPY_POINT, batch('s-1', 0)),
    );
  });

  it("never puts a record together for a cut-off runner's seal: the lease is checked first", async () => {
    await held();
    await receiveLeasedRecord(ports, 's-1', {
      runnerId: 'runner-a',
      lease: 1,
      batch: batch('s-1', 0),
    });
    await leases.offerTakeover('s-1', 1, NOW + 90);
    let partsRead = 0;
    const counting: PoolPorts = {
      ...ports,
      records: {
        ...records,
        partsOf: (sessionId) => {
          partsRead += 1;
          return records.partsOf(sessionId);
        },
      },
    };
    const resent = { runnerId: 'runner-a', lease: 1, seal: seal('s-1', 1) };
    for (let send = 0; send < 3; send += 1) {
      expect(await receiveLeasedRecord(counting, 's-1', resent)).toBe('lost');
    }
    expect(partsRead).toBe(0);
  });
});

describe('releaseLease', () => {
  it('ends a session still running runner_lost, seals its record unfinished, and lets go of its lease', async () => {
    await held();
    await applyLeasedUpdate(ports, 's-1', {
      runnerId: 'runner-a',
      lease: 1,
      update: update({ status: 'running' }),
    });
    await receiveLeasedRecord(ports, 's-1', {
      runnerId: 'runner-a',
      lease: 1,
      batch: batch('s-1', 0),
    });
    now += 60;
    expect(await releaseLease(ports, 's-1', { runnerId: 'runner-a', lease: 1 })).toBe('released');
    expect(await sessions.find('s-1')).toMatchObject({
      status: 'failed',
      error: null,
      errorCode: 'runner_lost',
      endedAt: NOW + 60,
    });
    expect(await answeredRecord(records, 'acme', 's-1')).toMatchObject({
      state: 'sealed',
      sealedBy: 'consola',
      record: {
        events: [{ n: 0 }],
        cutOff: 'unfinished',
        endedAt: new Date((NOW + 60) * 1000).toISOString(),
      },
    });
    expect(await leases.ofPool(SHARED_POOL)).toEqual([]);
    expect(lines.messages()).toEqual([]);
  });

  it("keeps the runner's own end and seal when it lets go after them", async () => {
    await held();
    await applyLeasedUpdate(ports, 's-1', {
      runnerId: 'runner-a',
      lease: 1,
      update: update({ status: 'running' }),
    });
    await applyLeasedUpdate(ports, 's-1', {
      runnerId: 'runner-a',
      lease: 1,
      update: update({ status: 'stopped' }),
    });
    await receiveLeasedRecord(ports, 's-1', {
      runnerId: 'runner-a',
      lease: 1,
      batch: batch('s-1', 0),
    });
    await receiveLeasedRecord(ports, 's-1', {
      runnerId: 'runner-a',
      lease: 1,
      seal: seal('s-1', 1),
    });
    expect(await releaseLease(ports, 's-1', { runnerId: 'runner-a', lease: 1 })).toBe('released');
    expect(await sessions.find('s-1')).toMatchObject({ status: 'stopped', errorCode: null });
    expect(await answeredRecord(records, 'acme', 's-1')).toMatchObject({ sealedBy: 'runner' });
    expect(await leases.ofPool(SHARED_POOL)).toEqual([]);
  });

  it('is lost under a stale number or another runner, and changes nothing', async () => {
    await held();
    await applyLeasedUpdate(ports, 's-1', {
      runnerId: 'runner-a',
      lease: 1,
      update: update({ status: 'running' }),
    });
    await receiveLeasedRecord(ports, 's-1', {
      runnerId: 'runner-a',
      lease: 1,
      batch: batch('s-1', 0),
    });
    for (const call of [
      { runnerId: 'runner-a', lease: 0 },
      { runnerId: 'runner-b', lease: 1 },
    ]) {
      expect(await releaseLease(ports, 's-1', call)).toBe('lost');
    }
    expect(await sessions.find('s-1')).toMatchObject({ status: 'running', errorCode: null });
    expect(await answeredRecord(records, 'acme', 's-1')).toEqual({ state: 'copying' });
    expect(await leases.ofPool(SHARED_POOL)).toMatchObject([{ number: 1, runnerId: 'runner-a' }]);
  });

  it('seals the record even when the end cannot be written, each on its own', async () => {
    await held();
    await receiveLeasedRecord(ports, 's-1', {
      runnerId: 'runner-a',
      lease: 1,
      batch: batch('s-1', 0),
    });
    now += 60;
    const failing: PoolPorts = {
      ...ports,
      sessions: {
        ...sessions,
        update: () => Promise.reject(new Error('the database went away')),
      },
    };
    expect(await releaseLease(failing, 's-1', { runnerId: 'runner-a', lease: 1 })).toBe('released');
    expect(await sessions.find('s-1')).toMatchObject({ status: 'starting', errorCode: null });
    expect(await answeredRecord(records, 'acme', 's-1')).toMatchObject({
      state: 'sealed',
      sealedBy: 'consola',
      record: {
        events: [{ n: 0 }],
        cutOff: 'unfinished',
        endedAt: new Date((NOW + 60) * 1000).toISOString(),
      },
    });
    expect(await leases.ofPool(SHARED_POOL)).toEqual([]);
    expect(lines.messages()).toHaveLength(1);
    expect(lines.messages()[0]).toContain('s-1');
  });

  it('lets go of the lease even when the end cannot be written, and says so', async () => {
    await held();
    const failing: PoolPorts = {
      ...ports,
      sessions: {
        ...sessions,
        update: () => Promise.reject(new Error('the database went away')),
      },
    };
    expect(await releaseLease(failing, 's-1', { runnerId: 'runner-a', lease: 1 })).toBe('released');
    expect(await leases.ofPool(SHARED_POOL)).toEqual([]);
    expect(lines.lines()).toEqual([
      expect.objectContaining({
        level: 'error',
        msg: expect.stringContaining('s-1'),
        sessionId: 's-1',
        err: expect.objectContaining({ message: 'the database went away' }),
      }),
    ]);
  });
});

describe('giveUpClaim', () => {
  const givenUp = { runnerId: 'runner-a', lease: 0, reason: 'claim_unreadable' } as const;

  it('ends the session claim_unreadable, never runner_lost, and lets go of the lease its claim took', async () => {
    await held();
    now += 3;
    expect(await giveUpClaim(ports, 's-1', { ...givenUp, field: 'gitToken.token' })).toBe(
      'given-up',
    );
    expect(await sessions.find('s-1')).toMatchObject({
      status: 'failed',
      error: null,
      errorCode: 'claim_unreadable',
      endedAt: NOW + 3,
    });
    expect(await leases.ofPool(SHARED_POOL)).toEqual([]);
    // No batch came, so there is no record to seal.
    expect(await records.copyOf('s-1')).toBeNull();
    expect(lines.lines()).toEqual([
      expect.objectContaining({
        level: 'error',
        msg: 'The pool ended session s-1: runner runner-a could not read its claim at 0 (claim_unreadable, `gitToken.token`).',
        sessionId: 's-1',
      }),
    ]);
    expect(wakes).toBeGreaterThan(0);
    // A give-up made again, its answer lost on the wire: the lease is gone, and nothing changes.
    expect(await giveUpClaim(ports, 's-1', givenUp)).toBe('lost');
    expect(await sessions.find('s-1')).toMatchObject({ errorCode: 'claim_unreadable' });
  });

  it('is lost for a claim another runner holds, or at a number the lease left, and changes nothing', async () => {
    await held();
    for (const call of [
      { ...givenUp, runnerId: 'runner-b' },
      // The number the lease is held at, not the claim's: a lease the runner read is let go.
      { ...givenUp, lease: 1 },
    ]) {
      expect(await giveUpClaim(ports, 's-1', call)).toBe('lost');
    }
    expect(await sessions.find('s-1')).toMatchObject({ status: 'starting', errorCode: null });
    expect(await leases.ofPool(SHARED_POOL)).toMatchObject([{ number: 1, runnerId: 'runner-a' }]);
    expect(lines.messages()).toEqual([]);
  });

  it('refuses a takeover’s, whose session ran before its claim, and changes nothing', async () => {
    await held();
    expect(await leases.setSandbox('s-1', 1, 'sbx-sprocket-1')).toBe(true);
    expect(await leases.offerTakeover('s-1', 1, NOW + 90)).toBe(true);
    expect(await lookForWork(ports, asked('runner-b'))).toMatchObject({ lease: 2, takeover: true });
    expect(await claimLease(ports, 's-1', { runnerId: 'runner-b', lease: 2 })).toMatchObject({
      kind: 'claimed',
    });
    const before = lines.lines().length;
    expect(await giveUpClaim(ports, 's-1', { ...givenUp, runnerId: 'runner-b', lease: 2 })).toBe(
      'refused',
    );
    // Neither `claim_unreadable`, which says nothing ran, nor let go: its lease runs out instead.
    expect(await sessions.find('s-1')).toMatchObject({ status: 'starting', errorCode: null });
    expect(await leases.ofPool(SHARED_POOL)).toMatchObject([
      { number: 3, runnerId: 'runner-b', takeover: true },
    ]);
    expect(lines.lines().slice(before)).toEqual([
      expect.objectContaining({
        level: 'warn',
        msg: "The pool refused runner runner-b's give-up of session s-1 at 2: it is a takeover, whose session ran before the claim, so its lease runs out instead.",
        sessionId: 's-1',
      }),
    ]);
  });

  it('leaves a session a person stopped meanwhile stopped', async () => {
    await held();
    expect(await sessions.update('s-1', 'starting', { status: 'stopped', endedAt: NOW })).toBe(
      true,
    );
    expect(await giveUpClaim(ports, 's-1', givenUp)).toBe('given-up');
    expect(await sessions.find('s-1')).toMatchObject({ status: 'stopped', errorCode: null });
    expect(await leases.ofPool(SHARED_POOL)).toEqual([]);
    // The pool ended nothing, and says so.
    expect(lines.messages()).toEqual([
      'Runner runner-a gave up its claim of session s-1 at 0 (claim_unreadable): the session had ended already.',
    ]);
  });

  it('throws, and keeps the lease, when the end cannot be written: the runner gives it up again', async () => {
    await held();
    const failing: PoolPorts = {
      ...ports,
      sessions: { ...sessions, update: () => Promise.reject(new Error('the database went away')) },
    };
    await expect(giveUpClaim(failing, 's-1', givenUp)).rejects.toThrow();
    expect(await leases.ofPool(SHARED_POOL)).toMatchObject([{ number: 1, runnerId: 'runner-a' }]);
    expect(await giveUpClaim(ports, 's-1', givenUp)).toBe('given-up');
    expect(await sessions.find('s-1')).toMatchObject({ errorCode: 'claim_unreadable' });
  });
});

describe("a person's stop", () => {
  it('removes a waiting start’s lease, so nothing ever claims it', async () => {
    const started = await queued('s-1');
    expect(wakes).toBe(1);
    await sessions.update('s-1', 'starting', { status: 'stopped', endedAt: NOW });
    await askToStop(ports, started);
    expect(wakes).toBe(2);
    expect(await leases.ofPool(SHARED_POOL)).toEqual([]);
    expect(await lookForWork(ports, QUERY)).toBeNull();
    expect(await claimLease(ports, 's-1', { runnerId: 'runner-a', lease: 0 })).toEqual({
      kind: 'ended',
    });
  });

  it('is heard by the holder on its next look for work, once, and on its renewal', async () => {
    await held();
    await sessions.update('s-1', 'starting', { status: 'stopped', endedAt: NOW });
    await askToStop(ports, session('s-1'));
    expect(wakes).toBe(2);

    // Another runner never hears it.
    expect(await lookForWork(ports, asked('runner-b'))).toBeNull();
    expect(await lookForWork(ports, QUERY)).toEqual({ kind: 'stop', sessionId: 's-1', lease: 1 });
    expect(await lookForWork(ports, QUERY)).toBeNull();
    expect(await renewHeldLease(ports, 's-1', { runnerId: 'runner-a', lease: 1 })).toEqual({
      kind: 'renewed',
      lease: expect.objectContaining({ number: 1, stopAsked: true }),
      stop: true,
    });
  });

  it('keeps a takeover offered for a stopped session from being offered again', async () => {
    await held();
    await leases.setSandbox('s-1', 1, 'sbx-sprocket-1');
    await leases.offerTakeover('s-1', 1, NOW + 90);
    await sessions.update('s-1', 'starting', { status: 'stopped', endedAt: NOW });
    await askToStop(ports, session('s-1'));
    expect(await lookForWork(ports, asked('runner-b'))).toBeNull();
  });
});

describe('poolStartFacts', () => {
  const modelKeys: ModelKeyReader = {
    keyFor: () => Promise.resolve(null),
    harnessesWithKeys: (workspaceId) => Promise.resolve(workspaceId === 'acme' ? ['claude'] : []),
  };
  const repositories = (
    covered: Awaited<ReturnType<SessionRepositories['covered']>>,
  ): SessionRepositories => ({ covered: () => Promise.resolve(covered) });
  const covered = repositories({ kind: 'ok', repositories: ['sprocket/catalog-portal'] });

  it('is offline with no runner that asked within 60 s', async () => {
    expect(await poolStartFacts({ ...ports, modelKeys, repositories: covered }, 'acme')).toEqual({
      runners: 'offline',
      harnessesRun: [],
      harnessesWithKeys: ['claude'],
      repositories: ['sprocket/catalog-portal'],
    });

    await lookForWork(ports, asked('runner-a', { harnesses: ['claude', 'codex'] }));
    now += 61;
    expect(
      await poolStartFacts({ ...ports, modelKeys, repositories: covered }, 'acme'),
    ).toMatchObject({
      runners: 'offline',
      harnessesRun: [],
    });
  });

  it('is online once a runner asked within 60 s, and runs the harnesses its runners run, each once', async () => {
    await lookForWork(ports, asked('runner-a', { harnesses: ['claude'] }));
    now += 30;
    await lookForWork(ports, asked('runner-b', { harnesses: ['codex', 'claude'] }));
    now += 30;
    const facts = await poolStartFacts({ ...ports, modelKeys, repositories: covered }, 'acme');
    expect(facts.runners).toBe('online');
    expect([...facts.harnessesRun].sort()).toEqual(['claude', 'codex']);
  });

  it('says the repositories are unavailable when GitHub does not answer', async () => {
    const unavailable = repositories({ kind: 'unavailable' });
    expect(
      await poolStartFacts({ ...ports, modelKeys, repositories: unavailable }, 'acme'),
    ).toMatchObject({ repositories: 'unavailable' });
  });
});

describe('sweepPool', () => {
  const NOTHING = { offered: 0, ended: 0, sealed: 0 };

  /** `id` held by runner-a at 1, running, its record's first batch kept, in a sandbox when one is named. */
  async function runningHeld(id: string, sandboxId: string | null): Promise<void> {
    await held(id);
    const call: UpdateCall = {
      runnerId: 'runner-a',
      lease: 1,
      update: update({ sessionId: id, status: 'running' }),
    };
    if (sandboxId !== null) call.sandboxId = sandboxId;
    expect(await applyLeasedUpdate(ports, id, call)).toBe('applied');
    expect(
      await receiveLeasedRecord(ports, id, {
        runnerId: 'runner-a',
        lease: 1,
        batch: batch(id, 0),
      }),
    ).toMatchObject({ type: 'record.ack', sequence: 0 });
  }

  /** A session no lease holds, with its record's first batch kept under no lease. */
  async function unleasedWithRecord(id: string, over: Partial<CloudSession> = {}): Promise<void> {
    await sessions.insert(session(id, over));
    expect(await receiveRecordMessage(ports, { lease: null }, batch(id, 0))).toMatchObject({
      type: 'record.ack',
      sequence: 0,
    });
  }

  /** The record the sweep seals: what the app held, `unfinished`, by Consola, at the session's end. */
  const sealedUnfinished = (endedAt: number) => ({
    state: 'sealed',
    sealedBy: 'consola',
    refusal: null,
    record: {
      events: [{ n: 0 }],
      cutOff: 'unfinished',
      endedAt: new Date(endedAt * 1000).toISOString(),
    },
  });

  it('offers a held lease that ran out for takeover, keeping its sandbox, and wakes the polls once', async () => {
    await runningHeld('s-1', 'sbx-sprocket-1');
    await runningHeld('s-2', 'sbx-sprocket-2');
    expect(wakes).toBe(2);

    now = NOW + 89;
    expect(await sweepPool(ports, now)).toEqual(NOTHING);
    now = NOW + 90;
    expect(await sweepPool(ports, now)).toEqual({ offered: 2, ended: 0, sealed: 0 });
    expect(wakes).toBe(3);
    expect(await leases.ofPool(SHARED_POOL)).toMatchObject([
      {
        sessionId: 's-1',
        number: 2,
        runnerId: null,
        takeover: true,
        renewedAt: NOW,
        sandboxId: 'sbx-sprocket-1',
      },
      {
        sessionId: 's-2',
        number: 2,
        runnerId: null,
        takeover: true,
        renewedAt: NOW,
        sandboxId: 'sbx-sprocket-2',
      },
    ]);
    // The session and its record are left for the runner that takes it over.
    expect(await sessions.find('s-1')).toMatchObject({ status: 'running', errorCode: null });
    expect(await answeredRecord(records, 'acme', 's-1')).toEqual({ state: 'copying' });

    // Offered once: a sweep that offers nothing wakes nothing.
    expect(await sweepPool(ports, now)).toEqual(NOTHING);
    expect(wakes).toBe(3);
  });

  it('ends a held lease that ran out with no sandbox runner_lost, seals its record, and removes it', async () => {
    await runningHeld('s-1', null);
    now = NOW + 90;
    expect(await sweepPool(ports, now)).toEqual({ offered: 0, ended: 1, sealed: 1 });
    expect(await sessions.find('s-1')).toMatchObject({
      status: 'failed',
      error: null,
      errorCode: 'runner_lost',
      endedAt: NOW + 90,
    });
    expect(await answeredRecord(records, 'acme', 's-1')).toMatchObject(sealedUnfinished(NOW + 90));
    expect(await leases.ofPool(SHARED_POOL)).toEqual([]);
    expect(wakes).toBe(1);
    expect(lines.messages()).toEqual([]);
  });

  it('ends a takeover nobody claims within 10 minutes of its last renewal runner_lost, and seals its record', async () => {
    await runningHeld('s-1', 'sbx-sprocket-1');
    now = NOW + 60;
    expect(await renewHeldLease(ports, 's-1', { runnerId: 'runner-a', lease: 1 })).toMatchObject({
      kind: 'renewed',
    });
    now = NOW + 150;
    expect(await sweepPool(ports, now)).toEqual({ offered: 1, ended: 0, sealed: 0 });

    now = NOW + 60 + 599;
    expect(await sweepPool(ports, now)).toEqual(NOTHING);
    expect(await leases.ofPool(SHARED_POOL)).toMatchObject([{ number: 2, takeover: true }]);

    now = NOW + 60 + 600;
    expect(await sweepPool(ports, now)).toEqual({ offered: 0, ended: 1, sealed: 1 });
    expect(await sessions.find('s-1')).toMatchObject({
      status: 'failed',
      error: null,
      errorCode: 'runner_lost',
      endedAt: NOW + 660,
    });
    expect(await answeredRecord(records, 'acme', 's-1')).toMatchObject(sealedUnfinished(NOW + 660));
    expect(await leases.ofPool(SHARED_POOL)).toEqual([]);
  });

  it('ends a start that waited in line past the longest wait start_waited_too_long, and removes its lease', async () => {
    await queued('s-1');
    now = NOW + 599;
    expect(await sweepPool(ports, now)).toEqual(NOTHING);
    now = NOW + 600;
    expect(await sweepPool(ports, now)).toEqual({ offered: 0, ended: 1, sealed: 0 });
    expect(await sessions.find('s-1')).toMatchObject({
      status: 'failed',
      error: null,
      errorCode: 'start_waited_too_long',
      endedAt: NOW + 600,
    });
    expect(await leases.ofPool(SHARED_POOL)).toEqual([]);
    expect(await records.copyOf('s-1')).toBeNull();
  });

  it('seals and removes the lease of a session that ended, and leaves its end as it is', async () => {
    // s-1: offered for takeover, then the person stopped it.
    await runningHeld('s-1', 'sbx-sprocket-1');
    // s-2: its runner said it stopped, then went away without sealing or letting go.
    await runningHeld('s-2', 'sbx-sprocket-2');
    expect(await leases.offerTakeover('s-1', 1, NOW + 90)).toBe(true);
    now = NOW + 30;
    expect(await sessions.update('s-1', 'running', { status: 'stopped', endedAt: now })).toBe(true);
    await askToStop(ports, session('s-1'));
    expect(
      await applyLeasedUpdate(ports, 's-2', {
        runnerId: 'runner-a',
        lease: 1,
        update: update({ sessionId: 's-2', status: 'stopped' }),
      }),
    ).toBe('applied');

    // The unheld takeover goes at once; the held lease once it runs out.
    expect(await sweepPool(ports, now)).toEqual({ offered: 0, ended: 0, sealed: 1 });
    expect(await leases.ofPool(SHARED_POOL)).toMatchObject([{ sessionId: 's-2', number: 1 }]);
    now = NOW + 90;
    expect(await sweepPool(ports, now)).toEqual({ offered: 0, ended: 0, sealed: 1 });
    expect(await leases.ofPool(SHARED_POOL)).toEqual([]);

    for (const id of ['s-1', 's-2']) {
      expect(await sessions.find(id)).toMatchObject({
        status: 'stopped',
        errorCode: null,
        endedAt: NOW + 30,
      });
      expect(await answeredRecord(records, 'acme', id)).toMatchObject(sealedUnfinished(NOW + 30));
    }
  });

  it('ends a live session with no lease: running at once runner_lost, starting once it waited runner_unreachable', async () => {
    await sessions.insert(session('s-running', { status: 'running' }));
    await sessions.insert(session('s-young', { createdAt: NOW - 599 }));
    await sessions.insert(session('s-old', { createdAt: NOW - 600 }));
    await sessions.insert(session('s-stopped', { status: 'stopped', endedAt: NOW - 60 }));

    expect(await sweepPool(ports, now)).toEqual({ offered: 0, ended: 2, sealed: 0 });
    expect(await sessions.find('s-running')).toMatchObject({
      status: 'failed',
      error: null,
      errorCode: 'runner_lost',
      endedAt: NOW,
    });
    expect(await sessions.find('s-old')).toMatchObject({
      status: 'failed',
      error: null,
      errorCode: 'runner_unreachable',
      endedAt: NOW,
    });
    expect(await sessions.find('s-young')).toEqual(session('s-young', { createdAt: NOW - 599 }));
    expect(await sessions.find('s-stopped')).toEqual(
      session('s-stopped', { status: 'stopped', endedAt: NOW - 60 }),
    );

    // Once it has waited, the young one ends too.
    now = NOW + 1;
    expect(await sweepPool(ports, now)).toEqual({ offered: 0, ended: 1, sealed: 0 });
    expect(await sessions.find('s-young')).toMatchObject({ errorCode: 'runner_unreachable' });
  });

  it('seals every unsealed record with no lease unfinished, by Consola, at its session’s end', async () => {
    await unleasedWithRecord('s-1', { status: 'stopped', endedAt: NOW - 30 });
    // Live with no lease: ended first, then sealed with that end, in the same sweep.
    await unleasedWithRecord('s-2', { status: 'running' });

    expect(await sweepPool(ports, now)).toEqual({ offered: 0, ended: 1, sealed: 2 });
    expect(await answeredRecord(records, 'acme', 's-1')).toMatchObject(sealedUnfinished(NOW - 30));
    expect(await sessions.find('s-1')).toMatchObject({ status: 'stopped', endedAt: NOW - 30 });
    expect(await answeredRecord(records, 'acme', 's-2')).toMatchObject(sealedUnfinished(NOW));
    expect(await sessions.find('s-2')).toMatchObject({
      status: 'failed',
      errorCode: 'runner_lost',
    });

    // Sealed once.
    now = NOW + 1;
    expect(await sweepPool(ports, now)).toEqual(NOTHING);
  });

  it('goes on past an item that fails, says so by ids alone, and finishes it at the next sweep', async () => {
    await runningHeld('s-1', null);
    await runningHeld('s-2', null);
    const failing: PoolPorts = {
      ...ports,
      sessions: {
        ...sessions,
        update: (sessionId, expected, changes) =>
          sessionId === 's-1'
            ? Promise.reject(new Error('the database went away: password=hunter2'))
            : sessions.update(sessionId, expected, changes),
      },
    };
    now = NOW + 90;
    expect(await sweepPool(failing, now)).toEqual({ offered: 0, ended: 1, sealed: 1 });
    expect(await sessions.find('s-2')).toMatchObject({
      status: 'failed',
      errorCode: 'runner_lost',
    });
    expect(await answeredRecord(records, 'acme', 's-2')).toMatchObject(sealedUnfinished(NOW + 90));
    expect(lines.messages().length).toBeGreaterThan(0);
    for (const line of lines.messages()) {
      expect(line).toContain('s-1');
      expect(line).not.toContain('s-2');
      expect(line).not.toContain('database went away');
      expect(line).not.toContain('hunter2');
    }

    // Its lease went first, so the next sweep finds it live with no lease, ends it, and seals it.
    expect(await sessions.find('s-1')).toMatchObject({ status: 'running' });
    expect(await leases.ofPool(SHARED_POOL)).toEqual([]);
    now = NOW + 91;
    expect(await sweepPool(ports, now)).toEqual({ offered: 0, ended: 1, sealed: 1 });
    expect(await sessions.find('s-1')).toMatchObject({
      status: 'failed',
      errorCode: 'runner_lost',
      endedAt: NOW + 91,
    });
    expect(await answeredRecord(records, 'acme', 's-1')).toMatchObject(sealedUnfinished(NOW + 91));
  });

  it('forgets the runners that did not ask for work within an hour', async () => {
    const ago = { 'runner-a': 59 * 60, 'runner-b': 61 * 60 };
    for (const [runnerId, seconds] of Object.entries(ago)) {
      await leases.noteRunner({
        runnerId,
        pool: SHARED_POOL,
        harnesses: ['claude'],
        slots: 1,
        takeovers: true,
        at: NOW - seconds,
      });
    }
    expect(await sweepPool(ports, now)).toEqual(NOTHING);
    expect((await leases.onlineRunners(SHARED_POOL, 0)).map((runner) => runner.runnerId)).toEqual([
      'runner-a',
    ]);
  });

  it('takes over or ends nothing in its first lease term after the app was away, and then only what was not renewed', async () => {
    const ids = ['s-1', 's-2', 's-3', 's-4'];
    // s-3's runner last renewed long ago; s-1's and s-2's not long before the app went away.
    now = NOW - 700;
    await runningHeld('s-3', 'sbx-sprocket-3');
    now = NOW - 100;
    await runningHeld('s-1', 'sbx-sprocket-1');
    await runningHeld('s-2', 'sbx-sprocket-2');
    // A live session with no lease, its record unsealed, and a runner not seen for two hours.
    await unleasedWithRecord('s-4', { status: 'running' });
    await leases.noteRunner({
      runnerId: 'runner-old',
      pool: SHARED_POOL,
      harnesses: ['claude'],
      slots: 1,
      takeovers: true,
      at: NOW - 7200,
    });

    // The app comes back at NOW, with every lease run out: s-3 past its takeover window too.
    const back: PoolPorts = { ...ports, settings: { ...SETTINGS, sweepFrom: NOW + 90 } };
    const state = async () => ({
      leases: await leases.ofPool(SHARED_POOL),
      sessions: (await sessions.findMany(ids)).sort((a, b) => a.id.localeCompare(b.id)),
      records: await Promise.all(ids.map((id) => answeredRecord(records, 'acme', id))),
      runners: await leases.onlineRunners(SHARED_POOL, 0),
    });
    const before = await state();
    expect(before.leases.every((lease) => lease.expiresAt !== null && lease.expiresAt <= NOW)).toBe(
      true,
    );
    now = NOW;
    expect(await sweepPool(back, now)).toEqual(NOTHING);
    expect(await state()).toEqual(before);
    expect(wakes).toBe(3);

    // s-1's runner renews in that term, and keeps its lease.
    now = NOW + 30;
    expect(await renewHeldLease(back, 's-1', { runnerId: 'runner-a', lease: 1 })).toMatchObject({
      kind: 'renewed',
      lease: { number: 1, expiresAt: NOW + 120 },
    });
    now = NOW + 89;
    expect(await sweepPool(back, now)).toEqual(NOTHING);
    const renewed = await state();
    expect({
      ...renewed,
      leases: renewed.leases.filter((lease) => lease.sessionId !== 's-1'),
    }).toEqual({ ...before, leases: before.leases.filter((lease) => lease.sessionId !== 's-1') });
    expect(wakes).toBe(3);

    now = NOW + 90;
    expect(await sweepPool(back, now)).toEqual({ offered: 1, ended: 2, sealed: 2 });
    expect(wakes).toBe(4);
    expect(await leases.ofPool(SHARED_POOL)).toMatchObject([
      { sessionId: 's-1', number: 1, runnerId: 'runner-a', expiresAt: NOW + 120 },
      { sessionId: 's-2', number: 2, runnerId: null, takeover: true },
    ]);
    expect(await sessions.find('s-1')).toMatchObject({ status: 'running' });
    expect(await sessions.find('s-2')).toMatchObject({ status: 'running' });
    for (const id of ['s-3', 's-4']) {
      expect(await sessions.find(id)).toMatchObject({
        status: 'failed',
        errorCode: 'runner_lost',
        endedAt: NOW + 90,
      });
      expect(await answeredRecord(records, 'acme', id)).toMatchObject(sealedUnfinished(NOW + 90));
    }
    expect((await leases.onlineRunners(SHARED_POOL, 0)).map((runner) => runner.runnerId)).toEqual([
      'runner-a',
    ]);
  });

  it('offers a lease once, and ends a session once, when two sweeps run at once', async () => {
    await runningHeld('s-1', 'sbx-sprocket-1');
    await runningHeld('s-2', null);
    now = NOW + 90;
    const swept = await Promise.all([sweepPool(ports, now), sweepPool(ports, now)]);
    expect({
      offered: swept[0].offered + swept[1].offered,
      ended: swept[0].ended + swept[1].ended,
      sealed: swept[0].sealed + swept[1].sealed,
    }).toEqual({ offered: 1, ended: 1, sealed: 1 });
    expect(wakes).toBe(3);
    expect(await leases.ofPool(SHARED_POOL)).toMatchObject([
      { sessionId: 's-1', number: 2, runnerId: null, takeover: true },
    ]);
    expect(await sessions.find('s-2')).toMatchObject({
      status: 'failed',
      errorCode: 'runner_lost',
    });
    expect(lines.messages()).toEqual([]);
  });

  it('changes nothing a second time from a read another sweep acted on since', async () => {
    await runningHeld('s-1', 'sbx-sprocket-1');
    now = NOW + 90;
    const read = await leases.ofPool(SHARED_POOL);
    const late: PoolPorts = {
      ...ports,
      leases: { ...leases, ofPool: () => Promise.resolve(read) },
    };
    expect(await sweepPool(ports, now)).toEqual({ offered: 1, ended: 0, sealed: 0 });
    expect(await lookForWork(ports, asked('runner-b'))).toMatchObject({
      sessionId: 's-1',
      lease: 2,
      takeover: true,
    });
    expect(await claimLease(ports, 's-1', { runnerId: 'runner-b', lease: 2 })).toMatchObject({
      kind: 'claimed',
    });

    // The read says to offer s-1 for takeover: its number moved on, so nothing is offered.
    expect(await sweepPool(late, now)).toEqual(NOTHING);
    expect(wakes).toBe(2);

    // Later the read says to end it, its takeover window over: runner-b holds it, and keeps it.
    now = NOW + 600;
    expect(await renewHeldLease(ports, 's-1', { runnerId: 'runner-b', lease: 3 })).toMatchObject({
      kind: 'renewed',
    });
    expect(await sweepPool(late, now)).toEqual(NOTHING);
    expect(await leases.ofPool(SHARED_POOL)).toMatchObject([
      { sessionId: 's-1', number: 3, runnerId: 'runner-b', expiresAt: NOW + 690 },
    ]);
    expect(await sessions.find('s-1')).toMatchObject({ status: 'running', errorCode: null });
    expect(await answeredRecord(records, 'acme', 's-1')).toEqual({ state: 'copying' });
  });

  it('neither offers nor ends a lease renewed between the sweep’s read and its act', async () => {
    await runningHeld('s-1', 'sbx-sprocket-1');
    await runningHeld('s-2', null);
    now = NOW + 90;
    const read = await leases.ofPool(SHARED_POOL);
    const late: PoolPorts = {
      ...ports,
      leases: { ...leases, ofPool: () => Promise.resolve(read) },
    };
    // Both runners renew after the sweep read their leases run out, and before it acts.
    for (const id of ['s-1', 's-2']) {
      expect(await renewHeldLease(ports, id, { runnerId: 'runner-a', lease: 1 })).toMatchObject({
        kind: 'renewed',
        stop: false,
      });
    }
    expect(await sweepPool(late, now)).toEqual(NOTHING);
    expect(await leases.ofPool(SHARED_POOL)).toMatchObject([
      { sessionId: 's-1', number: 1, runnerId: 'runner-a', expiresAt: NOW + 180 },
      { sessionId: 's-2', number: 1, runnerId: 'runner-a', expiresAt: NOW + 180 },
    ]);
    for (const id of ['s-1', 's-2']) {
      expect(await sessions.find(id)).toMatchObject({ status: 'running', errorCode: null });
      expect(await answeredRecord(records, 'acme', id)).toEqual({ state: 'copying' });
    }
    expect(wakes).toBe(2);
  });

  it('changes nothing before the copy’s first lease term is over, whatever it finds', async () => {
    // A start past the longest wait, a running session with no lease, an ended session's unsealed
    // record with no lease, and a starting session with no lease past the longest wait.
    await queued('s-1');
    await sessions.insert(session('s-2', { status: 'running' }));
    await unleasedWithRecord('s-3', { status: 'stopped', endedAt: NOW - 30 });
    await sessions.insert(session('s-4'));
    const early: PoolPorts = { ...ports, settings: { ...SETTINGS, sweepFrom: NOW + 3600 } };
    now = NOW + 3599;
    expect(await sweepPool(early, now)).toEqual(NOTHING);
    expect(await leases.ofPool(SHARED_POOL)).toMatchObject([{ sessionId: 's-1', number: 0 }]);
    expect(await sessions.find('s-2')).toMatchObject({ status: 'running' });
    expect(await answeredRecord(records, 'acme', 's-3')).toEqual({ state: 'copying' });
    expect(await sessions.find('s-4')).toEqual(session('s-4'));
  });

  describe('the sweeper, which moves the grace on whenever the app could not have served renewals', () => {
    it('pushes the grace a lease term on with each failed read, inside the grace too, and takes over only what was not renewed after', async () => {
      now = NOW - 100;
      await runningHeld('s-1', 'sbx-sprocket-1');
      await runningHeld('s-2', 'sbx-sprocket-2');
      let down = false;
      const flaky: PoolPorts = {
        ...ports,
        leases: {
          ...leases,
          ofPool: (pool) =>
            down ? Promise.reject(new Error('the database went away')) : leases.ofPool(pool),
        },
      };
      const sweeper = createPoolSweeper(flaky);
      expect(await sweeper.sweep(NOW - 95)).toEqual(NOTHING);
      expect(sweeper.graceUntil()).toBe(0);

      // The database is away for longer than a lease; the leases run out at NOW - 10.
      down = true;
      for (const [at, graceUntil] of [
        [NOW - 60, NOW + 30],
        [NOW - 20, NOW + 70], // inside the grace of the sweep before
        [NOW + 10, NOW + 100], // inside it again
        [NOW + 40, NOW + 130],
      ] as const) {
        expect(await sweeper.sweep(at)).toEqual(NOTHING);
        expect(sweeper.graceUntil()).toBe(graceUntil);
      }

      // It comes back: more than a lease since the last good sweep, so one more term.
      down = false;
      now = NOW + 50;
      expect(await sweeper.sweep(now)).toEqual(NOTHING);
      expect(sweeper.graceUntil()).toBe(NOW + 140);
      now = NOW + 60;
      expect(await renewHeldLease(ports, 's-1', { runnerId: 'runner-a', lease: 1 })).toMatchObject({
        kind: 'renewed',
        lease: { number: 1, expiresAt: NOW + 150 },
      });
      now = NOW + 139;
      expect(await sweeper.sweep(now)).toEqual(NOTHING);
      now = NOW + 140;
      expect(await sweeper.sweep(now)).toEqual({ offered: 1, ended: 0, sealed: 0 });
      expect(await leases.ofPool(SHARED_POOL)).toMatchObject([
        { sessionId: 's-1', number: 1, runnerId: 'runner-a', expiresAt: NOW + 150 },
        { sessionId: 's-2', number: 2, runnerId: null, takeover: true },
      ]);
    });

    it('pushes the grace a lease term on when a read fails in the sweep itself', async () => {
      now = NOW - 100;
      await runningHeld('s-1', 'sbx-sprocket-1');
      let failing = false;
      const flaky: PoolPorts = {
        ...ports,
        leases: {
          ...leases,
          unleasedLive: () =>
            failing ? Promise.reject(new Error('the database went away')) : leases.unleasedLive(),
        },
      };
      const sweeper = createPoolSweeper(flaky);
      expect(await sweeper.sweep(NOW - 95)).toEqual(NOTHING);
      failing = true;
      expect(await sweeper.sweep(NOW - 90)).toEqual(NOTHING);
      expect(sweeper.graceUntil()).toBe(NOW);
      failing = false;
      expect(await sweeper.sweep(NOW - 80)).toEqual(NOTHING);
      expect(await sweeper.sweep(NOW - 1)).toEqual(NOTHING);
      expect(await sweeper.sweep(NOW)).toEqual({ offered: 1, ended: 0, sealed: 0 });
    });

    it('pushes the grace when more than a lease term passed between good sweeps', async () => {
      now = NOW - 100;
      await runningHeld('s-1', 'sbx-sprocket-1');
      const sweeper = createPoolSweeper(ports);
      expect(await sweeper.sweep(NOW - 100)).toEqual(NOTHING);
      // The lease ran out at NOW - 10, and the app was not sweeping for 100 seconds.
      expect(await sweeper.sweep(NOW)).toEqual(NOTHING);
      expect(sweeper.graceUntil()).toBe(NOW + 90);
      expect(await leases.ofPool(SHARED_POOL)).toMatchObject([{ sessionId: 's-1', number: 1 }]);
      expect(await sweeper.sweep(NOW + 89)).toEqual(NOTHING);
      expect(await sweeper.sweep(NOW + 90)).toEqual({ offered: 1, ended: 0, sealed: 0 });
    });

    it('counts the gap from when the last good sweep ended, so a sweep slower than a lease term is none', async () => {
      now = NOW - 100;
      await runningHeld('s-1', 'sbx-sprocket-1');
      // A read of the pool's leases that takes 200 seconds while `slow` is set.
      let slow = false;
      const slowly: PoolPorts = {
        ...ports,
        leases: {
          ...leases,
          ofPool: async (pool) => {
            const read = await leases.ofPool(pool);
            if (slow) now += 200;
            return read;
          },
        },
      };
      const sweeper = createPoolSweeper(slowly);
      slow = true;
      now = NOW - 50;
      expect(await sweeper.sweep(now)).toEqual(NOTHING);
      expect(now).toBe(NOW + 150);
      slow = false;
      // Five seconds after that sweep ended, 205 after it began: the lease that ran out at NOW - 10
      // is offered, with no grace.
      now = NOW + 155;
      expect(await sweeper.sweep(now)).toEqual({ offered: 1, ended: 0, sealed: 0 });
      expect(sweeper.graceUntil()).toBe(0);
    });

    /** The pool's store, with `offerTakeover` failing for the sessions `failing` names. */
    const offersFailFor = (failing: ReadonlySet<string>): PoolPorts => ({
      ...ports,
      leases: {
        ...leases,
        offerTakeover: (sessionId, number, expiresAt) =>
          failing.has(sessionId)
            ? Promise.reject(new Error('the database refused the write: password=hunter2'))
            : leases.offerTakeover(sessionId, number, expiresAt),
      },
    });

    it('pushes the grace a lease term on when every act a sweep tried failed', async () => {
      now = NOW - 100;
      await runningHeld('s-1', 'sbx-sprocket-1');
      await runningHeld('s-2', 'sbx-sprocket-2');
      const sweeper = createPoolSweeper(offersFailFor(new Set(['s-1', 's-2'])));
      // Both leases ran out at NOW - 10: both offers are tried, and both fail.
      now = NOW;
      expect(await sweeper.sweep(now)).toEqual(NOTHING);
      expect(sweeper.graceUntil()).toBe(NOW + 90);
      for (const line of lines.messages()) {
        expect(line).not.toContain('hunter2');
        expect(line).not.toContain('refused the write');
      }
    });

    it('moves no grace for one failing act among others that land, nor for a sweep that tried none', async () => {
      now = NOW - 100;
      await runningHeld('s-1', 'sbx-sprocket-1');
      await runningHeld('s-2', 'sbx-sprocket-2');
      const sweeper = createPoolSweeper(offersFailFor(new Set(['s-1'])));
      now = NOW - 50;
      expect(await sweeper.sweep(now)).toEqual(NOTHING);
      expect(sweeper.graceUntil()).toBe(0);
      now = NOW;
      expect(await sweeper.sweep(now)).toEqual({ offered: 1, ended: 0, sealed: 0 });
      expect(sweeper.graceUntil()).toBe(0);
      expect(await leases.ofPool(SHARED_POOL)).toMatchObject([
        { sessionId: 's-1', number: 1, runnerId: 'runner-a' },
        { sessionId: 's-2', number: 2, runnerId: null, takeover: true },
      ]);
    });

    it('acts as sweepPool does when its sweeps keep the cadence', async () => {
      now = NOW - 100;
      await runningHeld('s-1', 'sbx-sprocket-1');
      const sweeper = createPoolSweeper(ports);
      expect(await sweeper.sweep(NOW - 100)).toEqual(NOTHING);
      expect(await sweeper.sweep(NOW - 50)).toEqual(NOTHING);
      expect(await sweeper.sweep(NOW)).toEqual({ offered: 1, ended: 0, sealed: 0 });
      expect(sweeper.graceUntil()).toBe(0);
    });

    it('starts with the setting’s sweepFrom, and never moves the grace back', async () => {
      const sweeper = createPoolSweeper({
        ...ports,
        settings: { ...SETTINGS, sweepFrom: NOW + 3600 },
      });
      expect(sweeper.graceUntil()).toBe(NOW + 3600);
      expect(await sweeper.sweep(NOW)).toEqual(NOTHING);
      expect(await sweeper.sweep(NOW + 200)).toEqual(NOTHING);
      expect(sweeper.graceUntil()).toBe(NOW + 3600);
    });
  });
});
