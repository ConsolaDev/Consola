import { describe, expect, it } from 'vitest';
import { CONSOLA_MARKETPLACE } from './brands';
import type { McpConnection } from './mcpConnections';
import { agentsGet } from './pluginGiven';
import type {
  AvailablePlugin,
  MarketplaceView,
  McpRow,
  PluginCarried,
  PluginSummary,
} from './plugins';
import {
  brandOfInstalled,
  brandOfListed,
  connectWords,
  foundWords,
  givesNothing,
  marketplaceFilters,
  mcpOfServer,
  notInstalled,
  searchInstalled,
  searchListed,
  serversToConnect,
  sourceRepository,
} from './pluginsBrowse';

const COMMIT = '4f1c2d3e4f5a6b7c8d9e0f1a2b3c4d5e6f7a8b9c';
const counts = { skills: 1, mcpServers: 0, agents: 0, commands: 0, hooks: 0 };

const available = (name: string, over: Partial<AvailablePlugin> = {}): AvailablePlugin => ({
  marketplaceId: 'm-1',
  name,
  title: name,
  description: '',
  keywords: [],
  source: { kind: 'path', path: `plugins/${name}` },
  installId: null,
  state: 'ready',
  commit: COMMIT,
  problem: null,
  counts,
  serverHosts: [],
  ...over,
});
const installed = (name: string, over: Partial<PluginSummary> = {}): PluginSummary => ({
  installId: `i-${name}`,
  name,
  title: name,
  description: '',
  marketplaceId: 'm-1',
  repository: 'sprocket/claude-code-marketplace',
  commit: COMMIT,
  installedAt: '2026-12-01T10:00:00.000Z',
  installedBy: 'p-1',
  updateAvailable: null,
  counts,
  problems: 0,
  ...over,
});
const marketplace = (marketplaceId: string, repository: string): MarketplaceView => ({
  marketplaceId,
  repository,
  title: marketplaceId,
  description: '',
  visibility: 'public',
  commit: COMMIT,
  readAt: '2026-12-01T10:00:00.000Z',
  pluginCount: 1,
  readCount: 1,
  problems: [],
  syncState: 'ok',
  syncWaiting: false,
  syncedAt: null,
  syncedCommit: null,
  syncProblem: null,
  nextSyncAt: null,
});
const server = (over: Partial<McpRow> = {}): McpRow => ({
  installId: 'i-tracker',
  plugin: 'Tracker',
  marketplace: 'm-1',
  name: 'tracker',
  transport: 'http',
  url: 'https://mcp.sprocket.example/mcp',
  headers: {},
  args: [],
  needs: [],
  connectable: true,
  ...over,
});
const names = (items: ReadonlyArray<{ name: string }>) => items.map((item) => item.name);

describe('what there is to install', () => {
  it('leaves out what is installed', () => {
    expect(names(notInstalled([available('a', { installId: 'i-a' }), available('b')]))).toEqual([
      'b',
    ]);
  });
});

describe('one search over both', () => {
  const list = [
    available('release-kit', { description: 'Writes the release notes after a review.' }),
    available('review-kit', { title: 'Review kit', category: 'quality', author: 'Sprocket' }),
    available('tracker', { keywords: ['issues', 'tickets'] }),
  ];

  it('reads the name, title, description, keywords, category and author', () => {
    expect(names(searchListed(list, 'ISSUES'))).toEqual(['tracker']);
    expect(names(searchListed(list, 'quality'))).toEqual(['review-kit']);
    expect(names(searchListed(list, 'sprocket kit'))).toEqual(['review-kit']);
    expect(names(searchListed(list, 'nothing'))).toEqual([]);
    expect(names(searchListed(list, ' '))).toEqual(names(list));
  });

  it('puts what its name matched first, and else keeps the order', () => {
    expect(names(searchListed(list, 'review'))).toEqual(['review-kit', 'release-kit']);
  });

  describe('of plugins that can, can’t yet, and can’t be installed', () => {
    const elsewhere = { kind: 'unsupported', message: 'It is an npm package.' } as const;
    const mixed = [
      available('kit-refused', { state: 'refused', problem: 'Its texts are over 4 MiB.' }),
      available('kit-pending', { state: 'pending', commit: null }),
      available('kit-ready'),
      available('tool-refused', { source: elsewhere, description: 'A kit.' }),
      available('tool-pending', { state: 'pending', commit: null, description: 'A kit.' }),
      available('tool-ready', { description: 'A kit.' }),
      available('kit-ready-too'),
      available('kit-installed', { installId: 'i-kit' }),
    ];

    it('puts first those that can, then those not read yet, then those that can’t, in their order', () => {
      expect(names(searchListed(mixed, ''))).toEqual([
        'kit-ready',
        'tool-ready',
        'kit-ready-too',
        'kit-installed',
        'kit-pending',
        'tool-pending',
        'kit-refused',
        'tool-refused',
      ]);
    });

    it('keeps that order among those a search named, and among the rest', () => {
      expect(names(searchListed(mixed, 'kit'))).toEqual([
        'kit-ready',
        'kit-ready-too',
        'kit-installed',
        'kit-pending',
        'kit-refused',
        'tool-ready',
        'tool-pending',
        'tool-refused',
      ]);
    });

    it('leaves the list it was given as it was', () => {
      const before = names(mixed);
      searchListed(mixed, '');
      expect(names(mixed)).toEqual(before);
    });
  });

  it('reads an installed plugin with what its marketplace says of it', () => {
    const plugins = [installed('tracker'), installed('release-kit')];
    const entries = [
      available('tracker', { installId: 'i-tracker', keywords: ['tickets'] }),
      available('release-kit', { installId: 'i-release-kit', author: 'Ada' }),
    ];
    expect(names(searchInstalled(plugins, entries, ''))).toEqual(['release-kit', 'tracker']);
    expect(names(searchInstalled(plugins, entries, 'tickets'))).toEqual(['tracker']);
    expect(names(searchInstalled(plugins, entries, 'ada'))).toEqual(['release-kit']);
    expect(names(searchInstalled(plugins, [], 'tracker'))).toEqual(['tracker']);
  });

  it('says what it found', () => {
    expect(foundWords('', 1, 2)).toBeNull();
    expect(foundWords('kit', 1, 2)).toBe('1 installed plugin and 2 available plugins.');
    expect(foundWords('kit', 0, 0)).toBe('No plugin matches.');
  });
});

