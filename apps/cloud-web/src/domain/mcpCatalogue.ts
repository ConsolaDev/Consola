import type { McpAuth, McpDraft } from './mcpConnections';
import { suggestMcpName } from './mcpConnections';

/*
 * A short list of well-known services' MCP servers (CON-270), as data: each service's name, its
 * address, how it is signed in to and one line of what it is for. It is the page's own list, and
 * has nothing to do with the API's public plugin catalog, which holds plugins synced from GitHub
 * (CON-268). The Add dialog offers them as a start;
 * nothing about them is special beyond this: the API asks each server how it is signed in to, as
 * for any address. Each address and way in was read on the vendor's own documentation, and in its
 * servers' public metadata, on 2026-12-02 (Linear, "Cloud · Plan: MCP connections by signing in
 * (step 6)", "As built").
 */

export type McpCatalogueEntry = {
  id: string;
  name: string;
  /**
   * The server's address. `{region}` in it is the account's region, which the person picks from
   * `regions`.
   */
  url: string;
  /** The ways it takes, the one it suggests first. */
  auth: readonly McpAuth[];
  /** One line of what it is for, and who may sign in. */
  line: string;
  /** The regions an address with `{region}` takes, the first the default. */
  regions?: readonly string[];
};

export const MCP_CATALOGUE: readonly McpCatalogueEntry[] = [
  {
    id: 'atlassian',
    name: 'Atlassian',
    url: 'https://mcp.atlassian.com/v2/mcp',
    auth: ['oauth', 'api_key'],
    line: 'Jira, Confluence and Compass. Sign in, once your Atlassian admin allows Consola’s domain; an API token only where they turned tokens on.',
  },
  {
    id: 'notion',
    name: 'Notion',
    url: 'https://mcp.notion.com/mcp',
    auth: ['oauth', 'api_key'],
    line: 'Pages and databases. Sign in as a workspace member; Business and Enterprise plans can use an MCP token instead.',
  },
  {
    id: 'miro',
    name: 'Miro',
    url: 'https://mcp.miro.com/',
    auth: ['oauth'],
    line: 'Boards. Sign in; an Enterprise admin may have to turn MCP on first.',
  },
  {
    id: 'coralogix',
    name: 'Coralogix',
    url: 'https://api.{region}.coralogix.com/mgmt/api/v1/mcp',
    auth: ['oauth', 'api_key'],
    line: 'Logs, metrics and alerts, for one team. Sign in, or use a team or personal API key.',
    regions: ['eu1', 'eu2', 'us1', 'us2', 'us3', 'ap1', 'ap2', 'ap3'],
  },
];

/** An entry's address in a region, or as it is for one with none. */
export function catalogueAddress(entry: McpCatalogueEntry, region?: string): string {
  if (entry.regions === undefined) return entry.url;
  const chosen = region !== undefined && entry.regions.includes(region) ? region : entry.regions[0];
  return entry.url.replace('{region}', chosen ?? '');
}

/**
 * The form started from an entry: its name, the name files use, its address and its first way in,
 * over what was typed. Owner and grants stay as they were.
 */
export function draftFromCatalogue(
  draft: McpDraft,
  entry: McpCatalogueEntry,
  region?: string,
): McpDraft {
  const auth = entry.auth[0] ?? 'api_key';
  return {
    ...draft,
    displayName: entry.name,
    name: suggestMcpName(entry.name),
    url: catalogueAddress(entry, region),
    auth,
    apiKey: '',
    header: '',
    scheme: 'bearer',
  };
}
