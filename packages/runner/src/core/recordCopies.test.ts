import {
  CONVERSATION_RECORD_RESENDS_MAX,
  CONVERSATION_RECORD_RUNNER_HOLDS_MAX_BYTES,
  conversationRecordBatchBytes,
  conversationRecordHead,
  EMPTY_CONVERSATION_RECORD_COPY,
  EMPTY_RECORD_COPY_POINT,
  gatherAppDocumentTexts,
  judgeConversationRecordMessage,
  readRunnerMessage,
  sealConversationRecordParts,
} from '@consola/runner-protocol';
import type {
  ConversationRecordAppDocument,
  ConversationRecordCopy,
  RecordAck,
  RecordAnswer,
  RecordBatch,
  RecordCopyPoint,
  RecordRefusal,
  RecordResend,
  RecordSeal,
} from '@consola/runner-protocol';
import { describe, expect, it } from 'vite-plus/test';
import {
  isRecordLine,
  RECORD_COPY_LIMITS,
  RECORD_RETRY_FIRST_MS,
  RECORD_RETRY_MAX_MS,
  RecordCopies,
  recordLineProblem,
} from './recordCopies.ts';
import type { RecordCopyLimits, RecordLine } from './recordCopies.ts';
import { makeSessionSecrets } from './sessionSecrets.ts';

const SESSION = 'session-sprocket-1';
const OTHER = 'session-sprocket-2';
const STARTED_AT = '2026-11-29T10:00:00.000Z';
const ENDED_AT = '2026-11-29T10:30:00.000Z';
/** When a copy broke: its seal's end, sent at once. */
const BROKEN_AT = '2026-11-29T10:20:00.000Z';
const WAIT = RECORD_COPY_LIMITS.batchWaitMs;

const headLine = (threadId = SESSION): RecordLine => ({
  type: 'record-head',
  head: conversationRecordHead({ threadId, startedAt: STARTED_AT }),
});
const eventLine = (event: unknown): RecordLine => ({ type: 'record-event', event });
const DOCUMENT: ConversationRecordAppDocument = {
  attachmentId: 'attachment-sprocket-1',
  sha256: 'a'.repeat(64),
  bytes: 120,
};
const documentLine = (document = DOCUMENT): RecordLine => ({
  type: 'record-app-document',
  document,
});
const chunkLine = (index: number, text: string, sha256 = DOCUMENT.sha256): RecordLine => ({
  type: 'record-app-document-chunk',
  chunk: { sha256, index, text },
});
const doneLine = (
  copy: 'whole' | 'fell-behind' | 'too-large',
  events: number,
  appDocuments = 0,
): RecordLine => ({ type: 'record-done', copy, events, appDocuments });

/** A stored event, opaque to the runner: what the host's thread keeps. */
const event = (n: number, text = `message ${n}`) => ({ sequence: n, type: 'thread.message', text });

type Message = RecordBatch | RecordSeal;

/** One message's JSON, read back as the cell reads it: it must read. */
const read = (text: string): Message => {
  const message = readRunnerMessage(JSON.parse(text));
  if (!message.ok) throw new Error(`the runner sent a message the cell refuses: ${message.reason}`);
  if (message.value.type !== 'record.batch' && message.value.type !== 'record.seal') {
    throw new Error(`not a record's message: ${message.value.type}`);
  }
  return message.value;
};

const ack = (sequence: number, sessionId = SESSION): RecordAck => ({
  type: 'record.ack',
  sessionId,
  sequence,
});
const resend = (sequence: number, sessionId = SESSION): RecordResend => ({
  type: 'record.resend',
  sessionId,
  sequence,
});
const refused = (sequence: number): RecordRefusal => ({
  type: 'record.refused',
  sessionId: SESSION,
  sequence,
  reason: '`part` takes the record past its size cap (33554432 bytes)',
});

/**
 * Sends `sessionId`'s copy as its sender would, one message at a time, each acknowledged as it
 * goes, until nothing is left to send: the messages, in the order they went.
 */
const sendAll = (copies: RecordCopies, sessionId = SESSION): Message[] => {
  const sent: Message[] = [];
  for (let next = copies.next(sessionId); next !== null; next = copies.next(sessionId)) {
    sent.push(read(next.text));
    copies.answered(sessionId, ack(next.sequence, sessionId));
  }
  return sent;
};

/** What a test's runner holds and sends: copies with `limits`, scrubbing `secrets`. */
const copiesWith = (
  limits: Partial<RecordCopyLimits> = {},
  secrets: readonly string[] = [],
): RecordCopies => new RecordCopies({ limits, secrets });

/**
 * The cell's side, as cloud-api keeps it: the protocol's judge over the copy it holds, keeping
 * each message it is told to, answering as the step says. `failNext` keeps nothing of the next
 * message and answers it 503, as a store that failed does.
 */
class Cell {
  copy: ConversationRecordCopy = EMPTY_CONVERSATION_RECORD_COPY;
  readonly kept: Message[] = [];
  failNext = false;

  /** The answer to one message, or null for a 503. */
  receive(message: Message): RecordAnswer | null {
    if (this.failNext) {
      this.failNext = false;
      return null;
    }
    const held =
      !this.copy.sealed && message.sequence < this.copy.held
        ? (this.kept[message.sequence] ?? null)
        : null;
    const step = judgeConversationRecordMessage(this.copy, message, held);
    if (step.kind === 'keep') {
      this.kept.push(message);
      this.copy = step.copy;
    }
    if (step.kind === 'refuse') this.copy = step.copy;
    return step.answer;
  }

  record() {
    const [seal] = this.kept.filter((message) => message.type === 'record.seal');
    if (seal?.type !== 'record.seal') throw new Error('the cell holds no seal');
    const parts = this.kept.flatMap((message) =>
      message.type === 'record.batch' ? [message.part] : [],
    );
    const sealed = sealConversationRecordParts({ parts, end: seal.end });
    if (!sealed.ok) throw new Error(sealed.reason);
    return sealed.value.record;
  }
}

/** Sends `sessionId`'s copy to `cell` as its sender would, until nothing is left to send. */
const deliver = (copies: RecordCopies, cell: Cell, sessionId = SESSION) => {
  for (let next = copies.next(sessionId); next !== null; next = copies.next(sessionId)) {
    const answer = cell.receive(read(next.text));
    if (answer === null) copies.failed(sessionId);
    else copies.answered(sessionId, answer);
  }
};

describe('isRecordLine', () => {
  it("names the record's lines and no other", () => {
    expect(isRecordLine(headLine())).toBe(true);
    expect(isRecordLine(eventLine(1))).toBe(true);
    expect(isRecordLine(documentLine())).toBe(true);
    expect(isRecordLine(chunkLine(0, '<p>'))).toBe(true);
    expect(isRecordLine(doneLine('whole', 0))).toBe(true);
    expect(isRecordLine({ type: 'title', title: 'Sprocket' })).toBe(false);
    expect(isRecordLine({ type: 'ready', port: 4100 })).toBe(false);
  });
});

describe('recordLineProblem', () => {
  it("says why a line that starts a record line is not one, naming no field's contents", () => {
    expect(recordLineProblem(JSON.stringify({ type: 'record-event', event: event(1) }))).toBe(null);
    expect(recordLineProblem('{"type":"record-event","event":{"text":"sk-ant-')).toBe(
      'it is not JSON',
    );
    const missing = recordLineProblem(JSON.stringify({ type: 'record-done', copy: 'whole' }));
    expect(missing).toEqual(expect.any(String));
    expect(missing).not.toBe(null);
    expect(recordLineProblem(JSON.stringify({ type: 'record-later', secret: 'sk-ant-0123' }))).toBe(
      '`type` is not a host line',
    );
  });
});

