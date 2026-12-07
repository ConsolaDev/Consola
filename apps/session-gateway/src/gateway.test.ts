import { createHash, createHmac, hkdfSync } from 'node:crypto';
import { request as httpRequest } from 'node:http';
import type { IncomingHttpHeaders } from 'node:http';
import { mcpAppDocumentResponse } from '@consola/conversation/mcpApp';
import { memoryLog } from '@consola/logging/testing';
import type { MemoryLog } from '@consola/logging/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import WebSocket from 'ws';
import { gatewaySecrets, startGateway } from './compose.js';
import type { RunningGateway } from './compose.js';
import { loadConfig } from './config.js';
import type { GatewayConfig } from './config.js';
import { SOCKET_FRAME_MAX_BYTES } from './domain/limits.js';
import { GATEWAY_SECRET, startFakeApi } from './testing/fakeApi.js';
import type { FakeApi } from './testing/fakeApi.js';
import { SANDBOX_HEADER, SANDBOX_TOKEN, startFakeHost } from './testing/fakeHost.js';
import type { FakeHost } from './testing/fakeHost.js';
import { makePassKeys, signGrant, signPass } from './testing/passes.js';
import type { PassKeys } from './testing/passes.js';

// The gateway as `main.ts` starts it (`startGateway`), on port 0, between real servers: a
// stand-in for a session's host behind a locked sandbox (403 without its credential), and a
// stand-in for the API's gateway routes, which can stop and start again as a deploy does.

const SESSION = '0b6d2c1e-9d7a-4c55-8f3e-2a1b0c9d8e7f';
const OTHER = '7c1f0a52-3b8e-4d61-9a2f-5e4c3b2a1d0f';
/**
 * A session's address as the API makes it: its id and its tag, the HMAC of the id under a key
 * derived from the gateway's secret, made here with node:crypto as the API makes it.
 */
const addressOf = (sessionId: string, secret = GATEWAY_SECRET, under = 'sessions') => {
  const key = Buffer.from(
    hkdfSync('sha256', secret, Buffer.alloc(0), 'consola session gateway address v1', 32),
  );
  const tag = createHmac('sha256', key).update(sessionId).digest('hex').slice(0, 20);
  return `${sessionId}-${tag}.${under}.localhost`;
};
const ADDRESS = addressOf(SESSION);
/** The session's app origin, where its saved app documents are served: the same label. */
const APP_ADDRESS = addressOf(SESSION, GATEWAY_SECRET, 'apps');
/** The web app's origin, the one page that may frame an app document. */
const WEB_URL = 'http://localhost:5175';
/** How often the sockets' check runs here: fast, so a test sees it within a second. */
const CHECK_EVERY_MS = 100;

let keys: PassKeys;
let api: FakeApi;
let host: FakeHost;
let gateway: RunningGateway;
let config: GatewayConfig;
/** What the gateway logged, through the redaction and scrubbing it runs with. */
let memory: MemoryLog;
let opened: WebSocket[];

const start = async () => {
  config = loadConfig({
    GATEWAY_SECRET,
    API_URL: api.apiUrl,
    SESSION_GATEWAY_URL: 'http://{session}.sessions.localhost:3200',
    APP_DOCUMENTS_URL: 'http://{session}.apps.localhost:3200',
    WEB_URL,
    PASS_PUBLIC_KEY: JSON.stringify(keys.publicJwk),
    PORT: '0',
  });
  return startGateway(config, {
    log: memory.log,
    checkEveryMs: CHECK_EVERY_MS,
    settings: { appDocuments: { hostSuffix: '.apps.localhost', webOrigin: WEB_URL, burst: 6 } },
  });
};

beforeEach(async () => {
  keys = makePassKeys();
  api = await startFakeApi();
  host = await startFakeHost();
  api.routes.set(SESSION, {
    hostUrl: host.hostUrl,
    headers: { [SANDBOX_HEADER]: SANDBOX_TOKEN },
  });
  // As main.ts makes it: the gateway's own secrets, read as each line is written.
  memory = memoryLog({
    service: 'session-gateway',
    secrets: () => gatewaySecrets(config, gateway.gateway),
  });
  opened = [];
  gateway = await start();
});

afterEach(async () => {
  for (const socket of opened) socket.terminate();
  await gateway.close();
  await host.close();
  await api.stop();
  // Nothing the gateway said names its secret or the sandbox's credential.
  const said = memory.text();
  expect(said).not.toContain(GATEWAY_SECRET);
  expect(said).not.toContain(SANDBOX_TOKEN);
});

type Answer = { status: number; headers: IncomingHttpHeaders; body: string };

/** A request to the gateway as a browser sends it to `address`: its host name in `Host`. */
function ask(
  method: string,
  path: string,
  options: { address?: string; headers?: Record<string, string>; body?: string } = {},
): Promise<Answer> {
  return new Promise((resolve, reject) => {
    const outgoing = httpRequest(
      {
        host: '127.0.0.1',
        port: gateway.port,
        method,
        path,
        headers: { host: `${options.address ?? ADDRESS}:3200`, ...options.headers },
      },
      (incoming) => {
        let body = '';
        incoming.on('data', (chunk: Buffer) => {
          body += chunk.toString('utf8');
        });
        incoming.on('end', () =>
          resolve({ status: incoming.statusCode ?? 0, headers: incoming.headers, body }),
        );
      },
    );
    outgoing.on('error', reject);
    if (options.body !== undefined) outgoing.write(options.body);
    outgoing.end();
  });
}

