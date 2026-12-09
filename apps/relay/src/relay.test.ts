import { createHash } from 'node:crypto';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { McpError } from '@modelcontextprotocol/sdk/types.js';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { memoryLog } from '@consola/logging/testing';
import type { Clock } from './application/ports.js';
import { CannotListen, SWEEP_EVERY_MS, relaySecrets, startRelay, systemClock } from './compose.js';
import type { RunningRelay } from './compose.js';
import type { RelayConfig } from './config.js';
import { LIMITS } from './domain/limits.js';
import { canonicalToolsJson } from './domain/tools.js';
import { RUN_WORDS, refusalWords } from './domain/words.js';
import { RELAY_SECRET, startFakeApi } from './testing/fakeApi.js';
import type { FakeApi, FakeReach } from './testing/fakeApi.js';
import { fakeClock } from './testing/fakeClock.js';
import { forgedRunToken, mintRunToken } from './testing/runTokens.js';
import { startStubAuthServer } from './testing/stubAuthServer.js';
import { STUB_BOARD, STUB_TOOLS, startStubMcpServer } from './testing/stubMcpServer.js';
import type { StubMcpServer, StubOptions } from './testing/stubMcpServer.js';

/**
 * The relay end to end, as it runs: built by `startRelay` on ports of its own, asking a stand-in
 * for the API's relay routes, reaching a stub MCP server on loopback, and driven by the SDK's
 * client as an agent's CLI drives it. Nothing reaches the network.
 */

const sha256 = (text: string) => createHash('sha256').update(text).digest('hex');
/** A run's token, as the API mints one with the relay's secret. */
const runToken = (seed: string): string => mintRunToken(RELAY_SECRET, seed);
const TOKEN = runToken('sprocket-run-catalog-portal-1');
const OTHER = runToken('sprocket-run-catalog-portal-2');
const KEY = 'Bearer sk-sprocket-0123456789';

const closers: Array<() => Promise<void>> = [];
afterEach(async () => {
  // In the order made, backwards: agents, then the relay, then what it reached.
  for (const close of closers.splice(0).reverse()) await close();
});

async function stub(options: StubOptions = {}): Promise<StubMcpServer> {
  const server = await startStubMcpServer({
    key: { header: 'authorization', value: KEY },
    ...options,
  });
  closers.push(() => server.close());
  return server;
}

const reachOf = (server: StubMcpServer, overrides: Partial<FakeReach> = {}): FakeReach => ({
  sessionId: 'session-1',
  workspaceId: 'workspace-sprocket',
  factoryId: 'factory-catalog-portal',
  connectionId: 'connection-linear',
  url: server.url,
  headers: { authorization: KEY },
  tools: ['list_issues', 'get_issue'],
  ...overrides,
});

/** The relay, the API it asks and a stub server, with `token` reaching it as `linear`. */
async function setUp(
  options: { stub?: StubOptions; clock?: Clock; reach?: Partial<FakeReach> } = {},
) {
  const server = await stub(options.stub);
  const clock = options.clock ?? systemClock;
  const api: FakeApi = await startFakeApi({ now: () => clock.now() });
  closers.push(() => api.close());
  api.runs.set(TOKEN, {
    servers: new Map([['linear', reachOf(server, options.reach)]]),
    ended: false,
  });
  api.runs.set(OTHER, {
    servers: new Map([['linear', reachOf(server, { sessionId: 'session-2' })]]),
    ended: false,
  });
  const config: RelayConfig = {
    secret: RELAY_SECRET,
    apiUrl: api.apiUrl,
    host: '127.0.0.1',
    internalHost: '127.0.0.1',
    runPort: 0,
    internalPort: 0,
    allowLoopback: true,
  };
  // The logger scrubs every secret the relay holds, as `main.ts` makes it.
  const secrets = relaySecrets(config);
  const logged = memoryLog({ service: 'relay', secrets });
  const relay: RunningRelay = await startRelay(config, { log: logged.log, clock, secrets });
  let stopped = false;
  const stop = async () => {
    if (stopped) return;
    stopped = true;
    await relay.close();
  };
  closers.push(stop);
  return { server, api, relay, logged, secrets, stop };
}

/** An agent's CLI on the run door, with a run's token. */
async function agent(
  relay: RunningRelay,
  token = TOKEN,
  name = 'linear',
  options: { fetch?: typeof fetch } = {},
) {
  const settings: ConstructorParameters<typeof StreamableHTTPClientTransport>[1] = {
    requestInit: { headers: { authorization: `Bearer ${token}` } },
  };
  if (options.fetch !== undefined) settings.fetch = options.fetch;
  const transport = new StreamableHTTPClientTransport(
    new URL(`http://127.0.0.1:${relay.runPort}/mcp/${name}`),
    settings,
  );
  const client = new Client({ name: 'claude-code', version: '0.0.0' }, { capabilities: {} });
  await client.connect(transport);
  closers.push(() => client.close());
  return { client, transport };
}

