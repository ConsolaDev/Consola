import { createRoute, z } from '@hono/zod-openapi';
import {
  GIT_TOKEN_MAX,
  GIVE_UP_REASONS,
  HARNESSES,
  LEASE_SECONDS,
  OFFER_HOLD_SECONDS,
  RUNNER_SLOTS_MAX,
  WORK_POLL_SECONDS,
} from '@consola/runner-protocol';

/**
 * The shared pool's runner routes, which `runner.ts` implements: what a runner of the pool calls
 * over HTTPS ("Cloud · Design: Shared runner pools",
 * https://linear.app/consola/document/cloud-design-shared-runner-pools-fb3d4614cc38). A runner is
 * no person: it presents a pool token (`RUNNER_SECRET`, or `RUNNER_SECRET_PREVIOUS` while it is
 * rotated out) as a bearer token, compared as SHA-256 hashes in constant time, and takes no
 * session or `x-consola-workspace`, so the routes sit beside the session gateway's, in the
 * company suite's `OPEN_ROUTES`, and outside the origin check (`ORIGIN_EXEMPT`,
 * `RUNNER_PATH_PREFIX`). Every answer is `Cache-Control: no-store`: a claim and a renewal carry a
 * workspace's model key and a git token.
 *
 * The schemas check shape alone, and a request's are open: what a call holds is
 * `@consola/runner-protocol`'s to read (`readWorkQuery`, `readLeaseCall`, `readUpdateCall`,
 * `readBatchCall`, `readSealCall`), which refuses a field it does not name, so the schemas leave
 * every field to it. A message a call carries (a `session.update`, a `record.batch` or a
 * `record.seal`) is an open object here, read with the protocol's `readRunnerMessage`. Answers are
 * strict objects, built from the protocol's types and read back with its readers by the runner.
 */

export const RUNNER_PATH_PREFIX = '/api/runner/';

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
  failure('runner_refused'),
  'No `Authorization: Bearer <a pool token>`, another token, or no shared pool on this deployment (no runner configured). Answered before anything else is read.',
);

const invalid = json(
  failure('invalid_request'),
  "A query or a body the protocol's reader refuses: a field it does not name or of another shape, or a message about another session than the path names. Why is logged, never what was sent.",
);

const unavailable = json(
  failure('unavailable'),
  'The database does not answer. The runner calls again.',
);

/** The answers a call that carries a body may get before its route reads it. */
const bodyFailures = {
  400: invalid,
  401: refused,
  413: json(failure('too_large'), 'A body over what the app reads.'),
  415: json(
    failure('unsupported_media_type'),
    'The body is not JSON (`Content-Type: application/json`).',
  ),
};

const lost = json(
  failure('lease_lost'),
  'The runner does not hold the lease at that number: another runner took the session over, or the lease was let go. Nothing changed: the runner drops the session.',
);

const SessionId = z.string().openapi({
  param: { name: 'sessionId', in: 'path' },
  description: 'The session the call is about; a message the call carries may speak of no other.',
});

const params = z.object({ sessionId: SessionId });

const Lease = z.number().int().openapi({
  description:
    "The lease's number: it moves on with every claim and every offer for takeover, so a call at a number the lease left changes nothing.",
});

const RunnerId = z.string().openapi({
  description:
    'The runner, as it names itself in every call: a letter or digit, then up to 63 of letters, digits, `.`, `_` and `-`.',
});

const Harness = z.enum(HARNESSES).openapi({ description: 'The agent CLI the session runs.' });

const SessionIdField = z.string().openapi({ description: 'The session.' });

const Epoch = z.number().int().openapi({ description: 'In whole seconds since the epoch.' });

// --- The long poll ------------------------------------------------------------------------------

export const RunnerWork = z
  .union([
    z.strictObject({
      kind: z.literal('start'),
      sessionId: SessionIdField,
      lease: Lease,
      takeover: z.boolean().openapi({
        description:
          'Whether it takes over a session whose runner went away, in the sandbox it runs in.',
      }),
    }),
    z.strictObject({ kind: z.literal('stop'), sessionId: SessionIdField, lease: Lease }),
  ])
  .openapi('RunnerWork', {
    description: `The runner's next work, the protocol's \`RunnerWork\`: a start to claim (a session's start, or a takeover), offered to this runner alone for ${OFFER_HOLD_SECONDS} seconds, or a stop for a session it holds.`,
  });

