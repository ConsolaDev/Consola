import type { OpenAPIHono } from '@hono/zod-openapi';
import type { MiddlewareHandler } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import type { RelayRuns } from '../../application/relayRuns.js';
import { readRelayCalls } from '../../domain/relay.js';
import { postRelayCalls, postRelayResolve } from './relayContract.js';
import { secretAdmission } from './secretAdmission.js';

/** Every route `registerRelayRoutes` registers. */
export const RELAY_ROUTES = [postRelayResolve, postRelayCalls];

/** The most of a resolve's body the app reads, in bytes: a token and a server's name. */
export const RELAY_RESOLVE_MAX_BYTES = 16 * 1024;

/** The most of a report's body the app reads, in bytes: room for every call one may hold. */
export const RELAY_CALLS_MAX_BYTES = 1024 * 1024;

const NO_STORE = { 'Cache-Control': 'no-store' } as const;

/** A Postgres SQLSTATE: five characters of digits and capitals. */
const SQLSTATE = /^[0-9A-Z]{5}$/;

/**
 * What a failure may be said by in a report line: its class's name and, when it or a cause carries
 * one, its SQLSTATE (`code`, which both PGlite's and pg's errors have). Neither holds a query's
 * parameters, which is where a token or a credential would be; never `message`.
 */
export function describeFailure(error: unknown): string {
  let name = 'a thrown value that is no Error';
  let code: string | null = null;
  if (error instanceof Error) {
    name = error.name;
    let current: unknown = error;
    for (let depth = 0; current instanceof Error && depth < 5 && code === null; depth++) {
      const found = (current as { code?: unknown }).code;
      if (typeof found === 'string' && SQLSTATE.test(found)) code = found;
      current = current.cause;
    }
  }
  return code === null ? name : `${name}, SQLSTATE ${code}`;
}

/**
 * Whether `authorization` carries the relay's secret (`Bearer <RELAY_SECRET>`), compared as SHA-256
 * hashes in constant time, as the gateway's is (`secretAdmission`).
 */
export const relayAdmission = secretAdmission;

/** What the relay's routes need. */
export type RelayRouteDeps = {
  /** `RELAY_SECRET`, or null with no relay configured: then nothing is admitted. */
  secret: string | null;
  runs: Pick<RelayRuns, 'resolve' | 'recordCalls'>;
  /** A run token's hash, as the app keeps it (`RelayTokens.hashOf`). */
  hashOf: (token: string) => string;
  /** Hears a route that could not answer, in one line that holds nothing it was sent. */
  report: (line: string) => void;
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
      const { token, server, refused } = c.req.valid('json');
      try {
        const answer = await deps.runs.resolve(deps.hashOf(token), server, refused);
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
            return c.json(
              {
                error: 'ended',
                workspaceId: answer.workspaceId,
                sessionId: answer.sessionId,
              } as const,
              410,
              NO_STORE,
            );
          case 'unavailable':
            return c.json({ error: 'unavailable' } as const, 503, NO_STORE);
        }
      } catch (error) {
        deps.report(
          `The relay's resolve could not be answered (${describeFailure(error)}): the database did not answer.`,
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
        deps.report(
          `The relay's calls could not be recorded (${describeFailure(error)}): the database did not answer.`,
        );
        return c.json({ error: 'unavailable' } as const, 503, NO_STORE);
      }
    },
  );
}
