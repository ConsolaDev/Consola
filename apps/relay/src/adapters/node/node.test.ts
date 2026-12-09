import { timingSafeEqual } from 'node:crypto';
import { subscribe, unsubscribe } from 'node:diagnostics_channel';
import { connect, createServer } from 'node:net';
import type { Server as NetServer } from 'node:net';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { memoryLog } from '@consola/logging/testing';
import type { MemoryLog } from '@consola/logging/testing';
import type { Holder, UpstreamTarget } from '../../application/ports.js';
import type { ProbeAnswer } from '../../application/probe.js';
import { CannotListen, addressOf } from '../../domain/doors.js';
import { bearerCheck, runTokenCheck, sha256 } from './hasher.js';
import { HEALTH_PATH, withHealth } from './health.js';
import { runRoute } from '../mcp/runServer.js';
import { OAUTH_PATHS, createInternalDoor, internalRoute } from './internalDoor.js';
import type { OAuthCases } from './internalDoor.js';
import { readCapped, serveRelay } from './server.js';
import type { Handler } from './server.js';

vi.mock('node:crypto', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:crypto')>();
  return { ...actual, timingSafeEqual: vi.fn(actual.timingSafeEqual) };
});

/**
 * The listeners, the health check, the internal door and the hash, on loopback: no test reaches
 * the network.
 */

const SECRET = 'sprocket-relay-secret-0123456789abcdefghij';
const KEY = 'Bearer sk-sprocket-0123456789';
const TOOLS: ProbeAnswer = {
  kind: 'tools',
  tools: [{ name: 'list_issues', inputSchema: { type: 'object' }, readOnly: true }],
  toolsHash: 'a'.repeat(64),
};

const closers: Array<() => Promise<void>> = [];
afterEach(async () => {
  await Promise.all(closers.splice(0).map((close) => close()));
  vi.mocked(timingSafeEqual).mockClear();
});

describe('the hasher', () => {
  it('hashes a text as SHA-256, in hex', () => {
    expect(sha256('')).toBe('e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855');
    expect(sha256('✓')).toMatch(/^[0-9a-f]{64}$/);
  });

  it('compares the secret as two SHA-256 digests, in constant time', () => {
    const check = bearerCheck(SECRET);
    expect(check(`Bearer ${SECRET}`)).toBe(true);
    for (const wrong of [null, '', SECRET, `Bearer ${SECRET}x`, `Bearer ${SECRET.slice(1)}`, 'x']) {
      expect(check(wrong)).toBe(false);
    }
    const compared = vi.mocked(timingSafeEqual).mock.calls;
    expect(compared).toHaveLength(7);
    for (const [given, expected] of compared) {
      expect([given.byteLength, expected.byteLength]).toEqual([32, 32]);
    }
  });
});

/**
 * The test vector the API's own test holds too (`apps/cloud-api/src/company/adapters/relay/
 * relayTokens.test.ts`): with this secret and these 32 bytes, the API's token is this, so the
 * relay takes what the API makes.
 */
const VECTOR = {
  secret: SECRET,
  random: Uint8Array.from({ length: 32 }, (_, index) => index),
  token: 'AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh_eGcYa4bQmzdsRs1gfGNLb',
};

describe('the run token check', () => {
  it('takes a token the API made with the relay’s secret, and no other', () => {
    const check = runTokenCheck(VECTOR.secret);
    expect(Buffer.from(VECTOR.token, 'base64url').subarray(0, 32)).toEqual(
      Buffer.from(VECTOR.random),
    );
    expect(check(VECTOR.token)).toBe(true);
    expect(runTokenCheck(`${VECTOR.secret}x`)(VECTOR.token)).toBe(false);
    const flipped = `${VECTOR.token.slice(0, 63)}${VECTOR.token.endsWith('A') ? 'B' : 'A'}`;
    expect(check(flipped)).toBe(false);
    for (const wrong of [
      '',
      VECTOR.token.slice(1),
      `${VECTOR.token}A`,
      `${VECTOR.token.slice(1)}=`,
    ]) {
      expect(check(wrong)).toBe(false);
    }
    // The tags are compared in constant time, two 16-byte values.
    vi.mocked(timingSafeEqual).mockClear();
    check(flipped);
    const compared = vi.mocked(timingSafeEqual).mock.calls;
    expect(compared.map(([given, expected]) => [given.byteLength, expected.byteLength])).toEqual([
      [16, 16],
    ]);
  });
});

