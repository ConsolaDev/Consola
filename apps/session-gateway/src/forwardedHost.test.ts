import { createHmac, hkdfSync } from 'node:crypto';
import { request as httpRequest } from 'node:http';
import type { IncomingHttpHeaders } from 'node:http';
import { memoryLog } from '@consola/logging/testing';
import type { MemoryLog } from '@consola/logging/testing';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import { gatewaySecrets, startGateway } from './compose.js';
import type { RunningGateway } from './compose.js';
import { loadConfig } from './config.js';
import type { GatewayConfig } from './config.js';
import { GATEWAY_SECRET, startFakeApi } from './testing/fakeApi.js';
import type { FakeApi } from './testing/fakeApi.js';
import { SANDBOX_HEADER, SANDBOX_TOKEN, startFakeHost } from './testing/fakeHost.js';
import type { FakeHost } from './testing/fakeHost.js';
import { makePassKeys, signPass } from './testing/passes.js';
import type { PassKeys } from './testing/passes.js';

// The gateway behind a proxy that names the browser's host in a header of its own
// (`FORWARDED_HOST_HEADER`), as Cloudflare's Worker does in front of Cloud Run, where every
// request's `Host` is the service's own run.app name. Started as `main.ts` starts it, between the
// stand-in host behind a locked sandbox and the stand-in API.

const SESSION = '0b6d2c1e-9d7a-4c55-8f3e-2a1b0c9d8e7f';
/** The session's address as the API makes it, under the deployment's sessions host. */
const ADDRESS = (() => {
  const key = Buffer.from(
    hkdfSync('sha256', GATEWAY_SECRET, Buffer.alloc(0), 'consola session gateway address v1', 32),
  );
  const tag = createHmac('sha256', key).update(SESSION).digest('hex').slice(0, 20);
  return `${SESSION}-${tag}.sessions.sprocket.test`;
})();
/** What Cloud Run puts in `Host`: the gateway's own service name, never a session's. */
const RUN_APP = 'session-gateway-sprocket-ew.a.run.app';
/** The header the proxy in front sets, as production names it. */
const NAMED_BY = 'x-consola-host';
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

let keys: PassKeys;
let api: FakeApi;
let host: FakeHost;
let gateway: RunningGateway | null;
let config: GatewayConfig;
let memory: MemoryLog;
let opened: WebSocket[];

async function start(forwardedHostHeader: string): Promise<void> {
  config = loadConfig({
    GATEWAY_SECRET,
    API_URL: api.apiUrl,
    SESSION_GATEWAY_URL: 'https://{session}.sessions.sprocket.test',
    PASS_PUBLIC_KEY: JSON.stringify(keys.publicJwk),
    FORWARDED_HOST_HEADER: forwardedHostHeader,
    PORT: '0',
  });
  gateway = await startGateway(config, { log: memory.log, checkEveryMs: 60_000 });
}

beforeEach(async () => {
  keys = makePassKeys();
  api = await startFakeApi();
  host = await startFakeHost();
  api.routes.set(SESSION, { hostUrl: host.hostUrl, headers: { [SANDBOX_HEADER]: SANDBOX_TOKEN } });
  memory = memoryLog({
    service: 'session-gateway',
    secrets: () => (gateway === null ? [] : gatewaySecrets(config, gateway.gateway)),
  });
  opened = [];
  gateway = null;
});

afterEach(async () => {
  for (const socket of opened) socket.terminate();
  await gateway?.close();
  await host.close();
  await api.stop();
  const said = memory.text();
  expect(said).not.toContain(GATEWAY_SECRET);
  expect(said).not.toContain(SANDBOX_TOKEN);
});

type Answer = { status: number; headers: IncomingHttpHeaders; body: string };