/** Waits for `condition`, a few milliseconds at a time, failing with `what` past ten seconds. */
async function until(condition: () => boolean, what: string): Promise<void> {
  const deadline = Date.now() + 10_000;
  while (!condition()) {
    if (Date.now() > deadline) throw new Error(`gave up waiting for ${what}`);
    await new Promise((later) => setTimeout(later, 5));
  }
}

async function mcpErrorOf(work: Promise<unknown>): Promise<McpError> {
  try {
    await work;
  } catch (error) {
    if (error instanceof McpError) return error;
    throw error;
  }
  throw new Error('expected an MCP error');
}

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

const post = (url: string, headers: Record<string, string>, body: unknown) =>
  fetch(url, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
      ...headers,
    },
    body: JSON.stringify(body),
  });

describe('the relay', () => {
  it('an agent with a token sees and calls only its tools', async () => {
    const { relay, server } = await setUp();
    const { client } = await agent(relay);
    const { tools } = await client.listTools();
    expect(tools.map((tool) => tool.name)).toEqual(['list_issues', 'get_issue']);
    expect(tools[0]).toEqual(STUB_TOOLS.list_issues);

    expect(await client.callTool({ name: 'get_issue', arguments: { id: 'CAT-1' } })).toEqual({
      content: [{ type: 'text', text: 'get_issue done' }],
    });
    for (const name of ['save_comment', 'delete_issue']) {
      const refused = await mcpErrorOf(client.callTool({ name, arguments: { id: 'CAT-1' } }));
      expect(refused.message).toBe(`MCP error -32602: ${refusalWords(name)}`);
    }
    // The server saw the one call it was given, with the credential the relay added.
    expect(server.calls).toEqual([{ name: 'get_issue', arguments: { id: 'CAT-1' } }]);
    expect(server.requests.every((request) => request.headers.authorization === KEY)).toBe(true);
  });

  it('gives an agent’s requests their ids, and sends none on to the server', async () => {
    const { relay, server, logged } = await setUp();
    const answered: Array<string | null> = [];
    const asking: typeof fetch = async (input, init) => {
      const headers = new Headers(init?.headers);
      headers.set('x-request-id', 'agent-request-1');
      const answer = await fetch(input, { ...init, headers });
      answered.push(answer.headers.get('x-request-id'));
      return answer;
    };
    const { client } = await agent(relay, TOKEN, 'linear', { fetch: asking });
    await client.callTool({ name: 'get_issue', arguments: { id: 'CAT-1' } });
    expect(answered.length).toBeGreaterThan(0);
    expect(answered.every((id) => id === 'agent-request-1')).toBe(true);
    expect(server.requests.length).toBeGreaterThan(0);
    expect(server.requests.every((request) => request.headers['x-request-id'] === undefined)).toBe(
      true,
    );
    await until(
      () => logged.lines().some((line) => line.requestId === 'agent-request-1'),
      'an access line under the agent’s id',
    );
    expect(logged.lines()).toContainEqual(
      expect.objectContaining({
        msg: 'answered a request',
        requestId: 'agent-request-1',
        door: 'run',
        route: '/mcp/{server}',
      }),
    );
  });

  it('scrubs a run’s token and its connection’s key from every line while it holds them, and only then', async () => {
    const clock = fakeClock(Date.now());
    const { relay, server, secrets } = await setUp({ clock });
    expect(secrets()).toEqual([RELAY_SECRET]);
    const { client } = await agent(relay);
    await client.listTools();
    expect(secrets()).toEqual(
      expect.arrayContaining([RELAY_SECRET, TOKEN, KEY, 'sk-sprocket-0123456789']),
    );
    // The session idle past its time ends with its server's, as in the sweep's own test.
    await clock.advance(LIMITS.idleSessionMs);
    await until(() => clock.pending() > 0 || server.ended.length > 0, 'the next sweep');
    await clock.advance(SWEEP_EVERY_MS);
    await until(() => server.ended.length > 0, 'the server’s session to end');
    // Then the cache lets the answer go past its minute, at a sweep.
    await until(() => clock.pending() > 0, 'the next sweep');
    await clock.advance(LIMITS.resolveCacheMs + SWEEP_EVERY_MS);
    await until(() => secrets().length === 1, 'the credential to be let go');
    expect(secrets()).toEqual([RELAY_SECRET]);
  });

  it('a wrong token is 401', async () => {
    const { relay, api } = await setUp();
    const url = `http://127.0.0.1:${relay.runPort}/mcp/linear`;
    const tried: Array<Record<string, string>> = [
      {},
      { authorization: `Bearer ${runToken('sprocket-run-nobody-has')}` },
      { authorization: `Bearer ${forgedRunToken('sprocket-run-forged')}` },
      { authorization: 'Bearer not-a-token' },
    ];
    for (const headers of tried) {
      const answer = await post(url, headers, INITIALIZE);
      expect(answer.status).toBe(401);
      expect(answer.headers.get('www-authenticate')).toBeNull();
    }
    // The token the API minted was asked of it, once; the forged and the malformed never were.
    expect(api.asked.map((each) => each.token)).toEqual([runToken('sprocket-run-nobody-has')]);
    // The SDK's own client is refused the same way.
    await expect(agent(relay, runToken('sprocket-run-nobody-has'))).rejects.toThrow();
  });

  it('a flood of made-up tokens reaches the API not once, and stops no minted token', async () => {
    const { relay, api } = await setUp();
    api.resolveDelayMs = 200;
    const url = `http://127.0.0.1:${relay.runPort}/mcp/linear`;
    const flood = Array.from({ length: 64 }, (_, index) =>
      post(
        url,
        { authorization: `Bearer ${forgedRunToken(`sprocket-made-up-${index}`)}` },
        INITIALIZE,
      ),
    );
    // A run's first resolve, in the middle of the flood: its token is the API's, and goes on.
    const minted = post(url, { authorization: `Bearer ${TOKEN}` }, INITIALIZE);
    const answers = await Promise.all(flood);
    expect(answers.map((answer) => answer.status)).toEqual(answers.map(() => 401));
    const run = await minted;
    expect(run.status).toBe(200);
    await run.body?.cancel();
    expect(api.asked.map((each) => each.token)).toEqual([TOKEN]);
  });

  it('a session id under another token is 404', async () => {
    const { relay } = await setUp();
    const { transport } = await agent(relay);
    const list = { jsonrpc: '2.0', id: 7, method: 'tools/list', params: {} };
    const headers = {
      'mcp-session-id': transport.sessionId ?? '',
      'mcp-protocol-version': '2025-11-25',
    };
    const url = `http://127.0.0.1:${relay.runPort}/mcp/linear`;
    expect((await post(url, { ...headers, authorization: `Bearer ${OTHER}` }, list)).status).toBe(
      404,
    );
    const sentry = `http://127.0.0.1:${relay.runPort}/mcp/sentry`;
    expect(
      (await post(sentry, { ...headers, authorization: `Bearer ${TOKEN}` }, list)).status,
    ).toBe(404);
    const own = await post(url, { ...headers, authorization: `Bearer ${TOKEN}` }, list);
    expect(own.status).toBe(200);
    await own.body?.cancel();
  });

  it('answers the agent’s server/discover at once, so it falls back to initialize', async () => {
    const { relay } = await setUp();
    const started = Date.now();
    const answer = await post(
      `http://127.0.0.1:${relay.runPort}/mcp/linear`,
      { authorization: `Bearer ${TOKEN}`, 'mcp-protocol-version': '2026-07-28' },
      { jsonrpc: '2.0', id: 0, method: 'server/discover', params: {} },
    );
    expect(answer.status).toBe(400);
    expect(Date.now() - started).toBeLessThan(2000);
    await agent(relay);
  });

  it('a stub that redirects gives the agent upstream_unreachable', async () => {
    const redirecting = await stub({ redirectTo: '/mcp' });
    const { relay, api } = await setUp({ reach: { url: `${redirecting.origin}/elsewhere` } });
    const answer = await post(
      `http://127.0.0.1:${relay.runPort}/mcp/linear`,
      { authorization: `Bearer ${TOKEN}` },
      INITIALIZE,
    );
    expect(answer.status).toBe(502);
    expect(await answer.json()).toEqual({
      jsonrpc: '2.0',
      id: 0,
      error: {
        code: -32_000,
        message:
          'The server answered with a redirect, which the relay never follows. Connect it by the address it redirects to.',
      },
    });
    // The redirect's target was never asked.
    expect(redirecting.requests.map((request) => request.path)).toEqual(['/elsewhere']);
    await relayFlushed(relay);
    expect(api.calls).toEqual([
      expect.objectContaining({ tool: null, outcome: 'upstream_unreachable', liveHash: null }),
    ]);
  });

  it('the internal door probes with the relay’s secret and refuses without it', async () => {
    const { relay, server } = await setUp();
    const url = `http://127.0.0.1:${relay.internalPort}/internal/probe`;
    const body = { url: server.url, headers: { authorization: KEY } };
    for (const authorization of [undefined, 'Bearer wrong', `Bearer ${RELAY_SECRET}x`]) {
      const refused = await post(url, authorization === undefined ? {} : { authorization }, body);
      expect(refused.status).toBe(401);
    }
    const answer = await post(url, { authorization: `Bearer ${RELAY_SECRET}` }, body);
    expect(answer.status).toBe(200);
    const read = (await answer.json()) as {
      kind: string;
      tools: Array<{ name: string; readOnly: boolean }>;
      toolsHash: string;
    };
    expect(read.kind).toBe('tools');
    expect(read.tools.map(({ name, readOnly }) => [name, readOnly])).toEqual([
      ['list_issues', true],
      ['get_issue', true],
      ['save_comment', false],
      ['delete_issue', false],
    ]);
    expect(read.toolsHash).toMatch(/^[0-9a-f]{64}$/);
    // The internal door is not the run door's: neither answers the other's path.
    expect(
      (
        await post(
          `http://127.0.0.1:${relay.runPort}/internal/probe`,
          { authorization: `Bearer ${RELAY_SECRET}` },
          body,
        )
      ).status,
    ).toBe(404);
    expect(
      (
        await post(
          `http://127.0.0.1:${relay.internalPort}/mcp/linear`,
          { authorization: `Bearer ${TOKEN}` },
          INITIALIZE,
        )
      ).status,
    ).toBe(404);
  });

  it('an agent that connects while its run has eight calls open waits for one to end, then connects', async () => {
    const release: Array<() => void> = [];
    const { relay, server } = await setUp({
      stub: {
        onCall: () =>
          new Promise((done) => {
            release.push(() => done(undefined));
          }),
      },
    });
    const { client } = await agent(relay);
    await client.listTools();
    const calls = Array.from({ length: LIMITS.callsPerRun }, () =>
      client.callTool({ name: 'list_issues', arguments: {} }),
    );
    await until(() => release.length === LIMITS.callsPerRun, 'eight calls at the server');
    let connected = false;
    const second = agent(relay).then((each) => {
      connected = true;
      return each;
    });
    // It waits for a slot: its initialize reaches no server meanwhile.
    await new Promise((later) => setTimeout(later, 200));
    expect(connected).toBe(false);
    expect(server.requests.filter((request) => request.rpc === 'initialize')).toHaveLength(1);
    // A call ends: the waiting initialize takes its slot, connects, and its agent lists.
    release.shift()?.();
    const { client: other } = await second;
    expect(server.requests.filter((request) => request.rpc === 'initialize')).toHaveLength(2);
    const { tools } = await other.listTools();
    expect(tools.map((tool) => tool.name)).toEqual(['list_issues', 'get_issue']);
    for (const done of release.splice(0)) done();
    await Promise.all(calls);
  });

  it('answers unauthenticated GET /healthz on both doors without asking the API or logging', async () => {
    const { relay, api, logged } = await setUp();
    for (const port of [relay.runPort, relay.internalPort]) {
      const ok = await fetch(`http://127.0.0.1:${port}/healthz`);
      expect(ok.status).toBe(200);
      expect(ok.headers.get('content-type')).toBe('application/json');
      expect(ok.headers.get('cache-control')).toBe('no-store');
      expect(await ok.json()).toEqual({ ok: true });

      for (const method of ['POST', 'DELETE', 'HEAD']) {
        const refused = await fetch(`http://127.0.0.1:${port}/healthz`, { method });
        expect([method, refused.status]).toEqual([method, 405]);
        expect(refused.headers.get('allow')).toBe('GET');
        expect(refused.headers.get('cache-control')).toBe('no-store');
      }
      const missing = await fetch(`http://127.0.0.1:${port}/healthz/more`);
      expect(missing.status).toBe(404);
    }
    expect(api.asked).toEqual([]);
    expect(api.calls).toEqual([]);
    // Only the doors' own 404s for `/healthz/more` are logged, each by its route's kind.
    await until(() => logged.lines().length >= 2, 'the access lines');
    expect(logged.lines()).toMatchObject([
      { msg: 'answered a request', door: 'run', route: 'unknown', status: 404 },
      { msg: 'answered a request', door: 'internal', route: 'unknown', status: 404 },
    ]);
    expect(logged.text()).not.toContain('healthz');
  });

  it('answers 503 on /healthz at both doors while it stops, until its sessions have ended', async () => {
    // The server answers the request that ends its session only when the test lets it, and the
    // relay waits 20 s for that, not its usual 2 s. So the relay is still stopping while the test
    // looks, even on a busy machine.
    const limits: { closeMs: number } = LIMITS;
    const waiting = vi.spyOn(limits, 'closeMs', 'get').mockReturnValue(20_000);
    let letEnd = (): void => {};
    const endAfter = new Promise<void>((done) => {
      letEnd = done;
    });
    try {
      const { relay, server, stop } = await setUp({ stub: { endAfter } });
      await agent(relay);
      const stopping = stop();
      await until(
        () => server.requests.some((request) => request.method === 'DELETE'),
        'the relay to end the server’s session',
      );
      for (const port of [relay.runPort, relay.internalPort]) {
        const answer = await fetch(`http://127.0.0.1:${port}/healthz`);
        expect(answer.status).toBe(503);
        expect(answer.headers.get('content-type')).toBe('application/json');
        expect(answer.headers.get('cache-control')).toBe('no-store');
        expect(await answer.json()).toEqual({ ok: false });
      }
      expect(server.ended).toEqual([]);
      letEnd();
      await stopping;
      expect(server.ended).toHaveLength(1);
    } finally {
      letEnd();
      waiting.mockRestore();
    }
  });

  it('names the door that could not listen, and nothing else of its configuration', async () => {
    const { relay, api } = await setUp();
    const config: RelayConfig = {
      secret: RELAY_SECRET,
      apiUrl: api.apiUrl,
      host: '127.0.0.1',
      runPort: 0,
      internalHost: '127.0.0.1',
      internalPort: relay.internalPort,
      allowLoopback: true,
    };
    const failed: unknown = await startRelay(config, {
      log: memoryLog().log,
      clock: systemClock,
      secrets: relaySecrets(config),
    }).catch((error: unknown) => error);
    expect(failed).toBeInstanceOf(CannotListen);
    expect(failed).toMatchObject({
      message: `The internal door could not listen on 127.0.0.1:${relay.internalPort} (EADDRINUSE).`,
    });
  });

  it('lists asked together in one session reach the server once', async () => {
    const { relay, server } = await setUp({ stub: { listDelayMs: 300 } });
    const { client } = await agent(relay);
    const lists = await Promise.all(Array.from({ length: 20 }, () => client.listTools()));
    for (const { tools } of lists) {
      expect(tools.map((tool) => tool.name)).toEqual(['list_issues', 'get_issue']);
    }
    expect(
      server.requests.filter((request) => request.rpc === 'tools/list').length,
    ).toBeLessThanOrEqual(2);
  });

  it('an MCP app works through it: its tool, its document and its calls, from the server connected', async () => {
    const board = {
      mimeType: 'text/html;profile=mcp-app',
      text: `<!doctype html><p>catalog-portal's board</p><!-- ${KEY} -->`,
      _meta: { ui: { csp: { connectDomains: ['https://api.catalog-portal.example'] } } },
    };
    const { relay, api, server } = await setUp({
      stub: {
        tools: ['list_issues', 'show_board', 'move_card'],
        documents: { [STUB_BOARD]: board },
      },
      reach: { tools: ['list_issues', 'show_board', 'move_card'] },
    });
    const { client } = await agent(relay);
    // The door offers what an app's document is read through, and lists no resource of its own.
    expect(client.getServerCapabilities()?.resources).toEqual({});
    expect(await client.listResources()).toEqual({ resources: [] });
    expect(await client.listResourceTemplates()).toEqual({ resourceTemplates: [] });

    // The agent's CLI lists: the app's tool as the server wrote it, `_meta.ui` and all, and never
    // the tool only the app may call, though the grant names it.
    const { tools } = await client.listTools();
    expect(tools.map((tool) => tool.name)).toEqual(['list_issues', 'show_board']);
    expect(tools[1]).toEqual(STUB_TOOLS.show_board);

    // The agent calls the tool; its host reads the document the tool names, as the CLI's own
    // `mcp_read_resource` does, over the same session, from the server connected.
    await client.callTool({ name: 'show_board', arguments: {} });
    const read = await client.readResource({ uri: STUB_BOARD });
    expect(read).toEqual({
      contents: [{ uri: STUB_BOARD, ...board, text: board.text.replace(KEY, '[redacted]') }],
    });
    expect(server.reads).toEqual([STUB_BOARD]);

    // The app calls back through the CLI's `mcp_call`, which the relay hears as any call: held to
    // the grant, and a tool only the app may call refused in words.
    expect(await client.callTool({ name: 'list_issues', arguments: {} })).toEqual({
      content: [{ type: 'text', text: 'list_issues done' }],
    });
    const appOnly = await mcpErrorOf(
      client.callTool({ name: 'move_card', arguments: { card: 'CAT-1' } }),
    );
    expect(appOnly.message).toBe(`MCP error -32602: ${RUN_WORDS.appOnly('move_card')}`);
    const write = await mcpErrorOf(client.callTool({ name: 'save_comment', arguments: {} }));
    expect(write.message).toBe(`MCP error -32602: ${refusalWords('save_comment')}`);

    // Any other read is refused in words and reaches no server.
    for (const uri of [
      'ui://catalog-portal/settings.html',
      'https://catalog-portal.example/board.html',
    ]) {
      const refused = await mcpErrorOf(client.readResource({ uri }));
      expect(refused.message).toBe(`MCP error -32602: ${RUN_WORDS.notAnAppDocument}`);
    }
    expect(server.reads).toEqual([STUB_BOARD]);
    expect(server.calls.map((call) => call.name)).toEqual(['show_board', 'list_issues']);
    expect(server.requests.some((each) => each.rpc?.startsWith('resources/list') === true)).toBe(
      false,
    );
    // Every request to the server carried the credential the relay added.
    for (const each of server.requests) expect(each.headers.authorization).toBe(KEY);

    await relayFlushed(relay);
    expect(
      api.calls.slice(1).map(({ tool, outcome, refusal }) => [tool, outcome, refusal]),
    ).toEqual([
      ['show_board', 'ok', null],
      [null, 'ok', null],
      ['list_issues', 'ok', null],
      ['move_card', 'refused', 'app_only'],
      ['save_comment', 'refused', 'not_granted'],
      [null, 'refused', 'not_an_app_document'],
      [null, 'refused', 'not_an_app_document'],
    ]);
  });

  it('a server that serves no document gives the app no page, in the relay’s words', async () => {
    const { relay } = await setUp({
      stub: { tools: ['show_board'] },
      reach: { tools: ['show_board'] },
    });
    const { client } = await agent(relay);
    await client.listTools();
    const refused = await mcpErrorOf(client.readResource({ uri: STUB_BOARD }));
    expect(refused.message).toMatch(
      /^MCP error -32000: The server answered the request for the app’s document with an error\./,
    );
  });

  it('the API received a report for every call', async () => {
    const { relay, api, server } = await setUp();
    const { client } = await agent(relay);
    const { tools } = await client.listTools();
    await client.callTool({ name: 'list_issues', arguments: {} });
    await mcpErrorOf(client.callTool({ name: 'delete_issue', arguments: {} }));
    await relayFlushed(relay);
    const live = await liveHashOf(server);
    expect(tools).toHaveLength(2);
    expect(
      api.calls.map(({ tool, outcome, refusal, liveHash }) => [tool, outcome, refusal, liveHash]),
    ).toEqual([
      [null, 'ok', null, live],
      ['list_issues', 'ok', null, null],
      ['delete_issue', 'refused', 'not_granted', null],
    ]);
    for (const each of api.calls) {
      expect(each).toMatchObject({
        workspaceId: 'workspace-sprocket',
        sessionId: 'session-1',
        connectionId: 'connection-linear',
        server: 'linear',
      });
      expect(new Date(each.startedAt).toISOString()).toBe(each.startedAt);
    }
  });

  it('never hands the agent the credential, and passes a call’s progress on', async () => {
    const { relay } = await setUp({
      stub: {
        onCall: async (_call, tell) => {
          await tell.progress(1, 2, `using ${KEY}`);
          return { content: [{ type: 'text', text: `The key ${KEY} worked.` }] };
        },
      },
    });
    const { client } = await agent(relay);
    const heard: Array<{ progress: number; message?: string }> = [];
    const result = await client.callTool({ name: 'list_issues', arguments: {} }, undefined, {
      onprogress: (progress) =>
        heard.push({ progress: progress.progress, message: progress.message }),
    });
    expect(result).toEqual({ content: [{ type: 'text', text: 'The key [redacted] worked.' }] });
    expect(heard).toEqual([{ progress: 1, message: 'using [redacted]' }]);
  });

  it('stops an agent whose run ended at its next call once the minute passes', async () => {
    const clock = fakeClock(Date.now());
    const { relay, api } = await setUp({ clock });
    // Ten seconds in, as below: the agent's call, not a sweep, finds the end.
    await clock.advance(10_000);
    const { client } = await agent(relay);
    await client.callTool({ name: 'get_issue', arguments: { id: 'CAT-1' } });
    const run = api.runs.get(TOKEN);
    if (run !== undefined) run.ended = true;
    await clock.advance(LIMITS.resolveCacheMs);
    const refused = await mcpErrorOf(
      client.callTool({ name: 'get_issue', arguments: { id: 'CAT-1' } }),
    );
    expect(refused.message).toContain(RUN_WORDS.accessEnded('linear'));
    const url = `http://127.0.0.1:${relay.runPort}/mcp/linear`;
    expect((await post(url, { authorization: `Bearer ${TOKEN}` }, INITIALIZE)).status).toBe(401);
  });

  it('ends a session idle for ten minutes, with its server’s, and the agent’s next request is 404', async () => {
    const clock = fakeClock(Date.now());
    const { relay, server, logged } = await setUp({ clock });
    // The agent's standing stream opens a moment after it connects: the relay has answered it
    // before the clock moves, so its start is the session's last use.
    let standing = false;
    const watching: typeof fetch = async (input, init) => {
      const answer = await fetch(input, init);
      if ((init?.method ?? 'GET') === 'GET') standing = true;
      return answer;
    };
    const { transport } = await agent(relay, TOKEN, 'linear', { fetch: watching });
    await until(() => standing, 'the agent’s standing stream');
    // The sweeps up to ten minutes find it in use; the one past them ends it. Each sweep sets the
    // next once it is done (it may ask the API first): wait for it to be set.
    await clock.advance(LIMITS.idleSessionMs);
    await until(() => clock.pending() > 0 || server.ended.length > 0, 'the next sweep');
    await clock.advance(SWEEP_EVERY_MS);
    await until(() => server.ended.length > 0, 'the server’s session to end');
    expect(server.ended).toHaveLength(1);
    // Said by its server's name, never its `mcp-session-id`.
    expect(logged.messages()).toContain('ended a session on linear: idle');
    expect(logged.text()).not.toContain(transport.sessionId);
    const after = await post(
      `http://127.0.0.1:${relay.runPort}/mcp/linear`,
      { authorization: `Bearer ${TOKEN}`, 'mcp-session-id': transport.sessionId ?? '' },
      { jsonrpc: '2.0', id: 9, method: 'tools/list', params: {} },
    );
    expect(after.status).toBe(404);
  });

  it('stops an agent whose grant was removed within the minute it keeps an answer', async () => {
    const clock = fakeClock(Date.now());
    const { relay, api } = await setUp({ clock });
    // Ten seconds in, so the minute the answer is kept ends between two of the relay's sweeps
    // (every 30 s), and the agent's own call is what finds the grant gone.
    await clock.advance(10_000);
    const { client, transport } = await agent(relay);
    await client.callTool({ name: 'get_issue', arguments: { id: 'CAT-1' } });
    // The grant goes: the API answers 404 for the token on `linear` from now on.
    api.runs.get(TOKEN)?.servers.delete('linear');
    await clock.advance(LIMITS.resolveCacheMs - 1000);
    await client.callTool({ name: 'get_issue', arguments: { id: 'CAT-1' } });
    expect(api.asked).toHaveLength(1);
    await clock.advance(1000);
    const refused = await mcpErrorOf(
      client.callTool({ name: 'get_issue', arguments: { id: 'CAT-1' } }),
    );
    expect(refused.message).toContain(RUN_WORDS.accessEnded('linear'));
    // The session is over: under its id, the next request is a 404, and a new one a 401.
    await new Promise((settled) => setTimeout(settled, 50));
    const url = `http://127.0.0.1:${relay.runPort}/mcp/linear`;
    const after = await post(
      url,
      { authorization: `Bearer ${TOKEN}`, 'mcp-session-id': transport.sessionId ?? '' },
      { jsonrpc: '2.0', id: 9, method: 'tools/list', params: {} },
    );
    expect(after.status).toBe(404);
    expect((await post(url, { authorization: `Bearer ${TOKEN}` }, INITIALIZE)).status).toBe(401);
  });
});