/** The internal door over a fake probe that records what it was asked. */
function internalDoor(
  answer: (target: UpstreamTarget, signal: AbortSignal) => Promise<ProbeAnswer>,
) {
  const asked: Array<{ target: UpstreamTarget; signal: AbortSignal }> = [];
  // The logger scrubs what the door holds, as the relay's does (`relaySecrets`).
  const holder: Holder = { held: () => [] };
  const logged = memoryLog({ service: 'relay', secrets: () => holder.held() });
  const door = createInternalDoor({
    secret: SECRET,
    probe: (target, signal) => {
      asked.push({ target, signal });
      return answer(target, signal);
    },
    log: logged.log,
    deadlineMs: 200,
  });
  holder.held = door.held;
  return { handle: door.handle, held: door.held, asked, logged };
}

const probeRequest = (
  init: { path?: string; method?: string; headers?: Record<string, string>; body?: string } = {},
) =>
  new Request(`http://relay.internal${init.path ?? '/internal/probe'}`, {
    method: init.method ?? 'POST',
    headers: {
      authorization: `Bearer ${SECRET}`,
      'content-type': 'application/json',
      ...init.headers,
    },
    body:
      (init.method ?? 'POST') === 'GET'
        ? undefined
        : (init.body ??
          JSON.stringify({
            url: 'https://mcp.sprocket.example/mcp',
            headers: { authorization: KEY },
          })),
  });

describe('the internal door', () => {
  it('probes with the relay’s secret, and refuses without it', async () => {
    const door = internalDoor(async () => TOOLS);
    for (const authorization of ['', 'Bearer wrong', SECRET, `Bearer Bearer ${SECRET}`]) {
      const refused = await door.handle(probeRequest({ headers: { authorization } }));
      expect(refused.status).toBe(401);
      expect(refused.headers.get('cache-control')).toBe('no-store');
    }
    expect(door.asked).toEqual([]);

    const answer = await door.handle(probeRequest());
    expect(answer.status).toBe(200);
    expect(answer.headers.get('content-type')).toBe('application/json');
    expect(answer.headers.get('cache-control')).toBe('no-store');
    expect(await answer.json()).toEqual(TOOLS);
    expect(door.asked.map((each) => each.target)).toEqual([
      { url: 'https://mcp.sprocket.example/mcp', headers: { authorization: KEY } },
    ]);
  });

  it('bounds the whole probe, so it answers while the API still listens', async () => {
    const door = internalDoor(
      (_target, signal) =>
        new Promise((done) =>
          signal.addEventListener('abort', () =>
            done({ kind: 'unreachable', message: 'The server did not answer in time.' }),
          ),
        ),
    );
    const started = Date.now();
    const answer = await door.handle(probeRequest());
    expect(Date.now() - started).toBeLessThan(5000);
    expect(await answer.json()).toEqual({
      kind: 'unreachable',
      message: 'The server did not answer in time.',
    });
    expect(door.asked[0]?.signal.aborted).toBe(true);
  });

  it('takes exactly { url, headers }, of a credential’s headers', async () => {
    const door = internalDoor(async () => TOOLS);
    for (const body of [
      'not json',
      '[]',
      JSON.stringify({ url: 'https://x.example/mcp' }),
      JSON.stringify({ url: 'https://x.example/mcp', headers: {}, more: true }),
      JSON.stringify({ url: 7, headers: {} }),
      JSON.stringify({ url: `https://x.example/${'p'.repeat(2048)}`, headers: {} }),
      JSON.stringify({ url: 'https://x.example/mcp', headers: { authorization: 7 } }),
      JSON.stringify({ url: 'https://x.example/mcp', headers: { host: 'elsewhere.example' } }),
      JSON.stringify({ url: 'https://x.example/mcp', headers: { authorization: 'a\r\nb' } }),
    ]) {
      const answer = await door.handle(probeRequest({ body }));
      expect([body.slice(0, 40), answer.status]).toEqual([body.slice(0, 40), 400]);
      expect(await answer.json()).toEqual({ error: 'invalid_request' });
    }
    expect(door.asked).toEqual([]);
  });

  it('answers only POST /internal/probe, with JSON', async () => {
    const door = internalDoor(async () => TOOLS);
    expect((await door.handle(probeRequest({ path: '/mcp/linear' }))).status).toBe(404);
    expect((await door.handle(probeRequest({ path: '/internal/probe/x' }))).status).toBe(404);
    expect((await door.handle(probeRequest({ method: 'GET' }))).status).toBe(405);
    const text = await door.handle(probeRequest({ headers: { 'content-type': 'text/plain' } }));
    expect(text.status).toBe(415);
    expect(door.asked).toEqual([]);
  });

  it('answers 500 for a probe that failed in the relay, quoting nothing, and logs its cause scrubbed', async () => {
    const door = internalDoor(async () => {
      throw new TypeError(`Cannot read ${KEY}`);
    });
    const answer = await door.handle(probeRequest());
    expect(answer.status).toBe(500);
    const text = await answer.text();
    expect(text).not.toContain('sk-sprocket');
    expect(door.logged.text()).not.toContain('sk-sprocket');
    expect(door.logged.lines()).toMatchObject([
      {
        level: 'error',
        msg: 'the internal door’s probe failed in the relay',
        err: { type: 'TypeError', message: 'Cannot read [redacted]' },
      },
    ]);
    // Held while the probe was answered, and let go after.
    expect(door.held()).toEqual([]);
  });

  it('logs an MCP server’s failure whole, with the connection’s key and a URL’s token scrubbed', async () => {
    const door = internalDoor(async () => {
      throw new Error(
        'https://mcp.sprocket.example/mcp?token=sprocket-url-token refused key sk-sprocket-0123456789',
        { cause: new Error(`the server said: ${KEY} is not valid`) },
      );
    });
    expect((await door.handle(probeRequest())).status).toBe(500);
    expect(door.logged.lines()).toMatchObject([
      {
        level: 'error',
        msg: 'the internal door’s probe failed in the relay',
        err: {
          type: 'Error',
          message: 'https://mcp.sprocket.example/mcp?[redacted] refused key [redacted]',
          cause: { message: 'the server said: [redacted] is not valid' },
        },
      },
    ]);
    expect(door.logged.text()).not.toMatch(/sk-sprocket|sprocket-url-token/);
  });
});