const bearer = (pass: string) => ({ authorization: `Bearer ${pass}` });

/** A ticket for `pass`, through the gateway, as t3's client asks for one. */
async function ticketFor(pass: string): Promise<string> {
  const answer = await ask('POST', '/api/auth/websocket-ticket/rpc', { headers: bearer(pass) });
  expect(answer.status).toBe(200);
  return (JSON.parse(answer.body) as { ticket: string }).ticket;
}

/**
 * A socket to `address`'s `/ws` through the gateway, open (with its upgrade's answer's headers),
 * or the code it was closed with.
 */
function socketTo(
  path: string,
  address = ADDRESS,
  headers: Record<string, string> = {},
): Promise<
  { socket: WebSocket; headers: IncomingHttpHeaders } | { closed: number } | { refused: number }
> {
  return new Promise((resolve) => {
    const socket = new WebSocket(`ws://${address}:${gateway.port}${path}`, {
      headers,
      // Every session's address is this machine's, whatever its name resolves to here.
      lookup: (_name: string, options: { all?: boolean }, found: (...args: unknown[]) => void) =>
        options.all
          ? found(null, [{ address: '127.0.0.1', family: 4 }])
          : found(null, '127.0.0.1', 4),
    } as WebSocket.ClientOptions);
    opened.push(socket);
    let upgraded: IncomingHttpHeaders = {};
    socket.once('upgrade', (response) => {
      upgraded = response.headers;
    });
    socket.once('open', () => resolve({ socket, headers: upgraded }));
    socket.once('close', (code) => resolve({ closed: code }));
    socket.once('unexpected-response', (_request, response) => {
      resolve({ refused: response.statusCode ?? 0 });
      socket.terminate();
    });
    socket.on('error', () => undefined);
  });
}

/** The code a socket to `path` closes with, once it has opened or been refused. */
function closedWith(path: string, address = ADDRESS): Promise<number> {
  return new Promise((resolve) => {
    const socket = new WebSocket(`ws://${address}:${gateway.port}${path}`, {
      lookup: (_name: string, options: { all?: boolean }, found: (...args: unknown[]) => void) =>
        options.all
          ? found(null, [{ address: '127.0.0.1', family: 4 }])
          : found(null, '127.0.0.1', 4),
    } as WebSocket.ClientOptions);
    opened.push(socket);
    socket.once('close', (code) => resolve(code));
    socket.once('unexpected-response', (_request, response) => {
      resolve(response.statusCode ?? 0);
      socket.terminate();
    });
    socket.on('error', () => undefined);
  });
}

async function openSocket(pass: string): Promise<WebSocket> {
  const ticket = await ticketFor(pass);
  const opening = await socketTo(`/ws?wsTicket=${encodeURIComponent(ticket)}`);
  if (!('socket' in opening)) {
    throw new Error(`the socket did not open: ${JSON.stringify(opening)}`);
  }
  return opening.socket;
}

const nextMessage = (socket: WebSocket) =>
  new Promise<string>((resolve) => socket.once('message', (data) => resolve(data.toString())));

const closeOf = (socket: WebSocket) =>
  new Promise<{ code: number; reason: string }>((resolve) =>
    socket.once('close', (code, reason) => resolve({ code, reason: reason.toString() })),
  );

