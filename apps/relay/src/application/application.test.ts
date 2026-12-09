import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { memoryLog } from '@consola/logging/testing';
import { LIMITS } from '../domain/limits.js';
import { canonicalToolsJson } from '../domain/tools.js';
import type { ToolDefinition } from '../domain/tools.js';
import { RUN_WORDS, UPSTREAM_WORDS, UpstreamFailed, refusalWords } from '../domain/words.js';
import { fakeClock } from '../testing/fakeClock.js';
import type { FakeClock } from '../testing/fakeClock.js';
import type {
  CallReport,
  CallResult,
  Progress,
  ReadResult,
  ReportAnswer,
  ResolveAnswer,
  ResolvePort,
  RunReach,
  Upstream,
  UpstreamEvents,
  UpstreamOpener,
  UpstreamTarget,
} from './ports.js';
import { probe } from './probe.js';
import { createReporter } from './reporter.js';
import { createResolveCache } from './resolveCache.js';
import { Refusal, createRunDoor } from './runDoor.js';
import type { RunSession } from './runDoor.js';

/**
 * The run door's use cases with fakes for every port: an API whose answers a test sets, an
 * upstream a test writes, and a clock it moves by hand. Nothing here opens a socket.
 */

const sha256 = (text: string) => createHash('sha256').update(text).digest('hex');
const TOKEN = 'run-token-sprocket-0123456789abcdefghijklmnop';
/** Another run's token. */
const OTHER_TOKEN = 'run-token-sprocket-zyxwvutsrqponmlkjihgfedcba';
/** Another agent's token, of the same run as `TOKEN`. */
const SIBLING_TOKEN = 'run-token-sprocket-sibling-0123456789abcdefgh';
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
  auth: 'api_key',
  untilMs,
  ...overrides,
});

