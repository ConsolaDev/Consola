import { describe, expect, it } from 'vitest';
import { AGENT_RUN_SUMMARY_MAX } from './agentRun.js';
import { conversationRecordHead } from './conversationRecord.js';
import {
  HOST_LINE_TYPES,
  HOST_RECORD_COPY_OUTCOMES,
  HOST_SESSION_STATUSES,
  readHostLine,
} from './hostLine.js';
import type { HostLine } from './hostLine.js';
import { readStartScriptLine } from './startScript.js';

const wire = (value: unknown): unknown => JSON.parse(JSON.stringify(value));

describe('readHostLine', () => {
  it.each<HostLine>([
    { type: 'ready', port: 7420 },
    { type: 'ready', port: 1 },
    { type: 'ready', port: 65_535 },
    { type: 'dev-pass', pass: 'a.b.c', expiresInSeconds: 43_200 },
    { type: 'title', title: 'Sprocket catalog' },
    { type: 'title', title: '' },
    { type: 'status', status: 'working' },
    { type: 'status', status: 'waiting' },
    { type: 'status', status: 'idle' },
    { type: 'exit', reason: 'idle' },
    { type: 'agent-run', state: 'working' },
    {
      type: 'agent-run',
      state: 'done',
      summary: 'Posted the review.',
      agents: [
        { id: 'thread-2', agent: 'reviewer', status: 'done', summary: 'Two findings.' },
        { id: 'thread-3', agent: 'tester', status: 'failed' },
      ],
    },
  ])('reads %j', (line) => {
    expect(readHostLine(wire(line))).toEqual({ ok: true, value: line });
  });

  it('names every type it reads in HOST_LINE_TYPES', () => {
    expect([...HOST_LINE_TYPES].sort()).toEqual([
      'agent-run',
      'dev-pass',
      'exit',
      'ready',
      'record-app-document',
      'record-app-document-chunk',
      'record-done',
      'record-event',
      'record-head',
      'sandbox-link',
      'status',
      'title',
    ]);
  });

  it("names the host's session statuses, which are not the cell's", () => {
    expect(HOST_SESSION_STATUSES).toEqual(['working', 'waiting', 'idle']);
  });

  it.each([
    ['not an object', 'ready'],
    ['null', null],
    ['a list', [{ type: 'ready', port: 1 }]],
    ['no type', { port: 7420 }],
    ['an unknown type', { type: 'hello' }],
    ['a ready line with no port', { type: 'ready' }],
    ['a port of 0', { type: 'ready', port: 0 }],
    ['a port out of range', { type: 'ready', port: 65_536 }],
    ['a port that is not whole', { type: 'ready', port: 74.2 }],
    ['a port as text', { type: 'ready', port: '7420' }],
    ['an extra field', { type: 'ready', port: 7420, host: '0.0.0.0' }],
    ['a dev pass with no lifetime', { type: 'dev-pass', pass: 'a.b.c' }],
    ['a dev pass that is not text', { type: 'dev-pass', pass: 7, expiresInSeconds: 60 }],
    ['a dev pass lifetime as text', { type: 'dev-pass', pass: 'a.b.c', expiresInSeconds: '60' }],
    ['a title that is not text', { type: 'title', title: 7 }],
    ['a title line with no title', { type: 'title' }],
    ['an unknown status', { type: 'status', status: 'busy' }],
    ["the cell's status", { type: 'status', status: 'running' }],
    ['a status line with no status', { type: 'status' }],
    ['an exit with no reason', { type: 'exit' }],
    ['an exit for another reason', { type: 'exit', reason: 'done' }],
    ["the start script's exit", { type: 'exit', reason: 'clone-failed', message: 'x' }],
    ['an agent run with an unknown state', { type: 'agent-run', state: 'paused' }],
    ['an agent run with no state', { type: 'agent-run', summary: 'x' }],
    ['an agent run with an extra field', { type: 'agent-run', state: 'done', cost: 1 }],
    [
      'an agent run whose summary is too long',
      { type: 'agent-run', state: 'done', summary: 'x'.repeat(AGENT_RUN_SUMMARY_MAX + 1) },
    ],
    [
      'an agent run whose agent has an unknown status',
      { type: 'agent-run', state: 'working', agents: [{ id: 'a', agent: 'b', status: 'idle' }] },
    ],
  ])('refuses %s', (_case, value) => {
    expect(readHostLine(wire(value)).ok).toBe(false);
  });

  it('names the field in a reason and never what it held', () => {
    const port = readHostLine(wire({ type: 'ready', port: 'hunter2' }));
    expect(port).toEqual({ ok: false, reason: expect.stringContaining('port') });
    expect(JSON.stringify(port)).not.toContain('hunter2');
    const status = readHostLine(wire({ type: 'status', status: 'hunter2' }));
    expect(status).toEqual({ ok: false, reason: expect.stringContaining('status') });
    expect(JSON.stringify(status)).not.toContain('hunter2');
    const extra = readHostLine(wire({ type: 'title', title: 'x', token: 'hunter2' }));
    expect(extra).toEqual({ ok: false, reason: expect.stringContaining('token') });
    expect(JSON.stringify(extra)).not.toContain('hunter2');
    const run = readHostLine(wire({ type: 'agent-run', state: 'hunter2' }));
    expect(run).toEqual({ ok: false, reason: expect.stringContaining('state') });
    expect(JSON.stringify(run)).not.toContain('hunter2');
  });

  describe("the session's record", () => {
    const head = conversationRecordHead({
      threadId: 'session-sprocket-catalog-portal',
      startedAt: '2026-11-28T10:00:00.000Z',
    });
    const document = {
      attachmentId: 'session-sprocket-catalog-portal-html-1',
      sha256: 'a'.repeat(64),
      bytes: 2048,
      csp: { connectDomains: ['https://api.sprocket.example'] },
    };

    it.each<HostLine>([
      { type: 'record-head', head },
      {
        type: 'record-event',
        event: { sequence: 2, commandId: null, event: { type: 'thread.created' } },
      },
      { type: 'record-event', event: null },
      { type: 'record-event', event: [[['a kind no reader here names']]] },
      { type: 'record-app-document', document },
      ...HOST_RECORD_COPY_OUTCOMES.map(
        (copy): HostLine => ({ type: 'record-done', copy, events: 12, appDocuments: 1 }),
      ),
      { type: 'record-done', copy: 'whole', events: 0, appDocuments: 0 },
    ])('reads %j', (line) => {
      expect(readHostLine(wire(line))).toEqual({ ok: true, value: line });
    });

    it('names what a host says of its copy', () => {
      expect(HOST_RECORD_COPY_OUTCOMES).toEqual(['whole', 'fell-behind', 'too-large']);
    });

    it("leaves out what a newer host added to the record's head or a document, never refusing it", () => {
      const newerHead = { type: 'record-head', head: { ...head, title: 'A newer head field' } };
      expect(readHostLine(wire(newerHead))).toEqual({
        ok: true,
        value: { type: 'record-head', head },
      });
      const newerDocument = {
        type: 'record-app-document',
        document: { ...document, csp: { ...document.csp, workerDomains: [] }, kind: 'html' },
      };
      expect(readHostLine(wire(newerDocument))).toEqual({
        ok: true,
        value: { type: 'record-app-document', document },
      });
    });

    it.each<[string, unknown, string]>([
      ['a head line with no head', { type: 'record-head' }, 'head'],
      [
        "a head that is no record's",
        { type: 'record-head', head: { ...head, version: 2 } },
        'version',
      ],
      [
        'a head with no thread',
        { type: 'record-head', head: { ...head, threadId: '' } },
        'threadId',
      ],
      ['an extra field on the head line', { type: 'record-head', head, sequence: 1 }, 'sequence'],
      ['an event line with no event', { type: 'record-event' }, 'event'],
      ['an extra field on the event line', { type: 'record-event', event: {}, n: 3 }, 'n'],
      ['a document line with no document', { type: 'record-app-document' }, 'document'],
      [
        'a document with no hash',
        { type: 'record-app-document', document: { ...document, sha256: 'A' } },
        'sha256',
      ],
      ['a document that is no object', { type: 'record-app-document', document: 'x' }, 'document'],
      ['a done line with no word', { type: 'record-done', events: 1, appDocuments: 0 }, 'copy'],
      [
        "a done line in the seal's words",
        { type: 'record-done', copy: 'unfinished', events: 1, appDocuments: 0 },
        'copy',
      ],
      [
        'a done line that ends the record',
        { type: 'record-done', copy: 'whole', events: 1, appDocuments: 0, cutOff: null },
        'cutOff',
      ],
      [
        'a done line with no event count',
        { type: 'record-done', copy: 'whole', appDocuments: 0 },
        'events',
      ],
      [
        'a done line with no document count',
        { type: 'record-done', copy: 'whole', events: 1 },
        'appDocuments',
      ],
      [
        'a negative count',
        { type: 'record-done', copy: 'whole', events: -1, appDocuments: 0 },
        'events',
      ],
      [
        'a count that is not whole',
        { type: 'record-done', copy: 'whole', events: 1, appDocuments: 0.5 },
        'appDocuments',
      ],
      [
        'a count as text',
        { type: 'record-done', copy: 'whole', events: '1', appDocuments: 0 },
        'events',
      ],
    ])('refuses %s, naming the field', (_case, value, field) => {
      expect(readHostLine(wire(value))).toEqual({
        ok: false,
        reason: expect.stringContaining(field),
      });
    });

    it('never quotes what a field held', () => {
      for (const value of [
        { type: 'record-head', head: { ...head, startedAt: 'hunter2' } },
        {
          type: 'record-app-document',
          document: { ...document, attachmentId: 7, sha256: 'hunter2' },
        },
        { type: 'record-done', copy: 'hunter2', events: 1, appDocuments: 0 },
        { type: 'record-done', copy: 'whole', events: 'hunter2', appDocuments: 0 },
      ]) {
        const read = readHostLine(wire(value));
        expect(read.ok).toBe(false);
        expect(JSON.stringify(read)).not.toContain('hunter2');
      }
    });
  });

  it("is never the start script's line, nor the other way round", () => {
    const clone = {
      type: 'exit',
      reason: 'clone-failed',
      message: 'The repository was not found.',
    };
    expect(readStartScriptLine(wire(clone)).ok).toBe(true);
    expect(readHostLine(wire(clone)).ok).toBe(false);
    const idle = { type: 'exit', reason: 'idle' };
    expect(readHostLine(wire(idle)).ok).toBe(true);
    expect(readStartScriptLine(wire(idle)).ok).toBe(false);
  });
});