describe('a request', () => {
  it('for the descriptor goes through with no pass, with the sandbox’s credential added, and back without the hop’s or the provider’s headers', async () => {
    const answer = await ask('GET', '/.well-known/consola/environment', {
      headers: { cookie: 'consola=1', 'x-forwarded-for': '203.0.113.7' },
    });
    expect(answer.status).toBe(200);
    expect(JSON.parse(answer.body)).toMatchObject({ label: 'Consola host' });
    const heard = host.heard.at(-1);
    expect(heard?.headers[SANDBOX_HEADER]).toBe(SANDBOX_TOKEN);
    expect(heard?.headers.cookie).toBeUndefined();
    expect(heard?.headers['x-forwarded-for']).toBeUndefined();
    expect(heard?.headers['accept-encoding']).toBe('identity');
    expect(answer.headers.server).toBeUndefined();
    expect(answer.headers['x-hop']).toBeUndefined();
    expect(answer.headers['set-cookie']).toBeUndefined();
    expect(answer.headers['access-control-allow-origin']).toBe('*');
  });

  it('with a pass for its session reaches the host, the pass and the body as sent', async () => {
    const pass = await signPass(keys, { sessionId: SESSION });
    const answer = await ask('POST', '/echo', {
      headers: { ...bearer(pass), 'content-type': 'application/json' },
      body: '{"hello":"sprocket"}',
    });
    expect(answer.status).toBe(200);
    expect(JSON.parse(answer.body)).toEqual({ echoed: '{"hello":"sprocket"}' });
    expect(host.heard.at(-1)?.headers.authorization).toBe(`Bearer ${pass}`);
    expect(memory.text()).not.toContain(pass);
  });

  it('whose pass is missing, expired, another key’s, not a pass or another session’s never reaches the host, and reads as the host’s refusal', async () => {
    const now = Math.floor(Date.now() / 1000);
    const foreign = makePassKeys();
    const refusals: Array<[string, Record<string, string>, string]> = [
      ['none', {}, 'missing_credential'],
      ['no bearer', { authorization: 'Basic abc' }, 'missing_credential'],
      ['garbage', bearer('not-a-pass'), 'invalid_credential'],
      [
        'expired',
        bearer(
          await signPass(keys, { sessionId: SESSION, issuedAt: now - 400, lifetimeSeconds: 300 }),
        ),
        'invalid_credential',
      ],
      [
        'issued in the future',
        bearer(await signPass(keys, { sessionId: SESSION, issuedAt: now + 600 })),
        'invalid_credential',
      ],
      [
        'signed by another key',
        bearer(await signPass(foreign, { sessionId: SESSION })),
        'invalid_credential',
      ],
      [
        'another typ',
        bearer(await signPass(keys, { sessionId: SESSION, typ: 'JWT' })),
        'invalid_credential',
      ],
      ['another session', bearer(await signPass(keys, { sessionId: OTHER })), 'invalid_credential'],
    ];
    for (const [what, headers, reason] of refusals) {
      for (const [method, path] of [
        ['POST', '/api/auth/websocket-ticket/rpc'],
        ['POST', '/agent-run/follow-ups'],
        ['GET', '/mcp'],
      ] as const) {
        const answer = await ask(method, path, { headers });
        expect([what, path, answer.status]).toEqual([what, path, 401]);
        expect(answer.headers['access-control-allow-origin']).toBe('*');
        expect(JSON.parse(answer.body)).toEqual({
          _tag: 'EnvironmentAuthInvalidError',
          code: 'auth_invalid',
          reason,
          traceId: 'untraced',
        });
      }
    }
    expect(host.heard).toEqual([]);
    // Refused offline: the API was not even asked where the host is.
    expect(api.asked.routes).toEqual([]);
  });

  it('is a preflight answered by the gateway, never the host', async () => {
    const answer = await ask('OPTIONS', '/api/auth/websocket-ticket/rpc', {
      headers: {
        origin: 'http://localhost:5175',
        'access-control-request-method': 'POST',
        'access-control-request-headers': 'authorization',
      },
    });
    expect(answer.status).toBe(204);
    expect(answer.headers['access-control-allow-headers']).toContain('authorization');
    expect(answer.headers['access-control-allow-methods']).toContain('POST');
    expect(host.heard).toEqual([]);
  });

  it('to an address that is no session’s is 404, and asks nobody', async () => {
    for (const address of [
      'sessions.localhost',
      'a.b.sessions.localhost',
      'sprocket.test',
      // The session's own id, with no tag, or with a tag the API never made.
      `${SESSION}.sessions.localhost`,
      `${SESSION}-0123456789abcdef0123.sessions.localhost`,
      addressOf(SESSION, 'another-secret-sprocket-0123456789abcdef'),
      // Another session's tag on this one's id.
      `${SESSION}-${addressOf(OTHER).split('.')[0]?.slice(-20)}.sessions.localhost`,
    ]) {
      const answer = await ask('GET', '/.well-known/consola/environment', { address });
      expect([address, answer.status]).toEqual([address, 404]);
    }
    expect(api.asked.routes).toEqual([]);
    expect(host.heard).toEqual([]);
  });

  it('for a session the API does not know is 404, asked once while it is kept unknown', async () => {
    const unknown = addressOf(OTHER);
    expect(
      (await ask('GET', '/.well-known/consola/environment', { address: unknown })).status,
    ).toBe(404);
    expect(
      (await ask('GET', '/.well-known/consola/environment', { address: unknown })).status,
    ).toBe(404);
    expect(api.asked.routes).toEqual([OTHER]);
  });

  it('for a made-up address never spends a lookup, so a flood of them delays no one', async () => {
    const pass = await signPass(keys, { sessionId: SESSION });
    // A pass for the session itself opens nothing at an address the API never gave out.
    const forged = `${SESSION}-0123456789abcdef0123.sessions.localhost`;
    const refused = await ask('POST', '/api/auth/websocket-ticket/rpc', {
      address: forged,
      headers: bearer(pass),
    });
    expect(refused.status).toBe(404);
    // More made-up sessions than any lookup budget holds, each answered at once.
    const statuses = new Set<number>();
    for (let n = 0; n < 100; n += 1) {
      const address = `${String(n).padStart(8, '0')}-made-up-0123456789abcdef0123.sessions.localhost`;
      statuses.add((await ask('GET', '/.well-known/consola/environment', { address })).status);
    }
    expect(statuses).toEqual(new Set([404]));
    expect(api.asked.routes).toEqual([]);
    // The real session's chat starts as ever: its descriptor first, with no pass, then a ticket.
    expect((await ask('GET', '/.well-known/consola/environment')).status).toBe(200);
    await openSocket(pass);
    expect(api.asked.routes).toEqual([SESSION]);
  });

  it('for tickets is limited per person, apart from everyone else', async () => {
    const mine = await signPass(keys, { sessionId: SESSION, personId: 'person-loop' });
    const statuses: number[] = [];
    for (let n = 0; n < 8; n += 1) {
      statuses.push(
        (await ask('POST', '/api/auth/websocket-ticket/rpc', { headers: bearer(mine) })).status,
      );
    }
    expect(statuses.slice(0, 6)).toEqual([200, 200, 200, 200, 200, 200]);
    expect(statuses.slice(6)).toEqual([429, 429]);
    // Another person of the session still gets theirs, and opens a socket with it.
    const theirs = await signPass(keys, { sessionId: SESSION, personId: 'person-other' });
    await openSocket(theirs);
  });

  it('whose body is over the cap is 413, and never reaches the host', async () => {
    const pass = await signPass(keys, { sessionId: SESSION });
    const answer = await ask('POST', '/echo', {
      headers: bearer(pass),
      body: 'x'.repeat(1024 * 1024 + 1),
    });
    expect(answer.status).toBe(413);
    expect(host.heard).toEqual([]);
  });

  it('that the sandbox’s provider answers, or that redirects elsewhere, is the gateway’s 502, naming nothing of the provider', async () => {
    api.routes.set(SESSION, { hostUrl: host.hostUrl, headers: { [SANDBOX_HEADER]: 'wrong' } });
    const pass = await signPass(keys, { sessionId: SESSION });
    const locked = await ask('POST', '/api/auth/websocket-ticket/rpc', { headers: bearer(pass) });
    expect(locked.status).toBe(502);
    expect(locked.body).not.toContain('Sandbox');
    expect(locked.headers['x-e2b-sandbox']).toBeUndefined();

    api.routes.set(SESSION, {
      hostUrl: host.hostUrl,
      headers: { [SANDBOX_HEADER]: SANDBOX_TOKEN },
    });
    // The route was doubted, so the next request asks the API again and finds the right one.
    expect(
      (await ask('POST', '/api/auth/websocket-ticket/rpc', { headers: bearer(pass) })).status,
    ).toBe(200);
    const moved = await ask('GET', '/elsewhere', { headers: bearer(pass) });
    expect(moved.status).toBe(502);
    expect(moved.headers.location).toBeUndefined();
  });

  it('reaches the host while the API is down, with the route already held', async () => {
    expect((await ask('GET', '/.well-known/consola/environment')).status).toBe(200);
    await api.stop();
    const pass = await signPass(keys, { sessionId: SESSION });
    expect(
      (await ask('POST', '/api/auth/websocket-ticket/rpc', { headers: bearer(pass) })).status,
    ).toBe(200);
    await api.start();
  });
});

