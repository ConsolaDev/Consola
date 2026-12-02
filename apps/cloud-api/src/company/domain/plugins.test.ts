import type { MarketplaceEntry, Plugin, PluginMcpServer } from '@consola/factory-spec';
import { describe, expect, it } from 'vitest';
import {
  changesBetween,
  connectable,
  dependencyState,
  mayReadMarketplace,
  neededBy,
  placeOf,
  readRef,
  readRepository,
  SUGGESTED_MARKETPLACES,
  updateOf,
  webAddress,
} from './plugins.js';
import type { PluginInstall, StoredMarketplace } from './plugins.js';

const SHA = 'a'.repeat(40);
const OTHER = 'b'.repeat(40);

const plugin = (over: Partial<Plugin> = {}): Plugin => ({
  name: 'review-kit',
  description: 'Reviews.',
  keywords: [],
  dependencies: [],
  skills: [],
  commands: [],
  agents: [],
  mcpServers: [],
  hooks: [],
  unused: [],
  problems: [],
  ...over,
});

const entry = (name: string, source: MarketplaceEntry['source']): MarketplaceEntry => ({
  name,
  description: '',
  keywords: [],
  source,
  manifest: {},
});

const marketplace = (over: Partial<StoredMarketplace> = {}): StoredMarketplace => ({
  workspaceId: 'acme',
  marketplaceId: 'm1',
  repository: 'sprocket/claude-code-marketplace',
  repositoryId: 7,
  ref: null,
  private: false,
  commit: SHA,
  readAt: '2026-12-02T09:00:00.000Z',
  marketplace: {
    name: 'sprocket-tools',
    description: '',
    plugins: [
      entry('review-kit', { kind: 'path', path: 'plugins/review-kit' }),
      entry('diff-tools', { kind: 'path', path: 'plugins/diff-tools' }),
      entry('packaged', { kind: 'unsupported', message: 'It is an npm package.' }),
    ],
  },
  problems: [],
  latest: {},
  addedBy: 'ana',
  addedAt: '2026-12-02T09:00:00.000Z',
  ...over,
});

const install = (over: Partial<PluginInstall> = {}): PluginInstall => ({
  workspaceId: 'acme',
  installId: 'i1',
  marketplaceId: 'm1',
  name: 'review-kit',
  repository: 'sprocket/claude-code-marketplace',
  commit: SHA,
  path: 'plugins/review-kit',
  digest: 'digest-1',
  plugin: plugin(),
  installedBy: 'ana',
  installedAt: '2026-12-02T09:00:00.000Z',
  ...over,
});

describe('a repository as a person types it', () => {
  it.each([
    ['sprocket/claude-code-marketplace', 'sprocket/claude-code-marketplace'],
    [' https://github.com/Sprocket/tools.git ', 'Sprocket/tools'],
    ['https://www.github.com/sprocket/tools/', 'sprocket/tools'],
  ])('reads %j as %j', (typed, read) => {
    expect(readRepository(typed)).toBe(read);
  });

  it.each([
    '',
    'sprocket',
    'a/b/c',
    'sprocket/..',
    '-sprocket/tools',
    'https://gitlab.com/sprocket/tools',
    'http://github.com/sprocket/tools',
    'https://github.com/sprocket/tools?tab=readme',
  ])('refuses %j', (typed) => {
    expect(readRepository(typed)).toBeNull();
  });

  it('reads no ref as the default branch, and refuses one git would not take', () => {
    expect(readRef(undefined)).toEqual({ ok: true, ref: null });
    expect(readRef('  ')).toEqual({ ok: true, ref: null });
    expect(readRef('release/2.0')).toEqual({ ok: true, ref: 'release/2.0' });
    for (const ref of ['..', '-x', 'a b', 'x/../y', 'x/', 'a~1', 'a@{1}']) {
      expect(readRef(ref)).toMatchObject({ ok: false });
    }
  });
});

describe('where a plugin is', () => {
  it('is the marketplace’s own repository for a folder of it, at its commit', () => {
    expect(placeOf(marketplace(), entry('x', { kind: 'path', path: 'plugins/x' }))).toEqual({
      kind: 'own',
      sha: SHA,
      ref: null,
      path: 'plugins/x',
    });
  });

  it('is the own repository for an entry naming it in another case, at what the entry says', () => {
    const named = entry('x', {
      kind: 'github',
      repository: 'SPROCKET/Claude-Code-Marketplace',
      ref: 'next',
    });
    expect(placeOf(marketplace(), named)).toEqual({
      kind: 'own',
      sha: null,
      ref: 'next',
      path: '',
    });
  });

  it('is elsewhere for any other repository, and unsupported as its entry says', () => {
    const other = entry('x', { kind: 'github', repository: 'sprocket/outside', sha: OTHER });
    expect(placeOf(marketplace(), other)).toEqual({
      kind: 'elsewhere',
      repository: 'sprocket/outside',
      sha: OTHER,
      ref: null,
      path: '',
    });
    const npm = entry('x', { kind: 'unsupported', message: 'It is an npm package.' });
    expect(placeOf(marketplace(), npm)).toEqual(npm.source);
  });
});

