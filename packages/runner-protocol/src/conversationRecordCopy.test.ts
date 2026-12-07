import { describe, expect, it } from 'vitest';
import {
  conversationRecordEnd,
  conversationRecordHead,
  readConversationRecordFrame,
  sealConversationRecord,
} from './conversationRecord.js';
import {
  CONVERSATION_RECORD_LINE_MAX_BYTES,
  CONVERSATION_RECORD_MAX_BYTES,
  CONVERSATION_RECORD_RESENDS_MAX,
  CONVERSATION_RECORD_RUNNER_HOLDS_MAX_BYTES,
  cutOffForHostCopy,
  EMPTY_CONVERSATION_RECORD_COPY,
  EMPTY_RECORD_COPY_POINT,
  judgeConversationRecordMessage,
  pointAfter,
  readRecordCopyPoint,
  sealConversationRecordParts,
} from './conversationRecordCopy.js';
import type { ConversationRecordCopy, RecordCopyPoint } from './conversationRecordCopy.js';
import { readHostLine } from './hostLine.js';
import type { HostLine, HostRecordDone } from './hostLine.js';
import {
  CONVERSATION_RECORD_BATCH_MAX_BYTES,
  conversationRecordBatchBytes,
  readRunnerMessage,
} from './messages.js';
import type { ConversationRecordPart, RecordBatch, RecordSeal } from './messages.js';
import { utf8Length } from './read.js';

const wire = (value: unknown): unknown => JSON.parse(JSON.stringify(value));

const SESSION = 'session-sprocket-catalog-portal';
const head = conversationRecordHead({ threadId: SESSION, startedAt: '2026-11-28T10:00:00.000Z' });
const end = conversationRecordEnd({ endedAt: '2026-11-28T10:15:00.000Z', cutOff: null });
const event = (sequence: number) => ({ sequence, commandId: null, event: { type: 'x', sequence } });
const document = (n: number) => ({
  attachmentId: `${SESSION}-html-${n}`,
  sha256: 'a'.repeat(64),
  bytes: 2048,
});

/** A message as the cell has it: what `readRunnerMessage` gave for what the runner sent. */
function received<T extends RecordBatch | RecordSeal>(message: T): T {
  const read = readRunnerMessage(wire(message));
  if (!read.ok) throw new Error(read.reason);
  return read.value as T;
}

const batch = (sequence: number, part: ConversationRecordPart): RecordBatch =>
  received({ type: 'record.batch', sessionId: SESSION, sequence, part });

const sealAt = (sequence: number, sealEnd = end): RecordSeal =>
  received({ type: 'record.seal', sessionId: SESSION, sequence, end: sealEnd });

const batch0 = batch(0, { head, events: [event(2)], appDocuments: [] });
const batch1 = batch(1, { events: [event(5), event(6)], appDocuments: [document(1)] });
const batch2 = batch(2, { events: [event(9)], appDocuments: [] });

const ack = (sequence: number) => ({ type: 'record.ack', sessionId: SESSION, sequence });

/** A copy that took `messages` in order, each kept. */
function copyOf(...messages: Array<RecordBatch | RecordSeal>): ConversationRecordCopy {
  let copy = EMPTY_CONVERSATION_RECORD_COPY;
  for (const message of messages) {
    const step = judgeConversationRecordMessage(copy, message, null);
    if (step.kind !== 'keep') throw new Error(JSON.stringify(step));
    copy = step.copy;
  }
  return copy;
}

