import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { BRAND_MARKS } from '../ui/brandMarks';
import {
  brandOf,
  brandOfAddress,
  brandOfHost,
  brandOfMarketplace,
  BRANDS,
  CONSOLA_MARKETPLACE,
  httpsHostOf,
  letterOf,
  SUGGESTED_REPOSITORIES,
  TINTS,
  tintOf,
} from './brands';
import type { BrandFacts } from './brands';

const OFFICIAL = 'anthropics/claude-plugins-official';

/** A plugin of a marketplace Consola suggests, its files elsewhere, or of another marketplace. */
const plugin = (facts: Partial<BrandFacts> = {}): BrandFacts => ({
  marketplace: { repository: OFFICIAL },
  name: 'review-kit',
  repository: 'sprocket/review-kit',
  serverHosts: [],
  ...facts,
});
const outside = (facts: Partial<BrandFacts> = {}): BrandFacts =>
  plugin({
    marketplace: { repository: 'sprocket/anyones-plugins' },
    repository: 'sprocket/anyones-plugins',
    ...facts,
  });
const idOf = (facts: BrandFacts) => brandOf(facts)?.id ?? null;

describe('brandOf, of a marketplace Consola does not suggest', () => {
  it('gives nothing for a vendor’s repository, which a commit of anyone’s fork is served under', () => {
    expect(idOf(outside({ repository: 'stripe/agent-toolkit' }))).toBeNull();
  });

  it('gives nothing for naming a vendor’s server', () => {
    expect(idOf(outside({ serverHosts: ['mcp.notion.com'] }))).toBeNull();
    expect(
      idOf(outside({ repository: 'makenotion/plugins', serverHosts: ['mcp.notion.com'] })),
    ).toBeNull();
  });

  it('gives nothing for a name, in a marketplace that names itself as Consola’s', () => {
    for (const repository of [
      'sprocket/consola-plugins-marketplace',
      'ConsolaDev/consola-plugins-marketplace-2',
      'consola-dev/consola-plugins-marketplace',
    ]) {
      expect(idOf(outside({ marketplace: { repository }, name: 'jira' })), repository).toBeNull();
    }
  });

  it('gives nothing while the marketplace is not known', () => {
    expect(idOf(outside({ marketplace: null, serverHosts: ['mcp.notion.com'] }))).toBeNull();
  });

  it('gives nothing for a suggested repository added at a commit, a branch or a tag', () => {
    const marketplace = { repository: CONSOLA_MARKETPLACE, ref: 'a'.repeat(40) };
    expect(idOf(outside({ marketplace, name: 'jira' }))).toBeNull();
    expect(idOf(outside({ marketplace, serverHosts: ['mcp.notion.com'] }))).toBeNull();
  });
});

describe('brandOf, of a marketplace Consola suggests', () => {
  it('gives a plugin nothing for its name alone', () => {
    for (const name of ['notion', 'Notion', 'jira', 'github', 'atlassian', 'consola']) {
      expect(idOf(plugin({ name })), name).toBeNull();
    }
  });

  it('gives the vendor whose repository its files are in', () => {
    expect(idOf(plugin({ repository: 'stripe/agent-toolkit' }))).toBe('stripe');
    expect(idOf(plugin({ repository: 'Stripe/agent-toolkit' }))).toBe('stripe');
    expect(idOf(plugin({ repository: 'stripe-tools/agent-toolkit' }))).toBeNull();
    expect(idOf(plugin({ repository: 'sprocket/stripe' }))).toBeNull();
    expect(idOf(plugin({ repository: null }))).toBeNull();
  });

  it('gives the vendor every one of its servers is at', () => {
    expect(idOf(plugin({ serverHosts: ['mcp.notion.com'] }))).toBe('notion');
    expect(idOf(plugin({ serverHosts: ['mcp.intercom.com', 'mcp.eu.intercom.com'] }))).toBe(
      'intercom',
    );
  });

  it('gives nothing when its servers are at two vendors, or one is at nobody’s', () => {
    expect(idOf(plugin({ serverHosts: ['mcp.notion.com', 'mcp.linear.app'] }))).toBeNull();
    expect(idOf(plugin({ serverHosts: ['mcp.notion.com', 'mcp.sprocket.test'] }))).toBeNull();
  });

  it('gives nothing for its servers when the host of any of them is not certain', () => {
    expect(idOf(plugin({ serverHosts: null }))).toBeNull();
    expect(idOf(plugin({ serverHosts: null, repository: 'stripe/agent-toolkit' }))).toBe('stripe');
  });

  it('gives nothing for being in a repository that holds other people’s plugins', () => {
    expect(idOf(plugin({ repository: OFFICIAL }))).toBeNull();
    expect(idOf(plugin({ repository: OFFICIAL, serverHosts: ['mcp.linear.app'] }))).toBe('linear');
  });

  it('gives an entry of Consola’s own marketplace the logo it is named after, and only there', () => {
    const marketplace = { repository: CONSOLA_MARKETPLACE };
    const serverHosts = ['mcp.atlassian.com'];
    const own = { marketplace, repository: CONSOLA_MARKETPLACE };
    expect(idOf(plugin({ ...own, name: 'jira', serverHosts }))).toBe('jira');
    expect(idOf(plugin({ name: 'jira', serverHosts }))).toBe('atlassian');
    expect(idOf(plugin({ ...own, name: 'coralogix' }))).toBeNull();
    expect(idOf(plugin({ ...own, name: 'Jira' }))).toBeNull();
  });
});

