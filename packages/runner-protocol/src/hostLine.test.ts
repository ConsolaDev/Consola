import { describe, expect, it } from 'vitest';
import { AGENT_RUN_SUMMARY_MAX } from './agentRun.js';
import { HOST_LINE_TYPES, HOST_SESSION_STATUSES, readHostLine } from './hostLine.js';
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
