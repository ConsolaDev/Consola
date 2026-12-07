import { inRequest, REQUEST_ID_HEADER, requestIdFrom } from '@consola/logging';
import type { Log } from '@consola/logging';
import { OpenAPIHono } from '@hono/zod-openapi';
import type { Context } from 'hono';
import { HTTPException } from 'hono/http-exception';
import { routePath } from 'hono/route';

/** The methods that change something, which only the web app's origin may send. */
const CHANGES = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

/** What the two answers of a body that cannot be read carry: a route that declares `no-store` for them is true. */
const NO_STORE = { 'Cache-Control': 'no-store' } as const;

/** The health check's route, which the access log leaves out: a probe calls it every few seconds. */
const HEALTH_ROUTE = '/api/health';

/**
 * The template of the route that answered (`/api/cloud-sessions/:sessionId`), never the path
 * itself, its values or its query: the last route the path matched, or `/api/*` when it matched
 * none but the front door's own.
 */
const routeOf = <C extends Context>(c: C): string => routePath(c, -1);

/** What the OpenAPI document says about the API, beside its routes. */
const DOCUMENT = {
  openapi: '3.1.0',
  info: {
    title: 'Consola Cloud API',
    version: '0',
    description:
      'Who is signed in, their workspaces, and what each workspace holds. Sign-in itself is ' +
      'Better Auth’s, under /api/auth, and is not described here.',
  },
};

/**
 * The one HTTP app, with what stands in front of every route, before any part registers its
 * own. Every route sits under `/api`, which the web app proxies to this service.
 *
 * - A body of the wrong shape is 400 `invalid_request` unless its route says otherwise
 *   (`defaultHook`), never the validator's own answer, which is not in the contract. The 400 and
 *   the 415 below are `Cache-Control: no-store` on every route, which the relay's contract
 *   declares for them: an error about a request is never worth keeping.
 * - A body that is not JSON is 400 `invalid_request`, and one without a JSON content type 415
 *   `unsupported_media_type`: the validator throws on both before any route's hook sees them.
 *   Any other error is logged at `error`, its cause as `err` with the route's template, and
 *   answered 500 `internal_error`, `Cache-Control: no-store`.
 * - Every request runs as a request of its own (`inRequest`): its id is the caller's
 *   `x-request-id` when that is a plain token, else a new one (`requestIdFrom`), every line logged
 *   while it runs carries it, and its answer, a 500 included, says it back in `x-request-id`. Its
 *   answer is logged in one line at `info`: the method, the route's template, the status and the
 *   milliseconds it took, never the path, a header or the query. The health check is not logged.
 * - A change (POST, PUT, PATCH, DELETE) must come from the web app's origin (`publicUrl`), or it
 *   is 403 `bad_origin` before its route runs: the session cookie is SameSite=Lax, which another
 *   site on the same host (any other localhost port) would still be sent. Only the paths
 *   `originExempt` names are outside it: an entry that ends in `/` names every path under it
 *   (`/api/auth/`, Better Auth's own routes, which check their own trusted origins), and any
 *   other entry that exact path alone (GitHub's webhooks, a caller that signs what it sends
 *   instead of carrying a cookie).
 */
export function createFrontDoor(options: {
  publicUrl: string;
  originExempt: readonly string[];
  log: Log;
}): OpenAPIHono {
  const { publicUrl, log } = options;
  const exactly = new Set(options.originExempt.filter((entry) => !entry.endsWith('/')));
  const under = options.originExempt.filter((entry) => entry.endsWith('/'));
  const exempt = (path: string) =>
    exactly.has(path) || under.some((prefix) => path.startsWith(prefix));

  const app = new OpenAPIHono({
    defaultHook: (result, c) =>
      result.success ? undefined : c.json({ error: 'invalid_request' } as const, 400, NO_STORE),
  });

  app.onError((error, c) => {
    if (error instanceof HTTPException && error.status === 400) {
      return c.json({ error: 'invalid_request' } as const, 400, NO_STORE);
    }
    if (error instanceof HTTPException && error.status === 415) {
      return c.json({ error: 'unsupported_media_type' } as const, 415, NO_STORE);
    }
    if (error instanceof HTTPException) return error.getResponse();
    log.error('A route threw: it answers 500.', { err: error, route: routeOf(c) });
    return c.json({ error: 'internal_error' } as const, 500, NO_STORE);
  });

  app.use('/api/*', async (c, next) => {
    const id = requestIdFrom(c.req.header(REQUEST_ID_HEADER));
    const started = performance.now();
    await inRequest(id, async () => {
      await next();
      const route = routeOf(c);
      if (route === HEALTH_ROUTE) return;
      log.info('Answered a request.', {
        method: c.req.method,
        route,
        status: c.res.status,
        ms: Math.round(performance.now() - started),
      });
    });
    c.header(REQUEST_ID_HEADER, id);
  });

  app.use('/api/*', async (c, next) => {
    if (!CHANGES.has(c.req.method) || exempt(c.req.path)) return next();
    if (c.req.header('origin') === publicUrl) return next();
    return c.json({ error: 'bad_origin' } as const, 403);
  });

  return app;
}

/** The OpenAPI document of the app's contract, as `openapi.json` holds it. */
export function describeApi(app: OpenAPIHono) {
  return app.getOpenAPI31Document(DOCUMENT);
}