describe('a socket', () => {
  it('opens with a ticket the gateway saw issued, carries frames both ways, and the host sees the sandbox’s credential', async () => {
    const pass = await signPass(keys, { sessionId: SESSION });
    const socket = await openSocket(pass);
    const upgrade = host.heard.at(-1);
    expect(upgrade?.path).toMatch(/^\/ws\?wsTicket=/);
    expect(upgrade?.headers[SANDBOX_HEADER]).toBe(SANDBOX_TOKEN);
    expect(upgrade?.headers.authorization).toBeUndefined();
    const reply = nextMessage(socket);
    socket.send('hello host');
    expect(await reply).toBe('echo:hello host');
    expect(host.received).toEqual(['hello host']);
  });

  it('with no ticket, one never issued, one used, or a pass in its URL is closed 4401 and never reaches the host', async () => {
    const pass = await signPass(keys, { sessionId: SESSION });
    const ticket = await ticketFor(pass);
    await openSocket(pass);
    const heardBefore = host.heard.length;
    for (const path of [
      '/ws',
      '/ws?wsTicket=never-issued',
      `/ws?wsTicket=${ticket}&pass=${pass}`,
    ]) {
      expect([path, await closedWith(path)]).toEqual([path, 4401]);
    }
    // The ticket was taken by the socket that opened above: once.
    const used = await ticketFor(pass);
    await socketTo(`/ws?wsTicket=${used}`);
    expect(await closedWith(`/ws?wsTicket=${used}`)).toBe(4401);
    expect(host.heard.length).toBe(heardBefore + 2);
    expect(await socketTo('/elsewhere')).toEqual({ refused: 404 });
  });

  it('opened with another session’s ticket is closed 4401', async () => {
    const other = await startFakeHost();
    api.routes.set(OTHER, { hostUrl: other.hostUrl, headers: { [SANDBOX_HEADER]: SANDBOX_TOKEN } });
    const pass = await signPass(keys, { sessionId: OTHER });
    const answer = await ask('POST', '/api/auth/websocket-ticket/rpc', {
      address: addressOf(OTHER),
      headers: bearer(pass),
    });
    const { ticket } = JSON.parse(answer.body) as { ticket: string };
    expect(await closedWith(`/ws?wsTicket=${ticket}`)).toBe(4401);
    expect(other.heard.filter((each) => each.path.startsWith('/ws'))).toEqual([]);
    await other.close();
  });

  it('passes the host’s own close through, its 4401 included', async () => {
    const socket = await openSocket(await signPass(keys, { sessionId: SESSION }));
    const closing = closeOf(socket);
    socket.send('close-4401');
    expect(await closing).toEqual({ code: 4401, reason: 'The session pass has expired.' });
  });

  it('is closed within seconds once the API refuses it, and its person cannot open it again', async () => {
    const pass = await signPass(keys, { sessionId: SESSION, personId: 'person-7' });
    const socket = await openSocket(pass);
    const closing = closeOf(socket);
    api.keep = (check) => !(check.sessionId === SESSION && check.personId === 'person-7');
    expect(await closing).toEqual({ code: 4403, reason: 'This session is no longer open to you.' });
    expect(api.asked.checks.at(-1)).toEqual([{ sessionId: SESSION, personId: 'person-7' }]);
    await vi.waitFor(() => expect(host.sockets.size).toBe(0));
    // A pass they still hold opens nothing now, though the API would sign none.
    const again = await ask('POST', '/api/auth/websocket-ticket/rpc', { headers: bearer(pass) });
    expect(again.status).toBe(401);
    // Another person of the session is not refused.
    const others = await signPass(keys, { sessionId: SESSION, personId: 'person-8' });
    await openSocket(others);
  });

  it('stays open while the API is down, through its restart, and is closed once it refuses', async () => {
    const socket = await openSocket(await signPass(keys, { sessionId: SESSION }));
    await api.stop();
    const checksBefore = api.asked.checks.length;
    await new Promise((resolve) => setTimeout(resolve, CHECK_EVERY_MS * 5));
    expect(socket.readyState).toBe(WebSocket.OPEN);
    expect(memory.messages()).toContain(
      'the API did not answer the sockets check; every socket is kept',
    );
    const reply = nextMessage(socket);
    socket.send('still here');
    expect(await reply).toBe('echo:still here');

    await api.start();
    await vi.waitFor(() => expect(api.asked.checks.length).toBeGreaterThan(checksBefore));
    expect(socket.readyState).toBe(WebSocket.OPEN);
    const closing = closeOf(socket);
    api.keep = () => false;
    expect((await closing).code).toBe(4403);
  });

  it('closes on a frame over the cap, from either side, and relays none of it', async () => {
    const toHost = await openSocket(await signPass(keys, { sessionId: SESSION }));
    const closedUp = closeOf(toHost);
    toHost.send('x'.repeat(SOCKET_FRAME_MAX_BYTES + 1));
    // 1009 when the gateway's close frame arrives before the socket is cut, else 1006.
    expect([1006, 1009]).toContain((await closedUp).code);
    expect(host.received).toEqual([]);

    const fromHost = await openSocket(await signPass(keys, { sessionId: SESSION }));
    const closedDown = closeOf(fromHost);
    let got = 0;
    fromHost.on('message', () => {
      got += 1;
    });
    fromHost.send(`big:${SOCKET_FRAME_MAX_BYTES + 1}`);
    expect([1006, 1009]).toContain((await closedDown).code);
    expect(got).toBe(0);
    await vi.waitFor(() => expect(host.sockets.size).toBe(0));
  });

  it('is closed with 1001 when the gateway restarts, and opens again through the new one', async () => {
    const pass = await signPass(keys, { sessionId: SESSION });
    const socket = await openSocket(pass);
    const closing = closeOf(socket);
    const port = gateway.port;
    await gateway.close();
    expect((await closing).code).toBe(1001);
    await vi.waitFor(() => expect(host.sockets.size).toBe(0));

    config = loadConfig({
      GATEWAY_SECRET,
      API_URL: api.apiUrl,
      SESSION_GATEWAY_URL: 'http://{session}.sessions.localhost:3200',
      PASS_PUBLIC_KEY: JSON.stringify(keys.publicJwk),
      PORT: String(port),
    });
    gateway = await startGateway(config, { log: memory.log, checkEveryMs: CHECK_EVERY_MS });
    // As t3's client does: a new ticket for the pass it holds, then the socket.
    const again = await openSocket(pass);
    const reply = nextMessage(again);
    again.send('back');
    expect(await reply).toBe('echo:back');
  });
});

