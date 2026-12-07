import { memoryLog } from '@consola/logging/testing';
import { describe, expect, it } from 'vitest';
import { createGateway } from './gateway.js';
import type { GatewayPorts } from './gateway.js';
import type { HostRoute, RouteAnswer, SessionApi, SocketCheck, SocketVerdict } from './ports.js';
import { routeBook } from './routeBook.js';
import { REVOKED_CLOSE, revocations, socketWatch } from './sockets.js';
import { ticketBook, ticketRequests } from './tickets.js';

const ROUTE: HostRoute = { hostUrl: 'https://7420-sbx.e2b.app', headers: { 'x-token': 't' } };

/** A logger nobody reads. */
const quiet = () => memoryLog().log;

const clockAt = (start = 1_000_000) => {
  const clock = { now: start, nowMs: () => clock.now };
  return clock;
};

/** An API whose route answers are `answers`, in turn, each lookup recorded. */
function apiAnswering(...answers: RouteAnswer[]) {
  const asked: string[] = [];
  const api: SessionApi = {
    async route(sessionId) {
      asked.push(sessionId);
      return answers.shift() ?? { kind: 'unavailable' };
    },
    async checkSockets() {
      return [];
    },
  };
  return { api, asked };
}

describe('routeBook', () => {
  it('asks the API once for a route, and again once it is no longer fresh', async () => {
    const clock = clockAt();
    const { api, asked } = apiAnswering(
      { kind: 'route', route: ROUTE },
      { kind: 'route', route: ROUTE },
    );
    const book = routeBook({ api, clock, log: quiet() }, { freshMs: 1000 });
    expect(await book.lookup('s-1', 'pass')).toEqual({ kind: 'route', route: ROUTE });
    expect(await book.lookup('s-1', 'pass')).toEqual({ kind: 'route', route: ROUTE });
    expect(asked).toEqual(['s-1']);
    clock.now += 1000;
    await book.lookup('s-1', 'pass');
    expect(asked).toEqual(['s-1', 's-1']);
  });

  it('keeps the route it holds while the API does not answer, and drops it once the API says unknown', async () => {
    const clock = clockAt();
    const memory = memoryLog();
    const { api } = apiAnswering(
      { kind: 'route', route: ROUTE },
      { kind: 'unavailable' },
      { kind: 'unknown' },
    );
    const book = routeBook({ api, clock, log: memory.log }, { freshMs: 10 });
    await book.lookup('s-1', 'pass');
    clock.now += 10;
    expect(await book.lookup('s-1', 'pass')).toEqual({ kind: 'route', route: ROUTE });
    expect(memory.lines()).toEqual([
      expect.objectContaining({
        level: 'warn',
        msg: 'session s-1: the API did not answer; its route held is kept',
        sessionId: 's-1',
      }),
    ]);
    expect(await book.lookup('s-1', 'pass')).toEqual({ kind: 'unknown' });
  });

  it('keeps an unknown id unknown for a while, and is unavailable with nothing held', async () => {
    const clock = clockAt();
    const { api, asked } = apiAnswering({ kind: 'unknown' }, { kind: 'unavailable' });
    const book = routeBook({ api, clock, log: quiet() }, { unknownForMs: 500 });
    expect(await book.lookup('s-2', 'pass')).toEqual({ kind: 'unknown' });
    expect(await book.lookup('s-2', 'pass')).toEqual({ kind: 'unknown' });
    clock.now += 500;
    expect(await book.lookup('s-2', 'pass')).toEqual({ kind: 'unavailable' });
    expect(asked).toEqual(['s-2', 's-2']);
  });

  it('asks once for every request waiting on the same session', async () => {
    let release: (answer: RouteAnswer) => void = () => {};
    let asked = 0;
    const api: SessionApi = {
      route: () => {
        asked += 1;
        return new Promise((resolve) => {
          release = resolve;
        });
      },
      checkSockets: async () => [],
    };
    const book = routeBook({ api, clock: clockAt(), log: quiet() });
    const waiting = [
      book.lookup('s-3', 'pass'),
      book.lookup('s-3', 'pass'),
      book.lookup('s-3', 'pass'),
    ];
    release({ kind: 'route', route: ROUTE });
    expect(await Promise.all(waiting)).toEqual(
      Array.from({ length: 3 }, () => ({ kind: 'route', route: ROUTE })),
    );
    expect(asked).toBe(1);
  });

  it('limits lookups across sessions, past which an id with nothing held is limited', async () => {
    const clock = clockAt();
    const { api, asked } = apiAnswering(
      { kind: 'unknown' },
      { kind: 'unknown' },
      { kind: 'unknown' },
    );
    const book = routeBook(
      { api, clock, log: quiet() },
      { passLookupsPerSecond: 1, passLookupBurst: 2 },
    );
    expect(await book.lookup('a', 'pass')).toEqual({ kind: 'unknown' });
    expect(await book.lookup('b', 'pass')).toEqual({ kind: 'unknown' });
    expect(await book.lookup('c', 'pass')).toEqual({ kind: 'limited' });
    clock.now += 1000;
    expect(await book.lookup('c', 'pass')).toEqual({ kind: 'unknown' });
    expect(asked).toEqual(['a', 'b', 'c']);
  });

  it('holds at most its cap, the oldest dropped, and forgets or doubts a route on asking', async () => {
    const clock = clockAt();
    const answers = Array.from({ length: 5 }, (): RouteAnswer => ({ kind: 'route', route: ROUTE }));
    const { api, asked } = apiAnswering(...answers);
    const book = routeBook({ api, clock, log: quiet() }, { max: 2 });
    await book.lookup('a', 'pass');
    await book.lookup('b', 'pass');
    await book.lookup('c', 'pass');
    expect(book.size()).toBe(2);
    await book.lookup('a', 'pass');
    expect(asked).toEqual(['a', 'b', 'c', 'a']);
    book.forget('a');
    book.doubt('c');
    await book.lookup('c', 'pass');
    expect(asked).toEqual(['a', 'b', 'c', 'a', 'c']);
  });
});

