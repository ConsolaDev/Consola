import { repositoryOf, sameRepository } from './plugins';

/**
 * Whose logo a plugin or an MCP server may wear. A name is easily faked, so a logo shows only when
 * something harder to fake says so: its MCP servers are at the vendor's own https hosts, its files
 * are in the vendor's own repositories on GitHub, or Consola's own marketplace lists it. Anything
 * else wears a letter (`letterOf`). The logos themselves are `ui/brandMarks.ts`'s.
 */

export type Brand = {
  /** Its logo's id in `BRAND_MARKS`, or `consola`, drawn with Consola's own mark. */
  id: string;
  name: string;
  /**
   * Domains whose every host is the vendor's: itself and any subdomain. Never one under which
   * someone else may put a page or run code (`vercel.app`, `supabase.co`): those are `hosts`.
   */
  domains?: readonly string[];
  /** Single hosts that are the vendor's. */
  hosts?: readonly string[];
  /** The vendor's owners on GitHub, in lower case. */
  owners?: readonly string[];
};

export const BRANDS: readonly Brand[] = [
  { id: 'airtable', name: 'Airtable', hosts: ['mcp.airtable.com'], owners: ['airtable'] },
  { id: 'anthropic', name: 'Anthropic', owners: ['anthropics'] },
  { id: 'asana', name: 'Asana', domains: ['asana.com'], owners: ['asana'] },
  {
    id: 'atlassian',
    name: 'Atlassian',
    domains: ['atlassian.com'],
    owners: ['atlassian', 'atlassian-labs'],
  },
  { id: 'auth0', name: 'Auth0', owners: ['auth0'] },
  { id: 'box', name: 'Box', hosts: ['mcp.box.com'], owners: ['box'] },
  {
    id: 'circleci',
    name: 'CircleCI',
    domains: ['circleci.com'],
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
    domains: ['cloudflare.com'],
    owners: ['cloudflare'],
  },
  { id: 'databricks', name: 'Databricks', owners: ['databricks', 'databricks-solutions'] },
  {
    id: 'datadog',
    name: 'Datadog',
    domains: ['datadoghq.com', 'datadoghq.eu'],
    owners: ['datadog', 'datadog-labs'],
  },
  { id: 'expo', name: 'Expo', hosts: ['mcp.expo.dev'], owners: ['expo'] },
  { id: 'figma', name: 'Figma', hosts: ['mcp.figma.com'], owners: ['figma'] },
  { id: 'firebase', name: 'Firebase', owners: ['firebase'] },
  { id: 'github', name: 'GitHub', domains: ['githubcopilot.com'], owners: ['github'] },
  { id: 'gitlab', name: 'GitLab', hosts: ['gitlab.com'], owners: ['gitlabhq'] },
  {
    id: 'googlecloud',
    name: 'Google Cloud',
    owners: ['googlecloudplatform', 'googleapis'],
  },
  { id: 'hashicorp', name: 'HashiCorp', owners: ['hashicorp'] },
  { id: 'hubspot', name: 'HubSpot', hosts: ['mcp.hubspot.com'], owners: ['hubspot', 'hubspotdev'] },
  { id: 'huggingface', name: 'Hugging Face', hosts: ['huggingface.co'], owners: ['huggingface'] },
  { id: 'intercom', name: 'Intercom', hosts: ['mcp.intercom.com'], owners: ['intercom'] },
  // Jira's host is Atlassian's, so only Consola's own entry wears Jira's logo.
  { id: 'jira', name: 'Jira' },
  { id: 'linear', name: 'Linear', domains: ['linear.app'], owners: ['linear'] },
  { id: 'miro', name: 'Miro', domains: ['miro.com'], owners: ['miroapp'] },
  { id: 'mongodb', name: 'MongoDB', owners: ['mongodb', 'mongodb-js'] },
  { id: 'neon', name: 'Neon', hosts: ['mcp.neon.tech'], owners: ['neondatabase'] },
  { id: 'netlify', name: 'Netlify', domains: ['netlify.com'], owners: ['netlify'] },
  { id: 'notion', name: 'Notion', hosts: ['mcp.notion.com'], owners: ['makenotion'] },
  { id: 'pagerduty', name: 'PagerDuty', hosts: ['mcp.pagerduty.com'], owners: ['pagerduty'] },
  { id: 'paypal', name: 'PayPal', domains: ['paypal.com'], owners: ['paypal'] },
  { id: 'planetscale', name: 'PlanetScale', hosts: ['mcp.pscale.dev'], owners: ['planetscale'] },
  { id: 'posthog', name: 'PostHog', hosts: ['mcp.posthog.com'], owners: ['posthog'] },
  { id: 'postman', name: 'Postman', hosts: ['mcp.postman.com'], owners: ['postmanlabs'] },
  { id: 'prisma', name: 'Prisma', hosts: ['mcp.prisma.io'], owners: ['prisma'] },
  { id: 'railway', name: 'Railway', hosts: ['mcp.railway.com'], owners: ['railwayapp'] },
  { id: 'redis', name: 'Redis', owners: ['redis'] },
  { id: 'render', name: 'Render', hosts: ['mcp.render.com'], owners: ['render-oss'] },
  { id: 'resend', name: 'Resend', owners: ['resend'] },
  { id: 'sentry', name: 'Sentry', domains: ['sentry.dev', 'sentry.io'], owners: ['getsentry'] },
  { id: 'shopify', name: 'Shopify', owners: ['shopify'] },
  { id: 'stripe', name: 'Stripe', domains: ['stripe.com'], owners: ['stripe'] },
  { id: 'supabase', name: 'Supabase', hosts: ['mcp.supabase.com'], owners: ['supabase'] },
  { id: 'vercel', name: 'Vercel', hosts: ['mcp.vercel.com'], owners: ['vercel', 'vercel-labs'] },
  { id: 'webflow', name: 'Webflow', hosts: ['mcp.webflow.com'], owners: ['webflow'] },
  { id: 'zapier', name: 'Zapier', hosts: ['mcp.zapier.com'], owners: ['zapier'] },
  { id: 'consola', name: 'Consola', owners: ['consoladev'] },
];