describe('brandOfMarketplace', () => {
  it('gives one Consola suggests its owner’s logo, and no other', () => {
    const id = (repository: string, ref?: string) =>
      brandOfMarketplace({ repository, ref })?.id ?? null;
    expect(id(OFFICIAL)).toBe('anthropic');
    expect(id('consoladev/consola-plugins-marketplace')).toBe('consola');
    expect(id('sprocket/claude-code-marketplace')).toBeNull();
    expect(id('anthropics/other-plugins')).toBeNull();
    expect(id(OFFICIAL, 'refs/pull/7/head')).toBeNull();
  });
});

/** Domains under which anyone may publish: no vendor's host is one, or under one. */
const ANYONES = [
  'amazonaws.com',
  'appspot.com',
  'atlassian.net',
  'auth0.com',
  'azurewebsites.net',
  'bitbucket.io',
  'clerk.accounts.dev',
  'cloudfront.net',
  'expo.app',
  'figma.site',
  'firebaseapp.com',
  'fly.dev',
  'github.dev',
  'github.io',
  'gitlab.io',
  'googleusercontent.com',
  'herokuapp.com',
  'hf.space',
  'hs-sites.com',
  'lovable.app',
  'myshopify.com',
  'netlify.app',
  'ngrok.app',
  'ngrok.io',
  'notion.site',
  'onrender.com',
  'pages.dev',
  'r2.dev',
  'replit.app',
  'run.app',
  'statuspage.io',
  'supabase.co',
  'trycloudflare.com',
  'up.railway.app',
  'vercel.app',
  'web.app',
  'webflow.io',
  'workers.dev',
  'zapier.app',
  'zendesk.com',
];

/** Vendors' own domains under which a customer has a name, or a gateway, of its own. */
const CUSTOMERS = [
  'clickhouse.cloud',
  'datadoghq.com',
  'datadoghq.eu',
  'gateway.ai.cloudflare.com',
  'neon.tech',
  'netlify.com',
  'pagerduty.com',
  'sentry.io',
];

const isAtOrUnder = (host: string, domain: string) =>
  host === domain || host.endsWith(`.${domain}`);

