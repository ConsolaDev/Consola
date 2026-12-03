import type { AgentServer, TeamAgent } from '@consola/factory-spec';
import { MCP_SERVER_NAME_PATTERN } from '@consola/factory-spec';
import { isOwnServerName } from '@consola/runner-protocol';
import { serviceAccountProblems } from './mcpServiceAccount.js';
import type { ServiceAccountSettings } from './mcpServiceAccount.js';
import type { OAuthSettings } from './mcpSignIn.js';

/** The `provider` an MCP connection's sealed key and rows carry. */
export const MCP_PROVIDER = 'mcp';

export type ConnectionAccess = 'read' | 'write';
/**
 * How a connection was last found. `needs_reconnect` stops its use: no run gets its credential
 * until someone signs in to it again, or enters its key again (or a person's Check finds the one
 * it has works after all).
 */
export type ConnectionHealth = 'unchecked' | 'ok' | 'unreachable' | 'refused' | 'needs_reconnect';

/**
 * Why a connection is as it was found, when the page says more than its health. It needs
 * reconnecting since who it acted as left (`person_left`), or since its service account's
 * credentials, or the token they gave, were refused (`credentials_refused`). It is unreachable
 * since its token address did not answer (`token_unreachable`), and not its server.
 */
export const RECONNECT_REASONS = [
  'person_left',
  'credentials_refused',
  'token_unreachable',
] as const;
export type ReconnectReason = (typeof RECONNECT_REASONS)[number];

/** The reason `reason` gives for `health`: one of another health says nothing of it. */
export function reasonFor(
  health: ConnectionHealth,
  reason: ReconnectReason | null,
): ReconnectReason | null {
  const of = reason === 'token_unreachable' ? 'unreachable' : 'needs_reconnect';
  return health === of ? reason : null;
}

export type McpTool = {
  name: string;
  title?: string;
  description?: string;
  inputSchema: unknown;
  readOnly: boolean;
};

/**
 * How a connection proves who it is to its server: an API key an admin pasted (`api_key`), which
 * acts as whoever it belongs to; the tokens of an admin's own sign-in at the service (`oauth`,
 * CON-270), which act as that person; or a service account's client id and secret, exchanged for a
 * token (`client_credentials`).
 */
export const MCP_AUTH_KINDS = ['api_key', 'oauth', 'client_credentials'] as const;
export type McpAuthKind = (typeof MCP_AUTH_KINDS)[number];

/**
 * How a connection reaches its server. `header` is lowercase. One that signs in, or acts as a
 * service account, sends its access token as `Authorization: Bearer`. A sign-in is kept in `oauth`
 * (null before the first finishes, and after the address changed), a service account in
 * `serviceAccount` (null after the address changed); each is null for any other kind.
 */
export type McpSettings = {
  url: string;
  header: string;
  scheme: 'bearer' | 'raw';
  auth: McpAuthKind;
  oauth: OAuthSettings | null;
  serviceAccount: ServiceAccountSettings | null;
};

export type McpDraft = {
  name: string;
  displayName: string;
  url: string;
  header?: string;
  scheme?: 'bearer' | 'raw';
  /** `api_key` unless said: a connection that signs in, or acts as a service account, takes none. */
  auth?: McpAuthKind;
  apiKey: string;
  /** A service account's credentials, for `client_credentials` alone. */
  clientId?: string | undefined;
  clientSecret?: string | undefined;
  scope?: string | undefined;
};

export type DraftProblem = {
  field:
    | 'name'
    | 'displayName'
    | 'url'
    | 'header'
    | 'apiKey'
    | 'clientId'
    | 'clientSecret'
    | 'scope';
  message: string;
};

export type ToolList = {
  tools: McpTool[];
  toolsHash: string;
  readAt: string;
  liveHash: string | null;
};

export type StoredConnection = {
  workspaceId: string;
  connectionId: string;
  /** The factory that owns it, or null for a workspace connection. */
  factoryId: string | null;
  name: string;
  displayName: string;
  settings: McpSettings;
  health: ConnectionHealth;
  /** Why it is as its health says (`reasonFor`), or null: nothing more to say. */
  reconnectReason: ReconnectReason | null;
  /**
   * Counts the times a person replaced what it acts with, or its address: what began before the
   * last of them (a sign-in, a check of other credentials) changes nothing.
   */
  credentialVersion: number;
  connectedBy: string;
  connectedAt: string;
};

export type Grant = {
  connectionId: string;
  factoryId: string;
  access: ConnectionAccess;
  grantedBy: string;
  grantedAt: string;
};

export type AvailableConnection = {
  connectionId: string;
  name: string;
  ownedByFactory: boolean;
  access: ConnectionAccess;
  tools: ToolList | null;
  /** It needs reconnecting (`needs_reconnect`), so no run may use it until it is. */
  needsReconnect: boolean;
};