export const getRunnerWork = createRoute({
  method: 'get',
  path: '/api/runner/work',
  summary: "A runner's long poll for work",
  description: `Notes that the runner asked (what it runs, its free slots, whether it takes over sessions), so the pool reads online, then answers its next work: a stop it was not told yet, a takeover if it takes them, or the oldest start it can run within its workspace's cap. With none, the call is held and looked at again on every change this copy of the app makes, and at least every second, for up to ${WORK_POLL_SECONDS} seconds, then answered 204. A runner that went away stops it. A look that fails is 503, whenever it fails.`,
  request: {
    query: z.object({
      runnerId: RunnerId,
      slots: z.string().openapi({
        description: `How many more sessions the runner can run now, a whole number from 0 to ${RUNNER_SLOTS_MAX}.`,
      }),
      harnesses: z.string().openapi({
        description: 'The harnesses it runs, comma-separated, each once.',
        example: 'claude,codex',
      }),
      takeovers: z.string().optional().openapi({
        description: '`1` when it takes over sessions; left out when not.',
      }),
    }),
  },
  responses: {
    200: json(RunnerWork, 'Work for the runner.'),
    204: {
      description: `No work within ${WORK_POLL_SECONDS} seconds: the runner asks again. Answered at once, with \`Connection: close\`, while this copy of the app shuts down.`,
      headers: {
        ...noStore,
        Connection: {
          schema: { type: 'string' as const, enum: ['close'] },
          description:
            'Sent only while this copy of the app shuts down: the connection ends with the answer, and the runner asks again on a new one.',
        },
      },
    },
    400: invalid,
    401: refused,
    503: unavailable,
  },
});

// --- What a runner sends about a session it holds -----------------------------------------------

// Open: the protocol's readers hold each to exactly what it is.
const LeaseCall = z.looseObject({ runnerId: RunnerId, lease: Lease }).openapi('RunnerLeaseCall', {
  description:
    "What every call about a session carries: the runner, and the lease's number it holds (for a claim, the number it was offered).",
});

const GiveUpCall = z
  .looseObject({
    runnerId: RunnerId,
    lease: Lease.openapi({
      description:
        'The number the runner claimed at (the one it was offered), as its claim named it: it could not read the lease the claim was answered with.',
    }),
    reason: z.enum(GIVE_UP_REASONS).openapi({
      description:
        "`claim_unreadable`: the app answered the claim, and the runner's reader refused the answer, as it would every time.",
    }),
    field: z.string().optional().openapi({
      description:
        "The field the runner's reader refused (`gitToken.token`), when its reason named one: a field's path, never its value.",
    }),
  })
  .openapi('RunnerGiveUpCall', {
    description: "A runner gives up a session's claim it could not read.",
  });

const UpdateCall = z
  .looseObject({
    runnerId: RunnerId,
    lease: Lease,
    sandboxId: z.string().optional().openapi({
      description: 'The sandbox the session runs in, once the runner has made it.',
    }),
    update: z.record(z.string(), z.unknown()).openapi({
      description: "A `session.update`, as the protocol's reader reads one.",
    }),
  })
  .openapi('RunnerUpdateCall', { description: "The runner's report of a session it holds." });

const BatchCall = z
  .looseObject({
    runnerId: RunnerId,
    lease: Lease,
    batch: z.record(z.string(), z.unknown()).openapi({
      description:
        "A `record.batch`, as the protocol's reader reads one: its `part` is read as the record's reader reads it.",
    }),
  })
  .openapi('RunnerBatchCall', { description: "A numbered batch of a session's record." });

const SealCall = z
  .looseObject({
    runnerId: RunnerId,
    lease: Lease,
    seal: z.record(z.string(), z.unknown()).openapi({
      description:
        "A `record.seal`, as the protocol's reader reads one: its `end` says how the record ends.",
    }),
  })
  .openapi('RunnerSealCall', { description: "A session's record's seal." });

const body = <Schema extends z.ZodType>(schema: Schema) => ({
  body: { content: { 'application/json': { schema } }, required: true },
});

// --- What the app answers -------------------------------------------------------------------------

const GitToken = z
  .strictObject({
    token: z.string().min(1).max(GIT_TOKEN_MAX).openapi({
      description:
        "A secret: kept in the sandbox alone, never logged. Opaque visible ASCII, the protocol's `isGitToken`: GitHub's stateless installation tokens are about 520 characters.",
    }),
    expiresAt: Epoch,
  })
  .openapi('RunnerGitToken', {
    description:
      "A short-lived GitHub token for the session's one repository, with when it runs out.",
  });

