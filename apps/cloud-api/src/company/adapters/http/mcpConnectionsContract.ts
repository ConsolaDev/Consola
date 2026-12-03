import { createRoute, z } from '@hono/zod-openapi';
import { RECONNECT_REASONS } from '../../domain/mcpConnections.js';
import { CHECK_FAILURES, NO_CLIENT_CREDENTIALS_REASONS } from '../../domain/mcpServiceAccount.js';
import { WELL_KNOWN_KEYS } from '../../domain/mcpWellKnown.js';
import {
  MCP_CLIENT_METADATA_PATH,
  MCP_SIGN_IN_CALLBACK_PATH,
  MCP_SIGN_IN_RESULTS,
  NO_SIGN_IN_REASONS,
  REGISTRATION_REFUSALS,
  STARTS_PER_PERSON,
} from '../../domain/mcpSignIn.js';
import { callerFailures, changeFailures } from './caller.js';

/**
 * MCP connections' part of the API's contract (CON-226): the remote MCP servers an owner or admin
 * connects by address and API key, for the workspace or for one factory, the factories they are
 * granted to, and a factory's page of them. `mcpConnections.ts` implements these routes.
 *
 * Every route is behind `requireCaller`, so it spreads `callerFailures`, or `changeFailures` for
 * a change. Answers are strict objects, and none has a field for a key or a secret: `apiKey` and
 * `clientSecret` are accepted in bodies and never answered. Without `CONNECTION_SECRETS_KEY` a
 * connection cannot be added, changed or checked (503 `connections_not_configured`).
 *
 * A connection may sign in instead of holding a key (CON-270): whether a server offers it, a
 * sign-in's start, its callback and Consola's Client ID Metadata Document are declared here too.
 * The callback and the document take no session: a service's redirect and its fetch reach them.
 * No answer holds a token, a code, a verifier or a client secret.
 *
 * Or it may act as a service account (`client_credentials`): a client id and secret, exchanged for
 * a token at the address the server's own metadata names. Who a connection acts as is changed on
 * the same connection: to a key or a service account by its credentials' route, to a person by
 * signing in.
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

const relayFailures = (description: string) =>
  json(
    z.union([
      failure('relay_not_configured'),
      failure('relay_unavailable'),
      failure('connections_not_configured'),
    ]),
    `No relay is configured (\`relay_not_configured\`), the relay did not answer (\`relay_unavailable\`), or there is no \`CONNECTION_SECRETS_KEY\` (\`connections_not_configured\`). ${description}`,
  );

const noClientCredentials = z.strictObject({
  error: z.literal('no_client_credentials'),
  reason: z.enum(NO_CLIENT_CREDENTIALS_REASONS),
});

const otherSite = z.strictObject({
  error: z.literal('other_site'),
  serverHost: z.string().openapi({ description: 'The server’s host, which gets the token.' }),
  tokenHost: z.string().openapi({ description: 'The host the client secret goes to.' }),
});

const tooManyTries = json(
  failure('too_many_tries'),
  `The person tried ${STARTS_PER_PERSON} credentials in the last ten minutes: adding a service account’s, and changing what a connection acts with, counted together. Nothing was asked or changed.`,
);

/** The version a change saw: never left out, so no change undoes another unseen. */
const credentialVersion = z.number().int().min(0).openapi({
  description:
    'The connection’s `credentialVersion`, as the person was shown it. Another one now means someone changed what it acts with, or its address, meanwhile: `connection_changed`, and nothing is asked, sent or saved.',
});

/** Only ever `true`, and only where the two hosts are two sites. */
const acceptsOtherSite = z.literal(true).optional().openapi({
  description:
    'The person was shown that the host the client secret goes to and the server are two sites (`sameSite: false`), so the server may get a token for someone else’s service, and said yes. It means nothing where they are one site, and `saveAnyway` does not say it.',
});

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
const CLIENT_ID_MAX = 512;
const SCOPE_MAX = 1000;
const HOST_MAX = 300;
/** Generous: a body this long has no use, so it is refused before a use case reads it. */
const ID_MAX = 200;

