import { entryDigest, forRunDigest, readPlugin } from '@consola/factory-spec';
import type {
  MarketplaceEntry,
  Plugin,
  PluginForRun,
  PluginMcpServer,
} from '@consola/factory-spec';
import { describe, expect, it } from 'vitest';
import {
  ACCESS_LOST,
  BEFORE_UNKNOWN,
  carriedChanges,
  changesBetween,
  connectable,
  dependencyState,
  entryStateOf,
  forRunOf,
  installFactsOf,
  isAccessLost,
  mayReadSource,
  neededBy,
  offeredStateOf,
  readLink,
  readRef,
  serverHostsOf,
  shownSync,
  sourceKindOf,
  sourceTitleOf,
  uncheckedCommitOf,
  SYNC_CUT_OFF,
  updateOf,
  webAddress,
} from './plugins.js';
import type {
  CarriedChanges,
  EntryState,
  GivenPlugin,
  Listing,
  PluginInstall,
  StoredSource,
} from './plugins.js';
import { KEPT_LISTS } from '../../shared/pluginLists.js';
import type { SyncFacts } from '../../shared/pluginSync.js';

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

const readyAt = (path: string, commit = SHA, digest = 'digest-1'): EntryState => ({
  state: 'ready',
  home: 'public',
  repository: 'sprocket/claude-code-marketplace',
  commit,
  path,
  digest,
  isOffered: true,
});

const SYNCED: SyncFacts = {
  state: 'ok',
  problem: null,
  syncedAt: '2026-12-02T09:00:00.000Z',
  syncedCommit: SHA,
  nextSyncAt: '2026-12-03T09:00:00.000Z',
  startedAt: '2026-12-02T08:59:00.000Z',
};

const listing = (
  entries: Record<string, EntryState> = {
    'review-kit': readyAt('plugins/review-kit'),
    'diff-tools': readyAt('plugins/diff-tools'),
    packaged: { state: 'refused', problem: 'It is an npm package.', commit: null },
  },
): Listing => ({
  commit: SHA,
  readAt: '2026-12-02T09:00:00.000Z',
  marketplace: {
    name: 'sprocket-tools',
    description: '',
    plugins: [
      entry('review-kit', { kind: 'path', path: 'plugins/review-kit' }),
      entry('diff-tools', { kind: 'path', path: 'plugins/diff-tools' }),
      entry('packaged', { kind: 'unsupported', message: 'It is an npm package.' }),
      entry('unread', { kind: 'path', path: 'plugins/unread' }),
    ],
  },
  pluginCount: 4,
  problems: [],
  entries,
  sync: SYNCED,
});

const marketplace = (over: Partial<StoredSource> = {}): StoredSource => ({
  workspaceId: 'acme',
  sourceId: 'm1',
  repository: 'sprocket/claude-code-marketplace',
  repositoryId: 7,
  ref: null,
  path: '',
  private: false,
  addedBy: 'ana',
  addedAt: '2026-12-02T09:00:00.000Z',
  checkedAt: null,
  listing: listing(),
  isLost: false,
  ...over,
});

const install = (over: Partial<PluginInstall> = {}): PluginInstall => ({
  workspaceId: 'acme',
  installId: 'i1',
  sourceId: 'm1',
  name: 'review-kit',
  home: 'public',
  repository: 'sprocket/claude-code-marketplace',
  commit: SHA,
  path: 'plugins/review-kit',
  digest: 'digest-1',
  bytes: 100,
  marketplaceRepository: 'sprocket/claude-code-marketplace',
  forRunDigest: '0'.repeat(64),
  carried: 0,
  entryDigest: entryDigest(entry('review-kit', { kind: 'path', path: 'plugins/review-kit' })),
  facts: installFactsOf(plugin()),
  installedBy: 'ana',
  installedAt: '2026-12-02T09:00:00.000Z',
  ...over,
});

