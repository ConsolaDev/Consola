import { describe, expect, it } from 'vitest';
import type { McpConnection } from './mcpConnections';
import {
  agentServerWords,
  connectionMeta,
  factoryConnectionMeta,
  factoryNamer,
  grantsWords,
  MCP_HEALTH_LABELS,
  MCP_HEALTHS,
  shadowedWords,
  toolsReadWords,
} from './mcpConnectionMessages';

const connection: McpConnection = {
  connectionId: 'c-1',
  name: 'tracker',
  displayName: 'Tracker',
  url: 'https://mcp.sprocket.example/mcp',
  header: 'authorization',
  scheme: 'bearer',
  owner: { kind: 'workspace' },
  health: 'ok',
  tools: {
    names: [
      { name: 'list_issues', readOnly: true },
      { name: 'save_comment', readOnly: false },
    ],
    checkedAt: '2026-11-29T10:00:00.000Z',
    changed: false,
  },
  grants: [],
};

const nameOf = factoryNamer([
  { id: 'f-desk', name: 'Support Desk' },
  { id: 'f-call', name: 'On-Call' },
]);

describe('how a connection is said', () => {
  it('names factories, and one the page has not read as a factory', () => {
    expect(nameOf('f-desk')).toBe('Support Desk');
    expect(nameOf('f-gone')).toBe('a factory');
    expect(factoryNamer(null)('f-desk')).toBe('a factory');
  });

  it('says whose it is and what tools it has', () => {
    expect(connectionMeta(connection, nameOf)).toBe('MCP · workspace · 2 tools (1 read, 1 write)');
    expect(
      connectionMeta(
        { ...connection, owner: { kind: 'factory', factoryId: 'f-call' }, tools: null },
        nameOf,
      ),
    ).toBe('MCP · On-Call');
  });

  it('says who it is granted to, by name and in words', () => {
    expect(grantsWords(connection, nameOf)).toBe('Granted to no factory yet.');
    expect(
      grantsWords(
        {
          ...connection,
          grants: [
            { factoryId: 'f-desk', access: 'read' },
            { factoryId: 'f-call', access: 'write' },
          ],
        },
        nameOf,
      ),
    ).toBe('Granted to: On-Call (read and write), Support Desk (read)');
  });

  it('labels every health', () => {
    for (const health of MCP_HEALTHS) expect(MCP_HEALTH_LABELS[health]).not.toBe('');
  });

  it('lists what the relay read', () => {
    expect(toolsReadWords(connection.tools?.names ?? [])).toBe(
      'The relay read 2 tools (1 read, 1 write).',
    );
    expect(toolsReadWords([])).toBe('The relay read no tools: the server lists none.');
  });
});

describe('a factory’s view', () => {
  it('says whose a connection is and what the factory may do with it', () => {
    expect(factoryConnectionMeta({ ...connection, access: 'write', shadowed: false })).toBe(
      'The workspace’s · may read and write · 2 tools (1 read, 1 write)',
    );
    expect(
      factoryConnectionMeta({
        ...connection,
        owner: { kind: 'factory', factoryId: 'f-desk' },
        tools: null,
        access: 'read',
        shadowed: false,
      }),
    ).toBe('This factory’s own · may read');
  });

  it('says why a shadowed connection is not used', () => {
    expect(shadowedWords('linear')).toBe('Not used: this factory has its own `linear`.');
  });

  it('says what each server of an agent gives it', () => {
    expect(
      agentServerWords({
        name: 'linear',
        connectionId: 'c-1',
        tools: ['list_issues', 'get_issue'],
      }),
    ).toBe('2 tools: list_issues, get_issue');
    expect(agentServerWords({ name: 'linear', connectionId: 'c-1', tools: ['get_issue'] })).toBe(
      '1 tool: get_issue',
    );
    expect(agentServerWords({ name: 'linear', connectionId: null, tools: [] })).toBe(
      'Not connected',
    );
    expect(agentServerWords({ name: 'linear', connectionId: 'c-1', tools: [] })).toBe('No tools');
  });
});