describe('the log', () => {
  /** The access lines logged, each a request's or an upgrade's. */
  const accessLines = () => memory.lines().filter((line) => line.msg === 'answered');
  /**
   * What an access line holds: every line's keys and its own, nothing else, so no path, query or
   * header could be in it, scrubbed or not. A span's ids join them when one is active.
   */
  const ACCESS_KEYS = [
    'level',
    'method',
    'ms',
    'msg',
    'requestId',
    'route',
    'service',
    'status',
    'time',
  ];
  const expectAccessKeysAlone = () => {
    for (const access of accessLines()) {
      const keys = Object.keys(access).filter((key) => key !== 'trace_id' && key !== 'span_id');
      expect(keys.sort()).toEqual(ACCESS_KEYS);
    }
  };

  it('names each request by its id, a caller’s plain one kept, never sent to the host, and logs one access line naming its origin’s kind alone', async () => {
    const answer = await ask('GET', '/.well-known/consola/environment?probe=1', {
      headers: { 'x-request-id': 'req-sprocket-1' },
    });
    expect(answer.status).toBe(200);
    expect(answer.headers['x-request-id']).toBe('req-sprocket-1');
    expect(host.heard.at(-1)?.headers['x-request-id']).toBeUndefined();
    expect(accessLines()).toEqual([
      expect.objectContaining({
        level: 'info',
        service: 'session-gateway',
        requestId: 'req-sprocket-1',
        method: 'GET',
        route: 'session',
        status: 200,
        ms: expect.any(Number),
      }),
    ]);
    expectAccessKeysAlone();
    // Never the host (which names the session), the path or the query.
    const line = JSON.stringify(accessLines());
    for (const part of [SESSION, 'localhost', '.well-known', 'probe']) {
      expect(line).not.toContain(part);
    }

    // A caller's id that is no plain token is replaced with one of the gateway's.
    const made = await ask('GET', '/.well-known/consola/environment', {
      headers: { 'x-request-id': 'not a token' },
    });
    expect(made.headers['x-request-id']).toMatch(/^[0-9a-f-]{36}$/);
    expect(accessLines().at(-1)).toMatchObject({ requestId: made.headers['x-request-id'] });
  });

  it('carries the request’s id on every line it logs: a host that does not answer, with its cause, then the 502', async () => {
    api.routes.set(SESSION, {
      hostUrl: 'http://127.0.0.1:1',
      headers: { [SANDBOX_HEADER]: SANDBOX_TOKEN },
    });
    const answer = await ask('GET', '/.well-known/consola/environment', {
      headers: { 'x-request-id': 'req-sprocket-2' },
    });
    expect(answer.status).toBe(502);
    expect(answer.headers['x-request-id']).toBe('req-sprocket-2');
    expect(memory.lines()).toEqual([
      expect.objectContaining({
        level: 'warn',
        msg: `session ${SESSION}: its host did not answer`,
        requestId: 'req-sprocket-2',
        sessionId: SESSION,
        err: expect.objectContaining({ type: 'TypeError', message: 'fetch failed' }),
      }),
      expect.objectContaining({ msg: 'answered', requestId: 'req-sprocket-2', status: 502 }),
    ]);
  });

  it('names a socket’s upgrade by its id in its 101, and logs its access line', async () => {
    const ticket = await ticketFor(await signPass(keys, { sessionId: SESSION }));
    const opening = await socketTo(`/ws?wsTicket=${encodeURIComponent(ticket)}`, ADDRESS, {
      'x-request-id': 'req-socket-1',
    });
    if (!('socket' in opening)) {
      throw new Error(`the socket did not open: ${JSON.stringify(opening)}`);
    }
    expect(opening.headers['x-request-id']).toBe('req-socket-1');
    expect(host.heard.at(-1)?.headers['x-request-id']).toBeUndefined();
    expect(accessLines().at(-1)).toMatchObject({
      requestId: 'req-socket-1',
      method: 'GET',
      route: 'session',
      status: 101,
    });
    // Its own keys alone, each value one of a few words: the path with its ticket is in none.
    expectAccessKeysAlone();
  });

  it('scrubs every field of the configuration whose name looks secret', () => {
    /** Fields whose names look secret and are not, each with its reason. */
    const NOT_SECRET = new Set([
      // The public half of the API's pass key: what checks a pass, never what signs one.
      'passPublicKey',
    ]);
    const secretLooking = (value: unknown, path = ''): Array<[string, unknown]> =>
      typeof value !== 'object' || value === null
        ? []
        : Object.entries(value).flatMap(([name, inner]): Array<[string, unknown]> => {
            const at = path === '' ? name : `${path}.${name}`;
            if (NOT_SECRET.has(at)) return [];
            if (/secret|key|token|password|credential/i.test(name)) return [[at, inner]];
            return secretLooking(inner, at);
          });
    const named = secretLooking(config);
    expect(named.length).toBeGreaterThan(0);
    for (const [at, value] of named) {
      expect([at, gatewaySecrets(config)]).toEqual([at, expect.arrayContaining([value])]);
    }
  });

  it('scrubs the sandbox’s credential once the gateway holds its route', async () => {
    expect(gatewaySecrets(config, gateway.gateway)).toEqual([GATEWAY_SECRET]);
    expect((await ask('GET', '/.well-known/consola/environment')).status).toBe(200);
    expect(gatewaySecrets(config, gateway.gateway)).toEqual([GATEWAY_SECRET, SANDBOX_TOKEN]);
  });
});

