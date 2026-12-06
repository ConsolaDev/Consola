import { createHash } from 'node:crypto';
import {
  CONVERSATION_RECORD_APP_DOCUMENTS_KEPT_MAX,
  CONVERSATION_RECORD_BATCH_MAX_BYTES,
  CONVERSATION_RECORD_MAX_BYTES,
  conversationRecordBatchBytes,
  conversationRecordHead,
  EMPTY_CONVERSATION_RECORD_COPY,
  EMPTY_RECORD_COPY_POINT,
  pointAfter,
  readCellMessage,
  readRunnerMessage,
} from '@consola/runner-protocol';
import type { RecordBatch, RecordSeal, RunnerHello } from '@consola/runner-protocol';
import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createCloudSessionStore } from '../adapters/persistence/cloudSessions.js';
import { createConversationRecordStore } from '../adapters/persistence/conversationRecords.js';
import { answeredRecord } from '../adapters/persistence/conversationRecords.test-helpers.js';
import { openTestDatabase } from '../adapters/persistence/database.test-helpers.js';
import type { Database } from '../adapters/persistence/database.js';
import { createRunnerLeaseStore } from '../adapters/persistence/runnerLeases.js';
import {
  cloudSessions,
  conversationRecordAppDocumentContents,
  conversationRecordAppDocuments,
  conversationRecords,
} from '../adapters/persistence/tables.js';
import type { CloudSession, CloudSessionStatus } from '../domain/cloudSession.js';
import { SHARED_POOL } from '../domain/runnerLease.js';
import type { CloudSessionStore, ConversationRecordStore, RecordCopyPorts } from './ports.js';
import { gatewayAppDocument } from './gateway.js';
import { callerAs, fakeMembership } from './membership.test-helpers.js';
import {
  getSessionRecord,
  NOT_THE_RUNNERS_SESSION,
  receiveRecordMessage,
  sealUnclaimedRecords,
  socketWriter,
} from './sessionRecords.js';
import type { RecordWriter } from './sessionRecords.js';

let db: Database;
let close: () => Promise<void>;
let sessions: CloudSessionStore;
let records: ConversationRecordStore;
let lines: string[];
let ports: RecordCopyPorts;

const RUNNER = { workspaceId: 'acme', runnerId: 'runner-1' };
/** What runner-1's socket writes as. */
const SOCKET = socketWriter(RUNNER);
/** 2026-11-28T10:20:00Z, in seconds. */
const NOW = 1_795_861_200;

beforeEach(async () => {
  ({ db, close } = await openTestDatabase());
  sessions = createCloudSessionStore(db);
  records = createConversationRecordStore(db);
  lines = [];
  ports = {
    sessions,
    records,
    clock: { nowSeconds: () => NOW },
    report: (line) => lines.push(line),
    sha256: (bytes) => createHash('sha256').update(bytes).digest('hex'),
  };
});
afterEach(async () => {
  await close();
});

/** What the gateway's route reads a document with, for person-1, a member of acme. */
function seeing() {
  const membership = fakeMembership();
  membership.put('acme', 'person-1', 'member');
  return { records, sessions, membership };
}

async function holds(id: string, status: CloudSessionStatus, over: Partial<CloudSession> = {}) {
  await sessions.insert({
    id,
    workspaceId: 'acme',
    personId: 'person-1',
    repository: 'sprocket/catalog-portal',
    harness: 'claude',
    status,
    title: null,
    hostUrl: null,
    error: null,
    errorCode: null,
    runnerId: 'runner-1',
    createdAt: NOW - 1200,
    endedAt: status === 'stopped' || status === 'failed' ? NOW - 300 : null,
    origin: null,
    agentRun: null,
    ...over,
  });
}

const head = (threadId: string) =>
  conversationRecordHead({ threadId, startedAt: '2026-11-28T10:00:00.000Z' });

/** A batch as the runner sends it, read back as the cell reads it. */
function batch(
  sessionId: string,
  sequence: number,
  events: unknown[] = [{ n: sequence }],
  appDocuments: unknown[] = [],
): RecordBatch {
  const part =
    sequence === 0 ? { head: head(sessionId), events, appDocuments } : { events, appDocuments };
  const read = readRunnerMessage(
    JSON.parse(JSON.stringify({ type: 'record.batch', sessionId, sequence, part })),
  );
  if (!read.ok || read.value.type !== 'record.batch') throw new Error('not a batch');
  return read.value;
}

function seal(
  sessionId: string,
  sequence: number,
  cutOff: null | 'copy-fell-behind' = null,
): RecordSeal {
  return {
    type: 'record.seal',
    sessionId,
    sequence,
    end: { endedAt: '2026-11-28T10:15:00.000Z', cutOff },
  };
}

/** The session's record, in Acme, as the route answers it. */
const answered = (id: string) => answeredRecord(records, 'acme', id);