const CopyPoint = z.strictObject({
  held: z.number().int().openapi({ description: 'The numbered messages the app holds.' }),
  bytes: z.number().int(),
  events: z.number().int(),
  appDocuments: z.number().int(),
});

const SessionStart = z.strictObject({
  type: z.literal('session.start'),
  sessionId: SessionIdField,
  workspaceId: z.string(),
  repository: z.string().optional().openapi({
    description: 'As `owner/name`; left out for a session with none, which gets no git token.',
  }),
  harness: Harness,
  passPublicKeyPem: z.string().openapi({
    description: "The public key the session's host checks passes with: never a secret.",
  }),
  agentRun: z.record(z.string(), z.unknown()).optional().openapi({
    description:
      "For an agent run, the protocol's `AgentRun` it was queued with: its first agent, prompt, agents, files and checkout.",
  }),
});

export const RunnerSessionClaim = z
  .strictObject({
    lease: Lease,
    leaseExpiresAt: Epoch.openapi({ description: 'When the lease runs out unless it is renewed.' }),
    start: SessionStart.openapi({
      description: "The session's start, the protocol's `session.start`.",
    }),
    modelKey: z.string().openapi({
      description:
        "The workspace's model key for the session's harness. A secret: handed to the harness's CLI in the sandbox alone, never logged.",
    }),
    gitToken: z.union([GitToken, z.null()]).openapi({
      description: 'Exactly when `start` names a repository.',
    }),
    takeover: z
      .union([
        z.strictObject({
          sandboxId: z.string(),
          startedAt: Epoch.openapi({ description: 'When the session started.' }),
          copy: z.union([CopyPoint, z.null()]).openapi({
            description:
              "Where the app's copy of the record stands, the protocol's `RecordCopyPoint`; null when it is sealed already.",
          }),
        }),
        z.null(),
      ])
      .openapi({
        description: 'For a takeover, the session the runner takes over in its sandbox; else null.',
      }),
  })
  .openapi('RunnerSessionClaim', {
    description: "All a runner needs to run a session it claimed, the protocol's `SessionClaim`.",
  });

export const RunnerRenewal = z
  .strictObject({
    leaseExpiresAt: Epoch.openapi({ description: 'When the lease now runs out.' }),
    stop: z.boolean().openapi({
      description: 'Whether to stop the session: a person stopped it, or it ended.',
    }),
    gitToken: GitToken.optional().openapi({
      description: 'A fresh token, when the last one runs low; left out when none is due.',
    }),
  })
  .openapi('RunnerRenewal', { description: "A lease's renewal, the protocol's `Renewal`." });

const recordAnswer = <const Type extends string>(type: Type) =>
  z.strictObject({
    type: z.literal(type),
    sessionId: SessionIdField,
    sequence: z.number().int(),
  });

export const RunnerRecordAnswer = z
  .union([
    recordAnswer('record.ack'),
    recordAnswer('record.resend'),
    z.strictObject({
      type: z.literal('record.refused'),
      sessionId: SessionIdField,
      sequence: z.number().int(),
      reason: z.string(),
    }),
  ])
  .openapi('RunnerRecordAnswer', {
    description:
      "What the app answers a batch or a seal, the protocol's `RecordAnswer`: `record.ack` (held up to `sequence`), `record.resend` (send again from `sequence`) or `record.refused` (the app keeps no more of the record).",
  });

// --- The routes ---------------------------------------------------------------------------------

export const postRunnerClaim = createRoute({
  method: 'post',
  path: '/api/runner/sessions/{sessionId}/claim',
  summary: 'A runner claims the session it was offered',
  description: `At the number it was offered. The answer holds the session's start, the workspace's model key and, for a session with a repository, a git token for it. The same runner's claim made again (its answer lost on the wire) is answered the same lease, with the same token while it has a quarter of an hour left (the app keeps it on the lease, sealed): no token is minted for an answer that was lost. A start whose credentials are missing or refused ends at its claim (\`session_ended\`): no model key ends it \`no_model_key\`, a repository the workspace's installations no longer cover \`repository_not_offered\`; GitHub not answering is \`unavailable\` until half a lease term (${LEASE_SECONDS / 2} seconds by default) passed since the claim, then it ends \`github_unavailable\`.`,
  request: { params, ...body(LeaseCall) },
  responses: {
    200: json(RunnerSessionClaim, 'The runner holds the lease, and runs the session.'),
    ...bodyFailures,
    409: json(
      failure('lease_taken'),
      'Another runner claimed it first, the number moved on, or its workspace has no free slot: the runner asks for work again.',
    ),
    410: json(
      failure('session_ended'),
      'The session ended, at its claim or before (a person stopped it), or the app holds none: the runner drops it.',
    ),
    503: json(
      failure('unavailable'),
      'The database or GitHub does not answer: the runner claims again, at the same number.',
    ),
  },
});