describe('marketplaceFilters', () => {
  it('counts each marketplace’s plugins, and is nothing when there is no choice', () => {
    const both = [marketplace('m-1', 'sprocket/a'), marketplace('m-2', 'sprocket/b')];
    const plugins = [available('a'), available('b'), available('c', { marketplaceId: 'm-2' })];
    expect(marketplaceFilters(both, plugins)).toEqual([
      { marketplaceId: 'm-1', title: 'm-1', count: 2 },
      { marketplaceId: 'm-2', title: 'm-2', count: 1 },
    ]);
    expect(marketplaceFilters(both, plugins.slice(0, 2))).toEqual([]);
    expect(marketplaceFilters([], [])).toEqual([]);
  });
});

describe('whose logo a plugin wears', () => {
  const consola = marketplace('m-1', CONSOLA_MARKETPLACE);
  const anyones = marketplace('m-1', 'sprocket/claude-code-marketplace');
  const elsewhere = { kind: 'github', repository: 'stripe/agent-toolkit', sha: COMMIT } as const;

  it('is asked of its marketplace and where its files are', () => {
    expect(brandOfListed(available('jira'), consola)?.id).toBe('jira');
    expect(brandOfListed(available('jira'), anyones)).toBeNull();
    expect(brandOfListed(available('pay', { source: elsewhere }), consola)?.id).toBe('stripe');
    expect(brandOfListed(available('pay', { source: elsewhere }), anyones)).toBeNull();
    expect(brandOfListed(available('jira'), null)).toBeNull();
  });

  it('is an installed one’s too', () => {
    const view = (held: MarketplaceView) => ({
      marketplaces: [held],
      components: {
        skills: [],
        agents: [],
        commands: [],
        hooks: [],
        mcpServers: [server({ url: 'https://mcp.notion.com/mcp' })],
      },
    });
    const plugin = installed('tracker');
    expect(brandOfInstalled(plugin, view(consola))?.id).toBe('notion');
    expect(brandOfInstalled(plugin, view(anyones))).toBeNull();
    expect(brandOfInstalled({ ...plugin, marketplaceId: 'gone' }, view(consola))).toBeNull();
  });

  it('is no listed plugin’s for its servers’ hosts where a server has no certain one', () => {
    const at = (mcpServers: number, hosts: string[]) =>
      brandOfListed(
        available('tracker', { counts: { ...counts, mcpServers }, serverHosts: hosts }),
        consola,
      )?.id ?? null;
    expect(at(1, ['mcp.notion.com'])).toBe('notion');
    expect(at(2, ['mcp.intercom.com', 'mcp.eu.intercom.com'])).toBe('intercom');
    // One more server than hosts: a program, or an address with a part of its host to fill in. Two
    // servers at one host look the same from here, so they wear a letter too.
    expect(at(2, ['mcp.notion.com'])).toBeNull();
    expect(
      brandOfListed(
        available('tracker', { counts: null, serverHosts: ['mcp.notion.com'] }),
        consola,
      ),
    ).toBeNull();
  });

  it('is an installed one’s only when every one of its servers is at the vendor’s host', () => {
    const at = (...servers: Array<ReturnType<typeof server>>) =>
      brandOfInstalled(installed('tracker'), {
        marketplaces: [consola],
        components: { skills: [], agents: [], commands: [], hooks: [], mcpServers: servers },
      })?.id ?? null;
    const notion = server({ url: 'https://mcp.notion.com/mcp' });
    expect(at(notion, server({ name: 'two', url: 'https://mcp.notion.com/sse' }))).toBe('notion');
    expect(at(notion, server({ name: 'local', transport: 'stdio', url: undefined }))).toBeNull();
    expect(
      at(notion, server({ name: 'own', url: 'https://${TENANT}.sprocket.example/mcp' })),
    ).toBeNull();
    // Another plugin's servers are no part of it.
    expect(
      at(
        notion,
        server({ installId: 'i-other', name: 'local', transport: 'stdio', url: undefined }),
      ),
    ).toBe('notion');
  });

  it('reads no repository where Consola can’t', () => {
    expect(sourceRepository({ kind: 'unsupported', message: 'npm' }, consola)).toBeNull();
    expect(sourceRepository({ kind: 'path', path: 'x' }, consola)).toBe(CONSOLA_MARKETPLACE);
  });
});

