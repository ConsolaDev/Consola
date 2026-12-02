import { describe, expect, it } from 'vitest';
import type { McpConnection } from './mcpConnections';
import {
  bringsNothing,
  changesBetween,
  checkMarketplace,
  commitUrl,
  connectionOf,
  countsOf,
  describe as describeText,
  entryState,
  matchesSearch,
  mcpPrefill,
  NAME_SHOWN_MAX,
  noNames,
  notUsedYet,
  oneLine,
  pluginServerState,
  previewOffers,
  refProblem,
  repositoryOf,
  repositoryUrl,
  rowKey,
  searchEntries,
  shortCommit,
  sortHooks,
  sortPlugins,
  sortRows,
  suggestionsLeft,
  textOf,
  textPath,
} from './plugins';
import type {
  HookPart,
  MarketplaceEntry,
  McpPart,
  PluginPartsHeld,
  PluginSummary,
  SkillPart,
} from './plugins';

const COMMIT = '4f1c2d3e4f5a6b7c8d9e0f1a2b3c4d5e6f7a8b9c';

const skill = (name: string, personOnly = false): SkillPart => ({
  name,
  description: `How to ${name}.`,
  path: `skills/${name}`,
  personOnly,
  files: [`skills/${name}/SKILL.md`],
  text: `# ${name}`,
});
const server = (over: Partial<McpPart> = {}): McpPart => ({
  name: 'tracker',
  transport: 'http',
  url: 'https://mcp.sprocket.example/mcp',
  headers: {},
  args: [],
  needs: [],
  connectable: true,
  ...over,
});
const hook = (over: Partial<HookPart> = {}): HookPart => ({
  event: 'PostToolUse',
  matcher: 'Edit',
  type: 'command',
  command: 'pnpm format',
  ...over,
});
const held = (over: Partial<PluginPartsHeld> = {}): PluginPartsHeld => ({
  skills: [],
  mcpServers: [],
  agents: [],
  commands: [],
  hooks: [],
  ...over,
});
const entry = (over: Partial<MarketplaceEntry> = {}): MarketplaceEntry => ({
  name: 'review-kit',
  title: 'Review kit',
  description: 'Reviews a pull request the way Sprocket does.',
  keywords: ['review', 'quality'],
  source: { kind: 'path', path: 'plugins/review-kit' },
  installId: null,
  ...over,
});
const connection: McpConnection = {
  connectionId: 'c-1',
  name: 'tracker',
  displayName: 'Tracker',
  url: 'https://mcp.sprocket.example/mcp/',
  header: 'authorization',
  scheme: 'bearer',
  owner: { kind: 'workspace' },
  health: 'ok',
  tools: null,
  grants: [],
};

describe('oneLine', () => {
  it('puts someone else’s text on one line, with nothing in it that hides or reorders', () => {
    expect(oneLine('  Review\n\n  kit\t2 ')).toBe('Review kit 2');
    expect(oneLine(`re${String.fromCharCode(0x202e)}view`)).toBe('review');
    expect(oneLine(`a${String.fromCharCode(0x200b)}b${String.fromCharCode(7)}c`)).toBe('abc');
    expect(oneLine(`a${String.fromCharCode(0x2028)}b`)).toBe('a b');
  });

  it('cuts a long one, by character', () => {
    expect(oneLine('x'.repeat(NAME_SHOWN_MAX))).toHaveLength(NAME_SHOWN_MAX);
    const cut = oneLine('x'.repeat(NAME_SHOWN_MAX + 1));
    expect(cut).toHaveLength(NAME_SHOWN_MAX);
    expect(cut.endsWith('…')).toBe(true);
    expect(oneLine('🧩🧩🧩', 2)).toBe('🧩…');
    expect(describeText('a\nb')).toBe('a b');
  });
});

describe('repositoryOf', () => {
  it.each([
    ['sprocket/claude-code-marketplace', 'sprocket/claude-code-marketplace'],
    ['  sprocket/market.place_1 ', 'sprocket/market.place_1'],
    ['https://github.com/sprocket/claude-code-marketplace', 'sprocket/claude-code-marketplace'],
    ['https://github.com/sprocket/marketplace.git', 'sprocket/marketplace'],
    ['http://www.github.com/sprocket/marketplace/', 'sprocket/marketplace'],
    ['github.com/sprocket/marketplace/tree/main?x#y', 'sprocket/marketplace'],
    ['git@github.com:sprocket/marketplace.git', 'sprocket/marketplace'],
  ])('reads %s', (typed, repository) => {
    expect(repositoryOf(typed)).toBe(repository);
  });

  it.each([
    '',
    'sprocket',
    'sprocket/',
    '/marketplace',
    'sprocket/market/place',
    'sprocket/..',
    '-sprocket/marketplace',
    'sprocket/market place',
    'https://gitlab.example/sprocket/marketplace',
    'git@gitlab.example:sprocket/marketplace.git',
  ])('refuses %j', (typed) => {
    expect(repositoryOf(typed)).toBeNull();
  });
});

