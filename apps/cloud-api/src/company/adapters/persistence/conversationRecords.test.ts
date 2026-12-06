import {
  conversationRecordHead,
  EMPTY_CONVERSATION_RECORD_COPY,
  EMPTY_RECORD_COPY_POINT,
  pointAfter,
} from '@consola/runner-protocol';
import type { ConversationRecordCopy, RecordBatch } from '@consola/runner-protocol';
import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type {
  CloudSessionStore,
  ConversationRecordStore,
  RunnerLeaseStore,
} from '../../application/ports.js';
import type { CloudSession } from '../../domain/cloudSession.js';
import { SHARED_POOL } from '../../domain/runnerLease.js';
import type { RecordSealing } from '../../domain/sessionRecord.js';
import { createCloudSessionStore } from './cloudSessions.js';
import { createConversationRecordStore } from './conversationRecords.js';
import { openTestDatabase } from './database.test-helpers.js';
import type { Database } from './database.js';
import { createRunnerLeaseStore } from './runnerLeases.js';
import { cloudSessions, conversationRecordBatches, conversationRecords } from './tables.js';

let db: Database;
let close: () => Promise<void>;
let sessions: CloudSessionStore;
let records: ConversationRecordStore;
let leases: RunnerLeaseStore;

const session = (id: string, workspaceId: string): CloudSession => ({
  id,
  workspaceId,
  personId: 'person-1',
  repository: 'sprocket/catalog-portal',
  harness: 'claude',
  status: 'running',
  title: null,
  hostUrl: null,
  error: null,
  errorCode: null,
  runnerId: 'runner-1',
  createdAt: 1000,
  endedAt: null,
  origin: null,
  agentRun: null,
});

/** A moment, in whole seconds since the epoch. */
const T = 1_800_000_000;
const SETTINGS = {
  leaseSeconds: 90,
  maxSessionsPerWorkspace: 5,
  startWaitSeconds: 600,
  sweepFrom: 0,
};

/** The session's start, queued and claimed by `runnerId`: its lease is held at 1. */
async function leased(sessionId: string, workspaceId: string, runnerId: string): Promise<void> {
  await leases.queue({
    workspaceId,
    sessionId,
    pool: SHARED_POOL,
    harness: 'claude',
    queuedAt: T,
    agentRun: null,
    relay: null,
  });
  const claimed = await leases.claim(sessionId, runnerId, 0, T, SETTINGS);
  if (claimed.kind !== 'claimed') throw new Error(`${sessionId} was not claimed: ${claimed.kind}`);
}

beforeEach(async () => {
  ({ db, close } = await openTestDatabase());
  sessions = createCloudSessionStore(db);
  records = createConversationRecordStore(db);
  leases = createRunnerLeaseStore(db);
  await sessions.insert(session('s-1', 'acme'));
});
afterEach(async () => {
  await close();
});

const head = conversationRecordHead({ threadId: 's-1', startedAt: '2026-11-28T10:00:00.000Z' });
const batch = (
  sequence: number,
  events: unknown[] = [{ n: sequence }],
  appDocuments: unknown[] = [],
): RecordBatch => ({
  type: 'record.batch',
  sessionId: 's-1',
  sequence,
  part: sequence === 0 ? { head, events, appDocuments } : { events, appDocuments },
});
const copy = (held: number) => ({ held, bytes: held * 100, sealed: false });
/** What a batch adds to where the copy stands, by the protocol's rule. */
const countsOf = (kept: RecordBatch) => {
  const { events, appDocuments } = pointAfter(EMPTY_RECORD_COPY_POINT, kept);
  return { events, appDocuments };
};
/** Keeps `kept` as the socket does, with no lease. */
const keep = (kept: RecordBatch, from: ConversationRecordCopy, to: ConversationRecordCopy) =>
  records.keepBatch('acme', kept, from, to, countsOf(kept), null);
