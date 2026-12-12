import { EMPTY_RECORD_COPY_POINT, OFFER_HOLD_SECONDS } from '@consola/runner-protocol';
import type { AgentRun, Harness, WorkQuery } from '@consola/runner-protocol';
import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { CloudSessionStore, RunnerLeaseStore } from '../../application/ports.js';
import type { CloudSession, CloudSessionStatus } from '../../domain/cloudSession.js';
import type { Sealed } from '../../domain/slack.js';
import { SHARED_POOL, sweepStep } from '../../domain/runnerLease.js';
import type { PoolSettings, RunnerLease } from '../../domain/runnerLease.js';
import { createCloudSessionStore } from './cloudSessions.js';
import type { Database, Transaction } from './database.js';
import { openTestDatabase } from './database.test-helpers.js';
import { createRunnerLeaseStore } from './runnerLeases.js';
import { cloudSessions, conversationRecords, runnerLeases } from './tables.js';

let db: Database;
let close: () => Promise<void>;
let leases: RunnerLeaseStore;
let sessions: CloudSessionStore;

beforeEach(async () => {
  ({ db, close } = await openTestDatabase());
  leases = createRunnerLeaseStore(db);
  sessions = createCloudSessionStore(db);
});

afterEach(async () => {
  await close();
});

/** A moment, in whole seconds since the epoch. */
const T = 1_800_000_000;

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

const session = (
  id: string,
  workspaceId: string,
  status: CloudSessionStatus,
  harness: Harness,
): CloudSession => ({
  id,
  workspaceId,
  personId: 'person-dana',
  repository: 'sprocket/catalog-portal',
  harness,
  status,
  title: null,
  hostUrl: null,
  error: null,
  errorCode: null,
  runnerId: null,
  createdAt: T - 100,
  endedAt: status === 'starting' || status === 'running' ? null : T - 50,
  origin: null,
  agentRun: null,
});

type Queue = {
  workspaceId?: string;
  queuedAt?: number;
  harness?: Harness;
  pool?: string;
  agentRun?: AgentRun | null;
  status?: CloudSessionStatus;
};

/** A session, and its start in line. */
async function queued(sessionId: string, options: Queue = {}): Promise<void> {
  const {
    workspaceId = 'sprocket',
    queuedAt = T,
    harness = 'claude',
    pool = SHARED_POOL,
    agentRun = null,
    status = 'starting',
  } = options;
  await sessions.insert(session(sessionId, workspaceId, status, harness));
  await leases.queue({ workspaceId, sessionId, pool, harness, queuedAt, agentRun });
}

/** A session whose start `runnerId` claimed at `T`: its lease is held at 1. */
async function held(
  sessionId: string,
  runnerId = 'runner-a',
  options: Queue = {},
): Promise<RunnerLease> {
  await queued(sessionId, options);
  const claimed = await leases.claim(sessionId, runnerId, 0, T, SETTINGS);
  if (claimed.kind !== 'claimed') throw new Error(`${sessionId} was not claimed: ${claimed.kind}`);
  return claimed.lease;
}

/** A session held at 1 whose runner went away: offered for takeover at 2. */
async function offeredForTakeover(sessionId: string, options: Queue = {}): Promise<void> {
  const lease = await held(sessionId, 'runner-gone', options);
  if (!(await leases.offerTakeover(sessionId, 1, lease.expiresAt))) {
    throw new Error(`${sessionId} was not offered`);
  }
}

const query = (over: Partial<WorkQuery> = {}): WorkQuery => ({
  runnerId: 'runner-a',
  slots: 2,
  harnesses: ['claude'],
  takeovers: true,
  ...over,
});

/**
 * `db`, where the first statement a transaction runs through `execute` (a claim's lock on its
 * workspace's slots) runs only after `meanwhile` ran in that transaction: what another transaction
 * committed while this one waited on the lock. PGlite runs one transaction at a time, so this is
 * how a test lays two claims over each other as Postgres runs them.
 */
function lockWaitsOn(meanwhile: (tx: Transaction) => Promise<void>): Database {
  let waited = false;
  // Each object is the one it wraps, by its prototype, but for the one method it replaces.
  const racing: Database = Object.create(db);
  racing.transaction = <T>(run: (tx: Transaction) => Promise<T>) =>
    db.transaction((tx) => {
      const waiting: Transaction = Object.create(tx);
      waiting.execute = (async (query: Parameters<Transaction['execute']>[0]) => {
        if (!waited) {
          waited = true;
          await meanwhile(tx);
        }
        return tx.execute(query);
      }) as Transaction['execute'];
      return run(waiting);
    });
  return racing;
}

async function leaseOf(sessionId: string, pool = SHARED_POOL): Promise<RunnerLease | null> {
  return (await leases.ofPool(pool)).find((lease) => lease.sessionId === sessionId) ?? null;
}

describe('a start in line', () => {
  it('waits unheld at 0', async () => {
    await queued('session-1', { agentRun: AGENT_RUN, queuedAt: T - 5 });
    expect(await leases.ofPool(SHARED_POOL)).toEqual([
      {
        workspaceId: 'sprocket',
        sessionId: 'session-1',
        pool: SHARED_POOL,
        harness: 'claude',
        number: 0,
        runnerId: null,
        expiresAt: null,
        renewedAt: null,
        takeover: false,
        queuedAt: T - 5,
        offeredAt: null,
        stopAsked: false,
        stopToldAt: null,
        sandboxId: null,
        gitPin: null,
        gitTokenExpiresAt: null,
      },
    ]);
  });

  it("lists a pool's leases alone, in the order they were queued", async () => {
    await queued('session-late', { queuedAt: T + 1 });
    await queued('session-early', { queuedAt: T - 1 });
    await queued('session-elsewhere', { pool: 'gpu' });
    expect((await leases.ofPool(SHARED_POOL)).map((lease) => lease.sessionId)).toEqual([
      'session-early',
      'session-late',
    ]);
    expect((await leases.ofPool('gpu')).map((lease) => lease.sessionId)).toEqual([
      'session-elsewhere',
    ]);
  });

  it('goes with its session', async () => {
    await queued('session-1');
    await db.delete(cloudSessions).where(eq(cloudSessions.id, 'session-1'));
    expect(await leases.ofPool(SHARED_POOL)).toEqual([]);
  });
});