/** An API whose answer to every resolve is `answer`, counting what it is asked. */
function fakeApi(answer: (token: string, server: string, refused?: string) => ResolveAnswer) {
  const asked: Array<{ token: string; server: string; refused?: string }> = [];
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
    async resolve(token, server, refused) {
      asked.push({ token, server, ...(refused === undefined ? {} : { refused }) });
      return answer(token, server, refused);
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
    const cache = createResolveCache(api, clock, sha256);

    expect(await cache.resolve(TOKEN, SERVER)).toEqual(next);
    await clock.advance(LIMITS.resolveCacheMs - 1);
    expect((await cache.resolve(TOKEN, SERVER)).kind).toBe('resolved');
    expect(api.asked).toHaveLength(1);

    // Past its keeping, it asks again, and a 404 drops what it kept.
    await clock.advance(1);
    next = { kind: 'unknown' };
    expect(await cache.resolve(TOKEN, SERVER)).toEqual({ kind: 'unknown' });
    expect(api.asked).toHaveLength(2);
    // The 404 is kept a few seconds, so a token nobody has costs the API one ask.
    next = { kind: 'unavailable' };
    expect(await cache.resolve(TOKEN, SERVER)).toEqual({ kind: 'unknown' });
    expect(api.asked).toHaveLength(2);
    // Past them nothing is kept: even with the API down, the old answer is not served.
    await clock.advance(LIMITS.unknownKeptMs);
    expect(await cache.resolve(TOKEN, SERVER)).toEqual({ kind: 'unavailable' });
    expect(api.asked).toHaveLength(3);
  });

  it('keeps an answer no longer than its own until, nor than 60 seconds', async () => {
    const clock = fakeClock();
    const api = fakeApi(() => ({ kind: 'resolved', answer: reach(clock.now() + 10_000) }));
    const cache = createResolveCache(api, clock, sha256);
    await cache.resolve(TOKEN, SERVER);
    await clock.advance(9999);
    await cache.resolve(TOKEN, SERVER);
    expect(api.asked).toHaveLength(1);
    await clock.advance(1);
    await cache.resolve(TOKEN, SERVER);
    expect(api.asked).toHaveLength(2);

    // An `until` far ahead (a clock that runs behind the API's) is kept 60 seconds at most.
    const later = fakeApi(() => ({ kind: 'resolved', answer: reach(clock.now() + 3_600_000) }));
    const capped = createResolveCache(later, clock, sha256);
    await capped.resolve(TOKEN, SERVER);
    await clock.advance(LIMITS.resolveCacheMs);
    await capped.resolve(TOKEN, SERVER);
    expect(later.asked).toHaveLength(2);
  });

  it('asks again for an answer already past its until, keeping nothing', async () => {
    const clock = fakeClock();
    const api = fakeApi(() => ({ kind: 'resolved', answer: reach(clock.now() - 1) }));
    const cache = createResolveCache(api, clock, sha256);
    expect((await cache.resolve(TOKEN, SERVER)).kind).toBe('resolved');
    await cache.resolve(TOKEN, SERVER);
    expect(api.asked).toHaveLength(2);
  });

  it('serves a kept answer while the API is down only until its until, never past it', async () => {
    const clock = fakeClock();
    let next: ResolveAnswer = { kind: 'resolved', answer: reach(clock.now() + 60_000) };
    const api = fakeApi(() => next);
    const cache = createResolveCache(api, clock, sha256);
    await cache.resolve(TOKEN, SERVER);
    next = { kind: 'unavailable' };
    // Past its keeping and its until alike (they are the same minute): the API's silence
    // grants nothing.
    await clock.advance(60_000);
    expect(await cache.resolve(TOKEN, SERVER)).toEqual({ kind: 'unavailable' });

    // Kept for less than its until (the API's clock runs ahead): served until the until.
    const ahead = fakeApi(() => next);
    next = { kind: 'resolved', answer: reach(clock.now() + 90_000) };
    const served = createResolveCache(ahead, clock, sha256);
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
        ? { kind: 'ended', run: null }
        : { kind: 'resolved', answer: reach(clock.now() + 60_000) },
    );
    const cache = createResolveCache(api, clock, sha256);
    await cache.resolve(TOKEN, SERVER);
    await cache.resolve(TOKEN, 'sentry');
    await cache.resolve('another-token-of-another-run-0123456789', 'sentry');
    expect(api.asked).toHaveLength(3);
    await clock.advance(LIMITS.resolveCacheMs);
    ended = true;
    expect(await cache.resolve(TOKEN, SERVER)).toEqual({ kind: 'ended', run: null });
    // `sentry` was kept for the same token: it is asked again, not served.
    await cache.resolve(TOKEN, 'sentry');
    expect(api.asked.at(-1)).toEqual({ token: TOKEN, server: 'sentry' });
    expect(api.asked).toHaveLength(5);
  });

  it('drops what it kept for every token of a run the API says ended, and no other run’s', async () => {
    const clock = fakeClock();
    let ended = false;
    const api = fakeApi((token) =>
      ended && token === TOKEN
        ? { kind: 'ended', run: null }
        : forRunOf(token, { kind: 'resolved', answer: reach(clock.now() + 60_000) }),
    );
    const cache = createResolveCache(api, clock, sha256);
    await cache.resolve(TOKEN, SERVER);
    // Asked for later, so each is still kept when the first is asked for again.
    await clock.advance(LIMITS.resolveCacheMs / 2);
    await cache.resolve(SIBLING_TOKEN, SERVER);
    await cache.resolve(OTHER_TOKEN, SERVER);
    await clock.advance(LIMITS.resolveCacheMs / 2);
    ended = true;
    const before = api.asked.length;
    expect(await cache.resolve(TOKEN, SERVER)).toEqual({ kind: 'ended', run: null });
    // The other agent's token is asked for again, not served; another run's is served.
    await cache.resolve(SIBLING_TOKEN, SERVER);
    await cache.resolve(OTHER_TOKEN, SERVER);
    expect(api.asked.slice(before).map((each) => each.token)).toEqual([TOKEN, SIBLING_TOKEN]);
  });

  it('ends every token of a run the API names, its own answers long since let go', async () => {
    const clock = fakeClock();
    let state: 'running' | 'ended' | 'down' = 'running';
    const api = fakeApi((token) => {
      if (state === 'down') return { kind: 'unavailable' };
      if (state === 'ended') {
        return {
          kind: 'ended',
          run: { workspaceId: 'workspace-sprocket', sessionId: 'session-1' },
        };
      }
      // The sibling's answer lasts long past the relay's minute; the first token's does not.
      const until = clock.now() + (token === SIBLING_TOKEN ? 3_600_000 : 10_000);
      return { kind: 'resolved', answer: reach(until) };
    });
    const cache = createResolveCache(api, clock, sha256);
    await cache.resolve(TOKEN, SERVER);
    await cache.resolve(SIBLING_TOKEN, SERVER);
    // Nothing is left of the first token: its answer went, and what run it was of.
    await clock.advance(10 * LIMITS.resolveCacheMs);
    cache.sweep();
    state = 'down';
    expect((await cache.resolve(SIBLING_TOKEN, SERVER)).kind).toBe('resolved');
    state = 'ended';
    expect((await cache.resolve(TOKEN, SERVER)).kind).toBe('ended');
    // The sibling's kept answer went with its run: the API's silence no longer serves it.
    state = 'down';
    expect(await cache.resolve(SIBLING_TOKEN, SERVER)).toEqual({ kind: 'unavailable' });
  });

  it('ends every token of a run the API does not name, from what it still keeps of the token', async () => {
    const clock = fakeClock();
    let state: 'running' | 'ended' | 'down' = 'running';
    const api = fakeApi((token) => {
      if (state === 'down') return { kind: 'unavailable' };
      // An API older than this relay names no run in its 410.
      if (state === 'ended' && token === TOKEN) return { kind: 'ended', run: null };
      return { kind: 'resolved', answer: reach(clock.now() + 3_600_000) };
    });
    const cache = createResolveCache(api, clock, sha256);
    await cache.resolve(TOKEN, SERVER);
    await cache.resolve(SIBLING_TOKEN, SERVER);
    // Served from what it kept while the API is down, for longer than it remembers an idle token.
    state = 'down';
    for (let minute = 0; minute < 10; minute += 1) {
      await clock.advance(LIMITS.resolveCacheMs);
      cache.sweep();
      expect((await cache.resolve(SIBLING_TOKEN, SERVER)).kind).toBe('resolved');
    }
    state = 'ended';
    expect((await cache.resolve(TOKEN, SERVER)).kind).toBe('ended');
    state = 'down';
    expect(await cache.resolve(SIBLING_TOKEN, SERVER)).toEqual({ kind: 'unavailable' });
  });

  it('does not believe an answer for another agent’s token asked before the run ended', async () => {
    const clock = fakeClock();
    let ended = false;
    let answerSibling: ((answer: ResolveAnswer) => void) | undefined;
    const api: ResolvePort = {
      resolve(token) {
        if (token === SIBLING_TOKEN && !ended) {
          return new Promise((resolve) => {
            answerSibling = resolve;
          });
        }
        if (ended) return Promise.resolve({ kind: 'ended', run: null });
        return Promise.resolve({ kind: 'resolved', answer: reach(clock.now() + 60_000) });
      },
      report: async () => 'recorded',
    };
    const cache = createResolveCache(api, clock, sha256);
    await cache.resolve(TOKEN, SERVER);
    const slow = cache.resolve(SIBLING_TOKEN, SERVER);
    ended = true;
    await clock.advance(LIMITS.resolveCacheMs);
    expect(await cache.resolve(TOKEN, SERVER)).toEqual({ kind: 'ended', run: null });
    answerSibling?.({ kind: 'resolved', answer: reach(clock.now() + 60_000) });
    expect(await slow).toEqual({ kind: 'ended', run: null });
    expect(cache.size).toBe(0);
  });

  it('asks once for a token many requests ask at the same time', async () => {
    const clock = fakeClock();
    const api = fakeApi(() => ({ kind: 'resolved', answer: reach(clock.now() + 60_000) }));
    const cache = createResolveCache(api, clock, sha256);
    const answers = await Promise.all([1, 2, 3].map(() => cache.resolve(TOKEN, SERVER)));
    expect(answers.map((answer) => answer.kind)).toEqual(['resolved', 'resolved', 'resolved']);
    expect(api.asked).toHaveLength(1);
  });

  it('keeps a 404 five seconds, for that server alone, and at most 1024 of them', async () => {
    const clock = fakeClock();
    const api = fakeApi((_token, server) =>
      server === SERVER
        ? { kind: 'unknown' }
        : { kind: 'resolved', answer: reach(clock.now() + 60_000) },
    );
    const cache = createResolveCache(api, clock, sha256);
    await cache.resolve(TOKEN, SERVER);
    await clock.advance(LIMITS.unknownKeptMs - 1);
    expect(await cache.resolve(TOKEN, SERVER)).toEqual({ kind: 'unknown' });
    expect(api.asked).toHaveLength(1);
    // Another server of the token is asked as ever.
    expect((await cache.resolve(TOKEN, 'sentry')).kind).toBe('resolved');
    await clock.advance(1);
    await cache.resolve(TOKEN, SERVER);
    expect(api.asked.filter((each) => each.server === SERVER)).toHaveLength(2);

    // Past 1024 kept, the oldest goes first.
    const many = fakeApi(() => ({ kind: 'unknown' }));
    const bounded = createResolveCache(many, clock, sha256);
    for (let index = 0; index <= LIMITS.unknownKept; index += 1) {
      await bounded.resolve(`stranger-token-${index}`, SERVER);
    }
    await bounded.resolve('stranger-token-1', SERVER);
    expect(many.asked).toHaveLength(LIMITS.unknownKept + 1);
    await bounded.resolve('stranger-token-0', SERVER);
    expect(many.asked).toHaveLength(LIMITS.unknownKept + 2);
  });

  it('lets go of an answer and its credential once no use is left in it, at the next sweep', async () => {
    const clock = fakeClock();
    const api = fakeApi((_token, server) =>
      server === 'sentry'
        ? { kind: 'unknown' }
        : { kind: 'resolved', answer: reach(clock.now() + 60_000) },
    );
    const cache = createResolveCache(api, clock, sha256);
    await cache.resolve(TOKEN, SERVER);
    await cache.resolve('another-token-of-another-run-0123456789', SERVER);
    await cache.resolve(TOKEN, 'sentry');
    expect(cache.size).toBe(3);
    cache.sweep();
    expect(cache.size).toBe(3);
    await clock.advance(60_000);
    cache.sweep();
    expect(cache.size).toBe(0);
  });

  it('lets no run’s open asks hold back another run’s first one', async () => {
    const clock = fakeClock();
    const waiting: Array<(answer: ResolveAnswer) => void> = [];
    const asked: string[] = [];
    const api: ResolvePort = {
      resolve(token, server) {
        asked.push(`${token} ${server}`);
        // One run's agent asks for made-up servers the API is slow to refuse.
        if (token === TOKEN) {
          return new Promise((answer) => {
            waiting.push(answer);
          });
        }
        return Promise.resolve({ kind: 'resolved', answer: reach(clock.now() + 60_000) });
      },
      report: async () => 'recorded',
    };
    const cache = createResolveCache(api, clock, sha256);
    const held = Array.from({ length: LIMITS.sessionsPerRun }, (_, index) =>
      cache.resolve(TOKEN, `made-up-${index}`),
    );
    const other = 'another-token-of-another-run-0123456789';
    expect((await cache.resolve(other, SERVER)).kind).toBe('resolved');
    expect(asked.at(-1)).toBe(`${other} ${SERVER}`);
    for (const answer of waiting.splice(0)) answer({ kind: 'unknown' });
    await Promise.all(held);
  });

  it('passes reports through as they are', async () => {
    const clock = fakeClock();
    const api = fakeApi(() => ({ kind: 'unknown' }));
    const cache = createResolveCache(api, clock, sha256);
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
        if (ended) return Promise.resolve({ kind: 'ended', run: null });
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
    const cache = createResolveCache(api, clock, sha256);
    const a = cache.resolve(TOKEN, 'linear');
    // While A is asked, B learns the run ended.
    ended = true;
    expect(await cache.resolve(TOKEN, 'sentry')).toEqual({ kind: 'ended', run: null });
    // A's ask, started before the end, now answers as if the run went on: it is not believed.
    answerA?.({ kind: 'resolved', answer: reach(clock.now() + 60_000) });
    expect(await a).toEqual({ kind: 'ended', run: null });
    // Nothing was kept: the next ask for A goes to the API, which refuses it.
    expect(await cache.resolve(TOKEN, 'linear')).toEqual({ kind: 'ended', run: null });
    expect(asked).toEqual(['linear', 'sentry', 'linear']);
  });

  it('keeps answering a server of a token another server of it does not know', async () => {
    const clock = fakeClock();
    const api = fakeApi((_token, server) =>
      server === 'sentry'
        ? { kind: 'unknown' }
        : { kind: 'resolved', answer: reach(clock.now() + 60_000) },
    );
    const cache = createResolveCache(api, clock, sha256);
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
    const reporter = createReporter(api, clock, memoryLog().log);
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
    const reporter = createReporter(api, clock, memoryLog().log);
    for (const each of calls(0, LIMITS.reportBatch + 1)) reporter.add(each);
    await clock.advance(0);
    expect(api.reported.map((batch) => batch.length)).toEqual([LIMITS.reportBatch, 1]);
    expect(api.reported.flat()).toEqual(calls(0, LIMITS.reportBatch + 1));
  });

  it('keeps the calls a report did not carry, and sends them again', async () => {
    const clock = fakeClock();
    const api = fakeApi(() => ({ kind: 'unknown' }));
    const logged = memoryLog();
    const reporter = createReporter(api, clock, logged.log);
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
    expect(logged.lines()).toMatchObject([
      {
        level: 'warn',
        msg: 'the API did not take a report of 2 calls; the relay keeps them and sends them again',
      },
      { level: 'info', msg: 'the API takes reports again' },
    ]);
  });

  it('keeps 1000 calls at most while the API takes none, dropping the oldest by count', async () => {
    const clock = fakeClock();
    const api = fakeApi(() => ({ kind: 'unknown' }));
    const logged = memoryLog();
    const reporter = createReporter(api, clock, logged.log);
    api.answerReports('unavailable');
    for (const each of calls(0, 1005)) reporter.add(each);
    await clock.advance(LIMITS.reportEveryMs);
    api.answerReports('recorded');
    api.reported.length = 0;
    await clock.advance(LIMITS.reportEveryMs);
    expect(api.reported.flat()).toEqual(calls(5, 1000));
    expect(logged.messages()).toContain(
      'dropped the 5 oldest calls the API has not taken, past the 1000 kept',
    );
  });

  it('drops a report the API refused as a whole, saying how many', async () => {
    const clock = fakeClock();
    const api = fakeApi(() => ({ kind: 'unknown' }));
    const logged = memoryLog();
    const reporter = createReporter(api, clock, logged.log);
    api.answerReports('refused');
    for (const each of calls(0, 2)) reporter.add(each);
    await clock.advance(LIMITS.reportEveryMs);
    await clock.advance(LIMITS.reportEveryMs * 2);
    expect(api.reported).toEqual([calls(0, 2)]);
    // Never right as it is: the two apps disagree on a report's shape.
    expect(logged.lines()).toMatchObject([
      { level: 'error', msg: 'the API refused a report of 2 calls as a whole; they are dropped' },
    ]);
  });

  it('reports at most twenty refused calls of a run in a turn, counting the rest by number alone', async () => {
    const clock = fakeClock();
    const api = fakeApi(() => ({ kind: 'unknown' }));
    const logged = memoryLog();
    const reporter = createReporter(api, clock, logged.log);
    const refused = (sessionId: string, index: number): CallReport => ({
      ...call(index),
      sessionId,
      outcome: 'refused',
      refusal: 'not_granted',
      responseBytes: 0,
    });
    for (let index = 0; index < 5000; index += 1) reporter.add(refused('session-1', index));
    // The run's own calls that went, and another run's refusals, are reported whole.
    reporter.add(call(5000));
    for (let index = 0; index < 3; index += 1) reporter.add(refused('session-2', index));
    await clock.advance(LIMITS.reportEveryMs);
    const sent = api.reported.flat();
    expect(
      sent.filter((each) => each.sessionId === 'session-1' && each.outcome === 'refused'),
    ).toEqual(
      Array.from({ length: LIMITS.refusedReportsPerRun }, (_, index) =>
        refused('session-1', index),
      ),
    );
    expect(sent).toContainEqual(call(5000));
    expect(sent.filter((each) => each.sessionId === 'session-2')).toHaveLength(3);
    expect(logged.messages()).toEqual([
      `left out 4980 refused calls, past the ${LIMITS.refusedReportsPerRun} a run may report in ${LIMITS.reportEveryMs / 1000} seconds`,
    ]);
    // The next turn, the run's refusals are reported again.
    api.reported.length = 0;
    reporter.add(refused('session-1', 6000));
    await clock.advance(LIMITS.reportEveryMs);
    expect(api.reported.flat()).toEqual([refused('session-1', 6000)]);
  });

  it('sends a call held after a flush that found nothing', async () => {
    const clock = fakeClock();
    const api = fakeApi(() => ({ kind: 'unknown' }));
    const reporter = createReporter(api, clock, memoryLog().log);
    await reporter.flush();
    reporter.add(call(0));
    await clock.advance(LIMITS.reportEveryMs);
    expect(api.reported).toEqual([[call(0)]]);
    // And a flush asked for by hand sends too.
    reporter.add(call(1));
    await reporter.flush();
    expect(api.reported).toEqual([[call(0)], [call(1)]]);
  });

  it('a full batch sent before its turn leaves the next calls reported at theirs', async () => {
    const clock = fakeClock();
    const api = fakeApi(() => ({ kind: 'unknown' }));
    const reporter = createReporter(api, clock, memoryLog().log);
    for (const each of calls(0, LIMITS.reportBatch)) reporter.add(each);
    await clock.advance(0);
    expect(api.reported.flat()).toEqual(calls(0, LIMITS.reportBatch));
    // The turn the first call set finds nothing held; the calls after it still go at theirs.
    await clock.advance(LIMITS.reportEveryMs);
    reporter.add(call(LIMITS.reportBatch));
    await clock.advance(LIMITS.reportEveryMs);
    expect(api.reported.flat()).toEqual(calls(0, LIMITS.reportBatch + 1));
    for (const each of calls(LIMITS.reportBatch + 1, 150)) reporter.add(each);
    await clock.advance(LIMITS.reportEveryMs);
    expect(api.reported.flat()).toEqual(calls(0, LIMITS.reportBatch + 151));
  });

  it('says the refusals it left out at the next turn, with nothing else to send', async () => {
    const clock = fakeClock();
    const api = fakeApi(() => ({ kind: 'unknown' }));
    const logged = memoryLog();
    const reporter = createReporter(api, clock, logged.log);
    const refused = (index: number): CallReport => ({
      ...call(index),
      outcome: 'refused',
      refusal: 'not_granted',
      responseBytes: 0,
    });
    // A call sets the turn; the run's refusals begin a window a second later.
    reporter.add(call(0));
    await clock.advance(1000);
    for (let index = 1; index <= LIMITS.refusedReportsPerRun; index += 1) {
      reporter.add(refused(index));
    }
    await clock.advance(LIMITS.reportEveryMs - 1000);
    expect(api.reported.flat()).toHaveLength(1 + LIMITS.refusedReportsPerRun);
    expect(clock.pending()).toBe(0);
    // One more in the same window, with nothing held and no turn set: it is still said.
    await clock.advance(500);
    reporter.add(refused(99));
    await clock.advance(LIMITS.reportEveryMs);
    expect(api.reported.flat()).toHaveLength(1 + LIMITS.refusedReportsPerRun);
    expect(logged.messages()).toEqual([
      `left out 1 refused calls, past the ${LIMITS.refusedReportsPerRun} a run may report in ${LIMITS.reportEveryMs / 1000} seconds`,
    ]);
    expect(clock.pending()).toBe(0);
  });

  it('sends what it holds as it closes, and nothing after', async () => {
    const clock = fakeClock();
    const api = fakeApi(() => ({ kind: 'unknown' }));
    const reporter = createReporter(api, clock, memoryLog().log);
    for (const each of calls(0, 2)) reporter.add(each);
    await reporter.close();
    expect(api.reported).toEqual([calls(0, 2)]);
    expect(clock.pending()).toBe(0);
    reporter.add(call(9));
    await clock.advance(LIMITS.reportEveryMs);
    expect(api.reported).toHaveLength(1);
  });
});