describe('the Add marketplace form', () => {
  it('names what is wrong, and nothing when it can be sent', () => {
    expect(checkMarketplace({ repository: 'sprocket/marketplace', ref: '' })).toEqual({});
    expect(checkMarketplace({ repository: 'sprocket', ref: 'a b' })).toEqual({
      repository: expect.stringContaining('GitHub repository'),
      ref: expect.stringContaining('no spaces'),
    });
  });

  it('takes a branch, a tag or a commit, or none', () => {
    for (const ref of ['', ' main ', 'release/2', 'v1.2.0', COMMIT]) {
      expect(refProblem(ref), ref).toBeNull();
    }
    expect(refProblem('x'.repeat(251))).not.toBeNull();
  });
});

describe('links to GitHub', () => {
  it('are only to a repository and a commit that are ones', () => {
    expect(shortCommit(COMMIT)).toBe('4f1c2d3');
    expect(repositoryUrl('sprocket/marketplace')).toBe('https://github.com/sprocket/marketplace');
    expect(repositoryUrl('https://github.com/sprocket/marketplace')).toBeNull();
    expect(repositoryUrl('sprocket/../x')).toBeNull();
    expect(commitUrl('sprocket/marketplace', COMMIT)).toBe(
      `https://github.com/sprocket/marketplace/commit/${COMMIT}`,
    );
    expect(commitUrl('sprocket/marketplace', 'main')).toBeNull();
  });
});

describe('suggestionsLeft', () => {
  it('leaves out what the workspace added, whatever its case', () => {
    const suggested = [
      { repository: 'Sprocket/Marketplace', title: 'A', description: '' },
      { repository: 'sprocket/other', title: 'B', description: '' },
    ];
    const added = {
      marketplaceId: 'm-1',
      repository: 'sprocket/marketplace',
      title: 'A',
      description: '',
      visibility: 'public' as const,
      commit: COMMIT,
      readAt: '2026-12-01T10:00:00.000Z',
      pluginCount: 1,
      problems: [],
    };
    expect(suggestionsLeft({ suggested, marketplaces: [added] }).map((s) => s.title)).toEqual([
      'B',
    ]);
  });
});

describe('what a plugin brings', () => {
  it('is counted, and what does nothing in Consola yet is counted apart', () => {
    const parts = held({
      skills: [skill('review'), skill('release', true)],
      mcpServers: [server(), server({ name: 'local', transport: 'stdio', connectable: false })],
      hooks: [hook()],
      agents: [{ name: 'reader', description: '', path: 'agents/reader.md', text: '' }],
    });
    expect(countsOf(parts)).toEqual({
      skills: 2,
      mcpServers: 2,
      agents: 1,
      commands: 0,
      hooks: 1,
    });
    expect(notUsedYet(parts)).toEqual({
      personOnly: 1,
      stdio: 1,
      agents: 1,
      commands: 0,
      hooks: 1,
    });
    expect(bringsNothing(countsOf(parts))).toBe(false);
    expect(bringsNothing(countsOf(held()))).toBe(true);
  });

  it('changes by what an update adds and takes away', () => {
    const changes = changesBetween(
      held({ skills: [skill('review'), skill('old')], hooks: [hook()] }),
      held({ skills: [skill('review'), skill('new')], hooks: [hook({ command: 'pnpm lint' })] }),
    );
    expect(changes.added.skills).toEqual(['new']);
    expect(changes.removed.skills).toEqual(['old']);
    expect(changes.added.hooks).toEqual(['PostToolUse Edit pnpm lint']);
    expect(changes.removed.hooks).toEqual(['PostToolUse Edit pnpm format']);
    const same = changesBetween(held({ skills: [skill('a')] }), held({ skills: [skill('a')] }));
    expect(noNames(same.added) && noNames(same.removed)).toBe(true);
    expect(noNames(changes.added)).toBe(false);
  });

  it('can be installed, updated, or neither', () => {
    expect(previewOffers({ installId: null, installedCommit: null, commit: COMMIT })).toBe(
      'install',
    );
    expect(previewOffers({ installId: 'i-1', installedCommit: COMMIT, commit: COMMIT })).toBe(
      'nothing',
    );
    expect(previewOffers({ installId: 'i-1', installedCommit: 'old', commit: COMMIT })).toBe(
      'update',
    );
  });
});

