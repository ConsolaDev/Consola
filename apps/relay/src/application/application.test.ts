import { describe, expect, it } from 'vitest';
import { LIMITS } from '../domain/limits.js';
import { fakeClock } from '../testing/fakeClock.js';
import type { CallReport, ReportAnswer, ResolveAnswer, ResolvePort, RunReach } from './ports.js';
import { createResolveCache } from './resolveCache.js';

/**
 * The run door's use cases with fakes for every port: an API whose answers a test sets, an
 * upstream a test writes, and a clock it moves by hand. Nothing here opens a socket.
 */

const TOKEN = 'run-token-sprocket-0123456789abcdefghijklmnop';
const SERVER = 'linear';

/** What the API answers for a run of `sprocket` on `linear`, until `untilMs`. */
const reach = (untilMs: number, overrides: Partial<RunReach> = {}): RunReach => ({
  sessionId: 'session-1',
  workspaceId: 'workspace-sprocket',
  factoryId: 'factory-catalog-portal',
  connectionId: 'connection-linear',
  url: 'https://mcp.sprocket.example/mcp',
  headers: { authorization: 'Bearer sk-sprocket-0123456789' },
  tools: ['list_issues', 'get_issue'],
  untilMs,
  ...overrides,
});

/** An API whose answer to every resolve is `answer`, counting what it is asked. */
function fakeApi(answer: (token: string, server: string) => ResolveAnswer) {
  const asked: Array<{ token: string; server: string }> = [];
  const reported: CallReport[][] = [];
  let reportAnswer: ReportAnswer = 'recorded';
  const api: ResolvePort & {
    asked: typeof asked;
    reported: typeof reported;
    answerReports(next: ReportAnswer): void;
  } = {
    asked,
    reported,
    answerReports(next) {
      reportAnswer = next;
    },
    async resolve(token, server) {
      asked.push({ token, server });
      return answer(token, server);
    },
    async report(calls) {
      reported.push([...calls]);
      return reportAnswer;
    },
  };
  return api;
}