const KEY = 'sk-sprocket-0123456789';

/** The server's tools, as the SDK's parse reads them: two read-only, two writes. */
const LIVE: ToolDefinition[] = [
  { name: 'list_issues', inputSchema: { type: 'object' }, annotations: { readOnlyHint: true } },
  { name: 'get_issue', inputSchema: { type: 'object' }, annotations: { readOnlyHint: true } },
  { name: 'save_comment', inputSchema: { type: 'object' } },
  { name: 'delete_issue', inputSchema: { type: 'object' } },
];

type FakeServer = {
  open: UpstreamOpener;
  /** Every target opened, and the events each was handed. */
  opened: Array<{ target: UpstreamTarget; events: UpstreamEvents | undefined }>;
  /** The credentials it answered 401 to, in order. */
  refused: string[];
  calls: Array<{ name: string; args: unknown }>;
  closed: number;
  /** What it lists now, and how many lists it was asked. */
  tools: ToolDefinition[];
  lists: number;
  /** Each list waits for this, when set. */
  listGate?: Promise<void>;
  /** How it answers a call: a result, or a throw. */
  answer: (name: string, progress?: (progress: Progress) => void) => Promise<CallResult>;
  /** Every resource it was asked to read, and how it answers a read. */
  reads: string[];
  read: (uri: string) => Promise<ReadResult>;
  /** Fails every open with this. */
  failOpen?: Error;
  /** The credentials it takes, when set: any other is a 401. */
  takes?: string[];
  /** Each open's handshake waits for this, when set. */
  openGate?: Promise<void>;
};

/** A server the run door reaches through a fake upstream. */
function fakeServer(): FakeServer {
  const server: FakeServer = {
    opened: [],
    refused: [],
    calls: [],
    closed: 0,
    tools: LIVE,
    lists: 0,
    answer: async (name) => ({ content: [{ type: 'text', text: `${name} done` }] }),
    reads: [],
    read: async (uri) => ({
      contents: [{ uri, mimeType: 'text/html;profile=mcp-app', text: '<p>board</p>' }],
    }),
    open: async (target, _signal, events) => {
      if (server.failOpen !== undefined) throw server.failOpen;
      if (server.takes?.includes(target.headers.authorization ?? '') === false) {
        server.refused.push(target.headers.authorization ?? '');
        throw new UpstreamFailed('refused', UPSTREAM_WORDS.keyRefused(401), null, 401);
      }
      server.opened.push({ target, events });
      await server.openGate;
      const upstream: Upstream = {
        list: async () => {
          server.lists += 1;
          await server.listGate;
          return server.tools;
        },
        call: async (name, args, _callSignal, onProgress) => {
          server.calls.push({ name, args });
          return server.answer(name, onProgress);
        },
        read: async (uri) => {
          server.reads.push(uri);
          return server.read(uri);
        },
        close: async () => {
          server.closed += 1;
        },
      };
      return upstream;
    },
  };
  return server;
}

/** `answer` as the API gives it for `token`: `OTHER_TOKEN` is another run's, every other one's. */
const forRunOf = (token: string, answer: ResolveAnswer): ResolveAnswer =>
  token === OTHER_TOKEN && answer.kind === 'resolved'
    ? { kind: 'resolved', answer: { ...answer.answer, sessionId: 'session-2' } }
    : answer;

/** A run door over a cache over an API that answers `next()`, and a fake server. */
function door(next: (refused?: string) => ResolveAnswer, clock: FakeClock = fakeClock()) {
  const api = fakeApi((token, _server, refused) => forRunOf(token, next(refused)));
  const server = fakeServer();
  const reports: CallReport[] = [];
  const ended: string[] = [];
  const changed: string[] = [];
  // Scrubbed of what the door holds alone, so a line that relied on the cache would show.
  const logged = memoryLog({ service: 'relay', secrets: () => runDoor.held() });
  const runDoor = createRunDoor({
    resolve: createResolveCache(api, clock, sha256),
    open: server.open,
    hash: sha256,
    report: (each) => reports.push(each),
    clock,
    log: logged.log,
  });
  const events = { toolsChanged: () => changed.push('tools'), ended: () => ended.push('ended') };
  const open = async (token = TOKEN): Promise<RunSession> => {
    const session = await runDoor.open(token, SERVER, events);
    if (session instanceof Refusal) throw new Error(`refused: ${session.code}`);
    return session;
  };
  return { api, server, reports, ended, changed, runDoor, events, open, clock, logged };
}

const resolvedFor = (clock: FakeClock, overrides: Partial<RunReach> = {}): ResolveAnswer => ({
  kind: 'resolved',
  answer: reach(clock.now() + 60_000, overrides),
});

const never = new AbortController().signal;

/** Once everything under way that waits for no timer has gone as far as it can. */
const settled = (): Promise<void> =>
  new Promise((done) => {
    setTimeout(done, 5);
  });

/** Has every call to `server` wait until released: one release a call, in the order they came. */
function heldCalls(server: FakeServer): Array<() => void> {
  const release: Array<() => void> = [];
  server.answer = (name) =>
    new Promise((done) => {
      release.push(() => done({ content: [{ type: 'text', text: name }] }));
    });
  return release;
}