describe('judgeConversationRecordMessage', () => {
  it('keeps the batches in order, then the seal, counting what the batches take, each acked', () => {
    expect(judgeConversationRecordMessage(EMPTY_CONVERSATION_RECORD_COPY, batch0, null)).toEqual({
      kind: 'keep',
      copy: { held: 1, bytes: conversationRecordBatchBytes(batch0), sealed: false },
      answer: ack(0),
    });
    const copy = copyOf(batch0, batch1);
    expect(copy).toEqual({
      held: 2,
      bytes: conversationRecordBatchBytes(batch0) + conversationRecordBatchBytes(batch1),
      sealed: false,
    });
    expect(judgeConversationRecordMessage(copy, sealAt(2), null)).toEqual({
      kind: 'keep',
      copy: { ...copy, held: 3, sealed: true },
      answer: ack(2),
    });
  });

  it('drops a repeat with the same content, its keys in any order, acking the last it holds', () => {
    const copy = copyOf(batch0, batch1, batch2);
    expect(judgeConversationRecordMessage(copy, batch1, batch1)).toEqual({
      kind: 'repeat',
      answer: ack(2),
    });
    // The part as a database may give it back: the same JSON, its keys in another order.
    const stored = {
      ...batch0,
      part: {
        appDocuments: [],
        events: [{ event: { sequence: 2, type: 'x' }, commandId: null, sequence: 2 }],
        head,
      },
    };
    expect(judgeConversationRecordMessage(copy, batch0, stored)).toEqual({
      kind: 'repeat',
      answer: ack(2),
    });
  });

  it("acks anything below a sealed record's last without comparing it, which needs no batch kept", () => {
    const sealed = copyOf(batch0, batch1, sealAt(2));
    for (const message of [sealAt(2), batch1, batch(1, batch2.part), sealAt(1)]) {
      expect(judgeConversationRecordMessage(sealed, message, null)).toEqual({
        kind: 'repeat',
        answer: ack(2),
      });
    }
  });

  it('answers a gap with a resend from the next it takes, refusing nothing', () => {
    // Batch 1 never reached the copy (its store failed), so batch 2 and the seal are past it.
    const copy = copyOf(batch0);
    for (const message of [batch2, sealAt(3)]) {
      expect(judgeConversationRecordMessage(copy, message, null)).toEqual({
        kind: 'ahead',
        answer: { type: 'record.resend', sessionId: SESSION, sequence: 1 },
      });
    }
    // Nothing held yet: a resend from the first.
    expect(judgeConversationRecordMessage(EMPTY_CONVERSATION_RECORD_COPY, batch1, null)).toEqual({
      kind: 'ahead',
      answer: { type: 'record.resend', sessionId: SESSION, sequence: 0 },
    });
    // The resent batch 1 then goes on as if nothing had happened.
    const resent = judgeConversationRecordMessage(copy, batch1, null);
    expect(resent).toMatchObject({ kind: 'keep', answer: ack(1) });
  });

  it.each<
    [string, () => ReturnType<typeof judgeConversationRecordMessage>, string, string | null, number]
  >([
    [
      'a repeat with other content',
      () =>
        judgeConversationRecordMessage(
          copyOf(batch0, batch1),
          batch(1, { events: [event(5)], appDocuments: [document(1)] }),
          batch1,
        ),
      'part',
      'unfinished',
      1,
    ],
    [
      'a seal below the batches held, which leaves batches missing',
      () => judgeConversationRecordMessage(copyOf(batch0, batch1, batch2), sealAt(2), batch2),
      'batches',
      'unfinished',
      2,
    ],
    [
      // Only a copy kept out of step with its messages, never marked sealed, can hold a seal there.
      'a batch where an unsealed copy holds a seal',
      () =>
        judgeConversationRecordMessage(
          { held: 3, bytes: 1, sealed: false },
          batch(2, batch2.part),
          sealAt(2),
        ),
      'seal',
      'unfinished',
      2,
    ],
    [
      'a repeat whose held message was not given',
      () => judgeConversationRecordMessage(copyOf(batch0, batch1), batch1, null),
      'sequence',
      'unfinished',
      1,
    ],
    [
      'a repeat given another number to compare with',
      () => judgeConversationRecordMessage(copyOf(batch0, batch1), batch1, batch0),
      'sequence',
      'unfinished',
      1,
    ],
    [
      'a batch after the seal',
      () =>
        judgeConversationRecordMessage(
          copyOf(batch0, batch1, sealAt(2)),
          batch(3, batch2.part),
          null,
        ),
      'seal',
      null,
      3,
    ],
    [
      'a seal after the seal',
      () => judgeConversationRecordMessage(copyOf(batch0, batch1, sealAt(2)), sealAt(3), null),
      'seal',
      null,
      3,
    ],
    [
      'a seal before any batch, judged by hand',
      () =>
        judgeConversationRecordMessage(
          EMPTY_CONVERSATION_RECORD_COPY,
          { type: 'record.seal', sessionId: SESSION, sequence: 0, end },
          null,
        ),
      'first batch',
      null,
      0,
    ],
  ])(
    'refuses %s, naming the field, and says how to seal what it holds',
    (_name, judge, words, sealWith, sequence) => {
      const step = judge();
      expect(step).toEqual({
        kind: 'refuse',
        reason: expect.stringContaining(words),
        sealWith,
        copy: expect.any(Object),
        answer: {
          type: 'record.refused',
          sessionId: SESSION,
          sequence,
          reason: expect.stringContaining(words),
        },
      });
      // A refusal that seals hands back the copy sealed; one that does not leaves it as it was.
      if (step.kind !== 'refuse') throw new Error(step.kind);
      if (sealWith !== null) expect(step.copy.sealed).toBe(true);
    },
  );

  it('hands back the refused copy sealed, so messages still in flight never ask for a resend', () => {
    const copy = copyOf(batch0, batch1);
    const refused = judgeConversationRecordMessage(
      copy,
      batch(1, { events: [event(5)], appDocuments: [document(1)] }),
      batch1,
    );
    expect(refused).toMatchObject({
      kind: 'refuse',
      sealWith: 'unfinished',
      copy: { ...copy, sealed: true },
    });
    if (refused.kind !== 'refuse') throw new Error(refused.kind);
    // Batch 3 was already on its way: past the next, but the record is sealed, so no resend.
    expect(judgeConversationRecordMessage(refused.copy, batch(3, batch2.part), null)).toMatchObject(
      {
        kind: 'refuse',
        sealWith: null,
        copy: refused.copy,
      },
    );
    expect(judgeConversationRecordMessage(refused.copy, batch(2, batch2.part), null)).toMatchObject(
      {
        kind: 'refuse',
        sealWith: null,
      },
    );
    expect(judgeConversationRecordMessage(refused.copy, batch1, null)).toEqual({
      kind: 'repeat',
      answer: ack(1),
    });
    // A refusal that seals nothing (the copy was sealed already) leaves the copy as it was.
    const sealed = copyOf(batch0, sealAt(1));
    expect(judgeConversationRecordMessage(sealed, sealAt(2), null)).toMatchObject({
      kind: 'refuse',
      sealWith: null,
      copy: sealed,
    });
  });

  it('refuses the batch that would take the record past its size cap, sealing it too-large', () => {
    const bytes = conversationRecordBatchBytes(batch1);
    const full: ConversationRecordCopy = {
      held: 1,
      bytes: CONVERSATION_RECORD_MAX_BYTES - bytes,
      sealed: false,
    };
    expect(judgeConversationRecordMessage(full, batch1, null)).toEqual({
      kind: 'keep',
      copy: { held: 2, bytes: CONVERSATION_RECORD_MAX_BYTES, sealed: false },
      answer: ack(1),
    });
    const over = { ...full, bytes: full.bytes + 1 };
    expect(judgeConversationRecordMessage(over, batch1, null)).toMatchObject({
      kind: 'refuse',
      reason: expect.stringContaining(String(CONVERSATION_RECORD_MAX_BYTES)),
      sealWith: 'too-large',
    });
  });
});