describe('routeBook, by who asks', () => {
  it('never asks the API for a socket’s upgrade, which is served from a route held alone', async () => {
    const clock = clockAt();
    const { api, asked } = apiAnswering({ kind: 'route', route: ROUTE });
    const book = routeBook({ api, clock, log: quiet() }, { freshMs: 10 });
    expect(await book.lookup('s-1', 'held')).toEqual({ kind: 'unknown' });
    expect(asked).toEqual([]);
    await book.lookup('s-1', 'pass');
    clock.now += 1000;
    // Past fresh, a held route still serves an upgrade, which asks nothing.
    expect(await book.lookup('s-1', 'held')).toEqual({ kind: 'route', route: ROUTE });
    expect(asked).toEqual(['s-1']);
  });

  it('keeps the lookups of verified passes apart from what pass-less requests spend', async () => {
    const clock = clockAt();
    const unknown: RouteAnswer = { kind: 'unknown' };
    const { api, asked } = apiAnswering(unknown, unknown, unknown, unknown, unknown);
    const book = routeBook(
      { api, clock, log: quiet() },
      {
        addressLookupsPerSecond: 1,
        addressLookupBurst: 2,
        passLookupsPerSecond: 1,
        passLookupBurst: 2,
      },
    );
    // Pass-less requests drain their own budget...
    expect(await book.lookup('a', 'address')).toEqual({ kind: 'unknown' });
    expect(await book.lookup('b', 'address')).toEqual({ kind: 'unknown' });
    expect(await book.lookup('c', 'address')).toEqual({ kind: 'limited' });
    // ...and a verified pass still gets its lookup.
    expect(await book.lookup('c', 'pass')).toEqual({ kind: 'unknown' });
    expect(await book.lookup('d', 'pass')).toEqual({ kind: 'unknown' });
    expect(asked).toEqual(['a', 'b', 'c', 'd']);
  });
});

describe('ticketBook', () => {
  it('opens a socket once per ticket, while it lasts, the oldest dropped past its cap', () => {
    const clock = clockAt();
    const book = ticketBook(clock, { lifetimeMs: 1000, max: 2 });
    const owner = { sessionId: 's-1', personId: 'p-1', passExpiresAt: 2000 };
    book.record('t-1', owner);
    expect(book.take('t-1')).toEqual(owner);
    expect(book.take('t-1')).toBeNull();
    book.record('t-2', owner);
    clock.now += 1000;
    expect(book.take('t-2')).toBeNull();
    book.record('t-3', owner);
    book.record('t-4', owner);
    book.record('t-5', owner);
    expect(book.take('t-3')).toBeNull();
    expect(book.take('t-5')).toEqual(owner);
    expect(book.take('')).toBeNull();
  });
});