/** The internal door with sign-in cases that record what they were asked, and answer `answer`. */
function signInDoor(
  answer: (route: string, input: unknown, signal: AbortSignal) => Promise<unknown>,
) {
  const asked: Array<{ route: string; input: unknown }> = [];
  const logged = memoryLog();
  const recorded =
    (route: keyof typeof OAUTH_PATHS) =>
    (input: unknown, signal: AbortSignal): Promise<never> => {
      asked.push({ route, input });
      return answer(route, input, signal) as Promise<never>;
    };
  const oauth: OAuthCases = {
    discover: recorded('discover'),
    options: recorded('options'),
    register: recorded('register'),
    exchange: recorded('exchange'),
    refresh: recorded('refresh'),
    clientCredentials: recorded('clientCredentials'),
    revoke: recorded('revoke'),
  };
  const door = createInternalDoor({
    secret: SECRET,
    probe: async () => TOOLS,
    oauth,
    log: logged.log,
    oauthDeadlineMs: 200,
  });
  return { handle: door.handle, asked, logged };
}

const REFRESH_BODY = {
  tokenEndpoint: 'https://auth.sprocket.example/token',
  clientId: 'client-sprocket',
  clientSecret: null,
  authMethod: 'none',
  refreshToken: 'rt-sprocket-1',
  resource: 'https://mcp.sprocket.example/mcp',
};

