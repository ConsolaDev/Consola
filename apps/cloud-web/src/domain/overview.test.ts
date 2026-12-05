import { describe, expect, it } from 'vitest';
import {
  countMove,
  countText,
  firstRunAction,
  firstRunOf,
  firstRunWords,
  hashOfPhase,
  OVERVIEW_TILES,
  overviewPollDelay,
  runChanges,
  tileIsLit,
  tileWords,
} from './overview';
import { filtersOfQuery } from './runFilters';
import { LIST_POLL_LIVE_MS, LIST_POLL_QUIET_MS } from './runs';
import type { Phase, PhaseCounts, RunSummary } from './runs';
import { runsRouteOfHash } from './runsRoute';

/** A run as the API answers one, with what a test changes. */
function aRun(overrides: Partial<RunSummary> = {}): RunSummary {
  return {
    id: 'run-1',
    kind: 'automation',
    title: 'Review the pull request',
    status: 'running',
    phase: 'active',
    waitingOn: null,
    factory: { id: 'f-1', name: 'Reviews', version: 2 },
    teamId: 't-1',
    automation: 'review',
    parentId: null,
    trigger: 'manual',
    triggerDetail: null,
    startedBy: 'p-ada',
    item: null,
    runner: 'cloud',
    progress: null,
    children: null,
    summary: null,
    error: null,
    costUsd: null,
    createdAt: '2026-11-23T10:00:00.000Z',
    startedAt: null,
    finishedAt: null,
    updatedAt: '2026-11-23T10:00:00.000Z',
    ...overrides,
  };
}

const NONE: PhaseCounts = { active: 0, 'needs-you': 0, completed: 0, failed: 0, stopped: 0 };

describe('the tiles', () => {
  it('count what is happening, then how runs ended, and leave stopped runs to the list', () => {
    expect(OVERVIEW_TILES.map((tile) => tile.phase)).toEqual([
      'active',
      'needs-you',
      'completed',
      'failed',
    ]);
  });

  it('say a live phase as now and an ended one as all time, never today', () => {
    expect(OVERVIEW_TILES.map((tile) => [tile.label, tile.span])).toEqual([
      ['Running', 'now'],
      ['Needs you', 'now'],
      ['Completed', 'all time'],
      ['Failed', 'all time'],
    ]);
    for (const tile of OVERVIEW_TILES) {
      expect(`${tile.label} ${tile.span} ${tile.hint}`.toLowerCase()).not.toContain('today');
    }
  });

  it('each lead to the Runs list narrowed to its phase alone', () => {
    for (const tile of OVERVIEW_TILES) {
      const route = runsRouteOfHash(hashOfPhase(tile.phase));
      expect(route).toEqual({ kind: 'list', filters: filtersOfQuery(`phase=${tile.phase}`) });
      expect(route.kind === 'list' && route.filters.phases).toEqual([tile.phase]);
    }
    expect(hashOfPhase('needs-you')).toBe('#/runs?phase=needs-you');
  });

  it('say their count in words for a screen reader', () => {
    const [running, needsYou, completed, failed] = OVERVIEW_TILES;
    expect(tileWords(running, 3)).toBe('3 running now');
    expect(tileWords(needsYou, 1)).toBe('1 needs you now');
    expect(tileWords(needsYou, 2)).toBe('2 need you now');
    expect(tileWords(needsYou, 0)).toBe('0 need you now');
    expect(tileWords(completed, 128)).toBe('128 completed, all time');
    expect(tileWords(failed, 1)).toBe('1 failed, all time');
  });
});

describe('a tile’s colour', () => {
  it('is worn only by a live phase with runs in it', () => {
    const lit = (count: number) => OVERVIEW_TILES.filter((tile) => tileIsLit(tile, count));
    expect(lit(0)).toEqual([]);
    expect(lit(2).map((tile) => tile.phase)).toEqual(['active', 'needs-you']);
  });

  it('wears the glyph a run of its phase wears in the list', () => {
    expect(OVERVIEW_TILES.map((tile) => tile.look)).toEqual([
      'running',
      'needs-you',
      'completed',
      'failed',
    ]);
  });
});