describe('a service account’s token its server answers 401 to', () => {
  const ACCOUNT = { auth: 'client_credentials' } as const;
  const OLD = { authorization: `Bearer ${KEY}` };
  const FRESH = { authorization: 'Bearer at-sprocket-2' };
  const hashOf = (headers: Record<string, string>) => sha256(JSON.stringify(headers));

  it('is said to the API, and the session opens with the new one it answers', async () => {
    const clock = fakeClock();
    let headers: Record<string, string> = OLD;
    const run = door((refused) => {
      if (refused !== undefined) headers = FRESH;
      return resolvedFor(clock, { ...ACCOUNT, headers });
    }, clock);
    run.server.takes = [FRESH.authorization];
    const session = await run.open();
    expect(run.server.refused).toEqual([OLD.authorization]);
    expect(run.server.opened.map((each) => each.target.headers)).toEqual([FRESH]);
    expect(run.api.asked.flatMap((each) => each.refused ?? [])).toEqual([hashOf(OLD)]);
    // What it opened with is what it goes on with, and the new one is masked as the old was.
    run.server.answer = async () => ({ content: [{ type: 'text', text: 'at-sprocket-2' }] });
    expect(await session.callTool('get_issue', {}, never)).toEqual({
      content: [{ type: 'text', text: '[redacted]' }],
    });
    expect(run.ended).toEqual([]);
  });

  it('that is older than the API’s, which is refused too, is replaced by the one the API gets', async () => {
    const clock = fakeClock();
    const NEWEST = { authorization: 'Bearer at-sprocket-3' };
    const run = door(
      (refused) =>
        resolvedFor(clock, {
          ...ACCOUNT,
          headers: refused === undefined ? OLD : refused === hashOf(OLD) ? FRESH : NEWEST,
        }),
      clock,
    );
    run.server.takes = [NEWEST.authorization];
    await run.open();
    expect(run.server.refused).toEqual([OLD.authorization, FRESH.authorization]);
    expect(run.server.opened.map((each) => each.target.headers)).toEqual([NEWEST]);
  });

  it('refused each time is said each time, until the API has no other: the session does not open', async () => {
    const clock = fakeClock();
    const run = door(
      (refused) =>
        refused === hashOf(FRESH)
          ? { kind: 'unknown' }
          : resolvedFor(clock, { ...ACCOUNT, headers: refused === undefined ? OLD : FRESH }),
      clock,
    );
    run.server.takes = [];
    expect(await run.runDoor.open(TOKEN, SERVER, run.events)).toEqual(
      new Refusal('upstream_failed', UPSTREAM_WORDS.keyRefused(401)),
    );
    expect(run.server.refused).toEqual([OLD.authorization, FRESH.authorization]);
    expect(run.api.asked.flatMap((each) => each.refused ?? [])).toEqual([
      hashOf(OLD),
      hashOf(FRESH),
    ]);
    // An API that always has another is asked no more than three times.
    let made = 0;
    const endless = door(
      () => resolvedFor(clock, { ...ACCOUNT, headers: { authorization: `Bearer at-${++made}` } }),
      clock,
    );
    endless.server.takes = [];
    await endless.runDoor.open(TOKEN, SERVER, endless.events);
    expect(endless.server.refused).toHaveLength(3);
  });

  it('is tried once when the API has no other', async () => {
    const clock = fakeClock();
    const run = door(() => resolvedFor(clock, { ...ACCOUNT, headers: OLD }), clock);
    run.server.takes = [];
    expect(await run.runDoor.open(TOKEN, SERVER, run.events)).toEqual(
      new Refusal('upstream_failed', UPSTREAM_WORDS.keyRefused(401)),
    );
    expect(run.server.refused).toEqual([OLD.authorization]);
    expect(run.api.asked.flatMap((each) => each.refused ?? [])).toHaveLength(1);
  });

  it('in an open session ends it, so the agent’s next one opens with what the API has', async () => {
    const clock = fakeClock();
    const run = door(() => resolvedFor(clock, ACCOUNT), clock);
    const session = await run.open();
    await session.listTools();
    run.server.answer = async () => {
      throw new UpstreamFailed('refused', UPSTREAM_WORDS.keyRefused(401), null, 401);
    };
    expect(await session.callTool('get_issue', {}, never)).toBeInstanceOf(Refusal);
    expect(session.ended).toBe(true);
    expect(run.ended).toEqual(['ended']);
    // A 403 is no word on the credential: the session goes on.
    const other = await run.open();
    run.server.answer = async () => {
      throw new UpstreamFailed('refused', UPSTREAM_WORDS.keyRefused(403), null, 403);
    };
    expect(await other.callTool('get_issue', {}, never)).toBeInstanceOf(Refusal);
    expect(other.ended).toBe(false);
  });

  it('in an open session takes no new request, and closes once the calls open in it end', async () => {
    const clock = fakeClock();
    let reached = resolvedFor(clock, ACCOUNT);
    const run = door(() => reached, clock);
    const session = await run.open();
    await session.listTools();
    let finish: () => void = () => {};
    run.server.answer = (name) =>
      name === 'get_issue'
        ? Promise.reject(new UpstreamFailed('refused', UPSTREAM_WORDS.keyRefused(401), null, 401))
        : new Promise((done) => {
            finish = () => done({ content: [{ type: 'text', text: 'saved' }] });
          });
    const writing = session.callTool('list_issues', {}, never);
    await settled();
    expect(await session.callTool('get_issue', {}, never)).toBeInstanceOf(Refusal);
    expect(session.ended).toBe(true);
    expect(run.ended).toEqual(['ended']);
    expect(run.server.closed).toBe(0);
    for (const refused of [
      await session.callTool('list_issues', {}, never),
      await session.listTools(),
    ]) {
      expect(refused).toEqual(new Refusal('session_ended', RUN_WORDS.sessionEnded(SERVER)));
    }
    expect(run.server.calls).toHaveLength(2);
    // The API renewed the token meanwhile, as the agent's next session opened: nothing is cut off.
    reached = resolvedFor(clock, { ...ACCOUNT, headers: FRESH });
    await clock.advance(61_000);
    await session.recheck();
    expect(run.server.closed).toBe(0);
    finish();
    expect(await writing).toEqual({ content: [{ type: 'text', text: 'saved' }] });
    expect(run.reports.at(-1)).toMatchObject({ tool: 'list_issues', outcome: 'ok' });
    await settled();
    expect(run.server.closed).toBe(1);
    expect(run.ended).toEqual(['ended']);
  });

  it('leaves a session that is closing to end at once with its run, or with its opener', async () => {
    const clock = fakeClock();
    let reached: ResolveAnswer = resolvedFor(clock, ACCOUNT);
    const run = door(() => reached, clock);
    const draining = async () => {
      const session = await run.open();
      await session.listTools();
      run.server.answer = () => new Promise(() => {});
      void session.callTool('list_issues', {}, never);
      await settled();
      run.server.answer = async () => {
        throw new UpstreamFailed('refused', UPSTREAM_WORDS.keyRefused(401), null, 401);
      };
      await session.callTool('get_issue', {}, never);
      expect(session.ended).toBe(true);
      return session;
    };
    const closed = await draining();
    expect(run.server.closed).toBe(0);
    await closed.close();
    expect(run.server.closed).toBe(1);
    const over = await draining();
    reached = { kind: 'ended', run: null };
    await clock.advance(61_000);
    await over.recheck();
    expect(run.server.closed).toBe(2);
  });
});

describe('a key, or a person’s token, its server answers 401 to', () => {
  const refuses = () => new UpstreamFailed('refused', UPSTREAM_WORDS.keyRefused(401), null, 401);

  it.each(['api_key', 'oauth', null] as const)(
    'fails that call alone, and is never said to the API (%s)',
    async (auth) => {
      const clock = fakeClock();
      const run = door(() => resolvedFor(clock, { auth }), clock);
      const session = await run.open();
      run.server.answer = async () => {
        throw refuses();
      };
      expect(await session.callTool('get_issue', {}, never)).toEqual(
        new Refusal('upstream_failed', UPSTREAM_WORDS.keyRefused(401)),
      );
      expect(session.ended).toBe(false);
      run.server.answer = async () => ({ content: [] });
      expect(await session.callTool('get_issue', {}, never)).toEqual({ content: [] });
      expect(run.ended).toEqual([]);

      run.server.takes = [];
      const asked = run.api.asked.length;
      for (let opened = 0; opened < 5; opened += 1) {
        expect(await run.runDoor.open(TOKEN, SERVER, run.events)).toEqual(
          new Refusal('upstream_failed', UPSTREAM_WORDS.keyRefused(401)),
        );
      }
      // What is kept answers each open: a refused key costs the API nothing.
      expect(run.api.asked).toHaveLength(asked);
    },
  );
});

