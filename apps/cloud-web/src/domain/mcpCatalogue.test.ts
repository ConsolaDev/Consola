import { describe, expect, it } from 'vitest';
import {
  catalogueAddress,
  catalogueAddresses,
  draftFromCatalogue,
  MCP_CATALOGUE,
} from './mcpCatalogue';
import { newMcpDraft } from './mcpConnections';

describe('the MCP catalogue', () => {
  it('names each service once, at an https address, with a line', () => {
    expect(MCP_CATALOGUE.map((entry) => entry.id)).toEqual([
      'atlassian',
      'notion',
      'miro',
      'coralogix',
    ]);
    for (const entry of MCP_CATALOGUE) {
      expect(new URL(catalogueAddress(entry)).protocol).toBe('https:');
      expect(entry.line.length).toBeLessThan(200);
      // A few words, which a row and a sentence both use.
      expect(entry.what).not.toMatch(/\.$/);
      expect(entry.what.length).toBeLessThan(60);
    }
  });

  it('says how to get a service account’s key, in two or three steps, on the service’s own page', () => {
    const vendors = {
      atlassian: 'atlassian.com',
      notion: 'notion.com',
      miro: 'miro.com',
      coralogix: 'coralogix.com',
    };
    for (const { id, serviceAccount } of MCP_CATALOGUE) {
      for (const guide of Object.values(serviceAccount.guides)) {
        const { protocol, hostname } = new URL(guide.page);
        expect(protocol).toBe('https:');
        expect(hostname).toMatch(new RegExp(`(^|\\.)${vendors[id as keyof typeof vendors]}$`));
        expect(guide.steps.length).toBeGreaterThanOrEqual(2);
        expect(guide.steps.length).toBeLessThanOrEqual(3);
        for (const step of guide.steps) expect(step.length).toBeLessThan(140);
      }
    }
  });

  it('recommends a client ID and secret only where the service’s own pages do', () => {
    const recommended = MCP_CATALOGUE.filter(
      ({ serviceAccount }) => serviceAccount.recommended === 'client_credentials',
    );
    expect(recommended.map(({ id }) => id)).toEqual(['atlassian']);
    // Miro's pages describe no key at all, which is said, and a key can still be tried.
    const miro = MCP_CATALOGUE.find(({ id }) => id === 'miro');
    expect(miro?.serviceAccount.guides).toEqual({});
    expect(miro?.serviceAccount.note).toMatch(/only signing in/);
  });

  it('puts a region in an address that takes one, and only a region it lists', () => {
    const coralogix = MCP_CATALOGUE.find((entry) => entry.id === 'coralogix');
    if (!coralogix) throw new Error('no Coralogix');
    expect(catalogueAddress(coralogix)).toBe('https://api.eu1.coralogix.com/mgmt/api/v1/mcp');
    expect(catalogueAddress(coralogix, 'ap3')).toBe(
      'https://api.ap3.coralogix.com/mgmt/api/v1/mcp',
    );
    expect(catalogueAddress(coralogix, 'evil.example/x?')).toBe(
      'https://api.eu1.coralogix.com/mgmt/api/v1/mcp',
    );
  });

  it('has an address for each of its regions, or the one it is', () => {
    const at = (id: string) => MCP_CATALOGUE.find((entry) => entry.id === id);
    const [notion, coralogix] = [at('notion'), at('coralogix')];
    if (!notion || !coralogix) throw new Error('no such service');
    expect(catalogueAddresses(notion)).toEqual(['https://mcp.notion.com/mcp']);
    expect(catalogueAddresses(coralogix)).toHaveLength(coralogix.regions?.length ?? 0);
    expect(catalogueAddresses(coralogix)).toContain(
      'https://api.us1.coralogix.com/mgmt/api/v1/mcp',
    );
  });

  it('fills the form, a key typed for another server dropped, owner and grants kept', () => {
    const notion = MCP_CATALOGUE.find((entry) => entry.id === 'notion');
    if (!notion) throw new Error('no Notion');
    const owned = { kind: 'factory', factoryId: 'f-1' } as const;
    const draft = draftFromCatalogue({ ...newMcpDraft(owned), apiKey: 'typed' }, notion);
    expect(draft).toMatchObject({
      displayName: 'Notion',
      name: 'notion',
      url: 'https://mcp.notion.com/mcp',
      apiKey: '',
      owner: owned,
      grants: [{ factoryId: 'f-1', access: 'read' }],
    });
  });
});