/**
 * A server an agent names, as resolved for a run: its connection and the tools it may call.
 * `bare` when the file named the server with no tools (its read-only tools, then): a bare name
 * never gives a tool that writes, so a later Check that marks one writing takes it away.
 */
export type ResolvedServer = { name: string; connectionId: string; tools: string[]; bare: boolean };

export type ServerProblemCode =
  | 'not_connected'
  | 'needs_reconnect'
  | 'tools_unread'
  | 'unknown_tool'
  | 'write_needs_grant'
  | 'no_read_only_tools';

export type ServerProblem = { server: string | null; code: ServerProblemCode; message: string };

const MAX_URL_CHARS = 2048;
const MAX_KEY_CHARS = 4096;
const MAX_DISPLAY_NAME_CHARS = 100;
const HEADER_PATTERN = /^[a-z0-9-]{1,64}$/;
const IPV4_PATTERN = /^\d{1,3}(\.\d{1,3}){3}$/;
const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost']);
/**
 * The headers the relay sets itself on what it sends (`apps/relay`'s `isCredentialHeaders`
 * refuses the same names): a credential named so would never reach the server.
 */
const OWN_HEADERS = new Set([
  'host',
  'content-length',
  'content-type',
  'accept',
  'cookie',
  'connection',
  'transfer-encoding',
  'mcp-session-id',
  'mcp-protocol-version',
  'last-event-id',
]);
/**
 * What a key may hold: what the relay sends in a header's value (visible ASCII, space and tab).
 * A key pasted with a no-break or zero-width space, or any other character, would fail every
 * check as the relay being down.
 */
const KEY_CHARACTERS = /^[\t\x20-\x7e]*$/;
const KEY_CHARACTER_WORDS =
  'A key holds letters, digits, symbols and spaces only: remove the character you pasted with it.';

const NAME_WORDS = 'Use lowercase letters, digits and dashes, starting with a letter, e.g. slack.';
const TOKEN_KEY_WORDS: Record<'oauth' | 'client_credentials', string> = {
  oauth: 'A connection that signs in takes no API key: leave it out.',
  client_credentials: 'A connection with a client ID and secret takes no API key: leave it out.',
};
const TOKEN_HEADER_WORDS: Record<'oauth' | 'client_credentials', string> = {
  oauth:
    'A connection that signs in sends its token as `Authorization: Bearer`: leave the header out.',
  client_credentials:
    'A connection with a client ID and secret sends its token as `Authorization: Bearer`: leave the header out.',
};
const SIGNS_IN_CLIENT_WORDS = 'A connection that signs in takes no client ID: leave it out.';
const KEYED_CLIENT_WORDS = 'A connection with an API key takes no client ID: leave it out.';
const ownNameWords = (name: string) =>
  `\`${name}\` is Consola's own tools; name this server something else.`;

/** What is wrong with a server's address, in words, or null: the rule a draft's `url` is held to. */
export const mcpUrlProblem = (url: string, policy: { loopback: boolean }): string | null =>
  urlProblem(url, policy.loopback);

function urlProblem(url: string, loopback: boolean): string | null {
  if (url.length > MAX_URL_CHARS) return `Use an address of at most ${MAX_URL_CHARS} characters.`;
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return 'Enter the server’s address, like `https://mcp.example.com/mcp`.';
  }
  if (parsed.username !== '' || parsed.password !== '') {
    return 'Leave the user and password out of the address; the key goes in its own field.';
  }
  const host = parsed.hostname;
  const isLoopback = LOOPBACK_HOSTS.has(host);
  if (parsed.protocol === 'http:') {
    if (!(loopback && isLoopback)) return 'Use an `https` address.';
    return null;
  }
  if (parsed.protocol !== 'https:') return 'Use an `https` address.';
  if (host.startsWith('[') || IPV4_PATTERN.test(host)) {
    if (!(loopback && isLoopback)) return 'Use the server’s host name, not an IP address.';
  }
  if (isLoopback && !loopback) return 'Use the server’s public host name.';
  return null;
}

function headerProblem(header: string): string | null {
  const lower = header.toLowerCase();
  if (!HEADER_PATTERN.test(lower)) {
    return 'Use letters, digits and dashes only, at most 64 characters.';
  }
  if (OWN_HEADERS.has(lower) || lower.startsWith('proxy-')) {
    return `Consola sets \`${lower}\` itself: name another header.`;
  }
  return null;
}

