import type { OpenAPIHono } from '@hono/zod-openapi';
import type { McpConnections } from '../../application/mcpConnections.js';
import type { MembershipReader } from '../../application/ports.js';
import { requireCaller } from './caller.js';
import type { WhoIsAsking } from './caller.js';
import {
  deleteMcpConnection,
  getFactoryMcpConnections,
  listMcpConnections,
  patchMcpConnection,
  postMcpConnection,
  postMcpConnectionCheck,
  putMcpConnectionCredentials,
  putMcpConnectionGrants,
} from './mcpConnectionsContract.js';

/** Every route `registerMcpConnectionRoutes` registers, in the order it registers them. */
export const MCP_CONNECTION_ROUTES = [
  listMcpConnections,
  postMcpConnection,
  patchMcpConnection,
  putMcpConnectionCredentials,
  putMcpConnectionGrants,
  postMcpConnectionCheck,
  deleteMcpConnection,
  getFactoryMcpConnections,
];

/** What MCP connections' routes need. */
export type McpConnectionRouteDeps = {
  /** Who a request's session says is asking (accounts' `currentSession`). */
  whoIsAsking: WhoIsAsking;
  /** Who is a member of which workspace, as `member` holds it now. */
  membership: MembershipReader;
  /** The use cases, built on the stores, the sealer and the relay's probe the deployment has. */
  connections: McpConnections;
};

const NOT_ALLOWED = { error: 'not_allowed' } as const;
const CONNECTION_NOT_FOUND = { error: 'connection_not_found' } as const;
const FACTORY_NOT_FOUND = { error: 'factory_not_found' } as const;
const otherSite = ({ serverHost, tokenHost }: { serverHost: string; tokenHost: string }) =>
  ({ error: 'other_site', serverHost, tokenHost }) as const;
const NOT_CONFIGURED = { error: 'connections_not_configured' } as const;

/**
 * Registers MCP connections' routes on `app` (CON-226). Each takes `requireCaller` as route
 * middleware, so the role is the caller's at this request, asks a use case and maps its answer
 * to a status and a body. Every answer says `Cache-Control: no-store`. A key reaches a use case
 * from a body and never leaves one: no schema of an answer has a field for it.
 */
