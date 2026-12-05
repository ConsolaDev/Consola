import { isPhase, PHASES } from './runs';
import type { Phase, RunFacets } from './runs';

/**
 * What the Runs list is narrowed to. The address holds it (`#/runs?…`, `queryOfFilters`), so a
 * reload or a shared link shows the same list.
 *
 * A factory and a team are never both set: a factory belongs to one team, and the picker sets
 * one or the other.
 */
export type RunFilters = {
  /** Any of these phases; none is every phase. In `PHASES` order. */
  phases: Phase[];
  factoryId: string | null;
  teamId: string | null;
  /** Only the runs the person started. */
  mine: boolean;
  /** Words in a run's title, as typed. */
  q: string;
};

export const NO_FILTERS: RunFilters = {
  phases: [],
  factoryId: null,
  teamId: null,
  mine: false,
  q: '',
};

/** The longest search the API takes, in characters. */
export const SEARCH_MAX = 200;

/** `values` in `order`'s order, each once, keeping only what `order` holds. */
function ordered<Value extends string>(order: readonly Value[], values: readonly Value[]): Value[] {
  return order.filter((value) => values.includes(value));
}

function cutSearch(q: string): string {
  return Array.from(q).slice(0, SEARCH_MAX).join('');
}

/** A value of the address worth keeping: present, and not blank. */
function present(value: string | null): string | null {
  return value !== null && value.trim() !== '' ? value : null;
}

/**
 * The filters an address's query names (what follows `#/runs?`). A value this build does not
 * know (a phase, a parameter) is dropped and a contradiction settled, so an old or edited link
 * still opens a list.
 */
export function filtersOfQuery(query: string): RunFilters {
  const params = new URLSearchParams(query.startsWith('?') ? query.slice(1) : query);
  const factoryId = present(params.get('factory'));
  return {
    phases: ordered(PHASES, params.getAll('phase').filter(isPhase)),
    factoryId,
    teamId: factoryId === null ? present(params.get('team')) : null,
    mine: params.get('mine') === '1',
    q: cutSearch(params.get('q') ?? ''),
  };
}

/**
 * The query that names `filters` in the address, without its `?`: empty for none. One set of
 * filters always gives the same query, in one order, so equal lists have equal addresses.
 */
export function queryOfFilters(filters: RunFilters): string {
  const params = new URLSearchParams();
  if (filters.factoryId) params.set('factory', filters.factoryId);
  else if (filters.teamId) params.set('team', filters.teamId);
  if (filters.mine) params.set('mine', '1');
  for (const phase of ordered(PHASES, filters.phases)) params.append('phase', phase);
  const q = filters.q.trim();
  if (q) params.set('q', cutSearch(q));
  return params.toString();
}

/** Whether the list is narrowed at all. */
export function hasFilters(filters: RunFilters): boolean {
  return queryOfFilters(filters) !== '';
}

/** A phase chip pressed: the phase joins the ones shown, or leaves them. */
export function togglePhase(filters: RunFilters, phase: Phase): RunFilters {
  const phases = filters.phases.includes(phase)
    ? filters.phases.filter((shown) => shown !== phase)
    : [...filters.phases, phase];
  return { ...filters, phases: ordered(PHASES, phases) };
}

/** "My runs" pressed. */
export function toggleMine(filters: RunFilters): RunFilters {
  return { ...filters, mine: !filters.mine };
}

/** A factory picked, or every factory (null). It takes the team's place. */
export function withFactory(filters: RunFilters, factoryId: string | null): RunFilters {
  return { ...filters, factoryId, teamId: null };
}

/** A team picked, or every team (null): every factory it owns. */
export function withTeam(filters: RunFilters, teamId: string | null): RunFilters {
  return { ...filters, teamId, factoryId: null };
}

export function withSearch(filters: RunFilters, q: string): RunFilters {
  return { ...filters, q: cutSearch(q) };
}

/**
 * The factories the picker offers, under the team that owns each, the teams by name; a factory
 * whose team the person does not see sits in a group of its own (`team: null`) at the end.
 */
export function factoriesByTeam(facets: RunFacets): Array<{
  team: { id: string; name: string } | null;
  factories: RunFacets['factories'];
}> {
  const byName = (a: { name: string }, b: { name: string }) => a.name.localeCompare(b.name);
  const teams = [...facets.teams].sort(byName);
  const groups = teams
    .map((team) => ({
      team,
      factories: facets.factories.filter((factory) => factory.teamId === team.id).sort(byName),
    }))
    .filter((group) => group.factories.length > 0);
  const known = new Set(teams.map((team) => team.id));
  const others = facets.factories.filter((factory) => !known.has(factory.teamId)).sort(byName);
  return others.length > 0 ? [...groups, { team: null, factories: others }] : groups;
}
