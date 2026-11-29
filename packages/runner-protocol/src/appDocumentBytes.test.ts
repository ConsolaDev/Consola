import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  CONVERSATION_RECORD_APP_DOCUMENT_CHUNK_MAX_BYTES,
  CONVERSATION_RECORD_APP_DOCUMENT_CHUNKS_MAX,
  CONVERSATION_RECORD_APP_DOCUMENT_MAX_BYTES,
  conversationRecordEnd,
  conversationRecordHead,
  readConversationRecordAppDocumentChunk,
} from './conversationRecord.js';
import type {
  ConversationRecordAppDocument,
  ConversationRecordAppDocumentChunk,
} from './conversationRecord.js';
import {
  appDocumentBytesProblem,
  CONVERSATION_RECORD_APP_DOCUMENT_CONTENTS_KEPT_MAX,
  CONVERSATION_RECORD_APP_DOCUMENTS_KEPT_MAX,
  CONVERSATION_RECORD_LINE_MAX_BYTES,
  gatherAppDocumentTexts,
  keepAppDocuments,
  sealConversationRecordParts,
} from './conversationRecordCopy.js';
import { readHostLine } from './hostLine.js';
import { readRunnerMessage } from './messages.js';
import type { ConversationRecordPart } from './messages.js';
import { utf8Length } from './read.js';

// The bytes of an MCP app's saved document travel beside the record's entries, as chunks of its
// text (42.46, CON-214), and the cell keeps a document only once its bytes are whole and its own.

const wire = (value: unknown): unknown => JSON.parse(JSON.stringify(value));
const sha256Of = (text: string): string => createHash('sha256').update(text, 'utf8').digest('hex');

const HTML = '<!doctype html><html><body><p>Sprocket’s catalog</p></body></html>';
const SHA = sha256Of(HTML);
const document: ConversationRecordAppDocument = {
  attachmentId: 'session-1-html-1',
  sha256: SHA,
  bytes: utf8Length(HTML),
  csp: { connectDomains: ['https://catalog-portal.sprocket.test'] },
};
const head = conversationRecordHead({ threadId: 'session-1', startedAt: '2026-11-29T10:00:00Z' });
const end = conversationRecordEnd({ endedAt: '2026-11-29T10:05:00Z', cutOff: null });
const chunksOf = (text: string, sha256 = sha256Of(text), size = 20) =>
  Array.from({ length: Math.ceil(text.length / size) }, (_, index) => ({
    sha256,
    index,
    text: text.slice(index * size, (index + 1) * size),
  }));

describe('a chunk of a document', () => {
  it('reads after JSON, leaving out a field it does not name', () => {
    const chunk = { sha256: SHA, index: 3, text: HTML };
    expect(readConversationRecordAppDocumentChunk(wire({ ...chunk, later: 1 }))).toEqual({
      ok: true,
      value: chunk,
    });
  });

  it.each<[string, unknown, string]>([
    ['not an object', 'text', 'the chunk is not an object'],
    ['no hash', { index: 0, text: 'a' }, '`sha256`'],
    ['an uppercase hash', { sha256: SHA.toUpperCase(), index: 0, text: 'a' }, '`sha256`'],
    ['a negative index', { sha256: SHA, index: -1, text: 'a' }, '`index`'],
    [
      'an index past the most a document takes',
      { sha256: SHA, index: CONVERSATION_RECORD_APP_DOCUMENT_CHUNKS_MAX, text: 'a' },
      '`index`',
    ],
    ['an empty text', { sha256: SHA, index: 0, text: '' }, '`text`'],
    [
      'a text over its cap in UTF-8',
      {
        sha256: SHA,
        index: 0,
        text: 'é'.repeat(CONVERSATION_RECORD_APP_DOCUMENT_CHUNK_MAX_BYTES / 2 + 1),
      },
      '`text`',
    ],
  ])('refuses %s', (_, value, field) => {
    const chunk = readConversationRecordAppDocumentChunk(wire(value));
    expect(chunk.ok).toBe(false);
    expect(chunk.ok ? '' : chunk.reason).toContain(field);
  });

  it('takes as many chunks as the largest document needs, and a line of one fits', () => {
    expect(
      CONVERSATION_RECORD_APP_DOCUMENT_CHUNKS_MAX *
        CONVERSATION_RECORD_APP_DOCUMENT_CHUNK_MAX_BYTES,
    ).toBeGreaterThanOrEqual(CONVERSATION_RECORD_APP_DOCUMENT_MAX_BYTES);
    // A chunk of control characters, which JSON writes six bytes each, still fits in a line.
    const worst = '\u0001'.repeat(CONVERSATION_RECORD_APP_DOCUMENT_CHUNK_MAX_BYTES);
    const line = JSON.stringify({
      type: 'record-app-document-chunk',
      chunk: { sha256: SHA, index: CONVERSATION_RECORD_APP_DOCUMENT_CHUNKS_MAX - 1, text: worst },
    });
    expect(utf8Length(line)).toBeLessThanOrEqual(CONVERSATION_RECORD_LINE_MAX_BYTES);
  });

  it("is a host line of its own, read strictly, its chunk as the chunk's reader reads it", () => {
    const chunk = { sha256: SHA, index: 0, text: HTML };
    expect(readHostLine(wire({ type: 'record-app-document-chunk', chunk }))).toEqual({
      ok: true,
      value: { type: 'record-app-document-chunk', chunk },
    });
    const extra = readHostLine(wire({ type: 'record-app-document-chunk', chunk, more: 1 }));
    expect(extra.ok).toBe(false);
    const bad = readHostLine(
      wire({ type: 'record-app-document-chunk', chunk: { ...chunk, index: -1 } }),
    );
    expect(bad.ok ? '' : bad.reason).toContain('`chunk`');
  });
});

