import { createServer } from 'node:http';
import type { IncomingMessage, Server, ServerResponse } from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MCP_APP_FRAME_SANDBOX, mcpAppDocumentResponse } from '@consola/conversation/mcpApp';
import * as hostRequests from '@consola/host/src/machine/core/requests.ts';
import * as runnerProtocol from '@consola/runner-protocol';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  APP_DOCUMENT_HEADERS,
  APP_DOCUMENT_MAX_BYTES,
  APP_DOCUMENT_SANDBOX,
  APP_DOCUMENTS_SEGMENT,
  MACHINE_SESSIONS_PATH,
  MACHINE_WORKTREES_PATH,
  MachineHostAnswerTooLarge,
  MachineHostCallFailed,
  WORKTREES_ANSWER_MAX_BYTES,
  SESSION_QUERY_PARAM,
  closeMachineSession,
  listMachineSessions,
  listMachineWorktrees,
  openMachineSession,
  readMachineAppDocument,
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

/** A stand-in for the host that answers every call with `status`, `headers` and `body` as given. */
async function serveRaw(
  answer: (url: string) => { status: number; headers: Record<string, string>; body: string },
): Promise<{ socketPath: string; seen: string[] }> {
  const dir = mkdtempSync(join(tmpdir(), 'consola-mhc-'));
  made.push(dir);
  const socketPath = join(dir, 'host.sock');
  const seen: string[] = [];
  const server = createServer((request: IncomingMessage, response: ServerResponse) => {
    seen.push(`${request.method} ${request.url}`);
    request.resume();
    request.on('end', () => {
      const { status, headers, body } = answer(request.url ?? '');
      response.writeHead(status, headers);
      response.end(body);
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
    expect(APP_DOCUMENTS_SEGMENT).toBe(hostRequests.APP_DOCUMENTS_SEGMENT);
  });

  it("holds an app document's answer to mcpAppDocumentResponse's sandbox and headers", () => {
    expect(APP_DOCUMENT_SANDBOX).toBe(MCP_APP_FRAME_SANDBOX);
    const { 'Content-Security-Policy': policy, ...rest } = mcpAppDocumentResponse({
      html: '<p>Sprocket</p>',
      csp: undefined,
    }).headers;
    expect(APP_DOCUMENT_HEADERS).toEqual(rest);
    expect(policy?.startsWith(`sandbox ${APP_DOCUMENT_SANDBOX}; `)).toBe(true);
    expect(APP_DOCUMENT_MAX_BYTES).toBe(
      runnerProtocol.CONVERSATION_RECORD_APP_DOCUMENT_MAX_BYTES + 64 * 1024,
    );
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

  it("lists the worktrees the host's threads name, and the folders it is preparing", async () => {
    // The host's route (`@consola/host`'s `MACHINE_WORKTREES_PATH`, lane A of "A conversation's
    // own worktree"): compared with the host's own constant once both are on one branch.
    expect(MACHINE_WORKTREES_PATH).toBe('/machine/worktrees');
    const answer = {
      worktrees: [
        {
          threadId: 'thread-1',
          parentThreadId: null,
          worktreePath: '/Users/sprocket/.consola/worktrees/catalog-portal-1a2b3c4d',
        },
        {
          threadId: 'side-1',
          parentThreadId: 'thread-1',
          worktreePath: '/Users/sprocket/.consola/worktrees/catalog-portal-1a2b3c4d',
        },
      ],
      preparing: ['/Users/sprocket/.consola/worktrees/catalog-portal-9f8e7d6c'],
    };
    const { socketPath, seen } = await serve(() => ({ status: 200, body: answer }));
    await expect(listMachineWorktrees(socketPath)).resolves.toEqual(answer);
    expect(seen.map(({ method, url }) => `${method} ${url}`)).toEqual(['GET /machine/worktrees']);
  });

  it('reads a long worktree listing, and says plainly when one is past what main reads', async () => {
    const entry = (index: number) => ({
      threadId: `thread-${index}`,
      parentThreadId: null,
      worktreePath: `/Users/sprocket/.consola/worktrees/catalog-portal-${String(index).padStart(8, '0')}`,
    });
    // Past the 256 KiB other answers may be: a record full of archived threads.
    const long = { worktrees: Array.from({ length: 3000 }, (_, i) => entry(i)), preparing: [] };
    expect(JSON.stringify(long).length).toBeGreaterThan(256 * 1024);
    const { socketPath } = await serve(() => ({ status: 200, body: long }));
    await expect(listMachineWorktrees(socketPath)).resolves.toEqual(long);

    const count = Math.ceil(WORKTREES_ANSWER_MAX_BYTES / JSON.stringify(entry(0)).length) + 10;
    const huge = { worktrees: Array.from({ length: count }, (_, i) => entry(i)), preparing: [] };
    const { socketPath: hugeSocket } = await serve(() => ({ status: 200, body: huge }));
    await expect(listMachineWorktrees(hugeSocket)).rejects.toBeInstanceOf(
      MachineHostAnswerTooLarge,
    );
  });

  it('refuses a worktree listing it cannot read: main finds no orphan on a guess', async () => {
    const unreadable = [
      { status: 404, body: { error: 'Not found.' } },
      { status: 200, body: { worktrees: [] } },
      { status: 200, body: { preparing: [] } },
      { status: 200, body: { worktrees: [{ threadId: 't' }], preparing: [] } },
      {
        status: 200,
        body: {
          worktrees: [{ threadId: 't', parentThreadId: null, worktreePath: 'relative/path' }],
          preparing: [],
        },
      },
      { status: 200, body: { worktrees: [], preparing: [7] } },
      { status: 200, body: { worktrees: [], preparing: ['relative'] } },
    ];
    for (const reply of unreadable) {
      const { socketPath } = await serve(() => reply);
      await expect(listMachineWorktrees(socketPath)).rejects.toBeInstanceOf(MachineHostCallFailed);
    }
  });

  it('fails in words when no host is on the socket', async () => {
    await expect(
      listMachineSessions(join(tmpdir(), 'consola-no-such-host.sock')),
    ).rejects.toBeInstanceOf(MachineHostCallFailed);
  });

  describe('an app document', () => {
    const served = mcpAppDocumentResponse({
      html: '<!doctype html><p>Sprocket scrape</p>',
      csp: { connectDomains: ['https://catalog-portal.sprocket.example'] },
    });

    it("is the host's answer: its bytes and its policy, asked by the host's session id", async () => {
      const { socketPath, seen } = await serveRaw(() => ({
        status: 200,
        headers: served.headers,
        body: served.body,
      }));
      const document = await readMachineAppDocument(socketPath, '6f1c2b9e', 'thread-html-1');
      expect(document.status).toBe('document');
      if (document.status !== 'document') return;
      expect(document.body.toString('utf8')).toBe(served.body);
      expect(document.policy).toBe(served.headers['Content-Security-Policy']);
      expect(seen).toEqual(['GET /machine/sessions/6f1c2b9e/app-documents/thread-html-1']);
      // The host reads the path main asks as the document it names.
      expect(hostRequests.appDocumentOfPath(seen[0]?.slice('GET '.length) ?? '')).toEqual({
        sessionId: '6f1c2b9e',
        attachmentId: 'thread-html-1',
      });
    });

    it("is none, in the host's words, when the host has none for the session", async () => {
      const { socketPath } = await serveRaw(() => ({
        status: 404,
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ error: 'Session 6f1c2b9e has no app document thread-html-1.' }),
      }));
      await expect(
        readMachineAppDocument(socketPath, '6f1c2b9e', 'thread-html-1'),
      ).resolves.toEqual({
        status: 'none',
        reason: 'Session 6f1c2b9e has no app document thread-html-1.',
      });
    });

    it('fails, never served, without a header main sends, without the sandbox, or past the cap', async () => {
      const without = (name: string) => {
        const headers: Record<string, string> = { ...served.headers };
        delete headers[name];
        return headers;
      };
      const answers = [
        { status: 200, headers: without('X-Content-Type-Options'), body: served.body },
        { status: 200, headers: without('Cache-Control'), body: served.body },
        {
          status: 200,
          headers: { ...served.headers, 'Content-Type': 'text/html' },
          body: served.body,
        },
        {
          status: 200,
          headers: { ...served.headers, 'Content-Security-Policy': "default-src 'none'" },
          body: served.body,
        },
        {
          status: 200,
          headers: {
            ...served.headers,
            'Content-Security-Policy': 'sandbox allow-scripts allow-forms allow-same-origin; x',
          },
          body: served.body,
        },
        { status: 200, headers: served.headers, body: 'x'.repeat(APP_DOCUMENT_MAX_BYTES + 1) },
        { status: 500, headers: {}, body: '' },
        { status: 404, headers: {}, body: 'not json' },
      ];
      for (const answer of answers) {
        const { socketPath } = await serveRaw(() => answer);
        await expect(
          readMachineAppDocument(socketPath, '6f1c2b9e', 'thread-html-1'),
        ).rejects.toBeInstanceOf(MachineHostCallFailed);
      }
    });
  });
});