describe('countText', () => {
  it('groups a count by thousands', () => {
    expect(countText(0)).toBe('0');
    expect(countText(999)).toBe('999');
    expect(countText(1284)).toBe('1,284');
  });
});

describe('countMove', () => {
  it('rolls a number the way it moved, and never as it first shows or stays', () => {
    expect(countMove(null, 4)).toBeNull();
    expect(countMove(4, 4)).toBeNull();
    expect(countMove(4, 5)).toBe('up');
    expect(countMove(5, 0)).toBe('down');
  });
});

describe('overviewPollDelay', () => {
  const run = (phase: Phase) => aRun({ phase });

  it('reads often while a run listed can still change', () => {
    expect(overviewPollDelay({ runs: [run('completed'), run('active')], counts: NONE })).toBe(
      LIST_POLL_LIVE_MS,
    );
    expect(overviewPollDelay({ runs: [run('needs-you')], counts: NONE })).toBe(LIST_POLL_LIVE_MS);
  });

  it('reads often while a run counted can change, though no row shows it', () => {
    const rows = [run('completed')];
    expect(overviewPollDelay({ runs: rows, counts: { ...NONE, active: 1 } })).toBe(
      LIST_POLL_LIVE_MS,
    );
    expect(overviewPollDelay({ runs: rows, counts: { ...NONE, 'needs-you': 2 } })).toBe(
      LIST_POLL_LIVE_MS,
    );
  });

  it('reads now and then once nothing can change', () => {
    const counts = { ...NONE, completed: 9, failed: 2, stopped: 1 };
    expect(overviewPollDelay({ runs: [run('completed'), run('failed')], counts })).toBe(
      LIST_POLL_QUIET_MS,
    );
    expect(overviewPollDelay({ runs: [], counts: NONE })).toBe(LIST_POLL_QUIET_MS);
  });
});

describe('runChanges', () => {
  it('finds the runs that arrived and the runs that ended, and nothing else', () => {
    const before = [
      aRun({ id: 'a', phase: 'active' }),
      aRun({ id: 'b', phase: 'needs-you' }),
      aRun({ id: 'c', phase: 'completed' }),
      aRun({ id: 'd', phase: 'active' }),
    ];
    const next = [
      aRun({ id: 'e', phase: 'active' }),
      aRun({ id: 'a', phase: 'completed' }),
      aRun({ id: 'b', phase: 'failed' }),
      aRun({ id: 'c', phase: 'completed' }),
      aRun({ id: 'd', phase: 'needs-you' }),
    ];
    expect(runChanges(before, next)).toEqual({ arrived: ['e'], ended: ['a', 'b'] });
  });

  it('finds nothing between the same rows', () => {
    const rows = [aRun({ id: 'a' }), aRun({ id: 'b', phase: 'completed' })];
    expect(runChanges(rows, rows)).toEqual({ arrived: [], ended: [] });
  });
});

describe('the first run', () => {
  const factory = (id: string, name: string) => ({ id, name, teamId: 't-1', latestVersion: 1 });

  it('goes straight to the New session of the one factory the person sees', () => {
    const first = firstRunOf([factory('f/1', 'Reviews')]);
    expect(first).toEqual({
      kind: 'session',
      factoryName: 'Reviews',
      hash: '#/factories/f%2F1/session',
    });
    expect(firstRunWords(first)).toBe(
      'Start a session with Reviews, and its run shows here as it works.',
    );
    expect(firstRunAction(first)).toBe('New session');
  });

  it('goes to the factories to pick one, when there are several', () => {
    const first = firstRunOf([factory('f-1', 'Reviews'), factory('f-2', 'Triage')]);
    expect(first).toEqual({ kind: 'factories', hasFactories: true, hash: '#/factories' });
    expect(firstRunWords(first)).toContain('one of your factories');
    expect(firstRunAction(first)).toBe('Go to factories');
  });

  it('goes to the factories to make the first, when there is none', () => {
    const first = firstRunOf([]);
    expect(first).toEqual({ kind: 'factories', hasFactories: false, hash: '#/factories' });
    expect(firstRunWords(first)).toContain('Make a factory');
  });
});
