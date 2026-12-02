import { createServer } from 'node:http';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { guardedFetch, publicHost } from './guardedFetch.js';
import type { Lookup } from './guardedFetch.js';
import { oauthHttp } from './oauthHttp.js';

/**
 * A sign-in's requests through the real guard, to stubs on loopback and names a fake lookup
 * answers: nothing reaches the network. A name the lookup puts on a private address is never
 * connected to, so no server is needed for it.
 */

const servers: Server[] = [];
afterEach(async () => {
  for (const server of servers.splice(0)) {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

/** A stub on loopback that answers every request with `handle`. */
async function stub(handle: Parameters<typeof createServer>[1] & {}): Promise<string> {
  const server = createServer(handle);
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

/** Names a test resolves: sprocket's tracker on a private address, its public site in a documentation range. */
const lookup: Lookup = async (host) => {
  if (host === 'tracker.sprocket.example') return [{ address: '10.0.0.5', family: 4 }];
  if (host === 'metadata.sprocket.example') return [{ address: '169.254.169.254', family: 4 }];
  if (host === 'mixed.sprocket.example') {
    return [
      { address: '203.0.113.7', family: 4 },
      { address: '192.168.1.1', family: 4 },
    ];
  }
  if (host === 'www.sprocket.example') return [{ address: '203.0.113.7', family: 4 }];
  if (host === 'localhost') return [{ address: '127.0.0.1', family: 4 }];
  throw Object.assign(new Error('not found'), { code: 'ENOTFOUND' });
};

const http = (options: { allowLoopback: boolean; maxBytes?: number; timeoutMs?: number }) =>
  oauthHttp(
    guardedFetch({
      lookup,
      allowLoopback: options.allowLoopback,
      maxBytes: 4 * 1024 * 1024,
      timeoutMs: 60_000,
    }),
    { maxBytes: options.maxBytes ?? 64 * 1024, timeoutMs: options.timeoutMs ?? 5000 },
  );
const signal = new AbortController().signal;
const get = (url: string) =>
  ({ url, method: 'GET', headers: { accept: 'application/json' }, readBody: true }) as const;

describe('a sign-in’s requests', () => {
  it('read an answer’s status, its WWW-Authenticate and its JSON', async () => {
    const origin = await stub((_request, response) => {
      response.writeHead(200, {
        'content-type': 'application/json',
        'www-authenticate': 'Bearer x=1',
      });
      response.end('{"issuer":"https://auth.sprocket.example"}');
    });
    expect(await http({ allowLoopback: true })(get(`${origin}/meta`), signal)).toEqual({
      kind: 'answered',
      status: 200,
      wwwAuthenticate: 'Bearer x=1',
      json: { issuer: 'https://auth.sprocket.example' },
    });
  });

  it('never connect to a private address, the metadata address or a name with one among others (SSRF)', async () => {
    const send = http({ allowLoopback: false });
    for (const url of [
      'https://tracker.sprocket.example/token',
      'https://metadata.sprocket.example/latest/meta-data',
      'https://mixed.sprocket.example/token',
      'https://10.0.0.5/token',
      'https://[::ffff:127.0.0.1]/token',
    ]) {
      expect(await send(get(url), signal)).toEqual({
        kind: 'unreachable',
        refused: 'private_address',
      });
    }
  });

  it('never go over http but to loopback, and there only where allowed (SSRF)', async () => {
    const origin = await stub((_request, response) => response.end('{}'));
    expect(
      await http({ allowLoopback: true })(get('http://www.sprocket.example/'), signal),
    ).toEqual({
      kind: 'unreachable',
      refused: 'not_https',
    });
    expect(await http({ allowLoopback: false })(get(`${origin}/`), signal)).toEqual({
      kind: 'unreachable',
      refused: 'not_https',
    });
  });

  it('never follow a redirect (SSRF)', async () => {
    const origin = await stub((_request, response) => {
      response.writeHead(302, { location: 'http://169.254.169.254/latest' }).end();
    });
    expect(await http({ allowLoopback: true })(get(`${origin}/token`), signal)).toEqual({
      kind: 'unreachable',
      refused: 'redirect',
    });
  });

  it('read no more than a sign-in’s cap, declared or streamed (oversize)', async () => {
    const big = 'x'.repeat(70 * 1024);
    const declared = await stub((_request, response) => {
      response.writeHead(200, { 'content-length': String(big.length) }).end(big);
    });
    const streamed = await stub((_request, response) => {
      response.writeHead(200);
      response.write(big.slice(0, 40 * 1024));
      response.end(big.slice(40 * 1024));
    });
    for (const origin of [declared, streamed]) {
      expect(await http({ allowLoopback: true })(get(`${origin}/`), signal)).toEqual({
        kind: 'unreachable',
        refused: 'too_large',
      });
    }
  });

  it('read what is no JSON as nothing, and a 401’s body not at all', async () => {
    const origin = await stub((request, response) => {
      response.writeHead(401, { 'www-authenticate': 'Bearer realm="s"' });
      response.end(request.method === 'POST' ? 'secret page' : '<html>');
    });
    const send = http({ allowLoopback: true });
    expect(await send(get(`${origin}/`), signal)).toEqual({
      kind: 'answered',
      status: 401,
      wwwAuthenticate: 'Bearer realm="s"',
      json: undefined,
    });
    expect(
      await send(
        { url: `${origin}/`, method: 'POST', headers: {}, body: '{}', readBody: false },
        signal,
      ),
    ).toEqual({
      kind: 'answered',
      status: 401,
      wwwAuthenticate: 'Bearer realm="s"',
      json: undefined,
    });
  });

  it('give up on an answer that does not come in a sign-in’s time', async () => {
    const origin = await stub(() => undefined);
    expect(await http({ allowLoopback: true, timeoutMs: 200 })(get(`${origin}/`), signal)).toEqual({
      kind: 'unreachable',
      refused: null,
    });
  });
});

describe('a sign-in page’s host', () => {
  const check = (allowLoopback: boolean) => publicHost({ lookup, allowLoopback });

  it('is public when every address its name has is', async () => {
    expect(await check(false)(new URL('https://www.sprocket.example/authorize'), signal)).toBe(
      true,
    );
  });

  it('is not when one address is private, or it is an address that is (SSRF)', async () => {
    for (const url of [
      'https://tracker.sprocket.example/authorize',
      'https://mixed.sprocket.example/authorize',
      'https://metadata.sprocket.example/authorize',
      'https://10.0.0.5/authorize',
      'https://[fd00::1]/authorize',
      'https://unknown.sprocket.example/authorize',
    ]) {
      expect(await check(true)(new URL(url), signal)).toBe(false);
    }
  });

  it('is loopback only where the relay may go there', async () => {
    expect(await check(false)(new URL('http://localhost:5175/'), signal)).toBe(false);
    expect(await check(true)(new URL('http://localhost:5175/'), signal)).toBe(true);
    expect(await check(true)(new URL('http://127.0.0.1:5175/'), signal)).toBe(true);
  });

  it('is not when the asker gave up', async () => {
    const stopped = new AbortController();
    stopped.abort();
    expect(await check(false)(new URL('https://www.sprocket.example/'), stopped.signal)).toBe(
      false,
    );
  });
});