describe("a batch's chunks", () => {
  const batch = (sequence: number, part: Record<string, unknown>) =>
    readRunnerMessage(wire({ type: 'record.batch', sessionId: 'session-1', sequence, part }));

  it('are carried unopened, and only when the part has them', () => {
    const chunks = [{ sha256: SHA, index: 0, text: HTML }, 'what the agent printed'];
    expect(batch(1, { events: [], appDocuments: [], appDocumentChunks: chunks })).toEqual({
      ok: true,
      value: {
        type: 'record.batch',
        sessionId: 'session-1',
        sequence: 1,
        part: { events: [], appDocuments: [], appDocumentChunks: chunks },
      },
    });
    // A part from before them reads as it was, so a repeat of one compares equal.
    expect(batch(1, { events: [1], appDocuments: [] })).toMatchObject({
      ok: true,
      value: { part: { events: [1], appDocuments: [] } },
    });
    const old = batch(1, { events: [1], appDocuments: [] });
    expect(old.ok && 'appDocumentChunks' in old.value).toBe(false);
  });

  it('refuse a part whose chunks are no list, and a later part that holds nothing', () => {
    const notList = batch(1, { events: [1], appDocuments: [], appDocumentChunks: {} });
    expect(notList.ok ? '' : notList.reason).toContain('`part.appDocumentChunks`');
    const empty = batch(1, { events: [], appDocuments: [], appDocumentChunks: [] });
    expect(empty.ok ? '' : empty.reason).toContain('holds no event');
  });
});

