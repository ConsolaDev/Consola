import { describe, expect, it } from 'vitest';
import {
  APP_DOCUMENT_POLICY_DOMAINS_MAX,
  CONVERSATION_RECORD_APP_DOCUMENT_MAX_BYTES,
  CONVERSATION_RECORD_CUT_OFF_REASONS,
  CONVERSATION_RECORD_FORMAT,
  CONVERSATION_RECORD_VERSION,
  conversationRecordEnd,
  conversationRecordHead,
  readConversationRecordAppDocument,
  readConversationRecordEnd,
  readConversationRecordFrame,
  readConversationRecordHead,
  sealConversationRecord,
} from './conversationRecord.js';
import type { ConversationRecordAppDocument } from './conversationRecord.js';

const wire = (value: unknown): Record<string, unknown> =>
  JSON.parse(JSON.stringify(value)) as Record<string, unknown>;

const THREAD = 'session-sprocket-catalog-portal';

/** Two events as the frame sees them: JSON values it never opens. */
const events = [
  { sequence: 2, commandId: 'command:create', event: { type: 'thread.created' } },
  { sequence: 5, commandId: null, event: { type: 'a-kind-the-frame-never-names', deep: [[[1]]] } },
];

const document: ConversationRecordAppDocument = {
  attachmentId: 'session-sprocket-catalog-portal-html-1',
  sha256: 'a'.repeat(64),
  bytes: 2048,
  csp: {
    connectDomains: ['https://api.sprocket.example'],
    resourceDomains: ['https://*.sprocket.example'],
  },
};

const head = conversationRecordHead({ threadId: THREAD, startedAt: '2026-11-28T10:00:00.000Z' });
const end = conversationRecordEnd({ endedAt: '2026-11-28T10:15:00.000Z', cutOff: null });
/** The record a seal of good parts makes: none of them refused, no document left out. */
const sealedFrom = (parts: Parameters<typeof sealConversationRecord>[0]) => {
  const seal = sealConversationRecord(parts);
  if (!seal.ok) throw new Error(seal.reason);
  expect(seal.value.droppedAppDocuments).toEqual([]);
  return seal.value.record;
};

const sealed = (
  overrides: { cutOff?: (typeof CONVERSATION_RECORD_CUT_OFF_REASONS)[number] } = {},
) =>
  sealedFrom({
    head,
    events,
    appDocuments: [document],
    end: { ...end, cutOff: overrides.cutOff ?? null },
  });

/** The sealed record through JSON, with `change` applied to it. */
const changed = (change: (record: Record<string, unknown>) => void) => {
  const record = wire(sealed());
  change(record);
  return record;
};

const documents = (record: Record<string, unknown>) =>
  record.appDocuments as Array<Record<string, unknown>>;

const reasonFor = (value: unknown): string => {
  const read = readConversationRecordFrame(value);
  if (read.ok) throw new Error('the frame was read');
  return read.reason;
};

