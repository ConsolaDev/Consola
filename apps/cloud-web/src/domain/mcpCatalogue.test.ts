import { describe, expect, it } from 'vitest';
import {
  catalogueAddress,
  catalogueAddresses,
  draftFromCatalogue,
  MCP_CATALOGUE,
} from './mcpCatalogue';
import { newMcpDraft } from './mcpConnections';

describe('the MCP catalogue', () => {
  it('names each service once, at an https address, with a way in and a line', () => {
    expect(MCP_CATALOGUE.map((entry) => entry.id)).toEqual([
      'atlassian',
      'notion',
      'miro',
      'coralogix',
    ]);
    for (const entry of MCP_CATALOGUE) {
      expect(new URL(catalogueAddress(entry)).protocol).toBe('https:');
      expect(entry.auth.length).toBeGreaterThan(0);
      expect(entry.line.length).toBeLessThan(200);
      // A few words, which a row and a sentence both use.
      expect(entry.what).not.toMatch(/\.$/);
      expect(entry.what.length).toBeLessThan(60);
    }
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

  it('fills the form, its first way in chosen, a key typed dropped, owner and grants kept', () => {
    const notion = MCP_CATALOGUE.find((entry) => entry.id === 'notion');
    if (!notion) throw new Error('no Notion');
    const owned = { kind: 'factory', factoryId: 'f-1' } as const;
    const draft = draftFromCatalogue({ ...newMcpDraft(owned), apiKey: 'typed' }, notion);
    expect(draft).toMatchObject({
      displayName: 'Notion',
      name: 'notion',
      url: 'https://mcp.notion.com/mcp',
      auth: 'oauth',
      apiKey: '',
      owner: owned,
      grants: [{ factoryId: 'f-1', access: 'read' }],
    });
  });
});
