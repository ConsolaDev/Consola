import type { OpenAPIHono } from '@hono/zod-openapi';
import type { FactoryStore, RunStore, TeamStore } from '../../application/ports.js';
import { listRuns as listRunsUseCase, readRun } from '../../application/runs.js';
import { behindCaller } from './caller.js';
import type { CallerCheck } from './caller.js';
import { getRun, listRuns } from './contract.js';

/**
 * The runs routes, on `app`, each behind the caller check: each hands its use case the caller the
 * session names, and takes no workspace from the request. A run id in the path is looked up in
 * the caller's workspace alone, and a run the caller does not see is `run_not_found`. Both only
 * read: the app records runs itself, as their sessions start and change, never over HTTP.
 */
export function runRoutes(
  app: OpenAPIHono,
  deps: { caller: CallerCheck; teams: TeamStore; factories: FactoryStore; runs: RunStore },
): void {
  const { caller, teams, factories, runs } = deps;
  app.openapi(behindCaller(caller, listRuns), async (c) => {
    const query = c.req.valid('query');
    const answer = await listRunsUseCase(teams, factories, runs, c.var.caller, {
      phases: query.phase ?? [],
      factoryId: query.factoryId ?? null,
      teamId: query.teamId ?? null,
      mine: query.mine === 'true',
      q: query.q ?? null,
      cursor: query.cursor ?? null,
      limit: query.limit,
    });
    switch (answer.kind) {
      case 'listed':
        return c.json(
          {
            runs: answer.runs,
            nextCursor: answer.nextCursor,
            counts: answer.counts,
            facets: answer.facets,
          },
          200,
        );
      case 'invalid-cursor':
        return c.json({ error: 'invalid_request' } as const, 400);
    }
  });

  app.openapi(behindCaller(caller, getRun), async (c) => {
    const answer = await readRun(teams, factories, runs, c.var.caller, c.req.valid('param').runId);
    switch (answer.kind) {
      case 'found':
        return c.json(
          {
            run: answer.run,
            agent: answer.agent,
            request: answer.request,
            conversation: { sessionId: answer.conversation },
            agents: answer.agents,
          },
          200,
        );
      case 'not-found':
        return c.json({ error: 'run_not_found' } as const, 404);
    }
  });
}
