import { describe, expect, it } from 'vitest';
import { createEdge, GATEWAY_HOST_HEADER, WORDS } from './edge.ts';
import type { EdgeEnv } from './edge.ts';
import {
  API_ORIGIN,
  CLIENT_IP,
  clock,
  fakeAssets,
  fakeContext,
  fakeGoogle,
  fakeOrigins,
  GATEWAY_ORIGIN,
  incoming,
  makeKeyPair,
  memoryLog,
  RELAY_ORIGIN,
  settingsOf,
  worldFetch,
} from './testing/fakes.ts';

async function world(changes: Partial<EdgeEnv> = {}) {
  const keys = await makeKeyPair();
  const time = clock();
  const google = fakeGoogle(time.now);
  const origins = fakeOrigins();
  const assets = fakeAssets({ '/index.html': '<!doctype html>' });
  const log = memoryLog();
  const ctx = fakeContext();
  const env = { ...settingsOf(keys.pem), ASSETS: assets, ...changes };
  const edge = createEdge({ fetch: worldFetch(google.answer, origins.answer), now: time.now, log });
  const send = (request: Request) => edge.fetch(request, env, ctx);
  /** The one request the services received, for a request sent to the edge. */
  const forwarded = async (request: Request) => {
    const response = await send(request);
    expect(origins.received).toHaveLength(1);
    const [sent] = origins.received;
    if (sent === undefined) throw new Error('no service received the request');
    return { response, sent };
  };
  return { keys, time, google, origins, assets, log, ctx, env, edge, send, forwarded };
}

describe('which service a host reaches', () => {
  it("hands the app's /api, and everything under it, to the API, path and query whole", async () => {
    for (const path of ['/api', '/api/', '/api/me?x=1&y=two', '/api/invitations/abc/accept']) {
      const { forwarded } = await world();
      const { response, sent } = await forwarded(incoming(`https://app.consola.dev${path}`));
      expect(response.status).toBe(200);
      expect(sent.url).toBe(`${API_ORIGIN}${path}`);
    }
  });

  it("serves the app's other paths from the page's files, never from a service", async () => {
    for (const path of ['/', '/apix', '/assets/api/x.js', '/index.html']) {
      const { send, origins, assets } = await world();
      await send(incoming(`https://app.consola.dev${path}`));
      expect(origins.received).toHaveLength(0);
      expect(assets.requests).toHaveLength(1);
    }
  });

  it("hands every path of the relay's host to the relay", async () => {
    const { forwarded } = await world();
    const { sent } = await forwarded(incoming('https://relay.consola.dev/runs/r1/mcp?session=s'));
    expect(sent.url).toBe(`${RELAY_ORIGIN}/runs/r1/mcp?session=s`);
    expect(sent.headers.has(GATEWAY_HOST_HEADER)).toBe(false);
  });

  it('hands a session or a sandbox link, one label under its host name, to the gateway', async () => {
    for (const host of [
      'f81d4fae-7dec-11d0-a765-00a0c91e6bf6.consola.dev',
      'f81d4fae-7dec-11d0-a765-00a0c91e6bf6-5173.onconsola.dev',
      `${'a'.repeat(63)}.consola.dev`,
    ]) {
      const { forwarded } = await world();
      const { sent } = await forwarded(incoming(`https://${host}/chat?x=1`));
      expect(sent.url).toBe(`${GATEWAY_ORIGIN}/chat?x=1`);
      expect(sent.headers.get(GATEWAY_HOST_HEADER)).toBe(host);
    }
  });

  it('never hands the app or the relay to the gateway, though they are one label too', async () => {
    const { send, origins } = await world();
    await send(incoming('https://app.consola.dev/api/me'));
    await send(incoming('https://relay.consola.dev/'));
    await send(incoming('https://app.consola.dev/'));
    expect(origins.received.map((request) => new URL(request.url).origin)).toEqual([
      API_ORIGIN,
      RELAY_ORIGIN,
    ]);
    expect(origins.received.some((request) => request.headers.has(GATEWAY_HOST_HEADER))).toBe(
      false,
    );
  });

  it('answers 404 to any other host, and reaches nothing', async () => {
    for (const host of [
      'consola.dev',
      'onconsola.dev',
      'a.b.consola.dev',
      'x.app.consola.dev',
      'two.labels.onconsola.dev',
      `${'a'.repeat(64)}.consola.dev`,
      'evilconsola.dev',
      'session.consola.dev.evil.example',
      'app.consola.dev.evil.example',
      'session_1.consola.dev',
      'app.consola.dev:8443',
      'run.app',
    ]) {
      const { send, origins, assets, google } = await world();
      const response = await send(incoming(`https://${host}/`));
      expect(response.status, host).toBe(404);
      expect(await response.text()).toBe(`${WORDS.notHere}\n`);
      expect(origins.received, host).toHaveLength(0);
      expect(assets.requests, host).toHaveLength(0);
      expect(google.stsCalls, host).toHaveLength(0);
    }
  });

  it('keeps a path that starts with // on the origin', async () => {
    const { forwarded } = await world();
    const { sent } = await forwarded(incoming('https://relay.consola.dev//evil.example/x?y=1'));
    expect(new URL(sent.url).host).toBe(new URL(RELAY_ORIGIN).host);
    expect(sent.url).toBe(`${RELAY_ORIGIN}//evil.example/x?y=1`);
  });
});

