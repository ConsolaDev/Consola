import { OpenAPIHono } from '@hono/zod-openapi';
import { HTTPException } from 'hono/http-exception';

/** The methods that change something, which only the web app's origin may send. */
const CHANGES = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

/** What the two answers of a body that cannot be read carry: a route that declares `no-store` for them is true. */
const NO_STORE = { 'Cache-Control': 'no-store' } as const;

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
 *   Any other error is logged and is a bare 500.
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
}): OpenAPIHono {
  const { publicUrl } = options;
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
    console.error(error);
    return c.text('Internal Server Error', 500);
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