describe("an ended session's saved app document", () => {
  const ATTACHMENT = 'mcp-app-sprocket-1';
  const HTML =
    '<!doctype html><meta http-equiv="Content-Security-Policy" content="default-src \'none\'"><p>The sprocket catalog</p>';
  const CSP = { connectDomains: ['https://catalog-portal.sprocket.example'] };
  const keep = (text = HTML) =>
    api.documents.set(
      SESSION,
      new Map([
        [
          ATTACHMENT,
          {
            attachmentId: ATTACHMENT,
            sha256: createHash('sha256').update(HTML, 'utf8').digest('hex'),
            bytes: Buffer.byteLength(HTML, 'utf8'),
            csp: CSP,
            text,
          },
        ],
      ]),
    );
  const grantFor = (over: Partial<Parameters<typeof signGrant>[1]> = {}) =>
    signGrant(keys, { sessionId: SESSION, attachmentId: ATTACHMENT, ...over });
  /** The document's address with `grant`, as a page's frame asks for it, at the app origin. */
  const load = async (grant: string, options: Parameters<typeof ask>[2] = {}, path = ATTACHMENT) =>
    ask('GET', `/${encodeURIComponent(path)}?grant=${encodeURIComponent(grant)}`, {
      address: APP_ADDRESS,
      ...options,
    });

  it("is served on the session's app origin as every server of saved documents answers it, the tool's policy with it", async () => {
    keep();
    const grant = await grantFor({ personId: 'person-3' });
    const answer = await load(grant);
    expect(answer.status).toBe(200);
    const expected = mcpAppDocumentResponse({ html: HTML, csp: CSP, frameAncestors: [WEB_URL] });
    expect(answer.body).toBe(expected.body);
    for (const [name, value] of Object.entries(expected.headers)) {
      expect([name, answer.headers[name.toLowerCase()]]).toEqual([name, value]);
    }
    const policy = String(answer.headers['content-security-policy']);
    expect(policy).toContain('sandbox allow-scripts allow-forms');
    expect(policy).toContain('connect-src https://catalog-portal.sprocket.example');
    expect(policy).toContain("form-action 'none'");
    expect(policy).toContain(`frame-ancestors ${WEB_URL}`);
    expect(answer.headers['cache-control']).toBe('no-store');
    // No page of another origin may read it, and nothing of the gateway's own rides along.
    expect(answer.headers['access-control-allow-origin']).toBeUndefined();
    expect(answer.headers['set-cookie']).toBeUndefined();
    // Asked of the API for the grant's person, and never of the sandbox.
    expect(api.asked.documents).toEqual([
      { sessionId: SESSION, attachmentId: ATTACHMENT, personId: 'person-3' },
    ]);
    expect(host.heard).toEqual([]);
    // Its access line names the kind of origin alone: no grant, document or person.
    expect(memory.lines().at(-1)).toMatchObject({ msg: 'answered', route: 'app', status: 200 });
    for (const part of [grant, ATTACHMENT, 'person-3']) expect(memory.text()).not.toContain(part);
  });

  it('carries the policy the API keeps, never one the request names', async () => {
    keep();
    const grant = await grantFor();
    const answer = await ask(
      'GET',
      `/${ATTACHMENT}?grant=${encodeURIComponent(grant)}&csp=${encodeURIComponent('connect-src *')}`,
      {
        address: APP_ADDRESS,
        headers: { 'content-security-policy': 'connect-src *; frame-ancestors *' },
      },
    );
    expect(answer.status).toBe(200);
    expect(answer.headers['content-security-policy']).toBe(
      mcpAppDocumentResponse({ html: HTML, csp: CSP, frameAncestors: [WEB_URL] }).headers[
        'Content-Security-Policy'
      ],
    );
  });

  it('is refused with no valid grant for this very document, and the API is never asked', async () => {
    keep();
    const now = Math.floor(Date.now() / 1000);
    for (const grant of [
      '',
      'not-a-grant',
      await signPass(keys, { sessionId: SESSION }),
      await signGrant(makePassKeys(), { sessionId: SESSION, attachmentId: ATTACHMENT }),
      await grantFor({ typ: 'JWT' }),
      await grantFor({ sessionId: OTHER }),
      await grantFor({ attachmentId: 'mcp-app-sprocket-2' }),
      await grantFor({ issuedAt: now - 120, lifetimeSeconds: 60 }),
      await grantFor({ issuedAt: now + 600 }),
    ]) {
      const answer = await load(grant);
      expect([grant.slice(0, 16), answer.status]).toEqual([grant.slice(0, 16), 401]);
      expect(answer.headers['content-type']).toBe('text/plain; charset=utf-8');
      expect(answer.headers['cache-control']).toBe('no-store');
    }
    expect(api.asked.documents).toEqual([]);
  });

  it('is found at no other address, path or method, and reaches nothing of the host', async () => {
    keep();
    const grant = await grantFor();
    // An app origin whose tag the API never made, and another session's app origin.
    const forged = `${SESSION}-0000000000000000000a.apps.localhost`;
    expect((await load(grant, { address: forged })).status).toBe(404);
    expect((await load(grant, { address: addressOf(OTHER, GATEWAY_SECRET, 'apps') })).status).toBe(
      401,
    );
    // A path that names no document, the host's own paths among them.
    for (const path of ['/', `/${ATTACHMENT}/x`, '/.well-known/consola/environment']) {
      const answer = await ask('GET', `${path}?grant=${encodeURIComponent(grant)}`, {
        address: APP_ADDRESS,
      });
      expect([path, answer.status]).toEqual([path, 404]);
    }
    const posted = await ask('POST', `/${ATTACHMENT}?grant=${encodeURIComponent(grant)}`, {
      address: APP_ADDRESS,
      body: '{}',
    });
    expect(posted.status).toBe(405);
    expect(posted.headers.allow).toBe('GET');
    // A socket at the app origin is no session's.
    expect(await closedWith('/ws?wsTicket=x', APP_ADDRESS)).toBe(404);
    // And the session's own address serves no document: it is the host's, behind a pass.
    expect((await load(grant, { address: ADDRESS })).status).toBe(401);
    expect(api.asked.documents).toEqual([]);
    expect(host.heard).toEqual([]);
  });

  it('is 404 once the API says its person no longer sees the session, or keeps no such document', async () => {
    keep();
    api.sees = ({ personId }) => personId !== 'person-9';
    expect((await load(await grantFor({ personId: 'person-9' }))).status).toBe(404);
    api.documents.clear();
    expect((await load(await grantFor())).status).toBe(404);
  });

  it('is never served when the API answers with bytes that are not its entry’s, or not at all', async () => {
    keep('<!doctype html><p>The sprocket catalog, changed</p>');
    const broken = await load(await grantFor());
    expect(broken.status).toBe(502);
    expect(broken.body).not.toContain('catalog');
    expect(memory.messages().join('\n')).toContain(
      `session ${SESSION}: an app document was refused`,
    );
    expect(memory.text()).not.toContain('catalog');
    await api.stop();
    const away = await load(await grantFor());
    expect(away.status).toBe(503);
    expect(away.headers['retry-after']).toBe('2');
  });

  it('is limited per person, across sessions', async () => {
    keep();
    const statuses: number[] = [];
    for (let i = 0; i < 8; i += 1) {
      statuses.push((await load(await grantFor({ personId: 'person-4' }))).status);
    }
    expect(statuses.slice(0, 6)).toEqual([200, 200, 200, 200, 200, 200]);
    expect(statuses.slice(6)).toContain(429);
    // Another person is not held up by them.
    expect((await load(await grantFor({ personId: 'person-5' }))).status).toBe(200);
  });

  it('is served to the person who watched the session end, whose socket the end closed', async () => {
    keep();
    const socket = await openSocket(
      await signPass(keys, { sessionId: SESSION, personId: 'person-7' }),
    );
    const closing = closeOf(socket);
    // The session ended: the sockets' check keeps none of its sockets, whoever holds them.
    api.keep = (check) => check.sessionId !== SESSION;
    expect((await closing).code).toBe(4403);
    const answer = await load(await grantFor({ personId: 'person-7' }));
    expect(answer.status).toBe(200);
    expect(answer.body).toBe(
      mcpAppDocumentResponse({ html: HTML, csp: CSP, frameAncestors: [WEB_URL] }).body,
    );
    // Whether they still see it is the API's to say, live, for each document.
    expect(api.asked.documents).toEqual([
      { sessionId: SESSION, attachmentId: ATTACHMENT, personId: 'person-7' },
    ]);
    api.sees = ({ personId }) => personId !== 'person-7';
    expect((await load(await grantFor({ personId: 'person-7' }))).status).toBe(404);
  });
});

