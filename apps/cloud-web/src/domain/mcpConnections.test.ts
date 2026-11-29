import { describe, expect, it } from 'vitest';
import { changesOf, checkMcpDraft } from './mcpConnections';
import type { McpConnection, McpDraft } from './mcpConnections';
import {
  healthWords,
  messagesForMcpAnswer,
  toolsSummary,
  MCP_ASK_HINT,
  MCP_HEALTHS,
} from './mcpConnectionMessages';

const draft: McpDraft = {
  name: 'tracker',
  displayName: 'Tracker',
  url: 'https://mcp.sprocket.example/mcp',
  header: '',
  scheme: 'bearer',
  apiKey: 'sk-sprocket-1',
  owner: { kind: 'workspace' },
  grants: [],
};

describe('checkMcpDraft', () => {
  it('accepts a clean draft', () => {
    expect(checkMcpDraft(draft, false)).toEqual({});
  });

  it('refuses http, a header Consola sets, and an empty key on a new connection', () => {
    const problems = checkMcpDraft(
      { ...draft, url: 'http://mcp.sprocket.example/mcp', header: 'Cookie', apiKey: '' },
      false,
    );
    expect(problems.url).toBe('Use an `https` address.');
    expect(problems.header).toContain('`cookie`');
    expect(problems.apiKey).toBe('Enter the API key.');
  });

  it('lets the API decide about loopback addresses', () => {
    expect(
      checkMcpDraft({ ...draft, url: 'http://127.0.0.1:3300/mcp' }, false).url,
    ).toBeUndefined();
    expect(
      checkMcpDraft({ ...draft, url: 'http://localhost:3300/mcp' }, false).url,
    ).toBeUndefined();
  });

  it('refuses a user, an IP literal and a long address', () => {
    expect(
      checkMcpDraft({ ...draft, url: 'https://me:pw@mcp.sprocket.example' }, false).url,
    ).toContain('user');
    expect(checkMcpDraft({ ...draft, url: 'https://10.0.0.5/mcp' }, false).url).toContain(
      'host name',
    );
    expect(
      checkMcpDraft({ ...draft, url: `https://mcp.sprocket.example/${'a'.repeat(2048)}` }, false)
        .url,
    ).toContain('2048');
    expect(checkMcpDraft({ ...draft, url: 'nope' }, false).url).toContain('address');
  });

  it('checks the name', () => {
    expect(checkMcpDraft({ ...draft, name: 'Tracker!' }, false).name).toContain('lowercase');
    expect(checkMcpDraft({ ...draft, name: 'consola' }, false).name).toContain('`consola`');
  });

  it('checks the key: a line break, its length, and empty only when editing', () => {
    expect(checkMcpDraft({ ...draft, apiKey: 'a\nb' }, false).apiKey).toContain('line break');
    expect(checkMcpDraft({ ...draft, apiKey: 'a'.repeat(4097) }, false).apiKey).toContain('4096');
    expect(checkMcpDraft({ ...draft, apiKey: '' }, true)).toEqual({});
  });

  it('asks for a display name', () => {
    expect(checkMcpDraft({ ...draft, displayName: '  ' }, false).displayName).toBe(
      'Give the connection a name.',
    );
  });

  it('does not check the name when editing, which cannot change it', () => {
    expect(checkMcpDraft({ ...draft, name: '' }, true).name).toBeUndefined();
  });
});

describe('the words', () => {
  it('summarises tools', () => {
    expect(toolsSummary([])).toBe('No tools');
    expect(toolsSummary([{ name: 'a', readOnly: true }])).toBe('1 tool (1 read)');
    expect(toolsSummary([{ name: 'a', readOnly: false }])).toBe('1 tool (1 write)');
    const names = [
      ...Array.from({ length: 8 }, (_, i) => ({ name: `r${i}`, readOnly: true })),
      ...Array.from({ length: 4 }, (_, i) => ({ name: `w${i}`, readOnly: false })),
    ];
    expect(toolsSummary(names)).toBe('12 tools (8 read, 4 write)');
  });

  it('says every health', () => {
    for (const health of MCP_HEALTHS) expect(healthWords(health)).toMatch(/\.$/);
  });

  it('words each error answer', () => {
    expect(messagesForMcpAnswer({ kind: 'not-allowed' })).toContain('owners and admins');
    expect(messagesForMcpAnswer({ kind: 'relay-not-configured' })).toContain('relay');
    expect(messagesForMcpAnswer({ kind: 'relay-unavailable' })).toContain('Try again');
    expect(messagesForMcpAnswer({ kind: 'not-configured' })).toContain('CONNECTION_SECRETS_KEY');
    expect(messagesForMcpAnswer({ kind: 'name-taken' })).toContain('name');
    expect(messagesForMcpAnswer({ kind: 'not-found' })).toContain('gone');
    expect(messagesForMcpAnswer({ kind: 'switched' })).toContain('Reload');
    expect(MCP_ASK_HINT).toBe('Ask an owner or admin to connect a server.');
  });
});

describe('changesOf', () => {
  const connection: McpConnection = {
    connectionId: 'c-1',
    name: 'tracker',
    displayName: 'Tracker',
    url: 'https://mcp.sprocket.example/mcp',
    header: 'authorization',
    scheme: 'bearer',
    owner: { kind: 'workspace' },
    health: 'ok',
    tools: null,
    grants: [],
  };
  const form: McpDraft = { ...draft, apiKey: '' };

  it('is empty for an unchanged form', () => {
    expect(changesOf(connection, form)).toEqual({});
  });

  it('names only what changed', () => {
    expect(changesOf(connection, { ...form, displayName: 'Tickets' })).toEqual({
      displayName: 'Tickets',
    });
    expect(changesOf(connection, { ...form, header: 'X-Api-Key' })).toEqual({
      header: 'x-api-key',
    });
    expect(changesOf(connection, { ...form, apiKey: 'sk-new' })).toEqual({ apiKey: 'sk-new' });
    expect(
      changesOf({ ...connection, header: 'x-api-key' }, { ...form, header: 'x-api-key' }),
    ).toEqual({});
  });
});
