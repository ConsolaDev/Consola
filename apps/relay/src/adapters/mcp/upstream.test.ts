import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { createServer as createTcpServer } from 'node:net';
import type { Socket } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { probe } from '../../application/probe.js';
import type { Progress } from '../../application/ports.js';
import type { ProbeAnswer } from '../../application/probe.js';
import { LIMITS } from '../../domain/limits.js';
import { Refused } from '../../domain/refused.js';
import { canonicalToolsJson } from '../../domain/tools.js';
import { UPSTREAM_WORDS, UpstreamFailed, tooLargeWords } from '../../domain/words.js';
import {
  STUB_BOARD,
  STUB_REFUSAL_BODY,
  STUB_TOOLS,
  startStubMcpServer,
} from '../../testing/stubMcpServer.js';
import type { StubMcpServer, StubOptions } from '../../testing/stubMcpServer.js';
import { guardedFetch } from '../net/guardedFetch.js';
import type { GuardOptions, Lookup } from '../net/guardedFetch.js';
import { openUpstream } from './upstream.js';

/**
 * The relay's MCP client against stub servers on loopback, through the guard: no test reaches the
 * network. A name the tests resolve goes through the guard's fake lookup, whose answers are held to
 * the guard's rules.
 */

const sha256 = (text: string) => createHash('sha256').update(text).digest('hex');
const NAME = 'catalog-portal.sprocket.example';

const closers: Array<() => Promise<void>> = [];
afterEach(async () => {
  await Promise.all(closers.splice(0).map((close) => close()));
});

const guard = (options: Partial<GuardOptions> = {}) =>
  guardedFetch({
    allowLoopback: true,
    maxBytes: LIMITS.messageBytes,
    timeoutMs: LIMITS.callMs,
    ...options,
  });

async function stub(options: StubOptions = {}): Promise<StubMcpServer> {
  const server = await startStubMcpServer(options);
  closers.push(() => server.close());
  return server;
}

const probeOf = (
  url: string,
  options: { headers?: Record<string, string>; guard?: typeof fetch; signal?: AbortSignal } = {},
): Promise<ProbeAnswer> =>
  probe(
    openUpstream(options.guard ?? guard()),
    sha256,
    { url, headers: options.headers ?? {} },
    // As the internal door bounds every probe.
    options.signal ?? AbortSignal.timeout(LIMITS.connectMs),
  );

/** The guard, counting the requests it is asked to make. */
function counting(): typeof fetch & { made: string[] } {
  const guarded = guard();
  const made: string[] = [];
  return Object.assign(
    (input: RequestInfo | URL, init?: RequestInit) => {
      made.push(init?.method ?? 'GET');
      return guarded(input, init);
    },
    { made },
  );
}

/** `initialize`'s answer, as JSON: the server's info, the protocol version asked, its tools. */
const initialized = (message: RpcMessage, version = message.params?.protocolVersion) =>
  JSON.stringify({
    jsonrpc: '2.0',
    id: message.id,
    result: {
      protocolVersion: version,
      capabilities: { tools: {} },
      serverInfo: { name: 'sprocket-by-hand', version: '0.0.0' },
    },
  });

/** An HTTP server on loopback that answers as `handle` says: no MCP server at all. */
async function startPlain(
  handle: (request: IncomingMessage, response: ServerResponse, body: string) => void,
): Promise<string> {
  const server = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on('data', (chunk: Buffer) => chunks.push(chunk));
    request.on('end', () => handle(request, response, Buffer.concat(chunks).toString('utf8')));
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  closers.push(async () => {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });
  const address = server.address();
  if (address === null || typeof address === 'string') throw new Error('no port');
  return `http://127.0.0.1:${address.port}/mcp`;
}

type RpcMessage = { id?: number; method?: string; params?: { protocolVersion?: string } };

/**
 * A server on loopback that speaks only MCP's handshake, by hand (`initialize` in JSON, then a 202
 * for `notifications/initialized`), and leaves every other request to `answer`: for answers the
 * SDK's own server never sends.
 */
