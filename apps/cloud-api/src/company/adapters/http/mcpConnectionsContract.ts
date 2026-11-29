import { createRoute, z } from '@hono/zod-openapi';
import { callerFailures, changeFailures } from './caller.js';

/**
 * MCP connections' part of the API's contract (CON-226): the remote MCP servers an owner or admin
 * connects by address and API key, for the workspace or for one factory, the factories they are
 * granted to, and a factory's page of them. `mcpConnections.ts` implements these routes.
 *
 * Every route is behind `requireCaller`, so it spreads `callerFailures`, or `changeFailures` for
 * a change. Answers are strict objects, and none has a field for a key: `apiKey` is accepted in
 * the bodies of `POST` and `PATCH` and never answered. Without `CONNECTION_SECRETS_KEY` a
 * connection cannot be added, changed or checked (503 `connections_not_configured`).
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
const SWITCHED = callerFailures[409].content['application/json'].schema.options;

/** A change's own 403, as one answer with those every change can get before it runs. */
const managersOnly = json(
  z.union([failure('not_allowed'), ...CHANGE_REFUSED]),
  'Only an owner or admin of the workspace may (`not_allowed`). Or: ' +
    changeFailures[403].description,
);

const conflict = <const Own extends readonly z.ZodType[]>(description: string, ...own: Own) =>
  json(z.union([...own, ...SWITCHED]), `${description} Or: ${callerFailures[409].description}`);

const factoryNotFound = json(
  failure('factory_not_found'),
  'The workspace has no factory with that id that the caller sees: none, or one of a team a member is not in.',
);

const connectionNotFound = json(
  failure('connection_not_found'),
  'The workspace has no connection with that id, whether or not another workspace does.',
);

const unsupportedMediaType = json(
  failure('unsupported_media_type'),
  'The body is not JSON (`Content-Type: application/json`).',
);

const notConfigured = json(
  failure('connections_not_configured'),
  'MCP connections are off on this server: it has no `CONNECTION_SECRETS_KEY` to seal an API key with.',
);

const time = () => z.string().openapi({ format: 'date-time' });

const ConnectionId = z.string().openapi({ param: { name: 'connectionId', in: 'path' } });
const connectionParams = z.object({ connectionId: ConnectionId });
const FactoryId = z.string().openapi({ param: { name: 'factoryId', in: 'path' } });

/** Bounds the domain checks (`mcpDraftProblems`), so a body over them is refused by its shape. */
const NAME_MAX = 64;
const DISPLAY_NAME_MAX = 100;
const URL_MAX = 2048;
const HEADER_MAX = 64;
const KEY_MAX = 4096;
/** Generous: a body this long has no use, so it is refused before a use case reads it. */
const ID_MAX = 200;

const MCP_HEALTHS = ['unchecked', 'ok', 'unreachable', 'refused', 'needs_reconnect'] as const;
const MCP_ACCESS = ['read', 'write'] as const;
const MCP_SCHEMES = ['bearer', 'raw'] as const;
const MCP_DRAFT_FIELDS = ['name', 'displayName', 'url', 'header', 'apiKey'] as const;
const MCP_PROBLEM_CODES = [
  'not_connected',
  'tools_unread',
  'unknown_tool',
  'write_needs_grant',
  'no_read_only_tools',
  'not_in_cloud_runs_yet',
] as const;

// What the routes answer.

export const McpGrant = z
  .strictObject({
    factoryId: z.string(),
    access: z.enum(MCP_ACCESS).openapi({
      description: '`read`: only the tools that read; `write`: every tool the server lists.',
    }),
  })
  .openapi('McpGrant', { description: 'A factory that may use a connection, and how.' });

const McpOwner = z
  .union([
    z.strictObject({ kind: z.literal('workspace') }),
    z.strictObject({ kind: z.literal('factory'), factoryId: z.string() }),
  ])
  .openapi('McpOwner', {
    description: 'Whom a connection belongs to: the whole workspace, or one factory.',
  });

export const McpConnection = z
  .strictObject({
    connectionId: z.string(),
    name: z.string().openapi({ description: 'The name agents’ files use for the server.' }),
    displayName: z.string(),
    url: z.string(),
    header: z.string().openapi({ description: 'The header the key travels in, lowercase.' }),
    scheme: z.enum(MCP_SCHEMES),
    owner: McpOwner,
    health: z.enum(MCP_HEALTHS),
    tools: z
      .union([
        z.strictObject({
          names: z.array(z.strictObject({ name: z.string(), readOnly: z.boolean() })),
          checkedAt: time(),
          changed: z.boolean().openapi({
            description: 'The relay has since seen the server list other tools than these.',
          }),
        }),
        z.null(),
      ])
      .openapi({ description: 'What the last check read, or null before any check read tools.' }),
    grants: z
      .array(McpGrant)
      .openapi({ description: 'The factories it is granted to that the caller sees.' }),
  })
  .openapi('McpConnection', {
    description: 'A connected MCP server. Never its key: no answer holds one.',
  });