/** What is wrong with a draft connection, one entry per field at most. */
export function mcpDraftProblems(draft: McpDraft, policy: { loopback: boolean }): DraftProblem[] {
  const problems: DraftProblem[] = [];
  if (!MCP_SERVER_NAME_PATTERN.test(draft.name)) {
    problems.push({ field: 'name', message: NAME_WORDS });
  } else if (isOwnServerName(draft.name)) {
    problems.push({ field: 'name', message: ownNameWords(draft.name) });
  }
  const display = draft.displayName.trim();
  if (display === '') {
    problems.push({ field: 'displayName', message: 'Give the connection a name.' });
  } else if (display.length > MAX_DISPLAY_NAME_CHARS) {
    problems.push({
      field: 'displayName',
      message: `Use a name of at most ${MAX_DISPLAY_NAME_CHARS} characters.`,
    });
  }
  const url = urlProblem(draft.url, policy.loopback);
  if (url !== null) problems.push({ field: 'url', message: url });
  if (draft.auth === 'oauth' || draft.auth === 'client_credentials') {
    // Its token goes as `Authorization: Bearer`, so it takes no key and no other header.
    if (
      (draft.header !== undefined && draft.header.toLowerCase() !== 'authorization') ||
      (draft.scheme !== undefined && draft.scheme !== 'bearer')
    ) {
      problems.push({ field: 'header', message: TOKEN_HEADER_WORDS[draft.auth] });
    }
    if (draft.apiKey !== '') {
      problems.push({ field: 'apiKey', message: TOKEN_KEY_WORDS[draft.auth] });
    }
    const { clientId = '', clientSecret = '', scope = '' } = draft;
    if (draft.auth === 'client_credentials') {
      problems.push(...serviceAccountProblems({ clientId, clientSecret, scope }));
    } else if (clientId !== '' || clientSecret !== '' || scope !== '') {
      problems.push({ field: 'clientId', message: SIGNS_IN_CLIENT_WORDS });
    }
    return problems;
  }
  if ([draft.clientId, draft.clientSecret, draft.scope].some((each) => (each ?? '') !== '')) {
    problems.push({ field: 'clientId', message: KEYED_CLIENT_WORDS });
  }
  if (draft.header !== undefined) {
    const header = headerProblem(draft.header);
    if (header !== null) problems.push({ field: 'header', message: header });
  }
  if (draft.apiKey === '') problems.push({ field: 'apiKey', message: 'Enter the API key.' });
  else if (/[\r\n]/.test(draft.apiKey)) {
    problems.push({ field: 'apiKey', message: 'A key is one line: remove the line break.' });
  } else if (!KEY_CHARACTERS.test(draft.apiKey)) {
    problems.push({ field: 'apiKey', message: KEY_CHARACTER_WORDS });
  } else if (draft.apiKey.length > MAX_KEY_CHARS) {
    problems.push({
      field: 'apiKey',
      message: `Use a key of at most ${MAX_KEY_CHARS} characters.`,
    });
  }
  return problems;
}

/** How a connection whose token goes as `Authorization: Bearer` reaches its server, holding none. */
const tokenSettings = (url: string, auth: McpAuthKind): McpSettings => ({
  url,
  header: 'authorization',
  scheme: 'bearer',
  auth,
  oauth: null,
  serviceAccount: null,
});

/**
 * A draft's settings: a sign-in is added once it finishes, and a service account once the server's
 * token address is known.
 */
export function settingsOf(draft: McpDraft): McpSettings {
  if (draft.auth === 'oauth' || draft.auth === 'client_credentials') {
    return tokenSettings(draft.url, draft.auth);
  }
  return {
    url: draft.url,
    header: (draft.header ?? 'authorization').toLowerCase(),
    scheme: draft.scheme ?? 'bearer',
    auth: 'api_key',
    oauth: null,
    serviceAccount: null,
  };
}

/** The settings of a connection at `url` that signs in as `oauth` says. */
export const signedInSettings = (url: string, oauth: OAuthSettings): McpSettings => ({
  ...tokenSettings(url, 'oauth'),
  oauth,
});

/** The settings of a connection at `url` that acts as `serviceAccount`. */
export const serviceAccountSettings = (
  url: string,
  serviceAccount: ServiceAccountSettings,
): McpSettings => ({ ...tokenSettings(url, 'client_credentials'), serviceAccount });

export function credentialHeaders(settings: McpSettings, apiKey: string): Record<string, string> {
  return { [settings.header]: settings.scheme === 'bearer' ? `Bearer ${apiKey}` : apiKey };
}

/**
 * What a connection keeps sealed: an API key (`api_token`); a sign-in's access and refresh tokens
 * and, for a client the issuer registered, that client's secret; or a service account's client
 * secret, and the access token it last got with it.
 */
export type SecretPurpose = 'api_token' | 'access_token' | 'refresh_token' | 'client_secret';