describe('the servers an installed plugin waits for', () => {
  const connection = { name: 'tracker', url: 'https://mcp.sprocket.example/mcp' } as McpConnection;

  it('are those with no connection that could have one', () => {
    const rows = [
      server(),
      server(),
      server({ name: 'local', transport: 'stdio', url: undefined, connectable: false }),
      server({ installId: 'i-other', name: 'other' }),
    ];
    expect(serversToConnect('i-tracker', rows, [])).toEqual(['tracker']);
    expect(serversToConnect('i-tracker', rows, [connection])).toEqual([]);
    expect(serversToConnect('i-tracker', rows, null)).toEqual([]);
  });

  it('open on the MCPs page: themselves, or their connection once there is one', () => {
    const { installId: _, ...part } = server();
    expect(mcpOfServer('i-tracker', part, [])).toEqual({
      connected: false,
      route: { kind: 'plugin', installId: 'i-tracker', server: 'tracker' },
    });
    expect(mcpOfServer('i-tracker', part, null)?.connected).toBe(false);
    expect(mcpOfServer('i-tracker', part, [{ ...connection, connectionId: 'c-1' }])).toEqual({
      connected: true,
      route: { kind: 'connection', connectionId: 'c-1' },
    });
    const program = { ...part, transport: 'stdio' as const, url: undefined, connectable: false };
    expect(mcpOfServer('i-tracker', program, [])).toBeNull();
  });

  it('are said in a few words', () => {
    expect(connectWords(['ji\nra'])).toBe('Connect ji ra to use it');
    expect(connectWords([])).toBeNull();
    expect(connectWords(['jira'])).toBe('Connect jira to use it');
    expect(connectWords(['jira', 'notion'])).toBe('Connect jira and notion to use them');
    expect(connectWords(['a', 'b', 'c'])).toBe('Connect 3 MCP servers to use them');
  });
});

describe('givesNothing', () => {
  const file = { path: 'SKILL.md', sha256: '0', text: 'x', characters: 1 };
  const carried = (over: Partial<PluginCarried> = {}): PluginCarried => ({
    digest: 'd',
    refused: null,
    characters: 0,
    skills: [],
    shared: [],
    ...over,
  });

  it('is true only with no file for agents and no server to connect', () => {
    expect(givesNothing({ carried: carried(), mcpServers: [] })).toBe(true);
    expect(givesNothing({ carried: carried({ shared: [file] }), mcpServers: [] })).toBe(false);
    expect(
      givesNothing({ carried: carried({ shared: [file], refused: 'Too much.' }), mcpServers: [] }),
    ).toBe(true);
    expect(givesNothing({ carried: carried(), mcpServers: [server()] })).toBe(false);
    const program = server({ transport: 'stdio', url: undefined, connectable: false });
    expect(givesNothing({ carried: carried(), mcpServers: [program] })).toBe(true);
  });

  it('what agents get of plugins together is files first, then servers, then nothing', () => {
    const empty = { carried: carried(), mcpServers: [] };
    const named = { carried: carried(), mcpServers: [server()] };
    const filed = { carried: carried({ shared: [file] }), mcpServers: [] };
    expect(agentsGet([])).toEqual({ kind: 'nothing' });
    expect(agentsGet([empty])).toEqual({ kind: 'nothing' });
    expect(agentsGet([named, empty])).toEqual({ kind: 'servers', count: 1 });
    // A plugin it needs may bring the instructions.
    expect(agentsGet([named, filed])).toEqual({ kind: 'files' });
  });
});
