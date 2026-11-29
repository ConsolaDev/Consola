import {
  conversationRecordBatchBytes,
  conversationRecordHead,
  EMPTY_CONVERSATION_RECORD_COPY,
  judgeConversationRecordMessage,
  readRunnerMessage,
  sealConversationRecordParts,
} from '@consola/runner-protocol';
import type {
  ConversationRecordAppDocument,
  ConversationRecordCopy,
  RecordAck,
  RecordBatch,
  RecordRefusal,
  RecordResend,
  RecordSeal,
} from '@consola/runner-protocol';
import { describe, expect, it } from 'vite-plus/test';
import { isRecordLine, RECORD_COPY_LIMITS, RecordCopies } from './recordCopies.ts';
import type { RecordCopyLimits, RecordLine, RecordStep } from './recordCopies.ts';

const SESSION = 'session-sprocket-1';
const OTHER = 'session-sprocket-2';
const STARTED_AT = '2026-11-29T10:00:00.000Z';
const ENDED_AT = '2026-11-29T10:30:00.000Z';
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
const doneLine = (
  copy: 'whole' | 'fell-behind' | 'too-large',
  events: number,
  appDocuments = 0,
): RecordLine => ({ type: 'record-done', copy, events, appDocuments });

/** A stored event, opaque to the runner: what the host's thread keeps. */
const event = (n: number, text = `message ${n}`) => ({ sequence: n, type: 'thread.message', text });

type Message = RecordBatch | RecordSeal;

/** What a step sent, read back as the cell reads it: every one must read. */
const sentIn = (step: RecordStep): Message[] =>
  step.send.map((text) => {
    const read = readRunnerMessage(JSON.parse(text));
    if (!read.ok) throw new Error(`the runner sent a message the cell refuses: ${read.reason}`);
    if (read.value.type !== 'record.batch' && read.value.type !== 'record.seal') {
      throw new Error(`not a record's message: ${read.value.type}`);
    }
    return read.value;
  });

const numbersIn = (step: RecordStep) => sentIn(step).map((message) => message.sequence);

const ack = (sequence: number, sessionId = SESSION): RecordAck => ({
  type: 'record.ack',
  sessionId,
  sequence,
});
const resend = (sequence: number): RecordResend => ({
  type: 'record.resend',
  sessionId: SESSION,
  sequence,
});
const refused = (sequence: number): RecordRefusal => ({
  type: 'record.refused',
  sessionId: SESSION,
  sequence,
  reason: '`part` takes the record past its size cap (33554432 bytes)',
});

/** Copies already greeted by a connection, so what they build goes at once. */
const connected = (limits: Partial<RecordCopyLimits> = {}, atMs = 0): RecordCopies => {
  const copies = new RecordCopies({ limits });
  copies.greeted(atMs);
  return copies;
};

/**
 * The cell's side, as cloud-api keeps it: the protocol's judge over the copy it holds, keeping
 * each message it is told to, answering as the step says. `failNext` drops the next message as a
 * store that failed would, answering nothing.
 */
class Cell {
  copy: ConversationRecordCopy = EMPTY_CONVERSATION_RECORD_COPY;
  readonly kept: Message[] = [];
  failNext = false;