/** A request to the gateway as Cloud Run hands it on: `Host` its run.app name unless told. */
function ask(method: string, path: string, headers: Record<string, string>): Promise<Answer> {
  return new Promise((resolve, reject) => {
    const outgoing = httpRequest(
      {
        host: '127.0.0.1',
        port: gateway?.port,
        method,
        path,
        headers: { host: RUN_APP, ...headers },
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
    outgoing.end();
  });
}

/** A socket's upgrade through the gateway, `Host` its run.app name unless told: open, or refused. */
function socketTo(
  path: string,
  headers: Record<string, string>,
): Promise<{ socket: WebSocket } | { refused: number } | { closed: number }> {
  return new Promise((resolve) => {
    const socket = new WebSocket(`ws://127.0.0.1:${gateway?.port}${path}`, {
      headers: { host: RUN_APP, ...headers },
    });
    opened.push(socket);
    socket.once('open', () => resolve({ socket }));
    socket.once('close', (code) => resolve({ closed: code }));
    socket.once('unexpected-response', (_request, response) => {
      resolve({ refused: response.statusCode ?? 0 });
      socket.terminate();
    });
    socket.on('error', () => undefined);
  });
}

const bearer = (pass: string) => ({ authorization: `Bearer ${pass}` });

describe('with FORWARDED_HOST_HEADER', () => {
  beforeEach(() => start('X-Consola-Host'));

  it('reads it lowercased', () => {
    expect(config.forwardedHostHeader).toBe(NAMED_BY);
  });

  it("routes a request by the header while Host is the gateway's run.app name, and hands the host neither it nor what the edge added", async () => {
    const answer = await ask('GET', '/.well-known/consola/environment', {
      [NAMED_BY]: ADDRESS,
      ...EDGE_ADDED,
    });
    expect(answer.status).toBe(200);
    expect(JSON.parse(answer.body)).toMatchObject({ label: 'Consola host' });
    expect(api.asked.routes).toEqual([SESSION]);
    const heard = host.heard.at(-1);
    expect(heard?.headers[SANDBOX_HEADER]).toBe(SANDBOX_TOKEN);
    for (const name of [NAMED_BY, ...Object.keys(EDGE_ADDED)]) {
      expect([name, heard?.headers[name]]).toEqual([name, undefined]);
    }
  });

  it('routes a socket’s upgrade by the header, and relays its frames', async () => {
    const pass = await signPass(keys, { sessionId: SESSION });
    const asked = await ask('POST', '/api/auth/websocket-ticket/rpc', {
      [NAMED_BY]: ADDRESS,
      ...bearer(pass),
    });
    expect(asked.status).toBe(200);
    const { ticket } = JSON.parse(asked.body) as { ticket: string };
    const opening = await socketTo(`/ws?wsTicket=${encodeURIComponent(ticket)}`, {
      [NAMED_BY]: ADDRESS,
    });
    if (!('socket' in opening)) {
      throw new Error(`the socket did not open: ${JSON.stringify(opening)}`);
    }
    const reply = new Promise<string>((resolve) =>
      opening.socket.once('message', (data) => resolve(data.toString())),
    );
    opening.socket.send('hello');
    expect(await reply).toBe('echo:hello');
    expect(host.heard.at(-1)?.headers[NAMED_BY]).toBeUndefined();
  });

  it('refuses a request or an upgrade without the header as naming no session, even when Host names one', async () => {
    const pass = await signPass(keys, { sessionId: SESSION });
    for (const hostHeader of [RUN_APP, ADDRESS]) {
      const answer = await ask('GET', '/.well-known/consola/environment', { host: hostHeader });
      expect([hostHeader, answer.status]).toEqual([hostHeader, 404]);
      const upgrade = await socketTo('/ws?wsTicket=made-up', { host: hostHeader });
      expect([hostHeader, upgrade]).toEqual([hostHeader, { refused: 404 }]);
      const withPass = await ask('POST', '/echo', { host: hostHeader, ...bearer(pass) });
      expect([hostHeader, withPass.status]).toEqual([hostHeader, 404]);
    }
    expect(host.heard).toEqual([]);
    expect(api.asked.routes).toEqual([]);
  });

  it("answers the health check without the header, as Cloud Run's startup probe asks, and never at a session's address", async () => {
    const probe = await ask('GET', '/healthz', {});
    expect(probe.status).toBe(200);
    expect(JSON.parse(probe.body)).toEqual({ ok: true });
    const atSession = await ask('GET', '/healthz', { [NAMED_BY]: ADDRESS });
    expect(atSession.status).toBe(401);
  });

  it('refuses a header that names no host, as a Host that names none is refused', async () => {
    const answer = await ask('GET', '/.well-known/consola/environment', {
      [NAMED_BY]: 'not a host',
    });
    expect(answer.status).toBe(400);
    expect(host.heard).toEqual([]);
  });
});

describe('without FORWARDED_HOST_HEADER', () => {
  beforeEach(() => start(''));

  it('routes by Host as it always has, and the header names nothing', async () => {
    expect(config.forwardedHostHeader).toBeNull();
    const byHost = await ask('GET', '/.well-known/consola/environment', {
      host: ADDRESS,
      [NAMED_BY]: RUN_APP,
    });
    expect(byHost.status).toBe(200);
    const byHeader = await ask('GET', '/.well-known/consola/environment', { [NAMED_BY]: ADDRESS });
    expect(byHeader.status).toBe(404);
    const probe = await ask('GET', '/healthz', {});
    expect(probe.status).toBe(200);
  });
});
