import { isRepository, sameRepository } from './plugins';
import type { PluginSource } from './plugins';

/**
 * Whose logo an MCP server or a plugin may wear. A logo says "this is the vendor's",
 * so it shows only for what an outsider can't make up:
 *
 * - An MCP server is whoever's host its https address is at (`brandOfHost`): that is where every
 *   call to it goes.
 * - A plugin wears one only when it comes from a list Consola itself keeps, whose keeper chose the
 *   entry (`brandOf`). The API says which those are, by a repository's number, never by its name.
 *   Nothing the plugin says of itself is enough.
 *   A repository's owner is not: GitHub serves a commit of anyone's fork or pull request under the
 *   vendor's own name, and an entry may pin one. Its servers' hosts are not: any plugin may name
 *   `mcp.notion.com` beside skills and hooks of its own. So a plugin from a link wears a letter, and
 *   so does one of a private repository.
 *
 * Whatever wears no logo wears a letter (`letterOf`). The logos are `ui/brandMarks.ts`'s.
 */

export type Brand = {
  /** Its logo's id in `BRAND_MARKS`, or `consola`, drawn with Consola's own mark. */
  id: string;
  name: string;
  /**
   * Domains whose every host is the vendor's: itself and any subdomain. Never one under which
   * someone else may have a subdomain, as a customer does (`sentry.io`) or a site (`vercel.app`).
   */
  domains?: readonly string[];
  /** Single hosts that are the vendor's. */
  hosts?: readonly string[];
  /** The vendor's owners on GitHub, in lower case. */
  owners?: readonly string[];
};

/**
 * The vendors. Checked on 2026-12-02, each for itself, and only what the vendor says is here:
 *
 * - A host is the one the vendor's own documentation gives for its MCP server. A host where the
 *   address alone chooses someone else's tools is left out, whoever runs it: at `mcp.zapier.com` a
 *   token in the address, and at `huggingface.co` a Space named in it.
 * - An owner is an organisation GitHub shows as verified for the vendor's domain, or one the vendor's
 *   own site links to.
 *
 * A new one is checked the same way: `brands.test.ts` refuses the domains it knows anyone may publish
 * under, and can't know them all.
 */
