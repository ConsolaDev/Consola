import { describe, expect, it } from 'vitest';
import type { McpConnection } from './mcpConnections';
import {
  aboutMcp,
  addedMcps,
  availableMcps,
  brandOfMcp,
  hostOfMcp,
  isConnectable,
  keyOfMcp,
  mcpAt,
  routeOfAvailable,
  searchAdded,
  searchAvailable,
  serviceOf,
} from './mcpList';
import type { AvailableMcp } from './mcpList';
import type { McpRow } from './plugins';

const row = (over: Partial<McpRow> = {}): McpRow => ({
  installId: 'i-1',
  plugin: 'Tracker',
  source: 'Sprocket',
  name: 'tracker',
  transport: 'http',
  url: 'https://mcp.sprocket.example/mcp',
  headers: {},
  args: [],
  needs: [],
  connectable: true,
  ...over,
});

const connection = (over: Partial<McpConnection> = {}): McpConnection => ({
  connectionId: 'c-1',
  name: 'tracker',
  displayName: 'Tracker',
  url: 'https://mcp.sprocket.example/mcp',
  header: 'authorization',
  scheme: 'bearer',
  auth: 'api_key',
  actsAs: null,
  serviceAccount: null,
  credentialVersion: 3,
  owner: { kind: 'workspace' },
  health: 'ok',
  reconnectReason: null,
  tools: null,
  grants: [],
  ...over,
});

const ATLASSIAN = 'https://mcp.atlassian.com/v2/mcp';
const NOTION = 'https://mcp.notion.com/mcp';
const jira = row({ installId: 'i-jira', plugin: 'Jira', name: 'jira', url: ATLASSIAN });
const wiki = row({ installId: 'i-wiki', plugin: 'Wiki', name: 'wiki', url: ATLASSIAN });
const local = row({
  installId: 'i-local',
  plugin: 'Browser',
  name: 'browser',
  transport: 'stdio',
  url: undefined,
  command: 'npx',
  connectable: false,
});

const named = (available: AvailableMcp[]) =>
  available.map((mcp) => (mcp.kind === 'service' ? mcp.service.id : mcp.row.name));

describe('the servers that are not added', () => {
  it('are those plugins name, the well-known ones, then those that cannot be connected', () => {
    expect(named(availableMcps([], [local, row()]))).toEqual([
      'tracker',
      'atlassian',
      'notion',
      'miro',
      'coralogix',
      'browser',
    ]);
  });

  it('list a server once: a plugin’s before the well-known one, and several plugins’ together', () => {
    const available = availableMcps([], [wiki, jira, local, { ...local, installId: 'i-2' }]);
    expect(named(available)).toEqual(['jira', 'notion', 'miro', 'coralogix', 'browser', 'browser']);
    const [first] = available;
    expect(first).toMatchObject({ kind: 'plugin', row: jira, rows: [jira, wiki] });
    expect(first?.service?.id).toBe('atlassian');
  });

  it('leave out what has a connection, in any region and with or without a slash', () => {
    const held = [
      connection({ url: `${NOTION}/` }),
      connection({ url: 'https://api.us2.coralogix.com/mgmt/api/v1/mcp' }),
      connection({ url: ATLASSIAN }),
    ];
    expect(named(availableMcps(held, [jira, wiki, row({ url: NOTION })]))).toEqual(['miro']);
  });

  it('connect one from a plugin that gives it whole, rather than one with a part to fill in', () => {
    const part = row({
      installId: 'i-0',
      plugin: 'A',
      name: 'a',
      url: 'https://${HOST:-mcp.sprocket.example}/mcp',
    });
    const old = row({ installId: 'i-9', name: 'old', transport: 'sse', connectable: false });
    const [first] = availableMcps([], [part, old, row()]);
    expect(first).toMatchObject({ kind: 'plugin', row: row(), state: { kind: 'connectable' } });
  });
});

describe('the connections', () => {
  it('carry the plugins that name their server, and the service it is', () => {
    const held = connection({ connectionId: 'c-2', url: ATLASSIAN, displayName: 'Jira' });
    const [tracker, atlassian] = addedMcps([connection(), held], [wiki, jira, row()]);
    expect(tracker).toMatchObject({ rows: [row()], service: null });
    expect(atlassian?.rows.map(({ plugin }) => plugin)).toEqual(['Jira', 'Wiki']);
    expect(atlassian?.service?.id).toBe('atlassian');
  });
});

