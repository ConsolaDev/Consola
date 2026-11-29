import { MCP_SERVER_NAME_PATTERN } from '@consola/factory-spec';
import type { components } from './apiContract';
import type { Refusal } from './refusal';

/**
 * MCP connections as the web app sees them (CON-228): the remote servers an owner or admin
 * connects by address and API key, for the workspace or for one factory. The API is the authority
 * on every rule here and never answers a key. The page keeps its own copy of the draft's rules, to
 * say what is wrong before sending, and leaves the API to decide what it cannot know (whether a
 * loopback address is allowed on this server).
 */

export type McpConnection = components['schemas']['McpConnection'];
export type McpConnections = components['schemas']['McpConnections'];
export type FactoryMcpConnections = components['schemas']['FactoryMcpConnections'];
export type McpGrant = components['schemas']['McpGrant'];
export type McpOwner = components['schemas']['McpOwner'];

/** Whose a connection is: the whole workspace, or one factory. */
export type Owner = McpOwner;
export type McpHealth = McpConnection['health'];
export type McpAccess = McpGrant['access'];
export type McpScheme = McpConnection['scheme'];
export type McpTools = NonNullable<McpConnection['tools']>;

/** What the Add and Edit dialog holds. A blank `header` means the API's default. */
export type McpDraft = {
  name: string;
  displayName: string;
  url: string;
  header: string;
  scheme: McpScheme;
  apiKey: string;
  owner: Owner;
  grants: Array<{ factoryId: string; access: McpAccess }>;
};

/** What an edit may change. Anything left out, or a key left empty, stays as it is. */
export type McpChange = Partial<
  Pick<McpDraft, 'displayName' | 'url' | 'header' | 'scheme' | 'apiKey'>
>;

export type McpProblems = Partial<Record<keyof McpDraft | 'form', string>>;

/** Every way a call for connections comes to nothing but the caller's refusals. */
export type McpFailure =
  | Refusal
  | { kind: 'not-allowed' }
  | { kind: 'not-found' }
  | { kind: 'not-configured' }
  | { kind: 'relay-not-configured' }
  | { kind: 'relay-unavailable' }
  | { kind: 'name-taken' };

const MAX_URL_CHARS = 2048;
const MAX_KEY_CHARS = 4096;
const MAX_DISPLAY_NAME_CHARS = 100;
const HEADER_PATTERN = /^[a-z0-9-]{1,64}$/;
const IPV4_PATTERN = /^\d{1,3}(\.\d{1,3}){3}$/;
const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost']);
const OWN_HEADERS = new Set([
  'host',
  'content-length',
  'cookie',
  'connection',
  'transfer-encoding',
  'mcp-session-id',
  'mcp-protocol-version',
]);

function urlProblem(url: string): string | null {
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
  const loopback = LOOPBACK_HOSTS.has(host);
  if (parsed.protocol === 'http:') return loopback ? null : 'Use an `https` address.';
  if (parsed.protocol !== 'https:') return 'Use an `https` address.';
  if ((host.startsWith('[') || IPV4_PATTERN.test(host)) && !loopback) {
    return 'Use the server’s host name, not an IP address.';
  }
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

/**
 * What is wrong with a draft, by field, as the API's rules would say. A connection's name stays
 * once added, so an edit does not check it, and an edit's key may be empty: it keeps the key.
 */
export function checkMcpDraft(draft: McpDraft, editing: boolean): McpProblems {
  const problems: McpProblems = {};
  if (!editing) {
    if (!MCP_SERVER_NAME_PATTERN.test(draft.name)) {
      problems.name =
        'Use lowercase letters, digits and dashes, starting with a letter, e.g. slack.';
    } else if (draft.name === 'consola') {
      problems.name = '`consola` is Consola’s own tools; name this server something else.';
    }
  }
  const display = draft.displayName.trim();
  if (display === '') problems.displayName = 'Give the connection a name.';
  else if (display.length > MAX_DISPLAY_NAME_CHARS) {
    problems.displayName = `Use a name of at most ${MAX_DISPLAY_NAME_CHARS} characters.`;
  }
  const url = urlProblem(draft.url);
  if (url !== null) problems.url = url;
  if (draft.header.trim() !== '') {
    const header = headerProblem(draft.header.trim());
    if (header !== null) problems.header = header;
  }
  if (draft.apiKey === '') {
    if (!editing) problems.apiKey = 'Enter the API key.';
  } else if (/[\r\n]/.test(draft.apiKey)) {
    problems.apiKey = 'A key is one line: remove the line break.';
  } else if (draft.apiKey.length > MAX_KEY_CHARS) {
    problems.apiKey = `Use a key of at most ${MAX_KEY_CHARS} characters.`;
  }
  return problems;
}

/**
 * What an edit changes: the draft's fields that differ from the connection, and a key only when
 * one was typed. A blank header means the API's default, `authorization`. An empty change is
 * sent as nothing, so the page cannot make the API check the server again by accident.
 */
export function changesOf(connection: McpConnection, draft: McpDraft): McpChange {
  const change: McpChange = {};
  if (draft.displayName.trim() !== connection.displayName) {
    change.displayName = draft.displayName.trim();
  }
  if (draft.url !== connection.url) change.url = draft.url;
  const header = draft.header.trim().toLowerCase() || 'authorization';
  if (header !== connection.header) change.header = header;
  if (draft.scheme !== connection.scheme) change.scheme = draft.scheme;
  if (draft.apiKey !== '') change.apiKey = draft.apiKey;
  return change;
}