function startHandshaking(
  answer: (message: RpcMessage, response: ServerResponse) => void,
  offersTools = true,
): Promise<string> {
  return startPlain((_request, response, body) => {
    const message = JSON.parse(body) as RpcMessage;
    if (message.method === 'notifications/initialized') {
      response.writeHead(202).end();
    } else if (message.method === 'initialize') {
      response.writeHead(200, { 'content-type': 'application/json' }).end(
        JSON.stringify({
          jsonrpc: '2.0',
          id: message.id,
          result: {
            protocolVersion: message.params?.protocolVersion,
            capabilities: offersTools ? { tools: {} } : { resources: {} },
            serverInfo: { name: 'sprocket-by-hand', version: '0.0.0' },
          },
        }),
      );
    } else {
      answer(message, response);
    }
  });
}

/** A TCP server on loopback that takes connections and never answers. */
async function startSilent(): Promise<string> {
  const sockets = new Set<Socket>();
  const server = createTcpServer((socket) => {
    sockets.add(socket);
    socket.on('error', () => undefined);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  closers.push(async () => {
    for (const socket of sockets) socket.destroy();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });
  const address = server.address();
  if (address === null || typeof address === 'string') throw new Error('no port');
  return `http://127.0.0.1:${address.port}/mcp`;
}

/** A port on loopback where nothing listens. */
async function closedPort(): Promise<number> {
  const server = createTcpServer();
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (address === null || typeof address === 'string') throw new Error('no port');
  await new Promise<void>((resolve) => server.close(() => resolve()));
  return address.port;
}

const lookingUp = (answer: Awaited<ReturnType<Lookup>>): Lookup & { asked: string[] } => {
  const asked: string[] = [];
  return Object.assign(
    async (host: string) => {
      asked.push(host);
      return answer;
    },
    { asked },
  );
};

const failureOf = async (work: Promise<unknown>): Promise<UpstreamFailed> => {
  try {
    await work;
  } catch (error) {
    if (error instanceof UpstreamFailed) return error;
    throw error;
  }
  throw new Error('expected a failure');
};

describe('the probe', () => {
  it('lists a stub’s tools with which are read-only', async () => {
    const server = await stub();
    const answer = await probeOf(server.url);
    if (answer.kind !== 'tools') throw new Error(`expected tools, got ${JSON.stringify(answer)}`);
    expect(answer.tools.map(({ name, readOnly }) => [name, readOnly])).toEqual([
      ['list_issues', true],
      ['get_issue', true],
      ['save_comment', false],
      ['delete_issue', false],
    ]);
    expect(answer.tools[0]).toEqual({
      name: 'list_issues',
      title: 'List issues',
      description: 'Lists the issues of `catalog-portal`.',
      inputSchema: STUB_TOOLS.list_issues.inputSchema,
      readOnly: true,
    });
    expect(answer.tools[1]).not.toHaveProperty('title');
    expect(answer.toolsHash).toMatch(/^[0-9a-f]{64}$/);
  });

  it('hashes the same list the same whatever its order', async () => {
    const forwards = await stub({
      tools: ['list_issues', 'get_issue', 'save_comment', 'delete_issue'],
    });
    const backwards = await stub({
      tools: ['delete_issue', 'save_comment', 'get_issue', 'list_issues'],
    });
    const one = await probeOf(forwards.url);
    const other = await probeOf(backwards.url);
    if (one.kind !== 'tools' || other.kind !== 'tools') throw new Error('expected tools');
    expect(one.toolsHash).toBe(other.toolsHash);
    const fewer = await probeOf((await stub({ tools: ['list_issues'] })).url);
    if (fewer.kind !== 'tools') throw new Error('expected tools');
    expect(fewer.toolsHash).not.toBe(one.toolsHash);
  });

  it('hashes the tools as the SDK reads them, so a field it drops changes nothing', async () => {
    const plain = await stub({ listed: [STUB_TOOLS.get_issue] });
    const extra = await stub({
      listed: [
        {
          ...STUB_TOOLS.get_issue,
          'x-sprocket-extra': 'dropped',
          annotations: { readOnlyHint: true, 'x-sprocket-hint': true },
        },
      ],
    });
    const one = await probeOf(plain.url);
    const other = await probeOf(extra.url);
    if (one.kind !== 'tools' || other.kind !== 'tools') throw new Error('expected tools');
    expect(other.toolsHash).toBe(one.toolsHash);
    expect(one.toolsHash).toBe(sha256(canonicalToolsJson([STUB_TOOLS.get_issue])));
  });

  it('reads every page of a list', async () => {
    const server = await stub({ pageSize: 1 });
    const answer = await probeOf(server.url);
    if (answer.kind !== 'tools') throw new Error('expected tools');
    expect(answer.tools).toHaveLength(4);
    expect(server.requests.filter((request) => request.rpc === 'tools/list')).toHaveLength(4);
  });

  it('says too_large for 1001 tools, and for one tool with a 3 MiB description', async () => {
    const many = await stub({ hugeList: { count: 1001 }, pageSize: 400 });
    expect(await probeOf(many.url)).toEqual({
      kind: 'too_large',
      message: tooLargeWords('too_many'),
    });
    // It stops at the page that passes the limit, and asks for none past it.
    expect(many.requests.filter((request) => request.rpc === 'tools/list')).toHaveLength(3);
    const long = await stub({ hugeList: { descriptionBytes: 3 * 1024 * 1024 } });
    expect(await probeOf(long.url)).toEqual({
      kind: 'too_large',
      message: tooLargeWords('description'),
    });
  });

  it('says too_large for an answer that declares a size past the relay’s cap', async () => {
    // The SDK's server sends its whole answer at once, with its length.
    const server = await stub({ hugeList: { descriptionBytes: 5 * 1024 * 1024 } });
    expect(await probeOf(server.url)).toEqual({
      kind: 'too_large',
      message: new Refused('too_large').message,
    });
  });

  it.each([
    ['an event stream', 'text/event-stream', 'data: '],
    ['JSON', 'application/json', ''],
  ])('says too_large, at once, for %s that streams past the relay’s cap', async (_, type, lead) => {
    const url = await startHandshaking((message, response) => {
      // No length declared: the answer is cut as it is read, and never ends by itself.
      response.writeHead(200, { 'content-type': type });
      response.write(
        `${lead}{"jsonrpc":"2.0","id":${message.id},"result":{"tools":[{"name":"get_issue","inputSchema":{"type":"object"},"description":"`,
      );
      const chunk = 'd'.repeat(64 * 1024);
      for (let sent = 0; sent < 5 * 1024 * 1024; sent += chunk.length) response.write(chunk);
    });
    const started = Date.now();
    expect(await probeOf(url)).toEqual({
      kind: 'too_large',
      message: new Refused('too_large').message,
    });
    // As the answer passes the cap: not when the list's time runs out.
    expect(Date.now() - started).toBeLessThan(LIMITS.connectMs / 2);
  });

  it('answers no tools for a server that offers none, and asks it for none', async () => {
    const asked: string[] = [];
    const url = await startHandshaking((message, response) => {
      asked.push(message.method ?? '');
      response.writeHead(500).end();
    }, false);
    expect(await probeOf(url)).toEqual({
      kind: 'tools',
      tools: [],
      toolsHash: sha256('[]'),
    });
    expect(asked).toEqual([]);
  });

  it('says unreachable for a refused connection', async () => {
    expect(await probeOf(`http://127.0.0.1:${await closedPort()}/mcp`)).toEqual({
      kind: 'unreachable',
      message: UPSTREAM_WORDS.connectionRefused,
    });
  });

  it('says unreachable, in time, for a server that does not answer', async () => {
    const url = await startSilent();
    expect(await probeOf(url, { guard: guard({ timeoutMs: 300 }) })).toEqual({
      kind: 'unreachable',
      message: UPSTREAM_WORDS.timeout,
    });
    const started = Date.now();
    expect(await probeOf(url, { signal: AbortSignal.timeout(300) })).toEqual({
      kind: 'unreachable',
      message: UPSTREAM_WORDS.timeout,
    });
    expect(Date.now() - started).toBeLessThan(LIMITS.connectMs / 2);
  });

  it('says refused for a key the server refuses, and quotes nothing it sent', async () => {
    const key = { header: 'authorization', value: 'Bearer sprocket-key' };
    const server = await stub({ key });
    const refused = await probeOf(server.url, { headers: { authorization: 'Bearer wrong' } });
    // A 401, and only a 401, says the credential is no longer one: a sign-in is asked for again.
    expect(refused).toEqual({ kind: 'unauthorized', message: UPSTREAM_WORDS.keyRefused(401) });
    expect(JSON.stringify(refused)).not.toContain('sprocket-stub-refusal');
    expect(JSON.stringify(refused)).not.toContain(STUB_REFUSAL_BODY);

    const before = server.requests.length;
    const answer = await probeOf(server.url, { headers: { authorization: key.value } });
    expect(answer.kind).toBe('tools');
    const sent = server.requests.slice(before);
    expect(sent.map((request) => request.method)).toContain('DELETE');
    for (const request of sent) expect(request.headers.authorization).toBe(key.value);
  });

  it('says not_mcp for a server that answers HTML', async () => {
    const page = '<html><body>sprocket-secret-page</body></html>';
    const ok = await startPlain((_, response) => {
      response.writeHead(200, { 'content-type': 'text/html' }).end(page);
    });
    const missing = await startPlain((_, response) => {
      response.writeHead(404, { 'content-type': 'text/html' }).end(page);
    });
    const first = await probeOf(ok);
    expect(first).toEqual({ kind: 'not_mcp', message: UPSTREAM_WORDS.notMcpContent });
    const second = await probeOf(missing);
    expect(second).toEqual({ kind: 'not_mcp', message: UPSTREAM_WORDS.notMcpStatus(404) });
    expect(JSON.stringify([first, second])).not.toContain('sprocket-secret-page');
  });

  it.each([
    ['as JSON', 'application/json', '{"jsonrpc":"2.0","sprocket":"not an answer"}'],
    ['as an event stream', 'text/event-stream', 'data: {"sprocket":"not json-rpc"}\n\n'],
  ])('says not_mcp for a server whose answer %s is no JSON-RPC', async (_, type, wrong) => {
    const url = await startHandshaking((_message, response) => {
      response.writeHead(200, { 'content-type': type });
      // An event stream is left open, as a server that has more to say would.
      if (type === 'application/json') response.end(wrong);
      else response.write(wrong);
    });
    const started = Date.now();
    expect(await probeOf(url)).toEqual({ kind: 'not_mcp', message: UPSTREAM_WORDS.notMcp });
    expect(Date.now() - started).toBeLessThan(LIMITS.connectMs / 2);
  });
});

describe('the probe’s bound', () => {
  it('is its caller’s to give: a probe with no signal does not typecheck', () => {
    // Never called: what holds is the typecheck, so the internal door cannot leave it out.
    const unbounded = () =>
      // @ts-expect-error -- a probe takes its caller's signal.
      probe(openUpstream(guard()), sha256, { url: 'http://127.0.0.1:1/mcp', headers: {} });
    expect(unbounded).toBeTypeOf('function');
  });
});

describe('a handshake that is not MCP', () => {
  it.each<[string, (message: RpcMessage) => string]>([
    ['JSON that is not JSON-RPC', () => '{"status":"ok"}'],
    [
      'a JSON-RPC result that is no handshake',
      (message) => JSON.stringify({ jsonrpc: '2.0', id: message.id, result: { hello: 1 } }),
    ],
    ['a protocol version MCP does not have', (message) => initialized(message, '1999-01-01')],
    ['JSON that is not JSON at all', () => '<html>sprocket</html>'],
  ])('says not_mcp for %s', async (_, answer) => {
    const url = await startPlain((_request, response, body) => {
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end(answer(JSON.parse(body) as RpcMessage));
    });
    expect(await probeOf(url)).toEqual({ kind: 'not_mcp', message: UPSTREAM_WORDS.notMcp });
  });

  it('ends a session the server issued before the handshake failed', async () => {
    const seen: string[] = [];
    const url = await startPlain((request, response, body) => {
      seen.push(`${request.method} ${request.headers['mcp-session-id'] ?? '-'}`);
      if (request.method === 'DELETE') {
        response.writeHead(200).end();
        return;
      }
      response.writeHead(200, { 'content-type': 'application/json', 'mcp-session-id': 's1' });
      response.end(initialized(JSON.parse(body) as RpcMessage, '1999-01-01'));
    });
    expect((await probeOf(url)).kind).toBe('not_mcp');
    expect(seen).toEqual(['POST -', 'DELETE s1']);
  });
});

describe('a server’s answers that do not end as they should', () => {
  it('fails a list whose answer ends without answering, at once', async () => {
    const empty = await startHandshaking((_message, response) => {
      response.writeHead(200, { 'content-type': 'text/event-stream' }).end(': nothing\n\n');
    });
    const accepted = await startHandshaking((_message, response) => {
      response.writeHead(202).end();
    });
    for (const url of [empty, accepted]) {
      const started = Date.now();
      expect(await probeOf(url)).toEqual({ kind: 'unreachable', message: UPSTREAM_WORDS.closed });
      expect(Date.now() - started).toBeLessThan(LIMITS.connectMs / 2);
    }
  });

  it('says not_mcp, at once, for a list that comes back to a page it gave', async () => {
    const url = await startHandshaking((message, response) => {
      response.writeHead(200, { 'content-type': 'application/json' }).end(
        JSON.stringify({
          jsonrpc: '2.0',
          id: message.id,
          result: { tools: [], nextCursor: 'again' },
        }),
      );
    });
    expect(await probeOf(url)).toEqual({ kind: 'not_mcp', message: UPSTREAM_WORDS.looped });
  });

  it('counts what each page’s answer held toward the list’s size', async () => {
    let page = 0;
    const url = await startHandshaking((message, response) => {
      page += 1;
      // Each page lists one small tool, and a megabyte the SDK's parse keeps aside.
      response.writeHead(200, { 'content-type': 'application/json' }).end(
        JSON.stringify({
          jsonrpc: '2.0',
          id: message.id,
          result: {
            tools: [{ name: `tool_${page}`, inputSchema: { type: 'object' } }],
            sprocketPadding: 'p'.repeat(1024 * 1024),
            nextCursor: page < 3 ? String(page) : undefined,
          },
        }),
      );
    });
    expect(await probeOf(url)).toEqual({ kind: 'too_large', message: tooLargeWords('too_big') });
  });
});

describe('a server’s requests of the relay', () => {
  /** A server whose answer to `tools/list` carries `requests` pings, then, later, its answer. */
  async function pinging(requests: number) {
    const replies: string[] = [];
    const url = await startPlain((request, response, body) => {
      const message = JSON.parse(body) as RpcMessage & { result?: unknown };
      if (message.method === 'initialize') {
        response.writeHead(200, { 'content-type': 'application/json' }).end(initialized(message));
      } else if (message.method === 'tools/list') {
        response.writeHead(200, { 'content-type': 'text/event-stream' });
        let pings = '';
        for (let index = 0; index < requests; index += 1) {
          pings += `data: {"jsonrpc":"2.0","id":"ping-${index}","method":"ping"}\n\n`;
        }
        response.write(pings);
        setTimeout(() => {
          response.end(
            `data: {"jsonrpc":"2.0","id":${message.id},"result":{"tools":[{"name":"get_issue","inputSchema":{"type":"object"}}]}}\n\n`,
          );
        }, 300);
      } else if (message.method === undefined && request.method === 'POST') {
        // A reply of the relay's to one of the server's requests, held open, as a hostile
        // server would hold it.
        replies.push(String(message.id));
      } else {
        response.writeHead(202).end();
      }
    });
    return { url, replies };
  }

  it('answers a few of them, and the list goes on', async () => {
    const server = await pinging(2);
    const guarded = counting();
    const answer = await probeOf(server.url, { guard: guarded });
    expect(answer.kind).toBe('tools');
    expect(server.replies).toEqual(['ping-0', 'ping-1']);
  });

  it('says not_mcp for an answer that carries thousands, and sends at most its budget', async () => {
    const server = await pinging(2000);
    const guarded = counting();
    const started = Date.now();
    expect(await probeOf(server.url, { guard: guarded })).toEqual({
      kind: 'not_mcp',
      message: UPSTREAM_WORDS.tooManyRequests,
    });
    expect(Date.now() - started).toBeLessThan(LIMITS.connectMs / 2);
    // initialize, notifications/initialized and tools/list, then the replies the budget allows.
    expect(guarded.made.length).toBeLessThanOrEqual(3 + LIMITS.serverRequests);
    expect(server.replies.length).toBeLessThanOrEqual(LIMITS.serverRequests);
  });
});

describe('the upstream', () => {
  it('connects only through the guard: a name it puts on a private address is refused', async () => {
    const lookup = lookingUp([{ address: '10.0.0.5', family: 4 }]);
    const answer = await probeOf(`https://${NAME}/mcp`, { guard: guard({ lookup }) });
    expect(answer).toEqual({
      kind: 'unreachable',
      message: new Refused('private_address').message,
    });
    expect(lookup.asked).toContain(NAME);
  });

  it('follows no redirect, even within the server’s origin', async () => {
    // The stub serves MCP at the path it redirects to, so a client that followed it would list.
    const server = await stub({ redirectTo: '/elsewhere' });
    expect(await probeOf(server.url)).toEqual({
      kind: 'unreachable',
      message: new Refused('redirect').message,
    });
    expect(server.requests.map((request) => `${request.method} ${request.path}`)).toEqual([
      'POST /mcp',
    ]);
  });

  it('opens no stream the probe would wait on, and ends the server’s session', async () => {
    const server = await stub();
    expect((await probeOf(server.url)).kind).toBe('tools');
    expect(server.requests.map((request) => `${request.method} ${request.rpc ?? '-'}`)).toEqual([
      'POST initialize',
      'POST notifications/initialized',
      'POST tools/list',
      'DELETE -',
    ]);
    expect(server.ended).toHaveLength(1);
  });

  it('calls a tool with its arguments and gives back its result', async () => {
    const server = await stub();
    const upstream = await openUpstream(guard())({ url: server.url, headers: {} });
    closers.push(() => upstream.close());
    const result = await upstream.call('get_issue', { id: 'CAT-1' }, new AbortController().signal);
    expect(result).toEqual({ content: [{ type: 'text', text: 'get_issue done' }] });
    expect(server.calls).toEqual([{ name: 'get_issue', arguments: { id: 'CAT-1' } }]);
  });

  it('gives back a tool’s own error as its result', async () => {
    const server = await stub({
      onCall: () => ({ content: [{ type: 'text', text: 'No issue CAT-9.' }], isError: true }),
    });
    const upstream = await openUpstream(guard())({ url: server.url, headers: {} });
    closers.push(() => upstream.close());
    const result = await upstream.call('get_issue', { id: 'CAT-9' }, new AbortController().signal);
    expect(result.isError).toBe(true);
  });

  it('says server_error for an MCP error to a call, with the server’s words kept apart', async () => {
    const server = await stub({
      onCall: () => {
        throw Object.assign(new Error('Unknown issue CAT-9 in sprocket.'), { code: -32_602 });
      },
    });
    const upstream = await openUpstream(guard())({ url: server.url, headers: {} });
    closers.push(() => upstream.close());
    const failure = await failureOf(
      upstream.call('get_issue', { id: 'CAT-9' }, new AbortController().signal),
    );
    expect([failure.kind, failure.message]).toEqual(['server_error', UPSTREAM_WORDS.callRefused]);
    expect(failure.serverSaid).toBe('Unknown issue CAT-9 in sprocket.');
  });

  it('never gives back the credential in the server’s words', async () => {
    const key = 'Bearer sk-sprocket-0123456789';
    const server = await stub({
      onCall: () => {
        throw Object.assign(new Error(`The key ${key}\nis not valid for sk-sprocket-0123456789.`), {
          code: -32_602,
        });
      },
    });
    const upstream = await openUpstream(guard())({
      url: server.url,
      headers: { authorization: key },
    });
    closers.push(() => upstream.close());
    const failure = await failureOf(
      upstream.call('get_issue', { id: 'CAT-9' }, new AbortController().signal),
    );
    expect(failure.serverSaid).toBe('The key [redacted] is not valid for [redacted].');
  });

  it('reads an app’s document from the server, its policy and all', async () => {
    const board = {
      mimeType: 'text/html;profile=mcp-app',
      text: '<p>board</p>',
      _meta: { ui: { csp: { connectDomains: ['https://api.catalog-portal.example'] } } },
    };
    const server = await stub({ documents: { [STUB_BOARD]: board } });
    const upstream = await openUpstream(guard())({ url: server.url, headers: {} });
    closers.push(() => upstream.close());
    expect(await upstream.read(STUB_BOARD, new AbortController().signal)).toEqual({
      contents: [{ uri: STUB_BOARD, ...board }],
    });
    expect(server.reads).toEqual([STUB_BOARD]);
  });

  it('holds a read to the guard: its error the server’s, and a document past the cap refused', async () => {
    const server = await stub({
      documents: { [STUB_BOARD]: { text: 'b'.repeat(LIMITS.messageBytes) } },
    });
    const upstream = await openUpstream(guard())({ url: server.url, headers: {} });
    closers.push(() => upstream.close());
    const missing = await failureOf(
      upstream.read('ui://catalog-portal/other.html', new AbortController().signal),
    );
    expect([missing.kind, missing.message]).toEqual(['server_error', UPSTREAM_WORDS.readRefused]);
    expect(missing.serverSaid).toBe('Resource not found');
    const large = await failureOf(upstream.read(STUB_BOARD, new AbortController().signal));
    expect(large.kind).toBe('too_large');
  });

  it('leaves a call the caller stops to the caller', async () => {
    const server = await stub({ onCall: () => new Promise(() => undefined) });
    const upstream = await openUpstream(guard())({ url: server.url, headers: {} });
    closers.push(() => upstream.close());
    const stop = new AbortController();
    const call = upstream.call('list_issues', {}, stop.signal);
    stop.abort(new Error('The agent stopped the call.'));
    await expect(call).rejects.toThrow('The agent stopped the call.');
  });
});

describe('the upstream, for the run door', () => {
  it('passes a call’s progress on, and hears the server say its tools changed', async () => {
    const server = await stub({
      onCall: async (_call, tell) => {
        await tell.progress(1, 3, 'Reading `catalog-portal`.');
        await tell.progress(2, 3);
        await tell.toolsChanged();
        return undefined;
      },
    });
    const changed: string[] = [];
    const upstream = await openUpstream(guard())({ url: server.url, headers: {} }, undefined, {
      toolsChanged: () => changed.push('tools'),
    });
    closers.push(() => upstream.close());
    const heard: Progress[] = [];
    const result = await upstream.call('list_issues', {}, new AbortController().signal, (each) =>
      heard.push(each),
    );
    expect(result).toEqual({ content: [{ type: 'text', text: 'list_issues done' }] });
    expect(heard).toEqual([
      { progress: 1, total: 3, message: 'Reading `catalog-portal`.' },
      { progress: 2, total: 3 },
    ]);
    expect(changed).toEqual(['tools']);
  });

  it('says a session the server ended is over, and its opener hears it once', async () => {
    const server = await stub();
    const ended: string[] = [];
    const upstream = await openUpstream(guard())({ url: server.url, headers: {} }, undefined, {
      ended: () => ended.push('ended'),
    });
    closers.push(() => upstream.close());
    expect(
      (await upstream.call('get_issue', {}, new AbortController().signal)).content,
    ).toHaveLength(1);
    server.forget();
    const failure = await failureOf(upstream.call('get_issue', {}, new AbortController().signal));
    expect([failure.kind, failure.message]).toEqual(['unreachable', UPSTREAM_WORDS.sessionEnded]);
    await new Promise((settled) => setTimeout(settled, 20));
    expect(ended).toEqual(['ended']);
    // Closing it sends the server no DELETE for a session it no longer has.
    await upstream.close();
    expect(server.requests.filter((request) => request.method === 'DELETE')).toEqual([]);
    expect(ended).toEqual(['ended']);
  });

  it('says nothing ended when the relay closes the session itself', async () => {
    const server = await stub();
    const ended: string[] = [];
    const upstream = await openUpstream(guard())({ url: server.url, headers: {} }, undefined, {
      ended: () => ended.push('ended'),
    });
    await upstream.close();
    await new Promise((settled) => setTimeout(settled, 20));
    expect(ended).toEqual([]);
  });

  it('fails only the request a malformed event answers, at once', async () => {
    const fine: Array<() => void> = [];
    const url = await startHandshaking((message, response) => {
      const name = (message.params as { name?: string } | undefined)?.name;
      response.writeHead(200, { 'content-type': 'text/event-stream' });
      response.flushHeaders();
      if (name === 'broken') {
        // An event that is not JSON-RPC, on a stream left open.
        response.write('event: message\ndata: {"jsonrpc":"2.0","id":\n\n');
        return;
      }
      fine.push(() =>
        response.end(
          `event: message\ndata: ${JSON.stringify({
            jsonrpc: '2.0',
            id: message.id,
            result: { content: [{ type: 'text', text: 'fine' }] },
          })}\n\n`,
        ),
      );
    });
    const upstream = await openUpstream(guard())({ url, headers: {} });
    closers.push(() => upstream.close());
    const never = new AbortController().signal;
    const answered = upstream.call('fine', {}, never);
    // Both answers are open as the broken one arrives.
    while (fine.length === 0) await new Promise((settled) => setTimeout(settled, 5));
    const started = Date.now();
    const failure = await failureOf(upstream.call('broken', {}, never));
    expect([failure.kind, failure.message]).toEqual(['not_mcp', UPSTREAM_WORDS.notMcp]);
    expect(Date.now() - started).toBeLessThan(LIMITS.connectMs / 2);
    for (const answer of fine) answer();
    expect(await answered).toEqual({ content: [{ type: 'text', text: 'fine' }] });
  });

  it('reads events split anywhere, with CR, LF or both, as the SDK does', async () => {
    const url = await startHandshaking((message, response) => {
      const name = (message.params as { name?: string } | undefined)?.name ?? '';
      const size = Number(name.replace('split_', ''));
      response.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8' });
      const event = `: a comment\r\nevent: message\r\nid: 1\rdata: ${JSON.stringify({
        jsonrpc: '2.0',
        id: message.id,
        result: { content: [{ type: 'text', text: 'split ✓' }] },
      })}\r\n\r\n`;
      // In pieces of `size` bytes: a line, a CRLF and a character of several bytes fall across them.
      const bytes = Buffer.from(event, 'utf8');
      let at = 0;
      const next = () => {
        if (at >= bytes.length) {
          response.end();
          return;
        }
        const piece = bytes.subarray(at, at + size);
        at += size;
        response.write(piece, next);
      };
      next();
    });
    const upstream = await openUpstream(guard())({ url, headers: {} });
    closers.push(() => upstream.close());
    for (const size of [1, 3, 7]) {
      expect(await upstream.call(`split_${size}`, {}, new AbortController().signal)).toEqual({
        content: [{ type: 'text', text: 'split ✓' }],
      });
    }
  });
});
