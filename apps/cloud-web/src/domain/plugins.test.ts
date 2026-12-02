import { describe, expect, it } from 'vitest';
import {
  approvalOf,
  bringsNothing,
  checkMarketplace,
  commitUrl,
  describe as describeText,
  elsewhere,
  entryState,
  matchesSearch,
  mayPreview,
  givesTheSame,
  movesBetween,
  NAME_SHOWN_MAX,
  notUsedYet,
  oneLine,
  previewOffers,
  refProblem,
  repositoryOf,
  limitedUntil,
  repositoryUrl,
  sourceUrl,
  rowKey,
  searchEntries,
  shortCommit,
  sortHooks,
  sortPlugins,
  sortRows,
  suggestionsLeft,
  textOf,
  textPath,
  skillsNotGiven,
  updateOffers,
} from './plugins';
import type {
  CarriedChanges,
  HookPart,
  MarketplaceEntry,
  McpPart,
  PluginCarried,
  PluginPartsHeld,
  PluginSummary,
  PreviewedPlugin,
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
  state: 'ready',
  commit: COMMIT,
  problem: null,
  ...over,
});
describe('oneLine', () => {
  it('puts someone else’s text on one line, writing out what hides or reorders', () => {
    expect(oneLine('  Review\n\n  kit\t2 ')).toBe('Review kit 2');
    expect(oneLine(`re${String.fromCharCode(0x20_2e)}view`)).toBe('re[U+202E]view');
    expect(oneLine(`a${String.fromCharCode(0x20_0b)}b${String.fromCharCode(7)}c`)).toBe(
      'a[U+200B]b[U+0007]c',
    );
    expect(oneLine(`a${String.fromCharCode(0x20_28)}b`)).toBe('a b');
    // The byte-order mark is no space to fold away: it is written out, at the ends too.
    expect(oneLine('\uFEFFkit\uFEFF')).toBe('[U+FEFF]kit[U+FEFF]');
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

  it('lead to a plugin’s folder at its commit, or to the commit when there is no folder to go to', () => {
    expect(sourceUrl('sprocket/marketplace', COMMIT, 'plugins/review kit')).toBe(
      `https://github.com/sprocket/marketplace/tree/${COMMIT}/plugins/review%20kit`,
    );
    const commit = `https://github.com/sprocket/marketplace/commit/${COMMIT}`;
    expect(sourceUrl('sprocket/marketplace', COMMIT, '')).toBe(commit);
    for (const path of ['plugins/../..', 'plugins//x', './x', 'x/']) {
      expect(sourceUrl('sprocket/marketplace', COMMIT, path)).toBe(commit);
    }
    expect(sourceUrl('sprocket/marketplace', 'main', 'plugins/x')).toBeNull();
    expect(sourceUrl('not a repository', COMMIT, 'plugins/x')).toBeNull();
  });
});

describe('a limit for reading GitHub', () => {
  const now = new Date('2026-12-02T09:30:00.000Z');
  const limited = (resetsAt: string | null) =>
    ({ kind: 'github-rate-limited', message: null, resetsAt }) as const;

  it('holds off asking again until it resets', () => {
    expect(limitedUntil(limited('2026-12-02T09:42:00.000Z'), now)).toEqual(
      new Date('2026-12-02T09:42:00.000Z'),
    );
  });

  it('holds off nothing once it reset, when nobody said when, or for another failure', () => {
    expect(limitedUntil(limited('2026-12-02T09:30:00.000Z'), now)).toBeNull();
    expect(limitedUntil(limited(null), now)).toBeNull();
    expect(limitedUntil(limited('soon'), now)).toBeNull();
    expect(limitedUntil({ kind: 'repository-unavailable' }, now)).toBeNull();
    expect(limitedUntil(null, now)).toBeNull();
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
      syncState: 'ok' as const,
      syncedAt: '2026-12-01T10:00:00.000Z',
      syncedCommit: COMMIT,
      syncProblem: null,
      nextSyncAt: '2026-12-02T10:00:00.000Z',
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
    expect(notUsedYet(parts)).toEqual({
      personOnly: 1,
      stdio: 1,
      agents: 1,
      commands: 0,
      hooks: 1,
    });
    const none = { skills: 0, mcpServers: 0, agents: 0, commands: 0, hooks: 0 };
    expect(bringsNothing(none)).toBe(true);
    expect(bringsNothing({ ...none, hooks: 1 })).toBe(false);
  });
});

describe('a preview', () => {
  const carried = (digest: string): PluginCarried => ({
    digest,
    refused: null,
    characters: 0,
    skills: [],
    shared: [],
  });
  const plugin = (name: string, commit: string, digest = `d-${name}`): PreviewedPlugin => ({
    name,
    title: name,
    description: '',
    keywords: [],
    neededBy: name === 'review-kit' ? null : 'review-kit',
    repository: 'sprocket/claude-code-marketplace',
    path: `plugins/${name}`,
    visibility: 'public',
    commit,
    uncheckedCommit: null,
    dependencies: [],
    counts: { skills: 0, mcpServers: 0, agents: 0, commands: 0, hooks: 0 },
    carried: carried(digest),
    ...held(),
    unused: [],
    problems: [],
  });
  const seen = {
    marketplaceCommit: COMMIT,
    plugins: [plugin('review-kit', 'a'), plugin('base', 'b')],
  };

  it('is approved exactly: each plugin at the commit it showed, giving what it showed', () => {
    expect(approvalOf(seen)).toEqual({
      marketplaceCommit: COMMIT,
      plugins: {
        'review-kit': { commit: 'a', digest: 'd-review-kit' },
        base: { commit: 'b', digest: 'd-base' },
      },
    });
    // A plugin may be called anything a marketplace writes.
    const odd = approvalOf({ marketplaceCommit: COMMIT, plugins: [plugin('__proto__', 'x', 'y')] });
    expect(Object.entries(odd.plugins)).toEqual([['__proto__', { commit: 'x', digest: 'y' }]]);
  });

  it('says what moved since, came or went', () => {
    const now = {
      marketplaceCommit: 'other',
      plugins: [plugin('review-kit', 'a2'), plugin('more', 'm')],
    };
    const moves = movesBetween(seen, now);
    expect(moves.moved.map((p) => p.name)).toEqual(['review-kit']);
    expect(moves.came.map((p) => p.name)).toEqual(['more']);
    expect(moves.went.map((p) => p.name)).toEqual(['base']);
    expect(movesBetween(seen, seen)).toEqual({ moved: [], given: [], came: [], went: [] });
    // The same commit may give agents something else, since the marketplace writes part of it.
    const given = movesBetween(seen, {
      ...seen,
      plugins: [plugin('review-kit', 'a', 'other'), plugin('base', 'b')],
    });
    expect(given.moved).toEqual([]);
    expect(given.given.map((p) => p.name)).toEqual(['review-kit']);
  });

  it('offers an install to a manager while it is not installed', () => {
    expect(previewOffers({ installId: null, canManage: true })).toBe('install');
    expect(previewOffers({ installId: 'i-1', canManage: true })).toBe('nothing');
    expect(previewOffers({ installId: null, canManage: false })).toBe('nothing');
  });

  it('of an update offers it while it would change something', () => {
    const same: CarriedChanges = {
      beforeUnknown: null,
      facts: [],
      skills: [],
      files: { added: [], removed: [], changed: [] },
    };
    const changes = { added: [], removed: [], changed: [], carried: same };
    const at = { from: 'a', to: 'a', plugins: [plugin('x', 'a')], changes };
    expect(updateOffers({ ...at, to: 'b' })).toBe(true);
    expect(updateOffers(at)).toBe(false);
    // Agents are not given what is installed: the same again, to approve it.
    expect(updateOffers(at, true)).toBe(true);
    expect(updateOffers({ ...at, plugins: [plugin('x', 'a'), plugin('y', 'b')] })).toBe(true);
    expect(
      updateOffers({ ...at, changes: { ...changes, added: [{ kind: 'hook', name: 'Stop' }] } }),
    ).toBe(true);
    const file = { path: 'a.md', sha256: 's', characters: 1, text: 'a' };
    const written = { name: 'a', description: '', personOnly: false };
    const others: CarriedChanges[] = [
      { ...same, beforeUnknown: 'Its files are not stored.' },
      { ...same, facts: [{ what: 'title', from: 'a', to: 'b' }] },
      { ...same, skills: [{ path: 'skills/a', from: null, to: written }] },
      { ...same, files: { ...same.files, added: ['a.md'] } },
      { ...same, files: { ...same.files, removed: [file] } },
      { ...same, files: { ...same.files, changed: [{ path: 'a.md', was: file }] } },
    ];
    expect(givesTheSame(same)).toBe(true);
    for (const other of others) {
      expect(givesTheSame(other)).toBe(false);
      expect(updateOffers({ ...at, changes: { ...changes, carried: other } })).toBe(true);
    }
  });

  it('tells the skills agents get from those they do not', () => {
    const offered = {
      name: 'kit:review',
      description: '',
      path: 'skills/review/SKILL.md',
      binaries: 0,
      withheld: 0,
      files: [],
    };
    const skills = [skill('review'), skill('release', true)];
    const given = { ...carried('d'), skills: [offered] };
    expect(skillsNotGiven({ skills, carried: given }).map(({ name }) => name)).toEqual(['release']);
    expect(skillsNotGiven({ skills, carried: carried('d') })).toEqual(skills);
  });

  it('of a private marketplace is its managers’ alone', () => {
    expect(mayPreview({ canManage: false, visibility: 'public' })).toBe(true);
    expect(mayPreview({ canManage: false, visibility: 'private' })).toBe(false);
    expect(mayPreview({ canManage: true, visibility: 'private' })).toBe(true);
  });

  it('names the other repository an entry’s files are in', () => {
    const marketplace = { repository: 'sprocket/claude-code-marketplace' };
    const github = (repository: string) =>
      entry({ source: { kind: 'github', repository, path: 'x' } });
    expect(elsewhere(entry(), marketplace)).toBeNull();
    expect(elsewhere(github('Sprocket/Claude-code-marketplace'), marketplace)).toBeNull();
    expect(elsewhere(github('sprocket/tools'), marketplace)).toBe('sprocket/tools');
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
  it('is installed, unsupported, waiting for a sync, or offered', () => {
    expect(entryState(entry())).toEqual({ kind: 'offered' });
    expect(entryState(entry({ installId: 'i-1' }))).toEqual({
      kind: 'installed',
      installId: 'i-1',
    });
    expect(entryState(entry({ source: { kind: 'unsupported', message: 'npm' } }))).toEqual({
      kind: 'unsupported',
      message: 'npm',
    });
    expect(entryState(entry({ state: 'pending', commit: null }))).toEqual({ kind: 'pending' });
  });

  it('says why it was refused in the API’s words, or nothing of its own', () => {
    expect(entryState(entry({ state: 'refused', problem: 'It is too large.' }))).toEqual({
      kind: 'unsupported',
      message: 'It is too large.',
    });
    expect(
      entryState(entry({ state: 'refused', source: { kind: 'unsupported', message: 'npm' } })),
    ).toEqual({ kind: 'unsupported', message: 'npm' });
    expect(entryState(entry({ state: 'refused' }))).toEqual({ kind: 'unsupported', message: null });
    // Installed wins: a plugin installed before its entry was refused is still opened.
    expect(entryState(entry({ state: 'refused', installId: 'i-1' })).kind).toBe('installed');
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
