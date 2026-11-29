import { describe, expect, it } from 'vitest';
import {
  CONVERSATION_RECORD_ID_MAX,
  conversationRecordEnd,
  conversationRecordHead,
} from './conversationRecord.js';
import {
  CONVERSATION_RECORD_BATCH_MAX_BYTES,
  conversationRecordBatchBytes,
  isHarness,
  isHostUrl,
  isRepository,
  RECORD_REFUSAL_REASON_MAX,
  RUNNER_SOCKET_FRAME_LIMIT_BYTES,
  readCellMessage,
  readRunnerMessage,
} from './messages.js';
import type { RecordBatch } from './messages.js';

/** What the other side really sends: the value after `JSON.stringify` and `JSON.parse`. */
const wire = (value: unknown): unknown => JSON.parse(JSON.stringify(value));

const hello = {
  type: 'hello',
  runnerId: 'runner-1',
  repositories: ['sprocket/catalog-portal'],
  harnesses: ['claude', 'codex'],
  runningSessionIds: ['s-1'],
  endedSessions: [{ sessionId: 's-2', status: 'failed', error: 'The sandbox stopped.' }],
};
const update = { type: 'session.update', sessionId: 's-1', status: 'running' };
const start = {
  type: 'session.start',
  sessionId: 's-1',
  workspaceId: 'ws-1',
  repository: 'sprocket/catalog-portal',
  harness: 'claude',
  passPublicKeyPem: '-----BEGIN PUBLIC KEY-----\nabc\n-----END PUBLIC KEY-----\n',
};
const stop = { type: 'session.stop', sessionId: 's-1' };
const agentRun = {
  agent: 'orchestrator',
  prompt: 'Review pull request 7.',
  checkout: { ref: 'refs/pull/7/head', sha: 'b'.repeat(40) },
  agents: [{ name: 'review', description: 'Reviews.', instructions: 'You review.' }],
  files: [{ path: 'factory.yml', content: 'version: 1\n' }],
};
const agentRunReport = {
  state: 'working',
  agents: [{ id: 'conversation-1', agent: 'review', status: 'working' }],
};

describe('harnesses', () => {
  it('knows claude and codex', () => {
    expect(isHarness('claude')).toBe(true);
    expect(isHarness('codex')).toBe(true);
    expect(isHarness('cursor')).toBe(false);
    expect(isHarness(1)).toBe(false);
  });
});

describe('isRepository', () => {
  it.each(['sprocket/catalog-portal', 'acme/web.app', 'a-b/c_d', 'sprocket/a.b'])(
    'accepts %s',
    (value) => expect(isRepository(value)).toBe(true),
  );
  it.each([
    '../etc',
    'sprocket/..',
    'sprocket/.',
    'sprocket/.git',
    'sprocket',
    'a/b/c',
    'sprocket/',
    '/x',
    'a b/c',
    '',
    4,
    null,
  ])('refuses %s', (value) => expect(isRepository(value)).toBe(false));
});

describe('isHostUrl', () => {
  it.each([
    'https://7420-x.e2b.app',
    'http://127.0.0.1:4100',
    'http://localhost:4100',
    'http://[::1]:4100',
  ])('accepts %s', (value) => expect(isHostUrl(value)).toBe(true));
  it.each([
    'http://sprocket.test',
    'wss://7420-x.e2b.app',
    'ws://127.0.0.1:4100',
    'https://u:p@7420-x.e2b.app',
    'https://7420-x.e2b.app/path',
    'https://7420-x.e2b.app/',
    'https://7420-x.e2b.app?x=1',
    'https://7420-x.e2b.app#x',
    'not a url',
    '',
    7,
  ])('refuses %s', (value) => expect(isHostUrl(value)).toBe(false));
});

