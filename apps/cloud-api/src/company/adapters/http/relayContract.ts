import { HARNESSES } from '@consola/runner-protocol';
import { createRoute, z } from '@hono/zod-openapi';
import {
  RELAY_ANSWER_SECONDS,
  RELAY_CALL_OUTCOMES,
  RELAY_CALLS_MAX,
  RELAY_SESSION_TARGETS,
  RELAY_TOOL_NAME_MAX,
} from '../../domain/relay.js';

/**
 * The relay's routes (`apps/relay`), which `relay.ts` implements. The relay is no person: it
 * presents `RELAY_SECRET` as a bearer token, compared as SHA-256 hashes in constant time, and takes
 * no session or `x-consola-workspace`, so the routes sit beside the session gateway's, in the
 * company suite's `OPEN_ROUTES`, and all POSTs outside the origin check (`ORIGIN_EXEMPT`). Every
 * answer is `Cache-Control: no-store`: a resolve carries a credential. Answers are strict objects.
 */

export const RELAY_RESOLVE_PATH = '/api/relay/resolve';
export const RELAY_SESSION_RESOLVE_PATH = '/api/relay/session/resolve';
export const RELAY_CALLS_PATH = '/api/relay/calls';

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
  failure('relay_refused'),
  'No `Authorization: Bearer <RELAY_SECRET>`, another secret, or no relay configured.',
);

const shapes = {
  400: json(failure('invalid_request'), 'A body of another shape.'),
  401: refused,
  413: json(failure('too_large'), 'A body over what the app reads.'),
  415: json(
    failure('unsupported_media_type'),
    'The body is not JSON (`Content-Type: application/json`).',
  ),
};

export const RelayResolveRequest = z
  .strictObject({
    token: z.string().openapi({
      description: "The run's token, as its agent's CLI presented it to the relay.",
    }),
    server: z.string().openapi({
      description:
        "The server's name, as the agent's file writes it and the relay's path holds it.",
    }),
  })
  .openapi('RelayResolveRequest', { description: 'What a run token reaches on one server.' });

export const RelayResolve = z
  .strictObject({
    sessionId: z.string().openapi({ description: "The run's cloud session." }),
    workspaceId: z.string(),
    factoryId: z.string().openapi({ description: 'The factory the run is of.' }),
    connectionId: z.string().openapi({ description: 'The connection the server resolved to.' }),
    url: z.string().openapi({ description: "The server's address, as its connection holds it." }),
    headers: z.record(z.string(), z.string()).openapi({
      description:
        "The headers that carry the connection's credential, to add to every request to `url`. Never logged, and never sent to a sandbox.",
    }),
    tools: z.array(z.string()).openapi({
      description:
        "The tools the run may call on this server: those it was given as it started (from the connection's checked tool list, the agents' files and the grant), narrowed by the grant as it is now, so a grant lowered to read keeps only the read-only ones. Never empty. The relay lists and admits these alone.",
    }),
    until: z.string().openapi({
      description: `How long the relay may keep this answer, at most ${RELAY_ANSWER_SECONDS} seconds from now; then it asks again.`,
    }),
  })
  .openapi('RelayResolve', {
    description: 'Where a run reaches a server, with what credential and which tools.',
  });

export const postRelayResolve = createRoute({
  method: 'post',
  path: RELAY_RESOLVE_PATH,
  summary: 'What a run token reaches on a server, for the relay',
  description:
    "The relay asks for every MCP session it opens for a run, and again once its answer's `until` passes. The grant is read again at every ask: a grant removed or a connection deleted since answers `not_found`, and a grant lowered to read takes the write tools away. Nothing the run was not given as it started is ever added. The connection's health is not asked. The secret is checked before the body is read.",
  request: {
    body: { content: { 'application/json': { schema: RelayResolveRequest } }, required: true },
  },
  responses: {
    200: json(RelayResolve, 'The run reaches the server.'),
    ...shapes,
    404: json(
      failure('not_found'),
      "A token the app did not make, a server the run was not given, a connection gone or no longer granted to the run's factory, or none of the run's tools left under the checked list and the grant as they are now. The relay drops what it kept for the token.",
    ),
    410: json(
      failure('ended'),
      "The run's session ended: its token reaches nothing more. The relay drops what it kept for the token.",
    ),
    503: json(
      failure('unavailable'),
      "The connection's key does not open (sealed under a key the app no longer has, or with no `CONNECTION_SECRETS_KEY`), so the connection reads `needs_reconnect`; or the database does not answer.",
    ),
  },
});

export const RelaySessionResolveRequest = z
  .strictObject({
    token: z.string().openapi({
      description: "The session's relay token, as its sandbox presented it to the relay.",
    }),
    target: z.enum(RELAY_SESSION_TARGETS).openapi({
      description: 'Which credential the relay is resolving for the session: `model` or `git`.',
    }),
  })
  .openapi('RelaySessionResolveRequest', {
    description: 'Which session credential a relay token reaches.',
  });

export const RelayModelResolve = z
  .strictObject({
    target: z.literal('model'),
    sessionId: z.string().openapi({ description: 'The cloud session.' }),
    workspaceId: z.string(),
    harness: z.enum(HARNESSES).openapi({ description: "The session's agent harness." }),
    apiKey: z.string().openapi({
      description:
        "The workspace's model API key for `harness`. Never logged, and never sent to a runner or sandbox.",
    }),
    until: z.string().openapi({
      description: `How long the relay may keep this answer, at most ${RELAY_ANSWER_SECONDS} seconds from now; then it asks again.`,
    }),
  })
  .openapi('RelayModelResolve', {
    description: "A cloud session's workspace model key for the relay to inject upstream.",
  });