  receive(messages: readonly Message[]): Array<RecordAck | RecordResend | RecordRefusal> {
    const answers: Array<RecordAck | RecordResend | RecordRefusal> = [];
    for (const message of messages) {
      if (this.failNext) {
        this.failNext = false;
        continue;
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
      answers.push(step.answer);
    }
    return answers;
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

/** Hands every answer back to the copies, and the copies' sends to the cell, until it settles. */
const exchange = (copies: RecordCopies, cell: Cell, step: RecordStep, nowMs: number) => {
  let sending = sentIn(step);
  while (sending.length > 0) {
    const next: Message[] = [];
    for (const answer of cell.receive(sending)) {
      next.push(...sentIn(copies.answer(answer, nowMs)));
    }
    sending = next;
  }
};

describe('isRecordLine', () => {
  it("names the record's four lines and no other", () => {
    expect(isRecordLine(headLine())).toBe(true);
    expect(isRecordLine(eventLine(1))).toBe(true);
    expect(isRecordLine(documentLine())).toBe(true);
    expect(isRecordLine(doneLine('whole', 0))).toBe(true);
    expect(isRecordLine({ type: 'title', title: 'Sprocket' })).toBe(false);
    expect(isRecordLine({ type: 'ready', port: 4100 })).toBe(false);
  });
});

describe('RecordCopies', () => {
  it("batches a session's record lines in order, the head in batch 0 alone, and the cell seals it whole", () => {
    const copies = connected();
    const cell = new Cell();
    for (const line of [headLine(), eventLine(event(1)), eventLine(event(2)), documentLine()]) {
      expect(copies.take(SESSION, line, 0).send).toEqual([]);
    }
    // Nothing goes before the first line waited.
    expect(copies.tick(WAIT - 1).send).toEqual([]);
    const first = copies.tick(WAIT);
    expect(sentIn(first)).toEqual([
      {
        type: 'record.batch',
        sessionId: SESSION,
        sequence: 0,
        part: {
          head: conversationRecordHead({ threadId: SESSION, startedAt: STARTED_AT }),
          events: [event(1), event(2)],
          appDocuments: [DOCUMENT],
        },
      },
    ]);
    exchange(copies, cell, first, WAIT);
    copies.take(SESSION, eventLine(event(3)), WAIT + 1);
    copies.take(SESSION, doneLine('whole', 3, 1), WAIT + 2);
    const last = copies.end(SESSION, ENDED_AT, WAIT + 3);
    expect(sentIn(last)).toEqual([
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
    exchange(copies, cell, last, WAIT + 4);
    // The seal acknowledged, the copy is done.
    expect(copies.holds(SESSION)).toBe(false);
    expect(copies.copyingSessionIds()).toEqual([]);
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
    const copies = connected();
    copies.take(SESSION, headLine(), 0);
    copies.take(SESSION, eventLine(event(1)), 0);
    copies.take(SESSION, eventLine(event(2)), 0);
    if (done !== null) copies.take(SESSION, done, 0);
    const [, seal] = sentIn(copies.end(SESSION, ENDED_AT, 1));
    expect(seal).toEqual({
      type: 'record.seal',
      sessionId: SESSION,
      sequence: 1,
      end: { endedAt: ENDED_AT, cutOff },
    });
  });

  it('copies nothing for a session that printed no head, and lists it nowhere', () => {
    const copies = connected();
    expect(copies.take(SESSION, eventLine(event(1)), 0)).toEqual({ send: [], log: [] });
    copies.take(SESSION, doneLine('whole', 1), 0);
    expect(copies.copyingSessionIds()).toEqual([]);
    expect(copies.tick(WAIT).send).toEqual([]);
    expect(copies.end(SESSION, ENDED_AT, WAIT).send).toEqual([]);
    expect(copies.holds(SESSION)).toBe(false);
  });

  it("leaves out what comes after the host's last word and a second head, which the seal then says", () => {
    const copies = connected();
    copies.take(SESSION, headLine(), 0);
    copies.take(SESSION, eventLine(event(1)), 0);
    const second = copies.take(SESSION, headLine(), 0);
    expect(second.log).toEqual([`session ${SESSION}: a second record head, left out`]);
    copies.take(SESSION, doneLine('whole', 2), 0);
    // After the host's last word: the agent's, or a host gone wrong.
    copies.take(SESSION, eventLine(event(2)), 0);
    const [batch, seal] = sentIn(copies.end(SESSION, ENDED_AT, 1));
    expect(batch).toMatchObject({ sequence: 0, part: { events: [event(1)] } });
    expect(seal).toMatchObject({ end: { cutOff: 'copy-fell-behind' } });
  });

  it('starts another batch when the next event would not fit beside the pending ones, every batch within the frame limit', () => {
    const batchMaxBytes = 1000;
    const copies = connected({ batchMaxBytes });
    const sent: Message[] = [];
    sent.push(...sentIn(copies.take(SESSION, headLine(), 0)));
    for (let n = 1; n <= 12; n += 1) {
      sent.push(...sentIn(copies.take(SESSION, eventLine(event(n, 'x'.repeat(200))), 0)));
    }
    sent.push(...sentIn(copies.take(SESSION, doneLine('whole', 12), 0)));
    sent.push(...sentIn(copies.end(SESSION, ENDED_AT, 1)));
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
    const copies = connected({ batchMaxBytes: 1000 });
    copies.take(SESSION, headLine(), 0);
    copies.take(SESSION, eventLine(event(1)), 0);
    const cut = copies.take(SESSION, eventLine(event(2, 'x'.repeat(2000))), 0);
    // The pending batch goes first, then nothing more is taken.
    expect(numbersIn(cut)).toEqual([0]);
    expect(cut.log.join('\n')).toContain(`session ${SESSION}:`);
    expect(cut.log.join('\n')).toContain('too-large');
    expect(copies.take(SESSION, eventLine(event(3)), 0).send).toEqual([]);
    copies.take(SESSION, doneLine('whole', 3), 0);
    const [seal, ...rest] = sentIn(copies.end(SESSION, ENDED_AT, 1));
    expect(rest).toEqual([]);
    expect(seal).toEqual({
      type: 'record.seal',
      sessionId: SESSION,
      sequence: 1,
      end: { endedAt: ENDED_AT, cutOff: 'too-large' },
    });
  });

  it('measures an event as it writes it again, never as the line printed it', () => {
    // `1e20` is four bytes in the line and comes back 21 bytes long.
    const line = `[${Array.from({ length: 60 }, () => '1e20').join(',')}]`;
    const grown = JSON.parse(line) as unknown;
    expect(line.length).toBeLessThan(400);
    expect(JSON.stringify(grown).length).toBeGreaterThan(1200);
    const copies = connected({ batchMaxBytes: 1000 });
    copies.take(SESSION, headLine(), 0);
    const sent = [
      ...sentIn(copies.take(SESSION, eventLine(grown), 0)),
      ...sentIn(copies.end(SESSION, ENDED_AT, 1)),
    ];
    expect(sent.map((message) => message.type)).toEqual(['record.batch', 'record.seal']);
    expect(sent[0]).toMatchObject({ part: { events: [] } });
    expect(sent[1]).toMatchObject({ end: { cutOff: 'too-large' } });
  });

  it("cuts the copy before a batch would take the record past its cap, as the cell's judge counts it", () => {
    const recordMaxBytes = 2500;
    const copies = connected({ batchMaxBytes: 1000, recordMaxBytes });
    const cell = new Cell();
    let sent: Message[] = [];
    const send = (step: RecordStep) => {
      sent = [...sent, ...sentIn(step)];
      exchange(copies, cell, step, 0);
    };
    send(copies.take(SESSION, headLine(), 0));
    for (let n = 1; n <= 20; n += 1) {
      send(copies.take(SESSION, eventLine(event(n, 'y'.repeat(150))), 0));
    }
    send(copies.end(SESSION, ENDED_AT, 1));
    const batches = sent.filter((message) => message.type === 'record.batch');
    const total = batches.reduce((bytes, batch) => bytes + conversationRecordBatchBytes(batch), 0);
    expect(total).toBeLessThanOrEqual(recordMaxBytes);
    expect(sent.at(-1)).toMatchObject({ type: 'record.seal', end: { cutOff: 'too-large' } });
    // The cell kept every message: nothing it was sent went past the cap.
    expect(cell.copy).toMatchObject({ held: sent.length, sealed: true });
    expect(cell.record().cutOff).toBe('too-large');
  });

  it("ends the copy when its own reader refuses a batch, as one whose head names another session's thread: nothing goes, it is logged, and listed no more", () => {
    const copies = connected();
    copies.take(SESSION, headLine(OTHER), 0);
    copies.take(SESSION, eventLine(event(1)), 0);
    expect(copies.copyingSessionIds()).toEqual([SESSION]);
    const step = copies.tick(WAIT);
    expect(step.send).toEqual([]);
    expect(step.log).toEqual([
      expect.stringMatching(
        new RegExp(
          `^session ${SESSION}: its record's copy is dropped: its record\\.batch 0 is not one the cell reads \\(.*threadId`,
        ),
      ),
    ]);
    expect(copies.copyingSessionIds()).toEqual([]);
    // Its later lines start nothing, its end seals nothing, and then it is forgotten.
    expect(copies.take(SESSION, headLine(), WAIT).send).toEqual([]);
    expect(copies.take(SESSION, eventLine(event(2)), WAIT).send).toEqual([]);
    expect(copies.greeted(WAIT).send).toEqual([]);
    expect(copies.end(SESSION, ENDED_AT, WAIT).send).toEqual([]);
    expect(copies.holds(SESSION)).toBe(false);
  });

  it("keeps each session's lines to its own record", () => {
    const copies = connected();
    copies.take(SESSION, headLine(SESSION), 0);
    copies.take(OTHER, headLine(SESSION), 0);
    copies.take(SESSION, eventLine(event(1)), 0);
    copies.take(OTHER, eventLine(event(9)), 0);
    const sent = sentIn(copies.tick(WAIT));
    // The other session's lines named this session's thread: its own copy ended, and this
    // session's record holds only its own lines.
    expect(sent).toEqual([
      expect.objectContaining({
        sessionId: SESSION,
        part: expect.objectContaining({ events: [event(1)] }),
      }),
    ]);
    expect(copies.copyingSessionIds()).toEqual([SESSION]);
  });

  it('holds what the cell has not acknowledged, and sends it again after each hello, in order, the same text', () => {
    const copies = new RecordCopies();
    copies.take(SESSION, headLine(), 0);
    copies.take(SESSION, eventLine(event(1)), 0);
    // Built while no connection said hello: held, not sent.
    expect(copies.tick(WAIT).send).toEqual([]);
    const hello = copies.greeted(WAIT);
    expect(numbersIn(hello)).toEqual([0]);
    copies.take(SESSION, eventLine(event(2)), WAIT);
    const second = copies.tick(2 * WAIT);
    expect(numbersIn(second)).toEqual([1]);
    copies.closed(2 * WAIT + 1);
    const again = copies.greeted(3 * WAIT);
    expect(again.send).toEqual([...hello.send, ...second.send]);
    // Acks are cumulative.
    copies.answer(ack(0), 3 * WAIT);
    expect(numbersIn(copies.greeted(4 * WAIT))).toEqual([1]);
    copies.answer(ack(1), 4 * WAIT);
    expect(copies.greeted(5 * WAIT).send).toEqual([]);
    expect(copies.copyingSessionIds()).toEqual([SESSION]);
  });

  it("lists a session from its record's head until the cell acknowledges its seal", () => {
    const copies = connected();
    expect(copies.copyingSessionIds()).toEqual([]);
    copies.take(SESSION, headLine(), 0);
    expect(copies.copyingSessionIds()).toEqual([SESSION]);
    copies.tick(WAIT);
    copies.answer(ack(0), WAIT);
    expect(copies.copyingSessionIds()).toEqual([SESSION]);
    expect(numbersIn(copies.end(SESSION, ENDED_AT, WAIT))).toEqual([1]);
    expect(copies.copyingSessionIds()).toEqual([SESSION]);
    // An ack below the seal leaves it held.
    copies.answer(ack(0), WAIT);
    expect(copies.copyingSessionIds()).toEqual([SESSION]);
    copies.answer(ack(1), WAIT);
    expect(copies.copyingSessionIds()).toEqual([]);
    expect(copies.holds(SESSION)).toBe(false);
  });

  it('sends again from the number the cell asks, once per gap', () => {
    const copies = connected();
    copies.take(SESSION, headLine(), 0);
    for (let n = 1; n <= 3; n += 1) {
      copies.take(SESSION, eventLine(event(n)), 0);
      copies.tick(n * WAIT);
    }
    // Batch 0 holds the head and the first event; 1 and 2 an event each.
    copies.answer(ack(0), 4 * WAIT);
    expect(numbersIn(copies.answer(resend(1), 4 * WAIT))).toEqual([1, 2]);
    // The cell asks once for each message it read past the gap: the rest are ignored.
    expect(copies.answer(resend(1), 4 * WAIT).send).toEqual([]);
    expect(copies.answer(resend(1), 4 * WAIT).send).toEqual([]);
    // An ack past it, and a later gap is answered again.
    copies.answer(ack(1), 4 * WAIT);
    expect(numbersIn(copies.answer(resend(2), 4 * WAIT))).toEqual([2]);
  });

  it('copies on through a store that failed: the gap is answered with a resend, and the cell keeps the whole record', () => {
    const copies = connected();
    const cell = new Cell();
    exchange(copies, cell, copies.take(SESSION, headLine(), 0), 0);
    exchange(copies, cell, copies.tick(WAIT), WAIT);
    copies.take(SESSION, eventLine(event(1)), WAIT);
    // Batch 1 is lost to a store that failed; batch 2 comes past the gap.
    cell.failNext = true;
    exchange(copies, cell, copies.tick(2 * WAIT), 2 * WAIT);
    copies.take(SESSION, eventLine(event(2)), 2 * WAIT);
    exchange(copies, cell, copies.tick(3 * WAIT), 3 * WAIT);
    copies.take(SESSION, doneLine('whole', 2), 3 * WAIT);
    exchange(copies, cell, copies.end(SESSION, ENDED_AT, 3 * WAIT), 3 * WAIT);
    expect(copies.holds(SESSION)).toBe(false);
    expect(cell.record()).toMatchObject({ events: [event(1), event(2)], cutOff: null });
  });

  it('drops the copy the cell refuses: nothing more goes, it is logged, and listed no more', () => {
    const copies = connected();
    copies.take(SESSION, headLine(), 0);
    copies.tick(WAIT);
    const step = copies.answer(refused(0), WAIT);
    expect(step.log).toEqual([
      `session ${SESSION}: its record's copy is dropped: the cell refused it at 0 (\`part\` takes the record past its size cap (33554432 bytes))`,
    ]);
    expect(copies.copyingSessionIds()).toEqual([]);
    copies.take(SESSION, eventLine(event(1)), WAIT);
    expect(copies.tick(2 * WAIT).send).toEqual([]);
    expect(copies.greeted(2 * WAIT).send).toEqual([]);
    expect(copies.end(SESSION, ENDED_AT, 2 * WAIT).send).toEqual([]);
    expect(copies.holds(SESSION)).toBe(false);
  });

  it('sends every unacknowledged message again when its answer is overdue, waiting longer each time it is', () => {
    const copies = connected({ batchWaitMs: 0, overdueMs: 1000, overdueMaxMs: 3000 });
    copies.take(SESSION, headLine(), 0);
    expect(numbersIn(copies.tick(0))).toEqual([0]);
    copies.take(SESSION, eventLine(event(1)), 0);
    expect(numbersIn(copies.tick(1))).toEqual([1]);
    const at = (ms: number) => numbersIn(copies.tick(ms));
    expect(at(999)).toEqual([]);
    expect(at(1000)).toEqual([0, 1]);
    // Twice as long: two seconds.
    expect(at(2999)).toEqual([]);
    expect(at(3000)).toEqual([0, 1]);
    // Capped: three seconds at most.
    expect(at(5999)).toEqual([]);
    expect(at(6000)).toEqual([0, 1]);
    expect(at(9000)).toEqual([0, 1]);
    // An ack that moves the copy starts the wait over, from the next message's last send.
    copies.answer(ack(0), 9000);
    expect(at(9999)).toEqual([]);
    expect(at(10_000)).toEqual([1]);
  });

  it('gives a copy up once its oldest message has gone unacknowledged for an hour of time connected, and only connected', () => {
    const copies = new RecordCopies({ limits: { giveUpMs: 1000, overdueMs: 1_000_000 } });
    copies.greeted(0);
    copies.take(SESSION, headLine(), 0);
    copies.tick(WAIT);
    copies.closed(WAIT + 600);
    // Away for a long while: none of it counts.
    expect(copies.tick(WAIT + 100_000)).toEqual({ send: [], log: [] });
    copies.greeted(WAIT + 200_000);
    expect(copies.tick(WAIT + 200_399).log).toEqual([]);
    const step = copies.tick(WAIT + 200_400);
    expect(step.log).toEqual([
      `session ${SESSION}: its record's copy is dropped: the cell did not acknowledge its message 0 within 1 s connected`,
    ]);
    expect(copies.copyingSessionIds()).toEqual([]);
    expect(copies.heldBytes).toBe(0);
  });

  it('gives a copy up rather than send its oldest message more than sixty times', () => {
    expect(RECORD_COPY_LIMITS.sendsMax).toBe(60);
    const copies = new RecordCopies({ limits: { sendsMax: 3 } });
    copies.take(SESSION, headLine(), 0);
    copies.tick(WAIT);
    // A socket that drops and comes back: each hello sends it again.
    expect(numbersIn(copies.greeted(WAIT + 1))).toEqual([0]);
    copies.closed(WAIT + 2);
    expect(numbersIn(copies.greeted(WAIT + 3))).toEqual([0]);
    copies.closed(WAIT + 4);
    expect(numbersIn(copies.greeted(WAIT + 5))).toEqual([0]);
    copies.closed(WAIT + 6);
    const fourth = copies.greeted(WAIT + 7);
    expect(fourth.send).toEqual([]);
    expect(fourth.log).toEqual([
      `session ${SESSION}: its record's copy is dropped: its message 0 went 3 times unacknowledged`,
    ]);
    expect(copies.copyingSessionIds()).toEqual([]);
  });

  it('drops its oldest copies past what the runner may hold, each logged, and keeps the rest', () => {
    const copies = new RecordCopies({ limits: { holdsMaxBytes: 2500 } });
    const big = (n: number) => eventLine(event(n, 'z'.repeat(1000)));
    // No connection: nothing is acknowledged, so everything is held.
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
    expect(copies.copyingSessionIds()).toEqual([OTHER]);
    expect(copies.heldBytes).toBeLessThanOrEqual(2500);
    expect(numbersIn(copies.greeted(2 * WAIT))).toEqual([]);
    expect(sentIn(copies.tick(3 * WAIT))).toEqual([
      expect.objectContaining({ sessionId: OTHER, sequence: 0 }),
    ]);
  });

  it('changes nothing for an answer about a session it holds no copy of, or one past what it built', () => {
    const copies = connected();
    expect(copies.answer(ack(0, OTHER), 0)).toEqual({ send: [], log: [] });
    copies.take(SESSION, headLine(), 0);
    copies.tick(WAIT);
    expect(copies.answer(ack(5), WAIT).log).toEqual([
      `session ${SESSION}: the cell acknowledged its record's message 5, which the runner never built; ignored`,
    ]);
    expect(copies.answer(resend(5), WAIT).send).toEqual([]);
    expect(numbersIn(copies.greeted(WAIT))).toEqual([0]);
  });
});

describe('RecordCopies on a connection: the budget out, and resending', () => {
  /** A batch of about 850 bytes: one event of 700. */
  const sized = (n: number) => eventLine(event(n, 'x'.repeat(700)));

  /** `count` batches of `sessionId`'s record, built at `atMs`, each one event. */
  const backlog = (copies: RecordCopies, sessionId: string, count: number, atMs: number) => {
    const sent: Message[] = [];
    sent.push(...sentIn(copies.take(sessionId, headLine(sessionId), atMs)));
    for (let n = 1; n <= count; n += 1) {
      sent.push(...sentIn(copies.take(sessionId, sized(n), atMs)));
      sent.push(...sentIn(copies.tick(atMs)));
    }
    return sent;
  };

  const ackOf = (sessionId: string, sequence: number): RecordAck => ({
    type: 'record.ack',
    sessionId,
    sequence,
  });

  it('keeps at most its budget out on a connection, and sends the rest as the cell answers', () => {
    expect(RECORD_COPY_LIMITS.inFlightMaxBytes).toBe(16 * 1024 * 1024);
    const copies = new RecordCopies({ limits: { batchWaitMs: 0, inFlightMaxBytes: 2000 } });
    // Built while no socket was open: held, all six.
    expect(backlog(copies, SESSION, 6, 0)).toEqual([]);
    const hello = copies.greeted(10);
    expect(numbersIn(hello)).toEqual([0, 1]);
    expect(copies.inFlight).toBeLessThanOrEqual(2000);
    expect(numbersIn(copies.answer(ack(0), 20))).toEqual([2]);
    expect(numbersIn(copies.answer(ack(1), 30))).toEqual([3]);
    expect(copies.inFlight).toBeLessThanOrEqual(2000);
    expect(numbersIn(copies.answer(ack(3), 40))).toEqual([4, 5]);
    expect(copies.answer(ack(5), 50).send).toEqual([]);
    expect(copies.inFlight).toBe(0);
  });

  it("drains a long disconnect's backlog through a slow cell without sending again what is out", () => {
    const copies = new RecordCopies({
      limits: { batchWaitMs: 0, inFlightMaxBytes: 2000, overdueMs: 1000 },
    });
    backlog(copies, SESSION, 8, 0);
    const sends = new Map<number, number>();
    const count = (step: RecordStep) => {
      for (const sequence of numbersIn(step)) sends.set(sequence, (sends.get(sequence) ?? 0) + 1);
    };
    count(copies.greeted(100_000));
    // The cell answers one message every 900 ms: slower than the overdue wait from the last
    // send, never than the wait from its last answer.
    let now = 100_000;
    for (let sequence = 0; sequence < 8; sequence += 1) {
      now += 900;
      count(copies.tick(now));
      count(copies.answer(ack(sequence), now));
    }
    expect([...sends.entries()]).toEqual(Array.from({ length: 8 }, (_, index) => [index, 1]));
    expect(copies.inFlight).toBe(0);
    expect(copies.heldBytes).toBe(0);
  });

  it("sends a copy's message again once the cell has said nothing for the overdue wait since its last answer", () => {
    const copies = new RecordCopies({
      limits: { batchWaitMs: 0, overdueMs: 1000, overdueMaxMs: 1000 },
    });
    copies.greeted(0);
    backlog(copies, SESSION, 2, 0);
    backlog(copies, OTHER, 1, 0);
    // Out in that order: this session's 0 and 1, then the other's 0.
    copies.answer(ack(0), 900);
    expect(copies.tick(1800).send).toEqual([]);
    copies.answer(ack(1), 1800);
    // The other's message went before the cell's last answer: its wait counts from that answer.
    expect(copies.tick(2799).send).toEqual([]);
    expect(sentIn(copies.tick(2800))).toEqual([
      expect.objectContaining({ sessionId: OTHER, sequence: 0 }),
    ]);
  });

  it('sends again at once a message the cell read past and never answered', () => {
    const copies = connected({ batchWaitMs: 0 });
    backlog(copies, SESSION, 1, 0);
    backlog(copies, OTHER, 1, 0);
    // The cell answers the other session's message, read after this one's: this one was lost
    // (its store failed, say), and goes again with no wait.
    const step = copies.answer(ackOf(OTHER, 0), 10);
    expect(sentIn(step)).toEqual([expect.objectContaining({ sessionId: SESSION, sequence: 0 })]);
    // Not a message read before the answered one: an answer to it does not send the other again.
    expect(copies.answer(ack(0), 20).send).toEqual([]);
  });

  it('sends a message larger than the budget alone, once nothing else is out', () => {
    const copies = new RecordCopies({ limits: { batchWaitMs: 0, inFlightMaxBytes: 500 } });
    backlog(copies, SESSION, 3, 0);
    expect(numbersIn(copies.greeted(1))).toEqual([0]);
    expect(numbersIn(copies.answer(ack(0), 2))).toEqual([1]);
    expect(numbersIn(copies.answer(ack(1), 3))).toEqual([2]);
  });

  it('sends again only within the budget after a resend, and after a hello', () => {
    const copies = new RecordCopies({ limits: { batchWaitMs: 0, inFlightMaxBytes: 2000 } });
    backlog(copies, SESSION, 4, 0);
    expect(numbersIn(copies.greeted(1))).toEqual([0, 1]);
    // A gap at 0: both are out no more, and go again within the budget.
    expect(numbersIn(copies.answer(resend(0), 2))).toEqual([0, 1]);
    copies.closed(3);
    expect(copies.inFlight).toBe(0);
    expect(numbersIn(copies.greeted(4))).toEqual([0, 1]);
  });
});

describe("RecordCopies and the runner's secrets", () => {
  const GIT_TOKEN = 'ghp_sprocketGitToken0123';
  const API_KEY = 'sk-ant-sprocket-0123';
  // One JSON has to escape, and a URL encodes.
  const ODD = String.raw`odd"secret\sprocket/0123`;
  const SECRETS = [GIT_TOKEN, API_KEY, ODD];

  it('takes them out of every string and key of what a record line carries, before anything is held, and keeps the JSON whole', () => {
    const copies = new RecordCopies({ secrets: SECRETS });
    copies.greeted(0);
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
    const sent: string[] = [];
    const say = (step: RecordStep) => sent.push(...step.send);
    say(copies.take(SESSION, headLine(), 0));
    say(copies.take(SESSION, eventLine(leaky), 0));
    say(copies.take(SESSION, eventLine(clean), 0));
    say(
      copies.take(
        SESSION,
        documentLine({ ...DOCUMENT, attachmentId: `attachment-${GIT_TOKEN}` }),
        0,
      ),
    );
    say(copies.take(SESSION, doneLine('whole', 2, 1), 0));
    say(copies.end(SESSION, ENDED_AT, 1));
    const text = sent.join('\n');
    for (const secret of SECRETS) {
      expect(text).not.toContain(secret);
      expect(text).not.toContain(JSON.stringify(secret).slice(1, -1));
      expect(text).not.toContain(encodeURIComponent(secret));
    }
    const [batch, seal] = sentIn({ send: sent, log: [] });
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

  it('measures what it holds after the scrub', () => {
    const long = 'S'.repeat(900);
    const copies = new RecordCopies({ limits: { batchMaxBytes: 1000 }, secrets: [long] });
    copies.greeted(0);
    copies.take(SESSION, headLine(), 0);
    // As printed it fits in no batch; scrubbed, beside the head.
    copies.take(SESSION, eventLine({ text: long }), 0);
    copies.take(SESSION, doneLine('whole', 1), 0);
    const [batch, seal] = sentIn(copies.end(SESSION, ENDED_AT, 1));
    expect(batch).toMatchObject({ sequence: 0, part: { events: [{ text: '[redacted]' }] } });
    expect(seal).toMatchObject({ sequence: 1, end: { cutOff: null } });
  });

  it("ends the copy of a head whose thread held a secret, which then names no session's", () => {
    const copies = new RecordCopies({ secrets: [SESSION] });
    copies.greeted(0);
    copies.take(SESSION, headLine(), 0);
    const step = copies.tick(WAIT);
    expect(step.send).toEqual([]);
    expect(step.log.join('\n')).toContain('threadId');
    expect(copies.copyingSessionIds()).toEqual([]);
  });
});
