import { createHash } from 'node:crypto';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { McpError, ToolListChangedNotificationSchema } from '@modelcontextprotocol/sdk/types.js';
import { afterEach, describe, expect, it } from 'vitest';
import { memoryLog } from '@consola/logging/testing';
import type { CallResult, Progress, ReadResult } from '../../application/ports.js';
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
/** A token of a run's shape (48 bytes in base64url); the tests' check takes any but `FORGED`. */
const runToken = (seed: string): string =>
  Buffer.from(seed.padEnd(48, '.').slice(0, 48)).toString('base64url');
const FORGED = runToken('sprocket-forged-tag');
const TOKEN = runToken('sprocket-run-catalog-portal-1');
const OTHER = runToken('sprocket-run-catalog-portal-2');
const ORIGIN = 'http://relay.test';

const TOOLS: ToolDefinition[] = [
  {
    name: 'list_issues',
    inputSchema: { type: 'object', properties: { team: { type: 'string' } } },
    annotations: { readOnlyHint: true },
  },
];

/** The app document the fake door reads. */
const BOARD = 'ui://catalog-portal/board.html';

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
    opens: 0,
    /** The signal each open was handed, in the order they came. */
    signals: [] as Array<AbortSignal | undefined>,
    /** Each open waits for this, when set: for requests that must all be in the door at once. */
    gate: undefined as Promise<void> | undefined,
    /** Each open waits for this before its run is known, when set. */
    resolveGate: undefined as Promise<void> | undefined,
    /** The run a token belongs to: one of its own, unless a test says two share one. */
    runOf: (token: string): string => `the run of ${token}`,
    refuseOpen: undefined as Refusal | undefined,
    /** The server ends each session as it opens, before the door answers. */
    endOnOpen: false,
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
    /** The resources each session was asked to read, and how it answers. */
    reads: [] as string[],
    read: async (uri: string): Promise<ReadResult | Refusal> =>
      uri === BOARD
        ? { contents: [{ uri, mimeType: 'text/html;profile=mcp-app', text: '<p>board</p>' }] }
        : new Refusal('not_an_app_document', RUN_WORDS.notAnAppDocument),
  };
  const door: RunDoor = {
    async open(token, server, events, signal, admit) {
      state.opens += 1;
      state.signals.push(signal);
      await state.resolveGate;
      const run = state.runOf(token);
      if (admit?.(run) === false) {
        return new Refusal('too_many_sessions', RUN_WORDS.tooManySessions);
      }
      await state.gate;
      if (state.refuseOpen !== undefined) return state.refuseOpen;
      let ended = false;
      const session: FakeSession = {
        events,
        token,
        run,
        server,
        closed: false,
        rechecked: 0,
        get ended() {
          return ended;
        },
        listTools: async () => TOOLS,
        callTool: (name, args, signal, onProgress) => state.call(name, args, signal, onProgress),
        readResource: async (uri) => {
          state.reads.push(uri);
          return state.read(uri);
        },
        recheck: async () => {
          session.rechecked += 1;
        },
        close: async () => {
          ended = true;
          session.closed = true;
        },
      };
      sessions.push(session);
      if (state.endOnOpen) {
        events.ended();
        ended = true;
      }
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
  const logged = memoryLog();
  const server = createRunServer({
    door,
    hash: sha256,
    tokenCheck: (token) => token !== FORGED,
    clock,
    log: logged.log,
  });
  closers.push(() => server.close());
  return { server, state, logged, clock };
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

  it('answers 502 with the door’s words for a server it cannot reach, 503 while the API is down or the run is full', async () => {
    const { server, state } = setUp();
    for (const [refusal, status] of [
      [
        new Refusal('upstream_failed', 'The server refused the connection. Check its address.'),
        502,
      ],
      [new Refusal('api_unavailable', RUN_WORDS.apiUnavailable), 503],
      // A run whose requests to its servers fill its slots: its CLI may try again shortly.
      [new Refusal('too_many_calls', RUN_WORDS.tooManyOpens), 503],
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

  it('refuses a JSON-RPC batch, with or without a session, before the SDK or the door sees it', async () => {
    const { server, state } = setUp();
    let called = 0;
    const call = state.call;
    state.call = async (...args) => {
      called += 1;
      return call(...args);
    };
    const opening = await ask(server, '/mcp/linear', {
      headers: bearer(TOKEN),
      body: [INITIALIZE, { ...INITIALIZE, id: 1 }],
    });
    expect(opening.status).toBe(400);
    expect(await opening.json()).toEqual({
      jsonrpc: '2.0',
      id: null,
      error: { code: -32_600, message: RUN_WORDS.oneMessage },
    });
    expect(state.opens).toBe(0);
    const { transport } = await agent(server);
    const batch = Array.from({ length: 100 }, (_, id) => ({
      jsonrpc: '2.0',
      id,
      method: 'tools/call',
      params: { name: 'delete_issue', arguments: {} },
    }));
    const answer = await ask(server, '/mcp/linear', {
      headers: {
        ...bearer(TOKEN),
        'mcp-session-id': transport.sessionId ?? '',
        'mcp-protocol-version': '2025-11-25',
      },
      body: batch,
    });
    expect(answer.status).toBe(400);
    expect((await answer.json()).error).toEqual({ code: -32_600, message: RUN_WORDS.oneMessage });
    expect(called).toBe(0);
  });

  it('answers what is neither a tool nor an app’s document as MCP’s method not found', async () => {
    const { server } = setUp();
    const { client } = await agent(server);
    for (const request of [
      { method: 'prompts/list' as const },
      { method: 'resources/subscribe' as const, params: { uri: BOARD } },
      { method: 'completion/complete' as const },
    ]) {
      const error = await mcpErrorOf(client.request(request, ToolListChangedNotificationSchema));
      expect(error.code).toBe(-32_601);
    }
  });

  it('reads an app’s document through the door, and lists no resource, asking the door nothing', async () => {
    const { server, state } = setUp();
    const { client } = await agent(server);
    expect(client.getServerCapabilities()).toEqual({ tools: { listChanged: true }, resources: {} });
    expect(await client.listResources()).toEqual({ resources: [] });
    expect(await client.listResourceTemplates()).toEqual({ resourceTemplates: [] });
    expect(state.reads).toEqual([]);
    expect(await client.readResource({ uri: BOARD })).toEqual({
      contents: [{ uri: BOARD, mimeType: 'text/html;profile=mcp-app', text: '<p>board</p>' }],
    });
    // A refusal is the door's words alone, as a call's.
    const refused = await mcpErrorOf(
      client.readResource({ uri: 'ui://catalog-portal/other.html' }),
    );
    expect(refused.code).toBe(-32_602);
    expect(refused.message).toBe(`MCP error -32602: ${RUN_WORDS.notAnAppDocument}`);
    expect(state.reads).toEqual([BOARD, 'ui://catalog-portal/other.html']);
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
      ['/mcp/linear', runToken('not-a-run-token-of-anyone')],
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

  it('lets a call still open in a session that is closing be stopped, and nothing else in', async () => {
    const { server, state } = setUp();
    const { client, transport } = await agent(server);
    let called: () => void = () => {};
    const open = new Promise<void>((resolve) => {
      called = resolve;
    });
    let stopped = false;
    state.call = (_name, _args, signal) =>
      new Promise((resolve) => {
        signal.addEventListener('abort', () => {
          stopped = true;
          resolve(new Refusal('not_granted', 'Stopped.'));
        });
        // The door ends the session: its server no longer takes the credential.
        state.sessions[0]?.events.ended();
        called();
      });
    const stop = new AbortController();
    const call = client
      .callTool({ name: 'list_issues', arguments: {} }, undefined, { signal: stop.signal })
      .catch((error: unknown) => error);
    await open;
    const headers = { ...bearer(TOKEN), 'mcp-session-id': transport.sessionId ?? '' };
    const cancels = {
      jsonrpc: '2.0',
      method: 'notifications/cancelled',
      params: { requestId: 99 },
    };
    for (const [path, token, body] of [
      ['/mcp/linear', TOKEN, { jsonrpc: '2.0', id: 9, method: 'tools/list', params: {} }],
      ['/mcp/linear', TOKEN, { ...cancels, id: 9 }],
      ['/mcp/linear', TOKEN, { jsonrpc: '2.0', method: 'notifications/initialized' }],
      ['/mcp/linear', OTHER, cancels],
      ['/mcp/sentry', TOKEN, cancels],
    ] as const) {
      const answer = await ask(server, path, { headers: { ...headers, ...bearer(token) }, body });
      expect(answer.status).toBe(404);
    }
    expect((await ask(server, '/mcp/linear', { headers, body: cancels })).status).toBe(202);
    expect([stopped, state.sessions[0]?.closed]).toEqual([false, false]);
    // The agent stops its call: the SDK's client sends the same notification, with its id.
    stop.abort();
    await call;
    await new Promise((settled) => setTimeout(settled, 20));
    expect(stopped).toBe(true);
    expect(state.sessions[0]?.closed).toBe(true);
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

  it('counts the sessions of a run’s agents together, each by its own token', async () => {
    const clock = fakeClock();
    const { server, state } = setUp(clock);
    state.runOf = () => 'one run';
    for (let index = 0; index < LIMITS.sessionsPerRun; index += 1) {
      await agent(server, { token: index % 2 === 0 ? TOKEN : OTHER });
      await clock.advance(1);
    }
    expect(server.size).toBe(LIMITS.sessionsPerRun);
    // Another session of either agent ends the run's least recently used one, whose it was.
    await agent(server, { token: OTHER });
    expect(server.size).toBe(LIMITS.sessionsPerRun);
    expect(state.sessions[0]).toMatchObject({ token: TOKEN, closed: true });
    expect(state.sessions.slice(1).every((each) => !each.closed)).toBe(true);
  });

  it('refuses a token’s opens past its few while its run is not known yet, asking nothing', async () => {
    const { server, state } = setUp();
    state.runOf = () => 'one run';
    let resolve: () => void = () => {};
    state.resolveGate = new Promise((done) => {
      resolve = done;
    });
    const asked = (token: string) =>
      ask(server, '/mcp/linear', { headers: bearer(token), body: INITIALIZE });
    const waiting = Array.from({ length: LIMITS.opensUnresolvedPerToken }, () => asked(TOKEN));
    for (let tries = 0; tries < 100 && state.opens < LIMITS.opensUnresolvedPerToken; tries += 1) {
      await new Promise((settled) => setTimeout(settled, 5));
    }
    const refused = await asked(TOKEN);
    expect(refused.status).toBe(503);
    expect(await refused.json()).toMatchObject({ error: { message: RUN_WORDS.tooManyUnresolved } });
    expect(state.opens).toBe(LIMITS.opensUnresolvedPerToken);
    // Another agent's token is bounded apart: it is asked for.
    const other = asked(OTHER);
    for (let tries = 0; tries < 100 && state.opens <= LIMITS.opensUnresolvedPerToken; tries += 1) {
      await new Promise((settled) => setTimeout(settled, 5));
    }
    expect(state.opens).toBe(LIMITS.opensUnresolvedPerToken + 1);
    resolve();
    const answers = await Promise.all([...waiting, other]);
    for (const answer of answers) await answer.text();
    // Once resolved they count for the run, the two tokens together.
    expect(answers.filter((answer) => answer.status === 200)).toHaveLength(LIMITS.sessionsPerRun);
    expect(answers.filter((answer) => answer.status === 503)).toHaveLength(1);
    expect(server.size).toBe(LIMITS.sessionsPerRun);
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
      tokenCheck: () => true,
      clock: fakeClock(),
      log: memoryLog().log,
    });
    const failed = await ask(throwing, '/mcp/linear', { headers: bearer(TOKEN), body: INITIALIZE });
    expect(failed.status).toBe(502);
  });

  it('refuses a token whose tag is not the relay’s before its body, the door or a slot', async () => {
    const { server, state } = setUp();
    let pulled = false;
    const answer = await server.handle(
      new Request(new URL('/mcp/linear', ORIGIN), {
        method: 'POST',
        headers: { ...bearer(FORGED), 'content-type': 'application/json' },
        body: new ReadableStream<Uint8Array>(
          {
            pull(controller) {
              pulled = true;
              controller.enqueue(new TextEncoder().encode(JSON.stringify(INITIALIZE)));
              controller.close();
            },
          },
          { highWaterMark: 0 },
        ),
        duplex: 'half',
      } as RequestInit),
    );
    expect([answer.status, pulled, state.opens]).toEqual([401, false, 0]);
    expect(answer.headers.get('www-authenticate')).toBeNull();
  });

  it('refuses a token of another shape before it reads the body or asks the door', async () => {
    const { server, state } = setUp();
    for (const token of [
      TOKEN.slice(1),
      `${TOKEN}A`,
      `${TOKEN.slice(1)}=`,
      `${TOKEN.slice(1)}+`,
      'x',
    ]) {
      let pulled = false;
      // Pulled only when read (no queue of its own to fill).
      const body = new ReadableStream<Uint8Array>(
        {
          pull(controller) {
            pulled = true;
            controller.enqueue(new TextEncoder().encode(JSON.stringify(INITIALIZE)));
            controller.close();
          },
        },
        { highWaterMark: 0 },
      );
      const answer = await server.handle(
        new Request(new URL('/mcp/linear', ORIGIN), {
          method: 'POST',
          headers: { ...bearer(token), 'content-type': 'application/json' },
          body,
          duplex: 'half',
        } as RequestInit),
      );
      expect([token, answer.status, pulled]).toEqual([token, 401, false]);
    }
    expect(state.opens).toBe(0);
  });

  it('checks a session’s id, server and token before it reads a body', async () => {
    const { server } = setUp();
    const { transport } = await agent(server);
    const id = transport.sessionId ?? '';
    for (const [path, token, sessionId] of [
      ['/mcp/linear', TOKEN, 'no-such-session'],
      ['/mcp/linear', OTHER, id],
      ['/mcp/sentry', TOKEN, id],
    ] as const) {
      let pulled = false;
      const answer = await server.handle(
        new Request(new URL(path, ORIGIN), {
          method: 'POST',
          headers: {
            ...bearer(token),
            'content-type': 'application/json',
            'mcp-session-id': sessionId,
          },
          body: new ReadableStream<Uint8Array>(
            {
              pull(controller) {
                pulled = true;
                controller.enqueue(new Uint8Array(1024));
              },
            },
            { highWaterMark: 0 },
          ),
          duplex: 'half',
        } as RequestInit),
      );
      expect([path, sessionId === id, answer.status, pulled]).toEqual([
        path,
        sessionId === id,
        404,
        false,
      ]);
    }
  });

  it('reads an initialize up to its own small cap', async () => {
    const { server, state } = setUp();
    const padded = {
      ...INITIALIZE,
      params: { ...INITIALIZE.params, pad: 'p'.repeat(LIMITS.initializeBytes) },
    };
    const declared = await ask(server, '/mcp/linear', { headers: bearer(TOKEN), body: padded });
    expect(declared.status).toBe(413);
    let sent = 0;
    const chunked = await server.handle(
      new Request(new URL('/mcp/linear', ORIGIN), {
        method: 'POST',
        headers: { ...bearer(TOKEN), 'content-type': 'application/json' },
        body: new ReadableStream<Uint8Array>(
          {
            pull(controller) {
              sent += 4096;
              controller.enqueue(new Uint8Array(4096).fill(32));
            },
          },
          { highWaterMark: 0 },
        ),
        duplex: 'half',
      } as RequestInit),
    );
    expect(chunked.status).toBe(413);
    expect(sent).toBeLessThanOrEqual(LIMITS.initializeBytes + 4096);
    expect(state.opens).toBe(0);
  });

  it('reads a session’s request up to the larger cap', async () => {
    const { server } = setUp();
    const { client } = await agent(server);
    const result = await client.callTool({
      name: 'list_issues',
      arguments: { pad: 'p'.repeat(LIMITS.initializeBytes * 2) },
    });
    expect(result).toEqual({ content: [{ type: 'text', text: 'list_issues done' }] });
  });

  it('refuses a body past the cap: at once by its length, and as it passes it when it has none', async () => {
    const { server, state } = setUp();
    let pulled = 0;
    const declared = await server.handle(
      new Request(new URL('/mcp/linear', ORIGIN), {
        method: 'POST',
        headers: {
          ...bearer(TOKEN),
          'content-type': 'application/json',
          'content-length': String(LIMITS.messageBytes + 1),
        },
        body: new ReadableStream<Uint8Array>(
          {
            pull(controller) {
              pulled += 1;
              controller.enqueue(new Uint8Array(1024));
            },
          },
          { highWaterMark: 0 },
        ),
        duplex: 'half',
      } as RequestInit),
    );
    expect(declared.status).toBe(413);
    expect(pulled).toBe(0);

    // In chunks, with no length: read only until it passes the cap.
    const chunk = 64 * 1024;
    let sent = 0;
    const chunked = await server.handle(
      new Request(new URL('/mcp/linear', ORIGIN), {
        method: 'POST',
        headers: { ...bearer(TOKEN), 'content-type': 'application/json' },
        body: new ReadableStream<Uint8Array>({
          pull(controller) {
            sent += chunk;
            controller.enqueue(new Uint8Array(chunk).fill(32));
          },
        }),
        duplex: 'half',
      } as RequestInit),
    );
    expect(chunked.status).toBe(413);
    expect(sent).toBeLessThanOrEqual(LIMITS.messageBytes + 4 * chunk);
    expect(state.opens).toBe(0);
  });

  it('holds a run to its sessions when its initializes all come at once, and frees each slot', async () => {
    const { server, state } = setUp();
    let open: () => void = () => {};
    state.gate = new Promise((done) => {
      open = done;
    });
    // Two agents of the run, so neither token's own few are what refuses one.
    state.runOf = () => 'one run';
    const answers = Promise.all(
      Array.from({ length: LIMITS.sessionsPerRun + 1 }, (_, index) =>
        ask(server, '/mcp/linear', {
          headers: bearer(index % 2 === 0 ? TOKEN : OTHER),
          body: INITIALIZE,
        }),
      ),
    );
    // Every one is in the door, or refused, before any session is made.
    for (let tries = 0; tries < 100 && state.opens < LIMITS.sessionsPerRun; tries += 1) {
      await new Promise((settled) => setTimeout(settled, 5));
    }
    open();
    // Each answer read to its end, as an agent's CLI reads it.
    const bodies = await Promise.all(
      (await answers).map(async (answer) => [answer.status, await answer.text()] as const),
    );
    const statuses = bodies.map(([status]) => status);
    expect(statuses.filter((status) => status === 200)).toHaveLength(LIMITS.sessionsPerRun);
    expect(statuses.filter((status) => status === 503)).toHaveLength(1);
    expect(state.opens).toBe(LIMITS.sessionsPerRun + 1);
    expect(server.size).toBe(LIMITS.sessionsPerRun);
    const refused = bodies.find(([status]) => status === 503)?.[1] ?? '';
    expect(JSON.parse(refused)).toMatchObject({
      error: {
        message: `This run has ${LIMITS.sessionsPerRun} sessions open, each busy. Try again shortly.`,
      },
    });

    // Closed sessions free their slots, and so do refused opens: new ones end no other.
    await server.sweep();
    for (const each of state.sessions) each.events.ended();
    for (let tries = 0; tries < 100 && server.size > 0; tries += 1) {
      await new Promise((settled) => setTimeout(settled, 5));
    }
    expect(server.size).toBe(0);
    state.gate = undefined;
    state.refuseOpen = new Refusal('api_unavailable', RUN_WORDS.apiUnavailable);
    for (let index = 0; index < LIMITS.sessionsPerRun + 3; index += 1) {
      await ask(server, '/mcp/linear', { headers: bearer(TOKEN), body: INITIALIZE });
    }
    state.refuseOpen = undefined;
    const before = state.sessions.length;
    for (let index = 0; index < LIMITS.sessionsPerRun; index += 1) await agent(server);
    expect(server.size).toBe(LIMITS.sessionsPerRun);
    expect(state.sessions.slice(before).every((each) => !each.closed)).toBe(true);
  });

  it('says the server ended a session it ended as it opened, not that the relay is stopping', async () => {
    const { server, state } = setUp();
    state.endOnOpen = true;
    const answer = await ask(server, '/mcp/linear', { headers: bearer(TOKEN), body: INITIALIZE });
    expect(answer.status).toBe(502);
    expect(await answer.json()).toEqual({
      jsonrpc: '2.0',
      id: 0,
      error: { code: -32_000, message: RUN_WORDS.sessionEnded('linear') },
    });
    expect(state.sessions[0]?.closed).toBe(true);
    expect(server.size).toBe(0);
  });

  it('stops an initialize in the door as its agent goes away, or as the server closes', async () => {
    const { server, state } = setUp();
    let open: () => void = () => {};
    // The door holds both opens, as it would while each waits for one of the run's slots.
    state.gate = new Promise((done) => {
      open = done;
    });
    const hangUp = new AbortController();
    const leaving = server.handle(
      new Request(new URL('/mcp/linear', ORIGIN), {
        method: 'POST',
        headers: {
          ...bearer(TOKEN),
          'content-type': 'application/json',
          accept: 'application/json, text/event-stream',
        },
        body: JSON.stringify(INITIALIZE),
        signal: hangUp.signal,
      }),
    );
    const staying = ask(server, '/mcp/linear', { headers: bearer(TOKEN), body: INITIALIZE });
    for (let tries = 0; tries < 100 && state.opens < 2; tries += 1) {
      await new Promise((settled) => setTimeout(settled, 5));
    }
    expect(state.signals.map((signal) => signal?.aborted)).toEqual([false, false]);
    hangUp.abort();
    expect(state.signals.map((signal) => signal?.aborted)).toEqual([true, false]);
    // Closing stops every initialize still in the door, and answers it as stopping.
    const closing = server.close();
    expect(state.signals.map((signal) => signal?.aborted)).toEqual([true, true]);
    open();
    await closing;
    const answer = await staying;
    expect(answer.status).toBe(503);
    expect(await answer.json()).toMatchObject({
      error: { message: 'The relay is stopping. Try again shortly.' },
    });
    await leaving;
    expect(server.size).toBe(0);
  });

  it('answers an initialize the door stopped as the server closed as stopping, not as failed', async () => {
    // A door that waits until it is stopped, as one waiting for a run's slot does.
    const stopped = createRunServer({
      door: {
        open: (_token, _server, _events, signal) =>
          new Promise((_opened, failed) => {
            signal?.addEventListener('abort', () => failed(signal.reason), { once: true });
          }),
      },
      hash: sha256,
      tokenCheck: () => true,
      clock: fakeClock(),
      log: memoryLog().log,
    });
    const answering = ask(stopped, '/mcp/linear', { headers: bearer(TOKEN), body: INITIALIZE });
    await new Promise((settled) => setTimeout(settled, 5));
    await stopped.close();
    const answer = await answering;
    expect(answer.status).toBe(503);
    expect(await answer.json()).toMatchObject({
      error: { message: 'The relay is stopping. Try again shortly.' },
    });
    expect(stopped.size).toBe(0);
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
