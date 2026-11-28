import { createRoute, z } from '@hono/zod-openapi';
import { GATEWAY_SOCKET_CHECKS_MAX } from '../../domain/sessionGateway.js';

/**
 * The session gateway's routes (`apps/session-gateway`), which `gateway.ts` implements. The
 * gateway is no person: it presents `GATEWAY_SECRET` as a bearer token, compared as SHA-256 hashes
 * in constant time, and takes no session or `x-consola-workspace`, so the routes sit beside the
 * runner's socket, in the company suite's `OPEN_ROUTES`, and the check's POST outside the origin
 * check (`ORIGIN_EXEMPT`). Every answer is `Cache-Control: no-store`: a route names a sandbox's
 * credential. Answers are strict objects.
 */

/** Where the gateway's routes are. The check is a POST, so `ORIGIN_EXEMPT` names its path. */
export const GATEWAY_PATH_PREFIX = '/api/gateway/';
export const GATEWAY_SOCKET_CHECK_PATH = '/api/gateway/sockets/check';

const failure = <const Code extends string>(code: Code) =>
  z.strictObject({ error: z.literal(code) });

const noStore = {
  'Cache-Control': {
    schema: { type: 'string' as const, enum: ['no-store'] },
    description: 'Never kept by a cache.',
  },
};

const json = <Schema extends z.ZodType>(schema: Schema, description: string) => ({
  content: { 'application/json': { schema } },
  description,
  headers: noStore,
});

const refused = json(
  failure('gateway_refused'),
  'No `Authorization: Bearer <GATEWAY_SECRET>`, another secret, or no gateway configured.',
);

const SessionId = z.string().openapi({ param: { name: 'sessionId', in: 'path' } });

export const GatewayRoute = z
  .strictObject({
    hostUrl: z.string().openapi({
      description: "The origin the session's host listens on, as its runner reported it.",
    }),
    headers: z.record(z.string(), z.string()).openapi({
      description:
        "What every request to `hostUrl` must carry, beside its own, to reach the host through its sandbox's provider: a locked sandbox's credential (E2B's traffic token), the protocol's `HostHeaders`. Empty when it needs none. Never sent to a browser or logged.",
    }),
  })
  .openapi('GatewayRoute', {
    description: "Where the gateway forwards a running session's traffic.",
  });

export const getGatewayRoute = createRoute({
  method: 'get',
  path: '/api/gateway/sessions/{sessionId}/route',
  summary: "Where a running session's host is, for the session gateway",
  description:
    "The gateway asks once per session and keeps the answer while the session runs. It says nothing of who may use the route: the gateway checks each request's pass for the session itself. The address is one the deployment calls (`SANDBOX_HOST_SUFFIXES`, `LOCAL_SANDBOXES`); a session whose address is not is `not_found`.",
  request: { params: z.object({ sessionId: SessionId }) },
  responses: {
    200: json(GatewayRoute, 'The session runs, at that address.'),
    401: refused,
    404: json(
      failure('not_found'),
      'No running session has that id with an address the deployment calls: none, one still starting, or one ended.',
    ),
    503: json(
      failure('unavailable'),
      "The database does not answer, or the session's headers cannot be opened (sealed under a key the app no longer has, until its runner reports them again). The gateway asks again later.",
    ),
  },
});

// Shape only: `readSocketChecks` holds a check to exactly these two fields.
const SocketCheck = z.object({
  sessionId: z.string().openapi({ description: 'The session the socket reaches.' }),
  personId: z
    .string()
    .openapi({ description: "The person whose pass opened it: the pass's `sub`." }),
});

export const GatewaySocketChecks = z
  .object({
    sockets: z.array(SocketCheck).openapi({
      description: `At most ${GATEWAY_SOCKET_CHECKS_MAX}; a gateway holding more asks in more calls.`,
    }),
  })
  .openapi('GatewaySocketChecks', { description: 'The sockets a gateway holds open.' });

export const GatewaySocketVerdicts = z
  .strictObject({
    sockets: z.array(
      z.strictObject({
        sessionId: z.string(),
        personId: z.string(),
        keep: z.boolean().openapi({
          description:
            'Whether it may stay open: its session runs, and its person still sees it and is still a member of its workspace. False closes it.',
        }),
      }),
    ),
  })
  .openapi('GatewaySocketVerdicts', {
    description: 'Each socket asked about, in the order asked, with whether it may stay open.',
  });

export const postGatewaySocketCheck = createRoute({
  method: 'post',
  path: GATEWAY_SOCKET_CHECK_PATH,
  summary: 'Which of the sockets the session gateway holds may stay open',
  description:
    'The gateway asks every few seconds, in one call, about every socket it holds, and closes those that may not stay. While this does not answer, it keeps them. Membership is read live, so a person removed from the workspace loses their sockets at the next check. The secret is checked before the body is read.',
  request: {
    body: { content: { 'application/json': { schema: GatewaySocketChecks } }, required: true },
  },
  responses: {
    200: json(GatewaySocketVerdicts, 'Each socket, with whether it may stay.'),
    400: json(
      failure('invalid_request'),
      `Not exactly \`{ sockets }\`, each exactly \`{ sessionId, personId }\`, or more than ${GATEWAY_SOCKET_CHECKS_MAX} of them.`,
    ),
    401: refused,
    413: json(failure('too_large'), 'A body over what the app reads.'),
    415: json(
      failure('unsupported_media_type'),
      'The body is not JSON (`Content-Type: application/json`).',
    ),
    503: json(
      failure('unavailable'),
      'The database does not answer. The gateway keeps its sockets.',
    ),
  },
});