describe("gathering a record's documents", () => {
  const parts = (...chunkLists: unknown[][]): ConversationRecordPart[] =>
    chunkLists.map((appDocumentChunks, index) => ({
      ...(index === 0 ? { head } : {}),
      events: [],
      appDocuments: [],
      appDocumentChunks,
    }));

  it("joins a document's chunks across parts, in order, by its hash", () => {
    const chunks = chunksOf(HTML);
    const texts = gatherAppDocumentTexts(parts(chunks.slice(0, 2), chunks.slice(2)));
    expect(texts.get(SHA)).toEqual({ ok: true, value: HTML });
    expect(appDocumentBytesProblem(document, texts, sha256Of)).toBeNull();
  });

  it('gives no text for a hash whose chunks are missing, repeated, out of order or unreadable', () => {
    const chunks = chunksOf(HTML);
    const [first, second, third] = chunks;
    for (const broken of [
      [second, third],
      [first, first, second],
      [first, third, second],
      [first, { ...second, index: 'one' }, third],
    ]) {
      const texts = gatherAppDocumentTexts(parts(broken));
      expect(texts.get(SHA)?.ok).toBe(false);
      expect(appDocumentBytesProblem(document, texts, sha256Of)).toContain(
        'has no whole bytes beside the record',
      );
    }
    // A chunk that names no hash is passed over.
    expect(gatherAppDocumentTexts(parts([{ index: 0, text: 'x' }, 7])).size).toBe(0);
  });

  it('says why a document is left out: no bytes, too few, too many, or not its hash', () => {
    const none = gatherAppDocumentTexts(parts([]));
    expect(appDocumentBytesProblem(document, none, sha256Of)).toBe(
      'has no bytes beside the record',
    );
    const short = gatherAppDocumentTexts(parts(chunksOf(HTML.slice(0, -1), SHA)));
    expect(appDocumentBytesProblem(document, short, sha256Of)).toContain('another length');
    // The runner scrubs a secret out of a chunk: the same length, other bytes.
    const scrubbed = HTML.replace('Sprocket', 'REDACTED');
    const changed = gatherAppDocumentTexts(parts(chunksOf(scrubbed, SHA)));
    expect(appDocumentBytesProblem(document, changed, sha256Of)).toContain('digest');
  });

  it('refuses chunks that join past the largest document', () => {
    const big = 'a'.repeat(CONVERSATION_RECORD_APP_DOCUMENT_CHUNK_MAX_BYTES);
    const chunks: ConversationRecordAppDocumentChunk[] = Array.from(
      { length: CONVERSATION_RECORD_APP_DOCUMENT_CHUNKS_MAX },
      (_, index) => ({ sha256: SHA, index, text: big }),
    );
    const texts = gatherAppDocumentTexts(parts(chunks));
    const text = texts.get(SHA);
    expect(text?.ok ? '' : text?.reason).toContain(
      `more than ${CONVERSATION_RECORD_APP_DOCUMENT_MAX_BYTES}`,
    );
  });

  it('seals a record that keeps the documents whose bytes are whole, and names the rest', () => {
    const other: ConversationRecordAppDocument = {
      attachmentId: 'session-1-html-2',
      sha256: sha256Of('<p>left out</p>'),
      bytes: utf8Length('<p>left out</p>'),
    };
    const twin = { ...document, attachmentId: 'session-1-html-3' };
    const recordParts: ConversationRecordPart[] = [
      { head, events: [], appDocuments: [wire(document)], appDocumentChunks: chunksOf(HTML) },
      { events: [{ n: 1 }], appDocuments: [wire(other), wire(twin)] },
    ];
    const texts = gatherAppDocumentTexts(recordParts);
    const sealed = sealConversationRecordParts({
      parts: recordParts,
      end,
      documentProblem: keepAppDocuments(texts, sha256Of).problem,
    });
    expect(sealed.ok).toBe(true);
    if (!sealed.ok) return;
    // The twin names the same bytes, which came once.
    expect(sealed.value.record.appDocuments).toEqual([document, twin]);
    expect(sealed.value.droppedAppDocuments).toEqual([
      { index: 1, reason: '`appDocuments[1]` has no bytes beside the record' },
    ]);
    // Without a check, a sealer keeps what the reader keeps, as before.
    const unchecked = sealConversationRecordParts({ parts: recordParts, end });
    expect(unchecked.ok && unchecked.value.record.appDocuments).toHaveLength(3);
  });
});