const MCP_HEALTHS = ['unchecked', 'ok', 'unreachable', 'refused', 'needs_reconnect'] as const;
const MCP_ACCESS = ['read', 'write'] as const;
const MCP_SCHEMES = ['bearer', 'raw'] as const;
const MCP_AUTH = ['api_key', 'oauth', 'client_credentials'] as const;
const MCP_DRAFT_FIELDS = [
  'name',
  'displayName',
  'url',
  'header',
  'apiKey',
  'clientId',
  'clientSecret',
  'scope',
] as const;
const MCP_PROBLEM_CODES = [
  'not_connected',
  'needs_reconnect',
  'tools_unread',
  'unknown_tool',
  'write_needs_grant',
  'no_read_only_tools',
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
    auth: z.enum(MCP_AUTH).openapi({
      description:
        'How it proves who it is, and so who it acts as in the service: whoever an API key belongs to, which Consola does not know (`api_key`); the person who signed in (`oauth`, `actsAs`); or a service account, by its client ID and secret (`client_credentials`, `serviceAccount`).',
    }),
    actsAs: z.union([z.string(), z.null()]).openapi({
      description:
        'The id of the person whose sign-in it acts as, in the service, for every run of the agents granted it; null before anyone signed in, and for an API key or a service account, which act as no person Consola knows of.',
    }),
    serviceAccount: z
      .union([
        z.strictObject({
          clientId: z.string(),
          tokenHost: z.string().openapi({
            description:
              'The host its client secret is sent to, as it was shown when the credentials were saved. It never changes by itself.',
          }),
          scope: z.union([z.string(), z.null()]).openapi({
            description: 'The scopes it asks for, separated by a space, or null for none by name.',
          }),
        }),
        z.null(),
      ])
      .openapi({
        description:
          'The service account it acts as (`client_credentials`); null for any other, and for one whose address changed since its credentials were saved, until they are entered again.',
      }),
    credentialVersion: z.number().int().min(0).openapi({
      description:
        'Counts each change of what the connection acts with, or of its address. A change sends back the one the person was shown.',
    }),
    owner: McpOwner,
    health: z.enum(MCP_HEALTHS).openapi({
      description:
        'How it was last found. `needs_reconnect` stops its use: no run gets its credential until someone signs in to it again, enters its credentials again, or finds by Check that they work after all.',
    }),
    reconnectReason: z.union([z.enum(RECONNECT_REASONS), z.null()]).openapi({
      description:
        'Why it is as `health` says, when there is more to say. With `needs_reconnect`: the person it acted as left the workspace (`person_left`), or its service account’s client ID and secret, or the token they gave, were refused (`credentials_refused`). With `unreachable`: the address its token comes from did not answer, so its server was not asked (`token_unreachable`).',
    }),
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
    auth: z.enum(MCP_AUTH).default('api_key').openapi({
      description:
        '`api_key` (the default) keeps `apiKey`; `oauth` takes none, and is signed in to afterwards (`POST /api/mcp-connections/{connectionId}/sign-in`); `client_credentials` keeps `clientId` and `clientSecret`, with the token address of the server’s own metadata, which must be on `tokenHost`.',
    }),
    apiKey: z.string().max(KEY_MAX).default(''),
    clientId: z.string().max(CLIENT_ID_MAX).optional(),
    clientSecret: z.string().max(KEY_MAX).optional(),
    scope: z.string().max(SCOPE_MAX).optional().openapi({
      description: 'Scopes to ask for, separated by one space. Left out or empty, none by name.',
    }),
    tokenHost: z.string().max(HOST_MAX).optional().openapi({
      description:
        'For `client_credentials`: the host the client secret goes to, as `sign-in-options` answered it and the person was shown it.',
    }),
    acceptsOtherSite,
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
      '64 characters); `header` defaults to `authorization` and `scheme` to `bearer`. The key or ' +
      'the client secret is sealed before it is stored and never answered.',
  });