describe('ticketBook, per person', () => {
  it('drops only the asker’s own oldest tickets, never another person’s', () => {
    const clock = clockAt();
    const book = ticketBook(clock, { perPerson: 2, max: 100 });
    const theirs = { sessionId: 's-1', personId: 'p-other', passExpiresAt: 2000 };
    const mine = { sessionId: 's-1', personId: 'p-loop', passExpiresAt: 2000 };
    book.record('their-ticket', theirs);
    for (let n = 0; n < 50; n += 1) book.record(`mine-${n}`, mine);
    expect(book.size()).toBe(3);
    expect(book.take('their-ticket')).toEqual(theirs);
    expect(book.take('mine-48')).toEqual(mine);
    expect(book.take('mine-49')).toEqual(mine);
    expect(book.take('mine-47')).toBeNull();
  });

  it('counts a person’s tickets per session, and keeps the global cap as a last resort', () => {
    const clock = clockAt();
    const book = ticketBook(clock, { perPerson: 2, max: 3 });
    const owner = (sessionId: string, personId: string) => ({
      sessionId,
      personId,
      passExpiresAt: 2000,
    });
    book.record('a', owner('s-1', 'p-1'));
    book.record('b', owner('s-2', 'p-1'));
    book.record('c', owner('s-1', 'p-2'));
    book.record('d', owner('s-2', 'p-2'));
    expect(book.size()).toBe(3);
    expect(book.take('a')).toBeNull();
    expect(book.take('b')).toEqual(owner('s-2', 'p-1'));
  });
});

describe('ticketRequests', () => {
  it('limit each person’s ticket requests, apart from everyone else’s', () => {
    const clock = clockAt();
    const asks = ticketRequests(clock, { perSecond: 1, burst: 3 });
    expect([asks.allow('p-1'), asks.allow('p-1'), asks.allow('p-1')]).toEqual([true, true, true]);
    expect(asks.allow('p-1')).toBe(false);
    expect(asks.allow('p-2')).toBe(true);
    clock.now += 1000;
    expect(asks.allow('p-1')).toBe(true);
  });
});

describe('revocations', () => {
  it('refuse a pair for a while, then let it be', () => {
    const clock = clockAt();
    const refused = revocations(clock, { forMs: 1000 });
    const pair = { sessionId: 's-1', personId: 'p-1' };
    refused.revoke(pair);
    expect(refused.isRevoked(pair)).toBe(true);
    expect(refused.isRevoked({ sessionId: 's-1', personId: 'p-2' })).toBe(false);
    clock.now += 1000;
    expect(refused.isRevoked(pair)).toBe(false);
  });
});

describe('socketWatch', () => {
  function watching(verdict: (check: SocketCheck) => boolean | 'fail') {
    const calls: SocketCheck[][] = [];
    const memory = memoryLog();
    const revoked: SocketCheck[] = [];
    const forgotten: string[] = [];
    const api: SessionApi = {
      route: async () => ({ kind: 'unknown' }),
      async checkSockets(checks): Promise<readonly SocketVerdict[]> {
        calls.push([...checks]);
        if (checks.some((check) => verdict(check) === 'fail')) throw new Error('down');
        return checks.map((check) => ({ ...check, keep: verdict(check) === true }));
      },
    };
    const watch = socketWatch(
      { api, clock: clockAt(), log: memory.log },
      { revoke: (pair) => revoked.push(pair), forget: (id) => forgotten.push(id) },
      2,
    );
    const closed: string[] = [];
    const hold = (sessionId: string, personId: string, name: string) =>
      watch.hold({
        sessionId,
        personId,
        close: (code, reason) => closed.push(`${name} ${code} ${reason}`),
      });
    return { watch, calls, memory, revoked, forgotten, closed, hold };
  }

  it('asks about each pair once, in batches, and closes every socket of a refused pair', async () => {
    const w = watching((check) => check.personId !== 'p-2');
    w.hold('s-1', 'p-1', 'a');
    w.hold('s-1', 'p-1', 'b');
    w.hold('s-1', 'p-2', 'c');
    w.hold('s-2', 'p-1', 'd');
    await w.watch.check();
    expect(w.calls).toEqual([
      [
        { sessionId: 's-1', personId: 'p-1' },
        { sessionId: 's-1', personId: 'p-2' },
      ],
      [{ sessionId: 's-2', personId: 'p-1' }],
    ]);
    expect(w.closed).toEqual([`c ${REVOKED_CLOSE.code} ${REVOKED_CLOSE.reason}`]);
    expect(w.revoked).toEqual([{ sessionId: 's-1', personId: 'p-2', keep: false }]);
    expect(w.forgotten).toEqual(['s-1']);
    expect(w.watch.count()).toBe(3);
  });

  it('keeps every socket while the API does not answer, and says so once', async () => {
    let down = true;
    const w = watching(() => (down ? 'fail' : true));
    w.hold('s-1', 'p-1', 'a');
    await w.watch.check();
    await w.watch.check();
    expect(w.closed).toEqual([]);
    expect(w.memory.lines()).toEqual([
      expect.objectContaining({
        level: 'warn',
        msg: 'the API did not answer the sockets check; every socket is kept',
        err: expect.objectContaining({ message: 'down' }),
      }),
    ]);
    down = false;
    await w.watch.check();
    expect(w.memory.messages().at(-1)).toBe('the API answers the sockets check again');
  });

  it('asks nothing with no socket held, and nothing more of one released', async () => {
    const w = watching(() => true);
    await w.watch.check();
    const release = w.hold('s-1', 'p-1', 'a');
    release();
    await w.watch.check();
    expect(w.calls).toEqual([]);
  });

  it('closes every socket as the gateway stops', () => {
    const w = watching(() => true);
    w.hold('s-1', 'p-1', 'a');
    w.watch.closeAll(1001, 'The gateway is restarting.');
    expect(w.closed).toEqual(['a 1001 The gateway is restarting.']);
    expect(w.watch.count()).toBe(0);
  });
});