describe('the run door', () => {
  it('lists only the granted tools', async () => {
    const clock = fakeClock();
    const run = door(() => resolvedFor(clock), clock);
    const session = await run.open();
    expect(run.server.opened.map((each) => each.target)).toEqual([
      { url: 'https://mcp.sprocket.example/mcp', headers: { authorization: `Bearer ${KEY}` } },
    ]);
    const tools = await session.listTools();
    expect(tools).toEqual([LIVE[0], LIVE[1]]);
  });

  it('refuses a call to a tool the run does not have, in words', async () => {
    const clock = fakeClock();
    const run = door(() => resolvedFor(clock), clock);
    const session = await run.open();
    const refused = await session.callTool('delete_issue', { id: 'CAT-1' }, never);
    expect(refused).toEqual(new Refusal('not_granted', refusalWords('delete_issue')));
    expect(refused instanceof Refusal && refused.words).toBe(
      'This factory’s file does not give this agent `delete_issue`.',
    );
    expect(run.server.calls).toEqual([]);
    expect(run.reports.at(-1)).toMatchObject({
      tool: 'delete_issue',
      outcome: 'refused',
      refusal: 'not_granted',
      responseBytes: 0,
    });
  });

  it('forwards a granted call and reports it ok', async () => {
    const clock = fakeClock();
    const run = door(() => resolvedFor(clock), clock);
    const session = await run.open();
    // As an agent's CLI does, it lists before it calls.
    await session.listTools();
    run.reports.length = 0;
    run.server.answer = async (name) => {
      await clock.advance(25);
      return { content: [{ type: 'text', text: `${name} done` }] };
    };
    const result = await session.callTool('list_issues', { team: 'catalog-portal' }, never);
    expect(result).toEqual({ content: [{ type: 'text', text: 'list_issues done' }] });
    expect(run.server.calls).toEqual([{ name: 'list_issues', args: { team: 'catalog-portal' } }]);
    expect(run.reports).toEqual([
      {
        workspaceId: 'workspace-sprocket',
        sessionId: 'session-1',
        connectionId: 'connection-linear',
        server: SERVER,
        tool: 'list_issues',
        startedAtMs: Date.parse('2026-11-29T09:00:00.000Z'),
        durationMs: 25,
        outcome: 'ok',
        refusal: null,
        responseBytes: JSON.stringify(result).length,
        liveHash: null,
      },
    ]);
    // A tool's own error is its answer, passed on and reported as the tool's.
    run.server.answer = async () => ({ content: [{ type: 'text', text: 'no' }], isError: true });
    expect(await session.callTool('get_issue', { id: 'CAT-1' }, never)).toEqual({
      content: [{ type: 'text', text: 'no' }],
      isError: true,
    });
    expect(run.reports.at(-1)).toMatchObject({ tool: 'get_issue', outcome: 'tool_error' });
  });

  it('stops serving a run whose grant was removed once the cache runs out', async () => {
    const clock = fakeClock();
    let next = resolvedFor(clock);
    const run = door(() => next, clock);
    const session = await run.open();
    expect(await session.callTool('list_issues', {}, never)).not.toBeInstanceOf(Refusal);

    // The grant is removed: the API answers 404 from now on.
    next = { kind: 'unknown' };
    await clock.advance(LIMITS.resolveCacheMs - 1);
    // Within the minute the answer is kept, so the call still goes: the bound the design allows.
    expect(await session.callTool('list_issues', {}, never)).not.toBeInstanceOf(Refusal);
    expect(run.api.asked).toHaveLength(1);

    await clock.advance(1);
    const refused = await session.callTool('list_issues', {}, never);
    expect(refused).toEqual(new Refusal('access_ended', RUN_WORDS.accessEnded(SERVER)));
    expect(run.api.asked).toHaveLength(2);
    expect(run.server.calls).toHaveLength(2);
    // The session ended with its server's, and says so.
    expect(session.ended).toBe(true);
    expect(run.ended).toEqual(['ended']);
    expect(run.server.closed).toBe(1);
    // Nothing kept serves it: a new session for the token is refused by the 404 kept, and
    // after it by the API, asked again.
    const again = await run.runDoor.open(TOKEN, SERVER, run.events);
    expect(again).toEqual(new Refusal('access_ended', RUN_WORDS.accessEnded(SERVER)));
    expect(run.api.asked).toHaveLength(2);
    await clock.advance(LIMITS.unknownKeptMs);
    const later = await run.runDoor.open(TOKEN, SERVER, run.events);
    expect(later).toEqual(new Refusal('access_ended', RUN_WORDS.accessEnded(SERVER)));
    expect(run.api.asked).toHaveLength(3);
    expect(run.server.opened).toHaveLength(1);
  });

  it("passes the hash of each live list on that list's report alone, never on a call's", async () => {
    const clock = fakeClock();
    const run = door(() => resolvedFor(clock), clock);
    const session = await run.open();
    await session.listTools();
    run.server.tools = [...LIVE, { name: 'archive_issue', inputSchema: { type: 'object' } }];
    await clock.advance(10);
    await session.listTools();
    await clock.advance(10);
    await session.callTool('get_issue', { id: 'CAT-1' }, never);
    await session.callTool('delete_issue', {}, never);
    const first = sha256(canonicalToolsJson(LIVE));
    const second = sha256(canonicalToolsJson(run.server.tools));
    expect(first).not.toBe(second);
    // A list's hash is dated by that list's own start, so a later Check is never undone by a
    // call that carries what the session listed before it.
    expect(
      run.reports.map((each) => [each.tool, each.outcome, each.liveHash, each.startedAtMs]),
    ).toEqual([
      [null, 'ok', first, clock.now() - 20],
      [null, 'ok', second, clock.now() - 10],
      ['get_issue', 'ok', null, clock.now()],
      ['delete_issue', 'refused', null, clock.now()],
    ]);
  });

  it('answers only the tools the API gives now, so a grant lowered to read keeps none of the writes', async () => {
    const clock = fakeClock();
    let next = resolvedFor(clock, { tools: ['list_issues', 'save_comment'] });
    const run = door(() => next, clock);
    const session = await run.open();
    expect((await session.listTools()) as ToolDefinition[]).toEqual([LIVE[0], LIVE[2]]);
    expect(await session.callTool('save_comment', {}, never)).not.toBeInstanceOf(Refusal);
    next = resolvedFor(clock, { tools: ['list_issues'] });
    await clock.advance(LIMITS.resolveCacheMs);
    expect(await session.callTool('save_comment', {}, never)).toEqual(
      new Refusal('not_granted', refusalWords('save_comment')),
    );
    expect(await session.listTools()).toEqual([LIVE[0]]);
    expect(session.ended).toBe(false);
  });

  it('answers lists asked together in one session with one list of the server’s', async () => {
    const clock = fakeClock();
    const run = door(() => resolvedFor(clock), clock);
    const session = await run.open();
    let open: () => void = () => {};
    run.server.listGate = new Promise((done) => {
      open = done;
    });
    const lists = Array.from({ length: 20 }, () => session.listTools());
    await clock.advance(0);
    open();
    for (const tools of await Promise.all(lists)) expect(tools).toEqual([LIVE[0], LIVE[1]]);
    expect(run.server.lists).toBe(1);
    expect(run.reports.filter((each) => each.tool === null)).toHaveLength(1);
    // Once answered, the next list asks the server again.
    run.server.listGate = undefined;
    await session.listTools();
    expect(run.server.lists).toBe(2);
  });

  it('has a list wait for one of the run’s slots: answered once one frees, refused past its time', async () => {
    const clock = fakeClock();
    const run = door(() => resolvedFor(clock), clock);
    const session = await run.open();
    const other = await run.open();
    // As an agent's CLI does, it lists before it calls.
    await session.listTools();
    const release = heldCalls(run.server);
    const calls = Array.from({ length: LIMITS.callsPerRun }, () =>
      session.callTool('list_issues', {}, never),
    );
    await clock.advance(0);
    // No slot frees within `connectMs`: refused as before, in the same words, and reported.
    const refused = other.listTools();
    await clock.advance(0);
    await clock.advance(LIMITS.connectMs - 1);
    expect(run.server.lists).toBe(1);
    await clock.advance(1);
    expect(await refused).toEqual(new Refusal('too_many_calls', RUN_WORDS.tooManyCalls));
    expect(run.reports.at(-1)).toMatchObject({
      tool: null,
      outcome: 'refused',
      refusal: 'too_many_calls',
      durationMs: LIMITS.connectMs,
    });
    expect(run.server.lists).toBe(1);
    // One frees within it: the list takes that slot, and is answered.
    const waiting = other.listTools();
    await clock.advance(0);
    await clock.advance(LIMITS.connectMs - 1);
    expect(run.server.lists).toBe(1);
    release.shift()?.();
    expect(await waiting).toEqual([LIVE[0], LIVE[1]]);
    expect(run.server.lists).toBe(2);
    // Its slot went back as it ended: seven calls are open, so one more goes and the next waits
    // for nothing (a call never waits).
    const eighth = session.callTool('get_issue', {}, never);
    await clock.advance(0);
    expect(await session.callTool('get_issue', {}, never)).toEqual(
      new Refusal('too_many_calls', RUN_WORDS.tooManyCalls),
    );
    for (const done of release.splice(0)) done();
    await Promise.all([...calls, eighth]);

    // A list in flight holds a slot too.
    let open: () => void = () => {};
    run.server.listGate = new Promise((done) => {
      open = done;
    });
    const listing = other.listTools();
    await clock.advance(0);
    const more = Array.from({ length: LIMITS.callsPerRun - 1 }, () =>
      session.callTool('list_issues', {}, never),
    );
    await clock.advance(0);
    expect(await session.callTool('get_issue', {}, never)).toEqual(
      new Refusal('too_many_calls', RUN_WORDS.tooManyCalls),
    );
    open();
    for (const done of release.splice(0)) done();
    await Promise.all([listing, ...more]);
  });

  it('gives a run’s eight slots to its agents’ tokens together, first come, first served', async () => {
    const clock = fakeClock();
    const run = door(() => resolvedFor(clock), clock);
    const mine = await run.open(TOKEN);
    const siblings = await run.open(SIBLING_TOKEN);
    expect(siblings.run).toBe(mine.run);
    await mine.listTools();
    await siblings.listTools();
    const release = heldCalls(run.server);
    const calls = Array.from({ length: LIMITS.callsPerRun }, (_, index) =>
      (index % 2 === 0 ? mine : siblings).callTool('list_issues', {}, never),
    );
    await clock.advance(0);
    // Both agents' slots are the run's: neither may call past the eight, and another run may.
    for (const session of [mine, siblings]) {
      expect(await session.callTool('list_issues', {}, never)).toEqual(
        new Refusal('too_many_calls', RUN_WORDS.tooManyCalls),
      );
    }
    const others = await run.open(OTHER_TOKEN);
    expect(others.run).not.toBe(mine.run);
    // Opens of the two agents wait in one line, and go in the order they came.
    const order: string[] = [];
    let open: () => void = () => {};
    run.server.openGate = new Promise((done) => {
      open = done;
    });
    const opens = ['a-1', 'b-1', 'b-2', 'a-2'].map((name) =>
      run.runDoor
        .open(name.startsWith('a') ? TOKEN : SIBLING_TOKEN, SERVER, run.events)
        .then((opened) => {
          order.push(opened instanceof Refusal ? `${name} refused` : name);
        }),
    );
    await clock.advance(0);
    const before = run.server.opened.length;
    release.shift()?.();
    await clock.advance(0);
    // One slot freed: the first alone reaches the server, and holds it while it connects.
    expect(run.server.opened).toHaveLength(before + 1);
    open();
    await Promise.all(opens);
    expect(order).toEqual(['a-1', 'b-1', 'b-2', 'a-2']);
    for (const done of release.splice(0)) done();
    await Promise.all(calls);
  });

  it('refuses an open its run has no session left for, before it takes a slot or reaches the server', async () => {
    const clock = fakeClock();
    const run = door(() => resolvedFor(clock), clock);
    const told: string[] = [];
    const refused = await run.runDoor.open(TOKEN, SERVER, run.events, undefined, (its) => {
      told.push(its);
      return false;
    });
    expect(refused).toEqual(new Refusal('too_many_sessions', RUN_WORDS.tooManySessions));
    expect(run.server.opened).toEqual([]);
    const session = await run.open(SIBLING_TOKEN);
    expect(told).toEqual([session.run]);
  });

  it.each([
    ['ended', { kind: 'ended', run: null }, 'access_ended'],
    ['lost its grant', { kind: 'unknown' }, 'access_ended'],
  ] as const)(
    'asks again for an open and a list that waited, and reaches no server for a run that %s meanwhile',
    async (_what, after, code) => {
      const clock = fakeClock();
      let next: () => ResolveAnswer = () => resolvedFor(clock);
      const run = door(() => next(), clock);
      const busy = await run.open();
      const listing = await run.open();
      await busy.listTools();
      const release = heldCalls(run.server);
      const calls = Array.from({ length: LIMITS.callsPerRun }, () =>
        busy.callTool('list_issues', {}, never),
      );
      // Both wait for a slot, on an answer whose minute runs out as they do.
      await clock.advance(LIMITS.resolveCacheMs - 1000);
      const opening = run.runDoor.open(TOKEN, SERVER, run.events);
      const listed = listing.listTools();
      await clock.advance(0);
      const opened = run.server.opened.length;
      const lists = run.server.lists;
      next = () => after;
      await clock.advance(2000);
      for (const done of release.splice(0)) done();
      const refusedOpen = await opening;
      expect(refusedOpen instanceof Refusal && refusedOpen.code).toBe(code);
      const refusedList = await listed;
      expect(refusedList).toBeInstanceOf(Refusal);
      expect(run.server.opened).toHaveLength(opened);
      expect(run.server.lists).toBe(lists);
      await Promise.all(calls);
    },
  );

  it.each([
    ['a call', 'tool'],
    ['a document’s read', 'read'],
  ] as const)(
    'asks again for %s once it holds its slot, and sends nothing the run may no longer use',
    async (_what, kind) => {
      const clock = fakeClock();
      let answer: ResolveAnswer = resolvedFor(clock);
      const run = door(() => answer, clock);
      run.server.tools = [{ ...LIVE[0], _meta: { ui: { resourceUri: 'ui://linear/board' } } }];
      const session = await run.open();
      const act = () =>
        kind === 'tool'
          ? session.callTool('list_issues', {}, never)
          : session.readResource('ui://linear/board', never);
      const sent = () => run.server.calls.length + run.server.reads.length;
      // It never listed, so it lists first: that list is what it waits for, while its access goes.
      let finish: () => void = () => {};
      const gate = () => {
        run.server.listGate = new Promise((done) => {
          finish = done;
        });
      };
      gate();
      const acting = act();
      await clock.advance(0);
      answer = { kind: 'resolved', answer: reach(clock.now() + 600_000, { tools: ['get_issue'] }) };
      await clock.advance(LIMITS.resolveCacheMs);
      finish();
      const refused = await acting;
      expect(refused instanceof Refusal && refused.code).toBe(
        kind === 'tool' ? 'not_granted' : 'not_an_app_document',
      );
      expect(sent()).toBe(0);
      // Its slot went back: the run has all eight again.
      answer = resolvedFor(clock);
      await clock.advance(LIMITS.resolveCacheMs);
      const held = heldCalls(run.server);
      const calls = Array.from({ length: LIMITS.callsPerRun }, () =>
        session.callTool('list_issues', {}, never),
      );
      await clock.advance(0);
      expect(run.server.calls).toHaveLength(LIMITS.callsPerRun);
      for (const done of held.splice(0)) done();
      await Promise.all(calls);

      // And one whose run ended while it waited for that list is refused as ended.
      const other = await run.open();
      gate();
      const late =
        kind === 'tool'
          ? other.callTool('list_issues', {}, never)
          : other.readResource('ui://linear/board', never);
      const before = sent();
      await clock.advance(0);
      answer = { kind: 'ended', run: null };
      await clock.advance(LIMITS.resolveCacheMs);
      finish();
      const ended = await late;
      expect(ended instanceof Refusal && ended.code).toBe('access_ended');
      expect(sent()).toBe(before);
    },
  );

  it('lists only what the run may call once its slot is free, not what it might as it began to wait', async () => {
    const clock = fakeClock();
    let tools = ['list_issues', 'get_issue'];
    const run = door(() => resolvedFor(clock, { tools }), clock);
    const busy = await run.open();
    const listing = await run.open();
    await busy.listTools();
    const release = heldCalls(run.server);
    const calls = Array.from({ length: LIMITS.callsPerRun }, () =>
      busy.callTool('list_issues', {}, never),
    );
    await clock.advance(LIMITS.resolveCacheMs - 1000);
    const listed = listing.listTools();
    await clock.advance(0);
    tools = ['list_issues'];
    await clock.advance(2000);
    for (const done of release.splice(0)) done();
    expect(await listed).toEqual([LIVE[0]]);
    await Promise.all(calls);
  });

  it('refuses to open a session for a token the API does not know, a run that ended, or while it is down', async () => {
    for (const [answer, code] of [
      [{ kind: 'unknown' }, 'access_ended'],
      [{ kind: 'ended', run: null }, 'access_ended'],
      [{ kind: 'unavailable' }, 'api_unavailable'],
    ] as const) {
      const run = door(() => answer);
      const refused = await run.runDoor.open(TOKEN, SERVER, run.events);
      expect(refused).toBeInstanceOf(Refusal);
      expect(refused instanceof Refusal && refused.code).toBe(code);
      expect(run.server.opened).toEqual([]);
      expect(run.reports).toEqual([]);
    }
  });

  it('refuses a session whose server cannot be reached, and reports it', async () => {
    const clock = fakeClock();
    const run = door(() => resolvedFor(clock), clock);
    run.server.failOpen = new UpstreamFailed('unreachable', UPSTREAM_WORDS.connectionRefused);
    const refused = await run.runDoor.open(TOKEN, SERVER, run.events);
    expect(refused).toEqual(new Refusal('upstream_failed', UPSTREAM_WORDS.connectionRefused));
    expect(run.reports).toEqual([
      expect.objectContaining({ tool: null, outcome: 'upstream_unreachable', refusal: null }),
    ]);
  });

  it('logs an open that failed unnamed while it holds the credential the failure quotes, then lets it go', async () => {
    const clock = fakeClock();
    const run = door(() => resolvedFor(clock), clock);
    run.server.failOpen = new TypeError(`the opener broke on ${KEY} for ${TOKEN}`);
    expect(await run.runDoor.open(TOKEN, SERVER, run.events)).toEqual(
      new Refusal('upstream_failed', RUN_WORDS.couldNotOpen),
    );
    expect(run.logged.lines()).toEqual([
      expect.objectContaining({
        level: 'error',
        msg: `a session on ${SERVER} failed to open`,
        err: expect.objectContaining({
          type: 'TypeError',
          message: 'the opener broke on [redacted] for [redacted]',
        }),
      }),
    ]);
    expect(run.logged.text()).not.toContain(KEY);
    expect(run.runDoor.held()).toEqual([]);
    expect(run.reports).toEqual([]);

    // The agent hanging up as it opened is trouble handled.
    const hungUp = new AbortController();
    hungUp.abort();
    run.server.failOpen = new DOMException('The operation was aborted.', 'AbortError');
    await run.runDoor.open(TOKEN, SERVER, run.events, hungUp.signal);
    expect(run.logged.lines().at(-1)).toMatchObject({ level: 'warn' });
  });

  it('holds an open’s handshake in one of the run’s call slots, so its opens cannot fill a server’s connections', async () => {
    const clock = fakeClock();
    const run = door(() => resolvedFor(clock), clock);
    const busy = await run.open();
    // As an agent's CLI does, it lists before it calls: a call itself never waits for a slot.
    await busy.listTools();
    let finish: () => void = () => {};
    run.server.openGate = new Promise((done) => {
      finish = done;
    });
    const opening = Array.from({ length: LIMITS.callsPerRun }, () =>
      run.runDoor.open(TOKEN, SERVER, run.events),
    );
    await clock.advance(0);
    expect(run.server.opened).toHaveLength(1 + LIMITS.callsPerRun);
    // Past the slots: another open waits for one, reaching no server, and is refused in words
    // once `connectMs` passes with none freed.
    const past = run.runDoor.open(TOKEN, SERVER, run.events);
    await clock.advance(0);
    await clock.advance(LIMITS.connectMs);
    expect(await past).toEqual(new Refusal('too_many_calls', RUN_WORDS.tooManyOpens));
    expect(run.server.opened).toHaveLength(1 + LIMITS.callsPerRun);
    // The opens hold the slots a call would take, every session of the run together.
    expect(await busy.callTool('list_issues', {}, never)).toEqual(
      new Refusal('too_many_calls', RUN_WORDS.tooManyCalls),
    );
    expect(run.server.calls).toEqual([]);
    // Another run's token has slots of its own: its open reaches the server.
    const other = run.runDoor.open(OTHER_TOKEN, SERVER, run.events);
    await clock.advance(0);
    expect(run.server.opened).toHaveLength(2 + LIMITS.callsPerRun);
    finish();
    const opened = await Promise.all([...opening, other]);
    expect(opened.every((each) => !(each instanceof Refusal))).toBe(true);
    // Each handshake gave its slot back: calls go again.
    run.server.openGate = undefined;
    expect(await busy.callTool('list_issues', {}, never)).not.toBeInstanceOf(Refusal);
    // So does one that failed.
    run.server.failOpen = new UpstreamFailed('unreachable', UPSTREAM_WORDS.connectionRefused);
    for (let index = 0; index < LIMITS.callsPerRun + 1; index += 1) {
      expect(await run.runDoor.open(TOKEN, SERVER, run.events)).toEqual(
        new Refusal('upstream_failed', UPSTREAM_WORDS.connectionRefused),
      );
    }
    run.server.failOpen = undefined;
    expect(await run.runDoor.open(TOKEN, SERVER, run.events)).not.toBeInstanceOf(Refusal);
  });

  it('has an open wait for one of the run’s slots, and connect once one frees', async () => {
    const clock = fakeClock();
    const run = door(() => resolvedFor(clock), clock);
    const busy = await run.open();
    await busy.listTools();
    const release = heldCalls(run.server);
    const calls = Array.from({ length: LIMITS.callsPerRun }, () =>
      busy.callTool('list_issues', {}, never),
    );
    await clock.advance(0);
    let settled = false;
    const opening = run.runDoor.open(TOKEN, SERVER, run.events).finally(() => {
      settled = true;
    });
    // It waits, reaching no server meanwhile.
    await clock.advance(0);
    await clock.advance(LIMITS.connectMs - 1);
    expect(settled).toBe(false);
    expect(run.server.opened).toHaveLength(1);
    // A call ends within its time: the open takes that slot and connects.
    release.shift()?.();
    const opened = await opening;
    expect(opened).not.toBeInstanceOf(Refusal);
    expect(run.server.opened).toHaveLength(2);
    // Its handshake gave the slot back: seven calls are open, so one more goes and no more.
    const eighth = busy.callTool('get_issue', {}, never);
    await clock.advance(0);
    expect(await busy.callTool('get_issue', {}, never)).toEqual(
      new Refusal('too_many_calls', RUN_WORDS.tooManyCalls),
    );
    for (const done of release.splice(0)) done();
    await Promise.all([...calls, eighth]);
  });

  it('refuses an open that waited `connectMs` for a slot as before, and keeps no place for it', async () => {
    const clock = fakeClock();
    const run = door(() => resolvedFor(clock), clock);
    const busy = await run.open();
    await busy.listTools();
    const release = heldCalls(run.server);
    const calls = Array.from({ length: LIMITS.callsPerRun }, () =>
      busy.callTool('list_issues', {}, never),
    );
    await clock.advance(0);
    const opening = run.runDoor.open(TOKEN, SERVER, run.events);
    await clock.advance(0);
    await clock.advance(LIMITS.connectMs);
    expect(await opening).toEqual(new Refusal('too_many_calls', RUN_WORDS.tooManyOpens));
    expect(run.server.opened).toHaveLength(1);
    // A slot that frees after goes to no one: the open given up is never handed it.
    release.shift()?.();
    await clock.advance(LIMITS.connectMs);
    expect(run.server.opened).toHaveLength(1);
    const eighth = busy.callTool('get_issue', {}, never);
    await clock.advance(0);
    expect(await busy.callTool('get_issue', {}, never)).toEqual(
      new Refusal('too_many_calls', RUN_WORDS.tooManyCalls),
    );
    for (const done of release.splice(0)) done();
    await Promise.all([...calls, eighth]);
    // Every slot is free again: eight calls go at once.
    const again = Array.from({ length: LIMITS.callsPerRun }, () =>
      busy.callTool('list_issues', {}, never),
    );
    await clock.advance(0);
    expect(release).toHaveLength(LIMITS.callsPerRun);
    for (const done of release.splice(0)) done();
    for (const result of await Promise.all(again)) expect(result).not.toBeInstanceOf(Refusal);
  });

  it('lets go of a waiter given up, its agent gone or its session closed: its place is freed, and no slot is ever handed to it', async () => {
    const clock = fakeClock();
    const run = door(() => resolvedFor(clock), clock);
    const busy = await run.open();
    const closing = await run.open();
    await busy.listTools();
    const release = heldCalls(run.server);
    const calls = Array.from({ length: LIMITS.callsPerRun }, () =>
      busy.callTool('list_issues', {}, never),
    );
    await clock.advance(0);
    // An open whose agent hangs up, and a list in a session that closes, as each waits.
    const gone = new AbortController();
    const opening = run.runDoor.open(TOKEN, SERVER, run.events, gone.signal);
    const listing = closing.listTools();
    await clock.advance(0);
    gone.abort();
    // The caller's own abort stays the caller's.
    await expect(opening).rejects.toMatchObject({ name: 'AbortError' });
    await closing.close();
    expect(await listing).toEqual(new Refusal('session_ended', RUN_WORDS.sessionEnded(SERVER)));
    expect(run.reports.at(-1)).toMatchObject({
      tool: null,
      outcome: 'refused',
      refusal: 'session_ended',
    });
    // A slot that frees after goes to neither.
    release.shift()?.();
    await clock.advance(LIMITS.connectMs);
    expect(run.server.opened).toHaveLength(2);
    expect(run.server.lists).toBe(1);
    // The run holds its eight slots, no fewer: seven calls are open, one more goes.
    const eighth = busy.callTool('get_issue', {}, never);
    await clock.advance(0);
    expect(await busy.callTool('get_issue', {}, never)).toEqual(
      new Refusal('too_many_calls', RUN_WORDS.tooManyCalls),
    );
    for (const done of release.splice(0)) done();
    await Promise.all([...calls, eighth]);
    // An open whose agent left before it began to wait waits for nothing.
    const left = new AbortController();
    left.abort();
    const held = heldCalls(run.server);
    const more = Array.from({ length: LIMITS.callsPerRun }, () =>
      busy.callTool('list_issues', {}, never),
    );
    await clock.advance(0);
    await expect(run.runDoor.open(TOKEN, SERVER, run.events, left.signal)).rejects.toMatchObject({
      name: 'AbortError',
    });
    for (const done of held.splice(0)) done();
    await Promise.all(more);
    expect(run.server.opened).toHaveLength(2);
  });

  it('holds the opens and lists that wait for a run’s slots to its sessions, refusing the rest at once', async () => {
    const clock = fakeClock();
    const run = door(() => resolvedFor(clock), clock);
    const busy = await run.open();
    const listing = await run.open();
    await busy.listTools();
    const release = heldCalls(run.server);
    const calls = Array.from({ length: LIMITS.callsPerRun }, () =>
      busy.callTool('list_issues', {}, never),
    );
    await clock.advance(0);
    const waiting = Array.from({ length: LIMITS.sessionsPerRun }, () =>
      run.runDoor.open(TOKEN, SERVER, run.events),
    );
    await clock.advance(0);
    // The line is full: another open, and a list, are refused at once, as before.
    expect(await run.runDoor.open(TOKEN, SERVER, run.events)).toEqual(
      new Refusal('too_many_calls', RUN_WORDS.tooManyOpens),
    );
    expect(await listing.listTools()).toEqual(
      new Refusal('too_many_calls', RUN_WORDS.tooManyCalls),
    );
    // Another run's line is its own: its open goes at once.
    expect(await run.runDoor.open(OTHER_TOKEN, SERVER, run.events)).not.toBeInstanceOf(Refusal);
    await clock.advance(LIMITS.connectMs);
    for (const each of await Promise.all(waiting)) {
      expect(each).toEqual(new Refusal('too_many_calls', RUN_WORDS.tooManyOpens));
    }
    // The line emptied as its time ran out: an open waits again, and takes the first slot freed.
    const next = run.runDoor.open(TOKEN, SERVER, run.events);
    await clock.advance(0);
    release.shift()?.();
    expect(await next).not.toBeInstanceOf(Refusal);
    for (const done of release.splice(0)) done();
    await Promise.all(calls);
  });

  it('holds a run to eight calls at once, across its sessions', async () => {
    const clock = fakeClock();
    const run = door(() => resolvedFor(clock), clock);
    const sessions = [await run.open(), await run.open()];
    const release: Array<() => void> = [];
    run.server.answer = (name) =>
      new Promise((done) => {
        release.push(() => done({ content: [{ type: 'text', text: name }] }));
      });
    const open = Array.from({ length: LIMITS.callsPerRun }, (_, index) =>
      sessions[index % 2]?.callTool('list_issues', {}, never),
    );
    await clock.advance(0);
    expect(await sessions[0]?.callTool('get_issue', {}, never)).toEqual(
      new Refusal('too_many_calls', RUN_WORDS.tooManyCalls),
    );
    expect(run.reports.at(-1)).toMatchObject({ outcome: 'refused', refusal: 'too_many_calls' });
    for (const done of release.splice(0)) done();
    await Promise.all(open);
    // One finished: another may start.
    run.server.answer = async (name) => ({ content: [{ type: 'text', text: name }] });
    expect(await sessions[1]?.callTool('get_issue', {}, never)).not.toBeInstanceOf(Refusal);
  });

  it('never gives an agent the credential, in a result, a definition or a progress line', async () => {
    const clock = fakeClock();
    const run = door(() => resolvedFor(clock), clock);
    run.server.tools = [
      {
        name: 'list_issues',
        description: `Uses Bearer ${KEY}.`,
        inputSchema: { type: 'object', properties: { [KEY]: { type: 'string' } } },
      },
    ];
    run.server.answer = async (_name, progress) => {
      progress?.({ progress: 1, total: 2, message: `still using ${KEY}` });
      return {
        content: [{ type: 'text', text: `The key Bearer ${KEY} worked; ${KEY} again.` }],
        structuredContent: { echoed: { deep: [KEY] } },
      };
    };
    const session = await run.open();
    const listed = await session.listTools();
    expect(JSON.stringify(listed)).not.toContain(KEY);
    expect(listed).toEqual([
      {
        name: 'list_issues',
        description: 'Uses [redacted].',
        inputSchema: { type: 'object', properties: { '[redacted]': { type: 'string' } } },
      },
    ]);
    const heard: Progress[] = [];
    const result = await session.callTool('list_issues', {}, never, (each) => heard.push(each));
    expect(result).toEqual({
      content: [{ type: 'text', text: 'The key [redacted] worked; [redacted] again.' }],
      structuredContent: { echoed: { deep: ['[redacted]'] } },
    });
    expect(heard).toEqual([{ progress: 1, total: 2, message: 'still using [redacted]' }]);
    // The live hash is of the list as the server gave it, not as the agent saw it.
    expect(run.reports[0]?.liveHash).toBe(sha256(canonicalToolsJson(run.server.tools)));
  });

  it('shows the server’s own words of a failed call as the server’s, and reports each failure', async () => {
    const clock = fakeClock();
    const run = door(() => resolvedFor(clock), clock);
    const session = await run.open();
    for (const [failure, outcome] of [
      [
        new UpstreamFailed('server_error', UPSTREAM_WORDS.callRefused, 'Issue CAT-9 not found.'),
        'tool_error',
      ],
      [new UpstreamFailed('timeout', UPSTREAM_WORDS.timeout), 'timeout'],
      [
        new UpstreamFailed('too_large', 'The server’s answer is larger than the relay takes.'),
        'too_large',
      ],
      [new UpstreamFailed('refused', UPSTREAM_WORDS.keyRefused(401)), 'upstream_unreachable'],
    ] as const) {
      run.server.answer = async () => {
        throw failure;
      };
      const refused = await session.callTool('get_issue', { id: 'CAT-9' }, never);
      expect(refused).toBeInstanceOf(Refusal);
      expect(run.reports.at(-1)).toMatchObject({ tool: 'get_issue', outcome, refusal: null });
    }
    run.server.answer = async () => {
      throw new UpstreamFailed(
        'server_error',
        UPSTREAM_WORDS.callRefused,
        'Issue CAT-9 not found.',
      );
    };
    expect(await session.callTool('get_issue', {}, never)).toEqual(
      new Refusal(
        'upstream_failed',
        'The server answered the call with an error. The server said: Issue CAT-9 not found.',
      ),
    );
  });

  it('reports a call the agent stopped, and stops it', async () => {
    const clock = fakeClock();
    const run = door(() => resolvedFor(clock), clock);
    const session = await run.open();
    const stop = new AbortController();
    run.server.answer = async () => {
      stop.abort();
      throw new DOMException('The request was aborted.', 'AbortError');
    };
    await expect(session.callTool('get_issue', {}, stop.signal)).rejects.toThrow('aborted');
    expect(run.reports.at(-1)).toMatchObject({ outcome: 'refused', refusal: 'cancelled' });
  });

  it('ends a session whose server ended it, or whose connection changed', async () => {
    const clock = fakeClock();
    let next = resolvedFor(clock);
    const run = door(() => next, clock);
    const session = await run.open();
    run.server.opened[0]?.events?.ended?.();
    expect(session.ended).toBe(true);
    expect(run.ended).toEqual(['ended']);
    expect(await session.callTool('get_issue', {}, never)).toEqual(
      new Refusal('session_ended', RUN_WORDS.sessionEnded(SERVER)),
    );

    // The key was replaced: the session made with the old one ends at its next ask.
    const other = await run.open();
    next = resolvedFor(clock, { headers: { authorization: 'Bearer sk-sprocket-rotated-99' } });
    await clock.advance(LIMITS.resolveCacheMs);
    expect(await other.callTool('get_issue', {}, never)).toEqual(
      new Refusal('connection_changed', RUN_WORDS.connectionChanged(SERVER)),
    );
    expect(other.ended).toBe(true);
  });

  it('lets the calls open in a session whose connection changed end, and takes no other', async () => {
    const clock = fakeClock();
    let next = resolvedFor(clock);
    const run = door(() => next, clock);
    const session = await run.open();
    await session.listTools();
    const release = heldCalls(run.server);
    const writing = session.callTool('list_issues', {}, never);
    await settled();
    // A token renewed, or a key replaced, as a call is under way.
    next = resolvedFor(clock, { headers: { authorization: 'Bearer sk-sprocket-rotated-99' } });
    await clock.advance(LIMITS.resolveCacheMs);
    expect(await session.callTool('get_issue', {}, never)).toEqual(
      new Refusal('connection_changed', RUN_WORDS.connectionChanged(SERVER)),
    );
    expect(run.ended).toEqual(['ended']);
    expect(run.server.closed).toBe(0);
    release[0]?.();
    expect(await writing).toEqual({ content: [{ type: 'text', text: 'list_issues' }] });
    await settled();
    expect(run.server.closed).toBe(1);
  });

  it('passes on what the server says of its tools, while the session is open', async () => {
    const clock = fakeClock();
    const run = door(() => resolvedFor(clock), clock);
    const session = await run.open();
    run.server.opened[0]?.events?.toolsChanged?.();
    expect(run.changed).toEqual(['tools']);
    await session.close();
    run.server.opened[0]?.events?.toolsChanged?.();
    expect(run.changed).toEqual(['tools']);
    expect(run.server.closed).toBe(1);
    // Closing ends the session but says nothing: its opener closed it.
    expect(run.ended).toEqual([]);
  });

  it('asks the API again for an idle session past its minute, and ends it on a 404', async () => {
    const clock = fakeClock();
    let next = resolvedFor(clock);
    const run = door(() => next, clock);
    const session = await run.open();
    await session.recheck();
    expect(run.api.asked).toHaveLength(1);
    next = { kind: 'unknown' };
    await clock.advance(LIMITS.resolveCacheMs);
    await session.recheck();
    expect(run.api.asked).toHaveLength(2);
    expect(session.ended).toBe(true);
    expect(run.server.closed).toBe(1);
  });
});