describe('RecordCopies', () => {
  it("batches a session's record lines in order, the head in batch 0 alone, and the cell seals it whole", () => {
    const copies = copiesWith();
    const cell = new Cell();
    for (const line of [headLine(), eventLine(event(1)), eventLine(event(2)), documentLine()]) {
      expect(copies.take(SESSION, line, 0).log).toEqual([]);
    }
    // Nothing goes before the first line waited.
    copies.tick(WAIT - 1);
    expect(copies.next(SESSION)).toBe(null);
    copies.tick(WAIT);
    const first = copies.next(SESSION);
    expect(first === null ? null : read(first.text)).toEqual({
      type: 'record.batch',
      sessionId: SESSION,
      sequence: 0,
      part: {
        head: conversationRecordHead({ threadId: SESSION, startedAt: STARTED_AT }),
        events: [event(1), event(2)],
        appDocuments: [DOCUMENT],
      },
    });
    deliver(copies, cell);
    copies.take(SESSION, eventLine(event(3)), WAIT + 1);
    copies.take(SESSION, doneLine('whole', 3, 1), WAIT + 2);
    copies.end(SESSION, ENDED_AT, WAIT + 3);
    deliver(copies, cell);
    expect(cell.kept.slice(1)).toEqual([
      {
        type: 'record.batch',
        sessionId: SESSION,
        sequence: 1,
        part: { events: [event(3)], appDocuments: [] },
      },
      {
        type: 'record.seal',
        sessionId: SESSION,
        sequence: 2,
        end: { endedAt: ENDED_AT, cutOff: null },
      },
    ]);
    // The seal acknowledged, the copy is done.
    expect(copies.holds(SESSION)).toBe(false);
    expect(copies.done(SESSION)).toBe('sealed');
    expect(copies.heldBytes).toBe(0);
    expect(cell.record()).toEqual({
      format: 'consola.conversation-record',
      version: 1,
      threadId: SESSION,
      startedAt: STARTED_AT,
      events: [event(1), event(2), event(3)],
      appDocuments: [DOCUMENT],
      endedAt: ENDED_AT,
      cutOff: null,
    });
  });

  it('lets a copy go without a word to the cell once its session is let go, freeing what it held', () => {
    const copies = copiesWith();
    copies.take(SESSION, headLine(), 0);
    copies.take(SESSION, eventLine(event(1)), 0);
    copies.tick(WAIT);
    copies.take(OTHER, headLine(OTHER), WAIT);
    expect(copies.next(SESSION)).not.toBe(null);
    const step = copies.abandon(SESSION);
    expect(step.log).toEqual([
      `session ${SESSION}: its record's copy is dropped: its session was let go to another runner`,
    ]);
    expect(copies.holds(SESSION)).toBe(false);
    expect(copies.done(SESSION)).toBe('dropped');
    // Nothing more of it is sent, its answer and its end included, and letting it go again says
    // nothing.
    expect(copies.next(SESSION)).toBe(null);
    expect(copies.answered(SESSION, ack(0))).toEqual({ log: [] });
    expect(copies.take(SESSION, eventLine(event(2)), WAIT + 2).log).toEqual([]);
    expect(copies.end(SESSION, ENDED_AT, WAIT + 3).log).toEqual([]);
    expect(copies.next(SESSION)).toBe(null);
    expect(copies.abandon(SESSION)).toEqual({ log: [] });
    copies.tick(WAIT * 3);
    expect(sendAll(copies, OTHER).map((message) => message.sessionId)).toEqual([OTHER]);
    expect(copies.heldBytes).toBe(0);
  });

  it('lets go a copy dropped while its session ran, once that session is let go', () => {
    const copies = copiesWith();
    copies.take(SESSION, headLine(), 0);
    copies.tick(WAIT);
    copies.next(SESSION);
    copies.answered(SESSION, refused(0));
    expect(copies.holds(SESSION)).toBe(true);
    expect(copies.done(SESSION)).toBe('dropped');
    expect(copies.abandon(SESSION).log).toEqual([]);
    expect(copies.holds(SESSION)).toBe(false);
    expect(copies.done(SESSION)).toBe('dropped');
  });

  it.each<[string, RecordLine | null, string | null]>([
    ['whole, with the counts it took', doneLine('whole', 2), null],
    ['unfinished, with no word from the host (a crash, the lifetime)', null, 'unfinished'],
    [
      'copy-fell-behind, when the host printed more than it took',
      doneLine('whole', 3),
      'copy-fell-behind',
    ],
    ['copy-fell-behind, as the host said', doneLine('fell-behind', 2), 'copy-fell-behind'],
    ['too-large, as the host said', doneLine('too-large', 2), 'too-large'],
  ])('seals the record %s', (_what, done, cutOff) => {
    const copies = copiesWith();
    copies.take(SESSION, headLine(), 0);
    copies.take(SESSION, eventLine(event(1)), 0);
    copies.take(SESSION, eventLine(event(2)), 0);
    if (done !== null) copies.take(SESSION, done, 0);
    copies.end(SESSION, ENDED_AT, 1);
    const [, seal] = sendAll(copies);
    expect(seal).toEqual({
      type: 'record.seal',
      sessionId: SESSION,
      sequence: 1,
      end: { endedAt: ENDED_AT, cutOff },
    });
  });

  it('copies nothing for a session that printed no head', () => {
    const copies = copiesWith();
    expect(copies.take(SESSION, eventLine(event(1)), 0)).toEqual({ log: [] });
    copies.take(SESSION, doneLine('whole', 1), 0);
    expect(copies.done(SESSION)).toBe('none');
    copies.tick(WAIT);
    copies.end(SESSION, ENDED_AT, WAIT);
    expect(copies.next(SESSION)).toBe(null);
    expect(copies.holds(SESSION)).toBe(false);
    expect(copies.done(SESSION)).toBe('none');
  });

  it("leaves out what comes after the host's last word and a second head, which the seal then says", () => {
    const copies = copiesWith();
    copies.take(SESSION, headLine(), 0);
    copies.take(SESSION, eventLine(event(1)), 0);
    const second = copies.take(SESSION, headLine(), 0);
    expect(second.log).toEqual([`session ${SESSION}: a second record head, left out`]);
    copies.take(SESSION, doneLine('whole', 2), 0);
    // After the host's last word: the agent's, or a host gone wrong.
    copies.take(SESSION, eventLine(event(2)), 0);
    copies.end(SESSION, ENDED_AT, 1);
    const [batch, seal] = sendAll(copies);
    expect(batch).toMatchObject({ sequence: 0, part: { events: [event(1)] } });
    expect(seal).toMatchObject({ end: { cutOff: 'copy-fell-behind' } });
  });

  it('starts another batch when the next event would not fit beside the pending ones, every batch within its limit', () => {
    const batchMaxBytes = 1000;
    const copies = copiesWith({ batchMaxBytes });
    copies.take(SESSION, headLine(), 0);
    for (let n = 1; n <= 12; n += 1) {
      copies.take(SESSION, eventLine(event(n, 'x'.repeat(200))), 0);
    }
    copies.take(SESSION, doneLine('whole', 12), 0);
    copies.end(SESSION, ENDED_AT, 1);
    const sent = sendAll(copies);
    const batches = sent.filter((message) => message.type === 'record.batch');
    expect(batches.length).toBeGreaterThan(3);
    for (const batch of batches) {
      expect(conversationRecordBatchBytes(batch)).toBeLessThanOrEqual(batchMaxBytes);
    }
    // Each but the last as full as it could be: the next event did not fit beside it.
    for (const batch of batches.slice(0, -1)) {
      expect(conversationRecordBatchBytes(batch)).toBeGreaterThan(batchMaxBytes - 260);
    }
    expect(sent.map((message) => message.sequence)).toEqual(sent.map((_, index) => index));
    expect(batches.flatMap((batch) => batch.part.events)).toEqual(
      Array.from({ length: 12 }, (_, index) => event(index + 1, 'x'.repeat(200))),
    );
    expect(sent.at(-1)).toMatchObject({ type: 'record.seal', end: { cutOff: null } });
  });

  it('cuts the copy at an event that fits in no batch: what came before goes, nothing after, and the seal says too-large', () => {
    const copies = copiesWith({ batchMaxBytes: 1000 });
    copies.take(SESSION, headLine(), 0);
    copies.take(SESSION, eventLine(event(1)), 0);
    const cut = copies.take(SESSION, eventLine(event(2, 'x'.repeat(2000))), 0);
    // The pending batch is built first, then nothing more is taken.
    expect(cut.log.join('\n')).toContain(`session ${SESSION}:`);
    expect(cut.log.join('\n')).toContain('too-large');
    expect(sendAll(copies).map((message) => message.sequence)).toEqual([0]);
    copies.take(SESSION, eventLine(event(3)), 0);
    copies.take(SESSION, doneLine('whole', 3), 0);
    copies.end(SESSION, ENDED_AT, 1);
    expect(sendAll(copies)).toEqual([
      {
        type: 'record.seal',
        sessionId: SESSION,
        sequence: 1,
        end: { endedAt: ENDED_AT, cutOff: 'too-large' },
      },
    ]);
  });

  it('measures an event as it writes it again, never as the line printed it', () => {
    // `1e20` is four bytes in the line and comes back 21 bytes long.
    const line = `[${Array.from({ length: 60 }, () => '1e20').join(',')}]`;
    const grown = JSON.parse(line) as unknown;
    expect(line.length).toBeLessThan(400);
    expect(JSON.stringify(grown).length).toBeGreaterThan(1200);
    const copies = copiesWith({ batchMaxBytes: 1000 });
    copies.take(SESSION, headLine(), 0);
    copies.take(SESSION, eventLine(grown), 0);
    copies.end(SESSION, ENDED_AT, 1);
    const sent = sendAll(copies);
    expect(sent.map((message) => message.type)).toEqual(['record.batch', 'record.seal']);
    expect(sent[0]).toMatchObject({ part: { events: [] } });
    expect(sent[1]).toMatchObject({ end: { cutOff: 'too-large' } });
  });

  it("cuts the copy before a batch would take the record past its cap, as the cell's judge counts it", () => {
    const recordMaxBytes = 2500;
    const copies = copiesWith({ batchMaxBytes: 1000, recordMaxBytes });
    const cell = new Cell();
    copies.take(SESSION, headLine(), 0);
    for (let n = 1; n <= 20; n += 1) {
      copies.take(SESSION, eventLine(event(n, 'y'.repeat(150))), 0);
      deliver(copies, cell);
    }
    copies.end(SESSION, ENDED_AT, 1);
    deliver(copies, cell);
    const batches = cell.kept.filter((message) => message.type === 'record.batch');
    const total = batches.reduce((bytes, batch) => bytes + conversationRecordBatchBytes(batch), 0);
    expect(total).toBeLessThanOrEqual(recordMaxBytes);
    expect(cell.kept.at(-1)).toMatchObject({ type: 'record.seal', end: { cutOff: 'too-large' } });
    // The cell kept every message: nothing it was sent went past the cap.
    expect(cell.copy).toMatchObject({ held: cell.kept.length, sealed: true });
    expect(cell.record().cutOff).toBe('too-large');
    expect(copies.done(SESSION)).toBe('sealed');
  });

  it("ends the copy when its own reader refuses a batch, as one whose head names another session's thread: nothing goes, and it is logged", () => {
    const copies = copiesWith();
    copies.take(SESSION, headLine(OTHER), 0);
    copies.take(SESSION, eventLine(event(1)), 0);
    expect(copies.done(SESSION)).toBe('copying');
    const step = copies.tick(WAIT);
    expect(copies.next(SESSION)).toBe(null);
    expect(step.log).toEqual([
      expect.stringMatching(
        new RegExp(
          `^session ${SESSION}: its record's copy is dropped: its record\\.batch 0 is not one the cell reads \\(.*threadId`,
        ),
      ),
    ]);
    expect(copies.done(SESSION)).toBe('dropped');
    // Its later lines start nothing, its end seals nothing, and then it is forgotten.
    copies.take(SESSION, headLine(), WAIT);
    copies.take(SESSION, eventLine(event(2)), WAIT);
    copies.end(SESSION, ENDED_AT, WAIT);
    expect(copies.next(SESSION)).toBe(null);
    expect(copies.holds(SESSION)).toBe(false);
    expect(copies.done(SESSION)).toBe('dropped');
  });

  it("keeps each session's lines to its own record", () => {
    const copies = copiesWith();
    copies.take(SESSION, headLine(SESSION), 0);
    copies.take(OTHER, headLine(SESSION), 0);
    copies.take(SESSION, eventLine(event(1)), 0);
    copies.take(OTHER, eventLine(event(9)), 0);
    copies.tick(WAIT);
    // The other session's lines named this session's thread: its own copy ended, and this
    // session's record holds only its own lines.
    expect(copies.next(OTHER)).toBe(null);
    expect(sendAll(copies)).toEqual([
      expect.objectContaining({
        sessionId: SESSION,
        part: expect.objectContaining({ events: [event(1)] }),
      }),
    ]);
    expect(copies.done(SESSION)).toBe('copying');
    expect(copies.done(OTHER)).toBe('dropped');
  });

  it('copies on through a store that failed: the same message goes again, and the cell keeps the whole record', () => {
    const copies = copiesWith();
    const cell = new Cell();
    copies.take(SESSION, headLine(), 0);
    copies.tick(WAIT);
    deliver(copies, cell);
    copies.take(SESSION, eventLine(event(1)), WAIT);
    copies.tick(2 * WAIT);
    // Batch 1 is lost to a store that failed, and goes again.
    cell.failNext = true;
    deliver(copies, cell);
    copies.take(SESSION, eventLine(event(2)), 2 * WAIT);
    copies.take(SESSION, doneLine('whole', 2), 3 * WAIT);
    copies.end(SESSION, ENDED_AT, 3 * WAIT);
    deliver(copies, cell);
    expect(copies.done(SESSION)).toBe('sealed');
    expect(cell.record()).toMatchObject({ events: [event(1), event(2)], cutOff: null });
  });

  it('drops its oldest copies past what the runner may hold, each logged, and keeps the rest', () => {
    expect(RECORD_COPY_LIMITS.holdsMaxBytes).toBe(CONVERSATION_RECORD_RUNNER_HOLDS_MAX_BYTES);
    expect(CONVERSATION_RECORD_RUNNER_HOLDS_MAX_BYTES).toBe(256 * 1024 * 1024);
    const copies = copiesWith({ holdsMaxBytes: 2500 });
    const big = (n: number) => eventLine(event(n, 'z'.repeat(1000)));
    // Nothing is acknowledged, so everything is held.
    copies.take(SESSION, headLine(SESSION), 0);
    copies.take(SESSION, big(1), 0);
    copies.tick(WAIT);
    copies.take(OTHER, headLine(OTHER), WAIT + 10);
    copies.take(OTHER, big(1), WAIT + 10);
    expect(copies.heldBytes).toBeLessThanOrEqual(2500);
    const over = copies.take(OTHER, big(2), WAIT + 11);
    expect(over.log).toEqual([
      `session ${SESSION}: its record's copy is dropped: the runner holds more of its records than it may (2500 bytes), and this copy is its oldest`,
    ]);
    expect(copies.done(SESSION)).toBe('dropped');
    expect(copies.next(SESSION)).toBe(null);
    expect(copies.heldBytes).toBeLessThanOrEqual(2500);
    copies.tick(3 * WAIT);
    expect(sendAll(copies, OTHER)).toEqual([
      expect.objectContaining({ sessionId: OTHER, sequence: 0 }),
    ]);
  });
});

