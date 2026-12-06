import {
  conversationRecordBatchBytes,
  conversationRecordHead,
  EMPTY_CONVERSATION_RECORD_COPY,
  gatherAppDocumentTexts,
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
import { utf8Length } from './runnerDecisions.ts';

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
 * store that failed would, answering nothing, and `loses` each message it names.
 */
class Cell {
  copy: ConversationRecordCopy = EMPTY_CONVERSATION_RECORD_COPY;
  readonly kept: Message[] = [];
  failNext = false;
  loses: (message: Message) => boolean = () => false;

  receive(messages: readonly Message[]): Array<RecordAck | RecordResend | RecordRefusal> {
    const answers: Array<RecordAck | RecordResend | RecordRefusal> = [];
    for (const message of messages) {
      if (this.failNext) {
        this.failNext = false;
        continue;
      }
      if (this.loses(message)) continue;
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

  it('lets a copy go without a word to the cell once its session is let go, freeing what it held', () => {
    const copies = connected();
    copies.take(SESSION, headLine(), 0);
    copies.take(SESSION, eventLine(event(1)), 0);
    expect(sentIn(copies.tick(WAIT))).toHaveLength(1);
    copies.take(OTHER, headLine(OTHER), WAIT);
    expect(copies.inFlight).toBeGreaterThan(0);
    const step = copies.abandon(SESSION, WAIT + 1);
    expect(step.send).toEqual([]);
    expect(step.log).toEqual([
      `session ${SESSION}: its record's copy is dropped: its session was let go to another runner`,
    ]);
    expect(copies.inFlight).toBe(0);
    expect(copies.holds(SESSION)).toBe(false);
    expect(copies.copyingSessionIds()).toEqual([OTHER]);
    // Nothing more of it is taken or sent, its end included, and letting it go again says nothing.
    expect(copies.take(SESSION, eventLine(event(2)), WAIT + 2).send).toEqual([]);
    expect(copies.end(SESSION, ENDED_AT, WAIT + 3).send).toEqual([]);
    expect(copies.abandon(SESSION, WAIT + 4)).toEqual({ send: [], log: [] });
    expect(sentIn(copies.tick(WAIT * 3)).map((message) => message.sessionId)).toEqual([OTHER]);
    expect(copies.holds(SESSION)).toBe(false);
  });

  it('lets go a copy dropped while its session ran, once that session is let go', () => {
    const copies = connected();
    copies.take(SESSION, headLine(), 0);
    copies.answer({ type: 'record.refused', sessionId: SESSION, sequence: 0, reason: 'no' }, 0);
    expect(copies.holds(SESSION)).toBe(true);
    expect(copies.abandon(SESSION, 1).send).toEqual([]);
    expect(copies.holds(SESSION)).toBe(false);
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

  it('probes a copy whose ack is overdue with its newest message out, alone, waiting longer each time', () => {
    const copies = connected({ batchWaitMs: 0, overdueMs: 1000, overdueMaxMs: 3000 });
    copies.take(SESSION, headLine(), 0);
    expect(numbersIn(copies.tick(0))).toEqual([0]);
    copies.take(SESSION, eventLine(event(1)), 0);
    expect(numbersIn(copies.tick(1))).toEqual([1]);
    const at = (ms: number) => numbersIn(copies.tick(ms));
    expect(at(999)).toEqual([]);
    // The probe: the newest alone. The other is still out, and each is counted once.
    const out = copies.inFlight;
    expect(at(1000)).toEqual([1]);
    expect(copies.inFlight).toBe(out);
    // Twice as long: two seconds.
    expect(at(2999)).toEqual([]);
    expect(at(3000)).toEqual([1]);
    // Capped: three seconds at most.
    expect(at(5999)).toEqual([]);
    expect(at(6000)).toEqual([1]);
    expect(at(9000)).toEqual([1]);
    // An ack that moves the copy starts the wait over, from the ack.
    copies.answer(ack(0), 9500);
    expect(at(10_499)).toEqual([]);
    expect(at(10_500)).toEqual([1]);
  });

  it('probes, while a resend it acted on is in force, with the message that resend asked for, and leaves the resend in force', () => {
    const copies = connected({ batchWaitMs: 0, overdueMs: 1000 });
    copies.take(SESSION, headLine(), 0);
    for (let n = 1; n <= 3; n += 1) {
      copies.take(SESSION, eventLine(event(n)), 0);
      copies.tick(0);
    }
    copies.answer(ack(0), 10);
    // A gap at 1, sent again. The cell's later resends from 1 are ignored, as each message it read
    // past the gap asks once.
    expect(numbersIn(copies.answer(resend(1), 20))).toEqual([1, 2]);
    expect(copies.answer(resend(1), 30).send).toEqual([]);
    // A resend the runner ignored is no ack: the probe counts from the resend's send. It is the
    // message the cell asked for, which it holds every message below, so it answers with an ack.
    expect(copies.tick(1019).send).toEqual([]);
    expect(numbersIn(copies.tick(1020))).toEqual([1]);
    // The resend stays in force: one from 1 may answer a message read past the gap before it went
    // again, still on its way, and is ignored.
    expect(copies.answer(resend(1), 1030).send).toEqual([]);
    copies.answer(ack(2), 1050);
    expect(copies.inFlight).toBe(0);
  });

  it('copies on when what a resend sent again was lost too: the probe brings the message asked for, the next the newest, whose resend is acted on', () => {
    const copies = connected({ batchWaitMs: 0, overdueMs: 1000 });
    const cell = new Cell();
    // Batch 1 is lost, and lost again when the gap's resend brings it.
    let losses = 2;
    cell.loses = (message) => message.sequence === 1 && losses-- > 0;
    copies.take(SESSION, headLine(), 0);
    for (let n = 1; n <= 3; n += 1) {
      copies.take(SESSION, eventLine(event(n)), 0);
      exchange(copies, cell, copies.tick(0), 0);
    }
    copies.take(SESSION, doneLine('whole', 3), 0);
    exchange(copies, cell, copies.end(SESSION, ENDED_AT, 0), 0);
    expect(losses).toBe(0);
    // Batch 1 alone, which the cell keeps.
    const first = copies.tick(1000);
    expect(numbersIn(first)).toEqual([1]);
    exchange(copies, cell, first, 1000);
    // Batch 2 and the seal came past the gap: the newest, answered with a resend from 2, which
    // sends both again.
    const second = copies.tick(2000);
    expect(numbersIn(second)).toEqual([3]);
    exchange(copies, cell, second, 2000);
    expect(copies.holds(SESSION)).toBe(false);
    expect(cell.record()).toMatchObject({ events: [event(1), event(2), event(3)], cutOff: null });
  });

  it('probes one copy at a time, oldest first, and passes the probe on to the next overdue copy at each round the cell gives no answer about', () => {
    const copies = connected({ batchWaitMs: 0, overdueMs: 1000, overdueMaxMs: 10_000 });
    copies.take(SESSION, headLine(SESSION), 0);
    copies.take(OTHER, headLine(OTHER), 0);
    copies.tick(0);
    const probed = (ms: number) => sentIn(copies.tick(ms)).map((message) => message.sessionId);
    // Both overdue: the oldest copy is probed, alone, and nothing more until its round ends,
    // twice the wait later.
    expect(probed(1000)).toEqual([SESSION]);
    expect(probed(2999)).toEqual([]);
    // No answer by then: the probe passes on to the other, its round twice as long again.
    expect(probed(3000)).toEqual([OTHER]);
    expect(probed(6999)).toEqual([]);
    expect(probed(7000)).toEqual([SESSION]);
    // The cell answers about the copy probed: the next overdue copy's turn, at once.
    copies.answer(ack(0, SESSION), 7100);
    expect(probed(7100)).toEqual([OTHER]);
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

  it("counts a copy's overdue wait from the cell's last answer about it, never about another copy", () => {
    const copies = new RecordCopies({
      limits: { batchWaitMs: 0, overdueMs: 1000, overdueMaxMs: 1000 },
    });
    copies.greeted(0);
    backlog(copies, SESSION, 2, 0);
    backlog(copies, OTHER, 1, 0);
    // Out in that order: this session's 0 and 1, then the other's 0.
    copies.answer(ack(0), 900);
    expect(copies.tick(999).send).toEqual([]);
    // The cell answered this session's copy, not the other's, whose message may have been lost
    // (a store that failed, say): it goes again, alone, though the cell keeps answering this one.
    expect(sentIn(copies.tick(1000))).toEqual([
      expect.objectContaining({ sessionId: OTHER, sequence: 0 }),
    ]);
    expect(copies.answer(ack(1), 1800)).toEqual({ send: [], log: [] });
    expect(copies.tick(1999).send).toEqual([]);
    expect(sentIn(copies.tick(2000))).toEqual([
      expect.objectContaining({ sessionId: OTHER, sequence: 0 }),
    ]);
    // Never this session's again: the cell answered it.
    expect(copies.tick(2799).send).toEqual([]);
  });

  it('sends nothing again for a message the cell read past and never answered, but probes it once its ack is overdue', () => {
    const copies = connected({ batchWaitMs: 0, overdueMs: 1000 });
    backlog(copies, SESSION, 1, 0);
    backlog(copies, OTHER, 1, 0);
    // The cell answers the other session's messages, read after this one's. This one may have
    // been lost, or may still wait in the cell's queue behind a message it sent again: the answer
    // cannot tell, so nothing goes at once.
    expect(copies.answer(ackOf(OTHER, 0), 10)).toEqual({ send: [], log: [] });
    expect(copies.tick(999).send).toEqual([]);
    expect(sentIn(copies.tick(1000))).toEqual([
      expect.objectContaining({ sessionId: SESSION, sequence: 0 }),
    ]);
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

describe("RecordCopies and an app document's bytes", () => {
  it('carries its chunks unchanged in the batch after its entry, for the cell to join by hash', () => {
    const copies = connected();
    const sent: string[] = [];
    const say = (step: RecordStep) => sent.push(...step.send);
    say(copies.take(SESSION, headLine(), 0));
    say(copies.take(SESSION, eventLine(event(1)), 0));
    say(copies.take(SESSION, documentLine(), 0));
    say(copies.take(SESSION, chunkLine(0, '<!doctype html><p>Sprocket'), 0));
    say(copies.take(SESSION, chunkLine(1, '’s catalog</p>'), 0));
    say(copies.take(SESSION, doneLine('whole', 1, 1), 0));
    say(copies.end(SESSION, ENDED_AT, 1));
    const [batch, seal] = sentIn({ send: sent, log: [] });
    if (batch?.type !== 'record.batch') throw new Error('no batch');
    expect(batch.part.appDocuments).toEqual([DOCUMENT]);
    expect(gatherAppDocumentTexts([batch.part]).get(DOCUMENT.sha256)).toEqual({
      ok: true,
      value: '<!doctype html><p>Sprocket’s catalog</p>',
    });
    // Chunks are not lines the host counts: the record is whole.
    expect(seal).toMatchObject({ type: 'record.seal', end: { cutOff: null } });
    // A batch with no chunk carries no key for them, as before.
    expect(sent.join('\n').match(/appDocumentChunks/g)).toHaveLength(1);
  });

  it('leaves out a chunk that fits in no batch, and the copy goes on', () => {
    const copies = connected({ batchMaxBytes: 600, batchWaitMs: 0 });
    const sent: string[] = [];
    const say = (step: RecordStep) => {
      sent.push(...step.send);
      return step;
    };
    say(copies.take(SESSION, headLine(), 0));
    say(copies.take(SESSION, documentLine(), 0));
    const big = say(copies.take(SESSION, chunkLine(0, 'x'.repeat(700)), 0));
    expect(big.log.join('\n')).toContain('fits in no batch');
    say(copies.take(SESSION, eventLine(event(2)), 0));
    say(copies.take(SESSION, doneLine('whole', 1, 1), 0));
    say(copies.end(SESSION, ENDED_AT, 1));
    const messages = sentIn({ send: sent, log: [] });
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

  it("never changes a chunk of a document's bytes: one that holds a secret, alone or across two chunks, is left out", () => {
    const copies = new RecordCopies({ secrets: SECRETS });
    copies.greeted(0);
    const sent: string[] = [];
    const logged: string[] = [];
    const say = (step: RecordStep) => {
      sent.push(...step.send);
      logged.push(...step.log);
    };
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
    const text = sent.join('\n');
    expect(text).not.toContain(API_KEY);
    expect(text).not.toContain(GIT_TOKEN.slice(half));
    expect(logged.filter((line) => line.includes('holds a secret'))).toHaveLength(2);
    const parts = sentIn({ send: sent, log: [] }).flatMap((message) =>
      message.type === 'record.batch' ? [message.part] : [],
    );
    // The first half went, but its document's bytes never come whole: the cell leaves it out.
    const texts = gatherAppDocumentTexts(parts);
    expect(texts.get(DOCUMENT.sha256)).toBeUndefined();
    expect(texts.get(other)).toEqual({ ok: true, value: `<p>${GIT_TOKEN.slice(0, half)}` });
  });

  it("holds a chunk's tail only until its document's last chunk, and counts it while it does", () => {
    // Beside a runner with no secret, which keeps no tail, the difference is the tail alone.
    const plain = new RecordCopies();
    const guarded = new RecordCopies({ secrets: SECRETS });
    const both = (line: RecordLine) => {
      plain.take(SESSION, line, 0);
      guarded.take(SESSION, line, 0);
    };
    const tails = () => guarded.heldBytes - plain.heldBytes;
    plain.greeted(0);
    guarded.greeted(0);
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
    const copies = new RecordCopies({ secrets: SECRETS });
    copies.greeted(0);
    const sent: string[] = [];
    const logged: string[] = [];
    const say = (step: RecordStep) => {
      sent.push(...step.send);
      logged.push(...step.log);
    };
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
    const parts = sentIn({ send: sent, log: [] }).flatMap((message) =>
      message.type === 'record.batch' ? [message.part] : [],
    );
    expect(parts.flatMap((part) => part.appDocumentChunks ?? [])).toEqual([]);
    expect(parts.flatMap((part) => part.events)).toEqual([event(1), event(2)]);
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

describe("RecordCopies against a cell that reads all of a runner's sockets in one queue", {
  timeout: 30_000,
}, () => {
  /**
   * cloud-api's `RUNNER_QUEUED_MAX_BYTES`: the most of one runner's frames that wait in the cell's
   * queue, across all its sockets, three times the runner's budget out on a connection. Past it
   * the cell closes the socket (4001).
   */
  const CELL_QUEUED_MAX_BYTES = 3 * RECORD_COPY_LIMITS.inFlightMaxBytes;
  const MIB = 1024 * 1024;
  const HELLO_BYTES = 4096;
  const TICK = 250;
  const SESSIONS = ['session-sprocket-1', 'session-sprocket-2', 'session-sprocket-3'];
  /** An event of 200 KiB: a batch holds about twenty. */
  const large = (n: number) => eventLine(event(n, 'x'.repeat(200 * 1024)));

  type Answer = RecordAck | RecordResend | RecordRefusal;

  /**
   * The cell as cloud-api runs it: every frame of every socket of the runner in one queue, handled
   * in the order it came at `bytesPerMs`, each record message judged by the protocol's judge over
   * the copy it holds, and answered on the socket it came on. What waits is counted across the
   * sockets. `stalled` holds the queue still (a store that hangs); `storesFail` keeps nothing and
   * answers nothing (its database down).
   */
  class QueueCell {
    private readonly records = new Map<string, { copy: ConversationRecordCopy; kept: Message[] }>();
    private readonly queue: Array<{ socket: number; text: string | null; bytes: number }> = [];
    private credit = 0;
    queuedBytes = 0;
    maxQueuedBytes = 0;
    stalled: (nowMs: number) => boolean = () => false;
    storesFail: (nowMs: number, message: Message) => boolean = () => false;

    private readonly bytesPerMs: number;

    constructor(bytesPerMs: number) {
      this.bytesPerMs = bytesPerMs;
    }

    /** A frame the runner sent on `socket`: a record message's JSON, or null for its hello. */
    enqueue(socket: number, text: string | null): void {
      const bytes = text === null ? HELLO_BYTES : utf8Length(text);
      this.queue.push({ socket, text, bytes });
      this.queuedBytes += bytes;
      this.maxQueuedBytes = Math.max(this.maxQueuedBytes, this.queuedBytes);
    }

    work(ms: number, nowMs: number): Array<{ socket: number; answer: Answer }> {
      if (this.stalled(nowMs)) return [];
      this.credit += ms * this.bytesPerMs;
      const answers: Array<{ socket: number; answer: Answer }> = [];
      for (let frame = this.queue[0]; frame !== undefined; frame = this.queue[0]) {
        if (frame.bytes > this.credit) break;
        this.queue.shift();
        this.credit -= frame.bytes;
        this.queuedBytes -= frame.bytes;
        const answer = frame.text === null ? null : this.judge(frame.text, nowMs);
        if (answer !== null) answers.push({ socket: frame.socket, answer });
      }
      if (this.queue.length === 0) this.credit = 0;
      return answers;
    }

    private judge(text: string, nowMs: number): Answer | null {
      const [message] = sentIn({ send: [text], log: [] });
      if (message === undefined) throw new Error('no message');
      const record = this.records.get(message.sessionId) ?? {
        copy: EMPTY_CONVERSATION_RECORD_COPY,
        kept: [],
      };
      this.records.set(message.sessionId, record);
      // A database that is down keeps nothing and answers nothing: the cell cannot read the copy.
      if (this.storesFail(nowMs, message)) return null;
      const held =
        !record.copy.sealed && message.sequence < record.copy.held
          ? (record.kept[message.sequence] ?? null)
          : null;
      const step = judgeConversationRecordMessage(record.copy, message, held);
      if (step.kind === 'keep') record.kept.push(message);
      if (step.kind !== 'repeat' && step.kind !== 'ahead') record.copy = step.copy;
      return step.answer;
    }

    /** How many events the record holds, once it is sealed whole; null before. */
    eventsSealed(sessionId: string): number | null {
      const record = this.records.get(sessionId);
      const seal = record?.kept.find((message) => message.type === 'record.seal');
      if (record === undefined || seal?.type !== 'record.seal') return null;
      const parts = record.kept.flatMap((message) =>
        message.type === 'record.batch' ? [message.part] : [],
      );
      const sealed = sealConversationRecordParts({ parts, end: seal.end });
      if (!sealed.ok || sealed.value.record.cutOff !== null) return null;
      return sealed.value.record.events.length;
    }
  }

  type Runner = {
    print(sessionId: string, line: RecordLine): void;
    end(sessionId: string): void;
    connect(): void;
    drop(): void;
  };

  /**
   * Runs the copies against `cell` from 0 to `untilMs`, a tick every 250 ms: `at` does what
   * happens at each moment (lines printed, sessions ended, the socket dropped or dialled again),
   * then time moves the copies and the cell answers what it handled. Answers that come for a
   * socket that closed are lost, as they are on a real socket. Answers how many messages the
   * runner sent, how many of those were sent again, and the most times one message was sent.
   * The runner logs nothing, unless `logged` is given to gather what it logs.
   */
  const simulate = (
    cell: QueueCell,
    untilMs: number,
    at: (runner: Runner, nowMs: number) => void,
    logged?: string[],
  ) => {
    const copies = new RecordCopies();
    let socket = 0;
    let open = false;
    let now = 0;
    let sends = 0;
    const messages = new Map<string, number>();
    const send = (step: RecordStep) => {
      if (logged === undefined) expect(step.log).toEqual([]);
      else logged.push(...step.log);
      if (step.send.length > 0) expect(open).toBe(true);
      for (const text of step.send) {
        sends += 1;
        // Which message, by how its JSON starts (its type, session and number): reading
        // megabytes again here would only slow the test down. The cell reads each one whole.
        const key = text.slice(0, text.indexOf(',', text.indexOf('"sequence":')));
        messages.set(key, (messages.get(key) ?? 0) + 1);
        cell.enqueue(socket, text);
      }
    };
    const runner: Runner = {
      print: (sessionId, line) => send(copies.take(sessionId, line, now)),
      end: (sessionId) => send(copies.end(sessionId, ENDED_AT, now)),
      connect: () => {
        socket += 1;
        open = true;
        cell.enqueue(socket, null);
        send(copies.greeted(now));
      },
      drop: () => {
        open = false;
        copies.closed(now);
      },
    };
    for (now = 0; now <= untilMs; now += TICK) {
      at(runner, now);
      send(copies.tick(now));
      for (const { socket: on, answer } of cell.work(TICK, now)) {
        if (open && on === socket) send(copies.answer(answer, now));
      }
    }
    expect(copies.heldBytes).toBe(0);
    return {
      sent: messages.size,
      again: sends - messages.size,
      mostSends: Math.max(0, ...messages.values()),
      sentThrice: [...messages.values()].filter((times) => times >= 3).length,
    };
  };

  /** Each session prints its head, `events` events of 200 KiB and its last word. */
  const printAll = (runner: Runner, events: number) => {
    for (const sessionId of SESSIONS) {
      runner.print(sessionId, headLine(sessionId));
      for (let n = 1; n <= events; n += 1) runner.print(sessionId, large(n));
      runner.print(sessionId, doneLine('whole', events));
    }
  };
  const endAll = (runner: Runner) => {
    for (const sessionId of SESSIONS) runner.end(sessionId);
  };

  it('keeps the cap three times the budget, as cloud-api has it', () => {
    expect(CELL_QUEUED_MAX_BYTES).toBe(48 * MIB);
  });

  it.each([
    ['half a minute', 31_000],
    ['four minutes', 240_000],
    ['twenty minutes', 1_200_000],
  ])(
    'copies a full window through a queue that does not move for %s: one probe a round, never the window',
    (_what, stallMs) => {
      const cell = new QueueCell(4 * 1024);
      cell.stalled = (nowMs) => nowMs >= 1000 && nowMs < 1000 + stallMs;
      const { sent, again } = simulate(cell, stallMs + 60_000, (runner, nowMs) => {
        if (nowMs === 0) runner.connect();
        // Over a window of batches, each about 4 MiB, out before the queue stops.
        if (nowMs === 1000) printAll(runner, 40);
        // The sessions end once it moves again, so the newest out stays a batch of 4 MiB.
        if (nowMs === stallMs + 2000) endAll(runner);
      });
      // While it does not move, one copy is probed, at 30 s, 90 s, 210 s, 450 s, then every five
      // minutes; once it moves, each other copy whose ack is overdue is probed once, in turn.
      let rounds = 0;
      for (let probeAt = 30_000, wait = 60_000; probeAt < stallMs; probeAt += wait) {
        rounds += 1;
        if (rounds > 1) wait = Math.min(wait * 2, RECORD_COPY_LIMITS.overdueMaxMs);
      }
      expect(again).toBeLessThanOrEqual(rounds + SESSIONS.length - 1);
      expect(cell.maxQueuedBytes).toBeLessThanOrEqual(
        RECORD_COPY_LIMITS.inFlightMaxBytes + rounds * RECORD_COPY_LIMITS.batchMaxBytes + MIB,
      );
      expect(cell.maxQueuedBytes).toBeLessThanOrEqual(CELL_QUEUED_MAX_BYTES);
      for (const sessionId of SESSIONS) expect(cell.eventsSealed(sessionId)).toBe(40);
      expect(sent).toBeGreaterThan(SESSIONS.length * 2);
    },
  );

  it('copies a full window through a stalled queue the socket drops and dials again in, within the cap', () => {
    const cell = new QueueCell(4 * 1024);
    cell.stalled = (nowMs) => nowMs >= 1000 && nowMs < 121_000;
    simulate(cell, 300_000, (runner, nowMs) => {
      if (nowMs === 0) runner.connect();
      if (nowMs === 1000) printAll(runner, 40);
      // The socket drops while the queue holds its frames, which stay there, counted, and the
      // next one sends the window again.
      if (nowMs === 40_000) runner.drop();
      if (nowMs === 41_000) runner.connect();
      if (nowMs === 125_000) endAll(runner);
    });
    expect(cell.maxQueuedBytes).toBeGreaterThan(2 * RECORD_COPY_LIMITS.inFlightMaxBytes - 2 * MIB);
    expect(cell.maxQueuedBytes).toBeLessThanOrEqual(CELL_QUEUED_MAX_BYTES);
    for (const sessionId of SESSIONS) expect(cell.eventsSealed(sessionId)).toBe(40);
  });

  it.each([
    ['at 1 MiB/s', 1024],
    ['at 256 KiB/s', 256],
  ])(
    "drains a disconnect's backlog of more than the cap through a slow cell %s",
    (_what, bytesPerMs) => {
      const cell = new QueueCell(bytesPerMs);
      const { again } = simulate(cell, 900_000, (runner, nowMs) => {
        if (nowMs === 1000) printAll(runner, 84);
        if (nowMs === 2000) endAll(runner);
        if (nowMs === 60_000) runner.connect();
      });
      expect(cell.maxQueuedBytes).toBeLessThanOrEqual(
        RECORD_COPY_LIMITS.inFlightMaxBytes + again * RECORD_COPY_LIMITS.batchMaxBytes + MIB,
      );
      expect(cell.maxQueuedBytes).toBeLessThanOrEqual(CELL_QUEUED_MAX_BYTES);
      for (const sessionId of SESSIONS) expect(cell.eventsSealed(sessionId)).toBe(84);
    },
  );

  /** Three sessions print an event a second, one for three minutes, the others for ten seconds. */
  const steady = (runner: Runner, nowMs: number) => {
    if (nowMs === 0) {
      runner.connect();
      for (const sessionId of SESSIONS) runner.print(sessionId, headLine(sessionId));
    }
    const second = nowMs / 1000;
    if (!Number.isInteger(second) || second < 1) return;
    for (const [index, sessionId] of SESSIONS.entries()) {
      const last = index === 0 ? 180 : 10;
      if (second <= last) runner.print(sessionId, eventLine(event(second)));
      if (second === last) {
        runner.print(sessionId, doneLine('whole', last));
        runner.end(sessionId);
      }
    }
  };

  it('copies every record whole through a store that failed once, sending again only what it lost', () => {
    const cell = new QueueCell(16 * 1024);
    let failed = false;
    cell.storesFail = (_nowMs, message) => {
      if (failed || message.sessionId !== SESSIONS[0] || message.sequence !== 5) return false;
      failed = true;
      return true;
    };
    const { sent, again } = simulate(cell, 300_000, steady);
    expect(failed).toBe(true);
    // The gap's resend: what was out of that copy past it, a second's batch or two.
    expect(again).toBeLessThanOrEqual(3);
    expect(sent).toBeGreaterThan(90);
    expect(cell.eventsSealed(SESSIONS[0] ?? '')).toBe(180);
    expect(cell.eventsSealed(SESSIONS[1] ?? '')).toBe(10);
    expect(cell.eventsSealed(SESSIONS[2] ?? '')).toBe(10);
  });

  it('copies every record whole through two minutes of a database that is down, soon after it is back', () => {
    const cell = new QueueCell(16 * 1024);
    cell.storesFail = (nowMs) => nowMs >= 5000 && nowMs < 125_000;
    // Three probes go while it is down, at 36 s, 96 s and 216 s; the copies that stopped during
    // it follow, one after another, once one is answered.
    simulate(cell, 240_000, steady);
    expect(cell.maxQueuedBytes).toBeLessThanOrEqual(RECORD_COPY_LIMITS.inFlightMaxBytes);
    expect(cell.eventsSealed(SESSIONS[0] ?? '')).toBe(180);
    expect(cell.eventsSealed(SESSIONS[1] ?? '')).toBe(10);
    expect(cell.eventsSealed(SESSIONS[2] ?? '')).toBe(10);
  });

  it('copies whole, within minutes, a record that lost only its newest message, beside an older one whose store always fails', () => {
    const [failing = '', other = ''] = SESSIONS;
    const cell = new QueueCell(16 * 1024);
    // Every message of the first copy is lost, and the other's seal once: nothing comes after
    // it to show the gap, so only a probe of it can bring it back.
    let sealLost = false;
    cell.storesFail = (_nowMs, message) => {
      if (message.sessionId === failing) return true;
      if (message.sessionId !== other || message.type !== 'record.seal' || sealLost) return false;
      sealLost = true;
      return true;
    };
    const logged: string[] = [];
    let wholeAt: number | null = null;
    simulate(
      cell,
      RECORD_COPY_LIMITS.giveUpMs + 60_000,
      (runner, nowMs) => {
        if (nowMs === 0) {
          runner.connect();
          // The two sessions end together, the failing one's head first.
          for (const sessionId of [failing, other]) {
            runner.print(sessionId, headLine(sessionId));
            for (let n = 1; n <= 3; n += 1) runner.print(sessionId, eventLine(event(n)));
            runner.print(sessionId, doneLine('whole', 3));
          }
          for (const sessionId of [failing, other]) runner.end(sessionId);
        }
        if (wholeAt === null && cell.eventsSealed(other) === 3) wholeAt = nowMs;
      },
      logged,
    );
    expect(sealLost).toBe(true);
    // The first probe went to the older copy, at 30 s, and had no answer by its round's end at
    // 90 s: the probe passed on, and the seal went again.
    expect(wholeAt).toBeGreaterThanOrEqual(90_000);
    expect(wholeAt).toBeLessThan(91_000);
    // The failing copy is probed in its turn until it is given up at the hour.
    expect(cell.eventsSealed(failing)).toBeNull();
    expect(logged).toEqual([
      `session ${failing}: its record's copy is dropped: the cell did not acknowledge its message 0 within ${RECORD_COPY_LIMITS.giveUpMs / 1000} s connected`,
    ]);
  });

  it('copies every record whole through a store that failed once in a cell slower than 0.5 MiB/s, its resends still queued when the probe goes', () => {
    const [first = ''] = SESSIONS;
    // 250 KiB/s.
    const cell = new QueueCell(256);
    let failed = false;
    cell.storesFail = (_nowMs, message) => {
      if (failed || message.sessionId !== first || message.sequence !== 2) return false;
      failed = true;
      return true;
    };
    const { again, mostSends, sentThrice } = simulate(cell, 900_000, (runner, nowMs) => {
      if (nowMs === 0) {
        runner.connect();
        runner.print(first, headLine(first));
      }
      // The first session prints five events of 200 KiB a second for twenty seconds: a batch of
      // 2 MiB every two seconds, which the cell takes 8 s to read, so a window is a minute of its
      // work.
      const second = nowMs / 1000;
      if (Number.isInteger(second) && second >= 1 && second <= 20) {
        for (let n = 1; n <= 5; n += 1) runner.print(first, large((second - 1) * 5 + n));
      }
      if (nowMs === 20_000) runner.print(first, doneLine('whole', 100));
      if (nowMs === 22_000) {
        runner.end(first);
        for (const sessionId of SESSIONS.slice(1)) {
          runner.print(sessionId, headLine(sessionId));
          for (let n = 1; n <= 20; n += 1) runner.print(sessionId, large(n));
          runner.print(sessionId, doneLine('whole', 20));
          runner.end(sessionId);
        }
      }
    });
    expect(failed).toBe(true);
    // The gap is found (batch 3 read past it) 16 s after batch 1's ack, before any probe, and the
    // batches from 2 go again; the cell is still reading the first sends past the gap, each
    // answered with a resend from 2, when the probe goes 30 s later. The probe brings batch 2
    // alone, and the resend stays in force, so those answers send nothing again: one message goes
    // a third time, the probe, and the window never does (its first sends and its resends, under
    // two windows, are the most the cell's queue holds).
    expect(mostSends).toBe(3);
    expect(sentThrice).toBe(1);
    expect(again).toBeLessThanOrEqual(12);
    expect(cell.maxQueuedBytes).toBeLessThanOrEqual(2 * RECORD_COPY_LIMITS.inFlightMaxBytes);
    expect(cell.maxQueuedBytes).toBeLessThanOrEqual(CELL_QUEUED_MAX_BYTES);
    expect(cell.eventsSealed(first)).toBe(100);
    expect(cell.eventsSealed(SESSIONS[1] ?? '')).toBe(20);
    expect(cell.eventsSealed(SESSIONS[2] ?? '')).toBe(20);
  });
});