/** Waits for the relay's reporter to send what it holds (it sends every five seconds). */
async function relayFlushed(relay: RunningRelay): Promise<void> {
  await relay.flush();
}

/** The hash of the stub's whole list, as the relay reads it live. */
async function liveHashOf(server: StubMcpServer): Promise<string> {
  const transport = new StreamableHTTPClientTransport(new URL(server.url), {
    requestInit: { headers: { authorization: KEY } },
  });
  const client = new Client({ name: 'hash', version: '0.0.0' }, { capabilities: {} });
  await client.connect(transport);
  const { tools } = await client.listTools();
  await client.close();
  return sha256(canonicalToolsJson(tools));
}

describe('a sign-in through the internal door', () => {
  it('discovers, registers, exchanges, refreshes and revokes through the guard, against a stub', async () => {
    const { relay, logged } = await setUp();
    const auth = await startStubAuthServer();
    closers.push(() => auth.close());
    const door = (route: string, body: unknown) =>
      post(
        `http://127.0.0.1:${relay.internalPort}/internal/oauth/${route}`,
        {
          authorization: `Bearer ${RELAY_SECRET}`,
        },
        body,
      );
    const issuer = auth.issuer;

    const found = (await (await door('discover', { url: auth.url })).json()) as Record<
      string,
      unknown
    >;
    expect(found).toEqual({
      kind: 'sign_in',
      resource: auth.url,
      issuer,
      authorizationEndpoint: `${issuer}/authorize`,
      tokenEndpoint: `${issuer}/token`,
      registrationEndpoint: `${issuer}/register`,
      revocationEndpoint: `${issuer}/revoke`,
      clientIdMetadataDocument: false,
      issPromised: true,
      authMethods: ['none', 'client_secret_basic'],
      scope: 'tickets:read offline_access',
    });

    const registered = await (
      await door('register', {
        registrationEndpoint: `${issuer}/register`,
        redirectUri: 'http://localhost:5175/api/mcp-connections/oauth/callback',
        clientName: 'Consola',
        clientUri: 'http://localhost:5175',
        authMethod: 'none',
        scope: 'tickets:read offline_access',
      })
    ).json();
    expect(registered).toEqual({
      kind: 'registered',
      clientId: 'client-sprocket-1',
      clientSecret: null,
      authMethod: 'none',
      secretExpiresAt: null,
    });

    const client = { clientId: 'client-sprocket-1', clientSecret: null, authMethod: 'none' };
    const exchanged = await (
      await door('exchange', {
        ...client,
        tokenEndpoint: `${issuer}/token`,
        code: 'code-sprocket-1',
        codeVerifier: 'v'.repeat(43),
        redirectUri: 'http://localhost:5175/api/mcp-connections/oauth/callback',
        resource: auth.url,
      })
    ).json();
    expect(exchanged).toEqual({
      kind: 'tokens',
      accessToken: 'at-sprocket-1',
      refreshToken: 'rt-sprocket-1',
      expiresIn: 3600,
    });
    const refreshed = await (
      await door('refresh', {
        ...client,
        tokenEndpoint: `${issuer}/token`,
        refreshToken: 'rt-sprocket-1',
        resource: auth.url,
      })
    ).json();
    expect(refreshed).toMatchObject({ kind: 'tokens', accessToken: 'at-sprocket-2' });
    expect(
      await (
        await door('revoke', {
          ...client,
          revocationEndpoint: `${issuer}/revoke`,
          token: 'rt-sprocket-2',
          tokenKind: 'refresh_token',
        })
      ).json(),
    ).toEqual({ kind: 'revoked' });

    // The token requests carried PKCE's verifier and the resource; the first one no credential.
    const token = auth.requests.find((request) => request.path === '/sprocket-auth/token');
    expect(Object.fromEntries(new URLSearchParams(token?.body ?? ''))).toMatchObject({
      code_verifier: 'v'.repeat(43),
      resource: auth.url,
    });
    expect(auth.requests[0]?.headers.authorization).toBeUndefined();
    // Nothing the relay logged holds a token or a code.
    expect(logged.text()).not.toMatch(/sprocket-1|sprocket-2/);
  });

  it('refuses a sign-in whose metadata redirects, without following it', async () => {
    const { relay } = await setUp();
    const auth = await startStubAuthServer();
    closers.push(() => auth.close());
    auth.answers.set('/.well-known/oauth-protected-resource/mcp', {
      status: 302,
      headers: { location: 'http://169.254.169.254/latest/meta-data' },
    });
    const answer = await post(
      `http://127.0.0.1:${relay.internalPort}/internal/oauth/discover`,
      { authorization: `Bearer ${RELAY_SECRET}` },
      { url: auth.url },
    );
    expect(await answer.json()).toEqual({ kind: 'none', reason: 'unreachable' });
    expect(auth.requests.map((request) => request.path)).toEqual([
      '/mcp',
      '/.well-known/oauth-protected-resource/mcp',
    ]);
  });
});