describe('RecordCopies over the pool: one message at a time', () => {
  /** A copy of `count` batches, one event each, built and not yet sent. */
  const built = (count: number, limits: Partial<RecordCopyLimits> = {}) => {
    const copies = copiesWith({ batchWaitMs: 0, ...limits });
    copies.take(SESSION, headLine(), 0);
    copies.tick(0);
    for (let n = 1; n < count; n += 1) {
      copies.take(SESSION, eventLine(event(n)), 0);
      copies.tick(0);
    }
    return copies;
  };
  const sequenceOf = (copies: RecordCopies) => copies.next(SESSION)?.sequence ?? null;

  it('sends the oldest message the cell has not acknowledged, the same one until it is answered, and moves on with each ack', () => {
    const copies = built(4);
    expect(copies.hasToSend(SESSION)).toBe(true);
    expect(sequenceOf(copies)).toBe(0);
    // No answer yet: it is still the one to send.
    expect(sequenceOf(copies)).toBe(0);
    expect(copies.answered(SESSION, ack(0))).toEqual({ log: [] });
    expect(sequenceOf(copies)).toBe(1);
    // An ack past the message sent claims what the runner never sent: no answer, and nothing is
    // let go. The same message goes again after the wait.
    const held = copies.heldBytes;
    expect(copies.answered(SESSION, ack(2))).toEqual({
      log: [
        `session ${SESSION}: the cell acknowledged its record's message 2, which the runner has not sent; its message 1 goes again`,
      ],
      retryInMs: 1000,
    });
    expect(copies.heldBytes).toBe(held);
    expect(sequenceOf(copies)).toBe(1);
    copies.answered(SESSION, ack(1));
    expect(sequenceOf(copies)).toBe(2);
    copies.answered(SESSION, ack(2));
    expect(sequenceOf(copies)).toBe(3);
    copies.answered(SESSION, ack(3));
    expect(copies.next(SESSION)).toBe(null);
    expect(copies.hasToSend(SESSION)).toBe(false);
    expect(copies.heldBytes).toBe(0);
    // The session runs on: it is still copying.
    expect(copies.done(SESSION)).toBe('copying');
  });

  it('sends again from the number a resend names: a resend from 2 sends 2 again, after a wait that grows while it lets nothing go, then 3', () => {
    const copies = built(4);
    copies.next(SESSION);
    copies.answered(SESSION, ack(0));
    copies.next(SESSION);
    copies.answered(SESSION, ack(1));
    expect(sequenceOf(copies)).toBe(2);
    // A resend from the message sent lets nothing go: it goes again, after the wait, and a cell
    // that keeps answering so is never sent it back to back.
    expect(copies.answered(SESSION, resend(2))).toEqual({ log: [], retryInMs: 1000 });
    expect(sequenceOf(copies)).toBe(2);
    expect(copies.answered(SESSION, resend(2))).toEqual({ log: [], retryInMs: 2000 });
    expect(sequenceOf(copies)).toBe(2);
    // A resend from 3 says the cell holds 2: it is let go, and 3 goes at once.
    expect(copies.answered(SESSION, resend(3))).toEqual({ log: [] });
    expect(sequenceOf(copies)).toBe(3);
    expect(copies.failed(SESSION).retryInMs).toBe(1000);
  });

  it('never lets go a message it has not sent: an ack or a resend past the one it sent is no answer', () => {
    // A batch and the seal held: an ack of the seal for the batch would let the seal go unsent.
    const copies = copiesWith({ batchWaitMs: 0 });
    copies.take(SESSION, headLine(), 0);
    copies.tick(0);
    copies.take(SESSION, doneLine('whole', 0), 0);
    copies.end(SESSION, ENDED_AT, 1);
    expect(sequenceOf(copies)).toBe(0);
    expect(copies.answered(SESSION, ack(1))).toEqual({
      log: [
        `session ${SESSION}: the cell acknowledged its record's message 1, which the runner has not sent; its message 0 goes again`,
      ],
      retryInMs: 1000,
    });
    expect(copies.done(SESSION)).toBe('copying');
    expect(sequenceOf(copies)).toBe(0);

    // A resend from past the one after the message sent asks for what the cell cannot lack.
    const three = built(3);
    expect(sequenceOf(three)).toBe(0);
    expect(three.answered(SESSION, resend(2))).toEqual({
      log: [
        `session ${SESSION}: the cell asked for its record from 2, past the message it was sent; its message 0 goes again`,
      ],
      retryInMs: 1000,
    });
    expect(sequenceOf(three)).toBe(0);
    // From the one after: the message sent is held, and the next goes.
    expect(three.answered(SESSION, resend(1))).toEqual({ log: [] });
    expect(sequenceOf(three)).toBe(1);
  });

  it('drops the copy of a session that holds no lease (released, or lost), with no word to the cell', () => {
    const copies = built(2);
    expect(copies.unleased(SESSION)).toEqual({
      log: [
        `session ${SESSION}: its record's copy is dropped: its session holds no lease (released, or lost to another runner)`,
      ],
    });
    expect(copies.next(SESSION)).toBe(null);
    expect(copies.done(SESSION)).toBe('dropped');
    expect(copies.heldBytes).toBe(0);
    expect(copies.unleased(SESSION)).toEqual({ log: [] });
    // A head with no lease starts a copy that is dropped at once: nothing of it is taken or sent.
    expect(copies.unleased(OTHER, headLine(OTHER)).log).toHaveLength(1);
    expect(copies.done(OTHER)).toBe('dropped');
    copies.take(OTHER, eventLine(event(1)), 0);
    copies.end(OTHER, ENDED_AT, 1);
    expect(copies.next(OTHER)).toBe(null);
    expect(copies.done(OTHER)).toBe('dropped');
    // Any other line with no copy starts none.
    const none = copiesWith();
    expect(none.unleased(SESSION, eventLine(event(1)))).toEqual({ log: [] });
    expect(none.done(SESSION)).toBe('none');
  });

  it('waits after a send that failed, a second the first time, doubling to a minute, and starts over with an answer', () => {
    expect(RECORD_RETRY_FIRST_MS).toBe(1000);
    expect(RECORD_RETRY_MAX_MS).toBe(60_000);
    const copies = built(2);
    // A 503, then another: the same message goes again after 1 s, then 2 s.
    expect(sequenceOf(copies)).toBe(0);
    expect(copies.failed(SESSION)).toEqual({ log: [], retryInMs: 1000 });
    expect(sequenceOf(copies)).toBe(0);
    expect(copies.failed(SESSION)).toEqual({ log: [], retryInMs: 2000 });
    expect(sequenceOf(copies)).toBe(0);
    // Then an ack: the next goes at once, and its first failure waits a second again.
    expect(copies.answered(SESSION, ack(0))).toEqual({ log: [] });
    expect(sequenceOf(copies)).toBe(1);
    expect(copies.failed(SESSION).retryInMs).toBe(1000);
    const waits: Array<number | undefined> = [];
    for (let n = 0; n < 8; n += 1) {
      copies.next(SESSION);
      waits.push(copies.failed(SESSION).retryInMs);
    }
    expect(waits).toEqual([2000, 4000, 8000, 16_000, 32_000, 60_000, 60_000, 60_000]);
  });

  it(`gives the copy up when the ${CONVERSATION_RECORD_RESENDS_MAX}th send of one message fails, logging its session`, () => {
    expect(RECORD_COPY_LIMITS.sendsMax).toBe(60);
    const copies = built(2);
    for (let send = 1; send < 60; send += 1) {
      expect(sequenceOf(copies)).toBe(0);
      expect(copies.failed(SESSION).log).toEqual([]);
    }
    expect(sequenceOf(copies)).toBe(0);
    expect(copies.failed(SESSION)).toEqual({
      log: [
        `session ${SESSION}: its record's copy is dropped: its message 0 went 60 times unacknowledged`,
      ],
    });
    expect(copies.next(SESSION)).toBe(null);
    expect(copies.done(SESSION)).toBe('dropped');
    expect(copies.heldBytes).toBe(0);
  });

  it('gives it up too when answers bring the same message back that often', () => {
    const copies = built(2, { sendsMax: 3 });
    for (let send = 1; send < 3; send += 1) {
      expect(sequenceOf(copies)).toBe(0);
      expect(copies.answered(SESSION, resend(0)).log).toEqual([]);
    }
    expect(sequenceOf(copies)).toBe(0);
    expect(copies.answered(SESSION, resend(0)).log).toEqual([
      `session ${SESSION}: its record's copy is dropped: its message 0 went 3 times unacknowledged`,
    ]);
    expect(copies.done(SESSION)).toBe('dropped');
  });

  it("drops the copy the cell refuses, in the cell's reason made safe, and sends nothing more", () => {
    const copies = built(2);
    copies.next(SESSION);
    const step = copies.answered(SESSION, {
      ...refused(0),
      reason: 'the record is past its cap\u0007\nfor good',
    });
    expect(step).toEqual({
      log: [
        `session ${SESSION}: its record's copy is dropped: the cell refused it at 0 (the record is past its capfor good)`,
      ],
    });
    expect(copies.next(SESSION)).toBe(null);
    expect(copies.done(SESSION)).toBe('dropped');
    copies.take(SESSION, eventLine(event(9)), 0);
    copies.end(SESSION, ENDED_AT, 1);
    expect(copies.next(SESSION)).toBe(null);
    expect(copies.done(SESSION)).toBe('dropped');
  });

  it('drops the copy, without a word to the cell, when a call says its lease is lost', () => {
    const copies = built(2);
    copies.next(SESSION);
    expect(copies.answered(SESSION, 'lost')).toEqual({
      log: [
        `session ${SESSION}: its record's copy is dropped: the cell says its lease is lost (another runner holds the session, or none does)`,
      ],
    });
    expect(copies.next(SESSION)).toBe(null);
    expect(copies.done(SESSION)).toBe('dropped');
    // Its end seals nothing.
    copies.end(SESSION, ENDED_AT, 1);
    expect(copies.next(SESSION)).toBe(null);
  });

  it('drops the copy when the cell refuses the call itself (a 400 or a 413): the same call would be refused again', () => {
    const copies = built(2);
    copies.next(SESSION);
    expect(copies.refused(SESSION)).toEqual({
      log: [
        `session ${SESSION}: its record's copy is dropped: the cell refused the call that carried its message 0, and would refuse it again`,
      ],
    });
    expect(copies.next(SESSION)).toBe(null);
    expect(copies.done(SESSION)).toBe('dropped');
  });

  it('takes an answer past what it built as no answer, and sends the message again after the wait', () => {
    const copies = built(2);
    copies.next(SESSION);
    expect(copies.answered(SESSION, ack(5))).toEqual({
      log: [
        `session ${SESSION}: the cell acknowledged its record's message 5, which the runner never built; its message 0 goes again`,
      ],
      retryInMs: 1000,
    });
    expect(sequenceOf(copies)).toBe(0);
    expect(copies.answered(SESSION, resend(7))).toEqual({
      log: [
        `session ${SESSION}: the cell asked for its record from 7, past what the runner built; its message 0 goes again`,
      ],
      retryInMs: 2000,
    });
    expect(sequenceOf(copies)).toBe(0);
  });

  it('drops the copy when the cell asks again for what it acknowledged, which the runner let go', () => {
    const copies = built(3);
    copies.next(SESSION);
    copies.answered(SESSION, ack(0));
    copies.next(SESSION);
    copies.answered(SESSION, ack(1));
    copies.next(SESSION);
    expect(copies.answered(SESSION, resend(1)).log).toEqual([
      `session ${SESSION}: its record's copy is dropped: the cell asked for its record from 1, which it had acknowledged`,
    ]);
    expect(copies.done(SESSION)).toBe('dropped');
  });

  it('says where each copy stands: none, copying until the seal is acknowledged, then sealed', () => {
    const copies = copiesWith({ batchWaitMs: 0 });
    expect(copies.done(SESSION)).toBe('none');
    copies.take(SESSION, headLine(), 0);
    expect(copies.done(SESSION)).toBe('copying');
    copies.tick(0);
    sendAll(copies);
    expect(copies.done(SESSION)).toBe('copying');
    copies.take(SESSION, doneLine('whole', 0), 1);
    copies.end(SESSION, ENDED_AT, 2);
    // The seal built and sent, not yet acknowledged.
    const seal = copies.next(SESSION);
    expect(seal === null ? null : read(seal.text).type).toBe('record.seal');
    expect(copies.done(SESSION)).toBe('copying');
    copies.failed(SESSION);
    expect(copies.done(SESSION)).toBe('copying');
    copies.answered(SESSION, ack(1));
    expect(copies.done(SESSION)).toBe('sealed');
    expect(copies.holds(SESSION)).toBe(false);
    // A session whose host printed no head has none, before its end and after.
    copies.take(OTHER, eventLine(event(1)), 3);
    expect(copies.done(OTHER)).toBe('none');
    copies.end(OTHER, ENDED_AT, 4);
    expect(copies.done(OTHER)).toBe('none');
  });

  it('sends only what it holds: nothing for a copy whose every message is acknowledged, and nothing for an unknown session', () => {
    const copies = built(1);
    sendAll(copies);
    expect(copies.next(SESSION)).toBe(null);
    expect(copies.failed(SESSION)).toEqual({ log: [] });
    expect(copies.next(OTHER)).toBe(null);
    expect(copies.answered(OTHER, ack(0, OTHER))).toEqual({ log: [] });
    expect(copies.failed(OTHER)).toEqual({ log: [] });
    expect(copies.refused(OTHER)).toEqual({ log: [] });
    expect(copies.sessionsToSend()).toEqual([]);
    copies.take(SESSION, eventLine(event(1)), 0);
    copies.tick(0);
    expect(copies.sessionsToSend()).toEqual([SESSION]);
  });
});

