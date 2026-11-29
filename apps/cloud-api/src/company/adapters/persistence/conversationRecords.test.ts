import { conversationRecordHead, EMPTY_CONVERSATION_RECORD_COPY } from '@consola/runner-protocol';
import type { RecordBatch } from '@consola/runner-protocol';
import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { CloudSessionStore, ConversationRecordStore } from '../../application/ports.js';
import type { RecordSealing } from '../../domain/sessionRecord.js';
import { createCloudSessionStore } from './cloudSessions.js';
import { createConversationRecordStore } from './conversationRecords.js';
import { openTestDatabase } from './database.test-helpers.js';
import type { Database } from './database.js';
import { cloudSessions, conversationRecordBatches, conversationRecords } from './tables.js';

let db: Database;
let close: () => Promise<void>;
let sessions: CloudSessionStore;
let records: ConversationRecordStore;

beforeEach(async () => {
  ({ db, close } = await openTestDatabase());
  sessions = createCloudSessionStore(db);
  records = createConversationRecordStore(db);
  await sessions.insert({
    id: 's-1',
    workspaceId: 'acme',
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
});
afterEach(async () => {
  await close();
});

const head = conversationRecordHead({ threadId: 's-1', startedAt: '2026-11-28T10:00:00.000Z' });
const batch = (sequence: number, events: unknown[] = [{ n: sequence }]): RecordBatch => ({
  type: 'record.batch',
  sessionId: 's-1',
  sequence,
  part: sequence === 0 ? { head, events, appDocuments: [] } : { events, appDocuments: [] },
});
const copy = (held: number) => ({ held, bytes: held * 100, sealed: false });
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
    expect(await records.keepBatch('acme', batch(0), EMPTY_CONVERSATION_RECORD_COPY, copy(1))).toBe(
      true,
    );
    // A second first batch, judged against no copy, finds one made meanwhile.
    expect(await records.keepBatch('acme', batch(0), EMPTY_CONVERSATION_RECORD_COPY, copy(1))).toBe(
      false,
    );
    expect(await records.keepBatch('acme', batch(1), copy(1), copy(2))).toBe(true);
    // Judged against the copy before batch 1.
    expect(await records.keepBatch('acme', batch(1), copy(1), copy(2))).toBe(false);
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
    await records.keepBatch('acme', batch(0), EMPTY_CONVERSATION_RECORD_COPY, copy(1));
    await records.keepBatch('acme', batch(1), copy(1), copy(2));
    const held = { workspaceId: 'acme', sessionId: 's-1', copy: copy(1) };
    expect(await records.seal(held, { ...copy(2), sealed: true }, sealing)).toBe(false);
    expect(await records.recordOf('acme', 's-1')).toEqual({ state: 'copying' });

    const now = { ...held, copy: copy(2) };
    expect(await records.seal(now, { held: 3, bytes: 200, sealed: true }, sealing)).toBe(true);
    expect(await records.seal(now, { held: 3, bytes: 200, sealed: true }, sealing)).toBe(false);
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
    await records.keepBatch('acme', batch(0), EMPTY_CONVERSATION_RECORD_COPY, copy(1));
    expect(await records.recordOf('acme', 's-1')).toEqual({ state: 'copying' });
    expect(await records.recordTextOf('acme', 's-1')).toBeNull();
    expect(await records.recordOf('globex', 's-1')).toEqual({ state: 'none' });
    expect(await records.recordOf('acme', 's-2')).toEqual({ state: 'none' });
    const held = { workspaceId: 'acme', sessionId: 's-1', copy: copy(1) };
    await records.seal(held, { ...copy(1), sealed: true }, sealing);
    expect(await records.recordTextOf('acme', 's-1')).not.toBeNull();
    expect(await records.recordTextOf('globex', 's-1')).toBeNull();
  });

  it('lists the unsealed copies of one runner, in its workspace', async () => {
    await records.keepBatch('acme', batch(0), EMPTY_CONVERSATION_RECORD_COPY, copy(1));
    expect(await records.listUnsealed({ workspaceId: 'acme', runnerId: 'runner-1' })).toEqual([
      { workspaceId: 'acme', sessionId: 's-1', copy: copy(1) },
    ]);
    expect(await records.listUnsealed({ workspaceId: 'acme', runnerId: 'runner-2' })).toEqual([]);
    expect(await records.listUnsealed({ workspaceId: 'globex', runnerId: 'runner-1' })).toEqual([]);
  });

  it('goes with its session', async () => {
    await records.keepBatch('acme', batch(0), EMPTY_CONVERSATION_RECORD_COPY, copy(1));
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