export function registerMcpConnectionRoutes(app: OpenAPIHono, deps: McpConnectionRouteDeps): void {
  const { whoIsAsking, membership, connections } = deps;
  const caller = requireCaller({ whoIsAsking, membership });

  app.openapi({ ...listMcpConnections, middleware: [caller] as const }, async (c) => {
    c.header('cache-control', 'no-store');
    return c.json(await connections.list(c.var.caller), 200);
  });

  app.openapi({ ...postMcpConnection, middleware: [caller] as const }, async (c) => {
    c.header('cache-control', 'no-store');
    const answer = await connections.add(c.var.caller, c.req.valid('json'));
    switch (answer.kind) {
      case 'added':
        return c.json(answer.connection, 201);
      case 'invalid':
        return c.json({ error: 'invalid_connection', problems: answer.problems } as const, 400);
      case 'not-allowed':
        return c.json(NOT_ALLOWED, 403);
      case 'factory-not-found':
        return c.json(FACTORY_NOT_FOUND, 404);
      case 'name-taken':
        return c.json({ error: 'name_taken' } as const, 409);
      case 'no-client-credentials':
        return c.json({ error: 'no_client_credentials', reason: answer.reason } as const, 409);
      case 'token-host-moved':
        return c.json({ error: 'token_host_moved' } as const, 409);
      case 'other-site':
        return c.json(otherSite(answer), 409);
      case 'too-many':
        return c.json({ error: 'too_many_tries' } as const, 429);
      case 'relay-not-configured':
        return c.json({ error: 'relay_not_configured' } as const, 503);
      case 'relay-unavailable':
        return c.json({ error: 'relay_unavailable' } as const, 503);
      case 'not-configured':
        return c.json(NOT_CONFIGURED, 503);
    }
  });

  app.openapi({ ...patchMcpConnection, middleware: [caller] as const }, async (c) => {
    c.header('cache-control', 'no-store');
    const answer = await connections.edit(
      c.var.caller,
      c.req.valid('param').connectionId,
      c.req.valid('json'),
    );
    switch (answer.kind) {
      case 'edited':
        return c.json(answer.connection, 200);
      case 'invalid':
        return c.json({ error: 'invalid_connection', problems: answer.problems } as const, 400);
      case 'address-changed':
        return c.json({ error: 'address_changed' } as const, 409);
      case 'connection-changed':
        return c.json({ error: 'connection_changed' } as const, 409);
      case 'not-allowed':
        return c.json(NOT_ALLOWED, 403);
      case 'not-found':
        return c.json(CONNECTION_NOT_FOUND, 404);
      case 'not-configured':
        return c.json(NOT_CONFIGURED, 503);
    }
  });

  app.openapi({ ...putMcpConnectionCredentials, middleware: [caller] as const }, async (c) => {
    c.header('cache-control', 'no-store');
    const answer = await connections.replaceCredentials(
      c.var.caller,
      c.req.valid('param').connectionId,
      c.req.valid('json'),
    );
    switch (answer.kind) {
      case 'replaced':
        return c.json(answer.connection, 200);
      case 'invalid':
        return c.json({ error: 'invalid_connection', problems: answer.problems } as const, 400);
      case 'check-failed':
        return c.json({ error: 'check_failed', reason: answer.reason } as const, 409);
      case 'address-changed':
        return c.json({ error: 'address_changed' } as const, 409);
      case 'connection-changed':
        return c.json({ error: 'connection_changed' } as const, 409);
      case 'no-client-credentials':
        return c.json({ error: 'no_client_credentials', reason: answer.reason } as const, 409);
      case 'token-host-moved':
        return c.json({ error: 'token_host_moved' } as const, 409);
      case 'other-site':
        return c.json(otherSite(answer), 409);
      case 'too-many':
        return c.json({ error: 'too_many_tries' } as const, 429);
      case 'not-allowed':
        return c.json(NOT_ALLOWED, 403);
      case 'not-found':
        return c.json(CONNECTION_NOT_FOUND, 404);
      case 'relay-not-configured':
        return c.json({ error: 'relay_not_configured' } as const, 503);
      case 'relay-unavailable':
        return c.json({ error: 'relay_unavailable' } as const, 503);
      case 'not-configured':
        return c.json(NOT_CONFIGURED, 503);
    }
  });

  app.openapi({ ...putMcpConnectionGrants, middleware: [caller] as const }, async (c) => {
    c.header('cache-control', 'no-store');
    const answer = await connections.setGrants(
      c.var.caller,
      c.req.valid('param').connectionId,
      c.req.valid('json').grants,
    );
    switch (answer.kind) {
      case 'granted':
        return c.json(answer.connection, 200);
      case 'not-allowed':
        return c.json(NOT_ALLOWED, 403);
      case 'not-found':
        return c.json(CONNECTION_NOT_FOUND, 404);
      case 'factory-not-found':
        return c.json(FACTORY_NOT_FOUND, 404);
    }
  });

  app.openapi({ ...postMcpConnectionCheck, middleware: [caller] as const }, async (c) => {
    c.header('cache-control', 'no-store');
    const answer = await connections.check(c.var.caller, c.req.valid('param').connectionId);
    switch (answer.kind) {
      case 'checked':
        return c.json(answer.connection, 200);
      case 'check-failed':
        return c.json({ error: 'check_failed', reason: answer.reason } as const, 409);
      case 'not-allowed':
        return c.json(NOT_ALLOWED, 403);
      case 'not-found':
        return c.json(CONNECTION_NOT_FOUND, 404);
      case 'relay-not-configured':
        return c.json({ error: 'relay_not_configured' } as const, 503);
      case 'relay-unavailable':
        return c.json({ error: 'relay_unavailable' } as const, 503);
      case 'not-configured':
        return c.json(NOT_CONFIGURED, 503);
    }
  });

  app.openapi({ ...deleteMcpConnection, middleware: [caller] as const }, async (c) => {
    c.header('cache-control', 'no-store');
    const answer = await connections.remove(c.var.caller, c.req.valid('param').connectionId);
    switch (answer.kind) {
      case 'removed':
        return c.body(null, 204);
      case 'not-allowed':
        return c.json(NOT_ALLOWED, 403);
      case 'not-found':
        return c.json(CONNECTION_NOT_FOUND, 404);
    }
  });

  app.openapi({ ...getFactoryMcpConnections, middleware: [caller] as const }, async (c) => {
    c.header('cache-control', 'no-store');
    const answer = await connections.forFactory(c.var.caller, c.req.valid('param').factoryId);
    if (answer.kind === 'not-found') return c.json(FACTORY_NOT_FOUND, 404);
    return c.json(answer.view, 200);
  });
}
