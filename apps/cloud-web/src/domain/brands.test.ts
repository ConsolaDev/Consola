import { describe, expect, it } from 'vitest';
import { BRAND_MARKS } from '../ui/brandMarks';
import {
  brandOf,
  brandOfAddress,
  brandOfHost,
  brandOfRepository,
  BRANDS,
  CONSOLA_MARKETPLACE,
  httpsHostOf,
  letterOf,
  TINTS,
  tintOf,
} from './brands';
import type { BrandFacts } from './brands';

const plugin = (facts: Partial<BrandFacts> = {}): BrandFacts => ({
  name: 'review-kit',
  marketplaceRepository: 'sprocket/claude-code-marketplace',
  repository: 'sprocket/claude-code-marketplace',
  serverHosts: [],
  ...facts,
});

describe('brandOf', () => {
  it('gives a plugin nothing for its name alone', () => {
    for (const name of ['notion', 'Notion', 'jira', 'github', 'atlassian', 'consola']) {
      expect(brandOf(plugin({ name }))).toBeNull();
    }
  });

  it('gives the vendor every one of its servers is at', () => {
    expect(brandOf(plugin({ serverHosts: ['mcp.notion.com'] }))?.id).toBe('notion');
    expect(
      brandOf(plugin({ serverHosts: ['mcp.atlassian.com', 'mcp.eu.atlassian.com'] }))?.id,
    ).toBe('atlassian');
  });

  it('gives nothing when its servers are at two vendors, or one is at nobody’s', () => {
    expect(brandOf(plugin({ serverHosts: ['mcp.notion.com', 'mcp.linear.app'] }))).toBeNull();
    expect(brandOf(plugin({ serverHosts: ['mcp.notion.com', 'mcp.sprocket.test'] }))).toBeNull();
  });

  it('gives the vendor whose repository its files are in', () => {
    expect(brandOf(plugin({ repository: 'stripe/agent-toolkit' }))?.id).toBe('stripe');
    expect(brandOf(plugin({ repository: 'Stripe/agent-toolkit' }))?.id).toBe('stripe');
    expect(brandOf(plugin({ repository: 'stripe-tools/agent-toolkit' }))).toBeNull();
    expect(brandOf(plugin({ repository: 'sprocket/stripe' }))).toBeNull();
    expect(brandOf(plugin({ repository: null }))).toBeNull();
  });

  it('gives nothing for being in a repository that holds other people’s plugins', () => {
    const repository = 'anthropics/claude-plugins-official';
    expect(brandOf(plugin({ repository }))).toBeNull();
    expect(brandOf(plugin({ repository, serverHosts: ['mcp.linear.app'] }))?.id).toBe('linear');
    expect(brandOf(plugin({ repository: CONSOLA_MARKETPLACE }))).toBeNull();
  });

  it('gives an entry of Consola’s own marketplace its own logo, and only from there', () => {
    const own = { marketplaceRepository: CONSOLA_MARKETPLACE, repository: CONSOLA_MARKETPLACE };
    const serverHosts = ['mcp.atlassian.com'];
    expect(brandOf(plugin({ ...own, name: 'jira', serverHosts }))?.id).toBe('jira');
    expect(brandOf(plugin({ name: 'jira', serverHosts }))?.id).toBe('atlassian');
    expect(
      brandOf(plugin({ ...own, name: 'jira', repository: 'sprocket/jira', serverHosts: [] })),
    ).toBeNull();
    expect(brandOf(plugin({ ...own, name: 'coralogix' }))).toBeNull();
  });
});

describe('brandOfHost', () => {
  it('takes a vendor’s host, and a domain’s subdomains, and nothing that only ends alike', () => {
    expect(brandOfHost('mcp.linear.app')?.id).toBe('linear');
    expect(brandOfHost('linear.app')?.id).toBe('linear');
    expect(brandOfHost('MCP.Linear.App')?.id).toBe('linear');
    expect(brandOfHost('notlinear.app')).toBeNull();
    expect(brandOfHost('linear.app.sprocket.test')).toBeNull();
    expect(brandOfHost('evil.mcp.notion.com')).toBeNull();
    expect(brandOfHost('')).toBeNull();
  });

  it('lists no domain under which anyone may publish', () => {
    const anyones = ['vercel.app', 'supabase.co', 'workers.dev', 'netlify.app', 'google.com'];
    for (const domain of anyones) expect(brandOfHost(`notion.${domain}`)).toBeNull();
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

describe('brandOfRepository', () => {
  it('reads a repository’s owner, and nothing that is not a repository', () => {
    expect(brandOfRepository('anthropics/claude-plugins-official')?.id).toBe('anthropic');
    expect(brandOfRepository('ConsolaDev/consola-plugins-marketplace')?.id).toBe('consola');
    expect(brandOfRepository('https://github.com/stripe/x')).toBeNull();
    expect(brandOfRepository('stripe')).toBeNull();
    expect(brandOfRepository(null)).toBeNull();
  });
});

describe('the list', () => {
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