describe('RecordCopies and an unreadable record line', () => {
  it('seals the copy at once at a line it could not read: what came before goes, then its seal says copy-fell-behind, from the break', () => {
    const copies = copiesWith();
    copies.take(SESSION, headLine(), 0);
    copies.take(SESSION, eventLine(event(1)), 0);
    const step = copies.broken(SESSION, 'it is not JSON\u0000', BROKEN_AT, 1);
    expect(step.log).toEqual([
      `session ${SESSION}: a line of its record could not be read (it is not JSON): its copy takes nothing more, and its seal says copy-fell-behind`,
    ]);
    // Sent before the session ends: the cell holds it sealed, so no takeover resumes it.
    expect(copies.sessionsToSend()).toEqual([SESSION]);
    expect(sendAll(copies)).toEqual([
      expect.objectContaining({
        sequence: 0,
        part: expect.objectContaining({ events: [event(1)] }),
      }),
      {
        type: 'record.seal',
        sessionId: SESSION,
        sequence: 1,
        end: { endedAt: BROKEN_AT, cutOff: 'copy-fell-behind' },
      },
    ]);
    expect(copies.done(SESSION)).toBe('sealed');
    // The lines after it are not taken, a head and the host's last word included, and its
    // session's end sends nothing more.
    copies.take(SESSION, headLine(), 2);
    copies.take(SESSION, eventLine(event(2)), 2);
    copies.take(SESSION, documentLine(), 2);
    copies.take(SESSION, doneLine('whole', 2), 2);
    copies.tick(2 + WAIT);
    expect(copies.next(SESSION)).toBe(null);
    expect(copies.done(SESSION)).toBe('sealed');
    copies.end(SESSION, ENDED_AT, 3);
    expect(copies.next(SESSION)).toBe(null);
    expect(copies.holds(SESSION)).toBe(false);
    expect(copies.done(SESSION)).toBe('sealed');
    expect(copies.heldBytes).toBe(0);
  });

  it('keeps a copy sealed at its break copying until the cell acknowledges its seal, which its end does not wait for', () => {
    const copies = copiesWith();
    copies.take(SESSION, headLine(), 0);
    copies.broken(SESSION, 'it is not JSON', BROKEN_AT, 1);
    copies.end(SESSION, ENDED_AT, 2);
    expect(copies.done(SESSION)).toBe('copying');
    expect(sendAll(copies).map((message) => message.type)).toEqual(['record.batch', 'record.seal']);
    expect(copies.done(SESSION)).toBe('sealed');
    expect(copies.holds(SESSION)).toBe(false);
  });

  it('copies nothing of a record whose head could not be read, even a head after it', () => {
    const copies = copiesWith();
    expect(copies.broken(SESSION, 'longer than it may be', BROKEN_AT, 0).log).toEqual([
      `session ${SESSION}: a line of its record could not be read (longer than it may be): its copy takes nothing more`,
    ]);
    copies.take(SESSION, headLine(), 0);
    copies.take(SESSION, eventLine(event(1)), 0);
    copies.tick(WAIT);
    expect(copies.next(SESSION)).toBe(null);
    expect(copies.done(SESSION)).toBe('none');
    copies.end(SESSION, ENDED_AT, WAIT);
    expect(copies.next(SESSION)).toBe(null);
    expect(copies.holds(SESSION)).toBe(false);
    expect(copies.done(SESSION)).toBe('none');
  });

  it("changes nothing after the host's last word, or once the copy is cut, and says it once", () => {
    const copies = copiesWith({ batchMaxBytes: 1000 });
    copies.take(SESSION, headLine(), 0);
    copies.take(SESSION, eventLine(event(1)), 0);
    copies.take(SESSION, doneLine('whole', 1), 0);
    expect(copies.broken(SESSION, 'it is not JSON', BROKEN_AT, 0)).toEqual({ log: [] });
    copies.end(SESSION, ENDED_AT, 1);
    expect(sendAll(copies).at(-1)).toMatchObject({ end: { endedAt: ENDED_AT, cutOff: null } });

    const cut = copiesWith({ batchMaxBytes: 1000 });
    cut.take(OTHER, headLine(OTHER), 0);
    cut.take(OTHER, eventLine(event(1, 'x'.repeat(2000))), 0);
    expect(cut.broken(OTHER, 'it is not JSON', BROKEN_AT, 0)).toEqual({ log: [] });
    cut.end(OTHER, ENDED_AT, 1);
    expect(sendAll(cut, OTHER).at(-1)).toMatchObject({ end: { cutOff: 'too-large' } });

    const twice = copiesWith();
    twice.take(SESSION, headLine(), 0);
    expect(twice.broken(SESSION, 'it is not JSON', BROKEN_AT, 0).log).toHaveLength(1);
    expect(twice.broken(SESSION, 'it is not JSON', BROKEN_AT, 0)).toEqual({ log: [] });
  });
});