export const BRANDS: readonly Brand[] = [
  { id: 'airtable', name: 'Airtable', hosts: ['mcp.airtable.com'], owners: ['airtable'] },
  { id: 'anthropic', name: 'Anthropic', owners: ['anthropics'] },
  { id: 'asana', name: 'Asana', hosts: ['mcp.asana.com'], owners: ['asana'] },
  {
    id: 'atlassian',
    name: 'Atlassian',
    hosts: ['mcp.atlassian.com'],
    owners: ['atlassian', 'atlassian-labs'],
  },
  { id: 'auth0', name: 'Auth0', owners: ['auth0'] },
  { id: 'box', name: 'Box', hosts: ['mcp.box.com'], owners: ['box'] },
  {
    id: 'circleci',
    name: 'CircleCI',
    hosts: ['mcp.circleci.com'],
    owners: ['circleci', 'circleci-public'],
  },
  { id: 'clerk', name: 'Clerk', hosts: ['mcp.clerk.com'], owners: ['clerk'] },
  {
    id: 'clickhouse',
    name: 'ClickHouse',
    hosts: ['mcp.clickhouse.cloud'],
    owners: ['clickhouse'],
  },
  { id: 'clickup', name: 'ClickUp', hosts: ['mcp.clickup.com'], owners: ['clickup'] },
  {
    id: 'cloudflare',
    name: 'Cloudflare',
    domains: ['mcp.cloudflare.com'],
    owners: ['cloudflare'],
  },
  { id: 'databricks', name: 'Databricks', owners: ['databricks'] },
  {
    id: 'datadog',
    name: 'Datadog',
    hosts: [
      'mcp.datadoghq.com',
      'mcp.us3.datadoghq.com',
      'mcp.us5.datadoghq.com',
      'mcp.ap1.datadoghq.com',
      'mcp.ap2.datadoghq.com',
      'mcp.uk1.datadoghq.com',
      'mcp.datadoghq.eu',
    ],
    owners: ['datadog', 'datadog-labs'],
  },
  { id: 'expo', name: 'Expo', hosts: ['mcp.expo.dev'], owners: ['expo'] },
  { id: 'figma', name: 'Figma', hosts: ['mcp.figma.com'], owners: ['figma'] },
  { id: 'firebase', name: 'Firebase', owners: ['firebase'] },
  { id: 'github', name: 'GitHub', hosts: ['api.githubcopilot.com'], owners: ['github'] },
  { id: 'gitlab', name: 'GitLab', hosts: ['gitlab.com'] },
  {
    id: 'googlecloud',
    name: 'Google Cloud',
    owners: ['googlecloudplatform', 'googleapis'],
  },
  { id: 'hashicorp', name: 'HashiCorp', owners: ['hashicorp'] },
  { id: 'hubspot', name: 'HubSpot', hosts: ['mcp.hubspot.com'], owners: ['hubspot', 'hubspotdev'] },
  { id: 'huggingface', name: 'Hugging Face', owners: ['huggingface'] },
  {
    id: 'intercom',
    name: 'Intercom',
    hosts: ['mcp.intercom.com', 'mcp.eu.intercom.com'],
    owners: ['intercom'],
  },
  // Jira's host is Atlassian's, so only the entry of that name in Consola's own list wears it.
  { id: 'jira', name: 'Jira' },
  { id: 'linear', name: 'Linear', hosts: ['mcp.linear.app'], owners: ['linear'] },
  { id: 'miro', name: 'Miro', hosts: ['mcp.miro.com'], owners: ['miroapp'] },
  { id: 'mongodb', name: 'MongoDB', owners: ['mongodb', 'mongodb-js'] },
  { id: 'neon', name: 'Neon', hosts: ['mcp.neon.tech'], owners: ['neondatabase'] },
  { id: 'netlify', name: 'Netlify', hosts: ['mcp.netlify.com'], owners: ['netlify'] },
  { id: 'notion', name: 'Notion', hosts: ['mcp.notion.com'], owners: ['makenotion'] },
  {
    id: 'pagerduty',
    name: 'PagerDuty',
    hosts: ['mcp.pagerduty.com', 'mcp.eu.pagerduty.com'],
    owners: ['pagerduty'],
  },
  {
    id: 'paypal',
    name: 'PayPal',
    hosts: ['mcp.paypal.com', 'mcp.sandbox.paypal.com'],
    owners: ['paypal'],
  },
  { id: 'planetscale', name: 'PlanetScale', hosts: ['mcp.pscale.dev'], owners: ['planetscale'] },
  { id: 'posthog', name: 'PostHog', hosts: ['mcp.posthog.com'], owners: ['posthog'] },
  {
    id: 'postman',
    name: 'Postman',
    hosts: ['mcp.postman.com', 'mcp.eu.postman.com'],
    owners: ['postmanlabs'],
  },
  { id: 'prisma', name: 'Prisma', hosts: ['mcp.prisma.io'], owners: ['prisma'] },
  { id: 'railway', name: 'Railway', hosts: ['mcp.railway.com'], owners: ['railwayapp'] },
  { id: 'redis', name: 'Redis', owners: ['redis'] },
  { id: 'render', name: 'Render', hosts: ['mcp.render.com'], owners: ['render-oss'] },
  { id: 'resend', name: 'Resend', owners: ['resend'] },
  { id: 'sentry', name: 'Sentry', hosts: ['mcp.sentry.dev'], owners: ['getsentry'] },
  { id: 'shopify', name: 'Shopify', owners: ['shopify'] },
  { id: 'stripe', name: 'Stripe', hosts: ['mcp.stripe.com'], owners: ['stripe'] },
  { id: 'supabase', name: 'Supabase', hosts: ['mcp.supabase.com'], owners: ['supabase'] },
  { id: 'vercel', name: 'Vercel', hosts: ['mcp.vercel.com'], owners: ['vercel', 'vercel-labs'] },
  { id: 'webflow', name: 'Webflow', hosts: ['mcp.webflow.com'], owners: ['webflow'] },
  { id: 'zapier', name: 'Zapier', owners: ['zapier'] },
  { id: 'consola', name: 'Consola', owners: ['consoladev'] },
];