const receive = (message: RecordBatch | RecordSeal) => receiveRecordMessage(ports, SOCKET, message);

const hello = (over: Partial<RunnerHello> = {}): RunnerHello => ({
  type: 'hello',
  runnerId: 'runner-1',
  repositories: ['sprocket/catalog-portal'],
  harnesses: ['claude'],
  runningSessionIds: [],
  endedSessions: [],
  ...over,
});

describe('receiveRecordMessage', () => {
  it('keeps each batch with its copy, acknowledges it, and puts the record together at the seal', async () => {
    await holds('s-1', 'running');
    expect(await receive(batch('s-1', 0))).toEqual({
      type: 'record.ack',
      sessionId: 's-1',
      sequence: 0,
    });
    expect(await receive(batch('s-1', 1))).toEqual({
      type: 'record.ack',
      sessionId: 's-1',
      sequence: 1,
    });
    expect(await records.copyOf('s-1')).toEqual({
      workspaceId: 'acme',
      sessionId: 's-1',
      copy: {
        held: 2,
        bytes:
          conversationRecordBatchBytes(batch('s-1', 0)) +
          conversationRecordBatchBytes(batch('s-1', 1)),
        sealed: false,
      },
    });
    expect(await receive(seal('s-1', 2, 'copy-fell-behind'))).toEqual({
      type: 'record.ack',
      sessionId: 's-1',
      sequence: 2,
    });
    expect(await answered('s-1')).toEqual({
      state: 'sealed',
      sealedBy: 'runner',
      refusal: null,
      record: {
        ...head('s-1'),
        events: [{ n: 0 }, { n: 1 }],
        appDocuments: [],
        endedAt: '2026-11-28T10:15:00.000Z',
        cutOff: 'copy-fell-behind',
      },
      droppedAppDocuments: [],
    });
    // The batches go once the record is put together.
    expect(await records.partsOf('s-1')).toEqual([]);
    expect(lines).toEqual([]);
  });

  it('answers a repeat with the ack of the last held, and a gap with a resend from the next', async () => {
    await holds('s-1', 'running');
    await receive(batch('s-1', 0));
    await receive(batch('s-1', 1));
    const ackOfLast = { type: 'record.ack', sessionId: 's-1', sequence: 1 };
    expect(await receive(batch('s-1', 0))).toEqual(ackOfLast);
    expect(await receive(batch('s-1', 1))).toEqual(ackOfLast);
    expect(await receive(batch('s-1', 4))).toEqual({
      type: 'record.resend',
      sessionId: 's-1',
      sequence: 2,
    });
    expect(await receive(seal('s-1', 5))).toEqual({
      type: 'record.resend',
      sessionId: 's-1',
      sequence: 2,
    });
    expect((await records.copyOf('s-1'))?.copy).toMatchObject({ held: 2, sealed: false });
  });

  it("refuses a message for a session that is not the runner's own, and touches no copy", async () => {
    await holds('s-other-runner', 'running', { runnerId: 'runner-2' });
    await holds('s-other-workspace', 'running', { workspaceId: 'globex' });
    for (const id of ['s-other-runner', 's-other-workspace', 's-unknown']) {
      expect(await receive(batch(id, 0))).toEqual({
        type: 'record.refused',
        sessionId: id,
        sequence: 0,
        reason: NOT_THE_RUNNERS_SESSION,
      });
      expect(await records.copyOf(id)).toBeNull();
    }
    // The answers read as a runner reads them.
    expect(readCellMessage(await receive(batch('s-unknown', 0))).ok).toBe(true);
  });

  it('keeps an ended session’s record: a session ends before its record is sealed', async () => {
    await holds('s-1', 'stopped');
    expect(await receive(batch('s-1', 0))).toMatchObject({ type: 'record.ack' });
    expect(await receive(seal('s-1', 1))).toMatchObject({ type: 'record.ack' });
    expect(await answered('s-1')).toMatchObject({ state: 'sealed' });
  });

  it('refuses a repeat with other content, and seals what it holds at once, unfinished, with the reason', async () => {
    await holds('s-1', 'stopped');
    await receive(batch('s-1', 0));
    await receive(batch('s-1', 1));
    const refused = await receive(batch('s-1', 1, [{ n: 'other' }]));
    expect(refused).toMatchObject({ type: 'record.refused', sessionId: 's-1', sequence: 1 });
    expect(await answered('s-1')).toEqual({
      state: 'sealed',
      sealedBy: 'consola',
      refusal: expect.stringMatching(/`part`/),
      record: expect.objectContaining({
        events: [{ n: 0 }, { n: 1 }],
        // When the session ended, since it has.
        endedAt: '2026-11-28T10:15:00.000Z',
        cutOff: 'unfinished',
      }),
      droppedAppDocuments: [],
    });
    expect(lines.join('\n')).toMatch(/refused session s-1's record at 1/);

    // What was still in flight is judged against the sealed copy: acked below its last, refused
    // past it, and never sealed again.
    expect(await receive(batch('s-1', 0))).toEqual({
      type: 'record.ack',
      sessionId: 's-1',
      sequence: 1,
    });
    expect(await receive(seal('s-1', 2))).toMatchObject({ type: 'record.refused', sequence: 2 });
    expect(await answered('s-1')).toMatchObject({ sealedBy: 'consola' });
  });

  it('refuses a batch past the size cap, with the reason, and seals what it holds too-large', async () => {
    await holds('s-1', 'running');
    await receive(batch('s-1', 0));
    // The copy has taken all but a little of the cap.
    await db
      .update(conversationRecords)
      .set({ bytes: CONVERSATION_RECORD_MAX_BYTES - 50 })
      .where(eq(conversationRecords.sessionId, 's-1'));
    const refused = await receive(batch('s-1', 1));
    expect(refused).toEqual({
      type: 'record.refused',
      sessionId: 's-1',
      sequence: 1,
      reason: `\`part\` takes the record past its size cap (${CONVERSATION_RECORD_MAX_BYTES} bytes)`,
    });
    expect(await answered('s-1')).toMatchObject({
      state: 'sealed',
      sealedBy: 'consola',
      refusal: expect.stringMatching(/size cap/),
      // The session still runs: the record ends when it was cut off.
      record: { events: [{ n: 0 }], endedAt: '2026-11-28T10:20:00.000Z', cutOff: 'too-large' },
    });
  });

  it(`holds the cap for real: ${CONVERSATION_RECORD_MAX_BYTES} bytes of batches, and not one more`, {
    timeout: 180_000,
  }, async () => {
    await holds('s-1', 'running');
    // Batches as large as a frame allows, a whole number of them filling the cap.
    const room = (sequence: number) => {
      const bare = conversationRecordBatchBytes(batch('s-1', sequence, ['']));
      return CONVERSATION_RECORD_BATCH_MAX_BYTES - bare;
    };
    const full = (sequence: number) => batch('s-1', sequence, ['x'.repeat(room(sequence))]);
    expect(conversationRecordBatchBytes(full(0))).toBe(CONVERSATION_RECORD_BATCH_MAX_BYTES);
    const batches = CONVERSATION_RECORD_MAX_BYTES / CONVERSATION_RECORD_BATCH_MAX_BYTES;
    for (let sequence = 0; sequence < batches; sequence += 1) {
      expect(await receive(full(sequence))).toMatchObject({ type: 'record.ack', sequence });
    }
    expect((await records.copyOf('s-1'))?.copy.bytes).toBe(CONVERSATION_RECORD_MAX_BYTES);
    expect(await receive(batch('s-1', batches, [1]))).toMatchObject({
      type: 'record.refused',
      sequence: batches,
      reason: expect.stringMatching(/size cap/),
    });
    const sealed = await answered('s-1');
    if (sealed.state !== 'sealed') throw new Error(`the record is ${sealed.state}`);
    expect(sealed.record).toMatchObject({ cutOff: 'too-large' });
    expect(sealed.record?.events).toHaveLength(batches);
  });

  it('keeps nothing and answers nothing when the copy moved between its read and its write', async () => {
    await holds('s-1', 'running');
    await receive(batch('s-1', 0));
    await receive(batch('s-1', 1));
    // A copy read before batch 1 was kept: batch 1 looks like the next, and its write finds the
    // copy moved on.
    const stale = {
      ...ports,
      records: {
        ...records,
        copyOf: async () => ({
          workspaceId: 'acme',
          sessionId: 's-1',
          copy: { held: 1, bytes: 1, sealed: false },
        }),
      },
    };
    expect(await receiveRecordMessage(stale, SOCKET, batch('s-1', 1))).toBeNull();
    expect(await receiveRecordMessage(stale, SOCKET, seal('s-1', 1))).toBeNull();
    expect((await records.copyOf('s-1'))?.copy).toMatchObject({ held: 2, sealed: false });
    expect(await records.partsOf('s-1')).toHaveLength(2);
  });

  it('seals a record whose parts cannot be put together as unreadable, and refuses its seal', async () => {
    await holds('s-1', 'running');
    // A first part with no head, which the batch reader would refuse: kept by hand.
    const headless = { ...batch('s-1', 0), part: { events: [], appDocuments: [] } };
    await records.keepBatch(
      'acme',
      headless,
      EMPTY_CONVERSATION_RECORD_COPY,
      { held: 1, bytes: 10, sealed: false },
      { events: 0, appDocuments: 0 },
      null,
    );
    expect(await receive(seal('s-1', 1))).toEqual({
      type: 'record.refused',
      sessionId: 's-1',
      sequence: 1,
      reason: "the record's parts could not be put together: `parts[0]` has no `head`",
    });
    expect(await answered('s-1')).toEqual({
      state: 'unreadable',
      reason: '`parts[0]` has no `head`',
    });
    expect(lines.join('\n')).toMatch(/could not put session s-1's record together/);
  });

  it('leaves out the app documents the record cannot keep, names them, and logs no contents', async () => {
    await holds('s-1', 'running');
    const kept = { attachmentId: 'a-1', sha256: 'a'.repeat(64), bytes: 10 };
    const spoilt = { attachmentId: 'a-2', sha256: 'not-a-digest-the-agent-wrote', bytes: 10 };
    await receive(batch('s-1', 0, [], [kept, spoilt, { ...kept }]));
    await receive(seal('s-1', 1));
    // None came with its bytes (`a record's MCP app documents`, below, keeps one that did).
    expect(await answered('s-1')).toMatchObject({
      state: 'sealed',
      record: { appDocuments: [] },
      droppedAppDocuments: [
        { index: 0, reason: '`appDocuments[0]` has no bytes beside the record' },
        { index: 1, reason: expect.stringMatching(/sha256/) },
        { index: 2, reason: expect.any(String) },
      ],
    });
    expect(lines.join('\n')).toMatch(/left 3 app document\(s\) out of session s-1's record/);
    expect(lines.join('\n')).not.toContain('not-a-digest-the-agent-wrote');
  });

  it('keeps a NUL an event can hold, and a lone surrogate, as text', async () => {
    await holds('s-1', 'running');
    const events = [{ title: 'NUL \u0000 in a title', lone: '\ud800' }];
    await receive(batch('s-1', 0, events));
    await receive(seal('s-1', 1));
    const sealed = await answered('s-1');
    if (sealed.state !== 'sealed') throw new Error(`the record is ${sealed.state}`);
    expect(sealed.record?.events).toEqual(events);
  });
});

describe('receiveRecordMessage under a lease', () => {
  const SETTINGS = {
    leaseSeconds: 90,
    maxSessionsPerWorkspace: 5,
    startWaitSeconds: 600,
    sweepFrom: 0,
  };
  /** A pool runner's writer: the session its call's path names, at the lease it holds. */
  const under = (lease: number): RecordWriter => ({
    holds: (session) => session.id === 's-1',
    lease,
  });
  const ack = (sequence: number) => ({ type: 'record.ack', sessionId: 's-1', sequence });

  /** s-1, queued in the shared pool and claimed by runner-old: its lease is held at 1. */
  async function leased() {
    await holds('s-1', 'running', { runnerId: null });
    const leases = createRunnerLeaseStore(db);
    await leases.queue({
      workspaceId: 'acme',
      sessionId: 's-1',
      pool: SHARED_POOL,
      harness: 'claude',
      queuedAt: NOW - 1200,
      agentRun: null,
      relay: null,
    });
    const claimed = await leases.claim('s-1', 'runner-old', 0, NOW - 1200, SETTINGS);
    expect(claimed).toMatchObject({ kind: 'claimed', lease: { number: 1 } });
    return leases;
  }

  it("keeps nothing from a runner whose lease was taken over, and keeps the new holder's batch at the same number", async () => {
    const leases = await leased();
    for (const sequence of [0, 1, 2]) {
      expect(await receiveRecordMessage(ports, under(1), batch('s-1', sequence))).toEqual(
        ack(sequence),
      );
    }
    const point = [0, 1, 2].reduce(
      (at, sequence) => pointAfter(at, batch('s-1', sequence)),
      EMPTY_RECORD_COPY_POINT,
    );
    expect(await records.pointOf('s-1')).toEqual(point);

    // Its runner went away: offered for takeover, and nothing it sends lands meanwhile.
    expect(await leases.offerTakeover('s-1', 1, NOW - 1200 + 90)).toBe(true);
    expect(await receiveRecordMessage(ports, under(1), batch('s-1', 3))).toBe('lease-lost');
    const taken = await leases.claim('s-1', 'runner-new', 2, NOW, SETTINGS);
    // The new runner is told where the copy stands, and prints from there.
    expect(taken).toMatchObject({ kind: 'claimed', lease: { number: 3 }, copy: point });

    // The old runner, cut off but still alive: its batch and its seal keep nothing.
    expect(await receiveRecordMessage(ports, under(1), batch('s-1', 3))).toBe('lease-lost');
    expect(await receiveRecordMessage(ports, under(1), seal('s-1', 3))).toBe('lease-lost');
    expect(await records.pointOf('s-1')).toEqual(point);
    expect(await records.partsOf('s-1')).toHaveLength(3);

    // The new holder's batch at the same number is kept, and its seal.
    expect(await receiveRecordMessage(ports, under(3), batch('s-1', 3))).toEqual(ack(3));
    expect(await records.pointOf('s-1')).toEqual(pointAfter(point, batch('s-1', 3)));
    expect(await receiveRecordMessage(ports, under(3), seal('s-1', 4))).toEqual(ack(4));
    expect(await answered('s-1')).toMatchObject({
      state: 'sealed',
      sealedBy: 'runner',
      record: { events: [{ n: 0 }, { n: 1 }, { n: 2 }, { n: 3 }] },
    });
  });

  it('seals nothing for a refusal under a lease that was lost', async () => {
    const leases = await leased();
    await receiveRecordMessage(ports, under(1), batch('s-1', 0));
    await receiveRecordMessage(ports, under(1), batch('s-1', 1));
    await leases.offerTakeover('s-1', 1, NOW - 1200 + 90);
    // A repeat with other content is refused, and would seal what the copy holds at once.
    expect(await receiveRecordMessage(ports, under(1), batch('s-1', 1, [{ n: 'other' }]))).toBe(
      'lease-lost',
    );
    expect(await answered('s-1')).toEqual({ state: 'copying' });
    expect(await records.partsOf('s-1')).toHaveLength(2);
  });

  it('refuses a message for a session its writer does not hold, under a lease too', async () => {
    await leased();
    const elsewhere: RecordWriter = { holds: () => false, lease: 1 };
    expect(await receiveRecordMessage(ports, elsewhere, batch('s-1', 0))).toEqual({
      type: 'record.refused',
      sessionId: 's-1',
      sequence: 0,
      reason: NOT_THE_RUNNERS_SESSION,
    });
    expect(await records.copyOf('s-1')).toBeNull();
  });
});

describe("a record's MCP app documents", () => {
  const sha256 = (text: string) => createHash('sha256').update(text, 'utf8').digest('hex');
  // HTML holds what a text column cannot: the app keeps a document as bytes.
  const HTML = '<!doctype html><p>Sprocket\u0000’s catalog</p>';
  const entry = (attachmentId: string, text = HTML, over: Record<string, unknown> = {}) => ({
    attachmentId,
    sha256: sha256(text),
    bytes: Buffer.byteLength(text, 'utf8'),
    csp: { connectDomains: ['https://catalog-portal.sprocket.test'] },
    ...over,
  });
  const chunks = (text: string, size = 10) =>
    Array.from({ length: Math.ceil(text.length / size) }, (_, index) => ({
      sha256: sha256(text),
      index,
      text: text.slice(index * size, (index + 1) * size),
    }));
  /** A batch whose part carries chunks too, read back as the cell reads it. */
  const withChunks = (sequence: number, appDocuments: unknown[], appDocumentChunks: unknown[]) => {
    const part = {
      ...(sequence === 0 ? { head: head('s-1') } : {}),
      events: [{ n: sequence }],
      appDocuments,
      appDocumentChunks,
    };
    const read = readRunnerMessage(
      JSON.parse(JSON.stringify({ type: 'record.batch', sessionId: 's-1', sequence, part })),
    );
    if (!read.ok || read.value.type !== 'record.batch') throw new Error('not a batch');
    return read.value;
  };

  it('keeps each document whose bytes came whole and as its entry says, beside the record, for the gateway', async () => {
    await holds('s-1', 'stopped');
    const kept = entry('s-1-html-1');
    const twin = entry('s-1-html-2');
    const wrong = entry('s-1-html-3', '<p>scrubbed</p>');
    const missing = entry('s-1-html-4', '<p>never sent</p>');
    const all = chunks(HTML);
    // Chunks across batches; the twin names the same bytes; the wrong one's bytes changed on the way.
    await receive(withChunks(0, [kept], all.slice(0, 2)));
    await receive(
      withChunks(
        1,
        [twin, wrong, missing],
        [
          ...all.slice(2),
          ...chunks('<p>REDACTED</p>').map((chunk) => ({ ...chunk, sha256: wrong.sha256 })),
        ],
      ),
    );
    expect(await receive(seal('s-1', 2))).toEqual({
      type: 'record.ack',
      sessionId: 's-1',
      sequence: 2,
    });
    const answer = await answered('s-1');
    expect(answer).toMatchObject({
      state: 'sealed',
      record: { appDocuments: [kept, twin], cutOff: null },
      droppedAppDocuments: [
        {
          index: 2,
          reason: '`appDocuments[2]` has bytes beside the record whose digest is not `sha256`',
        },
        { index: 3, reason: '`appDocuments[3]` has no bytes beside the record' },
      ],
    });
    // The record names the documents, never holds them.
    expect(JSON.stringify(answer)).not.toContain('catalog</p>');
    for (const id of ['s-1-html-1', 's-1-html-2']) {
      expect(await gatewayAppDocument(seeing(), 's-1', id, 'person-1')).toEqual({
        kind: 'ok',
        document: { ...entry(id), text: HTML },
      });
    }
    for (const id of ['s-1-html-3', 's-1-html-4', 's-1-html-9']) {
      expect(await gatewayAppDocument(seeing(), 's-1', id, 'person-1')).toEqual({
        kind: 'not_found',
      });
    }
    expect(await gatewayAppDocument(seeing(), 's-2', 's-1-html-1', 'person-1')).toEqual({
      kind: 'not_found',
    });
    expect(lines).toEqual([
      expect.stringContaining("The cell left 2 app document(s) out of session s-1's record"),
    ]);
  });

  /** How many rows of entries and of bytes the app keeps for `sessionId`'s record. */
  const rowsOf = async (sessionId: string) => ({
    entries: (
      await db
        .select({ id: conversationRecordAppDocuments.attachmentId })
        .from(conversationRecordAppDocuments)
        .where(eq(conversationRecordAppDocuments.sessionId, sessionId))
    ).length,
    contents: (
      await db
        .select({ sha256: conversationRecordAppDocumentContents.sha256 })
        .from(conversationRecordAppDocumentContents)
        .where(eq(conversationRecordAppDocumentContents.sessionId, sessionId))
    ).length,
  });

  it("keeps an app's many calls as entries of its bytes, which it keeps once", async () => {
    // t3 saves a fresh document under a new id on every call of an app's tool: twins are normal.
    await holds('s-1', 'stopped');
    const calls = Array.from({ length: 200 }, (_, index) => entry(`s-1-html-${index}`));
    await receive(withChunks(0, calls.slice(0, 100), chunks(HTML)));
    await receive(withChunks(1, calls.slice(100), []));
    await receive(seal('s-1', 2));
    const answer = await answered('s-1');
    expect(answer).toMatchObject({ state: 'sealed', droppedAppDocuments: [] });
    expect(answer.state === 'sealed' && answer.record?.appDocuments).toHaveLength(200);
    expect(await rowsOf('s-1')).toEqual({ entries: 200, contents: 1 });
    for (const id of ['s-1-html-0', 's-1-html-199']) {
      expect(await gatewayAppDocument(seeing(), 's-1', id, 'person-1')).toEqual({
        kind: 'ok',
        document: { ...entry(id), text: HTML },
      });
    }
    expect(lines).toEqual([]);
  });

  it('seals a record whose agent printed far more entries than a record keeps, and names the rest', async () => {
    // Past Postgres's 65,535 bind parameters, had each entry been a row of the one statement.
    await holds('s-1', 'stopped');
    const count = 12_000;
    const perBatch = 3000;
    for (let sequence = 0; sequence * perBatch < count; sequence += 1) {
      const entries = Array.from({ length: perBatch }, (_, index) =>
        entry(`s-1-html-${sequence * perBatch + index}`, HTML, { csp: undefined }),
      );
      const answer = await receive(
        withChunks(sequence, entries, sequence === 0 ? chunks(HTML) : []),
      );
      expect(answer).toMatchObject({ type: 'record.ack' });
    }
    expect(await receive(seal('s-1', count / perBatch))).toMatchObject({ type: 'record.ack' });
    const answer = await answered('s-1');
    if (answer.state !== 'sealed') throw new Error(`not sealed: ${answer.state}`);
    expect(answer.record?.cutOff).toBeNull();
    expect(answer.record?.appDocuments).toHaveLength(CONVERSATION_RECORD_APP_DOCUMENTS_KEPT_MAX);
    expect(answer.droppedAppDocuments).toHaveLength(
      count - CONVERSATION_RECORD_APP_DOCUMENTS_KEPT_MAX,
    );
    expect(answer.droppedAppDocuments[0]).toEqual({
      index: CONVERSATION_RECORD_APP_DOCUMENTS_KEPT_MAX,
      reason: `\`appDocuments[${CONVERSATION_RECORD_APP_DOCUMENTS_KEPT_MAX}]\` is past the ${CONVERSATION_RECORD_APP_DOCUMENTS_KEPT_MAX} app documents a record keeps`,
    });
    expect(await rowsOf('s-1')).toEqual({
      entries: CONVERSATION_RECORD_APP_DOCUMENTS_KEPT_MAX,
      contents: 1,
    });
    // Its report names a few and counts the rest, however many there are.
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain(
      `and ${count - CONVERSATION_RECORD_APP_DOCUMENTS_KEPT_MAX - 10} more`,
    );
    expect(lines[0]?.length).toBeLessThan(2000);
  });

  it("keeps a document that starts with a byte order mark, and one at a chunk's cut, through the hash check", async () => {
    // t3 keeps a document's leading BOM (`injectMcpAppCsp`); a decoder that drops it spoils the hash.
    await holds('s-1', 'stopped');
    const marked = '\uFEFF<!doctype html><p>Sprocket</p>\uFEFF<p>catalog</p>';
    const cut = marked.indexOf('\uFEFF', 1);
    const pieces = [marked.slice(0, cut), marked.slice(cut)].map((text, index) => ({
      sha256: sha256(marked),
      index,
      text,
    }));
    await receive(withChunks(0, [entry('s-1-html-1', marked)], pieces));
    await receive(seal('s-1', 1));
    expect(await answered('s-1')).toMatchObject({ state: 'sealed', droppedAppDocuments: [] });
    const served = await gatewayAppDocument(seeing(), 's-1', 's-1-html-1', 'person-1');
    expect(served).toEqual({
      kind: 'ok',
      document: { ...entry('s-1-html-1', marked), text: marked },
    });
    expect(served.kind === 'ok' && served.document.text.startsWith('\uFEFF')).toBe(true);
  });

  it('seals a record whose entries name ids no text column keeps exactly, and names them', async () => {
    // Postgres refuses U+0000 and keeps a lone surrogate as U+FFFD, so two would clash: had any
    // reached the seal's write, it would fail on every resend and hello, and never seal.
    await holds('s-1', 'stopped');
    const odd = ['s-1-html-\u0000', 's-1-html-\ud800', 's-1-html-\udbff'];
    await receive(
      withChunks(0, [...odd.map((id) => entry(id)), entry('s-1-html-😀')], chunks(HTML)),
    );
    expect(await receive(seal('s-1', 1))).toEqual({
      type: 'record.ack',
      sessionId: 's-1',
      sequence: 1,
    });
    const answer = await answered('s-1');
    expect(answer).toMatchObject({
      state: 'sealed',
      record: { appDocuments: [entry('s-1-html-😀')], cutOff: null },
      droppedAppDocuments: [0, 1, 2].map((index) => ({
        index,
        reason: `\`appDocuments[${index}].attachmentId\` is not an attachment's id`,
      })),
    });
    expect(await rowsOf('s-1')).toEqual({ entries: 1, contents: 1 });
    // Nor does the route take such an id to the store: none is kept.
    for (const id of [...odd, 'h'.repeat(257)]) {
      expect(await gatewayAppDocument(seeing(), 's-1', id, 'person-1')).toEqual({
        kind: 'not_found',
      });
      expect(
        await gatewayAppDocument(seeing(), `s-1${id.slice(-1)}`, 's-1-html-😀', 'person-1'),
      ).toEqual({
        kind: 'not_found',
      });
    }
  });

  it('keeps a policy-less document with no policy, and the documents go with the session', async () => {
    await holds('s-1', 'stopped');
    const plain = entry('s-1-html-1', HTML, { csp: undefined });
    await receive(withChunks(0, [JSON.parse(JSON.stringify(plain))], chunks(HTML)));
    await receive(seal('s-1', 1));
    const served = await gatewayAppDocument(seeing(), 's-1', 's-1-html-1', 'person-1');
    expect(served).toEqual({
      kind: 'ok',
      document: {
        attachmentId: 's-1-html-1',
        sha256: sha256(HTML),
        bytes: plain.bytes,
        text: HTML,
      },
    });
    await db.delete(cloudSessions).where(eq(cloudSessions.id, 's-1'));
    expect(await gatewayAppDocument(seeing(), 's-1', 's-1-html-1', 'person-1')).toEqual({
      kind: 'not_found',
    });
    expect(await rowsOf('s-1')).toEqual({ entries: 0, contents: 0 });
  });

  it('says a document is kept, and serves it, only once the record that keeps it is sealed', async () => {
    await holds('s-1', 'stopped');
    await receive(withChunks(0, [entry('s-1-html-1')], chunks(HTML)));
    expect(await records.hasAppDocument('acme', 's-1', 's-1-html-1')).toBe(false);
    // Rows no seal wrote, beside a record still being copied, hand out no address either.
    await db.insert(conversationRecordAppDocumentContents).values({
      workspaceId: 'acme',
      sessionId: 's-1',
      sha256: sha256(HTML),
      bytes: Buffer.byteLength(HTML, 'utf8'),
      content: Buffer.from(HTML, 'utf8'),
    });
    await db.insert(conversationRecordAppDocuments).values({
      workspaceId: 'acme',
      sessionId: 's-1',
      attachmentId: 's-1-html-0',
      sha256: sha256(HTML),
      csp: null,
    });
    expect(await records.hasAppDocument('acme', 's-1', 's-1-html-0')).toBe(false);
    expect(await gatewayAppDocument(seeing(), 's-1', 's-1-html-0', 'person-1')).toEqual({
      kind: 'not_found',
    });
    await db.delete(conversationRecordAppDocuments);
    await db.delete(conversationRecordAppDocumentContents);
    await receive(seal('s-1', 1));
    expect(await records.hasAppDocument('acme', 's-1', 's-1-html-1')).toBe(true);
    expect(await records.hasAppDocument('acme', 's-1', 's-1-html-2')).toBe(false);
    expect(await records.hasAppDocument('globex', 's-1', 's-1-html-1')).toBe(false);
  });

  it('serves the gateway a document only for a person who still sees the session, read live', async () => {
    await holds('s-1', 'stopped');
    await receive(withChunks(0, [entry('s-1-html-1')], chunks(HTML)));
    await receive(seal('s-1', 1));
    const ports = seeing();
    expect(await gatewayAppDocument(ports, 's-1', 's-1-html-1', 'person-1')).toMatchObject({
      kind: 'ok',
    });
    // Another member of the workspace: the session is person-1's own.
    ports.membership.put('acme', 'person-2', 'owner');
    expect(await gatewayAppDocument(ports, 's-1', 's-1-html-1', 'person-2')).toEqual({
      kind: 'not_found',
    });
    // Someone who never was a member, and person-1 once removed: a grant outlives no removal.
    expect(await gatewayAppDocument(ports, 's-1', 's-1-html-1', 'person-3')).toEqual({
      kind: 'not_found',
    });
    ports.membership.remove('acme', 'person-1');
    ports.membership.put('globex', 'person-1', 'owner');
    expect(await gatewayAppDocument(ports, 's-1', 's-1-html-1', 'person-1')).toEqual({
      kind: 'not_found',
    });
  });
});

describe('sealUnclaimedRecords', () => {
  it("seals, unfinished, the runner's records its hello lists in neither list, and only those", async () => {
    for (const id of ['running', 'copying', 'lost', 'sealed']) await holds(id, 'running');
    await holds('ended', 'stopped');
    await holds('another-runner', 'running', { runnerId: 'runner-2' });
    for (const id of ['running', 'copying', 'lost', 'sealed', 'ended']) {
      await receive(batch(id, 0));
    }
    await receive(seal('sealed', 1));
    await receiveRecordMessage(
      ports,
      socketWriter({ workspaceId: 'acme', runnerId: 'runner-2' }),
      batch('another-runner', 0),
    );

    await sealUnclaimedRecords(
      ports,
      RUNNER,
      hello({ runningSessionIds: ['running'], copyingSessionIds: ['copying'] }),
    );

    const state = async (id: string) => answered(id);
    expect(await state('running')).toEqual({ state: 'copying' });
    expect(await state('copying')).toEqual({ state: 'copying' });
    expect(await state('another-runner')).toEqual({ state: 'copying' });
    expect(await state('sealed')).toMatchObject({ state: 'sealed', sealedBy: 'runner' });
    expect(await state('lost')).toMatchObject({
      state: 'sealed',
      sealedBy: 'consola',
      refusal: null,
      // Still running as far as the app knows: it ends now.
      record: { cutOff: 'unfinished', endedAt: '2026-11-28T10:20:00.000Z' },
    });
    expect(await state('ended')).toMatchObject({
      sealedBy: 'consola',
      // When the session ended.
      record: { cutOff: 'unfinished', endedAt: '2026-11-28T10:15:00.000Z' },
    });

    // The runner's seal, still in flight for one of them, is refused: the record is sealed.
    expect(await receive(seal('lost', 1))).toMatchObject({ type: 'record.refused' });
  });

  it('leaves a record it cannot seal now for the next hello, and seals the others', async () => {
    await holds('s-1', 'running');
    await holds('s-2', 'running');
    await receive(batch('s-1', 0));
    await receive(batch('s-2', 0));
    const failing = {
      ...ports,
      records: {
        ...records,
        seal: async (...args: Parameters<ConversationRecordStore['seal']>) => {
          if (args[0].sessionId === 's-1') throw new Error('the database did not answer');
          return records.seal(...args);
        },
      },
    };
    await sealUnclaimedRecords(failing, RUNNER, hello());
    expect(await answered('s-1')).toEqual({ state: 'copying' });
    expect(await answered('s-2')).toMatchObject({ sealedBy: 'consola' });
    expect(lines.join('\n')).toMatch(/could not seal session s-1's record/);

    await sealUnclaimedRecords(ports, RUNNER, hello());
    expect(await answered('s-1')).toMatchObject({ sealedBy: 'consola' });
  });

  it('seals everything of an older runner, which names no copyingSessionIds', async () => {
    await holds('s-1', 'running');
    await receive(batch('s-1', 0));
    await sealUnclaimedRecords(ports, RUNNER, hello());
    expect(await answered('s-1')).toMatchObject({ sealedBy: 'consola' });
  });
});

describe('getSessionRecord', () => {
  it('is the record of a session the caller sees, and not_found for any other', async () => {
    await holds('s-1', 'running');
    await receive(batch('s-1', 0));
    const own = callerAs('person-1', 'member');
    const other = callerAs('person-2', 'owner');
    expect(await getSessionRecord({ sessions, records }, own, 's-1')).toEqual({
      kind: 'ok',
      record: { state: 'copying' },
    });
    expect(await getSessionRecord({ sessions, records }, other, 's-1')).toEqual({
      kind: 'not_found',
    });
    expect(await getSessionRecord({ sessions, records }, own, 's-unknown')).toEqual({
      kind: 'not_found',
    });
  });
});