const McpConnectionChange = z
  .strictObject({
    credentialVersion,
    displayName: z
      .string()
      .max(DISPLAY_NAME_MAX * 2)
      .optional(),
    url: z.string().max(URL_MAX).optional(),
    header: z.string().max(HEADER_MAX).optional(),
    scheme: z.enum(MCP_SCHEMES).optional(),
    apiKey: z.string().max(KEY_MAX).optional().openapi({
      description:
        'A new key. Left out or empty, the key it has is kept, unless `url` is another address: a key is kept for the address it was given for, so another needs one.',
    }),
    shownUrl: z.string().max(URL_MAX).optional().openapi({
      description:
        'The address the connection had when the person opened the form. Where it holds a key, it is needed with a new `apiKey`, `header` or `scheme`, since each has a key sent: left out, the edit is refused (a problem on `apiKey`, or on `header` with no key). One that is no longer the connection’s is `address_changed`, and nothing is saved or asked.',
    }),
  })
  .openapi('McpConnectionChange', {
    description:
      'What to change. The `name` and the owner stay. Naming the address, header, scheme or a ' +
      'new key checks the connection again. One that signs in or acts as a service account takes ' +
      'no key, header or scheme here; another address forgets its sign-in or its credentials.',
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
    'with no relay, or one that does not answer, it stays `unchecked`. With `client_credentials`, ' +
    'the relay first asks the server afresh for its token address: one on another host than ' +
    '`tokenHost` is refused, nothing is sent there and nothing is saved. Only an owner or admin may.',
  request: body(McpConnectionDraft),
  responses: {
    ...changeFailures,
    201: json(McpConnection, 'The connection, added.'),
    400: invalidConnection,
    403: managersOnly,
    404: factoryNotFound,
    409: conflict(
      'The workspace, or the owning factory, has a connection of the name (`name_taken`). Or, for `client_credentials`, the server takes no client ID and secret (`no_client_credentials`, with why), or its token address is on another host than the one shown (`token_host_moved`): ask again and show the person. Or it is another site’s than the server’s and that was not accepted (`other_site`, with both hosts): ask the person, and send it again with `acceptsOtherSite`. Nothing was saved.',
      failure('name_taken'),
      failure('token_host_moved'),
      otherSite,
      noClientCredentials,
    ),
    415: unsupportedMediaType,
    429: tooManyTries,
    503: relayFailures(
      'The first two only for `client_credentials`, whose token address the relay asks for. Nothing was saved.',
    ),
  },
});

export const patchMcpConnection = createRoute({
  method: 'patch',
  path: '/api/mcp-connections/{connectionId}',
  summary: 'Change an MCP connection',
  description:
    'Changes the name shown, the address, the header, the scheme or the key. An edit that names ' +
    'the address, header, scheme or a new key is checked again. Another address for a connection ' +
    'with a key needs the key again, or is refused (a problem on `apiKey`) before anything is ' +
    'saved or asked. Only an owner or admin may.',
  request: { params: connectionParams, ...body(McpConnectionChange) },
  responses: {
    ...changeFailures,
    200: json(McpConnection, 'The connection, changed.'),
    400: invalidConnection,
    403: managersOnly,
    404: connectionNotFound,
    409: conflict(
      'Nothing was changed: read it again. Its address is not `shownUrl`, so it was not the one shown (`address_changed`), or someone changed its credentials or its address since it was shown, or as this was saved (`connection_changed`).',
      failure('address_changed'),
      failure('connection_changed'),
    ),
    415: unsupportedMediaType,
    503: notConfigured,
  },
});

const McpKeyCredentials = z
  .strictObject({
    auth: z.literal('api_key'),
    credentialVersion,
    url: z.string().max(URL_MAX).openapi({
      description: 'The connection’s address, as the person was shown it.',
    }),
    apiKey: z.string().max(KEY_MAX),
    header: z.string().max(HEADER_MAX).optional(),
    scheme: z.enum(MCP_SCHEMES).optional(),
    saveAnyway: z.boolean().optional(),
  })
  .openapi('McpKeyCredentials', {
    description:
      'An API key to act with: as whoever it belongs to. `header` defaults to `authorization` and `scheme` to `bearer`.',
  });

const McpServiceAccountCredentials = z
  .strictObject({
    auth: z.literal('client_credentials'),
    credentialVersion,
    url: z.string().max(URL_MAX).openapi({
      description: 'The connection’s address, as the person was shown it.',
    }),
    tokenHost: z.string().max(HOST_MAX).openapi({
      description: 'The host the client secret goes to, as `sign-in-options` answered it.',
    }),
    clientId: z.string().max(CLIENT_ID_MAX),
    clientSecret: z.string().max(KEY_MAX),
    scope: z.string().max(SCOPE_MAX).optional(),
    acceptsOtherSite,
    saveAnyway: z.boolean().optional(),
  })
  .openapi('McpServiceAccountCredentials', {
    description: 'A service account to act as: its client ID and secret.',
  });

