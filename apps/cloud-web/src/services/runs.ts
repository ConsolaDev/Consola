import type { paths } from '../domain/apiContract';
import type { RunFilters } from '../domain/runFilters';
import type { MembersAnswer, RunAnswer, RunsAnswer } from '../domain/runs';
import type { WorkspaceMember } from '../domain/teams';
import type { ApiOptions } from './api';
import { codeOf, UNAVAILABLE, workspaceCalls } from './workspaceCalls';
import type { Refusal } from './workspaceCalls';

/*
 * A workspace's runs, from the API, reached through `workspaceCalls.ts` as Teams reaches its
 * teams: the workspace the page shows named with every call. The names of the people who started
 * runs are the workspace's members, from the API's accounts.
 *
 * Every call answers in domain types and never throws. Only a 401 means signed out; anything the
 * calls do not expect, an API that does not answer included, is `unavailable`. An answer is read
 * defensively, as the contract's types check nothing that arrives.
 */

type RunsQuery = NonNullable<paths['/api/runs']['get']['parameters']['query']>;

/** The API's query for `filters`, at `cursor` (the page before's `nextCursor`), `limit` runs long. */
export function queryOf(
  filters: RunFilters,
  page: { cursor?: string | null; limit?: number } = {},
): RunsQuery {
  const query: RunsQuery = {};
  if (filters.phases.length > 0) query.phase = [...filters.phases];
  if (filters.factoryId) query.factoryId = filters.factoryId;
  else if (filters.teamId) query.teamId = filters.teamId;
  if (filters.mine) query.mine = 'true';
  const q = filters.q.trim();
  if (q) query.q = q;
  if (page.cursor) query.cursor = page.cursor;
  if (page.limit !== undefined) query.limit = page.limit;
  return query;
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

/** A body that has the shape of a page of runs: the parts the page reads before anything else. */
function isRunList(body: unknown): boolean {
  return (
    isObject(body) &&
    Array.isArray(body.runs) &&
    isObject(body.counts) &&
    isObject(body.facets) &&
    Array.isArray(body.facets.factories) &&
    Array.isArray(body.facets.teams)
  );
}

/** A body that has the shape of a run: the parts the page reads before anything else. */
function isRunDetail(body: unknown): boolean {
  return (
    isObject(body) &&
    isObject(body.run) &&
    typeof body.agent === 'string' &&
    isObject(body.request) &&
    isObject(body.conversation)
  );
}

export type RunsService = {
  /** A page of the top-level runs the person sees in `workspace`, narrowed by `filters`. */
  loadRuns(
    workspace: { id: string },
    filters: RunFilters,
    page?: { cursor?: string | null; limit?: number },
  ): Promise<RunsAnswer>;
  /** One run, with its request, the session its conversation is held in and its team's agents. */
  loadRun(workspace: { id: string }, runId: string): Promise<RunAnswer>;
  /** The workspace's members, to name who started each run. */
  loadMembers(workspace: { id: string }): Promise<MembersAnswer>;
};

/**
 * The runs service. The page uses `runsService`; a test builds its own with the API's `fetch`
 * stood in for, as Teams' does.
 */
export function createRunsService(options: ApiOptions = {}): RunsService {
  const onWorkspace = workspaceCalls(options);

  /** The workspace's members, or why they could not be had. */
  async function membersOf(workspaceId: string): Promise<WorkspaceMember[] | Refusal> {
    const answer = await onWorkspace(workspaceId, (api) => api.GET('/api/me/workspace/members'));
    if ('kind' in answer) return answer;
    const { data, response } = answer;
    if (response.status === 200 && Array.isArray(data?.members)) return data.members;
    return UNAVAILABLE;
  }

  return {
    async loadRuns(workspace, filters, page = {}) {
      try {
        const answer = await onWorkspace(workspace.id, (api) =>
          api.GET('/api/runs', { params: { query: queryOf(filters, page) } }),
        );
        if ('kind' in answer) return answer;
        const { data, error, response } = answer;
        if (response.status === 200 && data && isRunList(data)) {
          return { kind: 'listed', list: data };
        }
        if (response.status === 400 && codeOf(error) === 'invalid_request') {
          return { kind: 'invalid' };
        }
        return UNAVAILABLE;
      } catch {
        return UNAVAILABLE;
      }
    },

    async loadRun(workspace, runId) {
      try {
        const answer = await onWorkspace(workspace.id, (api) =>
          api.GET('/api/runs/{runId}', { params: { path: { runId } } }),
        );
        if ('kind' in answer) return answer;
        const { data, error, response } = answer;
        if (response.status === 200 && data && isRunDetail(data)) {
          // An API older than this page says nothing of the run's agents: the run still shows.
          const agents = Array.isArray(data.agents) ? data.agents : [];
          return { kind: 'found', detail: { ...data, agents } };
        }
        if (response.status === 404 && codeOf(error) === 'run_not_found') {
          return { kind: 'not-found' };
        }
        return UNAVAILABLE;
      } catch {
        return UNAVAILABLE;
      }
    },

    async loadMembers(workspace) {
      try {
        const members = await membersOf(workspace.id);
        return 'kind' in members ? members : { kind: 'listed', members };
      } catch {
        return UNAVAILABLE;
      }
    },
  };
}

/** The page's runs service. */
export const runsService = createRunsService();
