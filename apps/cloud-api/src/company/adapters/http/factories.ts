import type { OpenAPIHono } from '@hono/zod-openapi';
import { bodyLimit } from 'hono/body-limit';
import {
  changeFactory,
  createFactory,
  factoryTemplates,
  listFactories as listFactoriesUseCase,
  readFactory,
  readFactoryVersion,
  saveFactoryFiles,
} from '../../application/factories.js';
import { factoryStarsOf, starFactory, unstarFactory } from '../../application/factoryStars.js';
import type { FactoryStarStore, FactoryStore, TeamStore } from '../../application/ports.js';
import { FACTORY_BYTES_MAX, withStar } from '../../domain/factory.js';
import { behindCaller } from './caller.js';
import type { CallerCheck } from './caller.js';
import {
  deleteFactoryStar,
  getFactory,
  getFactoryVersion,
  listFactories,
  listFactoryTemplates,
  patchFactory,
  postFactory,
  postFactoryVersion,
  putFactoryStar,
} from './contract.js';

const FACTORY_NOT_FOUND = { error: 'factory_not_found' } as const;

/**
 * The largest body a save takes: the most a factory's files hold, twice over, for the room JSON's
 * escapes take. A larger one is 413 before it is read, so no request fills the app's memory; the
 * use case still refuses files over `FACTORY_BYTES_MAX` in a body that fits.
 */
export const SAVE_BODY_MAX = 2 * FACTORY_BYTES_MAX;

/**
 * The factories routes, on `app`, each behind the caller check: each hands its use case the
 * caller the session names, and takes no workspace from the request. A factory id in the path is
 * looked up in the caller's workspace alone, and a factory the caller does not see is
 * `factory_not_found`. Every factory a route answers says when the caller starred it
 * (`withStar`), read once the use case has answered.
 */
export function factoryRoutes(
  app: OpenAPIHono,
  deps: { caller: CallerCheck; teams: TeamStore; factories: FactoryStore; stars: FactoryStarStore },
): void {
  const { caller, teams, factories, stars } = deps;
  app.openapi(behindCaller(caller, listFactories), async (c) => {
    const answer = await listFactoriesUseCase(teams, factories, c.var.caller);
    const starred = await factoryStarsOf(stars, c.var.caller);
    return c.json({ factories: answer.factories.map((each) => withStar(each, starred)) }, 200);
  });

  app.openapi(behindCaller(caller, postFactory), async (c) => {
    const answer = await createFactory(teams, factories, c.var.caller, c.req.valid('json'));
    switch (answer.kind) {
      case 'created':
        // A factory just made has no star yet: its id is new.
        return c.json(withStar(answer.factory, new Map()), 201);
      case 'invalid':
        return c.json({ error: 'invalid_factory', problems: answer.problems } as const, 400);
      case 'team-not-found':
        return c.json({ error: 'team_not_found' } as const, 404);
      case 'name-taken':
        return c.json({ error: 'name_taken' } as const, 409);
      case 'alias-taken':
        return c.json({ error: 'alias_taken' } as const, 409);
    }
  });

  app.openapi(behindCaller(caller, getFactory), async (c) => {
    const answer = await readFactory(
      teams,
      factories,
      c.var.caller,
      c.req.valid('param').factoryId,
    );
    switch (answer.kind) {
      case 'found': {
        const starred = await factoryStarsOf(stars, c.var.caller);
        return c.json({ factory: withStar(answer.factory, starred), version: answer.version }, 200);
      }
      case 'not-found':
        return c.json(FACTORY_NOT_FOUND, 404);
    }
  });

  app.openapi(behindCaller(caller, patchFactory), async (c) => {
    const answer = await changeFactory(
      teams,
      factories,
      c.var.caller,
      c.req.valid('param').factoryId,
      c.req.valid('json'),
    );
    switch (answer.kind) {
      case 'changed':
        return c.json(withStar(answer.factory, await factoryStarsOf(stars, c.var.caller)), 200);
      case 'invalid':
        return c.json({ error: 'invalid_factory', problems: answer.problems } as const, 400);
      case 'invalid-files':
        return c.json({ error: 'invalid_files', issues: answer.issues } as const, 400);
      case 'not-found':
        return c.json(FACTORY_NOT_FOUND, 404);
      case 'team-not-found':
        return c.json({ error: 'team_not_found' } as const, 404);
      case 'name-taken':
        return c.json({ error: 'name_taken' } as const, 409);
      case 'alias-taken':
        return c.json({ error: 'alias_taken' } as const, 409);
      case 'moved':
        return c.json(
          { error: 'version_moved', latestVersion: answer.latestVersion } as const,
          409,
        );
    }
  });

  app.openapi(behindCaller(caller, putFactoryStar), async (c) => {
    const { factoryId } = c.req.valid('param');
    const answer = await starFactory(teams, factories, stars, c.var.caller, factoryId);
    switch (answer.kind) {
      case 'starred':
        return c.body(null, 204);
      case 'not-found':
        return c.json(FACTORY_NOT_FOUND, 404);
    }
  });

  app.openapi(behindCaller(caller, deleteFactoryStar), async (c) => {
    const { factoryId } = c.req.valid('param');
    const answer = await unstarFactory(teams, factories, stars, c.var.caller, factoryId);
    switch (answer.kind) {
      case 'unstarred':
        return c.body(null, 204);
      case 'not-found':
        return c.json(FACTORY_NOT_FOUND, 404);
    }
  });

  app.openapi(behindCaller(caller, getFactoryVersion), async (c) => {
    const { factoryId, version } = c.req.valid('param');
    const answer = await readFactoryVersion(
      teams,
      factories,
      c.var.caller,
      factoryId,
      Number(version),
    );
    switch (answer.kind) {
      case 'found':
        return c.json(answer.version, 200);
      case 'not-found':
        return c.json(FACTORY_NOT_FOUND, 404);
      case 'version-not-found':
        return c.json({ error: 'version_not_found' } as const, 404);
    }
  });

  // The caller is checked before the body is limited, and the body before it is read.
  app.openapi(
    behindCaller(
      caller,
      postFactoryVersion,
      bodyLimit({
        maxSize: SAVE_BODY_MAX,
        onError: (c) => c.json({ error: 'too_large' } as const, 413),
      }),
    ),
    async (c) => {
      const answer = await saveFactoryFiles(
        teams,
        factories,
        c.var.caller,
        c.req.valid('param').factoryId,
        c.req.valid('json'),
      );
      switch (answer.kind) {
        case 'saved':
          return c.json({ version: answer.version }, 201);
        case 'invalid':
          return c.json({ error: 'invalid_files', issues: answer.issues } as const, 400);
        case 'not-found':
          return c.json(FACTORY_NOT_FOUND, 404);
        case 'moved':
          return c.json(
            { error: 'version_moved', latestVersion: answer.latestVersion } as const,
            409,
          );
        case 'name-taken':
          return c.json({ error: 'name_taken' } as const, 409);
        case 'alias-taken':
          return c.json({ error: 'alias_taken' } as const, 409);
      }
    },
  );

  app.openapi(behindCaller(caller, listFactoryTemplates), (c) =>
    c.json(
      factoryTemplates().map(
        ({ id, name, summary, description, connections, agents, starts, files }) => ({
          id,
          name,
          summary,
          description,
          connections: { github: connections.github, slack: connections.slack },
          agents: agents.map(({ name, description, agentType }) => ({
            name,
            description,
            agentType,
          })),
          starts: starts.map(({ provider, event }) => ({ provider, event })),
          files: files.map(({ path, content }) => ({ path, content })),
        }),
      ),
      200,
    ),
  );
}