describe('RecordCopies as the runner stops', () => {
  const LEFT = 'its session was left for another runner as this one stops';

  it('keeps sending a seal its copy holds, sealed at its break or at its end, and forgets the copy once it is answered', () => {
    const copies = copiesWith();
    copies.take(SESSION, headLine(), 0);
    copies.take(SESSION, eventLine(event(1)), 0);
    copies.broken(SESSION, 'it is not JSON', BROKEN_AT, 1);
    copies.take(OTHER, headLine(OTHER), 0);
    copies.take(OTHER, doneLine('whole', 0), 0);
    copies.end(OTHER, ENDED_AT, 1);
    expect(copies.leave(SESSION, LEFT)).toEqual({ log: [] });
    expect(copies.leave(OTHER, LEFT)).toEqual({ log: [] });
    expect(sendAll(copies).map((message) => message.type)).toEqual(['record.batch', 'record.seal']);
    expect(sendAll(copies, OTHER).at(-1)).toMatchObject({ type: 'record.seal', sequence: 1 });
    for (const sessionId of [SESSION, OTHER]) {
      expect(copies.done(sessionId)).toBe('sealed');
      expect(copies.holds(sessionId)).toBe(false);
    }
  });

  it('drops, with no word to the cell, a copy that holds no seal', () => {
    const copies = copiesWith();
    copies.take(SESSION, headLine(), 0);
    copies.take(SESSION, eventLine(event(1)), 0);
    expect(copies.leave(SESSION, LEFT).log).toEqual([
      `session ${SESSION}: its record's copy is dropped: ${LEFT}`,
    ]);
    copies.tick(WAIT);
    expect(copies.next(SESSION)).toBe(null);
    expect(copies.done(SESSION)).toBe('dropped');
  });
});