export const McpConnections = z
  .strictObject({
    canManage: z.boolean().openapi({
      description:
        'Whether the person may add, change, grant, check and remove: an owner or admin.',
    }),
    relayConfigured: z.boolean().openapi({
      description: 'Whether a relay is configured on this server, so a connection can be checked.',
    }),
    connections: z.array(McpConnection),
  })
  .openapi('McpConnections', {
    description: 'The workspace’s connections as the caller sees them.',
  });

const McpFactoryConnection = z
  .strictObject({
    ...McpConnection.shape,
    access: z.enum(MCP_ACCESS),
    shadowed: z.boolean().openapi({
      description:
        'True for a workspace connection whose name the factory’s own connection also uses: agents use the own one, so this one is listed but not used.',
    }),
  })
  .openapi('McpFactoryConnection', {
    description:
      'A connection a factory may use, with the access its grant gives and whether the factory’s own connection of the same name shadows it.',
  });

const McpServerProblem = z
  .strictObject({
    server: z.union([z.string(), z.null()]),
    code: z.enum(MCP_PROBLEM_CODES),
    message: z.string(),
  })
  .openapi('McpServerProblem', { description: 'What keeps an agent from a server it names.' });

const McpAgentServers = z
  .strictObject({
    agent: z.string(),
    servers: z.array(
      z.strictObject({
        name: z.string(),
        connectionId: z.union([z.string(), z.null()]).openapi({
          description: 'The connection it resolves to, or null when it does not (see `problems`).',
        }),
        tools: z.array(z.string()),
      }),
    ),
    problems: z.array(McpServerProblem),
  })
  .openapi('McpAgentServers', {
    description:
      'An agent of the factory’s latest files, the servers it names and what stops them.',
  });

export const FactoryMcpConnections = z
  .strictObject({
    canManage: z.boolean(),
    connections: z.array(McpFactoryConnection),
    agents: z.array(McpAgentServers),
  })
  .openapi('FactoryMcpConnections', {
    description: 'The Connections section of a factory’s page.',
  });

// What the routes take.

const McpDraftFieldProblem = z
  .strictObject({ field: z.enum(MCP_DRAFT_FIELDS), message: z.string() })
  .openapi('McpDraftProblem', { description: 'What is wrong with one field of a connection.' });

const invalidConnection = json(
  z.union([
    z
      .strictObject({
        error: z.literal('invalid_connection'),
        problems: z.array(McpDraftFieldProblem),
      })
      .openapi('InvalidMcpConnection'),
    failure('invalid_request'),
  ]),
  'A field is not acceptable (`invalid_connection`, each named). Or (`invalid_request`): ' +
    callerFailures[400].description +
    ' Or the body is not what the route takes.',
);

const invalidRequest = json(
  failure('invalid_request'),
  'The body is not what the route takes. Or: ' + callerFailures[400].description,
);

const GrantChoice = z.strictObject({
  factoryId: z.string().min(1).max(ID_MAX),
  access: z.enum(MCP_ACCESS),
});

const McpConnectionDraft = z
  .strictObject({
    name: z.string().max(NAME_MAX),
    displayName: z.string().max(DISPLAY_NAME_MAX * 2),
    url: z.string().max(URL_MAX),
    header: z.string().max(HEADER_MAX).optional(),
    scheme: z.enum(MCP_SCHEMES).optional(),
    apiKey: z.string().max(KEY_MAX),
    owner: z
      .union([
        z.strictObject({ kind: z.literal('workspace') }),
        z.strictObject({ kind: z.literal('factory'), factoryId: z.string().min(1).max(ID_MAX) }),
      ])
      .default({ kind: 'workspace' }),
    grants: z.array(GrantChoice).max(200).default([]),
  })
  .openapi('McpConnectionDraft', {
    description:
      'A server to connect. `name` is what agents’ files call it (a lowercase name of at most ' +
      '64 characters); `header` defaults to `authorization` and `scheme` to `bearer`. The key is ' +
      'sealed before it is stored and never answered.',
  });

const McpConnectionChange = z
  .strictObject({
    displayName: z
      .string()
      .max(DISPLAY_NAME_MAX * 2)
      .optional(),
    url: z.string().max(URL_MAX).optional(),
    header: z.string().max(HEADER_MAX).optional(),
    scheme: z.enum(MCP_SCHEMES).optional(),
    apiKey: z.string().max(KEY_MAX).optional().openapi({
      description: 'A new key. Left out or empty, the key it has is kept.',
    }),
  })
  .openapi('McpConnectionChange', {
    description:
      'What to change. The `name` and the owner stay. Naming the address, header, scheme or a ' +
      'new key checks the connection again.',
  });