describe('a link as a person types it', () => {
  it.each([
    ['sprocket/tools', 'sprocket/tools', null, ''],
    [' https://github.com/Sprocket/tools.git ', 'Sprocket/tools', null, ''],
    ['https://www.github.com/sprocket/tools/', 'sprocket/tools', null, ''],
    ['https://github.com/sprocket/tools?tab=readme#top', 'sprocket/tools', null, ''],
    ['https://github.com/sprocket/tools/tree/main', 'sprocket/tools', 'main', ''],
    [
      'https://github.com/sprocket/tools/tree/v2/plugins/notes/',
      'sprocket/tools',
      'v2',
      'plugins/notes',
    ],
    ['sprocket/tools/tree/main/plugins/notes', 'sprocket/tools', 'main', 'plugins/notes'],
    ['sprocket/tools/plugins/notes', 'sprocket/tools', null, 'plugins/notes'],
    [
      'https://github.com/sprocket/tools/tree/main/my%20plugin',
      'sprocket/tools',
      'main',
      'my plugin',
    ],
  ])('reads %j', (typed, repository, ref, path) => {
    expect(readLink(typed)).toEqual({ ok: true, repository, ref, path });
  });

  it.each([
    '',
    'sprocket',
    'sprocket/..',
    '-sprocket/tools',
    'https://gitlab.com/sprocket/tools',
    'http://github.com/sprocket/tools',
    'github.com/sprocket/tools',
    'sprocket/tools/tree',
  ])('refuses %j', (typed) => {
    expect(readLink(typed)).toMatchObject({
      ok: false,
      message: expect.stringContaining('Enter a GitHub repository'),
    });
  });

  it('refuses a file, a ref git would not take, and a folder that is none', () => {
    const at = (rest: string) => readLink(`https://github.com/sprocket/tools/${rest}`);
    expect(at('blob/main/plugins/notes/README.md')).toEqual({
      ok: false,
      message: 'Link to the plugin’s folder, not to a file in it.',
    });
    for (const ref of [
      '..',
      '-x',
      'a%20b',
      'a~1',
      // A pull request's, escaped or not, and what is escaped twice.
      'refs%2Fpull%2F1%2Fhead',
      'pull%2F1%2Fhead',
      'refs%252Fpull%252F1%252Fhead',
      'release%2F2.0',
      'a%5Cb',
      'a%00b',
      'a%E2%80%8Bb',
      'a%E2%80%AEb',
      'a%zz',
    ]) {
      expect(at(`tree/${ref}`), ref).toEqual({
        ok: false,
        message: 'Link to a branch, a tag or a commit whose name has no slash in it.',
      });
    }
    // A slash of the address itself is where the folder begins.
    expect(at('tree/refs/pull/1/head')).toMatchObject({ ref: 'refs', path: 'pull/1/head' });
    expect(at('tree/v2.0')).toMatchObject({ ref: 'v2.0' });
    expect(at(`tree/${SHA.slice(0, 7)}`)).toMatchObject({ ref: SHA.slice(0, 7) });
    expect(readLink('sprocket/tools/tree/refs%2Fpull%2F1%2Fhead')).toMatchObject({ ok: false });
    for (const path of [
      'plugins/../../x',
      'plugins/./x',
      'plugins//x',
      'plugins/%2e%2e/x',
      'plugins/a%2Fb',
      'plugins/a%5Cb',
      'plugins/a%00b',
      'plugins/a%0Ab',
      'plugins/%zz',
      'x'.repeat(401),
    ]) {
      expect(at(`tree/main/${path}`), path).toEqual({
        ok: false,
        message: 'That is not a folder of a repository.',
      });
    }
  });

  it('reads no ref as the default branch, and refuses one git would not take', () => {
    expect(readRef(undefined)).toEqual({ ok: true, ref: null });
    expect(readRef('  ')).toEqual({ ok: true, ref: null });
    expect(readRef('release-2.0')).toEqual({ ok: true, ref: 'release-2.0' });
    for (const ref of [
      ...['..', '-x', 'a b', 'x/../y', 'x/', 'a~1', 'a@{1}', 'release/2.0'],
      ...[
        'refs/pull/1/head',
        'pull/1/head',
        'refs%2Fpull',
        String.raw`a\b`,
        'a\u0000b',
        'a\u200bb',
      ],
    ]) {
      expect(readRef(ref)).toMatchObject({ ok: false });
    }
  });
});