describe('the internal door’s sign-in routes', () => {
  it('take the relay’s secret, then exactly their bodies, and answer the use case', async () => {
    const door = signInDoor(async () => ({
      kind: 'tokens',
      accessToken: 'at',
      refreshToken: null,
      expiresIn: 60,
    }));
    const refused = await door.handle(
      probeRequest({
        path: OAUTH_PATHS.refresh,
        headers: { authorization: 'Bearer wrong' },
        body: JSON.stringify(REFRESH_BODY),
      }),
    );
    expect(refused.status).toBe(401);
    for (const body of [
      JSON.stringify({ ...REFRESH_BODY, extra: true }),
      JSON.stringify({ ...REFRESH_BODY, refreshToken: 'a\nb' }),
      JSON.stringify({ ...REFRESH_BODY, authMethod: 'private_key_jwt' }),
      'nope',
    ]) {
      const answer = await door.handle(probeRequest({ path: OAUTH_PATHS.refresh, body }));
      expect(answer.status).toBe(400);
    }
    expect(door.asked).toEqual([]);
    const answer = await door.handle(
      probeRequest({ path: OAUTH_PATHS.refresh, body: JSON.stringify(REFRESH_BODY) }),
    );
    expect(answer.status).toBe(200);
    expect(answer.headers.get('cache-control')).toBe('no-store');
    expect(await answer.json()).toEqual({
      kind: 'tokens',
      accessToken: 'at',
      refreshToken: null,
      expiresIn: 60,
    });
    expect(door.asked).toEqual([{ route: 'refresh', input: REFRESH_BODY }]);
  });

  it('serve each route at its path, and none without the sign-in’s cases', async () => {
    const door = signInDoor(async (route) => ({ route }));
    const answer = await door.handle(
      probeRequest({
        path: OAUTH_PATHS.discover,
        body: JSON.stringify({ url: 'https://mcp.sprocket.example/mcp' }),
      }),
    );
    expect(await answer.json()).toEqual({ route: 'discover' });
    expect((await door.handle(probeRequest({ path: '/internal/oauth/other' }))).status).toBe(404);
    expect(
      (await door.handle(probeRequest({ path: OAUTH_PATHS.discover, method: 'GET' }))).status,
    ).toBe(405);
    const without = createInternalDoor({
      secret: SECRET,
      probe: async () => TOOLS,
      log: memoryLog().log,
    });
    expect(
      (
        await without.handle(
          probeRequest({
            path: OAUTH_PATHS.discover,
            body: JSON.stringify({ url: 'https://a.example' }),
          }),
        )
      ).status,
    ).toBe(404);
  });

  it('bound each ask, and answer 500 for one that failed, naming the route and the error’s kind alone', async () => {
    const slow = signInDoor(
      (_route, _input, signal) =>
        new Promise((done) =>
          signal.addEventListener('abort', () => done({ kind: 'unavailable' })),
        ),
    );
    const started = Date.now();
    const bounded = await slow.handle(
      probeRequest({ path: OAUTH_PATHS.refresh, body: JSON.stringify(REFRESH_BODY) }),
    );
    expect(Date.now() - started).toBeLessThan(5000);
    expect(await bounded.json()).toEqual({ kind: 'unavailable' });

    const failing = signInDoor(async () => {
      throw new TypeError('the token rt-sprocket-1 was bad');
    });
    const answer = await failing.handle(
      probeRequest({ path: OAUTH_PATHS.refresh, body: JSON.stringify(REFRESH_BODY) }),
    );
    expect(answer.status).toBe(500);
    expect(await answer.text()).not.toContain('rt-sprocket');
    expect(failing.logged.messages()).toEqual(['the internal door’s refresh failed in the relay']);
    expect(failing.logged.lines()[0]).toMatchObject({ kind: 'TypeError' });
    expect(failing.logged.text()).not.toContain('rt-sprocket');
  });
});

describe('the health check', () => {
  /** A door behind the health check, which records what reached it. */
  function behind(stopping: () => boolean = () => false) {
    const reached: string[] = [];
    const handle = withHealth(async (request) => {
      reached.push(new URL(request.url).pathname);
      return new Response('the door');
    }, stopping);
    return { handle, reached };
  }
  const health = (method = 'GET') => new Request(`http://relay.invalid${HEALTH_PATH}`, { method });

  it('answers GET itself, with no token, and the door never sees it', async () => {
    const { handle, reached } = behind();
    const ok = await handle(health());
    expect(ok.status).toBe(200);
    expect(ok.headers.get('content-type')).toBe('application/json');
    expect(ok.headers.get('cache-control')).toBe('no-store');
    expect(await ok.json()).toEqual({ ok: true });
    expect(reached).toEqual([]);
  });

  it('answers 503 once the relay is stopping', async () => {
    let stopping = false;
    const { handle, reached } = behind(() => stopping);
    expect((await handle(health())).status).toBe(200);
    stopping = true;
    const answer = await handle(health());
    expect(answer.status).toBe(503);
    expect(answer.headers.get('content-type')).toBe('application/json');
    expect(answer.headers.get('cache-control')).toBe('no-store');
    expect(await answer.json()).toEqual({ ok: false });
    expect(reached).toEqual([]);
  });

  it('refuses any other method, its body unread, and says which it takes', async () => {
    const { handle, reached } = behind();
    for (const method of ['HEAD', 'POST', 'PUT', 'DELETE']) {
      const refused = await handle(health(method));
      expect([method, refused.status]).toEqual([method, 405]);
      expect(refused.headers.get('allow')).toBe('GET');
      expect(refused.headers.get('cache-control')).toBe('no-store');
      expect(await refused.json()).toEqual({ error: 'method_not_allowed' });
    }
    let pulled = false;
    const posted = await handle(
      new Request(`http://relay.invalid${HEALTH_PATH}`, {
        method: 'POST',
        body: new ReadableStream<Uint8Array>(
          {
            pull(controller) {
              pulled = true;
              controller.enqueue(new TextEncoder().encode('{}'));
              controller.close();
            },
          },
          { highWaterMark: 0 },
        ),
        duplex: 'half',
      } as RequestInit),
    );
    expect(posted.status).toBe(405);
    expect(pulled).toBe(false);
    expect(reached).toEqual([]);
  });

  it('hands every other path to the door, even as the relay stops', async () => {
    const { handle, reached } = behind(() => true);
    for (const path of ['/', '/healthz/more', '/mcp/linear', '/internal/probe']) {
      const answer = await handle(new Request(`http://relay.invalid${path}`));
      expect(await answer.text()).toBe('the door');
    }
    expect(reached).toEqual(['/', '/healthz/more', '/mcp/linear', '/internal/probe']);
  });
});

