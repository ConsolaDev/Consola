import { createServer } from 'node:http';
import type { IncomingMessage, Server, ServerResponse } from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as hostRequests from '@consola/host/src/machine/core/requests.ts';
import * as runnerProtocol from '@consola/runner-protocol';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  MACHINE_SESSIONS_PATH,
  MachineHostCallFailed,
  SESSION_QUERY_PARAM,
  closeMachineSession,
  listMachineSessions,
  openMachineSession,
  readOpenAnswer,
} from './machineHostClient';

const made: string[] = [];
const servers: Server[] = [];
afterEach(async () => {
  await Promise.all(servers.splice(0).map((server) => new Promise((done) => server.close(done))));
  for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true });
});

type Seen = { method?: string; url?: string; body: string };

/** A stand-in for the host's routes on a Unix socket, answering `answer` to every call. */
async function serve(
  answer: (seen: Seen) => { status: number; body?: unknown },
): Promise<{ socketPath: string; seen: Seen[] }> {
  const dir = mkdtempSync(join(tmpdir(), 'consola-mhc-'));
  made.push(dir);
  const socketPath = join(dir, 'host.sock');
  const seen: Seen[] = [];
  const server = createServer((request: IncomingMessage, response: ServerResponse) => {
    let body = '';
    request.on('data', (chunk: Buffer) => {
      body += chunk.toString();
    });
    request.on('end', () => {
      const call = { method: request.method, url: request.url, body };
      seen.push(call);
      const { status, body: reply } = answer(call);
      response.writeHead(status, { 'content-type': 'application/json' });
      response.end(reply === undefined ? '' : JSON.stringify(reply));
    });
  });
  servers.push(server);
  await new Promise<void>((done) => server.listen(socketPath, done));
  return { socketPath, seen };
}

const QUESTION = {
  type: 'folder-settings',
  cwd: '/Users/sprocket/catalog-portal',
  harnessId: 'personal',
  loads: ['.claude/settings.json', '.mcp.json'],
};

describe("main's calls to the machine host", () => {
  it('loads runner-protocol only when a call needs it, and says in words when it cannot', async () => {
    vi.resetModules();
    vi.doMock('@consola/runner-protocol', () => {
      throw new Error('require() of ES Module in app.asar');
    });
    try {
      // Main's modules load without it: only conversations need it.
      const client = await import('./machineHostClient');
      await expect(client.loadRunnerProtocol()).rejects.toThrow(
        'Conversations are off: main could not load @consola/runner-protocol',
      );
      await expect(
        client.openMachineSession('/nowhere/host.sock', {
          sessionId: 'session-1',
          cwd: '/Users/sprocket/catalog-portal',
          harness: { id: 'personal', driverId: 'claude', extraArgs: [] },
        }),
      ).rejects.toThrow(client.MachineHostCallFailed);
    } finally {
      vi.doUnmock('@consola/runner-protocol');
      vi.resetModules();
    }
  });

  it("names the host's own routes", () => {
    expect(MACHINE_SESSIONS_PATH).toBe(hostRequests.MACHINE_SESSIONS_PATH);
    expect(SESSION_QUERY_PARAM).toBe(hostRequests.SESSION_QUERY_PARAM);
  });

  it('opens a session over the socket and reads the session it answers', async () => {
    const view = {
      sessionId: 'c0ffee',
      harnessId: 'personal',
      instanceId: 'harness-personal',
      cwd: '/w',
    };
    const { socketPath, seen } = await serve(() => ({ status: 201, body: view }));
    const open = {
      sessionId: 'c0ffee',
      cwd: '/w',
      harness: { id: 'personal', driverId: 'claude', extraArgs: [] },
    };
    await expect(openMachineSession(socketPath, open)).resolves.toEqual({
      status: 'opened',
      session: view,
    });
    expect(seen).toEqual([
      { method: 'POST', url: '/machine/sessions', body: JSON.stringify(open) },
    ]);
  });

  it('reads a 409 with a question as the question, and one without as final', () => {
    expect(
      readOpenAnswer(
        {
          status: 409,
          body: JSON.stringify({ error: 'Asks first.', question: QUESTION }),
        },
        runnerProtocol,
      ),
    ).toEqual({
      status: 'question',
      reason: 'Asks first.',
      question: QUESTION,
    });
    expect(
      readOpenAnswer(
        {
          status: 409,
          body: JSON.stringify({ error: 'Its folder is answered no now.' }),
        },
        runnerProtocol,
      ),
    ).toEqual({
      status: 'refused',
      reason: 'Its folder is answered no now.',
    });
    // A question on anything but a 409 is not one main asks.
    expect(
      readOpenAnswer(
        { status: 400, body: JSON.stringify({ error: 'Bad.', question: QUESTION }) },
        runnerProtocol,
      ),
    ).toEqual({
      status: 'refused',
      reason: 'Bad.',
    });
  });

  it('refuses what it cannot read: a strange session, a strange refusal, a failure of the host', () => {
    expect(() =>
      readOpenAnswer({ status: 201, body: JSON.stringify({ sessionId: 'x' }) }, runnerProtocol),
    ).toThrow(MachineHostCallFailed);
    expect(() =>
      readOpenAnswer(
        {
          status: 201,
          body: JSON.stringify({
            sessionId: 'x',
            harnessId: 'h',
            instanceId: 'i',
            cwd: '/',
            extra: 1,
          }),
        },
        runnerProtocol,
      ),
    ).toThrow(MachineHostCallFailed);
    expect(() =>
      readOpenAnswer(
        {
          status: 409,
          body: JSON.stringify({ error: 'x', question: { cwd: 'relative' } }),
        },
        runnerProtocol,
      ),
    ).toThrow(MachineHostCallFailed);
    expect(() => readOpenAnswer({ status: 409, body: 'not json' }, runnerProtocol)).toThrow(
      MachineHostCallFailed,
    );
    expect(() => readOpenAnswer({ status: 500, body: '' }, runnerProtocol)).toThrow(
      MachineHostCallFailed,
    );
  });

  it('lists and closes sessions', async () => {
    const view = {
      sessionId: 'c0ffee',
      harnessId: 'personal',
      instanceId: 'nofolder-personal',
      cwd: '/w',
    };
    const { socketPath, seen } = await serve(({ method, url }) =>
      method === 'GET'
        ? { status: 200, body: { sessions: [view] } }
        : { status: url?.endsWith('/c0ffee') ? 204 : 404 },
    );
    await expect(listMachineSessions(socketPath)).resolves.toEqual([view]);
    await expect(closeMachineSession(socketPath, 'c0ffee')).resolves.toBe(true);
    await expect(closeMachineSession(socketPath, 'gone')).resolves.toBe(false);
    expect(seen.map(({ method, url }) => `${method} ${url}`)).toEqual([
      'GET /machine/sessions',
      'DELETE /machine/sessions/c0ffee',
      'DELETE /machine/sessions/gone',
    ]);
  });

  it('fails in words when no host is on the socket', async () => {
    await expect(
      listMachineSessions(join(tmpdir(), 'consola-no-such-host.sock')),
    ).rejects.toBeInstanceOf(MachineHostCallFailed);
  });
});