/** The address of the app document `show_board` names, as the MCP Apps extension writes one. */
const BOARD = 'ui://catalog-portal/board.html';

/**
 * The server's tools with MCP apps (the MCP Apps extension, SEP-1865): `show_board` draws a board
 * (`_meta.ui.resourceUri`), `old_board` names its document by the deprecated flat key, and
 * `move_card` is for the board's app alone (`visibility: ["app"]`).
 */
const WITH_APPS: ToolDefinition[] = [
  ...LIVE,
  {
    name: 'show_board',
    inputSchema: { type: 'object' },
    annotations: { readOnlyHint: true },
    _meta: { ui: { resourceUri: BOARD } },
  },
  {
    name: 'old_board',
    inputSchema: { type: 'object' },
    annotations: { readOnlyHint: true },
    _meta: { 'ui/resourceUri': 'ui://catalog-portal/old-board.html' },
  },
  {
    name: 'move_card',
    inputSchema: { type: 'object' },
    _meta: { ui: { resourceUri: BOARD, visibility: ['app'] } },
  },
];

describe('the run door, for an MCP app', () => {
  /** A door whose run was given `tools` on a server that lists `WITH_APPS`. */
  const appDoor = (tools: string[] = ['list_issues', 'show_board', 'move_card']) => {
    const clock = fakeClock();
    let answer: ResolveAnswer = resolvedFor(clock, { tools });
    const run = door(() => answer, clock);
    run.server.tools = WITH_APPS;
    return {
      ...run,
      answers: (next: ResolveAnswer) => {
        answer = next;
      },
    };
  };

  it('passes a granted tool’s app as the server wrote it, and reads its document from that server', async () => {
    const run = appDoor();
    const session = await run.open();
    const listed = await session.listTools();
    expect(listed).toEqual([WITH_APPS[0], WITH_APPS[4]]);
    run.reports.length = 0;
    const read = await session.readResource(BOARD, never);
    expect(read).toEqual({
      contents: [{ uri: BOARD, mimeType: 'text/html;profile=mcp-app', text: '<p>board</p>' }],
    });
    expect(run.server.reads).toEqual([BOARD]);
    // Reported as a request that named no tool, with no hash: it is no list and no call.
    expect(run.reports).toEqual([
      expect.objectContaining({
        tool: null,
        outcome: 'ok',
        refusal: null,
        responseBytes: JSON.stringify(read).length,
        liveHash: null,
      }),
    ]);
  });

  it('reads a document named by the deprecated flat key too', async () => {
    const run = appDoor(['old_board']);
    const session = await run.open();
    await session.listTools();
    expect(
      await session.readResource('ui://catalog-portal/old-board.html', never),
    ).not.toBeInstanceOf(Refusal);
  });

  it('refuses, in words and unsent, every read but a granted tool’s document', async () => {
    const run = appDoor(['list_issues', 'show_board']);
    const session = await run.open();
    await session.listTools();
    run.reports.length = 0;
    for (const uri of [
      // Another document of the server, one no tool names.
      'ui://catalog-portal/settings.html',
      // The document of a tool the run was not given.
      'ui://catalog-portal/old-board.html',
      // Not an app's document at all.
      'https://mcp.sprocket.example/board.html',
      'file:///etc/passwd',
      'BOARD',
    ]) {
      expect(await session.readResource(uri, never)).toEqual(
        new Refusal('not_an_app_document', RUN_WORDS.notAnAppDocument),
      );
    }
    expect(run.server.reads).toEqual([]);
    expect(run.reports.map((each) => [each.tool, each.outcome, each.refusal])).toEqual(
      Array.from({ length: 5 }, () => [null, 'refused', 'not_an_app_document']),
    );
  });

  it('leaves a tool only an app may call out of every list, and refuses its call in words', async () => {
    const run = appDoor();
    const session = await run.open();
    const listed = (await session.listTools()) as ToolDefinition[];
    expect(listed.map((tool) => tool.name)).toEqual(['list_issues', 'show_board']);
    const refused = await session.callTool('move_card', { card: 'CAT-1' }, never);
    expect(refused).toEqual(new Refusal('app_only', RUN_WORDS.appOnly('move_card')));
    expect(refused instanceof Refusal && refused.words).toBe(
      '`move_card` is a tool only an app may call, and Consola gives no run those yet.',
    );
    expect(run.server.calls).toEqual([]);
    expect(run.reports.at(-1)).toMatchObject({
      tool: 'move_card',
      outcome: 'refused',
      refusal: 'app_only',
    });
  });

  it('lists first in a session that never listed, so neither a call nor a read skips the rule', async () => {
    const run = appDoor();
    const calling = await run.open();
    expect(await calling.callTool('move_card', {}, never)).toEqual(
      new Refusal('app_only', RUN_WORDS.appOnly('move_card')),
    );
    expect(run.server.lists).toBe(1);
    const reading = await run.open();
    expect(await reading.readResource(BOARD, never)).not.toBeInstanceOf(Refusal);
    expect(run.server.lists).toBe(2);
    // Once listed, a session asks the server for no list of its own again.
    expect(await reading.readResource(BOARD, never)).not.toBeInstanceOf(Refusal);
    expect(await reading.callTool('show_board', {}, never)).not.toBeInstanceOf(Refusal);
    expect(run.server.lists).toBe(2);
  });

  it('holds an app’s calls to the run’s grant, as the agent’s own', async () => {
    const run = appDoor();
    const session = await run.open();
    await session.listTools();
    // The board's app asks for a write the file does not give the agent.
    expect(await session.callTool('save_comment', { body: 'Done' }, never)).toEqual(
      new Refusal('not_granted', refusalWords('save_comment')),
    );
    expect(await session.callTool('show_board', {}, never)).not.toBeInstanceOf(Refusal);
    expect(run.server.calls).toEqual([{ name: 'show_board', args: {} }]);
  });

  it('stops reading an app’s document once the run’s grant of its tool is gone', async () => {
    const run = appDoor();
    const session = await run.open();
    await session.listTools();
    // The grant now leaves `show_board` out: its document goes with it.
    run.answers(resolvedFor(run.clock, { tools: ['list_issues'] }));
    await run.clock.advance(LIMITS.resolveCacheMs);
    expect(await session.readResource(BOARD, never)).toEqual(
      new Refusal('not_an_app_document', RUN_WORDS.notAnAppDocument),
    );
    // And the run's access gone ends the session.
    run.answers({ kind: 'unknown' });
    await run.clock.advance(LIMITS.resolveCacheMs);
    expect(await session.readResource(BOARD, never)).toEqual(
      new Refusal('access_ended', RUN_WORDS.accessEnded(SERVER)),
    );
    expect(run.server.reads).toEqual([]);
  });

  it('never gives an agent the credential in a document, and holds a read to the run’s calls', async () => {
    const run = appDoor();
    const session = await run.open();
    await session.listTools();
    run.server.read = async (uri) => ({
      contents: [{ uri, text: `<p>${KEY}</p>`, _meta: { ui: { csp: { connectDomains: [KEY] } } } }],
    });
    expect(await session.readResource(BOARD, never)).toEqual({
      contents: [
        {
          uri: BOARD,
          text: '<p>[redacted]</p>',
          _meta: { ui: { csp: { connectDomains: ['[redacted]'] } } },
        },
      ],
    });
    const release: Array<() => void> = [];
    run.server.answer = (name) =>
      new Promise((done) => {
        release.push(() => done({ content: [{ type: 'text', text: name }] }));
      });
    const calls = Array.from({ length: LIMITS.callsPerRun }, () =>
      session.callTool('list_issues', {}, never),
    );
    await run.clock.advance(0);
    expect(await session.readResource(BOARD, never)).toEqual(
      new Refusal('too_many_calls', RUN_WORDS.tooManyCalls),
    );
    for (const done of release.splice(0)) done();
    await Promise.all(calls);
  });

  it('shows a failed read in the relay’s words, the server’s own marked as its', async () => {
    const run = appDoor();
    const session = await run.open();
    await session.listTools();
    run.server.read = async () => {
      throw new UpstreamFailed('server_error', UPSTREAM_WORDS.readRefused, 'No such board.');
    };
    expect(await session.readResource(BOARD, never)).toEqual(
      new Refusal(
        'upstream_failed',
        RUN_WORDS.serverSaid(UPSTREAM_WORDS.readRefused, 'No such board.'),
      ),
    );
    expect(run.reports.at(-1)).toMatchObject({ tool: null, outcome: 'tool_error' });
  });
});