describe("a claim's compare-and-set", () => {
  it("is the first runner's at the number it was offered, which moves on by one", async () => {
    await queued('session-1', { queuedAt: T - 5 });
    const first = await leases.claim('session-1', 'runner-a', 0, T, SETTINGS);
    expect(first).toEqual({
      kind: 'claimed',
      lease: expect.objectContaining({
        sessionId: 'session-1',
        number: 1,
        runnerId: 'runner-a',
        expiresAt: T + 90,
        renewedAt: T,
        takeover: false,
        queuedAt: T - 5,
      }),
      copy: EMPTY_RECORD_COPY_POINT,
      agentRun: null,
      gitToken: null,
      relayTokenSealed: null,
    });
    expect(await leaseOf('session-1')).toEqual(first.kind === 'claimed' ? first.lease : null);
  });

  it('carries the agent run the start was queued with, which no other read of the lease does', async () => {
    await queued('session-1', { agentRun: AGENT_RUN });
    const first = await leases.claim('session-1', 'runner-a', 0, T, SETTINGS);
    expect(first).toEqual(expect.objectContaining({ kind: 'claimed', agentRun: AGENT_RUN }));
    // Made again, the same agent run.
    expect(await leases.claim('session-1', 'runner-a', 0, T + 5, SETTINGS)).toEqual(first);
    const reads = [
      await leaseOf('session-1'),
      await leases.heldBy('session-1', 'runner-a', 1),
      await leases.renew('session-1', 'runner-a', 1, T + 30, 90),
    ];
    for (const read of reads) {
      expect(read).toEqual(expect.objectContaining({ sessionId: 'session-1', number: 1 }));
      expect(read).not.toHaveProperty('agentRun');
    }
  });

  it('is taken for a second runner at the same number', async () => {
    await queued('session-1');
    await leases.claim('session-1', 'runner-a', 0, T, SETTINGS);
    expect(await leases.claim('session-1', 'runner-b', 0, T + 1, SETTINGS)).toEqual({
      kind: 'taken',
    });
    expect(await leaseOf('session-1')).toEqual(expect.objectContaining({ runnerId: 'runner-a' }));
  });

  it('answers the first runner the same lease again when it claims again (an answer lost on the wire)', async () => {
    await queued('session-1');
    const first = await leases.claim('session-1', 'runner-a', 0, T, SETTINGS);
    const again = await leases.claim('session-1', 'runner-a', 0, T + 30, SETTINGS);
    expect(again).toEqual(first);
    expect(again).toEqual(
      expect.objectContaining({ lease: expect.objectContaining({ number: 1, expiresAt: T + 90 }) }),
    );
    // Another runner is still refused, at the number offered and at the one it moved to.
    expect(await leases.claim('session-1', 'runner-b', 0, T + 31, SETTINGS)).toEqual({
      kind: 'taken',
    });
    expect(await leases.claim('session-1', 'runner-b', 1, T + 31, SETTINGS)).toEqual({
      kind: 'taken',
    });
    expect(await leaseOf('session-1')).toEqual(expect.objectContaining({ number: 1 }));
  });

  it('is taken at a number the lease never had', async () => {
    await queued('session-1');
    expect(await leases.claim('session-1', 'runner-a', 3, T, SETTINGS)).toEqual({ kind: 'taken' });
    expect(await leases.claim('session-1', 'runner-a', 2 ** 40, T, SETTINGS)).toEqual({
      kind: 'taken',
    });
    expect(await leases.claim('session-1', 'runner-a', -1, T, SETTINGS)).toEqual({ kind: 'taken' });
    expect(await leaseOf('session-1')).toEqual(
      expect.objectContaining({ number: 0, runnerId: null }),
    );
  });

  it('is gone for a session with no lease', async () => {
    await sessions.insert(session('session-1', 'sprocket', 'running', 'claude'));
    expect(await leases.claim('session-1', 'runner-a', 0, T, SETTINGS)).toEqual({ kind: 'gone' });
    expect(await leases.claim('session-unknown', 'runner-a', 0, T, SETTINGS)).toEqual({
      kind: 'gone',
    });
  });

  it('reads where the copy of the record stands, freshly on a claim made again', async () => {
    await queued('session-1');
    await db.insert(conversationRecords).values({
      workspaceId: 'sprocket',
      sessionId: 'session-1',
      held: 3,
      bytes: 1200,
      eventsHeld: 7,
      documentsHeld: 2,
    });
    const first = await leases.claim('session-1', 'runner-a', 0, T, SETTINGS);
    expect(first).toEqual(
      expect.objectContaining({ copy: { held: 3, bytes: 1200, events: 7, appDocuments: 2 } }),
    );
    await db
      .update(conversationRecords)
      .set({ held: 4, bytes: 1500, eventsHeld: 9 })
      .where(eq(conversationRecords.sessionId, 'session-1'));
    expect(await leases.claim('session-1', 'runner-a', 0, T + 5, SETTINGS)).toEqual(
      expect.objectContaining({ copy: { held: 4, bytes: 1500, events: 9, appDocuments: 2 } }),
    );
  });

  it('reads no copy point for a record sealed already', async () => {
    await queued('session-1');
    await db.insert(conversationRecords).values({
      workspaceId: 'sprocket',
      sessionId: 'session-1',
      held: 2,
      bytes: 800,
      sealed: true,
      sealedBy: 'consola',
      unreadable: 'unfinished',
    });
    expect(await leases.claim('session-1', 'runner-a', 0, T, SETTINGS)).toEqual(
      expect.objectContaining({ kind: 'claimed', copy: null }),
    );
  });

  it("of a takeover is a new runner's at the number offered, and stays a takeover", async () => {
    await offeredForTakeover('session-1');
    expect(await leases.claim('session-1', 'runner-gone', 0, T + 100, SETTINGS)).toEqual({
      kind: 'taken',
    });
    expect(await leases.claim('session-1', 'runner-b', 2, T + 100, SETTINGS)).toEqual(
      expect.objectContaining({
        kind: 'claimed',
        lease: expect.objectContaining({
          number: 3,
          runnerId: 'runner-b',
          expiresAt: T + 190,
          // The old holder's last renewal: a takeover's claim is no renewal.
          renewedAt: T,
          takeover: true,
        }),
      }),
    );
    // The new holder's first renewal is.
    expect(await leases.renew('session-1', 'runner-b', 3, T + 130, 90)).toEqual(
      expect.objectContaining({ expiresAt: T + 220, renewedAt: T + 130 }),
    );
  });

  it('of a takeover never renewed leaves the takeover window where the old holder left it, so the sweep ends it runner_lost 600 s after', async () => {
    // runner-gone claimed at T, in a sandbox, and never renewed: its lease ran out at T + 90.
    await held('session-1', 'runner-gone');
    expect(await leases.setSandbox('session-1', 1, 'sbx-sprocket-1')).toBe(true);
    const live = { status: 'running' } as const;
    const swept = async (at: number) => {
      const lease = await leaseOf('session-1');
      if (lease === null) throw new Error('session-1 has no lease');
      return { lease, step: sweepStep(lease, live, at, SETTINGS) };
    };

    // Each takeover is claimed, say while GitHub does not answer, and its claim never renewed: its
    // lease runs out, and the sweep offers it again.
    let number = 1;
    for (const [runnerId, claimedAt] of [
      ['runner-b', T + 100],
      ['runner-c', T + 300],
      ['runner-d', T + 500],
    ] as const) {
      const ran = await swept(claimedAt - 10);
      expect(ran.step).toEqual({ kind: 'offer-takeover' });
      expect(await leases.offerTakeover('session-1', number, ran.lease.expiresAt)).toBe(true);
      number += 1;
      expect(await leases.claim('session-1', runnerId, number, claimedAt, SETTINGS)).toEqual(
        expect.objectContaining({
          kind: 'claimed',
          lease: expect.objectContaining({ runnerId, renewedAt: T, takeover: true }),
        }),
      );
      number += 1;
    }

    // runner-d's lease ran out at T + 590: still offered, until 600 s after runner-gone's claim.
    expect((await swept(T + 599)).step).toEqual({ kind: 'offer-takeover' });
    expect((await swept(T + 600)).step).toEqual({ kind: 'end', code: 'runner_lost' });
  });
});