describe('an update', () => {
  const reading = (state: EntryState | undefined) =>
    marketplace({ listing: listing(state ? { 'review-kit': state } : {}) });

  it('is the commit the last sync found other files at', () => {
    const moved = reading(readyAt('plugins/review-kit', OTHER, 'digest-2'));
    expect(updateOf(install(), moved)).toBe(OTHER);
  });

  it('is none for the same files, the same commit, one that cannot be had, or an unlisted one', () => {
    const same = reading(readyAt('plugins/review-kit', OTHER, 'digest-1'));
    expect(updateOf(install(), same)).toBeNull();
    const at = reading(readyAt('plugins/review-kit', SHA, 'digest-2'));
    expect(updateOf(install(), at)).toBeNull();
    const refused = reading({ state: 'refused', problem: 'It is too large.', commit: OTHER });
    expect(updateOf(install(), refused)).toBeNull();
    expect(updateOf(install(), reading(undefined))).toBeNull();
    expect(updateOf(install(), undefined)).toBeNull();
  });

  it('is said while its files are not offered, which nobody is shown then', () => {
    const state = readyAt('plugins/review-kit', OTHER, 'digest-2');
    const unoffered = reading(state.state === 'ready' ? { ...state, isOffered: false } : state);
    expect(updateOf(install(), unoffered)).toBe(OTHER);
    expect(offeredStateOf(unoffered, 'review-kit')).toBeUndefined();
    expect(offeredStateOf(reading(state), 'review-kit')).toEqual(state);
  });

  it('reads no name an object has of its own', () => {
    expect(updateOf(install({ name: 'constructor' }), reading(undefined))).toBeNull();
  });
});

describe('a private marketplace the workspace can no longer read', () => {
  const lost = marketplace({ private: true, isLost: true });

  it('is one its last sync could not read, or whose installation is no longer held', () => {
    expect(isAccessLost({ installationId: 41, lost: false }, [41, 42])).toBe(false);
    expect(isAccessLost({ installationId: 41, lost: true }, [41])).toBe(true);
    expect(isAccessLost({ installationId: 41, lost: false }, [42])).toBe(true);
    expect(isAccessLost({ installationId: 41, lost: false }, [])).toBe(true);
  });

  it('has every plugin refused in words, and offers no update', () => {
    expect(entryStateOf(lost, 'review-kit')).toEqual({
      state: 'refused',
      problem: ACCESS_LOST,
      commit: SHA,
    });
    expect(entryStateOf(lost, 'unread')).toBeUndefined();
    const moved = { ...lost, listing: listing({ 'review-kit': readyAt('x', OTHER, 'digest-2') }) };
    expect(updateOf(install(), moved)).toBeNull();
    expect(updateOf(install(), { ...moved, isLost: false })).toBe(OTHER);
    expect(
      dependencyState({ name: 'diff-tools' }, lost, { sources: [lost], installs: [] }),
    ).toEqual({ status: 'missing', message: ACCESS_LOST });
  });
});

describe('the hosts of a plugin’s remote MCP servers', () => {
  const server = (
    url: string | undefined,
    transport: PluginMcpServer['transport'] = 'http',
  ): PluginMcpServer => ({
    name: 'tracker',
    transport,
    ...(url === undefined ? {} : { url }),
    headers: {},
    args: [],
    needs: [],
  });
  const hostsOf = (...mcpServers: PluginMcpServer[]) => serverHostsOf({ mcpServers });

  it('are in lowercase, each once, in the plugin’s order', () => {
    expect(
      hostsOf(
        server('https://MCP.Tracker.example/v1'),
        server('https://docs.sprocket.example:8443/sse', 'sse'),
        server('https://mcp.tracker.example/other?key=${KEY}'),
      ),
    ).toEqual(['mcp.tracker.example', 'docs.sprocket.example']);
  });

  it.each([
    ['plain http', server('http://mcp.tracker.example/v1')],
    ['another scheme', server('wss://mcp.tracker.example/v1')],
    ['no address', server(undefined)],
    ['not an address', server('${BASE_URL}/v1')],
    ['a program, whatever address it names', server('https://mcp.tracker.example', 'stdio')],
    ['a server not said how to reach', server('https://mcp.tracker.example', 'incomplete')],
    // Each could be filled in to lead anywhere.
    ['a placeholder in the host', server('https://${TENANT}.tracker.example/v1')],
    ['a default in the host', server('https://${TENANT:-x}.tracker.example/v1')],
    ['a placeholder before an @', server('https://${WHO}@mcp.tracker.example/v1')],
    ['a placeholder for a password', server('https://sprocket:${WHO}@mcp.tracker.example/v1')],
    ['no host name', server('https://[::1]/v1')],
  ])('leave out %s', (_what, left) => {
    expect(hostsOf(left)).toEqual([]);
  });

  it('are the address’s own, not what it is written to look like', () => {
    expect(hostsOf(server('https://evil.example/https://mcp.tracker.example'))).toEqual([
      'evil.example',
    ]);
    expect(hostsOf(server(String.raw`https://evil.example\@mcp.tracker.example/`))).toEqual([
      'evil.example',
    ]);
    expect(hostsOf(server('https://mcp.tracker.example.evil.example/'))).toEqual([
      'mcp.tracker.example.evil.example',
    ]);
  });
});