describe('healthz', () => {
  it('answers 200 on non-gateway hosts (pod IP, loopback, IPv6, service DNS) with no API calls or logs', async () => {
    for (const hostHeader of [
      '10.0.1.5:3200',
      '10.0.1.5',
      '127.0.0.1:3200',
      'localhost:3200',
      '[::1]:3200',
      '[::1]',
      'session-gateway.default.svc.cluster.local:3200',
    ]) {
      const answer = await ask('GET', '/healthz', { headers: { host: hostHeader } });
      expect([hostHeader, answer.status]).toEqual([hostHeader, 200]);
      expect(answer.headers['content-type']).toBe('application/json');
      expect(answer.headers['cache-control']).toBe('no-store');
      expect(answer.headers['access-control-allow-origin']).toBeUndefined();
      expect(JSON.parse(answer.body)).toEqual({ ok: true });
    }
    // A health probe logs nothing, not even its access line.
    expect(memory.lines()).toEqual([]);
    expect((await ask('GET', '/healthz', { headers: { host: '[::::]:3200' } })).status).toBe(400);
    expect(api.asked.routes).toEqual([]);
    expect(api.asked.checks).toEqual([]);
    expect(api.asked.documents).toEqual([]);
    expect(api.asked.links).toEqual([]);
    expect(host.heard).toEqual([]);
  });

  it('returns 404 for non-GET methods and WebSocket upgrades on /healthz', async () => {
    for (const method of ['POST', 'HEAD', 'OPTIONS']) {
      const answer = await ask(method, '/healthz', { headers: { host: '127.0.0.1:3200' } });
      expect([method, answer.status]).toEqual([method, 404]);
    }
    expect(await closedWith('/healthz', '127.0.0.1')).toBe(404);
    expect(await closedWith('/healthz', 'localhost')).toBe(404);
    const podIpUpgrade = await new Promise<number>((resolve) => {
      const socket = new WebSocket(`ws://127.0.0.1:${gateway.port}/healthz`, {
        headers: { host: '10.0.1.5:3200' },
      });
      opened.push(socket);
      socket.once('close', (code) => resolve(code));
      socket.once('unexpected-response', (_request, response) => {
        resolve(response.statusCode ?? 0);
        socket.terminate();
      });
      socket.on('error', () => undefined);
    });
    expect(podIpUpgrade).toBe(404);
    expect(api.asked.routes).toEqual([]);
    expect(host.heard).toEqual([]);
  });

  it('never intercepts /healthz on a session or app-document host', async () => {
    // Valid session host requires a pass; with one it forwards to the session host.
    const unauthenticated = await ask('GET', '/healthz', { address: ADDRESS });
    expect(unauthenticated.status).toBe(401);
    expect(host.heard).toEqual([]);

    const pass = await signPass(keys, { sessionId: SESSION });
    const forwarded = await ask('GET', '/healthz', { address: ADDRESS, headers: bearer(pass) });
    expect(forwarded.status).toBe(404);
    expect(host.heard.at(-1)).toMatchObject({ method: 'GET', path: '/healthz' });

    // Invalid session hosts under the sessions suffix stay 404 (not 200).
    for (const address of [
      'bad.sessions.localhost',
      `${SESSION}-0123456789abcdef0123.sessions.localhost`,
      'sessions.localhost',
    ]) {
      expect([address, (await ask('GET', '/healthz', { address })).status]).toEqual([address, 404]);
    }

    // Valid app-document host requires a grant (401 without one, 404 with a grant for an unknown doc).
    expect((await ask('GET', '/healthz', { address: APP_ADDRESS })).status).toBe(401);
    const healthGrant = await signGrant(keys, { sessionId: SESSION, attachmentId: 'healthz' });
    expect(
      (
        await ask('GET', `/healthz?grant=${encodeURIComponent(healthGrant)}`, {
          address: APP_ADDRESS,
        })
      ).status,
    ).toBe(404);

    // Invalid app-document hosts under the apps suffix stay 404 (not 200).
    for (const address of [
      'bad.apps.localhost',
      `${SESSION}-0000000000000000000a.apps.localhost`,
      'apps.localhost',
    ]) {
      expect([address, (await ask('GET', '/healthz', { address })).status]).toEqual([address, 404]);
    }
  });
});
