import { createRoute, z } from '@hono/zod-openapi';
import { GATEWAY_SOCKET_CHECKS_MAX } from '../../domain/sessionGateway.js';

/**
 * The session gateway's routes (`apps/session-gateway`), which `gateway.ts` implements. The
 * gateway is no person: it presents `GATEWAY_SECRET` as a bearer token, compared as SHA-256 hashes
 * in constant time, and takes no session or `x-consola-workspace`, so the routes sit beside the
 * shared pool's runners', in the company suite's `OPEN_ROUTES`, and the check's POST outside the
 * origin check (`ORIGIN_EXEMPT`). Every answer is `Cache-Control: no-store`: a route names a
 * sandbox's credential. Answers are strict objects.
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

const AttachmentId = z.string().openapi({ param: { name: 'attachmentId', in: 'path' } });

const Domains = z.array(z.string());

export const GatewayAppDocument = z
  .strictObject({
    attachmentId: z.string().openapi({
      description: "The id the tool's item names the app's document by.",
    }),
    sha256: z.string().openapi({
      description:
        "The SHA-256 of the document's bytes (its `text` in UTF-8), in lowercase hex, as the record's entry names it. The gateway checks `text` against it before it serves it.",
    }),
    bytes: z.number().int().openapi({ description: "The document's length, in bytes of UTF-8." }),
    csp: z
      .strictObject({
        connectDomains: Domains.optional(),
        resourceDomains: Domains.optional(),
        frameDomains: Domains.optional(),
        baseUriDomains: Domains.optional(),
      })
      .optional()
      .openapi({
        description:
          "The content security policy the tool declared (t3's `McpAppCsp`, as the record's frame reads it), which the document is served with. Left out when it declared none.",
      }),
    text: z.string().openapi({
      description:
        'The document, as the session saved it: untrusted HTML, served only on an origin of its own, never parsed here.',
    }),
  })
  .openapi('GatewayAppDocument', {
    description:
      "An MCP app document an ended session's record keeps beside it, as the runner carried it out and the app checked it against its entry.",
  });

export const getGatewayAppDocument = createRoute({
  method: 'get',
  path: '/api/gateway/sessions/{sessionId}/app-documents/{attachmentId}',
  summary: "An ended session's saved MCP app document, for the session gateway",
  description:
    "What the session gateway serves an ended conversation's MCP app from (42.46, CON-214; 42.45, CON-213): the copy of the document the runner carried out of the sandbox with the session's record, never one fetched from the sandbox. The gateway asks for `personId`, the person a grant it checked names: the document is answered only while they still see the session and are still a member of its workspace, read live, as a socket's check reads it. The gateway checks the text against `sha256` before it serves it.",
  request: {
    params: z.object({ sessionId: SessionId, attachmentId: AttachmentId }),
    query: z.object({
      personId: z.string().min(1).openapi({
        description:
          "The person the gateway serves it to: the `sub` of the app's grant, which the gateway checked.",
      }),
    }),
  },
  responses: {
    200: json(GatewayAppDocument, 'The document the record keeps under that id.'),
    400: json(failure('invalid_request'), 'No `personId` to serve it to.'),
    401: refused,
    404: json(
      failure('not_found'),
      "The person no longer sees the session or is no longer a member of its workspace, or the session's record keeps no document under that id: no sealed record, or the document was left out of it.",
    ),
    503: json(
      failure('unavailable'),
      'The database does not answer. The gateway asks again later.',
    ),
  },
});

const LinkPort = z.string().openapi({
  param: { name: 'port', in: 'path' },
  description: 'The port, in decimal, from 1 to 65535. Any other text names no link (404).',
});

export const GatewaySandboxLink = z
  .strictObject({
    url: z.string().openapi({
      description:
        "The origin the sandbox's port is exposed at, as its runner reported it: where the gateway forwards the link's traffic, never shown to a browser.",
    }),
    headers: z.record(z.string(), z.string()).openapi({
      description:
        "What every request to `url` must carry, beside its own, to reach the port through its sandbox's provider: a locked sandbox's credential (E2B's traffic token), the protocol's `HostHeaders`. Empty when it needs none. Never sent to a browser or logged.",
    }),
  })
  .openapi('GatewaySandboxLink', {
    description: "Where the gateway forwards a sandbox link's traffic, for one person.",
  });

export const getGatewaySandboxLink = createRoute({
  method: 'get',
  path: '/api/gateway/sessions/{sessionId}/links/{port}',
  summary: "Where a sandbox link's traffic goes, for one person, for the session gateway",
  description:
    "What the session gateway forwards a sandbox link's traffic by (42.49, CON-217), for `personId`: the person a link's grant, or the gateway's own cookie for the link, names. Answered only while the person may open the link, read live: the session runs, the person is still a member of its workspace, and is its person or the link is shared with the workspace. The address is one the deployment calls (`SANDBOX_HOST_SUFFIXES`, `LOCAL_SANDBOXES`).",
  request: {
    params: z.object({ sessionId: SessionId, port: LinkPort }),
    query: z.object({
      personId: z.string().min(1).openapi({
        description:
          "The person the gateway forwards for: the `sub` of the link's grant, or of its own cookie for the link.",
      }),
    }),
  },
  responses: {
    200: json(GatewaySandboxLink, 'The person may open the link, which reaches that address.'),
    400: json(failure('invalid_request'), 'No `personId` to forward for.'),
    401: refused,
    404: json(
      failure('not_found'),
      "The person may not open such a link now: no such session or link, the session ended, they are no longer a member of its workspace, or the link is its person's alone; or its address is not one the deployment calls.",
    ),
    503: json(
      failure('unavailable'),
      "The database does not answer, or the link's headers cannot be opened (sealed under a key the app no longer has, until its runner reports them again). The gateway asks again later.",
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