describe('a renewal', () => {
  it('by the holder moves when the lease runs out and when it was renewed', async () => {
    await held('session-1');
    expect(await leases.renew('session-1', 'runner-a', 1, T + 30, 90)).toEqual(
      expect.objectContaining({ number: 1, expiresAt: T + 120, renewedAt: T + 30 }),
    );
    expect(await leaseOf('session-1')).toEqual(
      expect.objectContaining({ expiresAt: T + 120, renewedAt: T + 30 }),
    );
  });

  it('by another number, another runner or of an unheld lease answers null and changes nothing', async () => {
    await held('session-1');
    await queued('session-2');
    expect(await leases.renew('session-1', 'runner-a', 2, T + 30, 90)).toBeNull();
    expect(await leases.renew('session-1', 'runner-a', 0, T + 30, 90)).toBeNull();
    expect(await leases.renew('session-1', 'runner-b', 1, T + 30, 90)).toBeNull();
    expect(await leases.renew('session-2', 'runner-a', 0, T + 30, 90)).toBeNull();
    expect(await leases.renew('session-none', 'runner-a', 1, T + 30, 90)).toBeNull();
    expect(await leaseOf('session-1')).toEqual(
      expect.objectContaining({ expiresAt: T + 90, renewedAt: T }),
    );
  });
});

describe('whose a lease is', () => {
  it("is the holder's at its number alone", async () => {
    const lease = await held('session-1');
    expect(await leases.heldBy('session-1', 'runner-a', 1)).toEqual(lease);
    expect(await leases.heldBy('session-1', 'runner-a', 0)).toBeNull();
    expect(await leases.heldBy('session-1', 'runner-b', 1)).toBeNull();
    expect(await leases.heldBy('session-none', 'runner-a', 1)).toBeNull();
  });
});

