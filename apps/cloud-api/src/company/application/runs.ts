import type { Caller } from '../domain/caller.js';
import { factoriesSeenBy } from '../domain/factory.js';
import type { Factory } from '../domain/factory.js';
import { checkRun, decodeCursor, encodeCursor, NO_RUNS } from '../domain/run.js';
import type { Phase, PhaseCounts, RunProblem, RunSummary, RunWrite } from '../domain/run.js';
import { runAgentsOf } from '../domain/runAgents.js';
import type { RunAgent } from '../domain/runAgents.js';
import { teamsSeenBy } from '../domain/team.js';
import type { Team } from '../domain/team.js';
import type {
  FactoryStore,
  RunFilter,
  RunFound,
  RunRecording,
  RunStore,
  TeamStore,
} from './ports.js';

/*
 * A workspace's runs, for the caller a request's session names. Every use case reads the
 * caller's workspace alone (`caller.workspaceId`), and a caller sees the runs of the factories
 * they see (`factoriesSeenBy`, by their role there, `caller.role`, read for this request), as
 * factories' use cases judge it: owners and admins every run, a member the runs of their teams'
 * factories. A private run (a request a person made from the web app, `isPrivateRun`) is seen by
 * its starter alone, owners and admins included: the store reads every run for the caller
 * (`viewerId`). A run the caller does not see is never listed or counted, and its id is not found.
 *
 * The order of the checks: what was sent (the cursor), then what the caller sees, then what the
 * store finds.
 */

/** What the caller sees now: the teams and factories. */
async function seenBy(
  teams: TeamStore,
  factories: FactoryStore,
  caller: Caller,
): Promise<{ teams: Team[]; factories: Factory[] }> {
  const all = await teams.list(caller.workspaceId);
  return {
    teams: teamsSeenBy(caller, all),
    factories: factoriesSeenBy(caller, all, await factories.list(caller.workspaceId)),
  };
}

/** The list's query, as the route read it. */
export type RunsQuery = {
  /** Only runs in one of these phases; empty: any. */
  phases: readonly Phase[];
  factoryId: string | null;
  teamId: string | null;
  /** Only runs the caller started. */
  mine: boolean;
  q: string | null;
  /** The page before's `nextCursor`. */
  cursor: string | null;
  limit: number;
};

/** What the filters offer: what the caller sees, whatever the query's filters. */
export type RunFacets = {
  factories: Array<{ id: string; name: string; teamId: string; latestVersion: number }>;
  teams: Array<{ id: string; name: string }>;
};

export type RunsListing =
  | {
      kind: 'listed';
      runs: RunSummary[];
      nextCursor: string | null;
      counts: PhaseCounts;
      facets: RunFacets;
    }
  /** The cursor is not one the list handed out. */
  | { kind: 'invalid-cursor' };

/**
 * A page of the runs the caller sees, newest first, with how many each phase holds under the same
 * filters (but the phases, the cursor and the limit) and what the filters offer. A factory or team
 * the caller does not see narrows the page to nothing, never to an error.
 */
export async function listRuns(
  teams: TeamStore,
  factories: FactoryStore,
  runs: RunStore,
  caller: Caller,
  query: RunsQuery,
): Promise<RunsListing> {
  const after = query.cursor === null ? null : decodeCursor(query.cursor);
  if (query.cursor !== null && after === null) return { kind: 'invalid-cursor' };
  const { workspaceId } = caller;

  const seen = await seenBy(teams, factories, caller);
  const facets: RunFacets = {
    factories: seen.factories.map(({ id, name, teamId, latestVersion }) => ({
      id,
      name,
      teamId,
      latestVersion,
    })),
    teams: seen.teams.map(({ id, name }) => ({ id, name })),
  };

  const factoryIds = seen.factories
    .filter((factory) => query.factoryId === null || factory.id === query.factoryId)
    .filter((factory) => query.teamId === null || factory.teamId === query.teamId)
    .map((factory) => factory.id);
  if (factoryIds.length === 0) {
    return { kind: 'listed', runs: [], nextCursor: null, counts: NO_RUNS, facets };
  }

  const filter: RunFilter = {
    factoryIds,
    viewerId: caller.personId,
    startedBy: query.mine ? caller.personId : null,
    q: query.q === null || query.q.trim() === '' ? null : query.q.trim(),
  };
  const page = await runs.list(workspaceId, filter, {
    phases: query.phases,
    after,
    limit: query.limit,
  });
  return {
    kind: 'listed',
    runs: page.runs,
    nextCursor: page.next === null ? null : encodeCursor(page.next),
    counts: await runs.count(workspaceId, filter),
    facets,
  };
}

export type RunRead =
  | ({ kind: 'found' } & RunFound & { agents: RunAgent[] })
  | { kind: 'not-found' };

/**
 * One run the caller sees: its first agent, its request, the session holding its conversation,
 * and the agents of the team that takes it, as the factory version it started from defines them
 * (never the latest), with the models they ask for on the harness that session runs on.
 */
export async function readRun(
  teams: TeamStore,
  factories: FactoryStore,
  runs: RunStore,
  caller: Caller,
  runId: string,
): Promise<RunRead> {
  const { workspaceId } = caller;
  const found = await runs.get(workspaceId, runId, caller.personId);
  if (!found) return { kind: 'not-found' };
  const seen = await seenBy(teams, factories, caller);
  if (!seen.factories.some((factory) => factory.id === found.run.factory.id)) {
    return { kind: 'not-found' };
  }
  const { factory } = found.run;
  const version = await factories.version(workspaceId, factory.id, factory.version);
  return {
    kind: 'found',
    ...found,
    agents: version ? runAgentsOf(version.files, found.harness) : [],
  };
}

export type RunRecordAnswer =
  | { kind: 'recorded' }
  | { kind: 'invalid'; problems: RunProblem[] }
  | { kind: Exclude<RunRecording, 'recorded'> };

/**
 * Records a run for a workspace, if `checkRun` finds nothing wrong with it. No person calls it:
 * the app's agent runs (`agentRuns.ts`), the seed and the tests do.
 */
export async function recordRun(
  runs: RunStore,
  workspaceId: string,
  run: RunWrite,
): Promise<RunRecordAnswer> {
  const checked = checkRun(run);
  if (!checked.ok) return { kind: 'invalid', problems: checked.problems };
  return { kind: await runs.record(workspaceId, checked.run) };
}