describe('RecordCopies resumed from where the cell holds it (a takeover)', () => {
  const POINT: RecordCopyPoint = { held: 3, bytes: 900, events: 5, appDocuments: 1 };

  it("numbers its first batch the point's held, leaves out a head, and seals it whole on a record-done that counts the record's totals", () => {
    const copies = copiesWith();
    copies.resume(SESSION, POINT);
    expect(copies.done(SESSION)).toBe('copying');
    expect(copies.next(SESSION)).toBe(null);
    // The cell holds the head: one the host prints anyway is a second head.
    expect(copies.take(SESSION, headLine(), 0).log).toEqual([
      `session ${SESSION}: a second record head, left out`,
    ]);
    copies.take(SESSION, eventLine(event(6)), 0);
    copies.take(SESSION, eventLine(event(7)), 0);
    copies.take(SESSION, doneLine('whole', 7, 1), 0);
    copies.end(SESSION, ENDED_AT, 1);
    expect(sendAll(copies)).toEqual([
      {
        type: 'record.batch',
        sessionId: SESSION,
        sequence: 3,
        part: { events: [event(6), event(7)], appDocuments: [] },
      },
      {
        type: 'record.seal',
        sessionId: SESSION,
        sequence: 4,
        end: { endedAt: ENDED_AT, cutOff: null },
      },
    ]);
    expect(copies.done(SESSION)).toBe('sealed');
  });

  it("counts the record's cap from the point's bytes", () => {
    const next: RecordBatch = {
      type: 'record.batch',
      sessionId: SESSION,
      sequence: 3,
      part: { events: [event(6)], appDocuments: [] },
    };
    const bytes = conversationRecordBatchBytes(next);
    const fits = copiesWith({ recordMaxBytes: POINT.bytes + bytes });
    fits.resume(SESSION, POINT);
    fits.take(SESSION, eventLine(event(6)), 0);
    fits.end(SESSION, ENDED_AT, 1);
    expect(sendAll(fits)).toEqual([
      next,
      expect.objectContaining({ sequence: 4, end: { endedAt: ENDED_AT, cutOff: 'unfinished' } }),
    ]);

    const over = copiesWith({ recordMaxBytes: POINT.bytes + bytes - 1 });
    over.resume(SESSION, POINT);
    expect(over.take(SESSION, eventLine(event(6)), 0).log.join('\n')).toContain('too-large');
    over.end(SESSION, ENDED_AT, 1);
    expect(sendAll(over)).toEqual([
      {
        type: 'record.seal',
        sessionId: SESSION,
        sequence: 3,
        end: { endedAt: ENDED_AT, cutOff: 'too-large' },
      },
    ]);
  });

  it('seals it at once at a line of the follow it could not read', () => {
    const copies = copiesWith();
    copies.resume(SESSION, POINT);
    copies.take(SESSION, eventLine(event(6)), 0);
    copies.broken(SESSION, 'it is not JSON', BROKEN_AT, 1);
    copies.take(SESSION, doneLine('whole', 6, 1), 2);
    expect(sendAll(copies)).toEqual([
      expect.objectContaining({ sequence: 3, part: { events: [event(6)], appDocuments: [] } }),
      expect.objectContaining({
        sequence: 4,
        end: { endedAt: BROKEN_AT, cutOff: 'copy-fell-behind' },
      }),
    ]);
  });

  it('starts fresh from a point that holds nothing, taking the head the host prints', () => {
    const copies = copiesWith();
    copies.resume(SESSION, EMPTY_RECORD_COPY_POINT);
    expect(copies.done(SESSION)).toBe('none');
    copies.take(SESSION, headLine(), 0);
    copies.take(SESSION, eventLine(event(1)), 0);
    copies.take(SESSION, doneLine('whole', 1), 0);
    copies.end(SESSION, ENDED_AT, 1);
    expect(sendAll(copies)).toEqual([
      expect.objectContaining({
        sequence: 0,
        part: {
          head: conversationRecordHead({ threadId: SESSION, startedAt: STARTED_AT }),
          events: [event(1)],
          appDocuments: [],
        },
      }),
      expect.objectContaining({ sequence: 1, end: { endedAt: ENDED_AT, cutOff: null } }),
    ]);
  });

  it('drops it with no word to the cell when its session is let go', () => {
    const copies = copiesWith();
    copies.resume(SESSION, POINT);
    copies.take(SESSION, eventLine(event(6)), 0);
    copies.abandon(SESSION);
    copies.tick(WAIT);
    expect(copies.next(SESSION)).toBe(null);
    expect(copies.done(SESSION)).toBe('dropped');
    expect(copies.heldBytes).toBe(0);
  });
});

