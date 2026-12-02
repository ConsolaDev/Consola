import { brandOfHost, httpsHostOf } from './brands';
import type { Brand } from './brands';
import { catalogueAddresses, MCP_CATALOGUE } from './mcpCatalogue';
import type { McpCatalogueEntry } from './mcpCatalogue';
import type { McpConnection } from './mcpConnections';
import { withDefaults } from './placeholders';
import { addressOf, connectionOf, pluginServerState } from './pluginServers';
import type { PluginServerState } from './pluginServers';
import { describe, matchesSearch, oneLine, sortRows } from './plugins';
import type { McpRow, PluginSummary } from './plugins';
import type { McpsRoute } from './mcpsRoute';

/**
 * What the MCPs page lists: the workspace's connections (Added), then the servers it could connect
 * (Available): those its plugins name, then the well-known ones. A server is in one list, once.
 */

/** A connection, with the plugins' rows that name its server and the service it is, if any. */
export type AddedMcp = {
  connection: McpConnection;
  rows: McpRow[];
  service: McpCatalogueEntry | null;
};

/** A server that is not added: one that plugins name, or a well-known service. */
export type AvailableMcp =
  | {
      kind: 'plugin';
      /** The row it is connected from. */
      row: McpRow;
      /** Every row that names this very server, `row` first. */
      rows: McpRow[];
      state: Exclude<PluginServerState, { kind: 'connected' }>;
      service: McpCatalogueEntry | null;
    }
  | { kind: 'service'; service: McpCatalogueEntry };

/** Whether a page may offer to connect it. */
export function isConnectable(mcp: AvailableMcp): boolean {
  return mcp.kind === 'service' || mcp.state.kind === 'connectable';
}

/** The well-known service at an address, or null. */
export function serviceOf(url: string | undefined): McpCatalogueEntry | null {
  if (url === undefined) return null;
  const wanted = addressOf(withDefaults(url));
  return (
    MCP_CATALOGUE.find((entry) =>
      catalogueAddresses(entry).some((address) => addressOf(address) === wanted),
    ) ?? null
  );
}

/** The connections, each with the plugins that name its server. */
export function addedMcps(
  connections: readonly McpConnection[],
  rows: readonly McpRow[],
): AddedMcp[] {
  const sorted = sortRows(rows);
  return connections.map((connection) => ({
    connection,
    rows: sorted.filter(
      (row) => connectionOf(row, connections)?.connectionId === connection.connectionId,
    ),
    service: serviceOf(connection.url),
  }));
}

/** What tells one server from another: its address, or the row alone where it has none. */
function serverKey(row: McpRow, at: number): string {
  return row.url === undefined ? `row ${at}` : addressOf(withDefaults(row.url));
}

/** The row a server is connected from: one that can be, then one whose address is whole. */
function bestFirst(rows: readonly McpRow[]): McpRow[] {
  const rank = (row: McpRow) =>
    (pluginServerState(row, null).kind === 'connectable' ? 0 : 2) +
    (row.url === undefined || row.url === withDefaults(row.url) ? 0 : 1);
  return [...rows].sort((a, b) => rank(a) - rank(b));
}

/**
 * The servers that are not added: those plugins name that can be connected, the well-known ones no
 * plugin names, then those that can't be. Plugins that name one address share one entry.
 */
export function availableMcps(
  connections: readonly McpConnection[],
  rows: readonly McpRow[],
): AvailableMcp[] {
  const servers = new Map<string, McpRow[]>();
  sortRows(rows).forEach((row, at) => {
    if (connectionOf(row, connections) !== null) return;
    const key = serverKey(row, at);
    servers.set(key, [...(servers.get(key) ?? []), row]);
  });
  const named: AvailableMcp[] = [];
  for (const held of servers.values()) {
    const ordered = bestFirst(held);
    const [row] = ordered;
    if (row === undefined) continue;
    const state = pluginServerState(row, null);
    if (state.kind === 'connected') continue;
    named.push({ kind: 'plugin', row, rows: ordered, state, service: serviceOf(row.url) });
  }
  const taken = new Set([
    ...connections.map((connection) => addressOf(connection.url)),
    ...servers.keys(),
  ]);
  const services = MCP_CATALOGUE.filter(
    (entry) => !catalogueAddresses(entry).some((address) => taken.has(addressOf(address))),
  ).map((service): AvailableMcp => ({ kind: 'service', service }));
  return [
    ...named.filter(isConnectable),
    ...services,
    ...named.filter((mcp) => !isConnectable(mcp)),
  ];
}

