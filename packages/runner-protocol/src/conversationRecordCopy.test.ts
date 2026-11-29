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
  cutOffForHostCopy,
  EMPTY_CONVERSATION_RECORD_COPY,
  judgeConversationRecordMessage,
  sealConversationRecordParts,
} from './conversationRecordCopy.js';
import type { ConversationRecordCopy } from './conversationRecordCopy.js';
import { readHostLine } from './hostLine.js';
import type { HostLine } from './hostLine.js';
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

/** A copy that took `messages` in order, each kept. */
function copyOf(...messages: Array<RecordBatch | RecordSeal>): ConversationRecordCopy {
  let copy = EMPTY_CONVERSATION_RECORD_COPY;
  for (const message of messages) {
    const step = judgeConversationRecordMessage(copy, message, null);
    if (!step.ok || step.value.kind !== 'keep') throw new Error(JSON.stringify(step));
    copy = step.value.copy;
  }
  return copy;
}

describe('judgeConversationRecordMessage', () => {
  it('keeps the batches in order, then the seal, counting what the batches take', () => {
    const one = judgeConversationRecordMessage(EMPTY_CONVERSATION_RECORD_COPY, batch0, null);
    expect(one).toEqual({
      ok: true,
      value: {
        kind: 'keep',
        copy: { held: 1, bytes: conversationRecordBatchBytes(batch0), sealed: false },
      },
    });
    const copy = copyOf(batch0, batch1);
    expect(copy).toEqual({
      held: 2,
      bytes: conversationRecordBatchBytes(batch0) + conversationRecordBatchBytes(batch1),
      sealed: false,
    });
    expect(judgeConversationRecordMessage(copy, sealAt(2), null)).toEqual({
      ok: true,
      value: { kind: 'keep', copy: { ...copy, held: 3, sealed: true } },
    });
  });

  it('drops a repeat with the same content, its keys in any order, sealed or not', () => {
    const copy = copyOf(batch0, batch1);
    expect(judgeConversationRecordMessage(copy, batch1, batch1)).toEqual({
      ok: true,
      value: { kind: 'repeat' },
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
      ok: true,
      value: { kind: 'repeat' },
    });
    const sealed = copyOf(batch0, batch1, sealAt(2));
    expect(judgeConversationRecordMessage(sealed, sealAt(2), sealAt(2))).toEqual({
      ok: true,
      value: { kind: 'repeat' },
    });
    expect(judgeConversationRecordMessage(sealed, batch1, batch1)).toEqual({
      ok: true,
      value: { kind: 'repeat' },
    });
  });

  it.each<[string, () => ReturnType<typeof judgeConversationRecordMessage>, string]>([
    [
      'a gap: a batch past the next',
      () => judgeConversationRecordMessage(copyOf(batch0), batch2, null),
      'sequence',
    ],
    [
      'a first batch missing',
      () => judgeConversationRecordMessage(EMPTY_CONVERSATION_RECORD_COPY, batch1, null),
      'sequence',
    ],
    [
      'a repeat with other content',
      () =>
        judgeConversationRecordMessage(
          copyOf(batch0, batch1),
          batch(1, { events: [event(5)], appDocuments: [document(1)] }),
          batch1,
        ),
      'part',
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
    ],
    [
      'a batch at the number of the seal',
      () =>
        judgeConversationRecordMessage(
          copyOf(batch0, batch1, sealAt(2)),
          batch(2, batch2.part),
          sealAt(2),
        ),
      'seal',
    ],
    [
      'a seal after the seal',
      () => judgeConversationRecordMessage(copyOf(batch0, batch1, sealAt(2)), sealAt(3), null),
      'seal',
    ],
    [
      'a seal with batches missing',
      () => judgeConversationRecordMessage(copyOf(batch0), sealAt(2), null),
      'missing',
    ],
    [
      'a seal below the batches held',
      () => judgeConversationRecordMessage(copyOf(batch0, batch1, batch2), sealAt(2), batch2),
      'batches',
    ],
    [
      'a seal again with another end',
      () =>
        judgeConversationRecordMessage(
          copyOf(batch0, sealAt(1)),
          sealAt(1, { ...end, cutOff: 'unfinished' }),
          sealAt(1),
        ),
      'end',
    ],
    [
      'a repeat whose held message was not given',
      () => judgeConversationRecordMessage(copyOf(batch0, batch1), batch1, null),
      'sequence',
    ],
    [
      'a repeat given another number to compare with',
      () => judgeConversationRecordMessage(copyOf(batch0, batch1), batch1, batch0),
      'sequence',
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
    ],
  ])('refuses %s, naming the field', (_name, judge, words) => {
    expect(judge()).toEqual({ ok: false, reason: expect.stringContaining(words) });
  });

  it('refuses the batch that would take the record past its size cap, and keeps the one that fills it', () => {
    const bytes = conversationRecordBatchBytes(batch1);
    const full: ConversationRecordCopy = {
      held: 1,
      bytes: CONVERSATION_RECORD_MAX_BYTES - bytes,
      sealed: false,
    };
    expect(judgeConversationRecordMessage(full, batch1, null)).toEqual({
      ok: true,
      value: {
        kind: 'keep',
        copy: { held: 2, bytes: CONVERSATION_RECORD_MAX_BYTES, sealed: false },
      },
    });
    const over = { ...full, bytes: full.bytes + 1 };
    expect(judgeConversationRecordMessage(over, batch1, null)).toEqual({
      ok: false,
      reason: expect.stringContaining(String(CONVERSATION_RECORD_MAX_BYTES)),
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
  it("writes the record's cut-off from what its host last said, unfinished when it said nothing", () => {
    expect(cutOffForHostCopy('whole')).toBeNull();
    expect(cutOffForHostCopy('fell-behind')).toBe('copy-fell-behind');
    expect(cutOffForHostCopy('too-large')).toBe('too-large');
    expect(cutOffForHostCopy(null)).toBe('unfinished');
  });
});

describe('the caps', () => {
  it('leaves an event that fits in a line room in a batch of its own', () => {
    const prefix = '{"type":"record-event","event":';
    // The longest event an honest host prints in one line: JSON.stringify's own text, which a
    // runner writes back unchanged.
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

  it('holds a record of several full batches', () => {
    expect(CONVERSATION_RECORD_MAX_BYTES).toBeGreaterThanOrEqual(
      8 * CONVERSATION_RECORD_BATCH_MAX_BYTES,
    );
  });
});

describe('a record copied from a host to the cell', () => {
  it('reads back as the record of what the host printed', () => {
    // What a host prints, as the runner reads it from the sandbox's stdout.
    const printed: HostLine[] = [
      { type: 'record-head', head },
      { type: 'record-event', event: event(2) },
      { type: 'record-event', event: event(5) },
      { type: 'record-app-document', document: document(1) },
      { type: 'record-event', event: event(6) },
      { type: 'record-done', copy: 'whole' },
    ];
    const lines = printed.map((line) => {
      const read = readHostLine(wire(line));
      if (!read.ok) throw new Error(read.reason);
      return read.value;
    });

    // The runner: a batch of the head and the first event, one of the rest, then the seal.
    let done: HostLine | undefined;
    const parts: Array<{ events: unknown[]; appDocuments: unknown[]; head?: typeof head }> = [
      { events: [], appDocuments: [] },
      { events: [], appDocuments: [] },
    ];
    for (const [index, line] of lines.entries()) {
      const part = parts[index < 2 ? 0 : 1];
      if (part === undefined) throw new Error('no part');
      if (line.type === 'record-head') part.head = line.head;
      if (line.type === 'record-event') part.events.push(line.event);
      if (line.type === 'record-app-document') part.appDocuments.push(line.document);
      if (line.type === 'record-done') done = line;
    }
    const cutOff = cutOffForHostCopy(done?.type === 'record-done' ? done.copy : null);
    const sent = [
      { type: 'record.batch', sessionId: SESSION, sequence: 0, part: parts[0] },
      { type: 'record.batch', sessionId: SESSION, sequence: 1, part: parts[1] },
      { type: 'record.seal', sessionId: SESSION, sequence: 2, end: { ...end, cutOff } },
    ];

    // The cell: each message read and judged, the second batch sent twice, as after a reconnect.
    let copy = EMPTY_CONVERSATION_RECORD_COPY;
    const kept: Array<RecordBatch | RecordSeal> = [];
    for (const message of [sent[0], sent[1], sent[1], sent[2]]) {
      const read = readRunnerMessage(wire(message));
      if (!read.ok) throw new Error(read.reason);
      if (read.value.type !== 'record.batch' && read.value.type !== 'record.seal') {
        throw new Error('not a record message');
      }
      const step = judgeConversationRecordMessage(
        copy,
        read.value,
        kept[read.value.sequence] ?? null,
      );
      if (!step.ok) throw new Error(step.reason);
      if (step.value.kind === 'keep') {
        kept.push(read.value);
        copy = step.value.copy;
      }
    }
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