const McpGrantsChange = z
  .strictObject({ grants: z.array(GrantChoice).max(200) })
  .openapi('McpGrantsChange', {
    description:
      'The factories that may use the connection, as a whole. A factory’s own connection keeps ' +
      'its one grant, for its factory.',
  });

export const listMcpConnections = createRoute({
  method: 'get',
  path: '/api/mcp-connections',
  summary: 'The workspace’s MCP connections',
  description:
    'Every member sees what is connected: the workspace’s connections, and the connections of ' +
    'the factories they see, with only the grants to factories they see. No answer holds a key.',
  request: {},
  responses: {
    ...callerFailures,
    200: json(McpConnections, 'The connections.'),
  },
});

export const postMcpConnection = createRoute({
  method: 'post',
  path: '/api/mcp-connections',
  summary: 'Connect an MCP server',
  description:
    'Seals the key, saves the connection and its grants and, when a relay is configured, has it ' +
    'read the server’s tools. A server the relay cannot read is kept, its health saying why; ' +
    'with no relay, or one that does not answer, it stays `unchecked`. Only an owner or admin may.',
  request: body(McpConnectionDraft),
  responses: {
    ...changeFailures,
    201: json(McpConnection, 'The connection, added.'),
    400: invalidConnection,
    403: managersOnly,
    404: factoryNotFound,
    409: conflict(
      'The workspace, or the owning factory, has a connection of the name (`name_taken`).',
      failure('name_taken'),
    ),
    415: unsupportedMediaType,
    503: notConfigured,
  },
});

export const patchMcpConnection = createRoute({
  method: 'patch',
  path: '/api/mcp-connections/{connectionId}',
  summary: 'Change an MCP connection',
  description:
    'Changes the name shown, the address, the header, the scheme or the key. An edit that names ' +
    'the address, header, scheme or a new key is checked again. Only an owner or admin may.',
  request: { params: connectionParams, ...body(McpConnectionChange) },
  responses: {
    ...changeFailures,
    200: json(McpConnection, 'The connection, changed.'),
    400: invalidConnection,
    403: managersOnly,
    404: connectionNotFound,
    415: unsupportedMediaType,
    503: notConfigured,
  },
});

export const putMcpConnectionGrants = createRoute({
  method: 'put',
  path: '/api/mcp-connections/{connectionId}/grants',
  summary: 'Set which factories may use an MCP connection',
  description: 'Replaces the grants as a whole. Only an owner or admin may.',
  request: { params: connectionParams, ...body(McpGrantsChange) },
  responses: {
    ...changeFailures,
    200: json(McpConnection, 'The connection, with its grants now.'),
    400: invalidRequest,
    403: managersOnly,
    404: json(
      z.union([failure('connection_not_found'), failure('factory_not_found')]),
      'The workspace has no such connection (`connection_not_found`), or a factory named is not one the caller sees (`factory_not_found`).',
    ),
    415: unsupportedMediaType,
  },
});

export const postMcpConnectionCheck = createRoute({
  method: 'post',
  path: '/api/mcp-connections/{connectionId}/check',
  summary: 'Check an MCP connection',
  description:
    'Has the relay read the server’s tools again with the connection’s key, and saves what it ' +
    'read, or the health that says why it could not. Only an owner or admin may.',
  request: { params: connectionParams },
  responses: {
    ...changeFailures,
    200: json(McpConnection, 'The connection, as the check left it.'),
    403: managersOnly,
    404: connectionNotFound,
    503: json(
      z.union([
        failure('relay_not_configured'),
        failure('relay_unavailable'),
        failure('connections_not_configured'),
      ]),
      'No relay is configured (`relay_not_configured`), the relay did not answer and nothing ' +
        'changed (`relay_unavailable`), or there is no `CONNECTION_SECRETS_KEY` to open the key ' +
        'with (`connections_not_configured`).',
    ),
  },
});

export const deleteMcpConnection = createRoute({
  method: 'delete',
  path: '/api/mcp-connections/{connectionId}',
  summary: 'Remove an MCP connection',
  description: 'Forgets the connection, its key and its grants. Only an owner or admin may.',
  request: { params: connectionParams },
  responses: {
    ...changeFailures,
    204: { description: 'Removed.' },
    403: managersOnly,
    404: connectionNotFound,
  },
});

export const getFactoryMcpConnections = createRoute({
  method: 'get',
  path: '/api/factories/{factoryId}/mcp-connections',
  summary: 'A factory’s MCP connections',
  description:
    'The connections the factory may use (its own, and the workspace’s granted to it), and, for ' +
    'each agent of its latest files, the servers it names and what keeps it from them. Any ' +
    'member who sees the factory may read it.',
  request: { params: z.object({ factoryId: FactoryId }) },
  responses: {
    ...callerFailures,
    200: json(FactoryMcpConnections, 'The factory’s connections and agents.'),
    404: factoryNotFound,
  },
});
