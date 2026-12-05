import type { Refusal } from './refusal';
import type { components } from './apiContract';
import type { WorkspaceMember } from './teams';

/**
 * A workspace's runs as the web app sees them. They live in the API
 * (`apps/cloud-api/AGENTS.md`, "Runs"), which decides everything: which runs a person sees, each
 * run's phase, the chips' counts and what the factory picker offers. The page only shows it.
 *
 * What Consola runs is an agent run: a request whose conversation is a cloud session, the
 * factory's orchestrator working in it, started by a pull request's event, a message in Slack or
 * a person's New session (`RunDetail.conversation`, `apps/cloud-api/AGENTS.md`, "Agent runs").
 * The API may still list runs of an older shape (a request with no conversation, an automation
 * run): the page shows what they are, plainly, and nothing of how they ran.
 */

type Schemas = components['schemas'];

export type Phase = Schemas['Phase'];
export type RunStatus = Schemas['RunStatus'];
export type RunTrigger = Schemas['RunTrigger'];
/**
 * The pull request, issue or Slack message a run is about. A request from Slack is about its
 * message (`kind: 'slack'`: its permalink and its first line, with no `repo` or `number`).
 */
export type RunItem = Schemas['RunItem'];
export type PhaseCounts = Schemas['PhaseCounts'];
export type RunSummary = Schemas['RunSummary'];
export type RunList = Schemas['RunList'];
export type RunDetail = Schemas['RunDetail'];

/** An agent of the team that takes an agent run, as its file says at the version it executed. */
export type RunAgent = Schemas['RunAgent'];

/** What the factory picker offers: the factories and teams the person sees. */
export type RunFacets = RunList['facets'];

/**
 * Every phase, in the order the chips show them: what is running, what ended (well, badly), what
 * waits on someone, what was stopped. The API's `counts` hold exactly these (`runs.test.ts`).
 */
export const PHASES = [
  'active',
  'completed',
  'failed',
  'needs-you',
  'stopped',
] as const satisfies readonly Phase[];

export function isPhase(value: unknown): value is Phase {
  return typeof value === 'string' && (PHASES as readonly string[]).includes(value);
}

/** Whether a run can still change: it runs, or it waits on someone. */
export function isLive(run: { phase: Phase }): boolean {
  return run.phase === 'active' || run.phase === 'needs-you';
}

/** A page of runs, at most this many, as the API allows. */
export const PAGE_MAX = 100;
/** A page of runs, as the API gives one unasked. */
export const PAGE_SIZE = 50;

/**
 * How many runs a refresh of the list asks for: as many as it shows, so every row shown is read
 * again, up to the API's page.
 */
export function refreshLimit(shown: number): number {
  return Math.min(PAGE_MAX, Math.max(PAGE_SIZE, shown));
}

/** Newest first, as the API orders them: by `createdAt`, then by id. */
function newerFirst(a: RunSummary, b: RunSummary): number {
  if (a.createdAt !== b.createdAt) return a.createdAt < b.createdAt ? 1 : -1;
  if (a.id === b.id) return 0;
  return a.id < b.id ? 1 : -1;
}

/**
 * The list after a refresh. The refresh asked for the newest runs again (`refreshLimit`), so it
 * replaces every row it reaches, adds the runs that arrived and drops those gone (ended out of a
 * phase filter, or no longer the person's to see). Rows shown that it no longer reaches, because
 * new runs pushed them past its end, stay as they were, and "Load more" goes on after them.
 */
export function mergeRefresh(
  shown: { runs: readonly RunSummary[]; nextCursor: string | null },
  fresh: { runs: readonly RunSummary[]; nextCursor: string | null },
): { runs: RunSummary[]; nextCursor: string | null } {
  const last = fresh.runs.at(-1);
  if (!last || fresh.nextCursor === null) {
    return { runs: [...fresh.runs], nextCursor: fresh.nextCursor };
  }
  const reached = new Set(fresh.runs.map((run) => run.id));
  const beyond = shown.runs.filter((run) => !reached.has(run.id) && newerFirst(run, last) > 0);
  if (beyond.length === 0) return { runs: [...fresh.runs], nextCursor: fresh.nextCursor };
  return { runs: [...fresh.runs, ...beyond], nextCursor: shown.nextCursor };
}

/** How often the list is read again: often while anything shown can still change. */
export const LIST_POLL_LIVE_MS = 5000;
export const LIST_POLL_QUIET_MS = 30_000;
/** How often a run's page is read again: while it runs, and, more slowly, while it waits on someone. */
export const RUN_POLL_ACTIVE_MS = 3000;
export const RUN_POLL_WAITING_MS = 15_000;

/** When the list is read again, given every run it shows. */
export function listPollDelay(shown: ReadonlyArray<{ phase: Phase }>): number {
  return shown.some(isLive) ? LIST_POLL_LIVE_MS : LIST_POLL_QUIET_MS;
}

/** When a run's page is read again, or null once nothing on it can change: the run has ended. */
export function runPollDelay(detail: { run: { phase: Phase } }): number | null {
  if (detail.run.phase === 'active') return RUN_POLL_ACTIVE_MS;
  if (detail.run.phase === 'needs-you') return RUN_POLL_WAITING_MS;
  return null;
}

/**
 * Who started a run, as the page shows them: a member of the workspace; someone the members list
 * no longer holds (who left); nobody, for a run no person started (a pull request's event).
 * `members` is null while they are not known, and then a person shows without a name.
 */
export type Starter =
  | { kind: 'member'; member: WorkspaceMember }
  | { kind: 'left'; personId: string }
  | { kind: 'unknown'; personId: string }
  | { kind: 'none' };

export function starterOf(
  run: Pick<RunSummary, 'startedBy'>,
  members: readonly WorkspaceMember[] | null,
): Starter {
  if (run.startedBy === null) return { kind: 'none' };
  if (members === null) return { kind: 'unknown', personId: run.startedBy };
  const member = members.find((listed) => listed.id === run.startedBy);
  return member ? { kind: 'member', member } : { kind: 'left', personId: run.startedBy };
}

/**
 * An item's address, only when it is a web page on `https:`: it lands in a link. The API refuses
 * any other, and the page checks again.
 */
export function safeItemUrl(url: string): string | null {
  try {
    return new URL(url).protocol === 'https:' ? url : null;
  } catch {
    return null;
  }
}

/** What reading a page of runs came to. */
export type RunsAnswer =
  | { kind: 'listed'; list: RunList }
  /** The API refused the list's filters or its place in the list (a cursor it cannot read). */
  | { kind: 'invalid' }
  | Refusal;

/** What reading one run came to. */
export type RunAnswer =
  | { kind: 'found'; detail: RunDetail }
  /** No such run, or one the person does not see: the API says the same of both. */
  | { kind: 'not-found' }
  | Refusal;

/** What reading the workspace's members came to, to name who started each run. */
export type MembersAnswer = { kind: 'listed'; members: WorkspaceMember[] } | Refusal;
