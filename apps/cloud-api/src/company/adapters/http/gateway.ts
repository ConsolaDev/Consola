import { createHash, timingSafeEqual } from 'node:crypto';
import type { OpenAPIHono } from '@hono/zod-openapi';
import type { MiddlewareHandler } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { checkGatewaySockets, gatewayRoute, readSocketChecks } from '../../application/gateway.js';
import type { GatewayPorts } from '../../application/ports.js';
import { getGatewayRoute, postGatewaySocketCheck } from './gatewayContract.js';

/** Every route `registerGatewayRoutes` registers. */
export const GATEWAY_ROUTES = [getGatewayRoute, postGatewaySocketCheck];

/**
 * The most of a check's body the app reads, in bytes: room for every socket a check may name
 * (`GATEWAY_SOCKET_CHECKS_MAX`) with ids far longer than a UUID.
 */
export const GATEWAY_CHECK_MAX_BYTES = 256 * 1024;

const NO_STORE = { 'Cache-Control': 'no-store' } as const;

const digest = (value: string): Buffer => createHash('sha256').update(value, 'utf8').digest();

/**
 * Whether `authorization` carries the gateway's secret (`Bearer <GATEWAY_SECRET>`), compared as
 * SHA-256 hashes in constant time, as the runner's is, so neither its contents nor its length
 * shows in how long a refusal takes. With no secret configured, nothing is admitted.
 */
export function gatewayAdmission(secret: string | null): (authorization?: string) => boolean {
  const expected = secret === null ? null : digest(secret);
  return (authorization) => {
    if (expected === null) return false;
    const presented = /^Bearer (\S+)$/i.exec(authorization ?? '')?.[1];
    // Compared even when nothing was presented, so a refusal takes as long either way.
    const matches = timingSafeEqual(digest(presented ?? ''), expected);
    return matches && presented !== undefined;
  };
}

/**
 * The session gateway's routes, on `app`, each behind the gateway's secret (`GATEWAY_SECRET`),
 * checked by the route's own middleware before anything else is read, the check's body included.
 * They take no session and no `x-consola-workspace`: the gateway is no person. Nothing here logs
 * the secret, a route's headers or what a refused request presented.
 */
export function registerGatewayRoutes(
  app: OpenAPIHono,
  deps: { secret: string | null; ports: GatewayPorts },
): void {
  const admits = gatewayAdmission(deps.secret);
  const admitted: MiddlewareHandler = async (c, next) => {
    if (!admits(c.req.header('authorization'))) {
      return c.json({ error: 'gateway_refused' } as const, 401, {
        ...NO_STORE,
        'WWW-Authenticate': 'Bearer',
      });
    }
    await next();
  };
  const limited = bodyLimit({
    maxSize: GATEWAY_CHECK_MAX_BYTES,
    onError: (c) => c.json({ error: 'too_large' } as const, 413, NO_STORE),
  });

  app.openapi({ ...getGatewayRoute, middleware: [admitted] }, async (c) => {
    try {
      const answer = await gatewayRoute(deps.ports, c.req.valid('param').sessionId);
      switch (answer.kind) {
        case 'ok':
          return c.json({ hostUrl: answer.hostUrl, headers: { ...answer.headers } }, 200, NO_STORE);
        case 'not_found':
          return c.json({ error: 'not_found' } as const, 404, NO_STORE);
        case 'unavailable':
          return c.json({ error: 'unavailable' } as const, 503, NO_STORE);
      }
    } catch {
      return c.json({ error: 'unavailable' } as const, 503, NO_STORE);
    }
  });

  app.openapi({ ...postGatewaySocketCheck, middleware: [admitted, limited] }, async (c) => {
    // The contract checks the shape; the domain holds it to exactly what a check is.
    const checks = readSocketChecks(c.req.valid('json'));
    if (!checks.ok) return c.json({ error: 'invalid_request' } as const, 400, NO_STORE);
    try {
      const sockets = await checkGatewaySockets(deps.ports, checks.value);
      return c.json({ sockets }, 200, NO_STORE);
    } catch {
      return c.json({ error: 'unavailable' } as const, 503, NO_STORE);
    }
  });
}