const McpCredentials = z
  .discriminatedUnion('auth', [McpKeyCredentials, McpServiceAccountCredentials])
  .openapi('McpCredentials', {
    description:
      'What a connection acts with from now on. `saveAnyway` saves credentials the check could not use, as adding a connection does.',
  });

export const putMcpConnectionCredentials = createRoute({
  method: 'put',
  path: '/api/mcp-connections/{connectionId}/credentials',
  summary: 'Change who an MCP connection acts as: a key, or a service account',
  description:
    'Replaces what the connection acts with, whichever it held, on the same connection: its id, name, owner, grants and plugin stay. The new credentials are checked with the server first, and a failed check changes nothing and says why; `saveAnyway` saves them all the same. What they replace is forgotten at once, and a person’s sign-in revoked as far as the service answers; a service account’s token runs out by itself. Runs under way go on with the new credentials, within a minute. To act as a person instead, start a sign-in (`POST /api/mcp-connections/{connectionId}/sign-in`): the old credentials work until it finishes and the server takes it. Only an owner or admin may.',
  request: { params: connectionParams, ...body(McpCredentials) },
  responses: {
    ...changeFailures,
    200: json(McpConnection, 'The connection, with its new credentials and the tools they list.'),
    400: invalidConnection,
    403: managersOnly,
    404: connectionNotFound,
    409: conflict(
      'Nothing was changed. The check failed (`check_failed`, with why). Or the connection’s address is not the one shown (`address_changed`), or someone changed its credentials since it was shown, or while these were checked (`connection_changed`): read it again. Or the server takes no client ID and secret (`no_client_credentials`, with why), or its token address is on another host than the one shown (`token_host_moved`): ask again and show the person. Or it is another site’s than the server’s and that was not accepted (`other_site`, with both hosts): ask the person, and send it again with `acceptsOtherSite`.',
      z.strictObject({ error: z.literal('check_failed'), reason: z.enum(CHECK_FAILURES) }),
      failure('address_changed'),
      failure('connection_changed'),
      failure('token_host_moved'),
      otherSite,
      noClientCredentials,
    ),
    415: unsupportedMediaType,
    429: tooManyTries,
    503: relayFailures('Nothing changed. A key is saved with no relay only by `saveAnyway`.'),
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
    409: conflict(
      'The address its token comes from did not answer, so the server was not asked and nothing changed (`check_failed`, with `token_unreachable`, the reason changing its credentials gives).',
      z.strictObject({
        error: z.literal('check_failed'),
        reason: z.literal('token_unreachable'),
      }),
    ),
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

// Signing in (CON-270).

const McpClientCredentialsOption = z
  .union([
    z.strictObject({
      offered: z.literal(true),
      tokenHost: z.string().openapi({
        description:
          'The host the client secret goes to, from the server’s own metadata. Adding and changing credentials send it back.',
      }),
      sameSite: z.boolean().openapi({
        description:
          'Whether that host and the server’s are one site, as for a sign-in. Where they are not, saving needs `acceptsOtherSite`.',
      }),
    }),
    z.strictObject({
      offered: z.literal(false),
      reason: z.enum(NO_CLIENT_CREDENTIALS_REASONS).openapi({
        description:
          'Why not: the service it signs in with lists no client credentials (`not_offered`), it asks for no sign-in (`no_sign_in`), its metadata names another server (`resource_mismatch`) or another issuer (`issuer_mismatch`), metadata Consola cannot use (`unsupported`), an address that is not https or not public (`unsafe_address`), or it did not answer (`unreachable`).',
      }),
    }),
  ])
  .openapi('McpClientCredentialsOption', {
    description: 'Whether a server takes a service account’s client ID and secret.',
  });

const McpApiKeyOption = z
  .strictObject({
    header: z.string(),
    scheme: z.enum(MCP_SCHEMES),
    known: z
      .union([
        z.strictObject({
          key: z.enum(WELL_KNOWN_KEYS).openapi({
            description:
              'Whose the key is at this service: a service account’s (`service_account_key`), a token an owner makes for the MCP server (`mcp_token`), a team’s (`team_key`), or its documentation names a sign-in alone (`none_documented`).',
          }),
          link: z.string().openapi({ description: 'The vendor’s page that says so.' }),
          readOn: z.string().openapi({ description: 'The day that page was read.' }),
        }),
        z.null(),
      ])
      .openapi({
        description: 'What Consola knows of keys at this exact address, or null for nothing.',
      }),
  })
  .openapi('McpApiKeyOption', {
    description:
      'An API key can always be tried: no server says whether it takes one. The header and scheme are the service’s where they are known, and the usual ones otherwise.',
  });

/** The other two ways in, beside a sign-in. */
const otherWays = { clientCredentials: McpClientCredentialsOption, apiKey: McpApiKeyOption };

const McpSignInOptions = z
  .union([
    z.strictObject({
      ...otherWays,
      offered: z.literal(true),
      signInHost: z.string().openapi({
        description:
          'The host of the service’s sign-in page: whose account the server will use. A start sends it back.',
      }),
      sameSite: z.boolean().openapi({
        description:
          'Whether that host and the server’s are one site (one registrable domain, by the Public Suffix List). Two sites may be run by different people.',
      }),
    }),
    z.strictObject({
      ...otherWays,
      offered: z.literal(false),
      reason: z.enum(NO_SIGN_IN_REASONS).openapi({
        description:
          'Why not: it asks for no sign-in (`no_sign_in`), its metadata names another server (`resource_mismatch`) or another issuer (`issuer_mismatch`), no PKCE (`no_pkce`), metadata Consola cannot use (`unsupported`), an address that is not https or not public (`unsafe_address`), it did not answer (`unreachable`), no client Consola can be (`no_client`), or it takes only apps at a public https address, which this deployment has none of (`needs_public_address`).',
      }),
    }),
  ])
  .openapi('McpSignInOptions', {
    description:
      'The ways a server may be connected, as the relay read it: whether it offers a sign-in Consola can use (`offered`), whether it takes a service account’s client ID and secret, and what is known of its API keys.',
  });

export const postMcpSignInOptions = createRoute({
  method: 'post',
  path: '/api/mcp-connections/sign-in-options',
  summary: 'How an MCP server may be connected',
  description:
    'Has the relay ask the server at `url` how it is signed in to (its 401, its protected resource metadata, its authorization server’s), and says, for a person’s sign-in, a service account’s client ID and secret, and an API key, whether Consola can connect it that way. Only an owner or admin may: it has the relay connect to an address they type.',
  request: body(
    z
      .strictObject({ url: z.string().max(URL_MAX) })
      .openapi('McpSignInOptionsAsk', { description: 'The server’s address.' }),
  ),
  responses: {
    ...changeFailures,
    200: json(McpSignInOptions, 'Each way, and why not where it cannot be.'),
    400: json(
      z.union([
        z.strictObject({ error: z.literal('invalid_address'), message: z.string() }),
        failure('invalid_request'),
      ]),
      'The address is not one a connection could be saved with (`invalid_address`, in words). Or (`invalid_request`): ' +
        callerFailures[400].description,
    ),
    403: managersOnly,
    415: unsupportedMediaType,
    503: relayFailures('Nothing was asked.'),
  },
});

export const postMcpSignIn = createRoute({
  method: 'post',
  path: '/api/mcp-connections/{connectionId}/sign-in',
  summary: 'Sign in to an MCP connection',
  description:
    'Begins a sign-in to a connection, as the person asking, whatever it acts as now: what it holds works until the sign-in finishes and the server lists its tools to it, which then replaces it, unless its credentials were changed meanwhile. Its client is chosen (Consola’s Client ID Metadata Document, a client registered by hand, or one the service registers now), PKCE’s verifier is kept sealed, and a state is signed for this session. Answers the service’s sign-in page, where the browser goes; the service sends it back to `' +
    MCP_SIGN_IN_CALLBACK_PATH +
    '`. The body is what the person was shown before they said yes (the connection’s address, the sign-in page’s host and the connection’s `credentialVersion`); any of them different now is refused, so nobody signs in somewhere they were not told of, or over a change they did not see. Signing in again (Reconnect) replaces its sign-in once the new one finishes, and a sign-in the person began to it before is replaced. Only an owner or admin may.',
  request: {
    params: connectionParams,
    ...body(
      z
        .strictObject({
          url: z.string().max(URL_MAX).openapi({
            description: 'The connection’s address, as the person was shown it.',
          }),
          signInHost: z.string().max(URL_MAX).openapi({
            description: 'The sign-in page’s host, as `sign-in-options` answered it.',
          }),
          credentialVersion,
        })
        .openapi('McpSignInAsk', {
          description: 'What the person was shown: whose account which server will use.',
        }),
    ),
  },
  responses: {
    ...changeFailures,
    200: json(
      z
        .strictObject({
          url: z.string().openapi({ description: 'The service’s sign-in page, https.' }),
        })
        .openapi('McpSignInStart'),
      'Where the browser goes to sign in.',
    ),
    400: invalidRequest,
    403: managersOnly,
    404: connectionNotFound,
    409: conflict(
      'The connection’s address is not the one shown (`address_changed`), someone changed its credentials since it was shown (`connection_changed`: read it again), or the server now signs people in at another host than the one shown (`sign_in_moved`): ask again and show the person. Or the server offers no sign-in Consola can use (`no_sign_in`, with why), or refused to register Consola (`registration_refused`, with `redirect` when it will not send people back to this deployment’s address).',
      failure('address_changed'),
      failure('connection_changed'),
      failure('sign_in_moved'),
      z.strictObject({ error: z.literal('no_sign_in'), reason: z.enum(NO_SIGN_IN_REASONS) }),
      z.strictObject({
        error: z.literal('registration_refused'),
        reason: z.enum(REGISTRATION_REFUSALS),
      }),
    ),
    415: unsupportedMediaType,
    429: json(
      failure('too_many_sign_ins'),
      `The person began ${STARTS_PER_PERSON} sign-ins in the last ten minutes.`,
    ),
    503: relayFailures('Nothing changed.'),
  },
});

export const getMcpSignInCallback = createRoute({
  method: 'get',
  path: MCP_SIGN_IN_CALLBACK_PATH,
  summary: 'Where a service sends a person back after signing in',
  description:
    'The redirect URI of every MCP sign-in, reached by a browser redirect from the service with `code`, `state` and `iss`, or `error`. It never answers JSON. It reads the session itself: the state must be the app’s, and the sign-in it names this person’s and session’s own and unused; `iss` must name the issuer the sign-in began with; the person must still be an owner or admin; the connection must still be at the same address, with the credentials it had when the sign-in began. Then the relay exchanges the code. A connection that acts with something already keeps it, and the new tokens are given up, unless the server lists its tools to them: `server_refused` where it refused them, `server_unchecked` where they could not be tried. Otherwise the tokens are sealed and kept. It redirects to the web app’s MCPs page, at the connection it was for once the sign-in was found to be this person’s and session’s own, with how it ended in `?mcp=`: one of ' +
    `${MCP_SIGN_IN_RESULTS.map((result) => `\`${result}\``).join(', ')}.`,
  responses: {
    302: {
      description:
        'To `<PUBLIC_URL>/?mcp=<result>#/mcps`, or `#/mcps/<connectionId>`, and nowhere else.',
      headers: z.object({ location: z.string() }),
    },
  },
});

export const getMcpClientMetadata = createRoute({
  method: 'get',
  path: MCP_CLIENT_METADATA_PATH,
  summary: 'Consola’s OAuth Client ID Metadata Document',
  description:
    'What a service reads to know Consola as a client when its address is the client id (draft-ietf-oauth-client-id-metadata-document): its name, its address and its one redirect URI, a public client. Served only where `PUBLIC_URL` is https at a public host, since a service fetches it.',
  responses: {
    200: json(
      z
        .strictObject({
          client_id: z.string(),
          client_name: z.string(),
          client_uri: z.string(),
          redirect_uris: z.array(z.string()),
          grant_types: z.array(z.string()),
          response_types: z.array(z.string()),
          token_endpoint_auth_method: z.literal('none'),
        })
        .openapi('McpClientMetadata'),
      'The document.',
    ),
    404: json(
      failure('not_found'),
      'This deployment serves none: its `PUBLIC_URL` is not https at a public host.',
    ),
  },
});
