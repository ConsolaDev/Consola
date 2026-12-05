import { FACTORIES_ID, hashOfFactoryPage } from './factoryNav';
import { NO_FILTERS } from './runFilters';
import { isLive, LIST_POLL_LIVE_MS, LIST_POLL_QUIET_MS } from './runs';
import type { Phase, PhaseCounts, RunFacets, RunSummary } from './runs';
import { hashOfRunsList } from './runsRoute';
import { PHASE_HINTS } from './runWords';
import type { RunLook } from './runWords';
import { hashOfSection } from './sections';

/**
 * What the Overview says of the workspace's runs: a tile for each phase worth a glance, from the
 * runs API's counts, then the newest runs, drawn as the Runs list draws them.
 *
 * The counts are the API's `counts` with no filter (`apps/cloud-api/AGENTS.md`, "Runs"): every
 * top-level run the person sees, in every factory they see, by the phase it is in now, since the
 * workspace began. So a live phase is said as now, and an ended one as all time, never "today".
 */

/** How many of the newest runs the Overview lists. */
export const RECENT_RUNS = 6;

/** A tile: the phase it counts, its name, its glyph, and the time its count covers. */
export type OverviewTile = {
  phase: Phase;
  label: string;
  /** The status glyph it wears, as a run of the phase wears it in the list. */
  look: RunLook;
  /** What the count covers: a live phase's runs are those in it now, an ended phase's all of them. */
  span: 'now' | 'all time';
  /** What the phase holds, for a pointer: the Runs chips' own hint. */
  hint: string;
};

/**
 * The tiles, in their order: what is happening (running, waiting on someone), then how runs
 * ended. Stopped runs are left to the Runs list: nobody acts on them.
 */
export const OVERVIEW_TILES: readonly OverviewTile[] = [
  { phase: 'active', label: 'Running', look: 'running', span: 'now', hint: PHASE_HINTS.active },
  {
    phase: 'needs-you',
    label: 'Needs you',
    look: 'needs-you',
    span: 'now',
    hint: PHASE_HINTS['needs-you'],
  },
  {
    phase: 'completed',
    label: 'Completed',
    look: 'completed',
    span: 'all time',
    hint: PHASE_HINTS.completed,
  },
  { phase: 'failed', label: 'Failed', look: 'failed', span: 'all time', hint: PHASE_HINTS.failed },
];

/**
 * Whether a tile asks for a look: a live phase with runs in it. Only those wear their colour (the
 * accent at work, yellow for what waits on a person); a count of how runs ended stays quiet.
 */
export function tileIsLit(tile: OverviewTile, count: number): boolean {
  return tile.span === 'now' && count > 0;
}

const COUNT = new Intl.NumberFormat('en');

/** A count as a tile shows it, grouped by thousands: "1,284". */
export function countText(count: number): string {
  return COUNT.format(count);
}

/** The Runs list narrowed to one phase, where a tile leads. */
export function hashOfPhase(phase: Phase): string {
  return hashOfRunsList({ ...NO_FILTERS, phases: [phase] });
}

/** A tile's count in words, for a screen reader: "3 running now", "1 failed, all time". */
export function tileWords(tile: OverviewTile, count: number): string {
  const what =
    tile.phase === 'needs-you'
      ? count === 1
        ? 'needs you'
        : 'need you'
      : tile.label.toLowerCase();
  return tile.span === 'now' ? `${count} ${what} now` : `${count} ${what}, all time`;
}

/**
 * Which way a count moved, for the number to roll that way: up, down, or not at all (the same
 * number, or one shown for the first time).
 */
export function countMove(before: number | null, now: number): 'up' | 'down' | null {
  if (before === null || before === now) return null;
  return now > before ? 'up' : 'down';
}

/**
 * When the Overview reads again: often while a run it lists, or any run it counts, can still
 * change (it runs, or waits on someone), now and then once none can. The same delays as the Runs
 * list's (`listPollDelay`), but a count says a run is live even when it is not one of the rows.
 */
export function overviewPollDelay(list: {
  runs: ReadonlyArray<{ phase: Phase }>;
  counts: PhaseCounts;
}): number {
  const counted = list.counts.active > 0 || list.counts['needs-you'] > 0;
  return counted || list.runs.some(isLive) ? LIST_POLL_LIVE_MS : LIST_POLL_QUIET_MS;
}

/** What changed between two reads of the runs, by id. */
export type RunChanges = { arrived: string[]; ended: string[] };

/**
 * The runs in `next` that were not in `before`, and those that were live there and are not now:
 * a run that arrives slides in, and one that ended draws its check, once each.
 */
export function runChanges(before: readonly RunSummary[], next: readonly RunSummary[]): RunChanges {
  const was = new Map(before.map((run) => [run.id, run]));
  const arrived: string[] = [];
  const ended: string[] = [];
  for (const run of next) {
    const earlier = was.get(run.id);
    if (!earlier) arrived.push(run.id);
    else if (isLive(earlier) && !isLive(run)) ended.push(run.id);
  }
  return { arrived, ended };
}

/**
 * Where a workspace with no runs yet sends the person to start one: the one factory they see,
 * straight to its New session; otherwise the factories, to pick one or make the first.
 */
export type FirstRun =
  | { kind: 'session'; factoryName: string; hash: string }
  | { kind: 'factories'; hasFactories: boolean; hash: string };

export function firstRunOf(factories: RunFacets['factories']): FirstRun {
  if (factories.length === 1) {
    const [only] = factories;
    return {
      kind: 'session',
      factoryName: only.name,
      hash: hashOfFactoryPage(only.id, 'session'),
    };
  }
  return {
    kind: 'factories',
    hasFactories: factories.length > 0,
    hash: hashOfSection(FACTORIES_ID),
  };
}

/** What the Overview says while the workspace has no runs. */
export const NO_RUNS_YET_TITLE = 'No runs yet';

export function firstRunWords(first: FirstRun): string {
  if (first.kind === 'session') {
    return `Start a session with ${first.factoryName}, and its run shows here as it works.`;
  }
  return first.hasFactories
    ? 'Start a session with one of your factories, and its run shows here as it works.'
    : 'Make a factory, then start a session with it. Its run shows here as it works.';
}

/** The first run's action, said on its link. */
export function firstRunAction(first: FirstRun): string {
  return first.kind === 'session' ? 'New session' : 'Go to factories';
}