/** The source that is Consola's own list, whose entries Consola names. */
export const CONSOLA_SOURCE_ID = 'consola';

/**
 * The repositories of the lists Consola keeps, which hold other people's plugins beside their
 * owner's, so a plugin in one wears nothing for being there. `brands.test.ts` keeps them in step
 * with the API's own (`KEPT_LISTS`, `cloud-api`'s `shared/pluginLists.ts`).
 */
export const LIST_REPOSITORIES: readonly string[] = [
  'ConsolaDev/consola-plugins-marketplace',
  'anthropics/claude-plugins-official',
];

/** The vendor whose host it is, or null. */
export function brandOfHost(host: string): Brand | null {
  const asked = host.toLowerCase();
  return (
    BRANDS.find(
      ({ domains = [], hosts = [] }) =>
        hosts.includes(asked) ||
        domains.some((domain) => asked === domain || asked.endsWith(`.${domain}`)),
    ) ?? null
  );
}

/** The host of an https address on the usual port, or null for anything else. */
export function httpsHostOf(address: string | undefined): string | null {
  if (address === undefined || !/^https:\/\//i.test(address)) return null;
  try {
    const url = new URL(address);
    if (url.port !== '' || url.username !== '' || url.password !== '') return null;
    return /^[a-z\d.-]+$/.test(url.hostname) ? url.hostname : null;
  } catch {
    return null;
  }
}

/** The vendor of an MCP server at `address`, or null. */
export function brandOfAddress(address: string | undefined): Brand | null {
  const host = httpsHostOf(address);
  return host === null ? null : brandOfHost(host);
}

/** The vendor whose owner on GitHub a repository is under, or null. */
function vendorOfRepository(repository: string): Brand | null {
  if (!isRepository(repository)) return null;
  const owner = repository.split('/')[0]?.toLowerCase();
  return BRANDS.find(({ owners = [] }) => owners.some((each) => each === owner)) ?? null;
}

/** What a plugin's logo is decided by. */
export type BrandFacts = {
  /** Where it comes from, or null when it is not known. */
  source: Pick<PluginSource, 'sourceId' | 'kind'> | null;
  /** Its name in that source. */
  name: string;
  /** The repository its files are in, or null when it is not known. */
  repository: string | null;
  /** The https hosts of its MCP servers; null when that of any of them is not certain. */
  serverHosts: readonly string[] | null;
};

/**
 * The vendor whose logo a plugin wears, or null. Only a plugin of a list Consola keeps wears any:
 * the one its name is the id of in Consola's own list, else the one vendor every one of its servers
 * is at, else the one whose repository its files are in.
 */
export function brandOf(facts: BrandFacts): Brand | null {
  const { source, name, repository, serverHosts } = facts;
  if (source?.kind !== 'list') return null;
  if (source.sourceId === CONSOLA_SOURCE_ID) {
    const named = BRANDS.find(({ id }) => id === name);
    if (named !== undefined) return named;
  }
  const vendors = new Set((serverHosts ?? []).map(brandOfHost));
  const [vendor] = vendors;
  if (vendors.size === 1 && vendor) return vendor;
  const isInList = LIST_REPOSITORIES.some(
    (each) => repository !== null && sameRepository(each, repository),
  );
  return repository === null || isInList ? null : vendorOfRepository(repository);
}

// What anything without a logo wears.

/** How many quiet tints there are to choose from (`BrandTile.css`). */
export const TINTS = 8;

/** The tint a name always gets. */
export function tintOf(name: string): number {
  let hash = 0x81_1c_9d_c5;
  for (let index = 0; index < name.length; index++) {
    hash = Math.imul(hash ^ name.charCodeAt(index), 0x01_00_01_93) >>> 0;
  }
  return hash % TINTS;
}

/** A name's first letter or digit, upper case, or null when it has none. */
export function letterOf(name: string): string | null {
  return /[\p{L}\p{N}]/u.exec(name)?.[0].toUpperCase() ?? null;
}
