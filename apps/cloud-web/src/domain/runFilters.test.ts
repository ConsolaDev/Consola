import { describe, expect, it } from 'vitest';
import {
  factoriesByTeam,
  filtersOfQuery,
  hasFilters,
  NO_FILTERS,
  queryOfFilters,
  SEARCH_MAX,
  toggleMine,
  togglePhase,
  withFactory,
  withSearch,
  withTeam,
} from './runFilters';
import type { RunFacets } from './runs';

describe('filtersOfQuery and queryOfFilters', () => {
  it('names no filters with an empty query', () => {
    expect(filtersOfQuery('')).toEqual(NO_FILTERS);
    expect(queryOfFilters(NO_FILTERS)).toBe('');
    expect(hasFilters(NO_FILTERS)).toBe(false);
  });

  it('round-trips every filter in one order, whatever order the address had', () => {
    const query = 'q=deploy+bot&phase=needs-you&phase=active&mine=1&factory=f-1';
    const filters = filtersOfQuery(query);
    expect(filters).toEqual({
      phases: ['active', 'needs-you'],
      factoryId: 'f-1',
      teamId: null,
      mine: true,
      q: 'deploy bot',
    });
    expect(queryOfFilters(filters)).toBe(
      'factory=f-1&mine=1&phase=active&phase=needs-you&q=deploy+bot',
    );
    expect(filtersOfQuery(queryOfFilters(filters))).toEqual(filters);
  });

  it('reads a leading ?', () => {
    expect(filtersOfQuery('?phase=failed').phases).toEqual(['failed']);
  });

  it('drops what this build does not know, and repeats nothing', () => {
    const filters = filtersOfQuery('phase=paused&phase=failed&phase=failed');
    expect(filters.phases).toEqual(['failed']);
  });

  it('opens an older link’s list without the filters it no longer offers', () => {
    expect(
      filtersOfQuery('factory=f-1&automation=review&trigger=cron&background=1&mine=1'),
    ).toEqual({ ...NO_FILTERS, factoryId: 'f-1', mine: true });
  });

  it('keeps a factory over a team, which it belongs to', () => {
    const filters = filtersOfQuery('team=t-1&factory=f-1');
    expect(filters).toMatchObject({ factoryId: 'f-1', teamId: null });
    expect(filtersOfQuery('team=t-1')).toMatchObject({ factoryId: null, teamId: 't-1' });
  });

  it('ignores blank values and cuts a search to what the API takes', () => {
    expect(filtersOfQuery('factory=&team=%20')).toEqual(NO_FILTERS);
    expect(filtersOfQuery(`q=${'x'.repeat(SEARCH_MAX + 5)}`).q).toHaveLength(SEARCH_MAX);
  });

  it('writes no blank search', () => {
    expect(queryOfFilters(withSearch(NO_FILTERS, '   '))).toBe('');
  });
});

describe('the chips', () => {
  it('turns a phase on and off, keeping the chips’ order', () => {
    const one = togglePhase(NO_FILTERS, 'stopped');
    const two = togglePhase(one, 'active');
    expect(two.phases).toEqual(['active', 'stopped']);
    expect(togglePhase(two, 'active').phases).toEqual(['stopped']);
  });

  it('turns My runs on and off', () => {
    const mine = toggleMine(NO_FILTERS);
    expect(mine.mine).toBe(true);
    expect(toggleMine(mine).mine).toBe(false);
  });
});

describe('the factory and team', () => {
  it('takes a team in place of a factory, and a factory in place of a team', () => {
    expect(withTeam(withFactory(NO_FILTERS, 'f-1'), 't-1')).toMatchObject({
      teamId: 't-1',
      factoryId: null,
    });
    expect(withFactory(withTeam(NO_FILTERS, 't-1'), 'f-1')).toMatchObject({
      teamId: null,
      factoryId: 'f-1',
    });
  });

  it('picks every factory again', () => {
    expect(withFactory(withFactory(NO_FILTERS, 'f-1'), null)).toEqual(NO_FILTERS);
  });
});

const facets: RunFacets = {
  factories: [
    { id: 'f-2', name: 'Triage', teamId: 't-1', latestVersion: 1 },
    { id: 'f-1', name: 'Reviews', teamId: 't-1', latestVersion: 3 },
    { id: 'f-3', name: 'Billing', teamId: 't-2', latestVersion: 1 },
    { id: 'f-4', name: 'Orphan', teamId: 't-9', latestVersion: 1 },
  ],
  teams: [
    { id: 't-2', name: 'Payments' },
    { id: 't-1', name: 'Core' },
  ],
  automations: [],
};

describe('factoriesByTeam', () => {
  it('groups the factories under their teams, both by name, and the rest at the end', () => {
    expect(
      factoriesByTeam(facets).map((group) => [
        group.team?.name ?? null,
        group.factories.map((factory) => factory.name),
      ]),
    ).toEqual([
      ['Core', ['Reviews', 'Triage']],
      ['Payments', ['Billing']],
      [null, ['Orphan']],
    ]);
  });
});