describe("a runner's next work", () => {
  it('is a stop first, told once, and only to the runner that holds the lease', async () => {
    await held('session-held');
    await queued('session-waiting', { queuedAt: T - 50 });
    expect(await leases.askStop('session-held')).toBe('asked');

    expect(
      await leases.nextWork(query({ runnerId: 'runner-b' }), SHARED_POOL, T + 1, SETTINGS),
    ).toEqual({ kind: 'start', sessionId: 'session-waiting', lease: 0, takeover: false });
    expect(await leases.nextWork(query(), SHARED_POOL, T + 2, SETTINGS)).toEqual({
      kind: 'stop',
      sessionId: 'session-held',
      lease: 1,
    });
    expect(await leaseOf('session-held')).toEqual(
      expect.objectContaining({ stopAsked: true, stopToldAt: T + 2 }),
    );
    // Told once: the next look finds no stop, and the start is still held for runner-b's claim.
    expect(await leases.nextWork(query(), SHARED_POOL, T + 3, SETTINGS)).toBeNull();
  });

  it('is a takeover before a start, and only for a runner that takes them', async () => {
    await queued('session-waiting', { queuedAt: T - 500 });
    await offeredForTakeover('session-orphan');

    expect(
      await leases.nextWork(query({ takeovers: false }), SHARED_POOL, T + 1, SETTINGS),
    ).toEqual({ kind: 'start', sessionId: 'session-waiting', lease: 0, takeover: false });
    expect(
      await leases.nextWork(query({ runnerId: 'runner-b' }), SHARED_POOL, T + 2, SETTINGS),
    ).toEqual({ kind: 'start', sessionId: 'session-orphan', lease: 2, takeover: true });
    expect(await leaseOf('session-orphan')).toEqual(
      expect.objectContaining({ offeredAt: T + 2, runnerId: null, takeover: true }),
    );
  });

  it('is a stop, then a takeover, then a start, one each look', async () => {
    await held('session-held');
    await offeredForTakeover('session-orphan');
    // Queued before the takeover's session: the order is by kind, never by place in line.
    await queued('session-waiting', { queuedAt: T - 500 });
    expect(await leases.askStop('session-held')).toBe('asked');
    expect(await leases.nextWork(query(), SHARED_POOL, T + 1, SETTINGS)).toEqual({
      kind: 'stop',
      sessionId: 'session-held',
      lease: 1,
    });
    expect(await leases.nextWork(query(), SHARED_POOL, T + 2, SETTINGS)).toEqual({
      kind: 'start',
      sessionId: 'session-orphan',
      lease: 2,
      takeover: true,
    });
    expect(await leases.nextWork(query(), SHARED_POOL, T + 3, SETTINGS)).toEqual({
      kind: 'start',
      sessionId: 'session-waiting',
      lease: 0,
      takeover: false,
    });
    expect(await leases.nextWork(query(), SHARED_POOL, T + 4, SETTINGS)).toBeNull();
  });

  it('takes over the one whose runner renewed longest ago first', async () => {
    await held('session-newer');
    await leases.renew('session-newer', 'runner-a', 1, T + 40, 90);
    await held('session-older');
    await leases.renew('session-older', 'runner-a', 1, T + 20, 90);
    await leases.offerTakeover('session-newer', 1, T + 130);
    await leases.offerTakeover('session-older', 1, T + 110);
    expect(
      await leases.nextWork(query({ runnerId: 'runner-b' }), SHARED_POOL, T + 200, SETTINGS),
    ).toEqual(expect.objectContaining({ sessionId: 'session-older', takeover: true }));
  });

  it('never offers a takeover a person asked to stop', async () => {
    await offeredForTakeover('session-orphan');
    expect(await leases.askStop('session-orphan')).toBe('asked');
    expect(await leases.nextWork(query(), SHARED_POOL, T + 1, SETTINGS)).toBeNull();
  });

  it('offers starts oldest first, each once within the hold', async () => {
    await queued('session-second', { queuedAt: T - 10 });
    await queued('session-first', { queuedAt: T - 20 });
    expect(await leases.nextWork(query(), SHARED_POOL, T, SETTINGS)).toEqual({
      kind: 'start',
      sessionId: 'session-first',
      lease: 0,
      takeover: false,
    });
    expect(
      await leases.nextWork(query({ runnerId: 'runner-b' }), SHARED_POOL, T, SETTINGS),
    ).toEqual(expect.objectContaining({ sessionId: 'session-second' }));
    expect(await leases.nextWork(query(), SHARED_POOL, T + 1, SETTINGS)).toBeNull();
  });

  it('offers a start again only once the hold has passed', async () => {
    await queued('session-1');
    expect(await leases.nextWork(query(), SHARED_POOL, T, SETTINGS)).toEqual(
      expect.objectContaining({ sessionId: 'session-1' }),
    );
    expect(
      await leases.nextWork(
        query({ runnerId: 'runner-b' }),
        SHARED_POOL,
        T + OFFER_HOLD_SECONDS - 1,
        SETTINGS,
      ),
    ).toBeNull();
    expect(
      await leases.nextWork(
        query({ runnerId: 'runner-b' }),
        SHARED_POOL,
        T + OFFER_HOLD_SECONDS,
        SETTINGS,
      ),
    ).toEqual(expect.objectContaining({ sessionId: 'session-1', lease: 0 }));
    expect(await leaseOf('session-1')).toEqual(
      expect.objectContaining({ offeredAt: T + OFFER_HOLD_SECONDS }),
    );
  });

  it("passes over a workspace at its cap for the next workspace's start", async () => {
    for (const each of [1, 2, 3, 4, 5]) await held(`sprocket-live-${each}`);
    await queued('sprocket-waiting', { queuedAt: T - 100 });
    await queued('acme-waiting', { workspaceId: 'acme', queuedAt: T - 50 });
    expect(
      await leases.nextWork(query({ runnerId: 'runner-b' }), SHARED_POOL, T, SETTINGS),
    ).toEqual({
      kind: 'start',
      sessionId: 'acme-waiting',
      lease: 0,
      takeover: false,
    });
    expect(await leaseOf('sprocket-waiting')).toEqual(expect.objectContaining({ offeredAt: null }));
  });

  it('counts a takeover against the cap, and never a session that ended', async () => {
    await held('sprocket-ended', 'runner-a', { status: 'stopped' });
    for (const each of [1, 2, 3, 4]) await held(`sprocket-live-${each}`);
    await offeredForTakeover('sprocket-orphan');
    await queued('sprocket-waiting', { queuedAt: T - 100 });
    const takesNoTakeover = query({ runnerId: 'runner-b', takeovers: false });
    expect(await leases.nextWork(takesNoTakeover, SHARED_POOL, T, SETTINGS)).toBeNull();
    // A cap of six leaves room beside the five live slots.
    expect(
      await leases.nextWork(takesNoTakeover, SHARED_POOL, T, {
        ...SETTINGS,
        maxSessionsPerWorkspace: 6,
      }),
    ).toEqual(expect.objectContaining({ sessionId: 'sprocket-waiting' }));
  });

  it("passes over a harness the runner doesn't run, and another pool's starts", async () => {
    await queued('session-codex', { queuedAt: T - 30, harness: 'codex' });
    await queued('session-gpu', { queuedAt: T - 20, pool: 'gpu' });
    await queued('session-claude', { queuedAt: T - 10 });
    expect(await leases.nextWork(query(), SHARED_POOL, T, SETTINGS)).toEqual(
      expect.objectContaining({ sessionId: 'session-claude' }),
    );
    expect(
      await leases.nextWork(
        query({ runnerId: 'runner-b', harnesses: ['codex'] }),
        SHARED_POOL,
        T,
        SETTINGS,
      ),
    ).toEqual(expect.objectContaining({ sessionId: 'session-codex' }));
    expect(
      await leases.nextWork(query({ runnerId: 'runner-c' }), SHARED_POOL, T, SETTINGS),
    ).toBeNull();
  });

  it('with no slots is only a stop', async () => {
    await held('session-held');
    await queued('session-waiting', { queuedAt: T - 50 });
    await offeredForTakeover('session-orphan');
    expect(await leases.nextWork(query({ slots: 0 }), SHARED_POOL, T, SETTINGS)).toBeNull();
    await leases.askStop('session-held');
    expect(await leases.nextWork(query({ slots: 0 }), SHARED_POOL, T, SETTINGS)).toEqual({
      kind: 'stop',
      sessionId: 'session-held',
      lease: 1,
    });
    expect(await leases.nextWork(query({ slots: 0 }), SHARED_POOL, T, SETTINGS)).toBeNull();
    expect(await leaseOf('session-waiting')).toEqual(expect.objectContaining({ offeredAt: null }));
    expect(await leaseOf('session-orphan')).toEqual(expect.objectContaining({ offeredAt: null }));
  });

  it('is null when there is nothing to do', async () => {
    expect(await leases.nextWork(query(), SHARED_POOL, T, SETTINGS)).toBeNull();
  });
});

