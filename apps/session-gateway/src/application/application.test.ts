import { describe, expect, it } from 'vitest';
import type { HostRoute, RouteAnswer, SessionApi, SocketCheck, SocketVerdict } from './ports.js';
import { routeBook } from './routeBook.js';
import { REVOKED_CLOSE, revocations, socketWatch } from './sockets.js';
import { ticketBook } from './tickets.js';

const ROUTE: HostRoute = { hostUrl: 'https://7420-sbx.e2b.app', headers: { 'x-token': 't' } };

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
    const book = routeBook({ api, clock, log: () => {} }, { freshMs: 1000 });
    expect(await book.lookup('s-1')).toEqual({ kind: 'route', route: ROUTE });
    expect(await book.lookup('s-1')).toEqual({ kind: 'route', route: ROUTE });
    expect(asked).toEqual(['s-1']);
    clock.now += 1000;
    await book.lookup('s-1');
    expect(asked).toEqual(['s-1', 's-1']);
  });

  it('keeps the route it holds while the API does not answer, and drops it once the API says unknown', async () => {
    const clock = clockAt();
    const lines: string[] = [];
    const { api } = apiAnswering(
      { kind: 'route', route: ROUTE },
      { kind: 'unavailable' },
      { kind: 'unknown' },
    );
    const book = routeBook({ api, clock, log: (line) => lines.push(line) }, { freshMs: 10 });
    await book.lookup('s-1');
    clock.now += 10;
    expect(await book.lookup('s-1')).toEqual({ kind: 'route', route: ROUTE });
    expect(lines).toEqual(['session s-1: the API did not answer; its route held is kept']);
    expect(await book.lookup('s-1')).toEqual({ kind: 'unknown' });
  });

  it('keeps an unknown id unknown for a while, and is unavailable with nothing held', async () => {
    const clock = clockAt();
    const { api, asked } = apiAnswering({ kind: 'unknown' }, { kind: 'unavailable' });
    const book = routeBook({ api, clock, log: () => {} }, { unknownForMs: 500 });
    expect(await book.lookup('s-2')).toEqual({ kind: 'unknown' });
    expect(await book.lookup('s-2')).toEqual({ kind: 'unknown' });
    clock.now += 500;
    expect(await book.lookup('s-2')).toEqual({ kind: 'unavailable' });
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
    const book = routeBook({ api, clock: clockAt(), log: () => {} });
    const waiting = [book.lookup('s-3'), book.lookup('s-3'), book.lookup('s-3')];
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
    const book = routeBook({ api, clock, log: () => {} }, { lookupsPerSecond: 1, lookupBurst: 2 });
    expect(await book.lookup('a')).toEqual({ kind: 'unknown' });
    expect(await book.lookup('b')).toEqual({ kind: 'unknown' });
    expect(await book.lookup('c')).toEqual({ kind: 'limited' });
    clock.now += 1000;
    expect(await book.lookup('c')).toEqual({ kind: 'unknown' });
    expect(asked).toEqual(['a', 'b', 'c']);
  });

  it('holds at most its cap, the oldest dropped, and forgets or doubts a route on asking', async () => {
    const clock = clockAt();
    const answers = Array.from({ length: 5 }, (): RouteAnswer => ({ kind: 'route', route: ROUTE }));
    const { api, asked } = apiAnswering(...answers);
    const book = routeBook({ api, clock, log: () => {} }, { max: 2 });
    await book.lookup('a');
    await book.lookup('b');
    await book.lookup('c');
    expect(book.size()).toBe(2);
    await book.lookup('a');
    expect(asked).toEqual(['a', 'b', 'c', 'a']);
    book.forget('a');
    book.doubt('c');
    await book.lookup('c');
    expect(asked).toEqual(['a', 'b', 'c', 'a', 'c']);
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
    const lines: string[] = [];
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
      { api, clock: clockAt(), log: (line) => lines.push(line) },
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
    return { watch, calls, lines, revoked, forgotten, closed, hold };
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
    expect(w.lines).toEqual(['the API did not answer the sockets check; every socket is kept']);
    down = false;
    await w.watch.check();
    expect(w.lines.at(-1)).toBe('the API answers the sockets check again');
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