export const RelayGitResolve = z
  .strictObject({
    target: z.literal('git'),
    sessionId: z.string().openapi({ description: 'The cloud session.' }),
    workspaceId: z.string(),
    repository: z.string().openapi({
      description: "The session's pinned GitHub repository, as `owner/name`.",
    }),
    token: z.string().openapi({
      description:
        'A GitHub installation token narrowed to `repository`. Never logged, and never sent to a runner or sandbox.',
    }),
    expiresAt: z.string().openapi({
      description: 'When the GitHub installation token itself expires, as an ISO date.',
    }),
    until: z.string().openapi({
      description: `How long the relay may keep this answer, at most ${RELAY_ANSWER_SECONDS} seconds from now and never past a minute before \`expiresAt\`.`,
    }),
  })
  .openapi('RelayGitResolve', {
    description: "A cloud session's narrowed GitHub token for the relay to inject upstream.",
  });

export const RelaySessionResolve = z
  .union([RelayModelResolve, RelayGitResolve])
  .openapi('RelaySessionResolve', {
    description: 'A resolved session credential for the relay: either a model key or a git token.',
  });

export const postRelaySessionResolve = createRoute({
  method: 'post',
  path: RELAY_SESSION_RESOLVE_PATH,
  summary: "A cloud session's model key or git token, for the relay",
  description:
    "The relay asks when a sandbox's model, git or GitHub API call misses its cache or passes `until`. Checked in order: the relay's secret before the body is read; the token is one the app made (`not_found`); its session is live (`starting` or `running`) and the token is under 12 hours old (`ended`); then the workspace's model key (`target: 'model'`) or narrowed GitHub installation token (`target: 'git'`).",
  request: {
    body: {
      content: { 'application/json': { schema: RelaySessionResolveRequest } },
      required: true,
    },
  },
  responses: {
    200: json(RelaySessionResolve, 'The session credential for the relay to inject upstream.'),
    ...shapes,
    404: json(
      failure('not_found'),
      "A token the app did not make, no model key set for the session's harness, a session with no repository, or a repository not covered by the workspace's GitHub installations.",
    ),
    410: json(
      failure('ended'),
      'The session ended, its token is past its 12-hour cap, or its GitHub installation is no longer connected to the workspace. The relay drops what it kept for the token.',
    ),
    503: json(
      failure('unavailable'),
      'The key does not open, the GitHub App or sealing key is not configured, GitHub did not answer, or the database does not answer.',
    ),
  },
});

// Shape only: `readRelayCalls` holds a report to exactly what a call is.
const RelayCallShape = z.strictObject({
  workspaceId: z.string(),
  sessionId: z.string().openapi({ description: "The run's cloud session." }),
  connectionId: z.string(),
  server: z.string().openapi({ description: "The server's name, as the agent's file writes it." }),
  tool: z.union([z.string(), z.null()]).openapi({
    description: `The tool the agent called, at most ${RELAY_TOOL_NAME_MAX} characters; null for a request that named none (a list), or a name MCP does not allow, which the relay reports as null.`,
  }),
  startedAt: z.string().openapi({ description: 'When the call started, as an ISO date.' }),
  durationMs: z.number().openapi({ description: 'How long it took, in whole milliseconds.' }),
  outcome: z.enum(RELAY_CALL_OUTCOMES),
  refusal: z.union([z.string(), z.null()]).openapi({
    description: 'Why the relay refused it, as a `snake_case` code, when `outcome` is `refused`.',
  }),
  responseBytes: z.number().openapi({ description: 'The size of what came back, in bytes.' }),
  liveHash: z.union([z.string(), z.null()]).openapi({
    description:
      "The SHA-256, in hex, of the tool list this request read live, hashed as the probe hashes a checked one, dated by the list's `startedAt`; null for any other request. A hash on a call (`tool` set) is not noted.",
  }),
});

export const RelayCalls = z
  .strictObject({
    calls: z.array(RelayCallShape).openapi({
      description: `At most ${RELAY_CALLS_MAX}; a relay holding more reports them in more calls.`,
    }),
  })
  .openapi('RelayCalls', {
    description: 'Calls agents made through the relay, never their arguments or results.',
  });

export const postRelayCalls = createRoute({
  method: 'post',
  path: RELAY_CALLS_PATH,
  summary: 'The calls agents made through the relay',
  description:
    "The relay reports every few seconds. A call whose run, or whose connection, the app does not hold is dropped, not refused. A live tool list that differs from the connection's checked one is noted, so its page says the server's tools changed. The secret is checked before the body is read.",
  request: {
    body: { content: { 'application/json': { schema: RelayCalls } }, required: true },
  },
  responses: {
    204: { description: 'Recorded.', headers: noStore },
    ...shapes,
    400: json(
      failure('invalid_request'),
      `Not exactly \`{ calls }\`, each exactly a call, or more than ${RELAY_CALLS_MAX} of them.`,
    ),
    503: json(
      failure('unavailable'),
      'The database does not answer. The relay reports them again.',
    ),
  },
});