describe("RecordCopies and an app document's bytes", () => {
  it('carries its chunks unchanged in the batch after its entry, for the cell to join by hash', () => {
    const copies = copiesWith();
    copies.take(SESSION, headLine(), 0);
    copies.take(SESSION, eventLine(event(1)), 0);
    copies.take(SESSION, documentLine(), 0);
    copies.take(SESSION, chunkLine(0, '<!doctype html><p>Sprocket'), 0);
    copies.take(SESSION, chunkLine(1, '’s catalog</p>'), 0);
    copies.take(SESSION, doneLine('whole', 1, 1), 0);
    copies.end(SESSION, ENDED_AT, 1);
    const texts: string[] = [];
    for (let next = copies.next(SESSION); next !== null; next = copies.next(SESSION)) {
      texts.push(next.text);
      copies.answered(SESSION, ack(next.sequence));
    }
    const [batch, seal] = texts.map(read);
    if (batch?.type !== 'record.batch') throw new Error('no batch');
    expect(batch.part.appDocuments).toEqual([DOCUMENT]);
    expect(gatherAppDocumentTexts([batch.part]).get(DOCUMENT.sha256)).toEqual({
      ok: true,
      value: '<!doctype html><p>Sprocket’s catalog</p>',
    });
    // Chunks are not lines the host counts: the record is whole.
    expect(seal).toMatchObject({ type: 'record.seal', end: { cutOff: null } });
    // A batch with no chunk carries no key for them, as before.
    expect(texts.join('\n').match(/appDocumentChunks/g)).toHaveLength(1);
  });

  it('leaves out a chunk that fits in no batch, and the copy goes on', () => {
    const copies = copiesWith({ batchMaxBytes: 600, batchWaitMs: 0 });
    copies.take(SESSION, headLine(), 0);
    copies.take(SESSION, documentLine(), 0);
    const big = copies.take(SESSION, chunkLine(0, 'x'.repeat(700)), 0);
    expect(big.log.join('\n')).toContain('fits in no batch');
    copies.take(SESSION, eventLine(event(2)), 0);
    copies.take(SESSION, doneLine('whole', 1, 1), 0);
    copies.end(SESSION, ENDED_AT, 1);
    const messages = sendAll(copies);
    expect(messages.at(-1)).toMatchObject({ type: 'record.seal', end: { cutOff: null } });
    const parts = messages.flatMap((message) =>
      message.type === 'record.batch' ? [message.part] : [],
    );
    expect(parts.flatMap((part) => part.events)).toEqual([event(2)]);
    expect(gatherAppDocumentTexts(parts).size).toBe(0);
  });
});

