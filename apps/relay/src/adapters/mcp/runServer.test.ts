import { createHash } from 'node:crypto';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { McpError, ToolListChangedNotificationSchema } from '@modelcontextprotocol/sdk/types.js';
import { afterEach, describe, expect, it } from 'vitest';
import type { CallResult, Progress } from '../../application/ports.js';
import { Refusal } from '../../application/runDoor.js';
import type { RunDoor, RunSession, RunSessionEvents } from '../../application/runDoor.js';
import { LIMITS } from '../../domain/limits.js';
import type { ToolDefinition } from '../../domain/tools.js';
import { RUN_WORDS, refusalWords } from '../../domain/words.js';
import { fakeClock } from '../../testing/fakeClock.js';
import type { FakeClock } from '../../testing/fakeClock.js';
import { createRunServer } from './runServer.js';
import type { RunServer } from './runServer.js';

/**
 * The run door as an MCP server, driven in process: the SDK's own client, as an agent's CLI is,
 * over a `fetch` that hands each request to the server's `handle`. The door behind it is a fake,
 * so these tests hold the server to its HTTP and MCP rules alone; `relay.test.ts` holds the whole.
 */

const sha256 = (text: string) => createHash('sha256').update(text).digest('hex');
const TOKEN = 'run-token-sprocket-0123456789abcdefghijklmnop';
const OTHER = 'run-token-sprocket-other-0123456789abcdefghij';
const ORIGIN = 'http://relay.test';

const TOOLS: ToolDefinition[] = [
  {
    name: 'list_issues',
    inputSchema: { type: 'object', properties: { team: { type: 'string' } } },
    annotations: { readOnlyHint: true },
  },
];

type FakeSession = RunSession & {
  events: RunSessionEvents;
  token: string;
  server: string;
  closed: boolean;
  rechecked: number;
};

/** A door whose sessions answer as the test sets, and which records what it was asked. */
function fakeDoor() {
  const sessions: FakeSession[] = [];
  const state = {
    sessions,
    refuseOpen: undefined as Refusal | undefined,
    call: async (
      name: string,
      _args: unknown,
      _signal: AbortSignal,
      onProgress?: (progress: Progress) => void,
    ): Promise<CallResult | Refusal> => {
      if (name !== 'list_issues') return new Refusal('not_granted', refusalWords(name));
      onProgress?.({ progress: 1, total: 2, message: 'half way' });
      return { content: [{ type: 'text', text: 'list_issues done' }] };
    },
  };
  const door: RunDoor = {
    async open(token, server, events) {
      if (state.refuseOpen !== undefined) return state.refuseOpen;
      let ended = false;
      const session: FakeSession = {
        events,
        token,
        server,
        closed: false,
        rechecked: 0,
        get ended() {
          return ended;
        },
        listTools: async () => TOOLS,
        callTool: (name, args, signal, onProgress) => state.call(name, args, signal, onProgress),
        recheck: async () => {
          session.rechecked += 1;
        },
        close: async () => {
          ended = true;
          session.closed = true;
        },
      };
      sessions.push(session);
      return session;
    },
  };
  return { door, state };
}

const closers: Array<() => Promise<void>> = [];
afterEach(async () => {
  await Promise.all(closers.splice(0).map((close) => close()));
});

function setUp(clock: FakeClock = fakeClock()) {
  const { door, state } = fakeDoor();
  const lines: string[] = [];
  const server = createRunServer({ door, hash: sha256, clock, log: (line) => lines.push(line) });
  closers.push(() => server.close());
  return { server, state, lines, clock };
}

/** A `fetch` that hands every request to the run server, as its listener would. */
const inProcess =
  (server: RunServer): typeof fetch =>
  (input, init) =>
    server.handle(new Request(input, init));

/** An agent's CLI: the SDK's client on `/mcp/<name>` with a run's token. */
async function agent(server: RunServer, options: { token?: string; name?: string } = {}) {
  const transport = new StreamableHTTPClientTransport(
    new URL(`/mcp/${options.name ?? 'linear'}`, ORIGIN),
    {
      fetch: inProcess(server),
      requestInit: { headers: { authorization: `Bearer ${options.token ?? TOKEN}` } },
      reconnectionOptions: {
        maxRetries: 0,
        initialReconnectionDelay: 1000,
        maxReconnectionDelay: 1000,
        reconnectionDelayGrowFactor: 1,
      },
    },
  );
  const client = new Client({ name: 'claude-code', version: '0.0.0' }, { capabilities: {} });
  await client.connect(transport);
  closers.push(() => client.close());
  return { client, transport };
}

/** A raw request to the run door. */
const ask = (
  server: RunServer,
  path: string,
  init: { method?: string; headers?: Record<string, string>; body?: unknown } = {},
) =>
  server.handle(
    new Request(new URL(path, ORIGIN), {
      method: init.method ?? 'POST',
      headers: {
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
        ...init.headers,
      },
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
    }),
  );

