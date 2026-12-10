import type { DashboardPlace } from './dashboardPlace';
import { checkFactoryName } from './factories';
import { hashOfFactoryPage, hashOfFactorySettings } from './factoryNav';
import { NO_FILTERS, withFactory } from './runFilters';
import { hashOfRunsList } from './runsRoute';

/*
 * The factory picker, after Entire's: the Agents panel shows one factory at a time, the current
 * one, with only its pages under it, and the picker (from the panel, or from the breadcrumb bar)
 * switches to another. The rules for which factory is current, where picking one leads, and how
 * the picker and the Factories page find a factory by what is typed are here.
 */

/**
 * The factory the panel shows, among those the API lists: the one the address names
 * (`factoryNamedBy`), else the one the person last picked in this workspace (`remembered`, as
 * this browser keeps it), else the first listed; null only when none is listed. A factory the
 * list does not hold (gone, or now another team's) is passed over, so the panel always shows one
 * the person can open.
 */
export function currentFactoryOf<Factory extends { readonly id: string }>(
  factories: readonly Factory[],
  named: string | null,
  remembered: string | null,
): Factory | null {
  const listed = (id: string | null) =>
    id === null ? undefined : factories.find((factory) => factory.id === id);
  return listed(named) ?? listed(remembered) ?? factories[0] ?? null;
}

/**
 * Where picking `factoryId` leads, keeping the kind of page: a factory's page opens the same page
 * of the picked factory; the Runs list, narrowed to the picked factory (its other filters kept,
 * as the list's own factory chip keeps them); a run, the picked factory's runs; anywhere else
 * (Overview, Factories, MCPs) its definition.
 */
export function destinationOfPick(place: DashboardPlace, factoryId: string): string {
  switch (place.kind) {
    case 'factory':
      return place.page === 'settings' && place.settingsSection
        ? hashOfFactorySettings(factoryId, place.settingsSection)
        : hashOfFactoryPage(factoryId, place.page);
    case 'runs':
      return hashOfRunsList(withFactory(place.filters, factoryId));
    case 'run':
      return hashOfRunsList(withFactory(NO_FILTERS, factoryId));
    case 'section':
      return hashOfFactoryPage(factoryId);
  }
}

/** The Runs list narrowed to one factory: the address of the panel's Runs row under the picker. */
export function hashOfFactoryRuns(factoryId: string): string {
  return hashOfRunsList(withFactory(NO_FILTERS, factoryId));
}

/** What is typed, as it is matched: its words, one space apart, in lower case. */
function searchable(text: string): string {
  return text.trim().replaceAll(/\s+/g, ' ').toLowerCase();
}

/**
 * Where `query` is found in `text`, ignoring case and the spaces around and between its words:
 * the first match's start and end in `text`, or null for none, or for nothing typed. A text whose
 * lower case is not as long as itself (a few letters outside English's) is matched, never marked.
 */
export function matchIn(text: string, query: string): { start: number; end: number } | null {
  const wanted = searchable(query);
  if (wanted === '') return null;
  const lower = text.toLowerCase();
  if (lower.length !== text.length) return null;
  // Spaces in the text count as one, so "release  bot" is found by "release bot".
  const collapsed: number[] = [];
  let flat = '';
  for (let index = 0; index < lower.length; index++) {
    const char = /\s/.test(lower[index] ?? '') ? ' ' : (lower[index] ?? '');
    if (char === ' ' && flat.endsWith(' ')) continue;
    flat += char;
    collapsed.push(index);
  }
  const at = flat.indexOf(wanted);
  if (at === -1) return null;
  const start = collapsed[at] ?? 0;
  const last = collapsed[at + wanted.length - 1] ?? start;
  return { start, end: last + 1 };
}

/** Whether `text` holds what is typed, as `matchIn` finds it; anything holds nothing typed. */
function holds(text: string, query: string): boolean {
  const wanted = searchable(query);
  return wanted === '' || searchable(text).includes(wanted);
}

/**
 * How well a name holds what is typed, best first: at its start, at the start of one of its words,
 * or anywhere in it.
 */
function rankOf(name: string, wanted: string): 0 | 1 | 2 {
  const text = searchable(name);
  if (text.startsWith(wanted)) return 0;
  return text.split(/[\s\p{P}]+/u).some((word) => word.startsWith(wanted)) ? 1 : 2;
}

/**
 * The factories the picker lists for what is typed: those whose name holds it, the ones that
 * start with it first, then those with a word that does, then the rest, each in the API's order.
 * Nothing typed lists them all, in the API's order.
 */
export function factoriesNamed<Factory extends { readonly name: string }>(
  factories: readonly Factory[],
  query: string,
): Factory[] {
  const wanted = searchable(query);
  if (wanted === '') return [...factories];
  return factories
    .flatMap((factory, index) =>
      holds(factory.name, query) ? [{ factory, index, rank: rankOf(factory.name, wanted) }] : [],
    )
    .sort((a, b) => a.rank - b.rank || a.index - b.index)
    .map(({ factory }) => factory);
}

/**
 * The factories the Factories page lists for its search: those whose name, alias (beside its
 * name) or team's name (its second line) holds what is typed, in the API's order.
 */
export function factoriesMatching<
  Factory extends { readonly name: string; readonly alias?: string; readonly teamId: string },
>(
  factories: readonly Factory[],
  teams: ReadonlyArray<{ readonly id: string; readonly name: string }>,
  query: string,
): Factory[] {
  return factories.filter((factory) => {
    const team = teams.find((listed) => listed.id === factory.teamId);
    return (
      holds(factory.name, query) ||
      (factory.alias !== undefined && holds(factory.alias, query)) ||
      (team !== undefined && holds(team.name, query))
    );
  });
}

/**
 * The name a new factory would take from what was typed where no factory matched it, offered as
 * "New factory named “…”": the text, trimmed, when it is a name the API would take; null
 * otherwise (nothing typed, too long, a control character).
 */
export function newFactoryNameOf(query: string): string | null {
  const checked = checkFactoryName(query);
  return checked.ok ? checked.name : null;
}

/** The longest id the browser keeps for the factory last picked; a longer one is none. */
const PICKED_MAX = 200;

/**
 * The factory last picked in a workspace, as this browser keeps it, read defensively: anything
 * but an id (blank, too long, a control character in it) is none.
 */
export function readPickedText(text: string | null): string | null {
  if (text === null) return null;
  const id = text.trim();
  return id !== '' && id.length <= PICKED_MAX && !/\p{Cc}/u.test(id) ? id : null;
}
