import { once } from 'node:events';
import { Agent, request } from 'node:http';
import type { IncomingMessage } from 'node:http';
import type { AddressInfo } from 'node:net';
import { setTimeout as wait } from 'node:timers/promises';
import { serve } from '@hono/node-server';
import { afterEach, describe, expect, it } from 'vitest';
import { startApi } from './testing/harness.js';
import type { Harness } from './testing/harness.js';

// Whom the sign-in rate limit counts (`addClientAddress`, `forwardedFor`, `trustedProxies`): each
// test sends more sign-ins than the three an address gets every ten seconds. Better Auth keeps its
// counts for the whole process, so every test has client addresses of its own.

let harness: Harness;
let close = async () => {};

afterEach(async () => {
  await close();
  close = async () => {};
  await harness.close();
});

const SIGN_IN = '/api/auth/sign-in/social';
const body = JSON.stringify({ provider: 'google', callbackURL: '/', errorCallbackURL: '/' });

const headersOf = (forwarded: string | null) => ({
  origin: harness.config.publicUrl,
  'content-type': 'application/json',
  ...(forwarded === null ? {} : { 'x-forwarded-for': forwarded }),
});

/** Starts the API, listening on loopback: its origin. */
async function listen(): Promise<string> {
  harness = await startApi();
  const server = serve({ fetch: harness.app.fetch, hostname: '127.0.0.1', port: 0 });
  await once(server, 'listening');
  close = async () => {
    server.close();
    await once(server, 'close');
  };
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

/** Starts the API, listening on loopback: what answers each sign-in sent to it over a socket. */
async function listening() {
  const url = `${await listen()}${SIGN_IN}`;
  return async (forwarded: string | null) => {
    const headers = { ...headersOf(forwarded), connection: 'close' };
    const answer = await fetch(url, { method: 'POST', headers, body });
    await answer.arrayBuffer();
    return answer.status;
  };
}

/**
 * What answers a sign-in whose connection came from `peer`: a stand-in for the socket, which a
 * test can only open from this machine.
 */
async function signInFrom(peer: string | undefined, forwarded: string | null, path = SIGN_IN) {
  const answer = await harness.app.request(
    path,
    { method: 'POST', headers: headersOf(forwarded), body },
    { incoming: { socket: { remoteAddress: peer } }, outgoing: {} },
  );
  return answer.status;
}

/** Each of `sends`, one after the other: what they answered. */
async function inTurn(sends: Array<() => Promise<number>>): Promise<number[]> {
  const statuses: number[] = [];
  for (const send of sends) statuses.push(await send());
  return statuses;
}

const four = [1, 2, 3, 4];

describe('the sign-in limit, over a socket from this machine', () => {
  it('counts the client the proxy forwarded, each apart', async () => {
    const signIn = await listening();
    expect(await inTurn(four.map(() => () => signIn('198.51.100.1')))).toEqual([
      200, 200, 200, 429,
    ]);
    expect(await signIn('198.51.100.2')).toBe(200);
  });

  it('counts the client past a hop on ::1, which is this machine too', async () => {
    const signIn = await listening();
    expect(await inTurn(four.map(() => () => signIn('198.51.100.4, ::1')))).toEqual([
      200, 200, 200, 429,
    ]);
    expect(await signIn('198.51.100.5, ::1')).toBe(200);
  });

  it('counts the client the proxy added, whatever the client wrote before it', async () => {
    const signIn = await listening();
    expect(await inTurn(four.map((n) => () => signIn(`192.0.2.${n}, 198.51.100.3`)))).toEqual([
      200, 200, 200, 429,
    ]);
  });
});

describe('a connection kept open, as a proxy keeps one', () => {
  // One connection, so a request either goes over the one before it or fails.
  const agent = new Agent({ keepAlive: true, maxSockets: 1 });
  afterEach(() => agent.destroy());

  /** Sends one request over the connection: its status, and whether the connection was kept. */
  async function send(method: string, url: string, sent = '') {
    const going = request(url, { agent, method, headers: headersOf('198.51.100.20') });
    // Before its answer, an error fails the test (`once`); after it, the next request says so.
    going.on('error', () => {});
    going.end(sent);
    const [answer] = (await once(going, 'response')) as [IncomingMessage];
    answer.resume();
    await once(answer, 'end');
    return { status: answer.statusCode, reused: going.reusedSocket };
  }

  it('outlives a large body nothing read', async () => {
    const origin = await listen();
    const large = 'x'.repeat(2_000_000);
    expect(await send('POST', `${origin}/api/auth/nope`, large)).toEqual({
      status: 404,
      reused: false,
    });
    // The server ends a connection whose body it could not clear half a second after the answer.
    await wait(1000);
    expect(await send('GET', `${origin}/api/health`)).toEqual({ status: 200, reused: true });
  });

  it('keeps a request’s method, TRACE included', async () => {
    const origin = await listen();
    expect((await send('GET', `${origin}/api/auth/get-session`)).status).toBe(200);
    expect((await send('TRACE', `${origin}/api/auth/get-session`)).status).toBe(404);
  });
});

describe('the sign-in limit, for a caller that is no trusted proxy', () => {
  it('counts the caller itself, whatever it wrote', async () => {
    harness = await startApi();
    const statuses = await inTurn(
      four.map((n) => () => signInFrom('203.0.113.50', `192.0.2.${n}`)),
    );
    expect(statuses).toEqual([200, 200, 200, 429]);
    // Writing the address of a proxy, or none, changes nothing.
    expect(await signInFrom('203.0.113.50', '192.0.2.9, 127.0.0.1')).toBe(429);
    expect(await signInFrom('203.0.113.50', null)).toBe(429);
    expect(await signInFrom('203.0.113.51', null)).toBe(200);
  });

  it('counts one whose connection has no address with every other that has none', async () => {
    harness = await startApi();
    // A path of its own: in a test, Better Auth counts a request with no client as 127.0.0.1's.
    const path = '/api/auth/sign-in/nobody';
    expect(
      await inTurn(four.map((n) => () => signInFrom(undefined, `192.0.2.${n}`, path))),
    ).toEqual([404, 404, 404, 429]);
  });
});

describe('the sign-in limit, behind TRUSTED_PROXIES', () => {
  it('counts the client the proxies forwarded, at every hop trusted', async () => {
    harness = await startApi({
      environment: { TRUSTED_PROXIES: '10.0.0.0/8, fd00::/8, 203.0.113.80' },
    });
    const peers = ['10.1.2.3', '::ffff:10.1.2.4', 'fd00::7%eth0', '203.0.113.80'];
    expect(
      await inTurn(peers.map((peer) => () => signInFrom(peer, '198.51.100.10, 10.9.9.9'))),
    ).toEqual([200, 200, 200, 429]);
    expect(await signInFrom('10.1.2.3', '198.51.100.11')).toBe(200);
  });

  it('counts a caller outside them itself', async () => {
    harness = await startApi({ environment: { TRUSTED_PROXIES: '10.0.0.0/8' } });
    expect(await inTurn(four.map((n) => () => signInFrom('11.0.0.1', `192.0.2.${n}`)))).toEqual([
      200, 200, 200, 429,
    ]);
  });
});