const INITIALIZE = {
  jsonrpc: '2.0',
  id: 0,
  method: 'initialize',
  params: {
    protocolVersion: '2025-11-25',
    capabilities: {},
    clientInfo: { name: 'claude-code', version: '0.0.0' },
  },
};

const bearer = (token: string) => ({ authorization: `Bearer ${token}` });

/** The MCP error `work` fails with: what the agent's client hears of the wire's error. */
async function mcpErrorOf(work: Promise<unknown>): Promise<McpError> {
  try {
    await work;
  } catch (error) {
    if (error instanceof McpError) return error;
    throw error;
  }
  throw new Error('expected an MCP error');
}

describe('the run server', () => {
  it('serves /mcp/{server} alone', async () => {
    const { server } = setUp();
    for (const path of ['/', '/mcp', '/mcp/', '/mcp/Linear', '/mcp/linear/x', '/internal/probe']) {
      const answer = await ask(server, path, { headers: bearer(TOKEN), body: INITIALIZE });
      expect([path, answer.status]).toEqual([path, 404]);
    }
  });

  it('answers 401, bare, with no token, and for a token the door does not know', async () => {
    const { server, state } = setUp();
    const without: Array<Record<string, string>> = [
      {},
      { authorization: 'Basic abc' },
      { authorization: 'Bearer ' },
    ];
    for (const headers of without) {
      const answer = await ask(server, '/mcp/linear', { headers, body: INITIALIZE });
      expect(answer.status).toBe(401);
      expect(answer.headers.get('www-authenticate')).toBeNull();
      expect(await answer.text()).toBe('');
    }
    state.refuseOpen = new Refusal('access_ended', RUN_WORDS.accessEnded('linear'));
    const refused = await ask(server, '/mcp/linear', { headers: bearer(TOKEN), body: INITIALIZE });
    expect(refused.status).toBe(401);
    expect(refused.headers.get('www-authenticate')).toBeNull();
  });

  it('answers a request before initialize 400 at once, so the agent sends initialize', async () => {
    const { server, state } = setUp();
    const discover = await ask(server, '/mcp/linear', {
      headers: { ...bearer(TOKEN), 'mcp-protocol-version': '2026-07-28' },
      body: { jsonrpc: '2.0', id: 1, method: 'server/discover', params: {} },
    });
    expect(discover.status).toBe(400);
    expect(await discover.json()).toMatchObject({
      jsonrpc: '2.0',
      id: 1,
      error: { code: -32_000 },
    });
    expect(state.sessions).toEqual([]);
    for (const method of ['GET', 'DELETE']) {
      expect((await ask(server, '/mcp/linear', { method, headers: bearer(TOKEN) })).status).toBe(
        400,
      );
    }
  });

  it('answers 502 with the door’s words for a server it cannot reach, 503 while the API is down', async () => {
    const { server, state } = setUp();
    for (const [refusal, status] of [
      [
        new Refusal('upstream_failed', 'The server refused the connection. Check its address.'),
        502,
      ],
      [new Refusal('api_unavailable', RUN_WORDS.apiUnavailable), 503],
    ] as const) {
      state.refuseOpen = refusal;
      const answer = await ask(server, '/mcp/linear', { headers: bearer(TOKEN), body: INITIALIZE });
      expect(answer.status).toBe(status);
      expect(await answer.json()).toEqual({
        jsonrpc: '2.0',
        id: 0,
        error: { code: -32_000, message: refusal.words },
      });
    }
  });

  it('lists and calls through the door, and refuses in its words alone', async () => {
    const { server, state } = setUp();
    const { client } = await agent(server);
    expect(state.sessions.map((each) => [each.token, each.server])).toEqual([[TOKEN, 'linear']]);
    expect((await client.listTools()).tools).toEqual(TOOLS);
    expect(await client.callTool({ name: 'list_issues', arguments: {} })).toEqual({
      content: [{ type: 'text', text: 'list_issues done' }],
    });
    const refused = await mcpErrorOf(client.callTool({ name: 'delete_issue', arguments: {} }));
    // The SDK's client puts `MCP error <code>: ` before what the wire carried: the words alone.
    expect(refused.message).toBe(`MCP error -32602: ${refusalWords('delete_issue')}`);
  });

  it('answers what is not a tool as MCP’s method not found', async () => {
    const { server } = setUp();
    const { client } = await agent(server);
    for (const request of [
      { method: 'resources/list' as const },
      { method: 'prompts/list' as const },
    ]) {
      const error = await mcpErrorOf(client.request(request, ToolListChangedNotificationSchema));
      expect(error.code).toBe(-32_601);
    }
  });

  it('passes a call’s progress on with the agent’s own token, and that its tools changed', async () => {
    const { server, state } = setUp();
    const { client } = await agent(server);
    const heard: number[] = [];
    await client.callTool({ name: 'list_issues', arguments: {} }, undefined, {
      onprogress: (progress) => heard.push(progress.progress),
    });
    expect(heard).toEqual([1]);
    const changed = new Promise<void>((done) => {
      client.setNotificationHandler(ToolListChangedNotificationSchema, () => done());
    });
    // The agent's standing stream is open by now: the notice goes on it.
    await new Promise((settled) => setTimeout(settled, 20));
    state.sessions[0]?.events.toolsChanged();
    await changed;
  });

  it('answers 404 to a session’s id under another token, or on another server', async () => {
    const { server } = setUp();
    const { transport } = await agent(server);
    const id = transport.sessionId ?? '';
    const list = { jsonrpc: '2.0', id: 5, method: 'tools/list', params: {} };
    const headers = { 'mcp-session-id': id, 'mcp-protocol-version': '2025-11-25' };
    for (const [path, token] of [
      ['/mcp/linear', OTHER],
      ['/mcp/sentry', TOKEN],
      ['/mcp/linear', 'not-a-run-token-at-all-0123456789abcdefghij'],
    ] as const) {
      const answer = await ask(server, path, {
        headers: { ...headers, ...bearer(token) },
        body: list,
      });
      expect([path, token, answer.status]).toEqual([path, token, 404]);
    }
    const own = await ask(server, '/mcp/linear', {
      headers: { ...headers, ...bearer(TOKEN) },
      body: list,
    });
    expect(own.status).toBe(200);
  });

  it('closes a session the door ended once its answer is out, so the agent’s next request is 404', async () => {
    const { server, state } = setUp();
    const { client, transport } = await agent(server);
    state.call = async () => {
      state.sessions[0]?.events.ended();
      return new Refusal('access_ended', RUN_WORDS.accessEnded('linear'));
    };
    const refused = await mcpErrorOf(client.callTool({ name: 'list_issues', arguments: {} }));
    expect(refused.message).toContain(RUN_WORDS.accessEnded('linear'));
    await new Promise((settled) => setTimeout(settled, 20));
    expect(state.sessions[0]?.closed).toBe(true);
    const after = await ask(server, '/mcp/linear', {
      headers: { ...bearer(TOKEN), 'mcp-session-id': transport.sessionId ?? '' },
      body: { jsonrpc: '2.0', id: 9, method: 'tools/list', params: {} },
    });
    expect(after.status).toBe(404);
    expect(server.size).toBe(0);
  });

  it('ends a session idle for ten minutes, and asks the door again for those in use', async () => {
    const clock = fakeClock();
    const { server, state } = setUp(clock);
    const { client } = await agent(server);
    await clock.advance(LIMITS.idleSessionMs - 1);
    await server.sweep();
    expect(state.sessions[0]?.closed).toBe(false);
    expect(state.sessions[0]?.rechecked).toBe(1);
    await client.listTools();
    await clock.advance(LIMITS.idleSessionMs - 1);
    await server.sweep();
    expect(state.sessions[0]?.closed).toBe(false);
    await clock.advance(1);
    await server.sweep();
    expect(state.sessions[0]?.closed).toBe(true);
    expect(server.size).toBe(0);
  });

  it('holds a run to its sessions, ending its least recently used idle one', async () => {
    const clock = fakeClock();
    const { server, state } = setUp(clock);
    for (let index = 0; index < LIMITS.sessionsPerRun; index += 1) {
      await agent(server);
      await clock.advance(1);
    }
    expect(server.size).toBe(LIMITS.sessionsPerRun);
    await agent(server);
    expect(server.size).toBe(LIMITS.sessionsPerRun);
    expect(state.sessions[0]?.closed).toBe(true);
    expect(state.sessions.slice(1).every((each) => !each.closed)).toBe(true);
    // Another run's token is its own.
    await agent(server, { token: OTHER });
    expect(server.size).toBe(LIMITS.sessionsPerRun + 1);
  });

  it('ends the door’s session of an initialize the SDK refuses, and of one it never answers', async () => {
    const { server, state } = setUp();
    const answer = await server.handle(
      new Request(new URL('/mcp/linear', ORIGIN), {
        method: 'POST',
        headers: { ...bearer(TOKEN), 'content-type': 'application/json' },
        body: JSON.stringify(INITIALIZE),
      }),
    );
    expect(answer.status).toBe(406);
    expect(state.sessions[0]?.closed).toBe(true);
    expect(server.size).toBe(0);
    // The agent hung up while the door connected: answered, never thrown.
    const throwing = createRunServer({
      door: {
        open: () => Promise.reject(new DOMException('The request was aborted.', 'AbortError')),
      },
      hash: sha256,
      clock: fakeClock(),
      log: () => {},
    });
    const failed = await ask(throwing, '/mcp/linear', { headers: bearer(TOKEN), body: INITIALIZE });
    expect(failed.status).toBe(502);
  });

  it('ends every session as it closes, and opens none after', async () => {
    const { server, state } = setUp();
    await agent(server);
    await server.close();
    expect(state.sessions[0]?.closed).toBe(true);
    const answer = await ask(server, '/mcp/linear', { headers: bearer(TOKEN), body: INITIALIZE });
    expect(answer.status).toBe(503);
  });
});