describe('an update', () => {
  const AT = { repository: 'sprocket/claude-code-marketplace', path: 'plugins/review-kit' };
  const read = (latest: StoredMarketplace['latest']) => marketplace({ latest });

  it('is the commit the last read found, for the install it was read of', () => {
    expect(
      updateOf(install(), read({ 'review-kit': { commit: OTHER, digest: 'd2', of: SHA, ...AT } })),
    ).toBe(OTHER);
  });

  it('is none for an install since, the same files, the same commit, or an unlisted plugin', () => {
    const since = install({ commit: 'c'.repeat(40) });
    expect(
      updateOf(since, read({ 'review-kit': { commit: OTHER, digest: 'd2', of: SHA, ...AT } })),
    ).toBeNull();
    const same = read({ 'review-kit': { commit: OTHER, digest: 'digest-1', of: SHA, ...AT } });
    expect(updateOf(install(), same)).toBeNull();
    expect(
      updateOf(install(), read({ 'review-kit': { commit: SHA, digest: 'd2', of: SHA, ...AT } })),
    ).toBeNull();
    expect(
      updateOf(
        install({ name: 'gone' }),
        read({ gone: { commit: OTHER, digest: null, of: SHA, ...AT } }),
      ),
    ).toBeNull();
    expect(updateOf(install(), read({}))).toBeNull();
    expect(updateOf(install(), undefined)).toBeNull();
  });

  it('reads no name an object has of its own', () => {
    expect(updateOf(install({ name: 'constructor' }), read({}))).toBeNull();
  });
});

describe('what a plugin needs', () => {
  const all = (installs: PluginInstall[] = [], marketplaces = [marketplace()]) => ({
    marketplaces,
    installs,
  });

  it('is installed, available in its marketplace, or missing with why', () => {
    const diff = install({ installId: 'i2', name: 'diff-tools' });
    expect(dependencyState({ name: 'diff-tools' }, marketplace(), all([diff]))).toEqual({
      status: 'installed',
      installId: 'i2',
    });
    expect(dependencyState({ name: 'diff-tools' }, marketplace(), all())).toEqual({
      status: 'available',
    });
    expect(dependencyState({ name: 'nowhere' }, marketplace(), all())).toMatchObject({
      status: 'missing',
    });
    expect(dependencyState({ name: 'packaged' }, marketplace(), all())).toEqual({
      status: 'missing',
      message: 'It is an npm package.',
    });
    expect(
      dependencyState({ name: 'diff-tools', marketplace: 'another' }, marketplace(), all()),
    ).toMatchObject({ status: 'missing' });
  });

  it('names the installs that need one, itself aside', () => {
    const diff = install({ installId: 'i2', name: 'diff-tools' });
    const review = install({ plugin: plugin({ dependencies: [{ name: 'diff-tools' }] }) });
    expect(neededBy(diff, all([review, diff])).map((each) => each.installId)).toEqual(['i1']);
    expect(neededBy(review, all([review, diff]))).toEqual([]);
  });
});

describe('a plugin’s parts', () => {
  const server = (over: Partial<PluginMcpServer>): PluginMcpServer => ({
    name: 'tracker',
    transport: 'http',
    headers: {},
    args: [],
    needs: [],
    ...over,
  });

  it('connects an MCP server only over HTTP at an https address', () => {
    expect(connectable(server({ url: 'https://mcp.sprocket.test/mcp' }))).toBe(true);
    expect(connectable(server({ url: 'http://mcp.sprocket.test/mcp' }))).toBe(false);
    expect(connectable(server({ transport: 'sse', url: 'https://mcp.sprocket.test/sse' }))).toBe(
      false,
    );
    expect(connectable(server({ transport: 'stdio', command: 'tracker' }))).toBe(false);
  });

  it('links only to a web address', () => {
    expect(webAddress('https://sprocket.test/kit')).toBe('https://sprocket.test/kit');
    expect(webAddress('javascript:alert(1)')).toBeUndefined();
    expect(webAddress('data:text/html,x')).toBeUndefined();
    expect(webAddress(undefined)).toBeUndefined();
  });

  it('says what an update adds, removes and writes again', () => {
    const before = {
      plugin: plugin({
        skills: [
          {
            name: 'review',
            description: '',
            path: 'skills/review',
            personOnly: false,
            files: ['skills/review/SKILL.md'],
          },
        ],
        commands: [{ name: 'old', description: '', path: 'commands/old.md' }],
      }),
      files: {
        texts: [
          { path: 'skills/review/SKILL.md', content: 'One.' },
          { path: 'commands/old.md', content: 'Old.' },
        ],
        binaries: [],
      },
    };
    const after = {
      plugin: plugin({
        skills: before.plugin.skills,
        hooks: [{ event: 'Stop', type: 'command', command: 'echo done' }],
      }),
      files: { texts: [{ path: 'skills/review/SKILL.md', content: 'Two.' }], binaries: [] },
    };
    expect(changesBetween(before, after)).toEqual({
      added: [{ kind: 'hook', name: 'Stop · echo done' }],
      removed: [{ kind: 'command', name: 'old' }],
      changed: [{ kind: 'skill', name: 'review' }],
    });
  });
});

describe('who may have a marketplace read', () => {
  it('is anyone for a public one, and an owner or admin for a private one', () => {
    expect(mayReadMarketplace('member', { private: false })).toBe(true);
    expect(mayReadMarketplace('member', { private: true })).toBe(false);
    expect(mayReadMarketplace('admin', { private: true })).toBe(true);
    expect(mayReadMarketplace('owner', { private: true })).toBe(true);
  });

  it('suggests Consola’s own marketplace first', () => {
    expect(SUGGESTED_MARKETPLACES.map((each) => each.repository)).toEqual([
      'ConsolaDev/consola-plugins-marketplace',
      'anthropics/claude-plugins-official',
    ]);
  });
});
