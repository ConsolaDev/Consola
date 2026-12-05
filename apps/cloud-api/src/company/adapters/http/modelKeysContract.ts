import { createRoute, z } from '@hono/zod-openapi';
import { HARNESSES } from '@consola/runner-protocol';
import { callerFailures, changeFailures } from './caller.js';

/**
 * Model keys' part of the API's contract: the API key a workspace's runners hand each harness's
 * CLI, which an owner or admin sets in Settings › Model keys. `modelKeys.ts` implements these
 * routes.
 *
 * Every route is behind `requireCaller`, so it spreads `callerFailures`, or `changeFailures` for a
 * change. Answers are strict objects, and none has a field for a key: it is accepted in the body
 * of `PUT` and never answered. Without `CONNECTION_SECRETS_KEY` a key cannot be set or removed
 * (503 `keys_not_configured`).
 */

const failure = <const Code extends string>(code: Code) =>
  z.strictObject({ error: z.literal(code) });

const json = <Schema extends z.ZodType>(schema: Schema, description: string) => ({
  content: { 'application/json': { schema } },
  description,
});

const body = <Schema extends z.ZodType>(schema: Schema) => ({
  body: { content: { 'application/json': { schema } }, required: true },
});

const CHANGE_REFUSED = changeFailures[403].content['application/json'].schema.options;

/** A change's own 403, as one answer with those every change can get before it runs. */
const managersOnly = json(
  z.union([failure('not_allowed'), ...CHANGE_REFUSED]),
  'Only an owner or admin of the workspace may (`not_allowed`). Or: ' +
    changeFailures[403].description,
);

const notConfigured = json(
  failure('keys_not_configured'),
  'Model keys are off on this server: it has no `CONNECTION_SECRETS_KEY` to seal a key with.',
);

const unsupportedMediaType = json(
  failure('unsupported_media_type'),
  'The body is not JSON (`Content-Type: application/json`).',
);

const MODEL_KEY_PROBLEMS = ['empty', 'too_short', 'too_long', 'not_text'] as const;
const MODEL_KEY_STATES = ['set', 'not_set', 'needs_entering'] as const;

/** Generous: a body this long is refused by its shape; the domain decides what a key may be. */
const KEY_MAX = 4096;

/** What a path's `{harness}` is: one a runner has a CLI for. */
const HarnessParam = z.enum(HARNESSES).openapi({ param: { name: 'harness', in: 'path' } });
const harnessParams = z.object({ harness: HarnessParam });

// What the routes answer.

export const ModelKey = z
  .strictObject({
    harness: z.enum(HARNESSES),
    state: z.enum(MODEL_KEY_STATES).openapi({
      description:
        '`set`: a key is kept and opens. `not_set`: none. `needs_entering`: one is kept that no ' +
        'longer opens (the server’s secrets key changed), so it is entered again.',
    }),
    setAt: z.number().int().nullable().openapi({
      description: 'When the key was entered, in epoch seconds, or null when none is kept.',
    }),
  })
  .openapi('ModelKey', {
    description: 'Whether a harness has a key, and when it was entered. Never the key.',
  });

export const ModelKeys = z
  .strictObject({
    configured: z.boolean().openapi({
      description: 'Whether this server can keep a key (`CONNECTION_SECRETS_KEY` is set).',
    }),
    canManage: z.boolean().openapi({ description: 'The caller may set and remove keys.' }),
    keys: z.array(ModelKey).openapi({ description: 'One per harness.' }),
  })
  .openapi('ModelKeys', { description: 'A workspace’s model keys. No answer holds a key.' });

// What the routes take.

const SetModelKey = z
  .object({ key: z.string().max(KEY_MAX) })
  .openapi('SetModelKey', { description: 'The key to keep for the harness, as entered.' });

const invalidKey = json(
  z.union([
    z
      .strictObject({
        error: z.literal('invalid_key'),
        problem: z.enum(MODEL_KEY_PROBLEMS).openapi({
          description:
            '`empty`; `too_short` or `too_long` (8 to 512 characters); `not_text` (not visible ' +
            'ASCII with no space).',
        }),
      })
      .openapi('InvalidModelKey'),
    failure('invalid_request'),
  ]),
  'The key is not acceptable (`invalid_key`). Or (`invalid_request`): ' +
    callerFailures[400].description +
    ' Or the harness is not one, or the body is not `{ key }`.',
);

const invalidRequest = json(
  failure('invalid_request'),
  callerFailures[400].description + ' Or the harness is not one.',
);

export const getModelKeys = createRoute({
  method: 'get',
  path: '/api/model-keys',
  summary: 'The workspace’s model keys',
  description:
    'Whether each harness has a key, and when it was entered; never the key. Any member may read it.',
  responses: {
    ...callerFailures,
    200: json(ModelKeys, 'One entry per harness.'),
  },
});

export const putModelKey = createRoute({
  method: 'put',
  path: '/api/model-keys/{harness}',
  summary: 'Set a harness’s model key',
  description:
    'Seals the key for the workspace and the harness and keeps it, replacing any. Only an owner ' +
    'or admin may.',
  request: { params: harnessParams, ...body(SetModelKey) },
  responses: {
    ...changeFailures,
    200: json(ModelKey, 'The key is kept.'),
    400: invalidKey,
    403: managersOnly,
    415: unsupportedMediaType,
    503: notConfigured,
  },
});

export const deleteModelKey = createRoute({
  method: 'delete',
  path: '/api/model-keys/{harness}',
  summary: 'Remove a harness’s model key',
  description: 'Forgets the key, if one is kept. Only an owner or admin may.',
  request: { params: harnessParams },
  responses: {
    ...changeFailures,
    204: { description: 'Removed, or there was none.' },
    400: invalidRequest,
    403: managersOnly,
    503: notConfigured,
  },
});