describe('sealConversationRecordParts', () => {
  it('puts the parts together in order, as one seal of the same pieces would', () => {
    const sealed = sealConversationRecordParts({
      parts: [batch0.part, batch1.part, batch2.part],
      end,
    });
    expect(sealed).toEqual(
      sealConversationRecord({
        head,
        events: [event(2), event(5), event(6), event(9)],
        appDocuments: [document(1)],
        end,
      }),
    );
    expect(sealed.ok).toBe(true);
  });

  it('reads the documents as the record reads them, naming one it leaves out by its place', () => {
    const parts: ConversationRecordPart[] = [
      { head, events: [], appDocuments: [document(1)] },
      { events: [], appDocuments: [{ ...document(2), sha256: 'not a digest' }, document(1)] },
    ];
    const sealed = sealConversationRecordParts({ parts, end });
    if (!sealed.ok) throw new Error(sealed.reason);
    expect(sealed.value.record.appDocuments).toEqual([document(1)]);
    expect(sealed.value.droppedAppDocuments).toEqual([
      { index: 1, reason: expect.stringContaining('appDocuments[1].sha256') },
      { index: 2, reason: expect.stringContaining('repeats') },
    ]);
  });

  it("seals a record no runner sealed with the cell's own end", () => {
    const unfinished = conversationRecordEnd({
      endedAt: '2026-11-28T10:20:00.000Z',
      cutOff: 'unfinished',
    });
    const sealed = sealConversationRecordParts({ parts: [batch0.part], end: unfinished });
    if (!sealed.ok) throw new Error(sealed.reason);
    expect(sealed.value.record).toMatchObject({ events: [event(2)], cutOff: 'unfinished' });
  });

  it.each<[string, ConversationRecordPart[], string]>([
    ['no part', [], 'parts'],
    ['a first part with no head', [batch1.part], 'parts[0]'],
    ['a head in a later part', [batch0.part, batch0.part], 'parts[1].head'],
  ])('refuses %s', (_name, parts, field) => {
    expect(sealConversationRecordParts({ parts, end })).toEqual({
      ok: false,
      reason: expect.stringContaining(field),
    });
  });
});

