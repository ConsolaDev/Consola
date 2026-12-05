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
  WorkQuery,
} from '@consola/runner-protocol';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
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
  lookForWork,
  poolStartFacts,
  queueStart,
  receiveLeasedRecord,
  releaseLease,
  renewHeldLease,
} from './runnerPool.js';

let db: Database;
let close: () => Promise<void>;
let sessions: CloudSessionStore;
let records: ConversationRecordStore;
let leases: RunnerLeaseStore;
let links: SandboxLinkStore;
let lines: string[];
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
  lines = [];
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
    report: (line) => lines.push(line),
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
        agentRun: AGENT_RUN,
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
  it('answers a claim made again (its answer lost on the wire) with the same lease, and another runner taken (Review Focus 1)', async () => {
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
    expect(await leases.offerTakeover('s-1', 1)).toBe(true);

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
      },
    });
    // Made again, the same answer.
    expect(await claimLease(ports, 's-1', { runnerId: 'runner-b', lease: 2 })).toEqual(taken);
  });

  it('never hands over a takeover with no sandbox: it answers taken, and says so', async () => {
    await held();
    expect(await leases.offerTakeover('s-1', 1)).toBe(true);
    expect(await claimLease(ports, 's-1', { runnerId: 'runner-b', lease: 2 })).toEqual({
      kind: 'taken',
    });
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain('s-1');
  });

  it('ends the claim of a takeover offered for a session the person stopped, and offers it no more', async () => {
    await held();
    expect(await leases.setSandbox('s-1', 1, 'sbx-sprocket-1')).toBe(true);
    expect(await leases.offerTakeover('s-1', 1)).toBe(true);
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
    });
    expect(await renewHeldLease(ports, 's-1', { runnerId: 'runner-a', lease: 0 })).toEqual({
      kind: 'lost',
    });
    expect(await renewHeldLease(ports, 's-1', { runnerId: 'runner-b', lease: 1 })).toEqual({
      kind: 'lost',
    });
    await leases.offerTakeover('s-1', 1);
    expect(await renewHeldLease(ports, 's-1', { runnerId: 'runner-a', lease: 1 })).toEqual({
      kind: 'lost',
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
    await leases.offerTakeover('s-1', 1);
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
    await leases.offerTakeover('s-1', 1);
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
    await leases.offerTakeover('s-1', 1);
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
    expect(lines).toEqual([]);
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
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain('s-1');
    expect(lines.join('\n')).not.toContain('the database went away');
  });
});

describe("a person's stop (Review Focus 4)", () => {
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
    });
  });

  it('keeps a takeover offered for a stopped session from being offered again', async () => {
    await held();
    await leases.setSandbox('s-1', 1, 'sbx-sprocket-1');
    await leases.offerTakeover('s-1', 1);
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