/** Where an MCP that is not added is in the address. */
export function routeOfAvailable(mcp: AvailableMcp): McpsRoute {
  return mcp.kind === 'service'
    ? { kind: 'service', serviceId: mcp.service.id }
    : { kind: 'plugin', installId: mcp.row.installId, server: mcp.row.name };
}

/** One MCP of either list. */
export type ShownMcp = { kind: 'added'; mcp: AddedMcp } | { kind: 'available'; mcp: AvailableMcp };

/** One name for an MCP, to key what shows it by. */
export function keyOfMcp(shown: ShownMcp): string {
  if (shown.kind === 'added') return `added ${shown.mcp.connection.connectionId}`;
  const { mcp } = shown;
  return mcp.kind === 'service'
    ? `service ${mcp.service.id}`
    : `plugin ${mcp.row.installId} ${mcp.row.name}`;
}

/**
 * The MCP an address names, in either list: a plugin's server or a service that has a connection
 * is its connection. Null when it names none of them.
 */
export function mcpAt(
  route: McpsRoute,
  added: readonly AddedMcp[],
  available: readonly AvailableMcp[],
): ShownMcp | null {
  const isRow = (row: McpRow) =>
    route.kind === 'plugin' && row.installId === route.installId && row.name === route.server;
  const held = added.find(({ connection, rows, service }) => {
    if (route.kind === 'connection') return connection.connectionId === route.connectionId;
    if (route.kind === 'service') return service?.id === route.serviceId;
    return rows.some(isRow);
  });
  if (held !== undefined) return { kind: 'added', mcp: held };
  const open = available.find((mcp) =>
    mcp.kind === 'service'
      ? route.kind === 'service' && mcp.service.id === route.serviceId
      : mcp.rows.some(isRow) || (route.kind === 'service' && mcp.service?.id === route.serviceId),
  );
  return open === undefined ? null : { kind: 'available', mcp: open };
}

/** The host an address names, or null for one whose host a person fills in, or that has none. */
export function hostOfMcp(url: string | undefined): string | null {
  if (url === undefined) return null;
  try {
    const { host } = new URL(withDefaults(url));
    return host === '' || /[${}%]/.test(host) ? null : host;
  } catch {
    return null;
  }
}

/**
 * Whose logo a server wears: the vendor whose https host its address names as it is written, never
 * a name or a plugin. A host with a part to fill in is no one's yet.
 */
export function brandOfMcp(url: string | undefined): Brand | null {
  const host = httpsHostOf(url);
  return host === null ? null : brandOfHost(host);
}

/** What a server is said to be, and by whom. */
export type McpAbout =
  | { by: 'consola'; text: string }
  | { by: 'plugin'; plugin: string; text: string };

/**
 * What a drawer says a server is: Consola's own words for a well-known service, which may stand
 * beside its vendor's logo, else the words of the plugin that names it (`rows`, the first), as that
 * plugin's. Null when no one says.
 */
export function aboutMcp(
  service: McpCatalogueEntry | null,
  rows: readonly McpRow[],
  plugins: ReadonlyArray<Pick<PluginSummary, 'installId' | 'description'>>,
): McpAbout | null {
  if (service !== null) return { by: 'consola', text: `${service.what}.` };
  const [row] = rows;
  const plugin = plugins.find(({ installId }) => installId === row?.installId);
  const text = plugin === undefined ? '' : describe(plugin.description);
  return row === undefined || text === ''
    ? null
    : { by: 'plugin', plugin: oneLine(row.plugin, 60), text };
}

/** The address a service's logo is told from: its first region's, when it has some. */
export function addressOfService(entry: McpCatalogueEntry): string {
  return catalogueAddresses(entry)[0] ?? entry.url;
}

/** The connections a search keeps, by what their rows and they are called. */
export function searchAdded(
  added: readonly AddedMcp[],
  query: string,
  nameOf: (factoryId: string) => string,
): AddedMcp[] {
  return added.filter(({ connection, rows, service }) =>
    matchesSearch(query, [
      connection.displayName,
      connection.name,
      connection.url,
      connection.owner.kind === 'factory' ? nameOf(connection.owner.factoryId) : undefined,
      service?.name,
      ...rows.map((row) => row.plugin),
    ]),
  );
}

/** The servers that are not added that a search keeps. */
export function searchAvailable(available: readonly AvailableMcp[], query: string): AvailableMcp[] {
  return available.filter((mcp) =>
    matchesSearch(
      query,
      mcp.kind === 'service'
        ? [mcp.service.name, mcp.service.what, mcp.service.url]
        : [
            mcp.row.name,
            mcp.row.url,
            mcp.service?.name,
            mcp.service?.what,
            ...mcp.rows.map((row) => row.plugin),
          ],
    ),
  );
}
