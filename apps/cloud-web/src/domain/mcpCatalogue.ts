import type { ServiceMethod } from './mcpActAs';
import type { McpDraft } from './mcpConnections';
import { suggestMcpName } from './mcpConnections';

/*
 * A short list of well-known services' MCP servers (CON-270), as data: each service's name, its
 * address, how it is signed in to and one line of what it is for. It is the page's own list, and
 * has nothing to do with the API's public plugin catalog, which holds plugins synced from GitHub
 * (CON-268). The MCPs page lists those the workspace has not added, and the Add dialog offers them as a start;
 * nothing about them is special beyond this: the API asks each server how it is signed in to, as
 * for any address. Each address and way in was read on the vendor's own documentation, and in its
 * servers' public metadata, on 2026-12-02 (Linear, "Cloud · Plan: MCP connections by signing in
 * (step 6)", "As built"); what a service account is there, on the pages it links, on 2026-12-03.
 * Atlassian: a service account, by OAuth client credentials (recommended) or an API key. Notion: an
 * MCP token, made by a workspace owner; its pages do not say who it acts as. Miro: none described.
 * Coralogix: a team key, for automations, or a personal key, which acts as its owner.
 */

/** How to get what a service account needs at a service: its steps, and the service's own page. */
export type ServiceAccountGuide = { steps: readonly string[]; page: string };

/** What a service account is at a service, as its own pages say. */
export type ServiceAccountFacts = {
  /** The way the service recommends, or null when it says neither. */
  recommended: ServiceMethod | null;
  guides: Partial<Record<ServiceMethod, ServiceAccountGuide>>;
  /** What to know beforehand, or null. */
  note: string | null;
};

export type McpCatalogueEntry = {
  id: string;
  name: string;
  /**
   * The server's address. `{region}` in it is the account's region, which the person picks from
   * `regions`.
   */
  url: string;
  /** What it is for, in a few words. */
  what: string;
  /** Who may connect it, and how. */
  line: string;
  /** What to know before signing in as a person, or null. */
  signInNote: string | null;
  serviceAccount: ServiceAccountFacts;
  /** The regions an address with `{region}` takes, the first the default. */
  regions?: readonly string[];
};

export const MCP_CATALOGUE: readonly McpCatalogueEntry[] = [
  {
    id: 'atlassian',
    name: 'Atlassian',
    url: 'https://mcp.atlassian.com/v2/mcp',
    what: 'Jira, Confluence and Compass',
    line: 'Use a service account, or sign in once your Atlassian admin allows Consola’s domain.',
    signInNote: 'Your Atlassian admin has to allow Consola’s domain first.',
    serviceAccount: {
      recommended: 'client_credentials',
      guides: {
        client_credentials: {
          steps: [
            'In Atlassian Administration › Directory › Service accounts, create one with only the app roles it needs.',
            'Open it: Credentials › Create credentials › OAuth 2.0 › Client secret.',
            'Pick its Rovo MCP scopes, with `read:me` and `read:account`. The secret shows once.',
          ],
          page: 'https://support.atlassian.com/atlassian-ai-gateway/docs/authenticate-with-a-service-account/',
        },
        api_key: {
          steps: [
            'Ask an organisation admin to turn API tokens on for the Atlassian MCP server.',
            'In a service account, create an API key for its products, with `read:me` and `read:account`.',
          ],
          page: 'https://support.atlassian.com/atlassian-ai-gateway/docs/configure-authentication-via-api-token/',
        },
      },
      note: null,
    },
  },
  {
    id: 'notion',
    name: 'Notion',
    url: 'https://mcp.notion.com/mcp',
    what: 'Pages and databases',
    line: 'Sign in as a workspace member, or use an MCP token on a Business or Enterprise plan.',
    signInNote: null,
    serviceAccount: {
      recommended: null,
      guides: {
        api_key: {
          steps: [
            'As a workspace owner on a Business or Enterprise plan, open Notion’s Developer portal.',
            'Choose New MCP token, and copy it.',
          ],
          page: 'https://developers.notion.com/guides/mcp/get-started-with-mcp',
        },
      },
      note: null,
    },
  },
  {
    id: 'miro',
    name: 'Miro',
    url: 'https://mcp.miro.com/',
    what: 'Boards',
    line: 'Sign in; an Enterprise admin may have to turn MCP on first.',
    signInNote: 'An Enterprise admin may have to turn MCP on first.',
    serviceAccount: {
      recommended: null,
      guides: {},
      note: 'Miro’s pages describe only signing in, so a key may not work.',
    },
  },
  {
    id: 'coralogix',
    name: 'Coralogix',
    url: 'https://api.{region}.coralogix.com/mgmt/api/v1/mcp',
    what: 'Logs, metrics and alerts, for one team',
    line: 'Use a team key, which belongs to no one person, or sign in.',
    signInNote: null,
    serviceAccount: {
      recommended: 'api_key',
      guides: {
        api_key: {
          steps: [
            'On Coralogix’s API Keys page, choose + Key under Team keys. It belongs to no one person.',
            'Pick the role presets it needs, then Create.',
          ],
          page: 'https://coralogix.com/docs/user-guides/account-management/api-keys/api-keys/',
        },
      },
      note: null,
    },
    regions: ['eu1', 'eu2', 'us1', 'us2', 'us3', 'ap1', 'ap2', 'ap3'],
  },
];

/** An entry's address in a region, or as it is for one with none. */
export function catalogueAddress(entry: McpCatalogueEntry, region?: string): string {
  if (entry.regions === undefined) return entry.url;
  const chosen = region !== undefined && entry.regions.includes(region) ? region : entry.regions[0];
  return entry.url.replace('{region}', chosen ?? '');
}

/** Every address an entry has: one for each of its regions, or the one it is. */
export function catalogueAddresses(entry: McpCatalogueEntry): string[] {
  return (entry.regions ?? [undefined]).map((region) => catalogueAddress(entry, region));
}

/**
 * The form started from an entry: its name, the name files use and its address, over what was typed,
 * and no key of another server's. Owner and grants stay as they were.
 */
export function draftFromCatalogue(
  draft: McpDraft,
  entry: McpCatalogueEntry,
  region?: string,
): McpDraft {
  return {
    ...draft,
    displayName: entry.name,
    name: suggestMcpName(entry.name),
    url: catalogueAddress(entry, region),
    apiKey: '',
    header: '',
    scheme: 'bearer',
  };
}