describe("a workspace's cap", () => {
  it("counts a start's offer while it waits for its claim, so the next poll is not offered past it", async () => {
    for (const each of [1, 2, 3, 4]) await held(`sprocket-live-${each}`);
    await queued('sprocket-first', { queuedAt: T - 20 });
    await queued('sprocket-second', { queuedAt: T - 10 });
    expect(await leases.nextWork(query(), SHARED_POOL, T, SETTINGS)).toEqual(
      expect.objectContaining({ sessionId: 'sprocket-first' }),
    );
    // Four live and one offered: the fifth slot waits for that claim.
    expect(
      await leases.nextWork(query({ runnerId: 'runner-b' }), SHARED_POOL, T + 1, SETTINGS),
    ).toBeNull();
    // Unclaimed past the hold, the first is offered again, still ahead of the second.
    expect(
      await leases.nextWork(
        query({ runnerId: 'runner-b' }),
        SHARED_POOL,
        T + OFFER_HOLD_SECONDS,
        SETTINGS,
      ),
    ).toEqual(expect.objectContaining({ sessionId: 'sprocket-first' }));
    expect(
      await leases.claim('sprocket-first', 'runner-b', 0, T + OFFER_HOLD_SECONDS + 1, SETTINGS),
    ).toEqual(expect.objectContaining({ kind: 'claimed' }));
    expect(
      await leases.nextWork(query(), SHARED_POOL, T + 3 * OFFER_HOLD_SECONDS, SETTINGS),
    ).toBeNull();
    expect(await leases.liveSlots('sprocket', SHARED_POOL)).toBe(5);
    expect(await leaseOf('sprocket-second')).toEqual(expect.objectContaining({ offeredAt: null }));
  });

  it("is held at a start's claim: one past it is taken, and the start keeps its place", async () => {
    await queued('sprocket-waiting', { queuedAt: T - 100 });
    expect(await leases.nextWork(query(), SHARED_POOL, T, SETTINGS)).toEqual(
      expect.objectContaining({ sessionId: 'sprocket-waiting' }),
    );
    // Filled to the cap by other claims while the offer waited.
    for (const each of [1, 2, 3, 4, 5]) await held(`sprocket-live-${each}`);
    expect(await leases.claim('sprocket-waiting', 'runner-a', 0, T + 1, SETTINGS)).toEqual({
      kind: 'taken',
    });
    expect(await leaseOf('sprocket-waiting')).toEqual(
      expect.objectContaining({ number: 0, runnerId: null, expiresAt: null, queuedAt: T - 100 }),
    );
    expect(await leases.liveSlots('sprocket', SHARED_POOL)).toBe(5);
    // Another workspace's start is not held to sprocket's cap.
    await queued('acme-waiting', { workspaceId: 'acme' });
    expect(await leases.claim('acme-waiting', 'runner-a', 0, T + 1, SETTINGS)).toEqual(
      expect.objectContaining({ kind: 'claimed' }),
    );
    // A slot let go: the start that waited is claimed at the number it was offered.
    expect(await leases.release('sprocket-live-1', 'runner-a', 1)).toBe(true);
    expect(await leases.claim('sprocket-waiting', 'runner-a', 0, T + 2, SETTINGS)).toEqual(
      expect.objectContaining({ kind: 'claimed', lease: expect.objectContaining({ number: 1 }) }),
    );
  });

  it('answers a claim made again while its own first claim takes the last slot the same lease, and another runner taken', async () => {
    for (const each of [1, 2, 3, 4]) await held(`sprocket-live-${each}`);
    await queued('sprocket-last');
    await queued('sprocket-next');
    // Each claim reads its lease unheld at 0, then waits on the workspace's lock while runner-a's
    // first claim of sprocket-last takes the fifth slot and commits.
    const firstClaimLands = async (tx: Transaction) => {
      await tx
        .update(runnerLeases)
        .set({ number: 1, runnerId: 'runner-a', expiresAt: T + 90, renewedAt: T })
        .where(eq(runnerLeases.sessionId, 'sprocket-last'));
    };
    const again = await createRunnerLeaseStore(lockWaitsOn(firstClaimLands)).claim(
      'sprocket-last',
      'runner-a',
      0,
      T + 5,
      SETTINGS,
    );
    expect(again).toEqual({
      kind: 'claimed',
      lease: expect.objectContaining({ number: 1, runnerId: 'runner-a', expiresAt: T + 90 }),
      copy: EMPTY_RECORD_COPY_POINT,
      agentRun: null,
      gitToken: null,
      relayTokenSealed: null,
    });
    await db
      .update(runnerLeases)
      .set({ number: 0, runnerId: null, expiresAt: null, renewedAt: null })
      .where(eq(runnerLeases.sessionId, 'sprocket-last'));
    expect(
      await createRunnerLeaseStore(lockWaitsOn(firstClaimLands)).claim(
        'sprocket-last',
        'runner-b',
        0,
        T + 5,
        SETTINGS,
      ),
    ).toEqual({ kind: 'taken' });
    expect(await leaseOf('sprocket-last')).toEqual(
      expect.objectContaining({ number: 1, runnerId: 'runner-a' }),
    );
    // A start that finds the cap taken by other sessions still waits, at its place in line.
    expect(await leases.claim('sprocket-next', 'runner-b', 0, T + 6, SETTINGS)).toEqual({
      kind: 'taken',
    });
    expect(await leaseOf('sprocket-next')).toEqual(
      expect.objectContaining({ number: 0, runnerId: null }),
    );
  });

  it("counts the cap after the workspace's lock, so a claim that waited on it sees what another start took", async () => {
    for (const each of [1, 2, 3, 4]) await held(`sprocket-live-${each}`);
    await queued('sprocket-last');
    await queued('sprocket-next');
    // sprocket-next's claim reads its lease unheld at 0 and waits on the lock while another
    // start's claim takes the fifth slot and commits: counted before the lock, it would see four.
    const anotherStartClaims = async (tx: Transaction) => {
      await tx
        .update(runnerLeases)
        .set({ number: 1, runnerId: 'runner-a', expiresAt: T + 90, renewedAt: T })
        .where(eq(runnerLeases.sessionId, 'sprocket-last'));
    };
    expect(
      await createRunnerLeaseStore(lockWaitsOn(anotherStartClaims)).claim(
        'sprocket-next',
        'runner-b',
        0,
        T + 5,
        SETTINGS,
      ),
    ).toEqual({ kind: 'taken' });
    expect(await leaseOf('sprocket-next')).toEqual(
      expect.objectContaining({ number: 0, runnerId: null, expiresAt: null }),
    );
    expect(await leases.liveSlots('sprocket', SHARED_POOL)).toBe(5);
  });

  it('never refuses a claim made again, which holds its slot already', async () => {
    for (const each of [1, 2, 3, 4]) await held(`sprocket-live-${each}`);
    await queued('sprocket-last');
    const first = await leases.claim('sprocket-last', 'runner-a', 0, T, SETTINGS);
    expect(first).toEqual(expect.objectContaining({ kind: 'claimed' }));
    expect(await leases.liveSlots('sprocket', SHARED_POOL)).toBe(5);
    expect(await leases.claim('sprocket-last', 'runner-a', 0, T + 5, SETTINGS)).toEqual(first);
  });

  it("never refuses a takeover's claim, whose session holds its slot already", async () => {
    for (const each of [1, 2, 3, 4]) await held(`sprocket-live-${each}`);
    await offeredForTakeover('sprocket-orphan');
    expect(await leases.liveSlots('sprocket', SHARED_POOL)).toBe(5);
    expect(await leases.claim('sprocket-orphan', 'runner-b', 2, T + 100, SETTINGS)).toEqual(
      expect.objectContaining({
        kind: 'claimed',
        lease: expect.objectContaining({ number: 3, runnerId: 'runner-b', takeover: true }),
      }),
    );
    expect(await leases.liveSlots('sprocket', SHARED_POOL)).toBe(5);
  });
});

