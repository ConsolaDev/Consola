import { describe, expect, expectTypeOf, it } from 'vitest';
import type { components } from './apiContract';
import {
  isLive,
  LIST_POLL_LIVE_MS,
  LIST_POLL_QUIET_MS,
  listPollDelay,
  mergeRefresh,
  PHASES,
  RUN_POLL_ACTIVE_MS,
  RUN_POLL_WAITING_MS,
  refreshLimit,
  runPollDelay,
  safeItemUrl,
  starterOf,
} from './runs';
import type { Phase, RunSummary } from './runs';

type Schemas = components['schemas'];

/** A run as the API answers one, with what a test changes. */
function aRun(overrides: Partial<RunSummary> = {}): RunSummary {
  return {
    id: 'run-1',
    kind: 'request',
    title: 'Review the pull request',
    status: 'running',
    phase: 'active',
    waitingOn: null,
    factory: { id: 'f-1', name: 'Reviews', version: 2 },
    teamId: 't-1',
    automation: null,
    parentId: null,
    trigger: 'manual',
    triggerDetail: 'web',
    startedBy: 'p-ada',
    item: null,
    runner: 'cloud',
    progress: null,
    children: null,
    summary: null,
    error: null,
    costUsd: null,
    createdAt: '2026-11-23T10:00:00.000Z',
    startedAt: '2026-11-23T10:00:05.000Z',
    finishedAt: null,
    updatedAt: '2026-11-23T10:01:00.000Z',
    ...overrides,
  };
}

const ada = {
  id: 'p-ada',
  name: 'Ada',
  email: 'ada@acme.test',
  image: null,
  role: 'owner' as const,
};

describe('the page’s copies of the contract', () => {
  it('names every phase the API counts, and only those', () => {
    expectTypeOf<(typeof PHASES)[number]>().toEqualTypeOf<Phase>();
    expectTypeOf<keyof Schemas['PhaseCounts']>().toEqualTypeOf<Phase>();
    expect([...PHASES].sort()).toEqual(['active', 'completed', 'failed', 'needs-you', 'stopped']);
  });
});

describe('isLive', () => {
  it('is a run that works or waits on someone', () => {
    expect(PHASES.filter((phase) => isLive({ phase }))).toEqual(['active', 'needs-you']);
  });
});

describe('refreshLimit', () => {
  it('reads every row shown again, a page at least, up to the API’s most', () => {
    expect(refreshLimit(0)).toBe(50);
    expect(refreshLimit(50)).toBe(50);
    expect(refreshLimit(73)).toBe(73);
    expect(refreshLimit(150)).toBe(100);
  });
});

describe('mergeRefresh', () => {
  const at = (minute: number) => `2026-11-23T10:${String(minute).padStart(2, '0')}:00.000Z`;
  const run = (id: string, minute: number, phase: Phase = 'active') =>
    aRun({ id, createdAt: at(minute), phase });

  it('takes the refresh whole when it reached every row shown', () => {
    const shown = { runs: [run('b', 2), run('a', 1)], nextCursor: null };
    const fresh = { runs: [run('c', 3), run('b', 2, 'completed'), run('a', 1)], nextCursor: null };
    expect(mergeRefresh(shown, fresh)).toEqual(fresh);
  });

  it('drops a run the refresh no longer lists within its reach', () => {
    const shown = { runs: [run('c', 3), run('b', 2), run('a', 1)], nextCursor: 'after-a' };
    const fresh = { runs: [run('c', 3), run('a', 1)], nextCursor: 'after-a' };
    expect(mergeRefresh(shown, fresh).runs.map((r) => r.id)).toEqual(['c', 'a']);
  });

  it('keeps rows new runs pushed past the refresh, and Load more goes on after them', () => {
    const shown = { runs: [run('c', 3), run('b', 2), run('a', 1)], nextCursor: 'after-a' };
    const fresh = { runs: [run('e', 5), run('d', 4), run('c', 3)], nextCursor: 'after-c' };
    expect(mergeRefresh(shown, fresh)).toEqual({
      runs: [run('e', 5), run('d', 4), run('c', 3), run('b', 2), run('a', 1)],
      nextCursor: 'after-a',
    });
  });

  it('orders runs made in the same instant by id, as the API does', () => {
    const shown = { runs: [run('b', 1), run('a', 1)], nextCursor: 'after-a' };
    const fresh = { runs: [run('c', 1), run('b', 1)], nextCursor: 'after-b' };
    expect(mergeRefresh(shown, fresh).runs.map((r) => r.id)).toEqual(['c', 'b', 'a']);
  });
});

describe('listPollDelay', () => {
  it('reads often while a run shown can change, and seldom once none can', () => {
    expect(listPollDelay([{ phase: 'completed' }, { phase: 'needs-you' }])).toBe(LIST_POLL_LIVE_MS);
    expect(listPollDelay([{ phase: 'completed' }, { phase: 'failed' }])).toBe(LIST_POLL_QUIET_MS);
    expect(listPollDelay([])).toBe(LIST_POLL_QUIET_MS);
  });
});

describe('runPollDelay', () => {
  it('reads a working run every few seconds', () => {
    expect(runPollDelay({ run: { phase: 'active' } })).toBe(RUN_POLL_ACTIVE_MS);
  });

  it('reads a run that waits on someone more slowly', () => {
    expect(runPollDelay({ run: { phase: 'needs-you' } })).toBe(RUN_POLL_WAITING_MS);
  });

  it('stops once the run has ended', () => {
    expect(runPollDelay({ run: { phase: 'failed' } })).toBeNull();
    expect(runPollDelay({ run: { phase: 'completed' } })).toBeNull();
  });
});

describe('starterOf', () => {
  it('names a member', () => {
    expect(starterOf({ startedBy: 'p-ada' }, [ada])).toEqual({ kind: 'member', member: ada });
  });

  it('says someone left when the members list no longer holds them', () => {
    expect(starterOf({ startedBy: 'p-bob' }, [ada])).toEqual({ kind: 'left', personId: 'p-bob' });
  });

  it('names nobody before the members are known, and for a run no person started', () => {
    expect(starterOf({ startedBy: 'p-ada' }, null)).toEqual({ kind: 'unknown', personId: 'p-ada' });
    expect(starterOf({ startedBy: null }, [ada])).toEqual({ kind: 'none' });
  });
});

describe('safeItemUrl', () => {
  it('keeps an https address', () => {
    expect(safeItemUrl('https://github.com/acme/app/pull/12')).toBe(
      'https://github.com/acme/app/pull/12',
    );
  });

  it('refuses anything else, which would land in a link', () => {
    expect(safeItemUrl('javascript:alert(1)')).toBeNull();
    expect(safeItemUrl('http://github.com/acme/app/pull/12')).toBeNull();
    expect(safeItemUrl('not a url')).toBeNull();
  });
});
