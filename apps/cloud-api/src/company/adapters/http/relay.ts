import type { OpenAPIHono } from '@hono/zod-openapi';
import type { MiddlewareHandler } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import type { RelayRuns } from '../../application/relayRuns.js';
import { readRelayCalls } from '../../domain/relay.js';
import { postRelayCalls, postRelayResolve, postRelaySessionResolve } from './relayContract.js';
import { secretAdmission } from './secretAdmission.js';
import type { Log } from '../../application/ports.js';

/** Every route `registerRelayRoutes` registers. */
export const RELAY_ROUTES = [postRelayResolve, postRelaySessionResolve, postRelayCalls];

/** The most of a resolve's body the app reads, in bytes: a token and a server's name. */
export const RELAY_RESOLVE_MAX_BYTES = 16 * 1024;

/** The most of a report's body the app reads, in bytes: room for every call one may hold. */
export const RELAY_CALLS_MAX_BYTES = 1024 * 1024;

const NO_STORE = { 'Cache-Control': 'no-store' } as const;

/**
 * Whether `authorization` carries the relay's secret (`Bearer <RELAY_SECRET>`), compared as SHA-256
 * hashes in constant time, as the gateway's is (`secretAdmission`).
 */
export const relayAdmission = secretAdmission;

/** What the relay's routes need. */
export type RelayRouteDeps = {
  /** `RELAY_SECRET`, or null with no relay configured: then nothing is admitted. */
  secret: string | null;
  runs: Pick<RelayRuns, 'resolve' | 'resolveSession' | 'recordCalls'>;
  /** A run token's hash, as the app keeps it (`RelayTokens.hashOf`). */
  hashOf: (token: string) => string;
  /** Hears a route that could not answer, with the failure as `err` and nothing it was sent. */
  log: Log;
};

/**
 * The relay's routes, on `app`, each behind the relay's secret (`RELAY_SECRET`), checked by the
 * route's own middleware before anything else is read, the body included. They take no session and
 * no `x-consola-workspace`: the relay is no person. Nothing here logs the secret, a token, a
 * credential or what a refused request presented.
 */
export function registerRelayRoutes(app: OpenAPIHono, deps: RelayRouteDeps): void {
  const admits = relayAdmission(deps.secret);
  const admitted: MiddlewareHandler = async (c, next) => {
    if (!admits(c.req.header('authorization'))) {
      return c.json({ error: 'relay_refused' } as const, 401, {
        ...NO_STORE,
        'WWW-Authenticate': 'Bearer',
      });
    }
    await next();
  };
  const limited = (maxSize: number) =>
    bodyLimit({
      maxSize,
      onError: (c) => c.json({ error: 'too_large' } as const, 413, NO_STORE),
    });

  app.openapi(
    { ...postRelayResolve, middleware: [admitted, limited(RELAY_RESOLVE_MAX_BYTES)] },
    async (c) => {
      const { token, server } = c.req.valid('json');
      try {
        const answer = await deps.runs.resolve(deps.hashOf(token), server);
        switch (answer.kind) {
          case 'resolved':
            return c.json(
              { ...answer.answer, headers: { ...answer.answer.headers } },
              200,
              NO_STORE,
            );
          case 'unknown':
            return c.json({ error: 'not_found' } as const, 404, NO_STORE);
          case 'ended':
            return c.json({ error: 'ended' } as const, 410, NO_STORE);
          case 'unavailable':
            return c.json({ error: 'unavailable' } as const, 503, NO_STORE);
        }
      } catch (error) {
        deps.log.error("The relay's resolve could not be answered: the database did not answer.", {
          err: error,
        });
        return c.json({ error: 'unavailable' } as const, 503, NO_STORE);
      }
    },
  );

  app.openapi(
    { ...postRelaySessionResolve, middleware: [admitted, limited(RELAY_RESOLVE_MAX_BYTES)] },
    async (c) => {
      const { token, target } = c.req.valid('json');
      try {
        const answer = await deps.runs.resolveSession(deps.hashOf(token), target);
        switch (answer.kind) {
          case 'resolved':
            return c.json(answer.answer, 200, NO_STORE);
          case 'unknown':
            return c.json({ error: 'not_found' } as const, 404, NO_STORE);
          case 'ended':
            return c.json({ error: 'ended' } as const, 410, NO_STORE);
          case 'unavailable':
            return c.json({ error: 'unavailable' } as const, 503, NO_STORE);
        }
      } catch (error) {
        deps.log.error(
          "The relay's session resolve could not be answered: the database did not answer.",
          { err: error },
        );
        return c.json({ error: 'unavailable' } as const, 503, NO_STORE);
      }
    },
  );

  app.openapi(
    { ...postRelayCalls, middleware: [admitted, limited(RELAY_CALLS_MAX_BYTES)] },
    async (c) => {
      // The contract checks the shape; the domain holds it to exactly what a report is.
      const calls = readRelayCalls(c.req.valid('json'), Date.now());
      if (!calls.ok) return c.json({ error: 'invalid_request' } as const, 400, NO_STORE);
      try {
        await deps.runs.recordCalls(calls.value);
        return c.body(null, 204, NO_STORE);
      } catch (error) {
        deps.log.error("The relay's calls could not be recorded: the database did not answer.", {
          err: error,
        });
        return c.json({ error: 'unavailable' } as const, 503, NO_STORE);
      }
    },
  );
}
