import type { McpConnection, McpDraft } from './mcpConnections';
import { suggestMcpName } from './mcpConnections';
import { addressFit, addressTemplateOf, hostIsFixed } from './pluginAddress';
import { placeholdersIn, withDefaults } from './placeholders';
import { oneLine } from './plugins';
import type { McpPart, McpRow } from './plugins';

/**
 * A plugin's MCP servers and the workspace's own MCP connections (CON-268): which server is
 * connected already, which can be connected, and what the MCP dialog starts with for one. A plugin
 * only says where a server is and where its key goes. The key is always the person's to type.
 */

type Server = Pick<McpPart, 'name' | 'transport' | 'url' | 'headers' | 'connectable'>;

/**
 * Where a plugin's server stands: it has a connection (whose own health says whether it works now),
 * it can be connected, or why it cannot be.
 */
export type PluginServerState =
  | { kind: 'connected'; connection: McpConnection }
  | { kind: 'connectable' }
  /** It runs as a program, which the cloud does not start. */
  | { kind: 'stdio' }
  /** It speaks the older SSE, which Consola does not. */
  | { kind: 'sse' }
  /** The plugin does not say how to reach it. */
  | { kind: 'incomplete' }
  /** Its address is not `https`. */
  | { kind: 'address' };

export function pluginServerState(
  server: Server,
  connections: readonly McpConnection[] | null,
): PluginServerState {
  const connection = connectionOf(server, connections);
  if (connection !== null) return { kind: 'connected', connection };
  if (server.connectable || startsAsAddress(server)) return { kind: 'connectable' };
  return server.transport === 'http' ? { kind: 'address' } : { kind: server.transport };
}

/** An HTTP server whose address is one once its start is filled in (`${SERVER_URL}/mcp`). */
function startsAsAddress(server: Server): boolean {
  if (server.transport !== 'http' || server.url === undefined) return false;
  return /^(?:https:\/\/|\$\{)/i.test(withDefaults(server.url));
}

/** An address to compare by: as a browser reads it, with no slash at its end. */
function addressOf(url: string): string {
  try {
    return new URL(url).href.replace(/\/$/, '');
  } catch {
    return url.replace(/\/$/, '');
  }
}

/**
 * The connection that reaches a plugin's server already, by its address, or null. An address with
 * parts to fill in is found by its fixed pieces (`addressFit`, never an expression made of the
 * plugin's text). One whose host the person fills in fits any server at that path, so the
 * connection must carry the name the dialog gives it too; one whose host is the plugin's own is
 * found by its address alone, whichever plugin named it.
 */
export function connectionOf(
  server: Pick<McpPart, 'name' | 'url'>,
  connections: readonly McpConnection[] | null,
): McpConnection | null {
  if (server.url === undefined || connections === null) return null;
  const template = addressTemplateOf(server.url.replace(/\/$/, ''));
  if (template === null) return null;
  if (template.slots.length === 0) {
    const wanted = addressOf(withDefaults(server.url));
    return connections.find((connection) => addressOf(connection.url) === wanted) ?? null;
  }
  const name = suggestMcpName(server.name);
  return (
    connections.find(
      (connection) =>
        (hostIsFixed(template) || connection.name === name) &&
        addressFit(template, addressOf(connection.url)).kind === 'plugin',
    ) ?? null
  );
}

/**
 * The other plugins that name a server's very address, by their titles in order, each once: they
 * share one connection.
 */
export function sharedWith(row: McpRow, rows: readonly McpRow[]): string[] {
  if (row.url === undefined) return [];
  const address = addressOf(withDefaults(row.url));
  const others = rows.filter(
    (other) =>
      other.installId !== row.installId &&
      other.url !== undefined &&
      addressOf(withDefaults(other.url)) === address,
  );
  return [...new Set(others.map((other) => other.plugin))];
}

/** Where a server's key goes, as its plugin says it. */
export type ServerKey =
  /** In one header, with the name the plugin gives the key, if it gives one. */
  | {
      kind: 'header';
      header: string;
      scheme: McpDraft['scheme'];
      name: string;
      written: string | null;
    }
  /** In more than one header, and a connection sends one. */
  | { kind: 'many'; headers: string[] }
  /** The plugin names no header: the server may take a key, or ask for a browser sign-in. */
  | { kind: 'unsaid' };

/** A header's value that is one placeholder, alone or after `Bearer`. */
const PLAIN = /^(?<bearer>bearer\s+)?\$\{[^}]*\}$/i;

export function serverKey(server: Pick<McpPart, 'headers'>): ServerKey {
  const keys = Object.entries(server.headers).filter(
    ([, value]) => placeholdersIn(value).length > 0,
  );
  const [only, ...others] = keys;
  if (only === undefined) return { kind: 'unsaid' };
  if (others.length > 0) return { kind: 'many', headers: keys.map(([header]) => header) };
  const [header, value] = only;
  const plain = PLAIN.exec(value.trim());
  return {
    kind: 'header',
    header: header.toLowerCase(),
    scheme: plain?.groups?.bearer === undefined ? 'raw' : 'bearer',
    name: placeholdersIn(value)[0] ?? '',
    // A key written another way (`Token ${X}`) is typed whole, so the page shows how.
    written: plain === null ? value.trim() : null,
  };
}

/** What the MCP dialog starts with for a plugin's server. */
export type ServerStart = Pick<McpDraft, 'displayName' | 'name' | 'url' | 'header' | 'scheme'>;

/**
 * The MCP dialog's form for a plugin's server: its name, its address as written (a placeholder that
 * has a default filled in with it), and the header its key goes in when the plugin says one. The
 * API's default header is left blank, as the form has it. Never a key.
 */
export function serverStart(server: Pick<McpPart, 'name' | 'url' | 'headers'>): ServerStart {
  const key = serverKey(server);
  const bearer =
    key.kind !== 'header' || (key.header === 'authorization' && key.scheme === 'bearer');
  return {
    displayName: oneLine(server.name, 100),
    name: suggestMcpName(server.name),
    url: withDefaults(server.url ?? ''),
    header: bearer ? '' : key.header,
    scheme: bearer ? 'bearer' : key.scheme,
  };
}