describe('lists', () => {
  it('sort by name, then by plugin', () => {
    const row = (name: string, plugin: string) => ({ name, plugin });
    expect(
      sortRows([row('b', 'x'), row('A', 'z'), row('a', 'y')]).map((r) => `${r.name}${r.plugin}`),
    ).toEqual(['ay', 'Az', 'bx']);
    expect(
      sortHooks([
        { event: 'Stop', plugin: 'a' },
        { event: 'PreToolUse', plugin: 'b' },
      ])[0]?.event,
    ).toBe('PreToolUse');
    const plugin = (title: string) => ({ title }) as PluginSummary;
    expect(sortPlugins([plugin('kit 10'), plugin('kit 2')]).map((p) => p.title)).toEqual([
      'kit 2',
      'kit 10',
    ]);
  });

  it('keep what a search names, each word somewhere', () => {
    expect(matchesSearch('', ['a'])).toBe(true);
    expect(matchesSearch('  REVIEW sprocket ', ['Review kit', undefined, 'by sprocket'])).toBe(
      true,
    );
    expect(matchesSearch('review nothing', ['Review kit'])).toBe(false);
    const entries = [entry(), entry({ name: 'notes', title: 'Notes', keywords: ['writing'] })];
    expect(searchEntries(entries, 'writing').map((e) => e.name)).toEqual(['notes']);
    expect(searchEntries(entries, 'quality').map((e) => e.name)).toEqual(['review-kit']);
    expect(searchEntries(entries, '')).toHaveLength(2);
  });

  it('tell rows of one name apart', () => {
    const row = { installId: 'i-1', path: 'skills/a', name: 'a' };
    expect(rowKey(row)).not.toBe(rowKey({ ...row, installId: 'i-2' }));
    expect(rowKey(row)).not.toBe(rowKey({ ...row, path: 'skills/b' }));
  });
});

describe('entryState', () => {
  it('is installed, unsupported or offered', () => {
    expect(entryState(entry())).toEqual({ kind: 'offered' });
    expect(entryState(entry({ installId: 'i-1' }))).toEqual({
      kind: 'installed',
      installId: 'i-1',
    });
    expect(entryState(entry({ source: { kind: 'unsupported', message: 'npm' } }))).toEqual({
      kind: 'unsupported',
      message: 'npm',
    });
  });
});

describe('a row’s text', () => {
  it('is the file the plugin holds at the row’s place', () => {
    const detail = {
      skills: [skill('review')],
      agents: [{ name: 'reader', description: '', path: 'agents/reader.md', text: 'Read.' }],
      commands: [],
    };
    expect(textOf(detail, 'skills', { path: 'skills/review', name: 'review' })).toEqual({
      path: 'skills/review/SKILL.md',
      text: '# review',
    });
    expect(textOf(detail, 'agents', { path: 'agents/reader.md', name: 'reader' })).toEqual({
      path: 'agents/reader.md',
      text: 'Read.',
    });
    expect(textOf(detail, 'commands', { path: 'commands/x.md', name: 'x' })).toBeNull();
    expect(textPath('skills', { path: '' })).toBe('SKILL.md');
  });
});

describe('a plugin’s MCP server', () => {
  it('is connected when a connection reaches its address, slash or not', () => {
    expect(connectionOf(server(), [connection])).toBe(connection);
    expect(connectionOf(server({ url: 'https://other.sprocket.example/' }), [connection])).toBeNull();
    expect(connectionOf(server({ url: undefined }), [connection])).toBeNull();
    expect(connectionOf(server(), null)).toBeNull();
  });

  it('says where it stands', () => {
    expect(pluginServerState(server(), [connection])).toEqual({ kind: 'connected', connection });
    expect(pluginServerState(server(), [])).toEqual({ kind: 'connectable' });
    expect(
      pluginServerState(server({ transport: 'stdio', connectable: false, url: undefined }), []),
    ).toEqual({ kind: 'stdio' });
    expect(
      pluginServerState(
        server({ transport: 'incomplete', connectable: false, url: undefined }),
        null,
      ),
    ).toEqual({ kind: 'incomplete' });
    expect(
      pluginServerState(server({ url: 'http://mcp.sprocket.example', connectable: false }), []),
    ).toEqual({ kind: 'address' });
  });

  it('fills in the dialog: its name, its address and the header its key goes in', () => {
    expect(mcpPrefill(server({ name: 'Sprocket Tracker' }))).toEqual({
      displayName: 'Sprocket Tracker',
      name: 'sprocket-tracker',
      url: 'https://mcp.sprocket.example/mcp',
      header: '',
      scheme: 'bearer',
    });
    expect(mcpPrefill(server({ headers: { Authorization: 'Bearer ${TOKEN}' } }))).toMatchObject({
      header: '',
      scheme: 'bearer',
    });
    expect(mcpPrefill(server({ headers: { 'X-Api-Key': '${KEY}' } }))).toMatchObject({
      header: 'x-api-key',
      scheme: 'raw',
    });
    expect(mcpPrefill(server({ headers: { Authorization: '${TOKEN}' } }))).toMatchObject({
      header: 'authorization',
      scheme: 'raw',
    });
    // Two headers to fill, or a value the plugin wrote itself: the person says which is the key's.
    expect(
      mcpPrefill(server({ headers: { 'X-A': '${A}', 'X-B': '${B}' } })),
    ).toMatchObject({ header: '', scheme: 'bearer' });
    expect(mcpPrefill(server({ headers: { 'X-Team': 'sprocket' } }))).toMatchObject({
      header: '',
      scheme: 'bearer',
    });
  });
});