describe('what a forwarded request carries', () => {
  it("names the client by Cloudflare's address alone, whatever X-Forwarded-For it sent", async () => {
    const { forwarded } = await world();
    const { sent } = await forwarded(
      incoming('https://app.consola.dev/api/auth/sign-in', {
        headers: { 'X-Forwarded-For': '198.51.100.1, 10.0.0.1', 'x-forwarded-for': '1.1.1.1' },
      }),
    );
    expect(sent.headers.get('x-forwarded-for')).toBe(CLIENT_IP);
  });

  it("drops every header of Cloudflare's, on every route, once the client is named", async () => {
    const cloudflare = {
      'cf-ipcountry': 'SE',
      'CF-Ray': '8f1c2d3e4f5a6b7c-ARN',
      'cf-visitor': '{"scheme":"https"}',
      'CF-IPCity': 'Stockholm',
      'cf-worker': 'consola.dev',
      'cf-access-jwt-assertion': 'eyJ.forged.jwt',
      'cf-ew-via': '15',
    };
    for (const url of [
      'https://app.consola.dev/api/me',
      'https://relay.consola.dev/mcp',
      'https://abc.consola.dev/chat',
      'https://abc-5173.onconsola.dev/',
    ]) {
      const { forwarded } = await world();
      const { sent } = await forwarded(incoming(url, { headers: cloudflare }));
      expect(
        [...sent.headers.keys()].filter((name) => name.startsWith('cf-')),
        url,
      ).toEqual([]);
      expect(sent.headers.get('x-forwarded-for'), url).toBe(CLIENT_IP);
    }
  });

  it('drops every address header a caller wrote, but the X-Forwarded-For the edge sets', async () => {
    const { forwarded } = await world();
    const { sent } = await forwarded(
      incoming('https://abc.consola.dev/chat', {
        headers: {
          forwarded: 'for=198.51.100.1;proto=https',
          'X-Real-IP': '198.51.100.2',
          'True-Client-IP': '198.51.100.3',
          'x-forwarded-for': '198.51.100.4',
          'accept-language': 'sv',
          'x-cfg-version': '3',
        },
      }),
    );
    for (const name of ['forwarded', 'x-real-ip', 'true-client-ip']) {
      expect(sent.headers.has(name), name).toBe(false);
    }
    expect(sent.headers.get('x-forwarded-for')).toBe(CLIENT_IP);
    expect(JSON.stringify([...sent.headers])).not.toMatch(/198\.51\.100\./);
    // Only Cloudflare's own prefix goes: other headers are the caller's to send.
    expect(sent.headers.get('accept-language')).toBe('sv');
    expect(sent.headers.get('x-cfg-version')).toBe('3');
  });

  it('sends a Google ID token in X-Serverless-Authorization, never one the caller sent', async () => {
    const { forwarded, google } = await world();
    const { sent } = await forwarded(
      incoming('https://relay.consola.dev/mcp', {
        headers: { 'X-Serverless-Authorization': 'Bearer forged', [GATEWAY_HOST_HEADER]: 'x' },
      }),
    );
    expect(sent.headers.get('x-serverless-authorization')).toMatch(
      /^Bearer [\w-]+\.[\w-]+\.signature-1$/,
    );
    expect(sent.headers.has(GATEWAY_HOST_HEADER)).toBe(false);
    expect(google.iamCalls).toHaveLength(1);
  });

  it("sets the gateway's host header from the request's host, never the caller's", async () => {
    const { forwarded } = await world();
    const { sent } = await forwarded(
      incoming('https://abc.consola.dev/', {
        headers: { [GATEWAY_HOST_HEADER]: 'other.consola.dev' },
      }),
    );
    expect(sent.headers.get(GATEWAY_HOST_HEADER)).toBe('abc.consola.dev');
  });

  it("keeps the caller's method, body, credentials, Origin and other headers", async () => {
    const { forwarded } = await world();
    const { sent } = await forwarded(
      incoming('https://app.consola.dev/api/factories', {
        method: 'POST',
        body: '{"name":"Catalog"}',
        headers: {
          authorization: 'Bearer runner-secret',
          cookie: 'better-auth.session_token=s',
          origin: 'https://app.consola.dev',
          'content-type': 'application/json',
          'x-consola-workspace': 'ws_1',
          'x-request-id': 'req-1',
        },
      }),
    );
    expect(sent.method).toBe('POST');
    expect(await sent.text()).toBe('{"name":"Catalog"}');
    expect(sent.headers.get('authorization')).toBe('Bearer runner-secret');
    expect(sent.headers.get('cookie')).toBe('better-auth.session_token=s');
    expect(sent.headers.get('origin')).toBe('https://app.consola.dev');
    expect(sent.headers.get('content-type')).toBe('application/json');
    expect(sent.headers.get('x-consola-workspace')).toBe('ws_1');
    expect(sent.headers.get('x-request-id')).toBe('req-1');
  });

  it('streams the body on, never read into memory', async () => {
    const { forwarded } = await world();
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode('part one, '));
        controller.enqueue(new TextEncoder().encode('part two'));
        controller.close();
      },
    });
    const { sent } = await forwarded(
      incoming('https://relay.consola.dev/upload', {
        method: 'PUT',
        body,
        duplex: 'half',
      } as RequestInit),
    );
    expect(sent.body).toBeInstanceOf(ReadableStream);
    expect(await sent.text()).toBe('part one, part two');
  });

  it("leaves redirects to the browser and keeps nothing in Cloudflare's cache", async () => {
    const { forwarded } = await world();
    const { sent } = await forwarded(incoming('https://app.consola.dev/api/auth/callback/google'));
    expect(sent.redirect).toBe('manual');
    expect(sent.cache).toBe('no-store');
  });

  it("passes a WebSocket's upgrade on, and the service's answer back as it came", async () => {
    const { forwarded, origins } = await world();
    const upgraded = new Response(null, { status: 200, headers: { upgrade: 'websocket' } });
    origins.state.answer = () => upgraded;
    const { response, sent } = await forwarded(
      incoming('https://abc.consola.dev/chat', {
        headers: {
          upgrade: 'websocket',
          connection: 'Upgrade',
          'sec-websocket-key': 'dGhlIHNhbXBsZSBub25jZQ==',
          'sec-websocket-version': '13',
          'sec-websocket-protocol': 'chat',
        },
      }),
    );
    expect(sent.headers.get('upgrade')).toBe('websocket');
    expect(sent.headers.get('connection')).toBe('Upgrade');
    expect(sent.headers.get('sec-websocket-key')).toBe('dGhlIHNhbXBsZSBub25jZQ==');
    expect(sent.headers.get('sec-websocket-protocol')).toBe('chat');
    // The runtime links the two sockets when the service's 101 is returned unchanged.
    expect(response).toBe(upgraded);
  });

  it("returns a service's redirect and event stream as they came", async () => {
    const { send, origins } = await world();
    const redirect = new Response(null, {
      status: 302,
      headers: { location: 'https://accounts.google.com/o/oauth2/v2/auth?state=s' },
    });
    origins.state.answer = () => redirect;
    expect(await send(incoming('https://app.consola.dev/api/auth/sign-in/social'))).toBe(redirect);

    const stream = new Response(new ReadableStream(), {
      headers: { 'content-type': 'text/event-stream' },
    });
    origins.state.answer = () => stream;
    expect(await send(incoming('https://app.consola.dev/api/runs/events'))).toBe(stream);
  });
});