const BY_ID = new Map(BRANDS.map((brand) => [brand.id, brand]));

/** Consola's own marketplace, whose entries are Consola's to name. */
export const CONSOLA_MARKETPLACE = 'ConsolaDev/consola-plugins-marketplace';

/** The entries of Consola's own marketplace that wear a logo, by their name there. */
const CONSOLA_ENTRIES: ReadonlyMap<string, string> = new Map([
  ['atlassian', 'atlassian'],
  ['jira', 'jira'],
  ['miro', 'miro'],
  ['notion', 'notion'],
]);

/**
 * Repositories that hold other people's plugins beside their owner's, so a plugin in one wears
 * nothing for being there.
 */
const COLLECTIONS: readonly string[] = [CONSOLA_MARKETPLACE, 'anthropics/claude-plugins-official'];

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

/** The vendor a repository belongs to, or null. */
export function brandOfRepository(repository: string | null): Brand | null {
  if (repository === null || repositoryOf(repository) !== repository) return null;
  const owner = repository.split('/')[0]?.toLowerCase();
  return BRANDS.find(({ owners = [] }) => owners.some((each) => each === owner)) ?? null;
}

/** What is known of a plugin that is harder to fake than its name. */
export type BrandFacts = {
  /** Its name in its marketplace. */
  name: string;
  /** The marketplace's repository, or null when it is not known. */
  marketplaceRepository: string | null;
  /** The repository its files are in, or null when it is not known. */
  repository: string | null;
  /** The https hosts of its remote MCP servers. */
  serverHosts: readonly string[];
};

/**
 * The vendor whose logo a plugin wears, or null: an entry of Consola's own marketplace by its name
 * there, else the one vendor every one of its servers' hosts belongs to, else the vendor whose
 * repository its files are in.
 */
export function brandOf(facts: BrandFacts): Brand | null {
  const { marketplaceRepository, repository, serverHosts } = facts;
  const isConsolas = (held: string | null) =>
    held !== null && sameRepository(held, CONSOLA_MARKETPLACE);
  if (isConsolas(marketplaceRepository) && isConsolas(repository)) {
    const entry = CONSOLA_ENTRIES.get(facts.name);
    if (entry !== undefined) return BY_ID.get(entry) ?? null;
  }
  const vendors = new Set(serverHosts.map(brandOfHost));
  const [vendor] = vendors;
  if (vendors.size === 1 && vendor) return vendor;
  if (repository === null || COLLECTIONS.some((each) => sameRepository(each, repository))) {
    return null;
  }
  return brandOfRepository(repository);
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