const SESSION = '0b6d2c1e-9d7a-4c55-8f3e-2a1b0c9d8e7f';
const TAG = '0123456789abcdef0123';

/** A gateway on stand-ins, `overrides` in their place, every call to one counted. */
function makeGateway(overrides: Partial<GatewayPorts> = {}) {
  let calls = 0;
  // As the ring makes it: every sandbox credential the gateway holds is scrubbed from each line.
  const memory = memoryLog({
    service: 'session-gateway',
    secrets: () => gateway.heldCredentials(),
  });
  const ports: GatewayPorts = {
    api: {
      route: async () => {
        calls += 1;
        return { kind: 'unknown' };
      },
      checkSockets: async () => {
        calls += 1;
        return [];
      },
    },
    passes: {
      verify: async () => {
        calls += 1;
        return null;
      },
    },
    addresses: {
      verify: async (sessionId, tag) => sessionId === SESSION && tag === TAG,
    },
    upstream: {
      send: async () => {
        calls += 1;
        return new Response(null, { status: 200 });
      },
    },
    documents: {
      appDocument: async () => {
        calls += 1;
        return { kind: 'unknown' };
      },
    },
    grants: {
      verify: async () => {
        calls += 1;
        return null;
      },
    },
    links: {
      route: async () => {
        calls += 1;
        return { kind: 'refused' };
      },
    },
    linkGrants: {
      verify: async () => {
        calls += 1;
        return null;
      },
    },
    cookies: {
      make: async () => 'cookie',
      read: async () => null,
    },
    clock: clockAt(),
    timers: { after: () => () => undefined },
    log: memory.log,
    ...overrides,
  };
  const gateway = createGateway(ports, {
    hostSuffix: '.sessions.example.com',
    appDocuments: { hostSuffix: '.apps.example.com', webOrigin: 'https://app.example.com' },
    links: { hostSuffix: '.links.example.net', webOrigin: 'https://app.example.com' },
  });
  return {
    gateway,
    memory,
    get calls() {
      return calls;
    },
  };
}