describe('cutOffForHostCopy', () => {
  const done = (copy: HostRecordDone['copy']): HostRecordDone => ({
    copy,
    events: 3,
    appDocuments: 1,
  });
  const taken = { events: 3, appDocuments: 1 };

  it("writes the record's cut-off from what its host last said, unfinished when it said nothing", () => {
    expect(cutOffForHostCopy(done('whole'), taken)).toBeNull();
    expect(cutOffForHostCopy(done('fell-behind'), taken)).toBe('copy-fell-behind');
    expect(cutOffForHostCopy(done('too-large'), taken)).toBe('too-large');
    expect(cutOffForHostCopy(null, taken)).toBe('unfinished');
    expect(cutOffForHostCopy(null, { events: 0, appDocuments: 0 })).toBe('unfinished');
  });

  it('never seals a copy whole when the runner took other lines than the host printed', () => {
    for (const other of [
      { events: 2, appDocuments: 1 }, // a line too long to read, dropped
      { events: 3, appDocuments: 0 }, // a document line the reader refused
      { events: 4, appDocuments: 1 }, // a line the agent printed
    ]) {
      expect(cutOffForHostCopy(done('whole'), other)).toBe('copy-fell-behind');
      expect(cutOffForHostCopy(done('too-large'), other)).toBe('copy-fell-behind');
    }
  });
});

describe('the caps and the bound', () => {
  it("leaves an honest host's longest event room in a batch of its own", () => {
    const prefix = '{"type":"record-event","event":';
    // The longest event an honest host prints in one line: JSON.stringify's own text, which comes
    // back unchanged when it is written again.
    const text = 'x'.repeat(CONVERSATION_RECORD_LINE_MAX_BYTES - utf8Length(prefix) - 3);
    const line = `${prefix}"${text}"}`;
    expect(utf8Length(line)).toBe(CONVERSATION_RECORD_LINE_MAX_BYTES);
    const read = readHostLine(JSON.parse(line));
    if (!read.ok || read.value.type !== 'record-event') throw new Error('not a record-event line');
    const alone = batch(7, { events: [read.value.event], appDocuments: [] });
    const longest: RecordBatch = {
      ...alone,
      sessionId: 's'.repeat(256),
      sequence: Number.MAX_SAFE_INTEGER,
    };
    expect(conversationRecordBatchBytes(longest)).toBeLessThanOrEqual(
      CONVERSATION_RECORD_BATCH_MAX_BYTES,
    );
  });

  it('can make a batch longer than the line it came from, so a runner measures every batch', () => {
    // Ten numbers as the agent may print them: each comes back 21 bytes long.
    const line = `{"type":"record-event","event":[${Array(10).fill('1e20').join(',')}]}`;
    const read = readHostLine(JSON.parse(line));
    if (!read.ok || read.value.type !== 'record-event') throw new Error('not a record-event line');
    const written = JSON.stringify(read.value.event);
    expect(utf8Length(written)).toBeGreaterThan(4 * utf8Length(line.slice(31, -1)));
    expect(
      conversationRecordBatchBytes(batch(1, { events: [read.value.event], appDocuments: [] })),
    ).toBeGreaterThan(utf8Length(line));
  });

  it('leaves 64 KiB of a batch for the rest of its message beside the longest line', () => {
    expect(CONVERSATION_RECORD_LINE_MAX_BYTES).toBe(
      CONVERSATION_RECORD_BATCH_MAX_BYTES - 64 * 1024,
    );
  });

  it('holds a record of several full batches, and bounds what a runner keeps of its copies', () => {
    expect(CONVERSATION_RECORD_MAX_BYTES).toBeGreaterThanOrEqual(
      8 * CONVERSATION_RECORD_BATCH_MAX_BYTES,
    );
    // A stalled copy is given up after its oldest message's 60th send.
    expect(CONVERSATION_RECORD_RESENDS_MAX).toBe(60);
    // What a runner holds of all its copies: room for eight whole records, never less than one.
    expect(CONVERSATION_RECORD_RUNNER_HOLDS_MAX_BYTES).toBe(8 * CONVERSATION_RECORD_MAX_BYTES);
  });
});