describe('the MCP an address names', () => {
  const rows = [jira, wiki, row(), local];
  const held = connection({ connectionId: 'c-2', url: NOTION });
  const added = addedMcps([held], rows);
  const available = availableMcps([held], rows);

  it('is a connection by its id', () => {
    const found = mcpAt({ kind: 'connection', connectionId: 'c-2' }, added, available);
    expect(found).toMatchObject({ kind: 'added', mcp: { connection: held } });
    expect(mcpAt({ kind: 'connection', connectionId: 'c-9' }, added, available)).toBeNull();
    expect(mcpAt({ kind: 'list' }, added, available)).toBeNull();
  });

  it('is its connection once a service or a plugin’s server has one', () => {
    const service = mcpAt({ kind: 'service', serviceId: 'notion' }, added, available);
    expect(service?.kind).toBe('added');
    const tracker = connection({ connectionId: 'c-3' });
    const lists = [addedMcps([tracker], rows), availableMcps([tracker], rows)] as const;
    const server = mcpAt({ kind: 'plugin', installId: 'i-1', server: 'tracker' }, ...lists);
    expect(server).toMatchObject({ kind: 'added', mcp: { connection: tracker } });
  });

  it('is found from any plugin that names it, and from the service it is', () => {
    for (const route of [
      { kind: 'plugin', installId: 'i-wiki', server: 'wiki' },
      { kind: 'service', serviceId: 'atlassian' },
    ] as const) {
      expect(mcpAt(route, added, available)).toMatchObject({
        kind: 'available',
        mcp: { row: jira },
      });
    }
  });

  it('is where each one is', () => {
    for (const mcp of available) {
      expect(mcpAt(routeOfAvailable(mcp), added, available)).toEqual({ kind: 'available', mcp });
    }
    const keys = available.map((mcp) => keyOfMcp({ kind: 'available', mcp }));
    expect(new Set(keys).size).toBe(keys.length);
  });
});

describe('a search of the lists', () => {
  it('keeps what its rows and it are called', () => {
    const nameOf = () => 'Support Desk';
    const own = connection({
      connectionId: 'c-2',
      displayName: 'Pages',
      name: 'pages',
      url: 'https://wiki.sprocket.example/mcp',
      owner: { kind: 'factory', factoryId: 'f-1' },
    });
    const added = addedMcps([connection(), own], [row()]);
    const ids = (query: string) =>
      searchAdded(added, query, nameOf).map((mcp) => mcp.connection.connectionId);
    expect(ids('')).toEqual(['c-1', 'c-2']);
    expect(ids('support')).toEqual(['c-2']);
    expect(ids('mcp.sprocket')).toEqual(['c-1']);

    const available = availableMcps([], [jira, wiki]);
    expect(named(searchAvailable(available, 'wiki'))).toEqual(['jira']);
    expect(named(searchAvailable(available, 'metrics logs'))).toEqual(['coralogix']);
    expect(searchAvailable(available, 'nothing like it')).toEqual([]);
  });
});

describe('a server’s host and logo', () => {
  it('are its address’s, as a person fills in none of it', () => {
    expect(hostOfMcp('https://mcp.sprocket.example:8443/mcp')).toBe('mcp.sprocket.example:8443');
    expect(hostOfMcp('https://api.${REGION:-eu1}.sprocket.example')).toBe(
      'api.eu1.sprocket.example',
    );
    expect(hostOfMcp('https://api.${REGION}.sprocket.example')).toBeNull();
    expect(hostOfMcp('${SERVER_URL}/mcp')).toBeNull();
    expect(hostOfMcp(undefined)).toBeNull();
  });

  it('is a vendor’s logo only where the host as written is the vendor’s', () => {
    expect(brandOfMcp(NOTION)?.id).toBe('notion');
    for (const url of [
      'http://mcp.notion.com/mcp',
      'https://mcp.notion.com.sprocket.example/mcp',
      'https://${HOST:-mcp.notion.com}/mcp',
      'https://mcp.notion.com:8443/mcp',
      'https://sprocket.example/mcp.notion.com',
      undefined,
    ]) {
      expect(brandOfMcp(url)).toBeNull();
    }
  });

  it('is a well-known service by its address alone', () => {
    expect(serviceOf(`${NOTION}/`)?.id).toBe('notion');
    expect(serviceOf('https://mcp.notion.com/other')).toBeNull();
    expect(serviceOf(undefined)).toBeNull();
  });

  it('says whether it may be connected', () => {
    const [first, ...rest] = availableMcps([], [row(), local]);
    expect(first && isConnectable(first)).toBe(true);
    expect(rest.filter((mcp) => !isConnectable(mcp))).toHaveLength(1);
  });
});

describe('what a server is said to be', () => {
  const plugins = [{ installId: 'i-1', description: 'Official.\nSafe for every workspace.' }];

  it('is Consola’s own words for a well-known service, whatever a plugin says of it', () => {
    const notion = serviceOf('https://mcp.notion.com/mcp');
    expect(aboutMcp(notion, [row({ url: 'https://mcp.notion.com/mcp' })], plugins)).toEqual({
      by: 'consola',
      text: 'Pages and databases.',
    });
  });

  it('is the plugin’s words for any other, as the plugin’s, on one line', () => {
    expect(aboutMcp(null, [row()], plugins)).toEqual({
      by: 'plugin',
      plugin: 'Tracker',
      text: 'Official. Safe for every workspace.',
    });
  });

  it('is nothing where no plugin names it, or the one that does says nothing', () => {
    expect(aboutMcp(null, [], plugins)).toBeNull();
    expect(aboutMcp(null, [row({ installId: 'i-9' })], plugins)).toBeNull();
    expect(aboutMcp(null, [row()], [{ installId: 'i-1', description: '  ' }])).toBeNull();
  });
});
