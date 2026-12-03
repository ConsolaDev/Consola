import type { McpConnection } from './mcpConnections';
import { brandOf, httpsHostOf } from './brands';
import type { Brand } from './brands';
import { entryState, matchesSearch, oneLine, placeOf, sortPlugins } from './plugins';
import type {
  AvailablePlugin,
  EntryState,
  McpPart,
  McpRow,
  PluginSource,
  PluginSummary,
  PluginsView,
  PreviewedPlugin,
} from './plugins';
import type { McpsRoute } from './mcpsRoute';
import { listed, plural } from './pluginMessages';
import { connectableServers, givenFiles } from './pluginGiven';
import { pluginServerState } from './pluginServers';

/**
 * Looking through plugins (CON-268): what Plugins lists as installed and as available, what its one
 * search keeps of both, and whose logo each wears.
 */

/** The plugins there are to install: each listed one that is not installed. */
export function notInstalled(available: readonly AvailablePlugin[]): AvailablePlugin[] {
  return available.filter((plugin) => plugin.installId === null);
}

type Named = { name: string; title: string };

/** Those a search matched by their names, then those it matched by anything else. */
function namedFirst<Item extends Named>(kept: readonly Item[], query: string): Item[] {
  if (query.trim() === '') return [...kept];
  const byName = (item: Item) => matchesSearch(query, [item.title, item.name]);
  return [...kept.filter(byName), ...kept.filter((item) => !byName(item))];
}

/** What a search reads of a listed plugin. */
const textsOf = (plugin: AvailablePlugin) => [
  plugin.name,
  plugin.title,
  plugin.description,
  plugin.category,
  plugin.author,
  ...plugin.keywords,
];

/** Those that can be installed, or are, then those that can't be. */
const STATE_RANKS: Record<EntryState['kind'], number> = {
  installed: 0,
  offered: 0,
  unsupported: 1,
};

/**
 * The listed plugins a search keeps: those whose name it matched first, and of those, and of the
 * rest, what can be installed first, then what can't be; else in their own order.
 */
export function searchListed(
  plugins: readonly AvailablePlugin[],
  query: string,
): AvailablePlugin[] {
  const kept = plugins.filter((plugin) => matchesSearch(query, textsOf(plugin)));
  const rankOf = (plugin: AvailablePlugin) => STATE_RANKS[entryState(plugin).kind];
  return namedFirst(
    kept.sort((a, b) => rankOf(a) - rankOf(b)),
    query,
  );
}

/** The installed plugins a search keeps, by title, read with what their list says of them. */
export function searchInstalled(
  plugins: readonly PluginSummary[],
  available: readonly AvailablePlugin[],
  query: string,
): PluginSummary[] {
  const entries = new Map(available.map((entry) => [entry.installId, entry]));
  const kept = sortPlugins(plugins).filter((plugin) => {
    const entry = entries.get(plugin.installId);
    return matchesSearch(query, [
      plugin.name,
      plugin.title,
      plugin.description,
      ...(entry === undefined ? [] : textsOf(entry)),
    ]);
  });
  return namedFirst(kept, query);
}

/** A source to show the available plugins of, and how many of them are its. */
export type SourceFilter = { sourceId: string; title: string; count: number };

/** How long a source's name may be on its chip. */
const CHIP_MAX = 40;

/** The sources to choose between; none when there are not two. A link's plugins are not listed. */
export function sourceFilters(
  sources: readonly PluginSource[],
  plugins: readonly AvailablePlugin[],
): SourceFilter[] {
  const filters = sources
    .filter(({ kind }) => kind !== 'link')
    .map((source) => ({
      sourceId: source.sourceId,
      title: sourceName(source, CHIP_MAX),
      count: plugins.filter((plugin) => plugin.sourceId === source.sourceId).length,
    }))
    .filter(({ count }) => count > 0);
  return filters.length > 1 ? filters : [];
}

/** What a source is called: a list by its title, and a repository of someone's by its name. */
export function sourceName(
  source: Pick<PluginSource, 'kind' | 'title' | 'repository'>,
  max?: number,
): string {
  const title = oneLine(source.title, max);
  return source.kind === 'list' || (source.kind === 'private' && title !== '')
    ? title
    : oneLine(source.repository, max);
}

/**
 * The sources whose standing is said over the plugins shown: the chosen one, or every list Consola
 * keeps while no one is chosen.
 */
export function sourcesShown(
  sources: readonly PluginSource[],
  chosen: string | null,
): PluginSource[] {
  return sources.filter(({ sourceId, kind }) =>
    chosen === null ? kind === 'list' : sourceId === chosen,
  );
}