describe('when something fails', () => {
  it('answers 502 when the service cannot be reached, and logs no address', async () => {
    const { send, origins, log } = await world();
    origins.state.answer = () => {
      throw new TypeError(`fetch failed: ${GATEWAY_ORIGIN} refused the connection`);
    };
    const response = await send(incoming('https://abc.consola.dev/chat?token=SECRET'));
    expect(response.status).toBe(502);
    expect(await response.text()).toBe(`${WORDS.noAnswer}\n`);
    const logged = log.lines.join('\n');
    expect(logged).toContain('"route":"gateway"');
    expect(logged).toContain('"error":"TypeError"');
    for (const leak of ['run.app', 'SECRET', 'abc.consola.dev', 'refused', 'Bearer']) {
      expect(logged).not.toContain(leak);
    }
  });

  it('answers 503 when no token can be had, and tries again on the next request', async () => {
    const { send, google, origins } = await world();
    google.state.sts = () => new Response('{"error":"invalid_grant"}', { status: 400 });
    const response = await send(incoming('https://app.consola.dev/api/me'));
    expect(response.status).toBe(503);
    expect(await response.text()).toBe(`${WORDS.noToken}\n`);
    expect(origins.received).toHaveLength(0);

    google.state.sts = undefined;
    expect((await send(incoming('https://app.consola.dev/api/me'))).status).toBe(200);
  });

  it("refuses a request with no address of Cloudflare's, before any token is minted", async () => {
    const { send, google, origins } = await world();
    for (const address of [null, 'not an address', '1.2.3.4, 5.6.7.8']) {
      const response = await send(incoming('https://app.consola.dev/api/me', {}, address));
      expect(response.status).toBe(400);
    }
    expect(google.stsCalls).toHaveLength(0);
    expect(origins.received).toHaveLength(0);
  });

  it('answers 500 while a setting is missing or wrong, and logs its name, never its value', async () => {
    const { send, log, origins } = await world({
      API_ORIGIN: undefined,
      GATEWAY_ORIGIN: 'http://consola-gateway.internal',
    });
    for (const url of ['https://app.consola.dev/', 'https://app.consola.dev/api/me']) {
      const response = await send(incoming(url));
      expect(response.status).toBe(500);
      expect(await response.text()).toBe(`${WORDS.misconfigured}\n`);
    }
    expect(origins.received).toHaveLength(0);
    expect(log.lines.map((line) => JSON.parse(line) as unknown)).toEqual([
      {
        level: 'error',
        message: 'edge setting refused',
        setting: 'API_ORIGIN',
        problem: 'missing',
      },
      {
        level: 'error',
        message: 'edge setting refused',
        setting: 'GATEWAY_ORIGIN',
        problem: 'must be an https origin, with no path',
      },
    ]);
  });

  it('refuses a key that is not P-256, by name alone', async () => {
    const other = await makeKeyPair('P-384');
    const { send, log } = await world({ EDGE_PRIVATE_KEY: other.pem });
    expect((await send(incoming('https://app.consola.dev/'))).status).toBe(500);
    expect(log.lines).toEqual([
      JSON.stringify({
        setting: 'EDGE_PRIVATE_KEY',
        problem: 'must be an EC P-256 private key',
        level: 'error',
        message: 'edge setting refused',
      }),
    ]);
  });

  it('refuses to run without the page files binding', async () => {
    const { send } = await world({ ASSETS: undefined });
    expect((await send(incoming('https://app.consola.dev/'))).status).toBe(500);
  });

  it('reads its settings once per isolate', async () => {
    const { edge, env, ctx } = await world();
    let reads = 0;
    const counted: EdgeEnv = {
      ...env,
      get API_ORIGIN() {
        reads += 1;
        return API_ORIGIN;
      },
    };
    await edge.fetch(incoming('https://app.consola.dev/'), counted, ctx);
    await edge.fetch(incoming('https://app.consola.dev/api/me'), counted, ctx);
    await edge.fetch(incoming('https://relay.consola.dev/'), counted, ctx);
    expect(reads).toBe(1);
  });
});