/** Both listeners on loopback, port 0, with the handlers given. */
async function listening(run: Handler, internal: Handler, maxBytes = 1024) {
  const logged = memoryLog();
  const served = await serveRelay({
    run: { host: '127.0.0.1', port: 0, handle: run, maxBytes, route: runRoute },
    internal: { host: '127.0.0.1', port: 0, handle: internal, maxBytes, route: internalRoute },
    log: logged.log,
  });
  closers.push(() => served.close());
  return { ...served, logged };
}

/**
 * An access line's keys, but a span's ids, which join when one is active: every line's and its
 * own, nothing else, so no path, query or header could be in it, scrubbed or not.
 */
const accessKeysOf = (line: Record<string, unknown>) =>
  Object.keys(line)
    .filter((key) => key !== 'trace_id' && key !== 'span_id')
    .sort();
const ANSWERED_KEYS = [
  'door',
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

/** The lines logged once `count` access lines are in: a door logs one after its answer has gone. */
async function accessLines(logged: MemoryLog, count: number) {
  const access = () => logged.lines().filter((line) => line.msg === 'answered a request');
  for (let tries = 0; tries < 200 && access().length < count; tries += 1) {
    await new Promise((settled) => setTimeout(settled, 5));
  }
  return logged.lines();
}

/**
 * Sends `head` and `body` on a raw connection to `port`, and answers what came back, and whether
 * the relay ended the connection within `waitMs` of its answer.
 */
function rawExchange(
  port: number,
  head: string,
  body: string,
  waitMs = 1000,
): Promise<{ answer: string; ended: boolean }> {
  return new Promise((resolve, reject) => {
    const socket = connect(port, '127.0.0.1');
    let answer = '';
    let timer: ReturnType<typeof setTimeout> | undefined;
    const settle = (ended: boolean) => {
      if (timer !== undefined) clearTimeout(timer);
      socket.destroy();
      resolve({ answer, ended });
    };
    socket.on('error', reject);
    socket.on('data', (chunk) => {
      answer += chunk.toString('latin1');
      // Once the answer's head is in, wait to see whether the relay ends the connection.
      if (timer === undefined && answer.includes('\r\n\r\n')) {
        timer = setTimeout(() => settle(false), waitMs);
      }
    });
    socket.on('end', () => settle(true));
    socket.write(`${head}\r\n\r\n${body}`);
  });
}

/** Listens on `host`, on a port of its own, with a plain listener of the test's: its port. */
const listenOn = (server: NetServer, host: string): Promise<number> =>
  new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, host, () => {
      const address = server.address();
      if (typeof address === 'object' && address !== null) resolve(address.port);
      else reject(new Error('The listener has no port.'));
    });
  });

const closed = (server: NetServer): Promise<void> =>
  new Promise((resolve) => {
    server.close(() => resolve());
  });

/** Every listener that started listening while `act` ran, as Node itself reports them. */
async function listenersOf(act: () => Promise<unknown>): Promise<NetServer[]> {
  const started: NetServer[] = [];
  const note = (message: unknown) => {
    started.push((message as { server: NetServer }).server);
  };
  subscribe('tracing:net.server.listen:asyncEnd', note);
  try {
    await act();
  } finally {
    unsubscribe('tracing:net.server.listen:asyncEnd', note);
  }
  return started;
}

/** Whether this machine can listen on ::1: some have IPv6 off. */
const ipv6 = await (async () => {
  const server = createServer();
  try {
    await listenOn(server, '::1');
  } catch {
    return false;
  }
  await closed(server);
  return true;
})();