describe('readRunnerMessage', () => {
  it('reads hello', () => {
    expect(readRunnerMessage(wire(hello))).toEqual({ ok: true, value: hello });
  });
  it('reads a hello with nothing running and nothing ended', () => {
    const empty = { ...hello, repositories: [], runningSessionIds: [], endedSessions: [] };
    expect(readRunnerMessage(wire(empty))).toEqual({ ok: true, value: empty });
  });
  it('reads an ended session without an error', () => {
    const value = { ...hello, endedSessions: [{ sessionId: 's-2', status: 'stopped' }] };
    expect(readRunnerMessage(wire(value)).ok).toBe(true);
  });
  it('reads a hello that names the records it is still copying, and one that names none', () => {
    const value = { ...hello, copyingSessionIds: ['s-1', 's-2'] };
    expect(readRunnerMessage(wire(value))).toEqual({ ok: true, value });
    const none = { ...hello, copyingSessionIds: [] };
    expect(readRunnerMessage(wire(none))).toEqual({ ok: true, value: none });
    // A runner that copies no records leaves it out, and reads as one that left it out.
    expect(readRunnerMessage(wire(hello))).toEqual({ ok: true, value: hello });
  });
  it.each([
    ['not a list', 's-1'],
    ['an empty id', ['']],
    ['an id that is not text', [7]],
    ['null', null],
  ])('refuses a hello whose copyingSessionIds is %s, naming the field', (_name, ids) => {
    const read = readRunnerMessage(wire({ ...hello, copyingSessionIds: ids }));
    expect(read).toEqual({ ok: false, reason: expect.stringContaining('copyingSessionIds') });
  });
  it('reads session.update, with each optional field', () => {
    expect(readRunnerMessage(wire(update)).ok).toBe(true);
    const full = {
      ...update,
      status: 'failed',
      hostUrl: 'https://7420-x.e2b.app',
      title: 'Fix the cart',
      error: 'The clone failed.',
    };
    expect(readRunnerMessage(wire(full))).toEqual({ ok: true, value: full });
    expect(readRunnerMessage(wire({ type: 'session.update', sessionId: 's-1' })).ok).toBe(true);
  });
  it("reads session.update with the headers its host's address needs", () => {
    const value = {
      ...update,
      status: 'running',
      hostUrl: 'https://7420-x.e2b.app',
      hostHeaders: { 'e2b-traffic-access-token': 'tok-sprocket' },
    };
    expect(readRunnerMessage(wire(value))).toEqual({ ok: true, value });
    const none = { ...value, hostHeaders: {} };
    expect(readRunnerMessage(wire(none))).toEqual({ ok: true, value: none });
  });
  it("refuses a host's headers sent without its address, naming the fields", () => {
    const read = readRunnerMessage(wire({ ...update, hostHeaders: { 'x-token': 'tok' } }));
    expect(read).toEqual({
      ok: false,
      reason: expect.stringMatching(/hostHeaders.*hostUrl/),
    });
  });
  it.each([
    ['headers that are no object', 'x-token: hunter2'],
    ['headers in a list', [['x-token', 'hunter2']]],
    ['five headers', Object.fromEntries([1, 2, 3, 4, 5].map((n) => [`x-t-${n}`, 'hunter2']))],
    ['a name in capitals', { 'X-Token': 'hunter2' }],
    ['the authorization header', { authorization: 'hunter2' }],
    ['the host header', { host: 'hunter2' }],
    ["a WebSocket's header", { 'sec-websocket-protocol': 'hunter2' }],
    ['a value with a line break', { 'x-token': 'hunter2\r\nx-more: 1' }],
    ['a value that is no string', { 'x-token': 2 }],
    ['an empty value', { 'x-token': '' }],
    ['a value too long', { 'x-token': `hunter2${'a'.repeat(1024)}` }],
  ])("refuses %s as a host's headers, never quoting them", (_name, hostHeaders) => {
    const read = readRunnerMessage(
      wire({ ...update, hostUrl: 'https://7420-x.e2b.app', hostHeaders }),
    );
    expect(read).toEqual({ ok: false, reason: expect.stringContaining('hostHeaders') });
    expect(JSON.stringify(read)).not.toContain('hunter2');
    expect(JSON.stringify(read)).not.toContain('token');
  });
  it("reads session.update with an agent run's report", () => {
    const value = { ...update, agentRun: agentRunReport };
    expect(readRunnerMessage(wire(value))).toEqual({ ok: true, value });
  });
  it('refuses session.update with a report it cannot read, naming the field', () => {
    const read = readRunnerMessage(wire({ ...update, agentRun: { state: 'paused' } }));
    expect(read).toEqual({ ok: false, reason: expect.stringContaining('agentRun') });
  });

  it.each([
    ['not an object', 'hello'],
    ['null', null],
    ['an array', []],
    ['no type', { runnerId: 'r' }],
    ['an unknown type', { ...stop, type: 'session.pause' }],
    ['a cell message', start],
    ['an extra field on hello', { ...hello, token: 'x' }],
    ['an extra field on session.update', { ...update, secret: 'x' }],
    ['a hello without a runnerId', { ...hello, runnerId: undefined }],
    ['an empty runnerId', { ...hello, runnerId: '' }],
    ['a hello without endedSessions', { ...hello, endedSessions: undefined }],
    ['a bad repository', { ...hello, repositories: ['../etc'] }],
    ['an unknown harness', { ...hello, harnesses: ['cursor'] }],
    ['repositories not an array', { ...hello, repositories: 'sprocket/a' }],
    ['a bad running id', { ...hello, runningSessionIds: [''] }],
    [
      'an ended session still running',
      { ...hello, endedSessions: [{ sessionId: 's', status: 'running' }] },
    ],
    [
      'an ended session with an extra field',
      { ...hello, endedSessions: [{ sessionId: 's', status: 'failed', x: 1 }] },
    ],
    ['an update without a sessionId', { type: 'session.update', status: 'running' }],
    ['an update with an unknown status', { ...update, status: 'paused' }],
    ['an update with a plain http host', { ...update, hostUrl: 'http://sprocket.test' }],
    ['an update with a wss host', { ...update, hostUrl: 'wss://7420-x.e2b.app' }],
    [
      'an update with a host carrying user info',
      { ...update, hostUrl: 'https://u:p@7420-x.e2b.app' },
    ],
    ['an update with an empty title', { ...update, title: '' }],
    ['an update with a numeric error', { ...update, error: 3 }],
  ])('refuses %s', (_name, value) => {
    const read = readRunnerMessage(wire(value));
    expect(read.ok).toBe(false);
  });

  it('names the field in a reason and never what it held', () => {
    const read = readRunnerMessage(wire({ ...update, hostUrl: 'http://hunter2-secret.test' }));
    expect(read).toEqual({ ok: false, reason: expect.stringContaining('hostUrl') });
    expect(JSON.stringify(read)).not.toContain('hunter2');
    const extra = readRunnerMessage(wire({ ...hello, repositories: ['hunter2-secret'] }));
    expect(JSON.stringify(extra)).not.toContain('hunter2');
  });
});