export const postRunnerRenew = createRoute({
  method: 'post',
  path: '/api/runner/sessions/{sessionId}/renew',
  summary: 'A runner renews the lease it holds',
  description: `For a lease term (${LEASE_SECONDS} seconds by default) from now. \`stop\` says to stop the session. A fresh git token comes once the last one runs low; a token GitHub refuses because the repository is no longer the workspace's ends the session \`repository_not_offered\`, with \`stop\`.`,
  request: { params, ...body(LeaseCall) },
  responses: {
    200: json(RunnerRenewal, 'The lease is renewed.'),
    ...bodyFailures,
    409: lost,
    503: unavailable,
  },
});

export const postRunnerUpdate = createRoute({
  method: 'post',
  path: '/api/runner/sessions/{sessionId}/update',
  summary: 'A runner reports a session it holds',
  description:
    "The runner's `session.update`, applied for the session the path names alone, with the sandbox it runs in kept on its lease when the call names one.",
  request: { params, ...body(UpdateCall) },
  responses: {
    204: { description: 'Applied.', headers: noStore },
    ...bodyFailures,
    409: lost,
    503: unavailable,
  },
});

export const postRunnerRecordBatch = createRoute({
  method: 'post',
  path: '/api/runner/sessions/{sessionId}/record/batches',
  summary: "A runner copies out a numbered batch of a session's record",
  description:
    'Kept under the lease, which is checked again in the write: a runner the session was taken from never lands one.',
  request: { params, ...body(BatchCall) },
  responses: {
    200: json(RunnerRecordAnswer, "The app's answer."),
    ...bodyFailures,
    409: lost,
    503: json(
      failure('unavailable'),
      'The database does not answer, or the copy moved meanwhile: nothing was kept, and the runner sends it again.',
    ),
  },
});

export const postRunnerRecordSeal = createRoute({
  method: 'post',
  path: '/api/runner/sessions/{sessionId}/record/seal',
  summary: "A runner seals a session's record",
  description: 'Kept as a batch is, under the lease.',
  request: { params, ...body(SealCall) },
  responses: {
    200: json(RunnerRecordAnswer, "The app's answer."),
    ...bodyFailures,
    409: lost,
    503: json(
      failure('unavailable'),
      'The database does not answer, or the copy moved meanwhile: nothing was kept, and the runner sends it again.',
    ),
  },
});

export const postRunnerGiveUp = createRoute({
  method: 'post',
  path: '/api/runner/sessions/{sessionId}/give-up',
  summary: 'A runner gives up a claim it could not read',
  description:
    "For a claim the app answered whose answer the runner's reader refused (`claim_unreadable`): the same claim would be answered the same, so the session cannot run. When that runner holds the lease the claim was answered with, the session ends `claim_unreadable` (a fault in Consola, worded as one, never as a runner that went away), the lease is let go, and a record the app holds unsealed is sealed `unfinished`. The field it names is logged; nothing else of the answer reaches the app. A takeover's claim is never given up (its session ran before it): 400 `invalid_request`, and its lease runs out instead.",
  request: { params, ...body(GiveUpCall) },
  responses: {
    204: { description: 'Given up, and the session ended.', headers: noStore },
    ...bodyFailures,
    409: lost,
    503: unavailable,
  },
});

export const postRunnerRelease = createRoute({
  method: 'post',
  path: '/api/runner/sessions/{sessionId}/release',
  summary: 'A runner lets go of the lease it holds',
  description:
    'Once it is done with the session. A session still live then ends `runner_lost`, since its runner gave it up without saying how it ended, and a record the app holds unsealed is sealed `unfinished`.',
  request: { params, ...body(LeaseCall) },
  responses: {
    204: { description: 'Let go.', headers: noStore },
    ...bodyFailures,
    409: lost,
    503: unavailable,
  },
});