describe('brandOfHost', () => {
  it('takes a vendor’s very host, or one under its domain, and nothing that only ends alike', () => {
    expect(brandOfHost('mcp.linear.app')?.id).toBe('linear');
    expect(brandOfHost('MCP.Linear.App')?.id).toBe('linear');
    expect(brandOfHost('evil.mcp.notion.com')).toBeNull();
    expect(brandOfHost('mcp.linear.app.sprocket.test')).toBeNull();
    expect(brandOfHost('mcp.cloudflare.com')?.id).toBe('cloudflare');
    expect(brandOfHost('docs.mcp.cloudflare.com')?.id).toBe('cloudflare');
    expect(brandOfHost('notmcp.cloudflare.com')).toBeNull();
    expect(brandOfHost('')).toBeNull();
  });

  it('lists no domain under which anyone may publish', () => {
    for (const { id, domains = [], hosts = [] } of BRANDS) {
      for (const listed of [...domains, ...hosts]) {
        for (const anyones of ANYONES) {
          expect(isAtOrUnder(listed, anyones), `${id}: ${listed}`).toBe(false);
        }
      }
      for (const domain of domains) {
        for (const shared of [...ANYONES, ...CUSTOMERS]) {
          expect(isAtOrUnder(shared, domain), `${id}: ${domain}`).toBe(false);
        }
      }
    }
  });

  it('gives nothing to a host someone else may have', () => {
    for (const domain of [...ANYONES, ...CUSTOMERS]) {
      for (const host of [domain, `notion.${domain}`, `mcp.sprocket.${domain}`]) {
        expect(brandOfHost(host), host).toBeNull();
      }
    }
  });

  it('gives nothing where an address alone chooses someone else’s tools', () => {
    expect(brandOfHost('mcp.zapier.com')).toBeNull();
    expect(brandOfHost('huggingface.co')).toBeNull();
  });
});

describe('httpsHostOf and brandOfAddress', () => {
  it('reads an https address on the usual port alone', () => {
    expect(httpsHostOf('https://mcp.notion.com/mcp')).toBe('mcp.notion.com');
    expect(httpsHostOf('http://mcp.notion.com/mcp')).toBeNull();
    expect(httpsHostOf('https://mcp.notion.com:8443/mcp')).toBeNull();
    expect(httpsHostOf('https://mcp.notion.com@sprocket.test/')).toBeNull();
    expect(httpsHostOf(`https://\${HOST}/mcp`)).toBeNull();
    expect(httpsHostOf('not an address')).toBeNull();
    expect(httpsHostOf(undefined)).toBeNull();
    expect(brandOfAddress('https://mcp.miro.com/')?.id).toBe('miro');
    expect(brandOfAddress('https://miro.sprocket.test/')).toBeNull();
  });
});

describe('the list', () => {
  it('knows the marketplaces the API suggests, and no other', () => {
    const api = readFileSync(
      join(import.meta.dirname, '../../../cloud-api/src/company/domain/plugins.ts'),
      'utf8',
    );
    const suggested = /SUGGESTED_MARKETPLACES = \[(?<list>[\s\S]*?)\] as const/.exec(api)?.groups
      ?.list;
    const repositories = [...(suggested ?? '').matchAll(/repository: '([^']+)'/g)];
    expect(repositories.map(([, repository]) => repository)).toEqual(SUGGESTED_REPOSITORIES);
  });

  it('has a logo for every brand, and a brand for every logo', () => {
    const drawn = BRANDS.map(({ id }) => id).filter((id) => id !== 'consola');
    expect(new Set(drawn).size).toBe(drawn.length);
    expect([...drawn].sort()).toEqual(Object.keys(BRAND_MARKS).sort());
  });

  it('writes hosts and owners in lower case, and no host twice', () => {
    const words = BRANDS.flatMap(({ domains = [], hosts = [], owners = [] }) => [
      ...domains,
      ...hosts,
      ...owners,
    ]);
    for (const word of words) expect(word).toBe(word.toLowerCase());
    const hosts = BRANDS.flatMap(({ domains = [], hosts: held = [] }) => [...domains, ...held]);
    expect(new Set(hosts).size).toBe(hosts.length);
  });
});

describe('what a thing without a logo wears', () => {
  it('is its first letter or digit', () => {
    expect(letterOf('review kit')).toBe('R');
    expect(letterOf('  42crunch')).toBe('4');
    expect(letterOf('écran')).toBe('É');
    expect(letterOf('***')).toBeNull();
  });

  it('is always the same tint for a name', () => {
    expect(tintOf('review-kit')).toBe(tintOf('review-kit'));
    const tints = new Set(Array.from({ length: 200 }, (_, at) => tintOf(`plugin-${at}`)));
    expect(tints.size).toBe(TINTS);
  });
});