describe('a record copied from a host to the cell', () => {
  it('reads back as the record of what the host printed, a lost store resent', () => {
    // What a host prints, as the runner reads it from the sandbox's stdout.
    const printed: HostLine[] = [
      { type: 'record-head', head },
      { type: 'record-event', event: event(2) },
      { type: 'record-event', event: event(5) },
      { type: 'record-app-document', document: document(1) },
      { type: 'record-event', event: event(6) },
      { type: 'record-done', copy: 'whole', events: 3, appDocuments: 1 },
    ];
    const lines = printed.map((line) => {
      const read = readHostLine(wire(line));
      if (!read.ok) throw new Error(read.reason);
      return read.value;
    });

    // The runner: a batch of the head and the first event, one of the rest, then the seal.
    let done: HostRecordDone | null = null;
    const taken = { events: 0, appDocuments: 0 };
    const parts: Array<{ events: unknown[]; appDocuments: unknown[]; head?: typeof head }> = [
      { events: [], appDocuments: [] },
      { events: [], appDocuments: [] },
    ];
    for (const [index, line] of lines.entries()) {
      const part = parts[index < 2 ? 0 : 1];
      if (part === undefined) throw new Error('no part');
      if (line.type === 'record-head') part.head = line.head;
      if (line.type === 'record-event') {
        part.events.push(line.event);
        taken.events += 1;
      }
      if (line.type === 'record-app-document') {
        part.appDocuments.push(line.document);
        taken.appDocuments += 1;
      }
      if (line.type === 'record-done') done = line;
    }
    const cutOff = cutOffForHostCopy(done, taken);
    expect(cutOff).toBeNull();
    const sent = [
      { type: 'record.batch', sessionId: SESSION, sequence: 0, part: parts[0] },
      { type: 'record.batch', sessionId: SESSION, sequence: 1, part: parts[1] },
      { type: 'record.seal', sessionId: SESSION, sequence: 2, end: { ...end, cutOff } },
    ];

    // The cell. The first store of batch 1 fails, so the seal comes ahead of it and asks for a
    // resend; the runner resends batch 1 and the seal, then the seal again, as after a reconnect.
    let copy = EMPTY_CONVERSATION_RECORD_COPY;
    const kept: Array<RecordBatch | RecordSeal> = [];
    const answers: unknown[] = [];
    let failNextStore = true;
    for (const message of [sent[0], sent[1], sent[2], sent[1], sent[2], sent[2]]) {
      const read = readRunnerMessage(wire(message));
      if (!read.ok) throw new Error(read.reason);
      if (read.value.type !== 'record.batch' && read.value.type !== 'record.seal') {
        throw new Error('not a record message');
      }
      const heldThere = copy.sealed ? null : (kept[read.value.sequence] ?? null);
      const step = judgeConversationRecordMessage(copy, read.value, heldThere);
      if (step.kind === 'refuse') throw new Error(step.reason);
      if (step.kind === 'keep') {
        if (read.value.sequence === 1 && failNextStore) {
          failNextStore = false; // the store failed: nothing kept, nothing answered
          continue;
        }
        kept.push(read.value);
        copy = step.copy;
      }
      answers.push(step.answer);
    }
    expect(answers).toEqual([
      ack(0),
      { type: 'record.resend', sessionId: SESSION, sequence: 1 },
      ack(1),
      ack(2),
      ack(2),
    ]);
    expect(copy.sealed).toBe(true);
    const batches = kept.filter(
      (message): message is RecordBatch => message.type === 'record.batch',
    );
    const seal = kept.find((message): message is RecordSeal => message.type === 'record.seal');
    if (seal === undefined) throw new Error('no seal');
    const sealed = sealConversationRecordParts({
      parts: batches.map((each) => each.part),
      end: seal.end,
    });
    if (!sealed.ok) throw new Error(sealed.reason);

    expect(readConversationRecordFrame(wire(sealed.value.record))).toEqual({
      ok: true,
      value: {
        ...head,
        events: [event(2), event(5), event(6)],
        appDocuments: [document(1)],
        ...end,
        droppedAppDocuments: [],
      },
    });
  });
});