describe("a person's stop", () => {
  it("removes an unheld start's lease, so nothing ever claims it", async () => {
    await queued('session-1');
    await leases.nextWork(query(), SHARED_POOL, T, SETTINGS);
    expect(await leases.askStop('session-1')).toBe('removed');
    expect(await leaseOf('session-1')).toBeNull();
    expect(await leases.claim('session-1', 'runner-a', 0, T + 1, SETTINGS)).toEqual({
      kind: 'gone',
    });
  });

  it('marks a held lease, and an unheld takeover', async () => {
    await held('session-held');
    await offeredForTakeover('session-orphan');
    expect(await leases.askStop('session-held')).toBe('asked');
    expect(await leases.askStop('session-orphan')).toBe('asked');
    expect(await leaseOf('session-held')).toEqual(
      expect.objectContaining({ stopAsked: true, stopToldAt: null, runnerId: 'runner-a' }),
    );
    expect(await leaseOf('session-orphan')).toEqual(
      expect.objectContaining({ stopAsked: true, takeover: true }),
    );
  });

  it('finds nothing to stop with no lease', async () => {
    expect(await leases.askStop('session-none')).toBe('none');
  });
});

describe('the lease changes a holder and the sweep make', () => {
  it('releases only at the holder and its number', async () => {
    await held('session-1');
    expect(await leases.release('session-1', 'runner-b', 1)).toBe(false);
    expect(await leases.release('session-1', 'runner-a', 0)).toBe(false);
    expect(await leaseOf('session-1')).not.toBeNull();
    expect(await leases.release('session-1', 'runner-a', 1)).toBe(true);
    expect(await leaseOf('session-1')).toBeNull();
    expect(await leases.release('session-1', 'runner-a', 1)).toBe(false);
  });

  it('offers a held lease for takeover once, keeping when its runner last renewed', async () => {
    await held('session-1');
    await leases.renew('session-1', 'runner-a', 1, T + 30, 90);
    await leases.setSandbox('session-1', 1, 'sandbox-1');
    expect(await leases.offerTakeover('session-1', 1, T + 120)).toBe(true);
    expect(await leases.offerTakeover('session-1', 1, T + 120)).toBe(false);
    expect(await leaseOf('session-1')).toEqual(
      expect.objectContaining({
        number: 2,
        runnerId: null,
        expiresAt: null,
        renewedAt: T + 30,
        takeover: true,
        offeredAt: null,
        sandboxId: 'sandbox-1',
      }),
    );
  });

  it('never offers an unheld lease for takeover', async () => {
    await queued('session-1');
    expect(await leases.offerTakeover('session-1', 0, null)).toBe(false);
    expect(await leaseOf('session-1')).toEqual(
      expect.objectContaining({ number: 0, takeover: false }),
    );
  });

  it('removes a lease at its number and the expiry read', async () => {
    await held('session-1');
    await queued('session-2');
    expect(await leases.remove('session-1', 0, T + 90)).toBe(false);
    expect(await leases.remove('session-1', 1, null)).toBe(false);
    expect(await leases.remove('session-2', 0, T + 90)).toBe(false);
    expect(await leases.remove('session-1', 1, T + 90)).toBe(true);
    expect(await leases.remove('session-2', 0, null)).toBe(true);
    expect(await leases.ofPool(SHARED_POOL)).toEqual([]);
  });

  it('neither offers nor removes a lease renewed since its expiry was read', async () => {
    const read = await held('session-1');
    expect(read.expiresAt).toBe(T + 90);
    await leases.renew('session-1', 'runner-a', 1, T + 85, 90);
    expect(await leases.offerTakeover('session-1', 1, read.expiresAt)).toBe(false);
    expect(await leases.remove('session-1', 1, read.expiresAt)).toBe(false);
    expect(await leaseOf('session-1')).toEqual(
      expect.objectContaining({ number: 1, runnerId: 'runner-a', expiresAt: T + 175 }),
    );
    // An unheld takeover's expiry is none: it goes at its number, which a claim moves on.
    expect(await leases.offerTakeover('session-1', 1, T + 175)).toBe(true);
    expect(await leases.remove('session-1', 2, T + 175)).toBe(false);
    expect(await leases.remove('session-1', 2, null)).toBe(true);
  });

  it("keeps a held lease's sandbox and git pin at its number alone", async () => {
    await held('session-1');
    await queued('session-2');
    expect(await leases.setSandbox('session-1', 0, 'sandbox-1')).toBe(false);
    expect(await leases.setSandbox('session-2', 0, 'sandbox-2')).toBe(false);
    expect(await leases.setSandbox('session-1', 1, 'sandbox-1')).toBe(true);
    const pin = { installationId: 41, repositoryId: 9001 };
    const token = { expiresAt: T + 3600, sealed: null };
    expect(await leases.pinGit('session-1', 0, pin, token)).toBe(false);
    expect(await leases.pinGit('session-2', 0, pin, token)).toBe(false);
    expect(await leases.pinGit('session-1', 1, pin, token)).toBe(true);
    expect(await leaseOf('session-1')).toEqual(
      expect.objectContaining({ sandboxId: 'sandbox-1', gitPin: pin, gitTokenExpiresAt: T + 3600 }),
    );
    expect(await leaseOf('session-2')).toEqual(
      expect.objectContaining({ sandboxId: null, gitPin: null, gitTokenExpiresAt: null }),
    );
  });

  it('keeps the token a lease handed out, sealed, at its number, for a claim made again alone', async () => {
    const pin = { installationId: 41, repositoryId: 9001 };
    const sealed = 'sealed:the-first-token' as Sealed;
    await held('session-1');
    expect(await leases.pinGit('session-1', 1, pin, { expiresAt: T + 3600, sealed })).toBe(true);
    // The claim made again reads it, with the number it was handed out at; no other read does.
    const again = await leases.claim('session-1', 'runner-a', 0, T + 5, SETTINGS);
    expect(again).toEqual(
      expect.objectContaining({
        kind: 'claimed',
        gitToken: { sealed, number: 1, expiresAt: T + 3600 },
      }),
    );
    expect(JSON.stringify(await leaseOf('session-1'))).not.toContain(sealed);
    // A token handed out unsealed replaces the one kept: none is kept then.
    expect(await leases.pinGit('session-1', 1, pin, { expiresAt: T + 3700, sealed: null })).toBe(
      true,
    );
    expect(await leases.claim('session-1', 'runner-a', 0, T + 6, SETTINGS)).toEqual(
      expect.objectContaining({ kind: 'claimed', gitToken: null }),
    );
    const [row] = await db
      .select({ sealed: runnerLeases.gitTokenSealed, number: runnerLeases.gitTokenNumber })
      .from(runnerLeases)
      .where(eq(runnerLeases.sessionId, 'session-1'));
    expect(row).toEqual({ sealed: null, number: null });
  });

  it('keeps the sealed relay token on the lease across retries and takeovers, readable on claim alone', async () => {
    const sealed = 'sealed:relay-token-0123456789' as Sealed;
    const pin = { installationId: 41, repositoryId: 9001 };
    await held('session-1');
    await queued('session-2');
    // Refuses wrong number or unheld lease.
    expect(await leases.keepRelayToken('session-1', 0, sealed, pin)).toBe(false);
    expect(await leases.keepRelayToken('session-2', 0, sealed, pin)).toBe(false);
    expect(await leases.keepRelayToken('session-1', 1, sealed, pin)).toBe(true);

    // Retried claim reads it; non-claim reads never expose it.
    expect(await leases.claim('session-1', 'runner-a', 0, T + 5, SETTINGS)).toEqual(
      expect.objectContaining({ kind: 'claimed', relayTokenSealed: sealed }),
    );
    for (const read of [
      await leaseOf('session-1'),
      await leases.heldBy('session-1', 'runner-a', 1),
      await leases.renew('session-1', 'runner-a', 1, T + 10, 90),
    ]) {
      expect(read).toEqual(expect.objectContaining({ sessionId: 'session-1', gitPin: pin }));
      expect(JSON.stringify(read)).not.toContain(sealed);
    }

    // Preserved across takeover offer and takeover claim.
    expect(await leases.offerTakeover('session-1', 1, T + 100)).toBe(true);
    expect(await leases.claim('session-1', 'runner-b', 2, T + 110, SETTINGS)).toEqual(
      expect.objectContaining({
        kind: 'claimed',
        lease: expect.objectContaining({ number: 3, runnerId: 'runner-b', takeover: true }),
        relayTokenSealed: sealed,
      }),
    );
  });
});