describe('a sync, as it is shown', () => {
  const now = Date.parse('2026-12-02T10:00:00.000Z') / 1000;
  const started = (startedAt: string | null): SyncFacts => ({
    ...SYNCED,
    state: 'syncing',
    startedAt,
  });

  it('is under way, until it has been for longer than one takes', () => {
    expect(shownSync(started('2026-12-02T09:45:00.000Z'), now).state).toBe('syncing');
    expect(shownSync(started(null), now).state).toBe('syncing');
    expect(shownSync(started('2026-12-02T09:30:00.000Z'), now)).toMatchObject({
      state: 'failed',
      problem: SYNC_CUT_OFF,
    });
    expect(shownSync(SYNCED, now)).toEqual(SYNCED);
  });
});

describe('what a plugin needs', () => {
  const all = (installs: PluginInstall[] = [], sources = [marketplace()]) => ({
    sources,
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
    // Not read yet is not missing: it comes with the plugin once it is read.
    expect(dependencyState({ name: 'unread' }, marketplace(), all())).toEqual({
      status: 'available',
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
    const review = install({
      facts: installFactsOf(plugin({ dependencies: [{ name: 'diff-tools' }] })),
    });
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

describe('what an update changes of everything a run gets', () => {
  const files = {
    texts: [
      { path: 'skills/one/SKILL.md', content: '---\ndescription: One.\n---\nOne.' },
      { path: 'skills/one/rules.md', content: 'Rules.' },
      { path: 'skills/two/SKILL.md', content: '---\ndescription: Two.\n---\nTwo.' },
      { path: 'notes.md', content: 'Notes.' },
    ],
    binaries: ['skills/one/logo.png'],
  };
  const about = {
    ...{
      name: 'review-kit',
      repository: 'sprocket/kits',
      marketplaceRepository: 'sprocket/market',
    },
    ...{ path: 'plugins/review-kit', entry: entry('review-kit', { kind: 'path', path: '' }) },
  };
  const found = readPlugin(files, about.entry);
  if (!found.ok) throw new Error('the plugin does not read');
  const given = forRunOf({ ...about, plugin: found.plugin, files });
  const before: GivenPlugin = { ...about, plugin: found.plugin, given };

  /** Every way one field of the object can be another, each alone. */
  function others(): Array<[string, PluginForRun]> {
    const changed: Array<[string, PluginForRun]> = [
      ['its name', { ...given, plugin: 'other-kit' }],
      ['its repository', { ...given, repository: 'sprocket/other' }],
      ['its marketplace', { ...given, marketplace: 'sprocket/other' }],
      ['one skill less', { ...given, skills: given.skills.slice(1) }],
      ['one file less', { ...given, files: given.files.slice(1) }],
      [
        'one skill more',
        {
          ...given,
          skills: [
            ...given.skills,
            {
              ...{ name: 'review-kit:new', description: '', binaries: 0, withheld: 0 },
              path: 'plugins/review-kit/skills/new/SKILL.md',
            },
          ],
        },
      ],
      [
        'one file more',
        { ...given, files: [...given.files, { path: 'plugins/review-kit/new.md', content: '' }] },
      ],
    ];
    for (const [at, skill] of given.skills.entries()) {
      for (const key of Object.keys(skill) as Array<keyof typeof skill>) {
        const was = skill[key];
        const other =
          typeof was === 'number'
            ? was + 1
            : key === 'path'
              ? was.replace('/SKILL.md', '-moved/SKILL.md')
              : `${was} changed`;
        const skills = given.skills.map((each, index) =>
          index === at ? { ...skill, [key]: other } : each,
        );
        changed.push([`the ${key} of ${skill.name}`, { ...given, skills }]);
      }
    }
    for (const [at, file] of given.files.entries()) {
      for (const key of ['path', 'content'] as const) {
        const list = given.files.map((each, index) =>
          index === at ? { ...file, [key]: `${file[key]}x` } : each,
        );
        changed.push([`the ${key} of ${file.path}`, { ...given, files: list }]);
      }
    }
    return changed;
  }

  const listed = ({ facts, skills, files: its }: CarriedChanges) =>
    facts.length + skills.length + its.added.length + its.removed.length + its.changed.length;

  it('is nothing while the object is the same', () => {
    const changes = carriedChanges(before, { ...before, given: structuredClone(given) });
    expect([changes.unchanged, changes.beforeUnknown, listed(changes)]).toEqual([true, null, 0]);
  });

  it.each(others())('is said, and shown in a list, when it is %s alone', (_what, other) => {
    expect(forRunDigest(other)).not.toBe(forRunDigest(given));
    for (const [was, is] of [
      [given, other],
      [other, given],
    ] as const) {
      const changes = carriedChanges({ ...before, given: was }, { ...before, given: is });
      expect(changes.unchanged).toBe(false);
      expect(listed(changes)).toBeGreaterThan(0);
    }
  });

  it('is the same whatever order its skills and files come in', () => {
    const turned = {
      ...given,
      skills: [...given.skills].reverse(),
      files: [...given.files].reverse(),
    };
    const changes = carriedChanges(before, { ...before, given: turned });
    expect([changes.unchanged, listed(changes)]).toEqual([true, 0]);
  });

  it('is all of it, and never the same, with nothing approved to compare with', () => {
    const changes = carriedChanges(null, before);
    expect(changes).toMatchObject({ unchanged: false, beforeUnknown: BEFORE_UNKNOWN });
    expect(changes.files.added).toHaveLength(given.files.length);
    const nothing = { ...before, given: { ...given, skills: [], files: [] } };
    expect(listed(carriedChanges(null, nothing))).toBeGreaterThan(0);
  });
});

describe('who may have a marketplace read', () => {
  it('is anyone for a public one, and an owner or admin for a private one', () => {
    expect(mayReadSource('member', { private: false })).toBe(true);
    expect(mayReadSource('member', { private: true })).toBe(false);
    expect(mayReadSource('admin', { private: true })).toBe(true);
    expect(mayReadSource('owner', { private: true })).toBe(true);
  });

  it('is nobody’s to ask where Consola never reads: the list alone refuses it', () => {
    const nothingRead = marketplace({ listing: listing({}) });
    expect(offeredStateOf(nothingRead, 'packaged')).toEqual({
      state: 'refused',
      problem: 'It is an npm package.',
      commit: null,
    });
    expect(offeredStateOf(nothingRead, 'unread')).toBeUndefined();
  });
});

describe('a source’s kind', () => {
  const [list] = KEPT_LISTS;
  const repositoryId = list?.repositoryId ?? 0;

  it('is worked out of where it is, by its repository’s id', () => {
    expect(sourceKindOf(marketplace({ repositoryId }))).toBe('list');
    expect(sourceKindOf(marketplace({ repositoryId, ref: 'next' }))).toBe('link');
    expect(sourceKindOf(marketplace({ repositoryId, path: 'plugins/notes' }))).toBe('link');
    expect(sourceKindOf(marketplace({ repositoryId, private: true }))).toBe('private');
    // Its name says nothing.
    expect(sourceKindOf(marketplace({ repository: list?.repository ?? '' }))).toBe('link');
  });

  it('gives a kept list its own title, whatever its file says', () => {
    expect(sourceTitleOf(marketplace({ repositoryId }))).toBe(list?.title);
    expect(sourceTitleOf(marketplace())).toBe('sprocket-tools');
  });
});

describe('a commit nobody checked', () => {
  type Place = MarketplaceEntry['source'];
  const OWN: Place = { kind: 'path', path: 'plugins/notes' };
  const at = (ref: string | null, source: Place = OWN, repository = 'sprocket/tools') =>
    uncheckedCommitOf(
      { repository, marketplaceRepository: 'Sprocket/Tools', entry: { source } },
      { ref },
    );
  const own = (more: { ref?: string; sha?: string } = {}): Place => ({
    ...{ kind: 'github' as const, repository: 'sprocket/tools' },
    ...more,
  });

  it('is any but one of the default branch, in the list’s own repository', () => {
    const words = 'Consola has not checked that this commit is on a branch of sprocket/tools.';
    expect(at(null)).toBeNull();
    expect(at(null, own())).toBeNull();
    // A source with a ref of its own, whatever that looks like.
    for (const ref of ['main', 'v2.0', SHA.slice(0, 7), SHA, 'refs/pull/1/head']) {
      expect(at(ref), ref).toBe(words);
      expect(at(ref, own()), ref).toBe(words);
    }
    // A ref or a commit its list chose, in its own repository.
    for (const chosen of [{ ref: 'refs/pull/1/head' }, { ref: 'main' }, { sha: SHA }]) {
      expect(at(null, own(chosen))).toBe(words);
    }
    // Another repository, with a ref or with none.
    for (const chosen of [{}, { ref: 'refs/pull/1/head' }, { sha: SHA }]) {
      const elsewhere = { ...own(chosen), repository: 'sprocket/another' } as Place;
      expect(at(null, elsewhere, 'sprocket/another')).toContain('sprocket/another');
    }
  });
});