describe("what the cell keeps of a record's documents", () => {
  /** A digest that counts the texts it hashes. */
  const counting = () => {
    const hashed: string[] = [];
    return {
      hashed,
      sha256Of: (text: string) => {
        hashed.push(text);
        return sha256Of(text);
      },
    };
  };
  const twinOf = (index: number): ConversationRecordAppDocument => ({
    ...document,
    attachmentId: `session-1-html-${index}`,
  });

  it("keeps an app's many calls as entries of one document, hashed once", () => {
    // t3 saves a fresh document under a new id on every call of an app's tool: twins are normal.
    const entries = Array.from({ length: 200 }, (_, index) => wire(twinOf(index)));
    const recordParts: ConversationRecordPart[] = [
      { head, events: [], appDocuments: entries, appDocumentChunks: chunksOf(HTML) },
    ];
    const digest = counting();
    const keeper = keepAppDocuments(gatherAppDocumentTexts(recordParts), digest.sha256Of);
    const sealed = sealConversationRecordParts({
      parts: recordParts,
      end,
      documentProblem: keeper.problem,
    });
    expect(sealed.ok && sealed.value.record.appDocuments).toHaveLength(200);
    expect(sealed.ok && sealed.value.droppedAppDocuments).toEqual([]);
    expect(digest.hashed).toEqual([HTML]);
    expect([...keeper.kept]).toEqual([[SHA, HTML]]);
    // A twin that says another length is left out, and the rest stay.
    expect(keeper.problem({ ...twinOf(900), bytes: document.bytes + 1 })).toContain(
      'another length',
    );
  });

  it('keeps no more entries and distinct documents than its caps, and names the rest', () => {
    const texts = ['<p>a</p>', '<p>b</p>', '<p>c</p>'];
    const entryOf = (text: string, index: number): ConversationRecordAppDocument => ({
      attachmentId: `session-1-html-${index}`,
      sha256: sha256Of(text),
      bytes: utf8Length(text),
    });
    const recordParts: ConversationRecordPart[] = [
      {
        head,
        events: [],
        appDocuments: [
          entryOf(texts[0] ?? '', 0),
          entryOf(texts[1] ?? '', 1),
          entryOf(texts[2] ?? '', 2),
          entryOf(texts[0] ?? '', 3),
          entryOf(texts[1] ?? '', 4),
        ].map(wire),
        appDocumentChunks: texts.flatMap((text) => chunksOf(text)),
      },
    ];
    const digest = counting();
    const keeper = keepAppDocuments(gatherAppDocumentTexts(recordParts), digest.sha256Of, {
      entries: 3,
      contents: 2,
    });
    const sealed = sealConversationRecordParts({
      parts: recordParts,
      end,
      documentProblem: keeper.problem,
    });
    expect(sealed.ok).toBe(true);
    if (!sealed.ok) return;
    expect(sealed.value.record.appDocuments.map((entry) => entry.attachmentId)).toEqual([
      'session-1-html-0',
      'session-1-html-1',
      'session-1-html-3',
    ]);
    expect(sealed.value.droppedAppDocuments).toEqual([
      { index: 2, reason: '`appDocuments[2]` is past the 2 distinct app documents a record keeps' },
      { index: 4, reason: '`appDocuments[4]` is past the 3 app documents a record keeps' },
    ]);
    // What is past a cap is never hashed.
    expect(digest.hashed).toEqual([texts[0], texts[1]]);
    expect([...keeper.kept.keys()]).toEqual([sha256Of(texts[0] ?? ''), sha256Of(texts[1] ?? '')]);
  });

  it('seals a record whose entries name ids no store keeps exactly, naming them, never failing', () => {
    // A pair of surrogates is a character of its own and kept; one alone, or a U+0000, is not.
    const odd = ['html-\u0000', 'html-\ud800', 'html-\udbff', 'html-😀'];
    const recordParts: ConversationRecordPart[] = [
      {
        head,
        events: [],
        appDocuments: odd.map((attachmentId) => wire({ ...document, attachmentId })),
        appDocumentChunks: chunksOf(HTML),
      },
    ];
    const keeper = keepAppDocuments(gatherAppDocumentTexts(recordParts), sha256Of);
    const sealed = sealConversationRecordParts({
      parts: recordParts,
      end,
      documentProblem: keeper.problem,
    });
    expect(sealed.ok).toBe(true);
    if (!sealed.ok) return;
    expect(sealed.value.record.appDocuments.map((entry) => entry.attachmentId)).toEqual([
      'html-😀',
    ]);
    expect(sealed.value.droppedAppDocuments).toEqual(
      [0, 1, 2].map((index) => ({
        index,
        reason: `\`appDocuments[${index}].attachmentId\` is not an attachment's id`,
      })),
    );
  });

  it("seals a record whose agent printed far more entries than it keeps, past Postgres's bind limit", () => {
    // One document, and entries enough to pass 65,535 bind parameters were each a row.
    const count = 20_000;
    const entries = Array.from({ length: count }, (_, index) => twinOf(index));
    const recordParts: ConversationRecordPart[] = [
      { head, events: [], appDocuments: entries, appDocumentChunks: chunksOf(HTML) },
    ];
    const digest = counting();
    const keeper = keepAppDocuments(gatherAppDocumentTexts(recordParts), digest.sha256Of);
    const sealed = sealConversationRecordParts({
      parts: recordParts,
      end,
      documentProblem: keeper.problem,
    });
    expect(sealed.ok).toBe(true);
    if (!sealed.ok) return;
    expect(sealed.value.record.appDocuments).toHaveLength(
      CONVERSATION_RECORD_APP_DOCUMENTS_KEPT_MAX,
    );
    expect(sealed.value.droppedAppDocuments).toHaveLength(
      count - CONVERSATION_RECORD_APP_DOCUMENTS_KEPT_MAX,
    );
    expect(sealed.value.droppedAppDocuments[0]).toEqual({
      index: CONVERSATION_RECORD_APP_DOCUMENTS_KEPT_MAX,
      reason: `\`appDocuments[${CONVERSATION_RECORD_APP_DOCUMENTS_KEPT_MAX}]\` is past the ${CONVERSATION_RECORD_APP_DOCUMENTS_KEPT_MAX} app documents a record keeps`,
    });
    expect(digest.hashed).toHaveLength(1);
    expect(keeper.kept.size).toBe(1);
    expect(CONVERSATION_RECORD_APP_DOCUMENT_CONTENTS_KEPT_MAX).toBeLessThan(
      CONVERSATION_RECORD_APP_DOCUMENTS_KEPT_MAX,
    );
  });
});