describe('the live sessions with no lease', () => {
  it('are every starting or running session with no lease row, in any workspace and pool', async () => {
    await sessions.insert(session('sprocket-starting', 'sprocket', 'starting', 'claude'));
    await sessions.insert(session('sprocket-running', 'sprocket', 'running', 'claude'));
    await sessions.insert(session('acme-running', 'acme', 'running', 'codex'));
    await sessions.insert(session('sprocket-stopped', 'sprocket', 'stopped', 'claude'));
    await sessions.insert(session('sprocket-failed', 'sprocket', 'failed', 'claude'));
    await queued('sprocket-waiting');
    await held('sprocket-held', 'runner-a', { status: 'running' });
    await offeredForTakeover('sprocket-orphan', { status: 'running' });
    await held('sprocket-gpu', 'runner-a', { pool: 'gpu', status: 'running' });

    const live = await leases.unleasedLive();
    expect(live.map((each) => each.id).sort()).toEqual([
      'acme-running',
      'sprocket-running',
      'sprocket-starting',
    ]);
    expect(live.find((each) => each.id === 'acme-running')).toEqual(
      session('acme-running', 'acme', 'running', 'codex'),
    );
  });

  it('are none once a lease is released and its session ended', async () => {
    await held('session-1', 'runner-a', { status: 'running' });
    expect(await leases.unleasedLive()).toEqual([]);
    expect(await leases.release('session-1', 'runner-a', 1)).toBe(true);
    expect((await leases.unleasedLive()).map((each) => each.id)).toEqual(['session-1']);
    expect(await sessions.update('session-1', 'running', { status: 'failed', endedAt: T })).toBe(
      true,
    );
    expect(await leases.unleasedLive()).toEqual([]);
  });
});

