import { createHmac, hkdfSync } from 'node:crypto';
import type { OpenAPIHono } from '@hono/zod-openapi';
import type { MiddlewareHandler } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import {
  checkGatewaySockets,
  gatewayAppDocument,
  gatewayRoute,
  readSocketChecks,
} from '../../application/gateway.js';
import type { GatewayPorts, SessionGateway } from '../../application/ports.js';
import { gatewaySandboxLink } from '../../application/sandboxLinks.js';
import { readLinkPort } from '../../domain/sandboxLink.js';
import {
  ADDRESS_TAG_LENGTH,
  GATEWAY_ADDRESS_INFO,
  gatewayAddressOf,
} from '../../domain/sessionGateway.js';
import {
  getGatewayAppDocument,
  getGatewayRoute,
  getGatewaySandboxLink,
  postGatewaySocketCheck,
} from './gatewayContract.js';
import { secretAdmission } from './secretAdmission.js';

/** Every route `registerGatewayRoutes` registers. */
export const GATEWAY_ROUTES = [
  getGatewayRoute,
  getGatewayAppDocument,
  getGatewaySandboxLink,
  postGatewaySocketCheck,
];

/**
 * The most of a check's body the app reads, in bytes: room for every socket a check may name
 * (`GATEWAY_SOCKET_CHECKS_MAX`) with ids far longer than a UUID.
 */
export const GATEWAY_CHECK_MAX_BYTES = 256 * 1024;

const NO_STORE = { 'Cache-Control': 'no-store' } as const;

/**
 * Whether `authorization` carries the gateway's secret (`Bearer <GATEWAY_SECRET>`), compared as
 * SHA-256 hashes in constant time, as the runner's is (`secretAdmission`).
 */
export const gatewayAdmission = secretAdmission;

/**
 * Each session's gateway address (`SESSION_GATEWAY_URL`, `gatewayAddressOf`), its label signed
 * so the gateway can tell an address the app gave out from one anybody made up: the tag is the
 * first `ADDRESS_TAG_LENGTH` hex characters of the HMAC-SHA256 of the session's id under a key
 * derived from `secret` (HKDF-SHA256, no salt, `GATEWAY_ADDRESS_INFO`), as the gateway derives it.
 */
export function gatewayAddresses(template: string, secret: string): SessionGateway {
  const key = Buffer.from(
    hkdfSync('sha256', Buffer.from(secret, 'utf8'), Buffer.alloc(0), GATEWAY_ADDRESS_INFO, 32),
  );
  return {
    addressOf(sessionId) {
      const tag = createHmac('sha256', key)
        .update(sessionId, 'utf8')
        .digest('hex')
        .slice(0, ADDRESS_TAG_LENGTH);
      return gatewayAddressOf(template, sessionId, tag);
    },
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

  app.openapi({ ...getGatewayAppDocument, middleware: [admitted] }, async (c) => {
    const { sessionId, attachmentId } = c.req.valid('param');
    const { personId } = c.req.valid('query');
    try {
      const answer = await gatewayAppDocument(deps.ports, sessionId, attachmentId, personId);
      if (answer.kind === 'not_found') {
        return c.json({ error: 'not_found' } as const, 404, NO_STORE);
      }
      const { csp, ...document } = answer.document;
      return c.json(
        {
          ...document,
          ...(csp === undefined
            ? {}
            : {
                csp: Object.fromEntries(
                  Object.entries(csp).map(([key, domains]) => [key, [...(domains ?? [])]]),
                ),
              }),
        },
        200,
        NO_STORE,
      );
    } catch {
      return c.json({ error: 'unavailable' } as const, 503, NO_STORE);
    }
  });

  app.openapi({ ...getGatewaySandboxLink, middleware: [admitted] }, async (c) => {
    const { sessionId, port: portParam } = c.req.valid('param');
    const { personId } = c.req.valid('query');
    const port = readLinkPort(portParam);
    if (port === null) return c.json({ error: 'not_found' } as const, 404, NO_STORE);
    try {
      const answer = await gatewaySandboxLink(deps.ports, sessionId, port, personId);
      switch (answer.kind) {
        case 'ok':
          return c.json({ url: answer.url, headers: { ...answer.headers } }, 200, NO_STORE);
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