describe('createGateway logs', () => {
  const ADDRESS = `http://${SESSION}-${TAG}.sessions.example.com`;
  const CREDENTIAL = 'e2b-traffic-token-of-sprocket-catalog-portal';
  const GRANT = 'eyJhbGciOiJFZERTQSJ9.eyJzdWIiOiJwZXJzb24tMSJ9.c3Byb2NrZXQ';
  const routed = (headers: Record<string, string>): Partial<GatewayPorts> => ({
    api: {
      route: async () => ({
        kind: 'route',
        route: { hostUrl: 'https://7420-sbx.e2b.app', headers },
      }),
      checkSockets: async () => [],
    },
  });

  it("logs a host's failure as its cause, with the sandbox's credential and a grant it quotes scrubbed", async () => {
    const state = makeGateway({
      ...routed({ 'x-sandbox-token': CREDENTIAL }),
      upstream: {
        send: async () => {
          throw new Error(
            `connect to https://7420-sbx.e2b.app/doc?grant=${GRANT} failed, sent ${CREDENTIAL}`,
          );
        },
      },
    });
    const response = await state.gateway.handle(
      new Request(`${ADDRESS}/.well-known/consola/environment`),
    );
    expect(response.status).toBe(502);
    expect(state.memory.lines()).toEqual([
      expect.objectContaining({
        level: 'warn',
        msg: `session ${SESSION}: its host did not answer`,
        sessionId: SESSION,
        err: expect.objectContaining({
          type: 'Error',
          message: 'connect to https://7420-sbx.e2b.app/doc?[redacted] failed, sent [redacted]',
          stack: expect.stringContaining('failed, sent [redacted]'),
        }),
      }),
    ]);
    expect(state.memory.text()).not.toContain(CREDENTIAL);
    expect(state.memory.text()).not.toContain(GRANT);
  });

  it('holds a sandbox credential as long as it holds its route', async () => {
    const state = makeGateway(routed({ 'x-sandbox-token': CREDENTIAL }));
    expect(state.gateway.heldCredentials()).toEqual([]);
    await state.gateway.handle(new Request(`${ADDRESS}/.well-known/consola/environment`));
    expect(state.gateway.heldCredentials()).toEqual([CREDENTIAL]);
  });

  it('names the kind of origin a request is at, and nothing for a health probe', () => {
    const state = makeGateway();
    const routeOf = (url: string) => state.gateway.accessRouteOf(new Request(url));
    expect(routeOf(`${ADDRESS}/anything?x=1`)).toBe('session');
    expect(routeOf(`http://${SESSION}-${TAG}.apps.example.com/doc`)).toBe('app');
    expect(routeOf(`http://${SESSION}-3000.links.example.net/`)).toBe('link');
    expect(routeOf('http://elsewhere.example.org/anything?x=1')).toBe('other');
    expect(
      state.gateway.accessRouteOf(new Request('http://10.0.1.5/healthz', { method: 'POST' })),
    ).toBe('other');
    expect(routeOf('http://10.0.1.5:3200/healthz')).toBeNull();
  });
});

describe('createGateway healthz', () => {
  it('answers GET /healthz on non-gateway hosts with no API calls or logs', async () => {
    const state = makeGateway();
    for (const url of [
      'http://10.0.1.5:3200/healthz',
      'http://127.0.0.1:3200/healthz',
      'http://localhost:3200/healthz',
      'http://[::1]:3200/healthz',
      'http://session-gateway.default.svc.cluster.local:3200/healthz',
    ]) {
      const response = await state.gateway.handle(new Request(url));
      expect([url, response.status]).toEqual([url, 200]);
      expect(response.headers.get('content-type')).toBe('application/json');
      expect(response.headers.get('cache-control')).toBe('no-store');
      expect(await response.json()).toEqual({ ok: true });
    }
    expect(state.calls).toBe(0);
    expect(state.memory.lines()).toEqual([]);
  });

  it('returns 404 for non-GET methods and WebSocket upgrades on /healthz', async () => {
    const state = makeGateway();
    for (const method of ['POST', 'HEAD', 'OPTIONS']) {
      const response = await state.gateway.handle(
        new Request('http://10.0.1.5:3200/healthz', { method }),
      );
      expect([method, response.status]).toEqual([method, 404]);
    }
    const upgrade = await state.gateway.upgrade(new Request('http://10.0.1.5:3200/healthz'));
    expect(upgrade.kind).toBe('refuse');
    if (upgrade.kind === 'refuse') expect(upgrade.response.status).toBe(404);
    expect(state.calls).toBe(0);
  });

  it('never intercepts /healthz on session, app-document, or sandbox-link hosts', async () => {
    const state = makeGateway();
    const cases: Array<[string, number]> = [
      [`http://${SESSION}-${TAG}.sessions.example.com/healthz`, 401],
      [`http://${SESSION}-00000000000000000000.sessions.example.com/healthz`, 404],
      ['http://bad.sessions.example.com/healthz', 404],
      ['http://sessions.example.com/healthz', 404],
      [`http://${SESSION}-${TAG}.apps.example.com/healthz`, 401],
      [`http://${SESSION}-00000000000000000000.apps.example.com/healthz`, 404],
      ['http://bad.apps.example.com/healthz', 404],
      ['http://apps.example.com/healthz', 404],
      [`http://${SESSION}-5173.links.example.net/healthz`, 303],
      ['http://bad.links.example.net/healthz', 404],
      ['http://links.example.net/healthz', 404],
    ];
    for (const [url, expectedStatus] of cases) {
      const response = await state.gateway.handle(new Request(url));
      expect([url, response.status]).toEqual([url, expectedStatus]);
    }
    expect(state.calls).toBe(0);
  });
});
