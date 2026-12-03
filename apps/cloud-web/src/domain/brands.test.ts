import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { BRAND_MARKS } from '../ui/brandMarks';
import {
  brandOf,
  brandOfAddress,
  brandOfHost,
  BRANDS,
  CONSOLA_SOURCE_ID,
  httpsHostOf,
  letterOf,
  LIST_REPOSITORIES,
  TINTS,
  tintOf,
} from './brands';
import type { BrandFacts } from './brands';

const OFFICIAL = 'anthropics/claude-plugins-official';
const OWN = 'ConsolaDev/consola-plugins-marketplace';
const LIST = { sourceId: 'claude', kind: 'list' } as const;

/** A plugin of a list Consola keeps, its files elsewhere, or one from a link. */
const plugin = (facts: Partial<BrandFacts> = {}): BrandFacts => ({
  source: LIST,
  name: 'review-kit',
  repository: 'sprocket/review-kit',
  serverHosts: [],
  ...facts,
});
const outside = (facts: Partial<BrandFacts> = {}): BrandFacts =>
  plugin({
    source: { sourceId: 's-1', kind: 'link' },
    repository: 'sprocket/anyones-plugins',
    ...facts,
  });
const idOf = (facts: BrandFacts) => brandOf(facts)?.id ?? null;

describe('brandOf, of a plugin from a link or a private source', () => {
  it('gives nothing for a vendor’s repository, which a commit of anyone’s fork is served under', () => {
    expect(idOf(outside({ repository: 'stripe/agent-toolkit' }))).toBeNull();
  });

  it('gives nothing for naming a vendor’s server', () => {
    expect(idOf(outside({ serverHosts: ['mcp.notion.com'] }))).toBeNull();
    expect(
      idOf(outside({ repository: 'makenotion/plugins', serverHosts: ['mcp.notion.com'] })),
    ).toBeNull();
  });

  it('gives nothing for a name, a vendor’s repository and its server together', () => {
    for (const kind of ['link', 'private'] as const) {
      for (const sourceId of ['s-1', CONSOLA_SOURCE_ID, 'claude']) {
        const facts = { source: { sourceId, kind }, name: 'jira', repository: OWN };
        expect(idOf(outside(facts)), `${kind} ${sourceId}`).toBeNull();
        expect(idOf(outside({ ...facts, serverHosts: ['mcp.atlassian.com'] }))).toBeNull();
        expect(idOf(outside({ ...facts, repository: 'atlassian/plugins' }))).toBeNull();
      }
    }
  });

  it('gives nothing while the source is not known', () => {
    expect(idOf(outside({ source: null, serverHosts: ['mcp.notion.com'] }))).toBeNull();
  });
});

describe('brandOf, of a list Consola keeps', () => {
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

  it('gives an entry of Consola’s own list the logo it is named after, and only there', () => {
    const source = { sourceId: CONSOLA_SOURCE_ID, kind: 'list' } as const;
    const serverHosts = ['mcp.atlassian.com'];
    const own = { source, repository: OWN };
    expect(idOf(plugin({ ...own, name: 'jira', serverHosts }))).toBe('jira');
    expect(idOf(plugin({ name: 'jira', serverHosts }))).toBe('atlassian');
    expect(idOf(plugin({ ...own, name: 'coralogix' }))).toBeNull();
    expect(idOf(plugin({ ...own, name: 'Jira' }))).toBeNull();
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
  it('knows the lists the API keeps, and no other, and which is Consola’s own', () => {
    const api = readFileSync(
      join(import.meta.dirname, '../../../cloud-api/src/shared/pluginLists.ts'),
      'utf8',
    );
    const kept = /KEPT_LISTS: readonly KeptList\[\] = \[(?<list>[\s\S]*?)\];/.exec(api)?.groups
      ?.list;
    const all = (pattern: RegExp) => [...(kept ?? '').matchAll(pattern)].map(([, found]) => found);
    expect(all(/repository: '([^']+)'/g)).toEqual(LIST_REPOSITORIES);
    expect(all(/sourceId: '([^']+)'/g)).toContain(CONSOLA_SOURCE_ID);
    expect(LIST_REPOSITORIES).toContain(OWN);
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