describe("a workspace's live slots", () => {
  it('count its held and takeover leases of live sessions in the pool, and nothing else', async () => {
    await held('sprocket-starting');
    await held('sprocket-running', 'runner-a', { status: 'running' });
    await offeredForTakeover('sprocket-orphan');
    await held('sprocket-stopped', 'runner-a', { status: 'stopped' });
    await held('sprocket-failed', 'runner-a', { status: 'failed' });
    await queued('sprocket-waiting');
    await held('sprocket-gpu', 'runner-a', { pool: 'gpu' });
    await held('acme-running', 'runner-a', { workspaceId: 'acme', status: 'running' });
    expect(await leases.liveSlots('sprocket', SHARED_POOL)).toBe(3);
    expect(await leases.liveSlots('sprocket', 'gpu')).toBe(1);
    expect(await leases.liveSlots('acme', SHARED_POOL)).toBe(1);
    expect(await leases.liveSlots('globex', SHARED_POOL)).toBe(0);
  });
});

describe('why a start waits', () => {
  it('is read for each session with a lease, against its own workspace', async () => {
    for (const each of [1, 2, 3, 4, 5]) await held(`sprocket-live-${each}`);
    await queued('sprocket-waiting', { queuedAt: T });
    await queued('acme-fresh', { workspaceId: 'acme', queuedAt: T + 50 });
    await queued('acme-long', { workspaceId: 'acme', queuedAt: T });
    const waiting = await leases.waiting(
      ['sprocket-waiting', 'acme-fresh', 'acme-long', 'sprocket-live-1', 'session-none'],
      T + 55,
      SETTINGS,
    );
    expect(Object.fromEntries(waiting)).toEqual({
      'sprocket-waiting': 'workspace_cap',
      'acme-fresh': null,
      'acme-long': 'runner_room',
      'sprocket-live-1': null,
    });
  });

  it('is an empty map for no sessions', async () => {
    expect((await leases.waiting([], T, SETTINGS)).size).toBe(0);
  });
});

describe("a pool's runners", () => {
  it('are online from their last poll, kept once each, and forgotten past it', async () => {
    await leases.noteRunner({
      runnerId: 'runner-a',
      pool: SHARED_POOL,
      harnesses: ['claude'],
      slots: 4,
      takeovers: false,
      at: T - 100,
    });
    await leases.noteRunner({
      runnerId: 'runner-b',
      pool: SHARED_POOL,
      harnesses: ['claude', 'codex'],
      slots: 2,
      takeovers: true,
      at: T - 30,
    });
    await leases.noteRunner({
      runnerId: 'runner-gpu',
      pool: 'gpu',
      harnesses: ['codex'],
      slots: 1,
      takeovers: true,
      at: T,
    });
    expect(await leases.onlineRunners(SHARED_POOL, T - 60)).toEqual([
      { runnerId: 'runner-b', harnesses: ['claude', 'codex'], takeovers: true },
    ]);
    // A runner's next poll replaces what it said before.
    await leases.noteRunner({
      runnerId: 'runner-a',
      pool: SHARED_POOL,
      harnesses: ['codex'],
      slots: 4,
      takeovers: true,
      at: T - 30,
    });
    expect(await leases.onlineRunners(SHARED_POOL, T - 30)).toEqual([
      { runnerId: 'runner-a', harnesses: ['codex'], takeovers: true },
      { runnerId: 'runner-b', harnesses: ['claude', 'codex'], takeovers: true },
    ]);
    expect(await leases.forgetRunners(T - 10)).toBe(2);
    expect(await leases.onlineRunners(SHARED_POOL, 0)).toEqual([]);
    expect(await leases.onlineRunners('gpu', 0)).toEqual([
      { runnerId: 'runner-gpu', harnesses: ['codex'], takeovers: true },
    ]);
  });
});