describe('readCellMessage', () => {
  it('reads session.start and session.stop', () => {
    expect(readCellMessage(wire(start))).toEqual({ ok: true, value: start });
    expect(readCellMessage(wire(stop))).toEqual({ ok: true, value: stop });
  });

  it('reads session.start as an agent run', () => {
    const value = { ...start, agentRun };
    expect(readCellMessage(wire(value))).toEqual({ ok: true, value });
  });

  it('reads a session.start that names no repository, as one with none', () => {
    const { repository: _repository, ...withNone } = start;
    expect(readCellMessage(wire(withNone))).toEqual({ ok: true, value: withNone });
    // What a sender writes for none, `undefined`, is no field once it is JSON.
    expect(readCellMessage(wire({ ...start, repository: undefined }))).toEqual({
      ok: true,
      value: withNone,
    });
    const { checkout: _checkout, ...onDefaultBranch } = agentRun;
    const run = { ...withNone, agentRun: onDefaultBranch };
    expect(readCellMessage(wire(run))).toEqual({ ok: true, value: run });
  });

  it('refuses an agent run with a checkout but no repository, naming the fields', () => {
    const { repository: _repository, ...withNone } = start;
    const read = readCellMessage(wire({ ...withNone, agentRun }));
    expect(read).toEqual({ ok: false, reason: expect.stringContaining('checkout') });
    expect(read).toEqual({ ok: false, reason: expect.stringContaining('repository') });
  });

  it.each([
    ['not an object', 'orchestrator'],
    ['without a prompt', { ...agentRun, prompt: undefined }],
    ['with a path climbing out', { ...agentRun, files: [{ path: '../x', content: '' }] }],
  ])('refuses a session.start whose agent run is %s, naming the field', (_name, run) => {
    const read = readCellMessage(wire({ ...start, agentRun: run }));
    expect(read).toEqual({ ok: false, reason: expect.stringContaining('agentRun') });
  });

  it.each(['../etc', 'sprocket/..', 'sprocket/.git', 'sprocket/.'])(
    'refuses a session.start for %s',
    (repository) => {
      expect(readCellMessage(wire({ ...start, repository })).ok).toBe(false);
    },
  );

  it.each([
    ['an unknown type', { ...stop, type: 'session.kill' }],
    ['a runner message', update],
    ['an extra field', { ...start, gitToken: 'x' }],
    ['an extra field on stop', { ...stop, force: true }],
    ['no workspaceId', { ...start, workspaceId: undefined }],
    ['a null repository', { ...start, repository: null }],
    ['an empty repository', { ...start, repository: '' }],
    ['an unknown harness', { ...start, harness: 'cursor' }],
    ['no key', { ...start, passPublicKeyPem: undefined }],
    ['an empty key', { ...start, passPublicKeyPem: '' }],
    ['a stop without a sessionId', { type: 'session.stop' }],
    ['not an object', 4],
  ])('refuses %s', (_name, value) => {
    expect(readCellMessage(wire(value)).ok).toBe(false);
  });
});

