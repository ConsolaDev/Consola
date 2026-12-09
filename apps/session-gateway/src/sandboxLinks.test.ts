import { createServer, request as httpRequest } from 'node:http';
import type { IncomingHttpHeaders, Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { memoryLog } from '@consola/logging/testing';
import type { MemoryLog } from '@consola/logging/testing';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import { gatewaySecrets, startGateway } from './compose.js';
import type { RunningGateway } from './compose.js';
import type { Timers } from './application/ports.js';
import { loadConfig } from './config.js';
import type { GatewayConfig } from './config.js';
import { LINK_COOKIE } from './domain/sandboxLinks.js';
import { GATEWAY_SECRET, startFakeApi } from './testing/fakeApi.js';
import type { FakeApi } from './testing/fakeApi.js';
import { SANDBOX_HEADER, SANDBOX_TOKEN, startFakeHost } from './testing/fakeHost.js';
import type { FakeHost } from './testing/fakeHost.js';
import { makePassKeys, signGrant, signLinkGrant, signPass } from './testing/passes.js';
import type { PassKeys } from './testing/passes.js';

// Sandbox links (42.49, CON-217) through the gateway as `main.ts` starts it, between real servers:
// a stand-in for a dev server in a locked sandbox (403 without the sandbox's credential), the
// stand-in API, and a session's host, which a link never reaches.

const SESSION = '0b6d2c1e-9d7a-4c55-8f3e-2a1b0c9d8e7f';
const OTHER = '7c1f0a52-3b8e-4d61-9a2f-5e4c3b2a1d0f';
const PORT = 5173;
const LINK = `${SESSION}-${PORT}.links.localhost`;
const WEB_URL = 'http://localhost:5175';
const PERSON = 'person-1';

/** What the dev server heard. */
type Heard = { method: string; path: string; headers: IncomingHttpHeaders; body: string };

const ENTITIES = new Map([
  ['&', '&amp;'],
  ['<', '&lt;'],
  ['>', '&gt;'],
  ['"', '&quot;'],
  ["'", '&#39;'],
]);

/** `text` as HTML text: its `&`, `<`, `>`, `"` and `'` written as entities. */
const escapeHtml = (text: string): string =>
  text.replaceAll(/[&<>"']/g, (character) => ENTITIES.get(character) ?? character);

/**
 * A dev server behind a locked sandbox: 403 without the sandbox's credential; else a page naming
 * the path it heard (escaped: the request's to write, never markup), which sets its own cookie and
 * tries to set the gateway's and one for every link's host; `/away` redirects to its own address,
 * written out; `/nothing` answers 204.
 */
async function startDevServer(): Promise<{ url: string; heard: Heard[]; close(): Promise<void> }> {
  const heard: Heard[] = [];
  const server: Server = createServer((request, response) => {
    let body = '';
    request.on('data', (chunk: Buffer) => {
      body += chunk.toString('utf8');
    });
    request.on('end', () => {
      if (request.headers[SANDBOX_HEADER] !== SANDBOX_TOKEN) {
        response.writeHead(403).end();
        return;
      }
      heard.push({
        method: request.method ?? '',
        path: request.url ?? '',
        headers: request.headers,
        body,
      });
      const own = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
      if (request.url === '/away') {
        response.writeHead(302, { location: `${own}/landed` }).end();
        return;
      }
      if (request.url === '/nothing') {
        response.writeHead(204).end();
        return;
      }
      if (request.url === '/events') {
        // A stream a page keeps open (a server's events): one event, then nothing, never ending.
        response.writeHead(200, { 'content-type': 'text/event-stream' });
        response.write('data: one\n\n');
        return;
      }
      response.writeHead(200, {
        'content-type': 'text/html',
        server: 'vite',
        'x-e2b-port': String(PORT),
        'set-cookie': [
          'preview=sprocket; Path=/',
          `${LINK_COOKIE}=forged; Path=/; Secure; HttpOnly`,
          'everywhere=1; Domain=links.localhost; Path=/',
        ],
      });
      response.end(`<title>Sprocket preview</title>${escapeHtml(request.url ?? '')}`);
    });
  });
  await new Promise<void>((listening) => server.listen(0, '127.0.0.1', listening));
  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    heard,
    close: () =>
      new Promise<void>((closed) => {
        server.close(() => closed());
        server.closeAllConnections();
      }),
  };
}

let keys: PassKeys;
let api: FakeApi;
let host: FakeHost;
let dev: Awaited<ReturnType<typeof startDevServer>>;
let gateway: RunningGateway;
let config: GatewayConfig;
/** What the gateway logged, through the redaction and scrubbing it runs with. */
let memory: MemoryLog;
let nowMs: number;

const start = (burst = 1000, timers?: Timers, env: Record<string, string> = {}) => {
  config = loadConfig({
    GATEWAY_SECRET,
    API_URL: api.apiUrl,
    SESSION_GATEWAY_URL: 'http://{session}.sessions.localhost:3200',
    SANDBOX_LINKS_URL: 'http://{link}.links.localhost:3200',
    WEB_URL,
    PASS_PUBLIC_KEY: JSON.stringify(keys.publicJwk),
    PORT: '0',
    ...env,
  });
  return startGateway(config, {
    log: memory.log,
    clock: { nowMs: () => nowMs },
    ...(timers === undefined ? {} : { timers }),
    settings: { links: { hostSuffix: '.links.localhost', webOrigin: WEB_URL, burst } },
  });
};

beforeEach(async () => {
  nowMs = Date.now();
  keys = makePassKeys();
  api = await startFakeApi();
  host = await startFakeHost();
  dev = await startDevServer();
  api.routes.set(SESSION, { hostUrl: host.hostUrl, headers: { [SANDBOX_HEADER]: SANDBOX_TOKEN } });
  api.links.set(`${SESSION}:${PORT}`, {
    url: dev.url,
    headers: { [SANDBOX_HEADER]: SANDBOX_TOKEN },
  });
  // As main.ts makes it: the gateway's own secrets, read as each line is written.
  memory = memoryLog({
    service: 'session-gateway',
    secrets: () => gatewaySecrets(config, gateway.gateway),
  });
  gateway = await start();
});

afterEach(async () => {
  await gateway.close();
  await dev.close();
  await host.close();
  await api.stop();
  const said = memory.text();
  expect(said).not.toContain(GATEWAY_SECRET);
  expect(said).not.toContain(SANDBOX_TOKEN);
  expect(said).not.toContain(PERSON);
  expect(said).not.toContain(LINK_COOKIE);
});

type Answer = { status: number; headers: IncomingHttpHeaders; body: string };

/** A request to the gateway as a browser sends it to `address`. */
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
        headers: { host: `${options.address ?? LINK}:3200`, ...options.headers },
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

const grantPath = (grant: string, path = '/') =>
  `${path}${path.includes('?') ? '&' : '?'}consola_link_grant=${encodeURIComponent(grant)}`;

/** The gateway's cookie from a first visit's answer, as `name=value`. */
function cookieOf(answer: Answer): string {
  const set = answer.headers['set-cookie'] ?? [];
  const ours = set.find((cookie) => cookie.startsWith(`${LINK_COOKIE}=`));
  if (ours === undefined) throw new Error('no cookie of the gateway’s');
  return ours.split(';')[0] ?? '';
}

/** A first visit with a fresh grant for `PERSON`, and the cookie it got. */
async function visit(personId = PERSON): Promise<string> {
  const grant = await signLinkGrant(keys, {
    sessionId: SESSION,
    port: PORT,
    personId,
    issuedAt: Math.floor(nowMs / 1000),
  });
  const answer = await ask('GET', grantPath(grant));
  expect(answer.status).toBe(303);
  return cookieOf(answer);
}

/** What the edge (Cloudflare) and Cloud Run add to a request, with what a proxy says of the client. */
const EDGE_ADDED = {
  'cf-connecting-ip': '203.0.113.7',
  'cf-ipcountry': 'SE',
  'cf-ray': '8f1c2d3e4f5a6b7c-ARN',
  'cf-visitor': '{"scheme":"https"}',
  'cdn-loop': 'cloudflare; loops=1',
  'x-serverless-authorization': 'Bearer eyJhbGciOiJSUzI1NiJ9.eyJzdWIiOiJlZGdlIn0',
  'x-cloud-trace-context': '105445aa7843bc8bf206b12000100000/1;o=1',
  forwarded: 'for=203.0.113.7;proto=https',
  'x-forwarded-for': '203.0.113.7',
  'x-forwarded-proto': 'https',
  'x-real-ip': '203.0.113.7',
};

describe('behind the edge (FORWARDED_HOST_HEADER)', () => {
  it("reaches a link by the edge's host header, and hands its page nothing the edge or Cloud Run added", async () => {
    await gateway.close();
    gateway = await start(1000, undefined, { FORWARDED_HOST_HEADER: 'x-consola-host' });
    // As Cloud Run hands it on: Host is the gateway's own run.app name, never the link's.
    const edge = {
      host: 'session-gateway-sprocket-ew.a.run.app',
      'x-consola-host': LINK,
      ...EDGE_ADDED,
    };
    const grant = await signLinkGrant(keys, {
      sessionId: SESSION,
      port: PORT,
      issuedAt: Math.floor(nowMs / 1000),
    });
    const first = await ask('GET', grantPath(grant), { headers: edge });
    expect(first.status).toBe(303);
    const page = await ask('GET', '/app', { headers: { ...edge, cookie: cookieOf(first) } });
    expect(page.status).toBe(200);
    const heard = dev.heard.at(-1)?.headers;
    expect(heard?.[SANDBOX_HEADER]).toBe(SANDBOX_TOKEN);
    for (const name of ['x-consola-host', ...Object.keys(EDGE_ADDED)]) {
      expect([name, heard?.[name]]).toEqual([name, undefined]);
    }
  });
});

describe('a first visit with a grant', () => {
  it('is answered with the gateway’s cookie and the same place without the grant, the API asked for the person', async () => {
    const grant = await signLinkGrant(keys, {
      sessionId: SESSION,
      port: PORT,
      issuedAt: Math.floor(nowMs / 1000),
    });
    const answer = await ask('GET', grantPath(grant, '/app/page?tab=2'));
    expect(answer.status).toBe(303);
    expect(answer.headers.location).toBe('/app/page?tab=2');
    expect(answer.headers['cache-control']).toBe('no-store');
    expect(answer.headers['referrer-policy']).toBe('no-referrer');
    const set = answer.headers['set-cookie'] ?? [];
    expect(set).toHaveLength(1);
    expect(set[0]).toMatch(
      new RegExp(
        `^${LINK_COOKIE}=[A-Za-z0-9_-]+\\.[A-Za-z0-9_-]+; Path=/; Max-Age=3600; HttpOnly; Secure; SameSite=Lax$`,
      ),
    );
    expect(set[0]).not.toContain(grant);
    expect(api.asked.links).toEqual([{ sessionId: SESSION, port: PORT, personId: PERSON }]);
    // Nothing reached the sandbox, and nothing a session's host.
    expect(dev.heard).toEqual([]);
    expect(host.heard).toEqual([]);
    expect(answer.headers['access-control-allow-origin']).toBeUndefined();
  });

  it('never sends a visit to another host', async () => {
    const grant = await signLinkGrant(keys, {
      sessionId: SESSION,
      port: PORT,
      issuedAt: Math.floor(nowMs / 1000),
    });
    expect((await ask('GET', grantPath(grant, '//evil.test/x'))).headers.location).toBe(
      '/evil.test/x',
    );
  });

  it('is refused, the API never asked, for a grant that is not this link’s', async () => {
    const iat = Math.floor(nowMs / 1000);
    const refused = [
      'garbage',
      await signLinkGrant(makePassKeys(), { sessionId: SESSION, port: PORT, issuedAt: iat }),
      await signLinkGrant(keys, { sessionId: OTHER, port: PORT, issuedAt: iat }),
      await signLinkGrant(keys, { sessionId: SESSION, port: 3000, issuedAt: iat }),
      await signLinkGrant(keys, { sessionId: SESSION, port: PORT, issuedAt: iat - 120 }),
      await signLinkGrant(keys, { sessionId: SESSION, port: PORT, issuedAt: iat + 300 }),
      await signLinkGrant(keys, { sessionId: SESSION, port: PORT, issuedAt: iat, typ: 'JWT' }),
      await signPass(keys, { sessionId: SESSION, issuedAt: iat }),
      await signGrant(keys, { sessionId: SESSION, attachmentId: 'a', issuedAt: iat }),
    ];
    for (const grant of refused) {
      const answer = await ask('GET', grantPath(grant));
      expect(answer.status).toBe(401);
      expect(answer.headers['set-cookie']).toBeUndefined();
    }
    expect(api.asked.links).toEqual([]);
    expect(dev.heard).toEqual([]);
  });

  it('is taken by a visit alone', async () => {
    const grant = await signLinkGrant(keys, {
      sessionId: SESSION,
      port: PORT,
      issuedAt: Math.floor(nowMs / 1000),
    });
    const answer = await ask('POST', grantPath(grant), { body: 'x' });
    expect(answer.status).toBe(405);
    expect(api.asked.links).toEqual([]);
  });

  it('gives no cookie to a person the API says may not open the link, nor while it does not answer', async () => {
    api.opens = () => false;
    const iat = Math.floor(nowMs / 1000);
    const grant = await signLinkGrant(keys, { sessionId: SESSION, port: PORT, issuedAt: iat });
    const refused = await ask('GET', grantPath(grant));
    expect(refused.status).toBe(404);
    expect(refused.headers['set-cookie']).toBeUndefined();
    api.opens = () => true;
    api.linkStatus = 503;
    const other = await signLinkGrant(keys, {
      sessionId: SESSION,
      port: PORT,
      personId: 'person-2',
      issuedAt: iat,
    });
    expect((await ask('GET', grantPath(other))).status).toBe(503);
  });
});

describe('a request with the gateway’s cookie', () => {
  it('reaches the sandbox’s port with its credential, never the gateway’s cookie, and comes back as the page’s', async () => {
    const cookie = await visit();
    expect(gateway.gateway.heldCredentials()).toEqual([SANDBOX_TOKEN]);
    const answer = await ask('GET', '/assets/app.js?v=1', {
      headers: {
        cookie: `theme=dark; ${cookie}`,
        'x-forwarded-for': '203.0.113.9',
        'x-request-id': 'req-link-1',
      },
    });
    expect(answer.status).toBe(200);
    expect(answer.body).toBe('<title>Sprocket preview</title>/assets/app.js?v=1');
    expect(answer.headers['x-request-id']).toBe('req-link-1');
    const [heard] = dev.heard;
    expect(heard?.path).toBe('/assets/app.js?v=1');
    expect(heard?.headers.cookie).toBe('theme=dark');
    expect(heard?.headers['x-forwarded-for']).toBeUndefined();
    expect(heard?.headers['x-request-id']).toBeUndefined();
    // Its access line names the kind of origin alone: never the link's host, path or query.
    const line = memory.lines().find((each) => each.requestId === 'req-link-1');
    expect(line).toMatchObject({ msg: 'answered', method: 'GET', route: 'link', status: 200 });
    expect(JSON.stringify(line)).not.toContain('app.js');
    // The page's own cookie comes back; the gateway's and one for every link's host never do.
    expect(answer.headers['set-cookie']).toEqual(['preview=sprocket; Path=/']);
    expect(answer.headers.server).toBeUndefined();
    expect(answer.headers['x-e2b-port']).toBeUndefined();
    expect(answer.headers['access-control-allow-origin']).toBeUndefined();
    // The API was asked once for the visit, and the route held for the request after it.
    expect(api.asked.links).toHaveLength(1);
    expect(host.heard).toEqual([]);
  });

  it('carries a form’s body, and the page’s redirects and statuses as they are, on the link’s origin', async () => {
    const cookie = await visit();
    const posted = await ask('POST', '/form', {
      headers: { cookie, 'content-type': 'application/x-www-form-urlencoded' },
      body: 'name=sprocket',
    });
    expect(posted.status).toBe(200);
    expect(dev.heard.at(-1)).toMatchObject({ method: 'POST', body: 'name=sprocket' });
    const away = await ask('GET', '/away', { headers: { cookie } });
    expect(away.status).toBe(302);
    // Never the sandbox's own address: the same place on the link's origin.
    expect(away.headers.location).toBe('/landed');
    expect((await ask('GET', '/nothing', { headers: { cookie } })).status).toBe(204);
  });

  it('is refused for another link: another port or another session', async () => {
    const cookie = await visit();
    api.links.set(`${SESSION}:3000`, {
      url: dev.url,
      headers: { [SANDBOX_HEADER]: SANDBOX_TOKEN },
    });
    api.links.set(`${OTHER}:${PORT}`, {
      url: dev.url,
      headers: { [SANDBOX_HEADER]: SANDBOX_TOKEN },
    });
    for (const address of [`${SESSION}-3000.links.localhost`, `${OTHER}-${PORT}.links.localhost`]) {
      const answer = await ask('GET', '/', { address, headers: { cookie } });
      expect(answer.status).toBe(303);
      expect(answer.headers.location).toMatch(/^http:\/\/localhost:5175\/#\/links\//);
    }
    expect(dev.heard).toEqual([]);
  });

  it('is shut out once the API says no more, and loses its cookie', async () => {
    const cookie = await visit();
    expect((await ask('GET', '/', { headers: { cookie } })).status).toBe(200);
    api.opens = () => false;
    // Held a few seconds: the next look past them asks the API again.
    nowMs += 11_000;
    const answer = await ask('GET', '/', { headers: { cookie } });
    expect(answer.status).toBe(404);
    expect(answer.headers['set-cookie']).toEqual([
      `${LINK_COOKIE}=; Path=/; Max-Age=0; HttpOnly; Secure; SameSite=Lax`,
    ]);
    expect(dev.heard).toHaveLength(1);
  });

  it('is 503 while the API does not answer', async () => {
    const cookie = await visit();
    nowMs += 11_000;
    api.linkStatus = 503;
    expect((await ask('GET', '/', { headers: { cookie } })).status).toBe(503);
  });

  it('expires with its hour', async () => {
    const cookie = await visit();
    nowMs += 3_601_000;
    const answer = await ask('GET', '/', { headers: { cookie } });
    expect(answer.status).toBe(303);
  });

  it('is 502 when nothing answers on the port', async () => {
    const cookie = await visit();
    await dev.close();
    expect((await ask('GET', '/', { headers: { cookie } })).status).toBe(502);
  });
});

describe('a request with no cookie', () => {
  it('is sent to the web app’s page for the link when a visit, and 401 otherwise', async () => {
    const visited = await ask('GET', '/some/page');
    expect(visited.status).toBe(303);
    expect(visited.headers.location).toBe(`${WEB_URL}/#/links/${SESSION}/${PORT}`);
    expect((await ask('POST', '/api', { body: '{}' })).status).toBe(401);
    // A forged value of the gateway's cookie is no cookie.
    expect(
      (await ask('POST', '/api', { headers: { cookie: `${LINK_COOKIE}=a.b` }, body: '{}' })).status,
    ).toBe(401);
    expect(api.asked.links).toEqual([]);
    expect(dev.heard).toEqual([]);
  });
});

describe('bounds and addresses', () => {
  it('limits each person’s requests through links', async () => {
    await gateway.close();
    gateway = await start(3);
    const cookie = await visit();
    const statuses: number[] = [];
    for (let at = 0; at < 4; at += 1) {
      statuses.push((await ask('GET', '/', { headers: { cookie } })).status);
    }
    // The visit spent one; two more pass, then 429.
    expect(statuses).toEqual([200, 200, 429, 429]);
  });

  it('is 404 for a host under the links’ name that names no link, and for a socket', async () => {
    expect((await ask('GET', '/', { address: `${SESSION}.links.localhost` })).status).toBe(404);
    const refused = await new Promise<number>((resolve) => {
      const socket = new WebSocket(`ws://${LINK}:${gateway.port}/hmr`, {
        lookup: (_name: string, options: { all?: boolean }, found: (...args: unknown[]) => void) =>
          options.all
            ? found(null, [{ address: '127.0.0.1', family: 4 }])
            : found(null, '127.0.0.1', 4),
      } as WebSocket.ClientOptions);
      socket.once('unexpected-response', (_request, response) => {
        resolve(response.statusCode ?? 0);
        socket.terminate();
      });
      socket.once('open', () => resolve(101));
      socket.on('error', () => undefined);
    });
    expect(refused).toBe(404);
    expect(dev.heard).toEqual([]);
  });

  it('never serves a link at a session’s address, nor a session at a link’s', async () => {
    const cookie = await visit();
    // A session's address with a link's cookie and path: the session's rules, never the link.
    const atSession = await ask('GET', '/assets/app.js', {
      address: `${SESSION}-0000000000000000000a.sessions.localhost`,
      headers: { cookie },
    });
    expect(atSession.status).toBe(404);
    expect(dev.heard).toEqual([]);
    expect(host.heard).toEqual([]);
  });

  it('never intercepts /healthz on a sandbox-link host, while non-gateway hosts still answer 200', async () => {
    // Without a cookie, a visit to /healthz on a link host redirects to the grant page.
    const noCookie = await ask('GET', '/healthz');
    expect(noCookie.status).toBe(303);
    expect(noCookie.headers.location).toBe(`${WEB_URL}/#/links/${SESSION}/${PORT}`);
    expect(dev.heard).toEqual([]);

    // With a cookie, GET /healthz is forwarded to the sandbox dev server itself.
    const cookie = await visit();
    const proxied = await ask('GET', '/healthz', { headers: { cookie } });
    expect(proxied.status).toBe(200);
    expect(proxied.headers['content-type']).toBe('text/html');
    expect(proxied.body).toBe('<title>Sprocket preview</title>/healthz');
    expect(dev.heard).toHaveLength(1);
    expect(dev.heard[0]).toMatchObject({ method: 'GET', path: '/healthz' });

    // Invalid hosts under the links suffix stay 404 (not 200) and ask nobody.
    const askedBefore = api.asked.links.length;
    for (const address of [
      'bad.links.localhost',
      `${SESSION}.links.localhost`,
      'links.localhost',
    ]) {
      expect([address, (await ask('GET', '/healthz', { address })).status]).toEqual([address, 404]);
    }
    expect(api.asked.links).toHaveLength(askedBefore);

    // Non-gateway probe host answers 200 even when sandbox links are configured.
    const probe = await ask('GET', '/healthz', { headers: { host: '10.0.1.5:3200' } });
    expect(probe.status).toBe(200);
    expect(probe.headers['cache-control']).toBe('no-store');
    expect(JSON.parse(probe.body)).toEqual({ ok: true });
    expect(api.asked.links).toHaveLength(askedBefore);
  });
});

describe('who sent a request (fetch metadata, `Origin`, `Referer`)', () => {
  /** A page of another session's link, on the same site as every link. */
  const ANOTHER_SESSIONS_PAGE = `http://${OTHER}-3000.links.localhost:3200`;
  /** A page of this session's link on another port: its frontend calling its own server. */
  const SAME_SESSIONS_PAGE = `http://${SESSION}-3000.links.localhost:3200`;

  it('lets the link’s own page, no page and a visit reach the sandbox', async () => {
    const cookie = await visit();
    const allowed: Array<Record<string, string>> = [
      {},
      { 'sec-fetch-site': 'same-origin', 'sec-fetch-mode': 'cors' },
      { 'sec-fetch-site': 'none', 'sec-fetch-mode': 'navigate' },
      { 'sec-fetch-site': 'cross-site', 'sec-fetch-mode': 'navigate' },
      { 'sec-fetch-site': 'same-site', 'sec-fetch-mode': 'navigate', 'sec-fetch-dest': 'document' },
    ];
    for (const sent of allowed) {
      const answer = await ask('GET', '/page', { headers: { cookie, ...sent } });
      expect(answer.status, JSON.stringify(sent)).toBe(200);
    }
    expect(dev.heard).toHaveLength(5);
  });

  it('refuses another session’s page posting to the link, as the person, and reaches nothing', async () => {
    const cookie = await visit();
    const attacks: Array<{ method: string; headers: Record<string, string> }> = [
      // A form the other page submits: a navigation, but a POST.
      {
        method: 'POST',
        headers: {
          'sec-fetch-site': 'same-site',
          'sec-fetch-mode': 'navigate',
          origin: ANOTHER_SESSIONS_PAGE,
          'content-type': 'application/x-www-form-urlencoded',
        },
      },
      // Its script's fetch.
      {
        method: 'POST',
        headers: {
          'sec-fetch-site': 'same-site',
          'sec-fetch-mode': 'cors',
          origin: ANOTHER_SESSIONS_PAGE,
          'content-type': 'application/json',
        },
      },
      // Its image or script, which carries no `Origin`: read from its `Referer`.
      {
        method: 'GET',
        headers: {
          'sec-fetch-site': 'same-site',
          'sec-fetch-mode': 'no-cors',
          referer: `${ANOTHER_SESSIONS_PAGE}/steal.html`,
        },
      },
      // Its frame of the link, which could lay the other page over the link's.
      {
        method: 'GET',
        headers: {
          'sec-fetch-site': 'same-site',
          'sec-fetch-mode': 'navigate',
          'sec-fetch-dest': 'iframe',
          referer: `${ANOTHER_SESSIONS_PAGE}/`,
        },
      },
      // A fetch that hides where it came from: an opaque origin, or no referrer at all.
      {
        method: 'GET',
        headers: { 'sec-fetch-site': 'same-site', 'sec-fetch-mode': 'cors', origin: 'null' },
      },
      { method: 'GET', headers: { 'sec-fetch-site': 'same-site', 'sec-fetch-mode': 'cors' } },
      // Another site altogether, the web app included.
      {
        method: 'POST',
        headers: { 'sec-fetch-site': 'cross-site', 'sec-fetch-mode': 'cors', origin: WEB_URL },
      },
    ];
    for (const attack of attacks) {
      const answer = await ask(attack.method, '/api/delete-everything', {
        headers: { cookie, ...attack.headers },
        ...(attack.method === 'POST' ? { body: 'all=1' } : {}),
      });
      expect(answer.status, JSON.stringify(attack)).toBe(403);
      expect(answer.body.trim()).toBe('This link takes requests from its own pages alone.');
    }
    expect(dev.heard).toEqual([]);
    expect(memory.messages().join('\n')).toMatch(/a request from another site's page was refused/);
  });

  it('lets a page of the same session, on another port, call the link', async () => {
    const cookie = await visit();
    const answer = await ask('POST', '/api/save', {
      headers: {
        cookie,
        'sec-fetch-site': 'same-site',
        'sec-fetch-mode': 'cors',
        origin: SAME_SESSIONS_PAGE,
      },
      body: '{}',
    });
    expect(answer.status).toBe(200);
    expect(dev.heard.map((heard) => heard.path)).toEqual(['/api/save']);
    // Without an `Origin`, its `Referer` says the same.
    const image = await ask('GET', '/logo.png', {
      headers: {
        cookie,
        'sec-fetch-site': 'same-site',
        'sec-fetch-mode': 'no-cors',
        referer: `${SAME_SESSIONS_PAGE}/`,
      },
    });
    expect(image.status).toBe(200);
  });

  it('takes no grant from another site’s script, so the grant stays good for the visit', async () => {
    const grant = await signLinkGrant(keys, {
      sessionId: SESSION,
      port: PORT,
      issuedAt: Math.floor(nowMs / 1000),
    });
    const fetched = await ask('GET', grantPath(grant), {
      headers: {
        'sec-fetch-site': 'same-site',
        'sec-fetch-mode': 'cors',
        origin: ANOTHER_SESSIONS_PAGE,
      },
    });
    expect(fetched.status).toBe(403);
    expect(api.asked.links).toEqual([]);
    const visited = await ask('GET', grantPath(grant), {
      headers: { 'sec-fetch-site': 'cross-site', 'sec-fetch-mode': 'navigate' },
    });
    expect(visited.status).toBe(303);
  });
});

describe('a grant, once used', () => {
  it('opens the link once: the same grant again is refused, the API not asked', async () => {
    const grant = await signLinkGrant(keys, {
      sessionId: SESSION,
      port: PORT,
      issuedAt: Math.floor(nowMs / 1000),
    });
    expect((await ask('GET', grantPath(grant))).status).toBe(303);
    const asked = api.asked.links.length;
    const again = await ask('GET', grantPath(grant, '/other'));
    expect(again.status).toBe(401);
    expect(again.headers['set-cookie']).toBeUndefined();
    expect(api.asked.links).toHaveLength(asked);
    // Past its minute it is refused for its age, and is no longer kept.
    nowMs += 61_000;
    expect((await ask('GET', grantPath(grant))).status).toBe(401);
  });
});

describe('an answer still streaming', () => {
  /** Timers the test runs itself: each `after` waits in `due` until the test calls it. */
  const testTimers = () => {
    const due: Array<() => void> = [];
    const timers: Timers = {
      after(_ms, run) {
        due.push(run);
        return () => {
          const at = due.indexOf(run);
          if (at !== -1) due.splice(at, 1);
        };
      },
    };
    return { due, timers };
  };

  /** A request whose answer stays open: its first chunk, and a promise of its end. */
  function openStream(cookie: string): Promise<{ first: string; ended: Promise<string> }> {
    return new Promise((resolve, reject) => {
      const outgoing = httpRequest(
        {
          host: '127.0.0.1',
          port: gateway.port,
          method: 'GET',
          path: '/events',
          headers: { host: `${LINK}:3200`, cookie },
        },
        (incoming) => {
          const ended = new Promise<string>((done) => {
            incoming.on('end', () => done('end'));
            incoming.on('aborted', () => done('aborted'));
            incoming.on('error', () => done('error'));
            incoming.on('close', () => done('close'));
          });
          incoming.once('data', (chunk: Buffer) =>
            resolve({ first: chunk.toString('utf8'), ended }),
          );
        },
      );
      outgoing.on('error', reject);
      outgoing.end();
    });
  }

  const settle = () => new Promise((resolve) => setTimeout(resolve, 50));

  it('is cut off once its person may no longer open the link, and kept while they may', async () => {
    const { due, timers } = testTimers();
    await gateway.close();
    gateway = await start(1000, timers);
    const cookie = await visit();
    const stream = await openStream(cookie);
    expect(stream.first).toContain('data: one');
    expect(due).toHaveLength(1);

    // The next check, past the route's freshness: still open, so it goes on, checked again later.
    nowMs += 11_000;
    due.shift()?.();
    await settle();
    expect(due).toHaveLength(1);
    let over = false;
    void stream.ended.then(() => {
      over = true;
    });
    await settle();
    expect(over).toBe(false);

    // The person loses the link (narrowed, removed, or the session ended): the answer ends.
    api.opens = () => false;
    nowMs += 11_000;
    due.shift()?.();
    expect(await stream.ended).not.toBe('end');
    expect(due).toEqual([]);
  });

  it('stops being watched once it ends by itself', async () => {
    const { due, timers } = testTimers();
    await gateway.close();
    gateway = await start(1000, timers);
    const cookie = await visit();
    expect((await ask('GET', '/page', { headers: { cookie } })).status).toBe(200);
    await settle();
    expect(due).toEqual([]);
  });
});