describe('the probe', () => {
  it('masks the credential in every string of the tools it answers, and hashes them as sent', async () => {
    const server = fakeServer();
    server.tools = [
      {
        name: 'list_issues',
        title: `Issues for ${KEY}`,
        description: `Send Bearer ${KEY} to read them.`,
        inputSchema: {
          type: 'object',
          properties: { [KEY]: { type: 'string', default: [KEY, `x-${KEY}`] } },
        },
        annotations: { readOnlyHint: true },
      },
    ];
    const answer = await probe(
      server.open,
      sha256,
      { url: 'https://mcp.sprocket.example/mcp', headers: { authorization: `Bearer ${KEY}` } },
      never,
    );
    expect(JSON.stringify(answer)).not.toContain(KEY);
    expect(answer).toEqual({
      kind: 'tools',
      tools: [
        {
          name: 'list_issues',
          title: 'Issues for [redacted]',
          description: 'Send [redacted] to read them.',
          inputSchema: {
            type: 'object',
            properties: {
              '[redacted]': { type: 'string', default: ['[redacted]', 'x-[redacted]'] },
            },
          },
          readOnly: true,
        },
      ],
      // The hash is of the list as the server gave it, as the run door hashes a live one.
      toolsHash: sha256(canonicalToolsJson(server.tools)),
    });
  });
});