describe('an ended session record’s frame', () => {
  it('seals the parts in the order they become known: the head, the body, then the end', () => {
    expect(sealed()).toEqual({
      format: CONVERSATION_RECORD_FORMAT,
      version: CONVERSATION_RECORD_VERSION,
      threadId: THREAD,
      startedAt: '2026-11-28T10:00:00.000Z',
      events,
      appDocuments: [document],
      endedAt: '2026-11-28T10:15:00.000Z',
      cutOff: null,
    });
    expect(Object.keys(sealed())).toEqual([
      'format',
      'version',
      'threadId',
      'startedAt',
      'events',
      'appDocuments',
      'endedAt',
      'cutOff',
    ]);
  });

  it('reads the frame back after JSON, and gives the events back unopened', () => {
    const read = readConversationRecordFrame(wire(sealed()));
    expect(read).toEqual({
      ok: true,
      value: { ...sealed(), droppedAppDocuments: [] },
    });
  });

  it.each(CONVERSATION_RECORD_CUT_OFF_REASONS)('reads a record cut off as %s', (cutOff) => {
    const read = readConversationRecordFrame(wire(sealed({ cutOff })));
    expect(read.ok && read.value.cutOff).toBe(cutOff);
  });

  it('reads the head and the end on their own, wherever they travel', () => {
    expect(readConversationRecordHead(wire(head))).toEqual({ ok: true, value: head });
    expect(readConversationRecordEnd(wire(end))).toEqual({ ok: true, value: end });
    // From a whole record, each takes its own fields and nothing else.
    expect(readConversationRecordHead(wire(sealed()))).toEqual({ ok: true, value: head });
    expect(readConversationRecordEnd(wire(sealed()))).toEqual({ ok: true, value: end });
  });

  it('seals the record of a host that crashed: the sealer writes its end, not the host', () => {
    const crashed = sealedFrom({
      head,
      events: events.slice(0, 1),
      end: conversationRecordEnd({ endedAt: '2026-11-28T10:03:00.000Z', cutOff: 'unfinished' }),
    });
    const read = readConversationRecordFrame(wire(crashed));
    expect(read.ok && read.value).toMatchObject({
      endedAt: '2026-11-28T10:03:00.000Z',
      cutOff: 'unfinished',
      appDocuments: [],
    });
  });

  it('leaves out a field it does not name, so a newer writer’s optional field keeps the version', () => {
    const read = readConversationRecordFrame(
      changed((record) => {
        record.title = 'Catalog portal';
        const [first] = documents(record);
        if (first === undefined) throw new Error('no document');
        first.preview = 'later';
        (first.csp as Record<string, unknown>).workerDomains = ['https://worker.sprocket.example'];
      }),
    );
    expect(read).toEqual({ ok: true, value: { ...sealed(), droppedAppDocuments: [] } });
  });

  it.each<[string, (record: Record<string, unknown>) => void, string]>([
    ['no format', (record) => delete record.format, "`format` is not a conversation record's"],
    [
      'another format',
      (record) => (record.format = 'consola.runner-message'),
      "`format` is not a conversation record's",
    ],
    [
      'no version',
      (record) => delete record.version,
      '`version` is not one this reader reads (it reads 1)',
    ],
    [
      'a newer version',
      (record) => (record.version = 2),
      '`version` is not one this reader reads (it reads 1)',
    ],
    [
      'a version as text',
      (record) => (record.version = '1'),
      '`version` is not one this reader reads (it reads 1)',
    ],
    ['no thread', (record) => delete record.threadId, 'the record has no `threadId`'],
    ['a blank thread', (record) => (record.threadId = ''), "`threadId` is not a thread's id"],
    [
      'a thread padded with spaces',
      (record) => (record.threadId = ` ${THREAD}`),
      "`threadId` is not a thread's id",
    ],
    [
      'a thread id too long',
      (record) => (record.threadId = 's'.repeat(257)),
      "`threadId` is not a thread's id",
    ],
    ['no start', (record) => delete record.startedAt, 'the record has no `startedAt`'],
    [
      'a start that is no time',
      (record) => (record.startedAt = 'yesterday'),
      '`startedAt` is not a UTC time in ISO form',
    ],
    [
      'a start in another zone',
      (record) => (record.startedAt = '2026-11-28T11:00:00+01:00'),
      '`startedAt` is not a UTC time in ISO form',
    ],
    ['no end', (record) => delete record.endedAt, 'the record has no `endedAt`'],
    [
      'an end of 13 months',
      (record) => (record.endedAt = '2026-13-01T00:00:00Z'),
      '`endedAt` is not a UTC time in ISO form',
    ],
    ['no cutOff', (record) => delete record.cutOff, 'the record has no `cutOff`'],
    [
      'an unknown cutOff',
      (record) => (record.cutOff = 'lost'),
      '`cutOff` is neither null nor a reason the record names',
    ],
    ['no events', (record) => delete record.events, 'the record has no `events`'],
    ['events that are not a list', (record) => (record.events = {}), '`events` is not a list'],
    ['no appDocuments', (record) => delete record.appDocuments, 'the record has no `appDocuments`'],
    [
      'appDocuments that are not a list',
      (record) => (record.appDocuments = {}),
      '`appDocuments` is not a list',
    ],
  ])('refuses a record with %s', (_name, change, reason) => {
    expect(reasonFor(changed(change))).toBe(reason);
  });

  it.each([
    ['null', null],
    ['a list', []],
    ['text', 'a record'],
  ])('refuses %s', (_name, value) => {
    expect(reasonFor(value)).toBe('the record is not an object');
  });

  it.each<[string, (entry: Record<string, unknown>) => void, string]>([
    ['not an object', () => undefined, '`appDocuments[1]` is not an object'],
    [
      'no id',
      (entry) => delete entry.attachmentId,
      "`appDocuments[1].attachmentId` is not an attachment's id",
    ],
    [
      'a blank id',
      (entry) => (entry.attachmentId = '  '),
      "`appDocuments[1].attachmentId` is not an attachment's id",
    ],
    // What no text column keeps exactly: Postgres refuses U+0000, and keeps a lone surrogate as
    // U+FFFD, so two such ids would clash there.
    [
      'an id with U+0000',
      (entry) => (entry.attachmentId = 'html\u0000-1'),
      "`appDocuments[1].attachmentId` is not an attachment's id",
    ],
    [
      'an id with a lone surrogate',
      (entry) => (entry.attachmentId = 'html-\ud800'),
      "`appDocuments[1].attachmentId` is not an attachment's id",
    ],
    [
      'an id past the longest',
      (entry) => (entry.attachmentId = 'h'.repeat(257)),
      "`appDocuments[1].attachmentId` is not an attachment's id",
    ],
    [
      'no hash',
      (entry) => delete entry.sha256,
      '`appDocuments[1].sha256` is not a SHA-256 digest in lowercase hex',
    ],
    [
      'a hash in uppercase',
      (entry) => (entry.sha256 = 'A'.repeat(64)),
      '`appDocuments[1].sha256` is not a SHA-256 digest in lowercase hex',
    ],
    // The hash and the policy reach text columns too: their patterns are ASCII, whole-string.
    [
      'a hash with U+0000',
      (entry) => (entry.sha256 = `${'a'.repeat(63)}\u0000`),
      '`appDocuments[1].sha256` is not a SHA-256 digest in lowercase hex',
    ],
    [
      'a policy domain with U+0000 or a lone surrogate',
      (entry) =>
        (entry.csp = {
          connectDomains: ['https://sprocket.example\u0000', 'https://\ud800.example'],
        }),
      "`appDocuments[1].csp.connectDomains` holds what an MCP app's policy may not",
    ],
    [
      'a size over the cap',
      (entry) => (entry.bytes = CONVERSATION_RECORD_APP_DOCUMENT_MAX_BYTES + 1),
      `\`appDocuments[1].bytes\` is not a size from 0 to ${CONVERSATION_RECORD_APP_DOCUMENT_MAX_BYTES}`,
    ],
    [
      'a size that is not whole',
      (entry) => (entry.bytes = 1.5),
      `\`appDocuments[1].bytes\` is not a size from 0 to ${CONVERSATION_RECORD_APP_DOCUMENT_MAX_BYTES}`,
    ],
    [
      'a policy that is no object',
      (entry) => (entry.csp = 'none'),
      '`appDocuments[1].csp` is not a policy',
    ],
    [
      'a policy with a domain t3 would not accept',
      (entry) => (entry.csp = { connectDomains: ['javascript:alert(1)'] }),
      "`appDocuments[1].csp.connectDomains` holds what an MCP app's policy may not",
    ],
    [
      'a policy with an empty list',
      (entry) => (entry.csp = { frameDomains: [] }),
      "`appDocuments[1].csp.frameDomains` holds what an MCP app's policy may not",
    ],
    [
      'a policy with too many domains',
      (entry) =>
        (entry.csp = {
          resourceDomains: Array.from(
            { length: APP_DOCUMENT_POLICY_DOMAINS_MAX + 1 },
            (_, index) => `https://cdn${index}.sprocket.example`,
          ),
        }),
      "`appDocuments[1].csp.resourceDomains` holds what an MCP app's policy may not",
    ],
  ])('leaves out a document with %s, and reads the rest of the record', (_name, change, reason) => {
    const bad: Record<string, unknown> = { ...document, attachmentId: 'session-sprocket-html-2' };
    change(bad);
    const read = readConversationRecordFrame(
      changed((record) => documents(record).push(_name === 'not an object' ? (5 as never) : bad)),
    );
    expect(read).toEqual({
      ok: true,
      value: { ...sealed(), droppedAppDocuments: [{ index: 1, reason }] },
    });
  });

  it('leaves out a document that repeats another’s id', () => {
    const read = readConversationRecordFrame(
      changed((record) => documents(record).push({ ...document, bytes: 1 })),
    );
    expect(read).toEqual({
      ok: true,
      value: {
        ...sealed(),
        droppedAppDocuments: [
          { index: 1, reason: "`appDocuments[1].attachmentId` repeats another document's" },
        ],
      },
    });
  });

  it('reads one document’s entry on its own, keeping a policy as t3 keeps it', () => {
    expect(readConversationRecordAppDocument(wire(document))).toEqual({
      ok: true,
      value: document,
    });
    expect(readConversationRecordAppDocument({ ...document, csp: {} })).toEqual({
      ok: true,
      value: {
        attachmentId: document.attachmentId,
        sha256: document.sha256,
        bytes: document.bytes,
      },
    });
    expect(readConversationRecordAppDocument({ ...document, sha256: 'b' })).toEqual({
      ok: false,
      reason: '`sha256` is not a SHA-256 digest in lowercase hex',
    });
  });

  it('names the field in a reason, never what the field held', () => {
    const secret = 'sprocket-secret-4f2a';
    const reasons = [
      reasonFor(changed((record) => (record.cutOff = secret))),
      reasonFor(changed((record) => (record.startedAt = secret))),
      reasonFor(changed((record) => (record.threadId = ` ${secret}`))),
    ];
    for (const reason of reasons) expect(reason).not.toContain(secret);
    const read = readConversationRecordFrame(
      changed((record) =>
        documents(record).push({ ...document, attachmentId: 'x', sha256: secret }),
      ),
    );
    expect(JSON.stringify(read.ok && read.value.droppedAppDocuments)).not.toContain(secret);
  });

  it('never throws on what it reads', () => {
    for (const value of [
      undefined,
      0,
      true,
      { format: CONVERSATION_RECORD_FORMAT },
      { ...wire(sealed()), appDocuments: [null, [], 'x'] },
    ]) {
      expect(() => readConversationRecordFrame(value)).not.toThrow();
    }
  });

  it('builds a head and an end only from values its reader takes, for the side that writes its own', () => {
    expect(() =>
      conversationRecordHead({ threadId: '', startedAt: '2026-11-28T10:00:00Z' }),
    ).toThrow("`threadId` is not a thread's id");
    expect(() => conversationRecordEnd({ endedAt: 'soon', cutOff: null })).toThrow(
      '`endedAt` is not a UTC time in ISO form',
    );
  });

  // The documents are the host's, so the agent's to print: a sealer reads each line as it comes
  // and cannot see a repeat in one entry, so the seal leaves out what the reader leaves out.
  it('seals a record whose host printed the same document twice, keeping the first', () => {
    const seal = sealConversationRecord({
      head,
      events,
      appDocuments: [document, { ...document, bytes: 1 }],
      end,
    });
    expect(seal).toEqual({
      ok: true,
      value: {
        record: sealed(),
        droppedAppDocuments: [
          { index: 1, reason: "`appDocuments[1].attachmentId` repeats another document's" },
        ],
      },
    });
    if (seal.ok) {
      expect(readConversationRecordFrame(wire(seal.value.record))).toEqual({
        ok: true,
        value: { ...sealed(), droppedAppDocuments: [] },
      });
    }
  });

  it('seals a record whose host printed a document with a bad hash, leaving it out', () => {
    const seal = sealConversationRecord({
      head,
      events,
      appDocuments: [{ ...document, sha256: 'not-a-digest' }, document],
      end,
    });
    expect(seal).toEqual({
      ok: true,
      value: {
        record: sealed(),
        droppedAppDocuments: [
          { index: 0, reason: '`appDocuments[0].sha256` is not a SHA-256 digest in lowercase hex' },
        ],
      },
    });
  });

  it('refuses to seal a head or an end its reader would refuse, and never throws', () => {
    expect(sealConversationRecord({ head: { ...head, threadId: ' padded' }, events, end })).toEqual(
      { ok: false, reason: "`threadId` is not a thread's id" },
    );
    expect(sealConversationRecord({ head, events, end: { ...end, endedAt: 'soon' } })).toEqual({
      ok: false,
      reason: '`endedAt` is not a UTC time in ISO form',
    });
    const hostile: unknown[] = [
      null,
      5,
      'x',
      [],
      { attachmentId: 7 },
      { ...document, csp: 'none' },
    ];
    expect(() =>
      sealConversationRecord({ head, events, appDocuments: hostile, end }),
    ).not.toThrow();
    const seal = sealConversationRecord({ head, events, appDocuments: hostile, end });
    expect(seal.ok && seal.value.droppedAppDocuments.map(({ index }) => index)).toEqual([
      0, 1, 2, 3, 4, 5,
    ]);
  });
});