describe('the listeners', () => {
  it('end a connection whose body was not read before the answer, so a sender cannot hold it', async () => {
    const served = await listening(
      async () => new Response(null, { status: 401 }),
      async () => new Response(null),
    );
    // A chunked body still arriving when the door refuses it, unread.
    const refused = await rawExchange(
      served.runPort,
      'POST /mcp/linear HTTP/1.1\r\nHost: 127.0.0.1\r\nTransfer-Encoding: chunked',
      '5\r\nhello\r\n',
    );
    expect(refused.answer).toMatch(/^HTTP\/1\.1 401 /);
    expect(refused.answer.toLowerCase()).toContain('connection: close');
    expect(refused.ended).toBe(true);
  });

  it('keep a connection whose body the door read whole', async () => {
    const served = await listening(
      async (request) => new Response(await request.text()),
      async () => new Response(null),
    );
    const read = await rawExchange(
      served.runPort,
      'POST /mcp/linear HTTP/1.1\r\nHost: 127.0.0.1\r\nContent-Length: 5',
      'hello',
      300,
    );
    expect(read.answer).toMatch(/^HTTP\/1\.1 200 /);
    expect(read.answer.toLowerCase()).not.toContain('connection: close');
    expect(read.ended).toBe(false);
  });

  it('serve the run door and the internal door on two ports, each its own', async () => {
    const served = await listening(
      async (request) => new Response(`run ${new URL(request.url).pathname}`),
      async (request) => new Response(`internal ${new URL(request.url).pathname}`),
    );
    expect(served.runPort).not.toBe(served.internalPort);
    expect(await (await fetch(`http://127.0.0.1:${served.runPort}/mcp/linear`)).text()).toBe(
      'run /mcp/linear',
    );
    expect(
      await (await fetch(`http://127.0.0.1:${served.internalPort}/internal/probe`)).text(),
    ).toBe('internal /internal/probe');
  });

  it('listen each on its own host', async () => {
    // An address no interface of this machine has (TEST-NET-1, which routes nowhere): a door
    // given it cannot listen, whatever the other's host, so each listens where it was told alone.
    const nowhere = '192.0.2.1';
    const door = (host: string) => ({
      host,
      port: 0,
      handle: async () => new Response(null),
      maxBytes: 1024,
      route: internalRoute,
    });
    const log = memoryLog().log;
    await expect(
      serveRelay({ run: door('127.0.0.1'), internal: door(nowhere), log }),
    ).rejects.toMatchObject({ code: 'EADDRNOTAVAIL' });
    await expect(
      serveRelay({ run: door(nowhere), internal: door('127.0.0.1'), log }),
    ).rejects.toMatchObject({ code: 'EADDRNOTAVAIL' });
    const served = await serveRelay({ run: door('127.0.0.1'), internal: door('127.0.0.1'), log });
    closers.push(() => served.close());
    expect((await fetch(`http://127.0.0.1:${served.internalPort}/internal/probe`)).status).toBe(
      200,
    );
  });

  it('say the address each door really listens on', async () => {
    const served = await serveRelay({
      run: {
        host: 'localhost',
        port: 0,
        handle: async () => new Response('run'),
        maxBytes: 1024,
        route: runRoute,
      },
      internal: {
        host: '127.0.0.1',
        port: 0,
        handle: async () => new Response('internal'),
        maxBytes: 1024,
        route: internalRoute,
      },
      log: memoryLog().log,
    });
    closers.push(() => served.close());
    expect(['127.0.0.1', '::1']).toContain(served.runHost);
    expect(served.internalHost).toBe('127.0.0.1');
    const at = addressOf(served.runHost, served.runPort);
    expect(await (await fetch(`http://${at}/`)).text()).toBe('run');
  });

  it.skipIf(!ipv6)('bind the run door and the internal door on separate hosts', async () => {
    const asked: string[] = [];
    const served = await serveRelay({
      run: {
        host: '127.0.0.1',
        port: 0,
        handle: async (request) => new Response(`run ${new URL(request.url).pathname}`),
        maxBytes: 1024,
        route: runRoute,
      },
      internal: {
        host: '::1',
        port: 0,
        handle: async (request) => {
          const { pathname } = new URL(request.url);
          asked.push(pathname);
          return new Response(`internal ${pathname}`);
        },
        maxBytes: 1024,
        route: internalRoute,
      },
      log: memoryLog().log,
    });
    closers.push(() => served.close());
    expect(served.runHost).toBe('127.0.0.1');
    expect(served.internalHost).toBe('::1');
    expect(await (await fetch(`http://127.0.0.1:${served.runPort}/mcp/linear`)).text()).toBe(
      'run /mcp/linear',
    );
    expect(await (await fetch(`http://[::1]:${served.internalPort}/internal/probe`)).text()).toBe(
      'internal /internal/probe',
    );
    // The internal door is on ::1 alone: whatever may hold its port number on 127.0.0.1, a
    // request there never reaches it.
    await fetch(`http://127.0.0.1:${served.internalPort}/elsewhere`, {
      signal: AbortSignal.timeout(2000),
    }).catch(() => null);
    expect(asked).toEqual(['/internal/probe']);
  });

  it('stop the run door when the internal door cannot listen, and name the door that failed', async () => {
    // A listener of the test's own holds the internal door's port.
    const holder = createServer();
    const held = await listenOn(holder, '127.0.0.1');
    closers.push(() => closed(holder));
    let failed: unknown;
    const started = await listenersOf(async () => {
      failed = await serveRelay({
        run: {
          host: '127.0.0.1',
          port: 0,
          handle: async () => new Response('run'),
          maxBytes: 1024,
          route: runRoute,
        },
        internal: {
          host: '127.0.0.1',
          port: held,
          handle: async () => new Response('internal'),
          maxBytes: 1024,
          route: internalRoute,
        },
        log: memoryLog().log,
      }).catch((error: unknown) => error);
    });
    expect(failed).toBeInstanceOf(CannotListen);
    expect(failed).toMatchObject({
      door: 'internal door',
      host: '127.0.0.1',
      port: held,
      code: 'EADDRINUSE',
    });
    // The run door did listen, the one listener that started, and no longer does.
    expect(started.map((server) => server.listening)).toEqual([false]);
  });

  it('name the run door when it is the one that cannot listen', async () => {
    const holder = createServer();
    const held = await listenOn(holder, '127.0.0.1');
    closers.push(() => closed(holder));
    const failed: unknown = await serveRelay({
      run: {
        host: '127.0.0.1',
        port: held,
        handle: async () => new Response(),
        maxBytes: 1024,
        route: runRoute,
      },
      internal: {
        host: '127.0.0.1',
        port: 0,
        handle: async () => new Response(),
        maxBytes: 1024,
        route: internalRoute,
      },
      log: memoryLog().log,
    }).catch((error: unknown) => error);
    expect(failed).toBeInstanceOf(CannotListen);
    expect(failed).toMatchObject({
      door: 'run door',
      host: '127.0.0.1',
      port: held,
      code: 'EADDRINUSE',
    });
  });

  it('carry a request’s method, headers and body, and refuse one past the cap', async () => {
    const seen: Array<{ method: string; type: string | null; body: string }> = [];
    const served = await listening(
      async (request) => {
        seen.push({
          method: request.method,
          type: request.headers.get('content-type'),
          body: await request.text(),
        });
        return new Response(null, { status: 202 });
      },
      async () => new Response(null),
    );
    const url = `http://127.0.0.1:${served.runPort}/mcp/linear`;
    const sent = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{"jsonrpc":"2.0"}',
    });
    expect(sent.status).toBe(202);
    expect(seen).toEqual([{ method: 'POST', type: 'application/json', body: '{"jsonrpc":"2.0"}' }]);
    const large = await fetch(url, { method: 'POST', body: 'x'.repeat(2048) });
    expect(large.status).toBe(413);
    expect(seen).toHaveLength(1);
  });

  it('stop reading a body sent in chunks the moment it passes the cap', async () => {
    const read: string[] = [];
    const served = await listening(
      async (request) => {
        const body = await readCapped(request, 1024);
        read.push(body.kind);
        return new Response(null, { status: body.kind === 'too_large' ? 413 : 200 });
      },
      async () => new Response(null),
    );
    // A body with no length, sent as it is made: never more than the cap is held.
    let sent = 0;
    const chunks = new ReadableStream<Uint8Array>({
      pull(controller) {
        sent += 512;
        if (sent > 64 * 1024) controller.close();
        else controller.enqueue(new Uint8Array(512).fill(120));
      },
    });
    const answer = await fetch(`http://127.0.0.1:${served.runPort}/mcp/linear`, {
      method: 'POST',
      body: chunks,
      duplex: 'half',
    } as RequestInit).catch(() => null);
    // The relay answers 413, or ends the connection as it stops reading: never reads it all.
    expect(answer === null || answer.status === 413).toBe(true);
    expect(read).toEqual(['too_large']);
  });

  it('stream an answer as it comes, and let it go when the caller hangs up', async () => {
    let cancelled = false;
    let aborted = false;
    const served = await listening(
      async (request) => {
        request.signal.addEventListener('abort', () => {
          aborted = true;
        });
        const body = new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(new TextEncoder().encode('event: message\ndata: {}\n\n'));
          },
          cancel() {
            cancelled = true;
          },
        });
        return new Response(body, { headers: { 'content-type': 'text/event-stream' } });
      },
      async () => new Response(null),
    );
    const stop = new AbortController();
    const answer = await fetch(`http://127.0.0.1:${served.runPort}/mcp/linear`, {
      signal: stop.signal,
    });
    expect(answer.headers.get('content-type')).toBe('text/event-stream');
    const reader = answer.body?.getReader();
    const first = await reader?.read();
    expect(new TextDecoder().decode(first?.value)).toBe('event: message\ndata: {}\n\n');
    stop.abort();
    for (let tries = 0; tries < 100 && !(cancelled && aborted); tries += 1) {
      await new Promise((settled) => setTimeout(settled, 10));
    }
    expect([cancelled, aborted]).toEqual([true, true]);
  });

  it('answer 500 for a handler that failed, and log its cause with the credential scrubbed', async () => {
    const served = await listening(
      async () => {
        throw new TypeError(`Cannot read ${KEY}`);
      },
      async () => new Response(null),
    );
    const answer = await fetch(`http://127.0.0.1:${served.runPort}/mcp/linear`);
    expect(answer.status).toBe(500);
    const requestId = answer.headers.get('x-request-id');
    expect(await accessLines(served.logged, 1)).toMatchObject([
      {
        level: 'error',
        msg: 'a request to the run door failed in the relay',
        requestId,
        err: { type: 'TypeError', message: 'Cannot read Bearer [redacted]' },
      },
      { level: 'info', msg: 'answered a request', requestId, status: 500 },
    ]);
    expect(served.logged.text()).not.toContain('sk-sprocket');
  });

  it('log a request whose caller hung up before any answer as aborted, with no status', async () => {
    let reached: () => void = () => {};
    const arrived = new Promise<void>((resolve) => {
      reached = resolve;
    });
    const served = await listening(
      (request) => {
        reached();
        return new Promise<Response>((answered) => {
          request.signal.addEventListener('abort', () => answered(new Response('too late')));
        });
      },
      async () => new Response(null),
    );
    const hangUp = new AbortController();
    const asking = fetch(`http://127.0.0.1:${served.runPort}/mcp/linear`, {
      signal: hangUp.signal,
    }).catch(() => null);
    await arrived;
    hangUp.abort();
    expect(await asking).toBeNull();

    const [line] = (await accessLines(served.logged, 1)).filter(
      (each) => each.msg === 'answered a request',
    );
    expect(line).toMatchObject({
      door: 'run',
      method: 'GET',
      route: '/mcp/{server}',
      aborted: true,
    });
    // No status: none was sent.
    expect(accessKeysOf(line ?? {})).toEqual(
      ANSWERED_KEYS.map((key) => (key === 'status' ? 'aborted' : key)).sort(),
    );
  });

  it('give every answer a request id, keeping a caller’s plain one, and log one access line each but the health check’s', async () => {
    const served = await listening(
      async () => new Response('run'),
      async () => new Response('internal', { status: 404 }),
    );
    const run = `http://127.0.0.1:${served.runPort}`;
    const kept = await fetch(`${run}/mcp/linear?token=sprocket-run-token`, {
      headers: { 'x-request-id': 'agent-request-1' },
    });
    expect(kept.headers.get('x-request-id')).toBe('agent-request-1');
    // An id that is no plain token is replaced, never echoed.
    const replaced = await fetch(`${run}/mcp/linear`, {
      headers: { 'x-request-id': 'two words' },
    });
    const made = replaced.headers.get('x-request-id');
    expect(made).toMatch(/^[0-9a-f-]{36}$/);
    const internal = await fetch(`http://127.0.0.1:${served.internalPort}/internal/elsewhere`);
    expect(internal.headers.get('x-request-id')).toMatch(/^[0-9a-f-]{36}$/);
    // A refusal from the headers alone has one too.
    const tooLarge = await fetch(`${run}/mcp/linear`, { method: 'POST', body: 'x'.repeat(2048) });
    expect(tooLarge.status).toBe(413);
    expect(tooLarge.headers.get('x-request-id')).toMatch(/^[0-9a-f-]{36}$/);
    // The health check is answered and logged by nobody.
    await fetch(`${run}/healthz`);
    const lines = await accessLines(served.logged, 4);
    expect(lines).toMatchObject([
      {
        level: 'info',
        msg: 'answered a request',
        requestId: 'agent-request-1',
        door: 'run',
        method: 'GET',
        route: '/mcp/{server}',
        status: 200,
      },
      { requestId: made, door: 'run', route: '/mcp/{server}', status: 200 },
      { door: 'internal', route: 'unknown', status: 404 },
      { door: 'run', method: 'POST', route: '/mcp/{server}', status: 413 },
    ]);
    expect(lines.every((line) => typeof line.ms === 'number')).toBe(true);
    // A route's template, never the path, its query or a header.
    for (const line of lines) expect(accessKeysOf(line)).toEqual(ANSWERED_KEYS);
    expect(served.logged.text()).not.toMatch(/linear|elsewhere|healthz/);
  });
});
