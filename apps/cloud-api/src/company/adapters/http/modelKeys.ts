import type { OpenAPIHono } from '@hono/zod-openapi';
import { every } from 'hono/combine';
import { createMiddleware } from 'hono/factory';
import type { ModelKeys } from '../../application/modelKeys.js';
import type { MembershipReader } from '../../application/ports.js';
import { requireCaller } from './caller.js';
import type { CallerCheck, WhoIsAsking } from './caller.js';
import { deleteModelKey, getModelKeys, putModelKey } from './modelKeysContract.js';

/** Every route `registerModelKeyRoutes` registers, in the order it registers them. */
export const MODEL_KEY_ROUTES = [getModelKeys, putModelKey, deleteModelKey];

/** What model keys' routes need. */
export type ModelKeyRouteDeps = {
  /** Who a request's session says is asking (accounts' `currentSession`). */
  whoIsAsking: WhoIsAsking;
  /** Who is a member of which workspace, as `member` holds it now. */
  membership: MembershipReader;
  /** The use cases, built on the store and the sealer the deployment has. */
  modelKeys: ModelKeys;
};

const NOT_ALLOWED = { error: 'not_allowed' } as const;
const NOT_CONFIGURED = { error: 'keys_not_configured' } as const;

/**
 * Registers model keys' routes on `app`. Each takes `requireCaller` as route middleware, so the
 * role is the caller's at this request, asks a use case and maps its answer to a status and a
 * body. Every answer says `Cache-Control: no-store`, the caller check's refusals too (a
 * middleware sets it before the check runs); only the front door's 403 `bad_origin`, which comes
 * before any route, does not. A key reaches a use case from a body and never leaves one: no
 * schema of an answer has a field for it.
 */
export function registerModelKeyRoutes(app: OpenAPIHono, deps: ModelKeyRouteDeps): void {
  const { whoIsAsking, membership, modelKeys } = deps;
  // Set before the caller check, so its refusals (400, 401, 403, 409) say it too.
  const noStore = createMiddleware(async (c, next) => {
    c.header('cache-control', 'no-store');
    await next();
  });
  // Typed as the caller check: a list of several middlewares loses the type of `c.var`.
  const caller: CallerCheck = every(noStore, requireCaller({ whoIsAsking, membership }));

  app.openapi({ ...getModelKeys, middleware: [caller] as const }, async (c) => {
    return c.json(await modelKeys.list(c.var.caller), 200);
  });

  app.openapi({ ...putModelKey, middleware: [caller] as const }, async (c) => {
    const answer = await modelKeys.set(
      c.var.caller,
      c.req.valid('param').harness,
      c.req.valid('json').key,
    );
    switch (answer.kind) {
      case 'ok':
        return c.json(answer.key, 200);
      case 'invalid_key':
        return c.json({ error: 'invalid_key', problem: answer.problem } as const, 400);
      case 'not_allowed':
        return c.json(NOT_ALLOWED, 403);
      case 'not_configured':
        return c.json(NOT_CONFIGURED, 503);
    }
  });

  app.openapi({ ...deleteModelKey, middleware: [caller] as const }, async (c) => {
    const answer = await modelKeys.remove(c.var.caller, c.req.valid('param').harness);
    switch (answer.kind) {
      case 'ok':
        return c.body(null, 204);
      case 'not_allowed':
        return c.json(NOT_ALLOWED, 403);
      case 'not_configured':
        return c.json(NOT_CONFIGURED, 503);
    }
  });
}