const sealing: RecordSealing = {
  sealedBy: 'runner',
  refusal: null,
  outcome: {
    kind: 'record',
    record: {
      ...head,
      events: [{ n: 0 }],
      appDocuments: [],
      endedAt: '2026-11-28T10:15:00.000Z',
      cutOff: null,
    },
    droppedAppDocuments: [],
    documentContents: [],
  },
};

describe('the conversation record store', () => {
  it('keeps a batch only on the copy it was judged against: a compare-and-set', async () => {
    expect(await keep(batch(0), EMPTY_CONVERSATION_RECORD_COPY, copy(1))).toBe('kept');
    // A second first batch, judged against no copy, finds one made meanwhile.
    expect(await keep(batch(0), EMPTY_CONVERSATION_RECORD_COPY, copy(1))).toBe('moved');
    expect(await keep(batch(1), copy(1), copy(2))).toBe('kept');
    // Judged against the copy before batch 1.
    expect(await keep(batch(1), copy(1), copy(2))).toBe('moved');
    expect(await records.copyOf('s-1')).toEqual({
      workspaceId: 'acme',
      sessionId: 's-1',
      copy: copy(2),
    });
    expect(await records.batchAt('s-1', 1)).toEqual(batch(1));
    expect(await records.batchAt('s-1', 2)).toBeNull();
    expect(await records.partsOf('s-1')).toEqual([batch(0).part, batch(1).part]);
  });

  it('seals only the copy it was judged against, and drops its batches with it', async () => {
    await keep(batch(0), EMPTY_CONVERSATION_RECORD_COPY, copy(1));
    await keep(batch(1), copy(1), copy(2));
    const held = { workspaceId: 'acme', sessionId: 's-1', copy: copy(1) };
    expect(await records.seal(held, { ...copy(2), sealed: true }, sealing, null)).toBe('moved');
    expect(await records.recordOf('acme', 's-1')).toEqual({ state: 'copying' });

    const now = { ...held, copy: copy(2) };
    expect(await records.seal(now, { held: 3, bytes: 200, sealed: true }, sealing, null)).toBe(
      'sealed',
    );
    expect(await records.seal(now, { held: 3, bytes: 200, sealed: true }, sealing, null)).toBe(
      'moved',
    );
    expect(await records.copyOf('s-1')).toMatchObject({ copy: { held: 3, sealed: true } });
    expect(await db.select().from(conversationRecordBatches)).toEqual([]);
    // Its facts and how many messages it holds, apart from the record, which is the very text the
    // seal wrote.
    expect(await records.recordOf('acme', 's-1')).toEqual({
      state: 'sealed',
      sealedBy: 'runner',
      refusal: null,
      droppedAppDocuments: [],
      held: 3,
    });
    expect(await records.recordTextOf('acme', 's-1')).toBe(
      JSON.stringify(sealing.outcome.kind === 'record' ? sealing.outcome.record : null),
    );
  });

  it("reads a record only in its session's workspace, and its text only once it is sealed", async () => {
    await keep(batch(0), EMPTY_CONVERSATION_RECORD_COPY, copy(1));
    expect(await records.recordOf('acme', 's-1')).toEqual({ state: 'copying' });
    expect(await records.recordTextOf('acme', 's-1')).toBeNull();
    expect(await records.recordOf('globex', 's-1')).toEqual({ state: 'none' });
    expect(await records.recordOf('acme', 's-2')).toEqual({ state: 'none' });
    const held = { workspaceId: 'acme', sessionId: 's-1', copy: copy(1) };
    await records.seal(held, { ...copy(1), sealed: true }, sealing, null);
    expect(await records.recordTextOf('acme', 's-1')).not.toBeNull();
    expect(await records.recordTextOf('globex', 's-1')).toBeNull();
  });

  it('keeps where the copy stands with each batch it keeps, and moves no count for one it does not', async () => {
    expect(await records.pointOf('s-1')).toEqual(EMPTY_RECORD_COPY_POINT);
    const first = batch(0, [{ n: 0 }, { n: 1 }]);
    const document = { attachmentId: 'a-1', sha256: 'a'.repeat(64), bytes: 10 };
    const second = batch(1, [{ n: 2 }], [document]);
    expect(await keep(first, EMPTY_CONVERSATION_RECORD_COPY, copy(1))).toBe('kept');
    expect(await keep(second, copy(1), copy(2))).toBe('kept');
    expect(await records.pointOf('s-1')).toEqual({
      held: 2,
      bytes: 200,
      events: 3,
      appDocuments: 1,
    });
    // The protocol's own rule comes to the same counts.
    expect(await records.pointOf('s-1')).toMatchObject({
      events: pointAfter(pointAfter(EMPTY_RECORD_COPY_POINT, first), second).events,
      appDocuments: pointAfter(pointAfter(EMPTY_RECORD_COPY_POINT, first), second).appDocuments,
    });
    // Judged against a copy that moved: nothing kept, no count moved.
    expect(await keep(batch(2, [{ n: 3 }, { n: 4 }]), copy(1), copy(3))).toBe('moved');
    expect(await keep(batch(0, [{ n: 9 }]), EMPTY_CONVERSATION_RECORD_COPY, copy(1))).toBe('moved');
    expect(await records.pointOf('s-1')).toEqual({
      held: 2,
      bytes: 200,
      events: 3,
      appDocuments: 1,
    });
  });

  it('reads no point for a sealed copy, and an empty one before the first batch', async () => {
    expect(await records.pointOf('s-1')).toEqual(EMPTY_RECORD_COPY_POINT);
    expect(await records.pointOf('s-unknown')).toEqual(EMPTY_RECORD_COPY_POINT);
    await keep(batch(0), EMPTY_CONVERSATION_RECORD_COPY, copy(1));
    const held = { workspaceId: 'acme', sessionId: 's-1', copy: copy(1) };
    await records.seal(held, { ...copy(2), sealed: true }, sealing, null);
    expect(await records.pointOf('s-1')).toBeNull();
  });

  it('keeps a batch or a seal under a lease only while the lease is held at that number', async () => {
    await leased('s-1', 'acme', 'runner-old');
    expect(
      await records.keepBatch(
        'acme',
        batch(0),
        EMPTY_CONVERSATION_RECORD_COPY,
        copy(1),
        countsOf(batch(0)),
        1,
      ),
    ).toBe('kept');
    const before = await records.pointOf('s-1');

    // Its runner went away: the lease is offered for takeover at 2, and no runner holds it.
    expect(await leases.offerTakeover('s-1', 1, T + 90)).toBe(true);
    const keepUnder = (lease: number) =>
      records.keepBatch('acme', batch(1), copy(1), copy(2), countsOf(batch(1)), lease);
    const held = { workspaceId: 'acme', sessionId: 's-1', copy: copy(1) };
    const sealUnder = (lease: number) =>
      records.seal(held, { ...copy(2), sealed: true }, sealing, lease);
    expect(await keepUnder(1)).toBe('lease-lost');
    expect(await keepUnder(2)).toBe('lease-lost');
    expect(await sealUnder(1)).toBe('lease-lost');
    expect(await sealUnder(2)).toBe('lease-lost');

    // Another runner takes it over at 3: the old number keeps nothing still, the new one does.
    const taken = await leases.claim('s-1', 'runner-new', 2, T + 60, SETTINGS);
    expect(taken).toMatchObject({ kind: 'claimed', lease: { number: 3 } });
    expect(await keepUnder(1)).toBe('lease-lost');
    expect(await sealUnder(1)).toBe('lease-lost');
    // A number no lease can hold is lost too, never a query Postgres refuses.
    expect(await keepUnder(2 ** 31)).toBe('lease-lost');
    expect(await sealUnder(-1)).toBe('lease-lost');
    expect(await records.copyOf('s-1')).toEqual({ ...held, copy: copy(1) });
    expect(await records.pointOf('s-1')).toEqual(before);
    expect(await records.partsOf('s-1')).toEqual([batch(0).part]);

    expect(await keepUnder(3)).toBe('kept');
    expect(await records.pointOf('s-1')).toEqual({
      held: 2,
      bytes: 200,
      events: 2,
      appDocuments: 0,
    });
    const now = { ...held, copy: copy(2) };
    expect(await records.seal(now, { ...copy(3), sealed: true }, sealing, 1)).toBe('lease-lost');
    expect(await records.seal(now, { ...copy(3), sealed: true }, sealing, 3)).toBe('sealed');
    expect(await records.pointOf('s-1')).toBeNull();
  });

  it('checks no lease for a write with none, as the socket makes it', async () => {
    await leased('s-1', 'acme', 'runner-old');
    await leases.offerTakeover('s-1', 1, T + 90);
    expect(await keep(batch(0), EMPTY_CONVERSATION_RECORD_COPY, copy(1))).toBe('kept');
    const held = { workspaceId: 'acme', sessionId: 's-1', copy: copy(1) };
    expect(await records.seal(held, { ...copy(2), sealed: true }, sealing, null)).toBe('sealed');
  });

  it('lists every unsealed copy whose session has no lease, in every workspace', async () => {
    await sessions.insert(session('s-2', 'globex'));
    await sessions.insert(session('s-3', 'acme'));
    await sessions.insert(session('s-4', 'acme'));
    const first = (sessionId: string, workspaceId: string) =>
      records.keepBatch(
        workspaceId,
        { ...batch(0), sessionId },
        EMPTY_CONVERSATION_RECORD_COPY,
        copy(1),
        countsOf(batch(0)),
        null,
      );
    for (const [id, workspace] of [
      ['s-1', 'acme'],
      ['s-2', 'globex'],
      ['s-3', 'acme'],
      ['s-4', 'acme'],
    ] as const) {
      expect(await first(id, workspace)).toBe('kept');
    }
    // s-3 is leased; s-4 is sealed.
    await leased('s-3', 'acme', 'runner-a');
    await records.seal(
      { workspaceId: 'acme', sessionId: 's-4', copy: copy(1) },
      { ...copy(2), sealed: true },
      sealing,
      null,
    );
    expect(await records.listUnleasedUnsealed()).toEqual([
      { workspaceId: 'acme', sessionId: 's-1', copy: copy(1) },
      { workspaceId: 'globex', sessionId: 's-2', copy: copy(1) },
    ]);
  });

  it('lists the unsealed copies of one runner, in its workspace', async () => {
    await keep(batch(0), EMPTY_CONVERSATION_RECORD_COPY, copy(1));
    expect(await records.listUnsealed({ workspaceId: 'acme', runnerId: 'runner-1' })).toEqual([
      { workspaceId: 'acme', sessionId: 's-1', copy: copy(1) },
    ]);
    expect(await records.listUnsealed({ workspaceId: 'acme', runnerId: 'runner-2' })).toEqual([]);
    expect(await records.listUnsealed({ workspaceId: 'globex', runnerId: 'runner-1' })).toEqual([]);
  });

  it('goes with its session', async () => {
    await keep(batch(0), EMPTY_CONVERSATION_RECORD_COPY, copy(1));
    await db.delete(cloudSessions).where(eq(cloudSessions.id, 's-1'));
    expect(await db.select().from(conversationRecords)).toEqual([]);
    expect(await db.select().from(conversationRecordBatches)).toEqual([]);
  });

  it('refuses a row the rules do not allow, as a backstop', async () => {
    await expect(
      db.insert(conversationRecords).values({
        workspaceId: 'acme',
        sessionId: 's-1',
        held: 1,
        bytes: 10,
        sealed: true,
        sealedBy: null,
      }),
    ).rejects.toThrow();
    await expect(
      db.insert(conversationRecords).values({
        workspaceId: 'acme',
        sessionId: 's-1',
        held: 1,
        bytes: 10,
        sealed: true,
        sealedBy: 'runner',
        refusal: 'a runner refuses nothing',
        unreadable: 'no head',
      }),
    ).rejects.toThrow();
  });
});
