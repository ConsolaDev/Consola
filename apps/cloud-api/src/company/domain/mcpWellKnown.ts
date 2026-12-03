/**
 * What Consola knows of a few well-known servers' own keys, by their exact address: whose the key a
 * person would paste is, the header it goes in, and the vendor's page that says so, with the day it
 * was read. Only what the page says is here. An address that is not listed takes the usual header,
 * and any server may be tried with a key: no server says whether it takes one.
 *
 * Token addresses for client credentials are not here: a server's own metadata names them.
 */

/**
 * Whose a well-known server's key is. `service_account_key`: a service account's key.
 * `mcp_token`: a token an owner makes for the MCP server, with no browser sign-in. `team_key`: a
 * team's key, tied to no person (the service has personal keys too). `none_documented`: the vendor
 * documents a sign-in alone.
 */
export const WELL_KNOWN_KEYS = [
  'service_account_key',
  'mcp_token',
  'team_key',
  'none_documented',
] as const;
export type WellKnownKey = (typeof WELL_KNOWN_KEYS)[number];

export type WellKnownServer = {
  key: WellKnownKey;
  header: string;
  scheme: 'bearer' | 'raw';
  /** The vendor's page that says so. */
  link: string;
  /** The day it was read. */
  readOn: string;
};

const CORALOGIX_REGIONS = ['eu1', 'eu2', 'us1', 'us2', 'us3', 'ap1', 'ap2', 'ap3'];

const bearer = (key: WellKnownKey, link: string): WellKnownServer => ({
  key,
  header: 'authorization',
  scheme: 'bearer',
  link,
  readOn: '2026-12-03',
});

const CORALOGIX = bearer('team_key', 'https://coralogix.com/docs/user-guides/mcp-server/setup/');

const SERVERS: ReadonlyMap<string, WellKnownServer> = new Map([
  [
    'https://mcp.atlassian.com/v2/mcp',
    bearer(
      'service_account_key',
      'https://support.atlassian.com/atlassian-ai-gateway/docs/configure-authentication-via-api-token/',
    ),
  ],
  [
    'https://mcp.notion.com/mcp',
    bearer('mcp_token', 'https://developers.notion.com/guides/mcp/get-started-with-mcp'),
  ],
  [
    'https://mcp.miro.com/',
    bearer(
      'none_documented',
      'https://developers.miro.com/docs/miro-mcp-server-frequently-asked-questions',
    ),
  ],
  ...CORALOGIX_REGIONS.map(
    (region) => [`https://api.${region}.coralogix.com/mgmt/api/v1/mcp`, CORALOGIX] as const,
  ),
]);

/** What is known of the server at exactly this address, or null. */
export function wellKnownServer(url: string): WellKnownServer | null {
  return URL.canParse(url) ? (SERVERS.get(new URL(url).href) ?? null) : null;
}