describe("a record's batches, its seal and their answers", () => {
  // A session host's thread is its session's id, so the record's head names the session.
  const SESSION = 'session-sprocket-catalog-portal';
  const head = conversationRecordHead({ threadId: SESSION, startedAt: '2026-11-28T10:00:00.000Z' });
  const end = conversationRecordEnd({ endedAt: '2026-11-28T10:15:00.000Z', cutOff: null });
  /** Events as the socket sees them: JSON values it never opens. */
  const events = [
    { sequence: 2, commandId: 'command:create', event: { type: 'thread.created' } },
    { sequence: 5, commandId: null, event: { type: 'a-kind-no-reader-here-names', deep: [[1]] } },
  ];
  const document = { attachmentId: `${SESSION}-html-1`, sha256: 'a'.repeat(64), bytes: 2048 };
  const first = {
    type: 'record.batch',
    sessionId: SESSION,
    sequence: 0,
    part: { head, events, appDocuments: [] },
  };
  const later = {
    type: 'record.batch',
    sessionId: SESSION,
    sequence: 1,
    part: { events: [{ sequence: 9, commandId: null, event: {} }], appDocuments: [document] },
  };
  const seal = { type: 'record.seal', sessionId: SESSION, sequence: 2, end };
  const ack = { type: 'record.ack', sessionId: SESSION, sequence: 1 };
  const resend = { type: 'record.resend', sessionId: SESSION, sequence: 2 };
  const refusal = {
    type: 'record.refused',
    sessionId: SESSION,
    sequence: 3,
    reason: '`sequence` comes after the seal: no batch follows a sealed record',
  };

  it('reads the first batch, with the head, and a later one, without', () => {
    expect(readRunnerMessage(wire(first))).toEqual({ ok: true, value: first });
    expect(readRunnerMessage(wire(later))).toEqual({ ok: true, value: later });
  });

  it('reads a first batch with nothing but the head, and a later one with only a document', () => {
    const headOnly = { ...first, part: { head, events: [], appDocuments: [] } };
    expect(readRunnerMessage(wire(headOnly))).toEqual({ ok: true, value: headOnly });
    const documentOnly = { ...later, part: { events: [], appDocuments: [document] } };
    expect(readRunnerMessage(wire(documentOnly))).toEqual({ ok: true, value: documentOnly });
  });

  it('never opens an event, nor a document, which the record is read with later', () => {
    const odd = {
      ...later,
      part: { events: [null, 3, 'text', [[[]]], { any: { thing: true } }], appDocuments: [7, {}] },
    };
    expect(readRunnerMessage(wire(odd))).toEqual({ ok: true, value: odd });
  });

  it("leaves out what a newer host or runner added to the record's parts, never refusing it", () => {
    const newer = {
      ...first,
      part: {
        head: { ...head, title: 'A newer head field' },
        events,
        appDocuments: [],
        digest: 'x',
      },
    };
    expect(readRunnerMessage(wire(newer))).toEqual({ ok: true, value: first });
    const newerSeal = { ...seal, end: { ...end, endedBy: 'a newer end field' } };
    expect(readRunnerMessage(wire(newerSeal))).toEqual({ ok: true, value: seal });
  });

  it('reads the seal, whole or cut off', () => {
    expect(readRunnerMessage(wire(seal))).toEqual({ ok: true, value: seal });
    const cut = { ...seal, end: { ...end, cutOff: 'unfinished' } };
    expect(readRunnerMessage(wire(cut))).toEqual({ ok: true, value: cut });
  });

  it("reads the cell's ack, its resend and its refusal", () => {
    expect(readCellMessage(wire(ack))).toEqual({ ok: true, value: ack });
    expect(readCellMessage(wire({ ...ack, sequence: 0 }))).toEqual({
      ok: true,
      value: { ...ack, sequence: 0 },
    });
    expect(readCellMessage(wire(resend))).toEqual({ ok: true, value: resend });
    // A resend from the first: the cell holds nothing of the record.
    expect(readCellMessage(wire({ ...resend, sequence: 0 }))).toEqual({
      ok: true,
      value: { ...resend, sequence: 0 },
    });
    expect(readCellMessage(wire(refusal))).toEqual({ ok: true, value: refusal });
  });

  it.each<[string, unknown, string]>([
    ['a first batch with no head', { ...first, part: { events, appDocuments: [] } }, 'part'],
    ['a head in a later batch', { ...later, part: { ...later.part, head } }, 'part.head'],
    [
      "a head that is no record's",
      { ...first, part: { ...first.part, head: { ...head, format: 'other' } } },
      'format',
    ],
    [
      "a head of another session's thread",
      {
        ...first,
        part: { ...first.part, head: { ...head, threadId: 'session-sprocket-another' } },
      },
      'part.head.threadId',
    ],
    [
      'a later batch that holds nothing',
      { ...later, part: { events: [], appDocuments: [] } },
      'part',
    ],
    ['no part', { ...first, part: undefined }, 'part'],
    ['a part that is no object', { ...first, part: [head] }, 'part'],
    ['a part with no events', { ...later, part: { appDocuments: [] } }, 'events'],
    [
      'events that are no list',
      { ...later, part: { events: {}, appDocuments: [] } },
      'part.events',
    ],
    ['a part with no documents', { ...later, part: { events } }, 'appDocuments'],
    [
      'documents that are no list',
      { ...later, part: { events, appDocuments: document } },
      'part.appDocuments',
    ],
    ['a negative number', { ...later, sequence: -1 }, 'sequence'],
    ['a number that is not whole', { ...later, sequence: 1.5 }, 'sequence'],
    ['a number as text', { ...later, sequence: '1' }, 'sequence'],
    ['an empty session', { ...later, sessionId: '' }, 'sessionId'],
    [
      'a session id longer than a record names',
      { ...later, sessionId: 's'.repeat(CONVERSATION_RECORD_ID_MAX + 1) },
      'sessionId',
    ],
    ['a session id with spaces around it', { ...later, sessionId: ` ${SESSION}` }, 'sessionId'],
    ['an extra field', { ...later, runnerId: 'runner-1' }, 'runnerId'],
    ['a seal numbered 0', { ...seal, sequence: 0 }, 'sequence'],
    ['a seal with no end', { ...seal, end: undefined }, 'end'],
    ['a seal whose end has no time', { ...seal, end: { cutOff: null } }, 'endedAt'],
    [
      'a seal with a reason no reader knows',
      { ...seal, end: { ...end, cutOff: 'lost' } },
      'cutOff',
    ],
    ['a seal with an extra field', { ...seal, part: later.part }, 'part'],
  ])('refuses %s, naming the field', (_name, value, field) => {
    const read = readRunnerMessage(wire(value));
    expect(read).toEqual({ ok: false, reason: expect.stringContaining(field) });
  });

  it.each<[string, unknown, string]>([
    ['an ack with no number', { ...ack, sequence: undefined }, 'sequence'],
    ['an ack with a negative number', { ...ack, sequence: -1 }, 'sequence'],
    ['an ack for no session', { ...ack, sessionId: '' }, 'sessionId'],
    ['an ack with an extra field', { ...ack, batches: 2 }, 'batches'],
    ['a resend with no number', { ...resend, sequence: undefined }, 'sequence'],
    ['a resend with a negative number', { ...resend, sequence: -1 }, 'sequence'],
    ['a resend for no session', { ...resend, sessionId: '' }, 'sessionId'],
    ['a resend with an extra field', { ...resend, reason: 'x' }, 'reason'],
    ['a refusal with no reason', { ...refusal, reason: undefined }, 'reason'],
    ['a refusal with an empty reason', { ...refusal, reason: ' ' }, 'reason'],
    [
      'a refusal with a reason too long',
      { ...refusal, reason: 'x'.repeat(RECORD_REFUSAL_REASON_MAX + 1) },
      'reason',
    ],
    ['a refusal with a number as text', { ...refusal, sequence: '3' }, 'sequence'],
  ])('refuses %s, naming the field', (_name, value, field) => {
    const read = readCellMessage(wire(value));
    expect(read).toEqual({ ok: false, reason: expect.stringContaining(field) });
  });

  it('keeps each side to its own messages', () => {
    expect(readCellMessage(wire(first)).ok).toBe(false);
    expect(readCellMessage(wire(seal)).ok).toBe(false);
    expect(readRunnerMessage(wire(ack)).ok).toBe(false);
    expect(readRunnerMessage(wire(resend)).ok).toBe(false);
    expect(readRunnerMessage(wire(refusal)).ok).toBe(false);
  });

  it('never quotes what a field held', () => {
    const reads = [
      readRunnerMessage(wire({ ...later, sequence: 'hunter2' })),
      readRunnerMessage(
        wire({ ...first, part: { ...first.part, head: { ...head, threadId: 'hunter2' } } }),
      ),
      readRunnerMessage(wire({ ...seal, end: { ...end, cutOff: 'hunter2' } })),
      readCellMessage(wire({ ...refusal, sessionId: ' hunter2' })),
    ];
    for (const read of reads) {
      expect(read.ok).toBe(false);
      expect(JSON.stringify(read)).not.toContain('hunter2');
    }
  });

  it('counts a batch as the socket carries it: its JSON, in UTF-8', () => {
    const batch = {
      ...later,
      part: { events: [{ text: 'café, 東京 and 🚀' }], appDocuments: [] },
    } as RecordBatch;
    expect(conversationRecordBatchBytes(batch)).toBe(Buffer.byteLength(JSON.stringify(batch)));
    expect(CONVERSATION_RECORD_BATCH_MAX_BYTES).toBe(RUNNER_SOCKET_FRAME_LIMIT_BYTES);
  });

  it('refuses a batch that would not fit in one frame of the socket', () => {
    const room =
      CONVERSATION_RECORD_BATCH_MAX_BYTES -
      conversationRecordBatchBytes({
        ...later,
        part: { events: [''], appDocuments: [] },
      } as RecordBatch);
    const fits = { ...later, part: { events: ['x'.repeat(room)], appDocuments: [] } };
    expect(conversationRecordBatchBytes(fits as RecordBatch)).toBe(
      CONVERSATION_RECORD_BATCH_MAX_BYTES,
    );
    expect(readRunnerMessage(wire(fits)).ok).toBe(true);
    const over = { ...later, part: { events: ['x'.repeat(room + 1)], appDocuments: [] } };
    expect(readRunnerMessage(wire(over))).toEqual({
      ok: false,
      reason: expect.stringContaining(String(CONVERSATION_RECORD_BATCH_MAX_BYTES)),
    });
  });
});