/** What a sealed secret is bound to, so it opens only for its own workspace, connection and purpose. */
export function sealBinding(
  workspaceId: string,
  connectionId: string,
  purpose: SecretPurpose,
): string {
  return `${workspaceId}|${connectionId}|${purpose}`;
}

/**
 * What a pending sign-in's sealed secrets are bound to: its PKCE verifier and a registered
 * client's secret open only for that sign-in of that connection, never as a connection's own.
 */
export function signInBinding(
  workspaceId: string,
  connectionId: string,
  signInId: string,
  what: 'verifier' | 'client_secret',
): string {
  return `${workspaceId}|${connectionId}|sign_in:${signInId}:${what}`;
}

/**
 * The connections a factory may use: those with a grant to it that are a workspace connection or its
 * own. A factory's own connection always has a grant row for it, so access comes from grants alone.
 */
export function availableToFactory(
  factoryId: string,
  connections: readonly StoredConnection[],
  grants: readonly Grant[],
  lists: ReadonlyMap<string, ToolList>,
): AvailableConnection[] {
  const out: AvailableConnection[] = [];
  for (const connection of connections) {
    if (connection.factoryId !== null && connection.factoryId !== factoryId) continue;
    const grant = grants.find(
      (g) => g.connectionId === connection.connectionId && g.factoryId === factoryId,
    );
    if (grant === undefined) continue;
    out.push({
      connectionId: connection.connectionId,
      name: connection.name,
      ownedByFactory: connection.factoryId === factoryId,
      access: grant.access,
      tools: lists.get(connection.connectionId) ?? null,
      needsReconnect: connection.health === 'needs_reconnect',
    });
  }
  return out;
}

function problem(server: string | null, code: ServerProblemCode, message: string): ServerProblem {
  return { server, code, message };
}

/** Resolves each named server: the factory's own connection of that name first, then a granted workspace one. */
export function resolveAgentServers(
  servers: readonly AgentServer[],
  available: readonly AvailableConnection[],
): { resolved: ResolvedServer[]; problems: ServerProblem[] } {
  const resolved: ResolvedServer[] = [];
  const problems: ServerProblem[] = [];
  for (const server of servers) {
    const { name } = server;
    const connection =
      available.find((c) => c.name === name && c.ownedByFactory) ??
      available.find((c) => c.name === name);
    if (connection === undefined) {
      problems.push(
        problem(
          name,
          'not_connected',
          `\`${name}\` is not connected for this factory: connect it, or grant the workspace's, in Customize › MCPs.`,
        ),
      );
      continue;
    }
    if (connection.needsReconnect) {
      problems.push(
        problem(
          name,
          'needs_reconnect',
          `\`${name}\` needs reconnecting: an owner or admin reconnects it in Customize › MCPs.`,
        ),
      );
      continue;
    }
    if (connection.tools === null) {
      problems.push(
        problem(
          name,
          'tools_unread',
          `\`${name}\`'s tools have not been read yet: press Check on it in Customize › MCPs.`,
        ),
      );
      continue;
    }
    const listed = connection.tools.tools;
    if (server.tools === undefined) {
      const readOnly = listed.filter((t) => t.readOnly).map((t) => t.name);
      if (readOnly.length === 0) {
        problems.push(
          problem(
            name,
            'no_read_only_tools',
            `\`${name}\` has no read-only tools: name the tools this agent may use.`,
          ),
        );
      } else {
        resolved.push({ name, connectionId: connection.connectionId, tools: readOnly, bare: true });
      }
      continue;
    }
    let clean = true;
    for (const toolName of server.tools) {
      const found = listed.find((t) => t.name === toolName);
      if (found === undefined) {
        clean = false;
        problems.push(
          problem(
            name,
            'unknown_tool',
            `\`${name}\` does not list \`${toolName}\`. Check the connection if the server added it.`,
          ),
        );
      } else if (!found.readOnly && connection.access !== 'write') {
        clean = false;
        problems.push(
          problem(
            name,
            'write_needs_grant',
            `\`${toolName}\` changes things in \`${name}\`, and this factory may only read it: grant it Read and write, or remove the tool.`,
          ),
        );
      }
    }
    if (clean) {
      resolved.push({
        name,
        connectionId: connection.connectionId,
        tools: [...server.tools],
        bare: false,
      });
    }
  }
  return { resolved, problems };
}

/** Everything that keeps an agent's runs from starting for its servers. */
export function agentServerProblems(
  agent: TeamAgent,
  available: readonly AvailableConnection[],
): ServerProblem[] {
  const servers = agent.mcpServers ?? [];
  if (servers.length === 0) return [];
  return resolveAgentServers(servers, available).problems;
}