describe('the resolve cache', () => {
  it('keeps a resolve for 60 seconds and drops it on unknown', async () => {
    const clock = fakeClock();
    let next: ResolveAnswer = {
      kind: 'resolved',
      answer: reach(clock.now() + 60_000),
    };
    const api = fakeApi(() => next);
    const cache = createResolveCache(api, clock);

    expect(await cache.resolve(TOKEN, SERVER)).toEqual(next);
    await clock.advance(LIMITS.resolveCacheMs - 1);
    expect((await cache.resolve(TOKEN, SERVER)).kind).toBe('resolved');
    expect(api.asked).toHaveLength(1);

    // Past its keeping, it asks again, and a 404 drops what it kept.
    await clock.advance(1);
    next = { kind: 'unknown' };
    expect(await cache.resolve(TOKEN, SERVER)).toEqual({ kind: 'unknown' });
    expect(api.asked).toHaveLength(2);
    // Nothing is kept now: even with the API down, the old answer is not served.
    next = { kind: 'unavailable' };
    expect(await cache.resolve(TOKEN, SERVER)).toEqual({ kind: 'unavailable' });
    expect(api.asked).toHaveLength(3);
  });

  it('keeps an answer no longer than its own until, nor than 60 seconds', async () => {
    const clock = fakeClock();
    const api = fakeApi(() => ({ kind: 'resolved', answer: reach(clock.now() + 10_000) }));
    const cache = createResolveCache(api, clock);
    await cache.resolve(TOKEN, SERVER);
    await clock.advance(9999);
    await cache.resolve(TOKEN, SERVER);
    expect(api.asked).toHaveLength(1);
    await clock.advance(1);
    await cache.resolve(TOKEN, SERVER);
    expect(api.asked).toHaveLength(2);

    // An `until` far ahead (a clock that runs behind the API's) is kept 60 seconds at most.
    const later = fakeApi(() => ({ kind: 'resolved', answer: reach(clock.now() + 3_600_000) }));
    const capped = createResolveCache(later, clock);
    await capped.resolve(TOKEN, SERVER);
    await clock.advance(LIMITS.resolveCacheMs);
    await capped.resolve(TOKEN, SERVER);
    expect(later.asked).toHaveLength(2);
  });

  it('asks again for an answer already past its until, keeping nothing', async () => {
    const clock = fakeClock();
    const api = fakeApi(() => ({ kind: 'resolved', answer: reach(clock.now() - 1) }));
    const cache = createResolveCache(api, clock);
    expect((await cache.resolve(TOKEN, SERVER)).kind).toBe('resolved');
    await cache.resolve(TOKEN, SERVER);
    expect(api.asked).toHaveLength(2);
  });

  it('serves a kept answer while the API is down only until its until, never past it', async () => {
    const clock = fakeClock();
    let next: ResolveAnswer = { kind: 'resolved', answer: reach(clock.now() + 60_000) };
    const api = fakeApi(() => next);
    const cache = createResolveCache(api, clock);
    await cache.resolve(TOKEN, SERVER);
    next = { kind: 'unavailable' };
    // Past its keeping and its until alike (they are the same minute): the API's silence
    // grants nothing.
    await clock.advance(60_000);
    expect(await cache.resolve(TOKEN, SERVER)).toEqual({ kind: 'unavailable' });

    // Kept for less than its until (the API's clock runs ahead): served until the until.
    const ahead = fakeApi(() => next);
    next = { kind: 'resolved', answer: reach(clock.now() + 90_000) };
    const served = createResolveCache(ahead, clock);
    const first = await served.resolve(TOKEN, SERVER);
    next = { kind: 'unavailable' };
    await clock.advance(LIMITS.resolveCacheMs);
    expect(await served.resolve(TOKEN, SERVER)).toEqual(first);
    await clock.advance(30_000);
    expect(await served.resolve(TOKEN, SERVER)).toEqual({ kind: 'unavailable' });
  });

  it('drops every server of a token the API says ended', async () => {
    const clock = fakeClock();
    let ended = false;
    const api = fakeApi((_token, server) =>
      ended && server === SERVER
        ? { kind: 'ended' }
        : { kind: 'resolved', answer: reach(clock.now() + 60_000) },
    );
    const cache = createResolveCache(api, clock);
    await cache.resolve(TOKEN, SERVER);
    await cache.resolve(TOKEN, 'sentry');
    await cache.resolve('another-token-of-another-run-0123456789', 'sentry');
    expect(api.asked).toHaveLength(3);
    await clock.advance(LIMITS.resolveCacheMs);
    ended = true;
    expect(await cache.resolve(TOKEN, SERVER)).toEqual({ kind: 'ended' });
    // `sentry` was kept for the same token: it is asked again, not served.
    await cache.resolve(TOKEN, 'sentry');
    expect(api.asked.at(-1)).toEqual({ token: TOKEN, server: 'sentry' });
    expect(api.asked).toHaveLength(5);
  });

  it('asks once for a token many requests ask at the same time', async () => {
    const clock = fakeClock();
    const api = fakeApi(() => ({ kind: 'resolved', answer: reach(clock.now() + 60_000) }));
    const cache = createResolveCache(api, clock);
    const answers = await Promise.all([1, 2, 3].map(() => cache.resolve(TOKEN, SERVER)));
    expect(answers.map((answer) => answer.kind)).toEqual(['resolved', 'resolved', 'resolved']);
    expect(api.asked).toHaveLength(1);
  });

  it('passes reports through as they are', async () => {
    const clock = fakeClock();
    const api = fakeApi(() => ({ kind: 'unknown' }));
    const cache = createResolveCache(api, clock);
    api.answerReports('refused');
    expect(await cache.report([])).toBe('refused');
    expect(api.reported).toEqual([[]]);
  });
});
