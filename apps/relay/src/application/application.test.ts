import { describe, expect, it } from 'vitest';
import { LIMITS } from '../domain/limits.js';
import { fakeClock } from '../testing/fakeClock.js';
import type { CallReport, ReportAnswer, ResolveAnswer, ResolvePort, RunReach } from './ports.js';
import { createReporter } from './reporter.js';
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

  it('never keeps an answer asked before its token ended, and answers it ended', async () => {
    const clock = fakeClock();
    let ended = false;
    const asked: string[] = [];
    let answerA: ((answer: ResolveAnswer) => void) | undefined;
    const api: ResolvePort = {
      resolve(_token, server) {
        asked.push(server);
        if (ended) return Promise.resolve({ kind: 'ended' });
        // A's first ask waits, as one the API is slow to answer.
        if (server === 'linear') {
          return new Promise((resolve) => {
            answerA = resolve;
          });
        }
        return Promise.resolve({ kind: 'resolved', answer: reach(clock.now() + 60_000) });
      },
      report: async () => 'recorded',
    };
    const cache = createResolveCache(api, clock);
    const a = cache.resolve(TOKEN, 'linear');
    // While A is asked, B learns the run ended.
    ended = true;
    expect(await cache.resolve(TOKEN, 'sentry')).toEqual({ kind: 'ended' });
    // A's ask, started before the end, now answers as if the run went on: it is not believed.
    answerA?.({ kind: 'resolved', answer: reach(clock.now() + 60_000) });
    expect(await a).toEqual({ kind: 'ended' });
    // Nothing was kept: the next ask for A goes to the API, which refuses it.
    expect(await cache.resolve(TOKEN, 'linear')).toEqual({ kind: 'ended' });
    expect(asked).toEqual(['linear', 'sentry', 'linear']);
  });

  it('keeps answering a server of a token another server of it does not know', async () => {
    const clock = fakeClock();
    const api = fakeApi((_token, server) =>
      server === 'sentry'
        ? { kind: 'unknown' }
        : { kind: 'resolved', answer: reach(clock.now() + 60_000) },
    );
    const cache = createResolveCache(api, clock);
    await cache.resolve(TOKEN, SERVER);
    expect(await cache.resolve(TOKEN, 'sentry')).toEqual({ kind: 'unknown' });
    // A 404 is the one server's: `linear` is still kept, and not asked again.
    expect((await cache.resolve(TOKEN, SERVER)).kind).toBe('resolved');
    expect(api.asked.map((each) => each.server)).toEqual([SERVER, 'sentry']);
  });
});

/** A call the relay made, the `index`th of a run, to report. */
const call = (index: number): CallReport => ({
  workspaceId: 'workspace-sprocket',
  sessionId: 'session-1',
  connectionId: 'connection-linear',
  server: SERVER,
  tool: `tool_${index}`,
  startedAtMs: Date.parse('2026-11-29T09:00:00.000Z') + index,
  durationMs: 12,
  outcome: 'ok',
  refusal: null,
  responseBytes: 40,
  liveHash: null,
});

const calls = (from: number, count: number): CallReport[] =>
  Array.from({ length: count }, (_, index) => call(from + index));

describe('the reporter', () => {
  it('sends the calls every five seconds, in the order made', async () => {
    const clock = fakeClock();
    const api = fakeApi(() => ({ kind: 'unknown' }));
    const reporter = createReporter(api, clock, () => {});
    for (const each of calls(0, 3)) reporter.add(each);
    await clock.advance(LIMITS.reportEveryMs - 1);
    expect(api.reported).toEqual([]);
    await clock.advance(1);
    expect(api.reported).toEqual([calls(0, 3)]);
    // Nothing more to send: no report, and no timer left set.
    await clock.advance(LIMITS.reportEveryMs * 3);
    expect(api.reported).toHaveLength(1);
    expect(clock.pending()).toBe(0);
  });

  it('sends a full batch at once, and no more than a batch in one report', async () => {
    const clock = fakeClock();
    const api = fakeApi(() => ({ kind: 'unknown' }));
    const reporter = createReporter(api, clock, () => {});
    for (const each of calls(0, LIMITS.reportBatch + 1)) reporter.add(each);
    await clock.advance(0);
    expect(api.reported.map((batch) => batch.length)).toEqual([LIMITS.reportBatch, 1]);
    expect(api.reported.flat()).toEqual(calls(0, LIMITS.reportBatch + 1));
  });

  it('keeps the calls a report did not carry, and sends them again', async () => {
    const clock = fakeClock();
    const api = fakeApi(() => ({ kind: 'unknown' }));
    const lines: string[] = [];
    const reporter = createReporter(api, clock, (line) => lines.push(line));
    api.answerReports('unavailable');
    for (const each of calls(0, 2)) reporter.add(each);
    await clock.advance(LIMITS.reportEveryMs);
    expect(api.reported).toEqual([calls(0, 2)]);
    reporter.add(call(2));
    api.answerReports('recorded');
    await clock.advance(LIMITS.reportEveryMs);
    expect(api.reported).toEqual([calls(0, 2), calls(0, 3)]);
    await clock.advance(LIMITS.reportEveryMs);
    expect(api.reported).toHaveLength(2);
    // Said once as the API stopped taking them, once as it took them again: counts, nothing more.
    expect(lines).toEqual([
      'the API did not take a report of 2 calls; the relay keeps them and sends them again',
      'the API takes reports again',
    ]);
  });

  it('keeps 1000 calls at most while the API takes none, dropping the oldest by count', async () => {
    const clock = fakeClock();
    const api = fakeApi(() => ({ kind: 'unknown' }));
    const lines: string[] = [];
    const reporter = createReporter(api, clock, (line) => lines.push(line));
    api.answerReports('unavailable');
    for (const each of calls(0, 1005)) reporter.add(each);
    await clock.advance(LIMITS.reportEveryMs);
    api.answerReports('recorded');
    api.reported.length = 0;
    await clock.advance(LIMITS.reportEveryMs);
    expect(api.reported.flat()).toEqual(calls(5, 1000));
    expect(lines).toContain('dropped the 5 oldest calls the API has not taken, past the 1000 kept');
  });

  it('drops a report the API refused as a whole, saying how many', async () => {
    const clock = fakeClock();
    const api = fakeApi(() => ({ kind: 'unknown' }));
    const lines: string[] = [];
    const reporter = createReporter(api, clock, (line) => lines.push(line));
    api.answerReports('refused');
    for (const each of calls(0, 2)) reporter.add(each);
    await clock.advance(LIMITS.reportEveryMs);
    await clock.advance(LIMITS.reportEveryMs * 2);
    expect(api.reported).toEqual([calls(0, 2)]);
    expect(lines).toEqual(['the API refused a report of 2 calls as a whole; they are dropped']);
  });

  it('sends what it holds as it closes, and nothing after', async () => {
    const clock = fakeClock();
    const api = fakeApi(() => ({ kind: 'unknown' }));
    const reporter = createReporter(api, clock, () => {});
    for (const each of calls(0, 2)) reporter.add(each);
    await reporter.close();
    expect(api.reported).toEqual([calls(0, 2)]);
    expect(clock.pending()).toBe(0);
    reporter.add(call(9));
    await clock.advance(LIMITS.reportEveryMs);
    expect(api.reported).toHaveLength(1);
  });
});