/**
 * When several lists were last read: the oldest of those times, so nothing shown is older than it.
 * Null while one of them was never read.
 */
export function oldestSync(sources: ReadonlyArray<Pick<PluginSource, 'syncedAt'>>): string | null {
  let oldest: string | null = null;
  for (const { syncedAt } of sources) {
    if (syncedAt === null || Number.isNaN(Date.parse(syncedAt))) return null;
    if (oldest === null || Date.parse(syncedAt) < Date.parse(oldest)) oldest = syncedAt;
  }
  return oldest;
}

/** What a search found, for a screen reader; null while nothing is searched. */
export function foundWords(query: string, installed: number, available: number): string | null {
  if (query.trim() === '') return null;
  if (installed + available === 0) return 'No plugin matches.';
  return `${plural(installed, 'installed plugin')} and ${plural(available, 'available plugin')}.`;
}

// Logos.

/**
 * The hosts of a listed plugin's servers, or null where one of them has no certain host. The API names
 * only the certain ones, each once, so fewer hosts than servers may be a program, or two servers at
 * one host: the page can't tell the two apart.
 */
function certainHosts({
  counts,
  serverHosts,
}: Pick<AvailablePlugin, 'counts' | 'serverHosts'>): readonly string[] | null {
  return counts !== null && counts.mcpServers === serverHosts.length ? serverHosts : null;
}

/** Whose logo a listed plugin wears. */
export function brandOfListed(
  plugin: Pick<AvailablePlugin, 'name' | 'place' | 'counts' | 'serverHosts'>,
  source: Pick<PluginSource, 'sourceId' | 'kind' | 'repository'> | null,
): Brand | null {
  if (source === null) return null;
  return brandOf({
    source,
    name: plugin.name,
    repository: placeOf(plugin, source)?.repository ?? null,
    serverHosts: certainHosts(plugin),
  });
}

/** Whose logo an installed plugin wears. */
export function brandOfInstalled(
  plugin: Pick<PluginSummary, 'installId' | 'name' | 'sourceId' | 'repository'>,
  view: Pick<PluginsView, 'sources' | 'components'>,
): Brand | null {
  const hosts = view.components.mcpServers
    .filter((row) => row.installId === plugin.installId)
    .map((row) => httpsHostOf(row.url));
  const certain = hosts.filter((host) => host !== null);
  return brandOf({
    source: view.sources.find(({ sourceId }) => sourceId === plugin.sourceId) ?? null,
    name: plugin.name,
    repository: plugin.repository,
    serverHosts: certain.length === hosts.length ? certain : null,
  });
}

// How an installed plugin stands, and what one gives.

/**
 * The MCP servers of an installed plugin that could be connected and are not, each name once, as the
 * plugin writes it: the name its address on the MCPs page carries.
 */
export function serversToConnect(
  installId: string,
  rows: readonly McpRow[],
  connections: readonly McpConnection[] | null,
): string[] {
  if (connections === null) return [];
  const open = rows.filter(
    (row) =>
      row.installId === installId && pluginServerState(row, connections).kind === 'connectable',
  );
  return [...new Set(open.map((row) => row.name))];
}

/** "Connect jira to use it", "Connect jira and notion to use them"; null when there is none. */
export function connectWords(servers: readonly string[]): string | null {
  if (servers.length === 0) return null;
  if (servers.length > 2) return `Connect ${servers.length} MCP servers to use them`;
  const names = servers.map((name) => oneLine(name, 40));
  return `Connect ${listed(names)} to use ${servers.length === 1 ? 'it' : 'them'}`;
}

/**
 * Where a plugin's server opens on the MCPs page: its connection once it has one, and else itself,
 * which leads to its connection as soon as there is one. Null for one that can't be connected, whose
 * row says why.
 */
export function mcpOfServer(
  installId: string,
  server: Pick<McpPart, 'name' | 'transport' | 'url' | 'headers' | 'connectable'>,
  connections: readonly McpConnection[] | null,
): { connected: boolean; route: McpsRoute } | null {
  const state = pluginServerState(server, connections);
  if (state.kind === 'connected') {
    const { connectionId } = state.connection;
    return { connected: true, route: { kind: 'connection', connectionId } };
  }
  if (state.kind !== 'connectable') return null;
  return { connected: false, route: { kind: 'plugin', installId, server: server.name } };
}

/**
 * Whether a plugin would give agents nothing: no file, and no MCP server that can be connected. Its
 * Install is then not the button to press first.
 */
export function givesNothing(plugin: Pick<PreviewedPlugin, 'carried' | 'mcpServers'>): boolean {
  const { carried } = plugin;
  const files = carried.refused === null ? givenFiles(carried).length : 0;
  return files + connectableServers(plugin).length === 0;
}