describe('where a copy stands', () => {
  const first = batch(0, { head, events: [event(1), event(2)], appDocuments: [] });

  it('starts empty, and moves by each batch the cell keeps', () => {
    expect(EMPTY_RECORD_COPY_POINT).toEqual({ held: 0, bytes: 0, events: 0, appDocuments: 0 });
    const one = pointAfter(EMPTY_RECORD_COPY_POINT, first);
    expect(one).toEqual({
      held: 1,
      bytes: conversationRecordBatchBytes(first),
      events: 2,
      appDocuments: 0,
    });
    const second = batch(1, { events: [event(5)], appDocuments: [document(1)] });
    const two = pointAfter(one, second);
    expect(two.held).toBe(2);
    expect(two.events).toBe(3);
    expect(two.appDocuments).toBe(1);
    expect(two.bytes).toBe(one.bytes + conversationRecordBatchBytes(second));
    expect(one).toEqual(pointAfter(EMPTY_RECORD_COPY_POINT, first));
  });

  it('moves as the judge of the cell keeps the same batches', () => {
    let copy = EMPTY_CONVERSATION_RECORD_COPY;
    let point: RecordCopyPoint = EMPTY_RECORD_COPY_POINT;
    for (const next of [first, batch1, batch2]) {
      const step = judgeConversationRecordMessage(copy, next, null);
      if (step.kind !== 'keep') throw new Error(JSON.stringify(step));
      copy = step.copy;
      point = pointAfter(point, next);
      expect(copy.held).toBe(point.held);
      expect(copy.bytes).toBe(point.bytes);
    }
    expect(point.held).toBe(3);
  });

  it('reads a point', () => {
    const point = { held: 2, bytes: 100, events: 3, appDocuments: 1 };
    expect(readRecordCopyPoint(wire(point))).toEqual({ ok: true, value: point });
    expect(readRecordCopyPoint(wire(EMPTY_RECORD_COPY_POINT)).ok).toBe(true);
    const atCap = { ...point, bytes: CONVERSATION_RECORD_MAX_BYTES };
    expect(readRecordCopyPoint(wire(atCap)).ok).toBe(true);
  });

  it.each([
    ['nothing held with an event', { held: 0, bytes: 0, events: 1, appDocuments: 0 }],
    ['nothing held with bytes', { held: 0, bytes: 1, events: 0, appDocuments: 0 }],
    ['batches held that take no bytes', { held: 1, bytes: 0, events: 0, appDocuments: 0 }],
    ['nothing held with a document', { held: 0, bytes: 0, events: 0, appDocuments: 1 }],
    [
      'bytes past the cap',
      { held: 1, bytes: CONVERSATION_RECORD_MAX_BYTES + 1, events: 0, appDocuments: 0 },
    ],
    ['a negative count', { held: 1, bytes: 0, events: -1, appDocuments: 0 }],
    ['a fractional count', { held: 1.5, bytes: 0, events: 0, appDocuments: 0 }],
    ['a string count', { held: 1, bytes: '0', events: 0, appDocuments: 0 }],
    ['a missing field', { held: 1, bytes: 0, events: 0 }],
    ['an extra field', { held: 1, bytes: 0, events: 0, appDocuments: 0, sealed: false }],
  ])('refuses %s', (_name, value) => {
    expect(readRecordCopyPoint(wire(value)).ok).toBe(false);
  });

  it('refuses what is no object', () => {
    expect(readRecordCopyPoint(null).ok).toBe(false);
    expect(readRecordCopyPoint([]).ok).toBe(false);
  });
});