describe("RecordCopies and the runner's secrets", () => {
  const GIT_TOKEN = 'ghp_sprocketGitToken0123';
  const API_KEY = 'sk-ant-sprocket-0123';
  // One JSON has to escape, and a URL encodes.
  const ODD = String.raw`odd"secret\sprocket/0123`;
  const SECRETS = [GIT_TOKEN, API_KEY, ODD];

  /** Every message's JSON, sent one at a time and acknowledged. */
  const textsOf = (copies: RecordCopies, sessionId = SESSION) => {
    const texts: string[] = [];
    for (let next = copies.next(sessionId); next !== null; next = copies.next(sessionId)) {
      texts.push(next.text);
      copies.answered(sessionId, ack(next.sequence, sessionId));
    }
    return texts;
  };

  it('takes them out of every string and key of what a record line carries, before anything is held, and keeps the JSON whole', () => {
    const copies = copiesWith({}, SECRETS);
    const fields = JSON.stringify({
      sequence: 1,
      type: 'thread.message',
      text: `cloned with https://x-access-token:${GIT_TOKEN}@github.com/sprocket/catalog-portal`,
      tool: { output: [`ANTHROPIC_API_KEY=${API_KEY}`, 42, true, null], [`by-${API_KEY}`]: 'key' },
      quoted: `it said ${ODD}, and ${encodeURIComponent(ODD)}`,
    });
    // As a line's JSON reads it: `__proto__` an own key, as `JSON.parse` makes one.
    const leaky: unknown = JSON.parse(`{"__proto__":"kept as its own key",${fields.slice(1)}`);
    const clean = event(2);
    copies.take(SESSION, headLine(), 0);
    copies.take(SESSION, eventLine(leaky), 0);
    copies.take(SESSION, eventLine(clean), 0);
    copies.take(SESSION, documentLine({ ...DOCUMENT, attachmentId: `attachment-${GIT_TOKEN}` }), 0);
    copies.take(SESSION, doneLine('whole', 2, 1), 0);
    copies.end(SESSION, ENDED_AT, 1);
    const texts = textsOf(copies);
    const text = texts.join('\n');
    for (const secret of SECRETS) {
      expect(text).not.toContain(secret);
      expect(text).not.toContain(JSON.stringify(secret).slice(1, -1));
      expect(text).not.toContain(encodeURIComponent(secret));
    }
    const [batch, seal] = texts.map(read);
    expect(batch).toMatchObject({
      part: {
        events: [
          {
            sequence: 1,
            type: 'thread.message',
            text: 'cloned with https://x-access-token:[redacted]@github.com/sprocket/catalog-portal',
            tool: {
              output: ['ANTHROPIC_API_KEY=[redacted]', 42, true, null],
              'by-[redacted]': 'key',
            },
            quoted: 'it said [redacted], and [redacted]',
          },
          clean,
        ],
        appDocuments: [{ ...DOCUMENT, attachmentId: 'attachment-[redacted]' }],
      },
    });
    const [first] = batch?.type === 'record.batch' ? batch.part.events : [];
    expect(Object.hasOwn(first as object, '__proto__')).toBe(true);
    // The counts are the lines', which the scrub leaves alone: the record is whole.
    expect(seal).toMatchObject({ type: 'record.seal', end: { cutOff: null } });
  });

  it("takes out a session's key and token added after its copy began: a claim's, or one a renewal rotated in", () => {
    const secrets = makeSessionSecrets(['runner-secret-sprocket-0123']);
    const copies = new RecordCopies({ limits: { batchWaitMs: 0 }, secrets });
    copies.take(SESSION, headLine(), 0);
    copies.take(SESSION, eventLine(event(1, `before ${GIT_TOKEN}`)), 0);
    copies.tick(0);
    // A renewal rotates a token in once the copy began.
    secrets.add(SESSION, [GIT_TOKEN]);
    copies.take(SESSION, eventLine(event(2, `after ${GIT_TOKEN}`)), 1);
    copies.take(SESSION, eventLine({ [`key-${API_KEY}`]: API_KEY }), 1);
    secrets.add(OTHER, [API_KEY]);
    copies.take(SESSION, eventLine({ again: API_KEY }), 1);
    copies.take(SESSION, doneLine('whole', 4), 1);
    copies.end(SESSION, ENDED_AT, 2);
    const messages = textsOf(copies).map(read);
    const events = messages.flatMap((message) =>
      message.type === 'record.batch' ? message.part.events : [],
    );
    // Held before the token was known: as it came. Every line after: scrubbed.
    expect(events).toEqual([
      event(1, `before ${GIT_TOKEN}`),
      event(2, 'after [redacted]'),
      { [`key-${API_KEY}`]: API_KEY },
      { again: '[redacted]' },
    ]);
  });

  it("never changes a chunk of a document's bytes: one that holds a secret, alone or across two chunks, is left out", () => {
    const copies = copiesWith({}, SECRETS);
    const logged: string[] = [];
    const say = (step: { log: readonly string[] }) => logged.push(...step.log);
    const other = 'b'.repeat(64);
    say(copies.take(SESSION, headLine(), 0));
    say(copies.take(SESSION, documentLine(), 0));
    // A secret in one chunk.
    say(copies.take(SESSION, chunkLine(0, `<p>${API_KEY}</p>`), 0));
    say(
      copies.take(
        SESSION,
        documentLine({ ...DOCUMENT, attachmentId: 'attachment-2', sha256: other }),
        0,
      ),
    );
    // A secret cut across two chunks: neither holds it alone.
    const half = Math.floor(GIT_TOKEN.length / 2);
    say(copies.take(SESSION, chunkLine(0, `<p>${GIT_TOKEN.slice(0, half)}`, other), 0));
    say(copies.take(SESSION, chunkLine(1, `${GIT_TOKEN.slice(half)}</p>`, other), 0));
    say(copies.take(SESSION, doneLine('whole', 0, 2), 0));
    say(copies.end(SESSION, ENDED_AT, 1));
    const texts = textsOf(copies);
    const text = texts.join('\n');
    expect(text).not.toContain(API_KEY);
    expect(text).not.toContain(GIT_TOKEN.slice(half));
    expect(logged.filter((line) => line.includes('holds a secret'))).toHaveLength(2);
    const parts = texts
      .map(read)
      .flatMap((message) => (message.type === 'record.batch' ? [message.part] : []));
    // The first half went, but its document's bytes never come whole: the cell leaves it out.
    const gathered = gatherAppDocumentTexts(parts);
    expect(gathered.get(DOCUMENT.sha256)).toBeUndefined();
    expect(gathered.get(other)).toEqual({ ok: true, value: `<p>${GIT_TOKEN.slice(0, half)}` });
  });

  it("holds a chunk's tail only until its document's last chunk, and counts it while it does", () => {
    // Beside a runner with no secret, which keeps no tail, the difference is the tail alone.
    const plain = copiesWith();
    const guarded = copiesWith({}, SECRETS);
    const both = (line: RecordLine) => {
      plain.take(SESSION, line, 0);
      guarded.take(SESSION, line, 0);
    };
    const tails = () => guarded.heldBytes - plain.heldBytes;
    both(headLine());
    both(documentLine({ ...DOCUMENT, bytes: 2 * 100_000 }));
    both(chunkLine(0, 'x'.repeat(100_000)));
    // A tail as long as a secret could run, never the chunk it was cut from.
    expect(tails()).toBeGreaterThan(64);
    expect(tails()).toBeLessThan(64 + 6 * ODD.length);
    both(chunkLine(1, 'y'.repeat(100_000)));
    expect(tails()).toBe(0);
    // One whose last chunk never comes holds its tail only until any other line, or the copy's end.
    const other = 'c'.repeat(64);
    both(documentLine({ ...DOCUMENT, attachmentId: 'attachment-3', sha256: other, bytes: 300 }));
    both(chunkLine(0, 'z'.repeat(100), other));
    expect(tails()).toBeGreaterThan(64);
    both(eventLine(event(1)));
    expect(tails()).toBe(0);
    both(documentLine({ ...DOCUMENT, attachmentId: 'attachment-4', sha256: other, bytes: 300 }));
    both(chunkLine(0, 'z'.repeat(100), other));
    expect(tails()).toBeGreaterThan(64);
    both(doneLine('whole', 1, 3));
    expect(tails()).toBe(0);
  });

  it("leaves out a chunk that does not follow its document's entry, and holds no tail for it", () => {
    // A host prints a document's chunks right after its entry. One that prints chunks of many
    // hashes no entry just named would otherwise have the runner hold a tail for each until the
    // copy ended, and a copy that held only tails would look newest when holds are cut.
    const copies = copiesWith({}, SECRETS);
    const logged: string[] = [];
    const say = (step: { log: readonly string[] }) => logged.push(...step.log);
    say(copies.take(SESSION, headLine(), 0));
    say(copies.take(SESSION, eventLine(event(1)), 0));
    const before = copies.heldBytes;
    for (let index = 0; index < 1000; index += 1) {
      const sha256 = index.toString(16).padStart(64, '0');
      say(copies.take(SESSION, chunkLine(0, 'q'.repeat(2000), sha256), 0));
    }
    expect(copies.heldBytes).toBe(before);
    expect(logged.filter((line) => line.includes('follows no entry'))).toHaveLength(1000);
    // Nor a chunk of another document after an entry, or one after the entry's other line.
    say(copies.take(SESSION, documentLine(), 0));
    say(copies.take(SESSION, chunkLine(0, '<p>other</p>', 'd'.repeat(64)), 0));
    say(copies.take(SESSION, eventLine(event(2)), 0));
    say(copies.take(SESSION, chunkLine(0, '<p>late</p>'), 0));
    expect(logged.filter((line) => line.includes('follows no entry'))).toHaveLength(1002);
    say(copies.take(SESSION, doneLine('whole', 2, 1), 0));
    say(copies.end(SESSION, ENDED_AT, 1));
    const parts = sendAll(copies).flatMap((message) =>
      message.type === 'record.batch' ? [message.part] : [],
    );
    expect(parts.flatMap((part) => part.appDocumentChunks ?? [])).toEqual([]);
    expect(parts.flatMap((part) => part.events)).toEqual([event(1), event(2)]);
  });

  it('measures what it holds after the scrub', () => {
    const long = 'S'.repeat(900);
    const copies = copiesWith({ batchMaxBytes: 1000 }, [long]);
    copies.take(SESSION, headLine(), 0);
    // As printed it fits in no batch; scrubbed, beside the head.
    copies.take(SESSION, eventLine({ text: long }), 0);
    copies.take(SESSION, doneLine('whole', 1), 0);
    copies.end(SESSION, ENDED_AT, 1);
    const [batch, seal] = sendAll(copies);
    expect(batch).toMatchObject({ sequence: 0, part: { events: [{ text: '[redacted]' }] } });
    expect(seal).toMatchObject({ sequence: 1, end: { cutOff: null } });
  });

  it("ends the copy of a head whose thread held a secret, which then names no session's", () => {
    const copies = copiesWith({}, [SESSION]);
    copies.take(SESSION, headLine(), 0);
    const step = copies.tick(WAIT);
    expect(copies.next(SESSION)).toBe(null);
    expect(step.log.join('\n')).toContain('threadId');
    expect(copies.done(SESSION)).toBe('dropped');
  });
});
