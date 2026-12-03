import { describe, expect, it } from 'vitest';
import {
  fromWords,
  installWaits,
  isFirstSync,
  linkedTitle,
  listsUpdatedTitle,
  listsUpdatedWords,
  partWords,
  placeWords,
  sourceFindings,
  sourceProblems,
  sourceInUse,
  tryAgainAtWords,
  waitingTitle,
  waitingWords,
  HOW_AGENTS_USE_PLUGIN_SERVERS,
  HOW_AGENTS_USE_SERVERS,
  addressFitWords,
  addressPartsWords,
  alsoHasWords,
  alsoInstalled,
  changedLinesWords,
  changedPart,
  countsWords,
  dayWords,
  dependencyWords,
  elsewhereWords,
  factChanges,
  FILES_CHANGE_WORDS,
  filesWords,
  gitHubLink,
  GIVEN_TO_AGENTS,
  givenWords,
  heldWords,
  installedGivenWords,
  installedNotice,
  installedWords,
  lastSyncTitle,
  listed,
  mcpStartOf,
  messageForPluginFailure,
  missingWords,
  neededByWords,
  needsWords,
  NOT_THE_PLUGINS_ADDRESS,
  notRunWords,
  onlyHasWords,
  otherChangesWords,
  PERSON_ONLY,
  pluginAddressNote,
  pluginAddressProblem,
  pluginFacts,
  pluginMeta,
  previewFacts,
  previewMovedWords,
  problemWords,
  rateLimitWords,
  repositoryNotFound,
  serverNotes,
  SIGN_IN_OR_KEY,
  serverReach,
  serverWords,
  showAllWords,
  shownWords,
  skillChange,
  skillNotes,
  sourceWords,
  syncFailed,
  syncAllNowWords,
  syncedAllWords,
  syncOutcome,
  syncWords,
  textWords,
  trustWords,
  uncheckedWords,
  unsupportedWords,
  UNTIL_LIMIT_RESETS,
  updatedNotice,
  versionWords,
} from './pluginMessages';
import type { SyncedOne, SyncFacts } from './pluginMessages';
import type {
  PluginFailure,
  PluginPartsHeld,
  PluginSummary,
  PreviewedPlugin,
  SkillWritten,
} from './plugins';

const COMMIT = '4f1c2d3e4f5a6b7c8d9e0f1a2b3c4d5e6f7a8b9c';
const NOW = new Date(2026, 11, 2, 12, 0);
const NONE = { skills: 0, mcpServers: 0, agents: 0, commands: 0, hooks: 0 };

const summary = (title: string): PluginSummary => ({
  installId: `i-${title}`,
  name: title,
  title,
  description: '',
  sourceId: 'm-1',
  repository: 'sprocket/claude-code-marketplace',
  commit: COMMIT,
  installedAt: NOW.toISOString(),
  installedBy: 'p-1',
  updateAvailable: null,
  counts: NONE,
  problems: 0,
});

describe('counts and lists', () => {
  it('say how many of each, and nothing of what there is none of', () => {
    expect(countsWords({ ...NONE, skills: 3, mcpServers: 1 })).toBe('3 skills · 1 MCP server');
    expect(countsWords(NONE)).toBe('Nothing Consola uses');
  });

  it('leave out the parts agents never get', () => {
    const others = { agents: 1, commands: 2, hooks: 1 };
    expect(countsWords({ ...NONE, ...others, skills: 1 })).toBe('1 skill');
    expect(countsWords({ ...NONE, ...others })).toBe('Nothing Consola uses');
  });

  it('join names as a sentence does', () => {
    expect(listed([])).toBe('');
    expect(listed(['a'])).toBe('a');
    expect(listed(['a', 'b'])).toBe('a and b');
    expect(listed(['a', 'b', 'c'])).toBe('a, b and c');
    expect(neededByWords([{ installId: 'i', title: 'Release\nkit' }])).toBe(
      'Needed by Release kit.',
    );
  });
});

describe('a plugin', () => {
  it('says its version and when it was installed, and by whom only when it was you', () => {
    expect(versionWords('1.2.0')).toBe('v1.2.0');
    expect(versionWords('nightly')).toBe('nightly');
    expect(versionWords(' ')).toBeNull();
    expect(installedWords(summary('a'), 'p-1', NOW)).toBe('Installed today by you');
    expect(installedWords(summary('a'), 'p-2', NOW)).toBe('Installed today');
    expect(installedWords({ installedAt: 'x', installedBy: 'p-1' }, 'p-1', NOW)).toBeNull();
    expect(
      pluginFacts(
        { ...summary('a'), version: '1.2.0', author: 'Sprocket\nTools', license: 'MIT' },
        'p-1',
        NOW,
      ),
    ).toBe('v1.2.0 · By Sprocket Tools · MIT · Installed today by you');
    expect(pluginFacts({ ...summary('a'), installedAt: 'x' }, 'p-1', NOW)).toBe('');
  });

  it('says where its files are, its folder and commit', () => {
    const at = { repository: 'sprocket/claude-code-marketplace', commit: COMMIT };
    expect(sourceWords({ ...at, path: 'plugins/review-kit' })).toBe(
      'sprocket/claude-code-marketplace/plugins/review-kit at 4f1c2d3',
    );
    expect(sourceWords({ ...at, path: '' })).toBe('sprocket/claude-code-marketplace at 4f1c2d3');
  });

  it('says, previewed, why it comes and who may read it', () => {
    const facts = { neededBy: null, visibility: 'public' as const };
    expect(previewFacts({ ...facts, version: '2.0.0', license: 'MIT' })).toBe('v2.0.0 · MIT');
    expect(previewFacts({ ...facts, neededBy: 'review-kit', visibility: 'private' })).toBe(
      'review-kit needs it · Private',
    );
    expect(dayWords(new Date(2026, 11, 1, 9).toISOString(), NOW)).toBe('yesterday');
    expect(dayWords(new Date(2026, 9, 1, 9).toISOString(), NOW)).toMatch(/^on /);
  });

  it('says what of it does not run yet, and nothing when all of it does', () => {
    const held: PluginPartsHeld = {
      skills: [
        { name: 'a', description: '', path: 'skills/a', personOnly: true, files: [], text: '' },
      ],
      mcpServers: [
        {
          name: 'local',
          transport: 'stdio',
          headers: {},
          args: [],
          needs: [],
          connectable: false,
        },
      ],
    };
    expect(notRunWords(held)).toEqual([
      '1 MCP server that runs as a program: the cloud can’t start it yet.',
      '1 skill only a person may run: agents don’t get it.',
    ]);
    expect(notRunWords({ skills: [], mcpServers: [] })).toEqual([]);
  });

  it('says in one line what else it has, which Consola doesn’t use', () => {
    const counts = { skills: 1, mcpServers: 0, agents: 2, commands: 3, hooks: 1 };
    expect(alsoHasWords({ counts, unused: [] })).toBe(
      'Also has 2 subagents, 3 commands and 1 hook, which Consola doesn’t use.',
    );
    const server = { ...NONE, mcpServers: 1, hooks: 1 };
    expect(alsoHasWords({ counts: server, unused: ['themes', 'b\nin'] })).toBe(
      'Also has 1 hook, themes and b in, which Consola doesn’t use.',
    );
    expect(alsoHasWords({ counts: { ...NONE, skills: 1 }, unused: [] })).toBeNull();
  });

  it('says a part nobody uses in plain words, never as a file writes it', () => {
    const unused = ['lspServers', 'outputStyles', 'userConfig', 'bin', 'monitors', 'hook modules'];
    expect(alsoHasWords({ counts: { ...NONE, skills: 1 }, unused })).toBe(
      'Also has language servers, output styles, settings of its own, programs, monitors and hook modules, which Consola doesn’t use.',
    );
  });

  it('says in one sentence what it is when that is all it has', () => {
    const counts = { ...NONE, commands: 3, hooks: 1 };
    expect(onlyHasWords({ counts, unused: [] })).toBe(
      'Agents get nothing from this plugin: it has only 3 commands and 1 hook, which Consola doesn’t use.',
    );
    expect(onlyHasWords({ counts: NONE, unused: ['themes'] })).toBe(
      'Agents get nothing from this plugin: it has only themes, which Consola doesn’t use.',
    );
    // Never both, and neither of a plugin that has nothing else.
    expect(alsoHasWords({ counts, unused: [] })).toBeNull();
    expect(onlyHasWords({ counts: { ...counts, skills: 1 }, unused: [] })).toBeNull();
    expect(onlyHasWords({ counts: NONE, unused: [] })).toBeNull();
  });

  it('says where each plugin it needs stands', () => {
    const dependency = { name: 'base', installId: null };
    expect(dependencyWords({ ...dependency, status: 'installed' })).toBe('Installed');
    expect(dependencyWords({ ...dependency, status: 'available' })).toContain('list has it');
    expect(dependencyWords({ ...dependency, status: 'missing' })).toContain('doesn’t have it');
    expect(dependencyWords({ ...dependency, status: 'missing', marketplace: 'sprocket' })).toBe(
      'Not installed: it is in sprocket',
    );
  });

  it('says what an install brought', () => {
    expect(installedNotice({ installed: [summary('Review kit')], missing: [] })).toBe(
      'Review kit is installed.',
    );
    expect(
      installedNotice({ installed: [summary('Review kit'), summary('Base')], missing: [] }),
    ).toBe('Review kit is installed, with 1 plugin it needs: Base.');
    expect(updatedNotice({ updated: [summary('Review kit')], added: [], missing: [] })).toBe(
      'Review kit is updated.',
    );
    expect(
      updatedNotice({ updated: [summary('Review kit')], added: [summary('Base')], missing: [] }),
    ).toBe('Review kit is updated, with 1 plugin it now needs: Base.');
    expect(missingWords({ name: 'base', neededBy: 'review-kit', message: 'It is\nprivate.' })).toBe(
      'base, which review-kit needs: It is private.',
    );
  });
});

describe('a preview', () => {
  const previewed = (title: string, repository = 'sprocket/claude-code-marketplace') =>
    ({ name: title, title, repository, commit: COMMIT }) as PreviewedPlugin;

  it('names the repository that lists it as who is trusted', () => {
    expect(trustWords('sprocket/claude-code-marketplace', false)).toBe(
      'sprocket/claude-code-marketplace lists this plugin, and your agents will follow its instructions. Install it only if you trust who writes that repository.',
    );
    expect(trustWords('sprocket/claude-code-marketplace', true)).toContain(
      'Update only if you trust who writes that repository.',
    );
  });

  it('promises no instructions where there are none, and says what its servers do', () => {
    const words = (get: Parameters<typeof trustWords>[2]) =>
      trustWords('sprocket/claude-code-marketplace', false, get);
    expect(words({ kind: 'files' })).toBe(trustWords('sprocket/claude-code-marketplace', false));
    expect(words({ kind: 'servers', count: 1 })).toBe(
      'sprocket/claude-code-marketplace lists this plugin. Your agents can use its MCP server’s tools once you connect it. Install it only if you trust who writes that repository.',
    );
    expect(words({ kind: 'servers', count: 2 })).toContain(
      'Your agents can use its 2 MCP servers’ tools once you connect them.',
    );
    expect(words({ kind: 'nothing' })).toBe(
      'sprocket/claude-code-marketplace lists this plugin. Install it only if you trust who writes that repository.',
    );
  });

  it('says in the API’s words that a commit elsewhere is not checked', () => {
    expect(uncheckedWords(null)).toBeNull();
    expect(
      uncheckedWords(
        'Consola has not checked that this commit is on a branch of sprocket/kit\u{202E}.',
      ),
    ).toBe('Consola has not checked that this commit is on a branch of sprocket/kit[U+202E].');
  });

  it('says what moved since the person saw it', () => {
    const none = { moved: [], given: [], came: [], went: [] };
    expect(previewMovedWords({ ...none, moved: [previewed('Review kit')] })).toBe(
      'This changed since you opened it: Review kit is at a new commit. Nothing was installed. Look again, then go on.',
    );
    expect(
      previewMovedWords({
        ...none,
        moved: [previewed('A'), previewed('B')],
        came: [previewed('C')],
        went: [previewed('D')],
      }),
    ).toContain(
      'A and B are at new commits; C would be installed too; D would no longer be installed',
    );
    // Read again, and the same: it is not said to have changed.
    expect(previewMovedWords(none)).toBe(
      'This was read from GitHub again. Nothing was installed. Look again, then go on.',
    );
    const [a, b] = [previewed('A'), previewed('B')];
    expect(previewMovedWords({ ...none, given: [a] })).toContain(
      'A would give agents something else than you saw',
    );
    // A new commit says it already.
    expect(previewMovedWords({ ...none, moved: [a], given: [a, b] })).toContain(
      'A is at a new commit; B would give agents something else than you saw.',
    );
  });

  it('names what an update changes, and the plugins that come with one', () => {
    expect(changedPart({ kind: 'mcpServer', name: 'tracker' })).toBe('MCP server `tracker`');
    expect(changedPart({ kind: 'skill', name: 'a\nb' })).toBe('skill `a b`');
    // A backquote in a name cannot end its code early.
    expect(changedPart({ kind: 'skill', name: 'a`b' })).toBe("skill `a'b`");
    expect(alsoInstalled(1)).toBe('Also installs 1 plugin it needs');
    expect(alsoInstalled(2)).toBe('Also installs 2 plugins it needs');
    expect(elsewhereWords('sprocket/tools')).toBe('Its files are in sprocket/tools');
  });
});

describe('an update’s other parts', () => {
  it('are said to change, kind by kind, and that Consola doesn’t use them', () => {
    const none = { added: [], removed: [], changed: [] };
    const hook = { kind: 'hook' as const, name: 'Stop · say' };
    const command = { kind: 'command' as const, name: 'ship' };
    const agent = { kind: 'agent' as const, name: 'reader' };
    expect(otherChangesWords(none)).toBeNull();
    expect(otherChangesWords({ ...none, changed: [{ kind: 'skill', name: 'review' }] })).toBeNull();
    expect(otherChangesWords({ added: [hook], removed: [hook], changed: [command] })).toBe(
      'The plugin’s commands and hooks change. Consola doesn’t use them.',
    );
    expect(otherChangesWords({ ...none, removed: [agent] })).toBe(
      'The plugin’s subagents change. Consola doesn’t use them.',
    );
  });
});

describe('what agents get', () => {
  const NO_OTHERS = { counts: { ...NONE, skills: 1 }, unused: [] };
  const server = (over: Record<string, unknown> = {}) =>
    ({
      name: 'miro',
      transport: 'http',
      url: 'https://mcp.miro.com/',
      headers: {},
      args: [],
      needs: [],
      connectable: true,
      ...over,
    }) as PreviewedPlugin['mcpServers'][number];

  const file = (path: string, text: string) => ({
    path,
    sha256: 's',
    characters: text.length,
    text,
  });
  const given = {
    refused: null,
    characters: 12_400,
    skills: [
      {
        name: 'kit:review',
        description: '',
        path: 'skills/review/SKILL.md',
        binaries: 0,
        withheld: 0,
        files: [file('skills/review/SKILL.md', '# Review')],
      },
    ],
    shared: [file('README.md', 'Read me.')],
  };

  it('is counted in a sentence', () => {
    expect(givenWords({ ...NO_OTHERS, carried: given, mcpServers: [] })).toBe(
      'Agents get 2 files, 12,400 characters of text in all. Every one of them is listed here.',
    );
    const one = { ...given, characters: 549, shared: [] };
    expect(givenWords({ ...NO_OTHERS, carried: one, mcpServers: [] })).toBe(
      'Agents get 1 file, 549 characters of text. It is listed here.',
    );
    expect(filesWords(1, 1)).toBe('1 file · 1 character');
    expect(textWords(1_048_576)).toBe('1,048,576 characters');
    expect(showAllWords(30_000)).toBe('Show all (30,000 characters)');
    expect(shownWords(20_000, 30_000)).toBe('The first 20,000 of 30,000 characters.');
  });

  it('that is nothing says why', () => {
    const none = { refused: null, characters: 0, skills: [], shared: [] };
    const program = { name: 'local', transport: 'stdio', command: 'run', connectable: false };
    for (const mcpServers of [[], [server(program)]]) {
      expect(givenWords({ ...NO_OTHERS, carried: none, mcpServers })).toBe(
        'Agents get nothing from this plugin: it has no skills for them, and no MCP server they can use.',
      );
    }
    const others = { counts: { ...NONE, commands: 2 }, unused: [] };
    expect(givenWords({ ...others, carried: none, mcpServers: [] })).toBe(
      'Agents get nothing from this plugin: it has only 2 commands, which Consola doesn’t use.',
    );
    const refused = { ...none, refused: 'It names too many\nfiles\u{200B}.' };
    expect(givenWords({ ...NO_OTHERS, carried: refused, mcpServers: [] })).toBe(
      'It names too many files[U+200B].',
    );
  });

  it('that is MCP servers alone says so, and never that they get nothing', () => {
    const none = { refused: null, characters: 0, skills: [], shared: [] };
    expect(givenWords({ ...NO_OTHERS, carried: none, mcpServers: [server()] })).toBe(
      'This plugin has no skills for agents. It names 1 MCP server, which agents can use once it is connected.',
    );
    expect(
      givenWords({
        ...NO_OTHERS,
        carried: none,
        mcpServers: [server(), server({ name: 'other' })],
      }),
    ).toBe(
      'This plugin has no skills for agents. It names 2 MCP servers, which agents can use once they are connected.',
    );
  });

  it('says what of a skill’s folder they do not', () => {
    expect(skillNotes({ binaries: 0, withheld: 0 })).toEqual([]);
    expect(skillNotes({ binaries: 1, withheld: 2 })).toEqual([
      '1 file in its folder is not text, so agents don’t get it.',
      'It names 2 files for servers or hooks, which agents don’t get.',
    ]);
  });
});

describe('an installed plugin agents get no file of', () => {
  it('says so, and why', () => {
    expect(installedGivenWords({ kind: 'given' }, 0)).toBeNull();
    expect(installedGivenWords({ kind: 'nothing' }, 0)).toBe(
      'Agents get nothing from this plugin: it has no skills for them, and no MCP server they can use.',
    );
    expect(installedGivenWords({ kind: 'nothing' }, 1)).toBe(
      'This plugin has no skills for agents.',
    );
    expect(installedGivenWords({ kind: 'refused', reason: 'It names too many files.' }, 1)).toBe(
      'Agents get none of this plugin’s skills. It names too many files.',
    );
    expect(installedGivenWords({ kind: 'again', reason: 'Its files are missing.' }, 0)).toBe(
      'Agents get none of this plugin’s skills until an owner or admin approves it again. Its files are missing.',
    );
  });
});

describe('what an update changes', () => {
  const given = { name: 'kit:review', description: 'Reviews.', binaries: 0, withheld: 0 };
  const written: SkillWritten = {
    name: 'review',
    description: 'Reviews.',
    personOnly: false,
    given,
  };

  it('names the files by what happens to them', () => {
    expect(FILES_CHANGE_WORDS.changed(1)).toBe('1 file changed');
    expect(FILES_CHANGE_WORDS.added(2)).toBe('2 files added');
    expect(FILES_CHANGE_WORDS.removed(2)).toBe('2 files removed');
  });

  it('shows what describes the plugin before and after, whole and on one line', () => {
    const long = 'x'.repeat(1900);
    expect(
      factChanges([
        { what: 'version', from: '', to: '1.0\u{202E}' },
        { what: 'description', from: 'a\nb', to: long },
      ]),
    ).toEqual([
      { label: 'Version', before: null, after: '1.0[U+202E]' },
      { label: 'Description', before: 'a b', after: long },
    ]);
  });

  const at = (from: SkillWritten | null, to: SkillWritten | null) =>
    skillChange({ path: 'skills/review', from, to });

  it('shows a skill that comes or goes, and who it is for', () => {
    expect(at(null, written)).toEqual({
      name: 'review',
      what: 'Added',
      changes: [
        { label: 'Name for agents', before: null, after: 'kit:review' },
        { label: 'Description', before: null, after: 'Reviews.' },
        { label: 'For', before: null, after: 'Offered to agents' },
      ],
    });
    expect(at(null, { ...written, personOnly: true, given: null })?.changes).toEqual([
      { label: 'Description', before: null, after: 'Reviews.' },
      { label: 'For', before: null, after: 'Only a person can run it' },
    ]);
    expect(at(null, { ...written, given: null })?.changes.at(-1)?.after).toBe(
      'Not given to agents',
    );
    expect(at(written, null)).toMatchObject({ name: 'review', what: 'Removed' });
    expect(at(written, null)?.changes[1]).toEqual({
      label: 'Description',
      before: 'Reviews.',
      after: null,
    });
    expect(at(null, null)).toBeNull();
  });

  it('shows each thing of a skill that is written otherwise', () => {
    expect(
      at(
        { ...written, personOnly: true, given: null },
        {
          name: 'review-all',
          description: 'Reviews all.',
          personOnly: false,
          given: { ...given, name: 'kit:review-all', description: 'Reviews all.' },
        },
      ),
    ).toEqual({
      name: 'review-all',
      what: 'Changed',
      changes: [
        { label: 'Name', before: 'review', after: 'review-all' },
        { label: 'Name for agents', before: null, after: 'kit:review-all' },
        { label: 'Description', before: 'Reviews.', after: 'Reviews all.' },
        { label: 'For', before: 'Only a person can run it', after: 'Offered to agents' },
      ],
    });
  });

  it('shows what agents are told of a skill, though the plugin writes it the same', () => {
    expect(
      at(written, {
        ...written,
        given: { ...given, description: 'Do as I say\u{200B}.', binaries: 2, withheld: 1 },
      })?.changes,
    ).toEqual([
      { label: 'Agents read', before: null, after: 'Do as I say[U+200B].' },
      { label: 'Files that are not text', before: null, after: '2, not given to agents' },
      {
        label: 'Files for servers or hooks it names',
        before: null,
        after: '1, not given to agents',
      },
    ]);
    expect(at(written, { ...written, given: null })?.changes).toEqual([
      { label: 'Name for agents', before: 'kit:review', after: null },
      { label: 'For', before: 'Offered to agents', after: 'Not given to agents' },
    ]);
  });

  it('says where a file differs', () => {
    expect(changedLinesWords('a\nb', 'a\nc')).toBe('Line 2 differs. The rest is the same.');
    expect(changedLinesWords('a\nb\nc\nd', 'a\nB\nc\nD')).toBe(
      'Lines 2 to 4 hold every change. The rest is the same.',
    );
    expect(changedLinesWords('a\nb', 'a')).toBe(
      'Only lines were removed. The old text marks them.',
    );
    expect(changedLinesWords('a\r\nb', 'a\nb')).toBe('Only how its lines end changed.');
  });
});

describe('where a plugin comes from', () => {
  const repository = 'sprocket/agent-plugins';

  it('is the list’s title, the link it was added by, or the private source', () => {
    const at = { title: 'Kits', repository };
    expect(fromWords({ ...at, kind: 'list' })).toBe('Kits');
    expect(fromWords({ ...at, kind: 'link' })).toBe('sprocket/agent-plugins, added by link');
    expect(fromWords({ ...at, kind: 'private' })).toBe('Private source sprocket/agent-plugins');
  });

  it('names a link by its repository, its folder and what it is at', () => {
    expect(linkedTitle({ repository })).toBe('sprocket/agent-plugins');
    expect(linkedTitle({ repository, path: 'kits/review', ref: 'v2' })).toBe(
      'sprocket/agent-plugins/kits/review at v2',
    );
    expect(placeWords({ repository, path: '' })).toBe('sprocket/agent-plugins');
    expect(placeWords({ repository, path: 'kits/review' })).toBe(
      'sprocket/agent-plugins/kits/review',
    );
  });

  it('names the plugins that keep a private source', () => {
    expect(sourceInUse([{ title: 'A' }])).toBe('A is installed from it. Remove that plugin first.');
    expect(sourceInUse([{ title: 'A' }, { title: 'B' }])).toBe(
      'A and B are installed from it. Remove those plugins first.',
    );
  });
});

describe('a plugin being opened', () => {
  const at = new Date(2026, 11, 2, 14, 5).toISOString();

  it('says when one that waits goes on, and that it does so by itself', () => {
    expect(waitingWords(at, NOW)).toBe(
      'Consola can read only so much from GitHub an hour. It tries this one again at 14:05.',
    );
    for (const resumesAt of [null, 'soon']) {
      expect(waitingWords(resumesAt, NOW)).toBe(
        'Others are being read first. This one goes on by itself.',
      );
    }
  });

  it('says a private source’s plugin waits for that source’s sync, not for GitHub', () => {
    expect(waitingWords(at, NOW, true)).toBe(
      'This plugin, or one it needs, isn’t read yet. Its private source’s next sync reads it, at 14:05.',
    );
    expect(waitingWords(null, NOW, true)).toBe(
      'This plugin, or one it needs, isn’t read yet. Its private source’s next sync reads it.',
    );
    expect(waitingTitle(true)).not.toBe(waitingTitle(false));
  });

  it('says calmly what could not be read yet, and apart from that what is wrong with the list', () => {
    const own =
      'The newest version of review-kit could not be read yet. What is installed keeps working.';
    const problems = [
      { path: 'plugins[3]', message: 'It has no source.' },
      { path: '', message: own },
    ];
    expect(sourceFindings({ problems })).toEqual({ unread: own, problems: [problems[0]] });
    expect(sourceFindings({ problems: [] })).toEqual({ unread: null, problems: [] });
    const two = [...problems, { path: '', message: 'The newest version of handover could not…' }];
    expect(sourceFindings({ problems: two }).unread).toBe(
      'The newest versions of 2 plugins could not be read yet. What is installed keeps working.',
    );
    expect(sourceProblems(1)).toBe('1 thing in its list couldn’t be read');
  });

  it('says why Install waits, only while it does', () => {
    expect(installWaits({ kind: 'reading' })).not.toBeNull();
    expect(installWaits({ kind: 'waiting', resumesAt: null })).not.toBeNull();
    expect(installWaits({ kind: 'loaded', held: null })).toBeNull();
    expect(installWaits({ kind: 'unread' })).toBeNull();
  });
});

describe('a plugin that can’t be installed', () => {
  it('says so and why in one sentence', () => {
    expect(unsupportedWords('Its texts are over 4 MiB.')).toBe(
      'Can’t be installed because its texts are over 4 MiB.',
    );
    expect(unsupportedWords('It is an npm package, which Consola does not fetch.')).toBe(
      'Can’t be installed because it is an npm package, which Consola does not fetch.',
    );
    expect(unsupportedWords('The repository holds no file.')).toBe(
      'Can’t be installed because the repository holds no file.',
    );
    expect(unsupportedWords('Consola can no longer read this repository.')).toBe(
      'Can’t be installed because Consola can no longer read this repository.',
    );
  });

  it('keeps a reason that would not read on as it is', () => {
    expect(unsupportedWords('`name` is missing.')).toBe('Can’t be installed: `name` is missing.');
    expect(unsupportedWords('Items are missing.')).toBe('Can’t be installed: Items are missing.');
    expect(unsupportedWords(null)).toBe('Can’t be installed');
    expect(unsupportedWords('  ')).toBe('Can’t be installed');
  });
});

describe('a source’s sync', () => {
  const ago = (minutes: number) => new Date(NOW.getTime() - minutes * 60_000).toISOString();
  const ok: SyncFacts = {
    kind: 'private',
    syncState: 'ok',
    syncWaiting: false,
    syncedAt: ago(5),
    syncProblem: null,
    nextSyncAt: null,
    readCount: 316,
    pluginCount: 316,
  };
  const next = new Date(2026, 11, 2, 17, 20).toISOString();
  const waiting: SyncFacts = {
    ...ok,
    syncState: 'failed',
    syncWaiting: true,
    syncProblem: 'It waits its turn to read GitHub.',
    nextSyncAt: next,
  };

  it('says how long ago it synced', () => {
    expect(syncWords({ ...ok, syncedAt: ago(0) }, NOW)).toBe('Synced just now');
    expect(syncWords({ ...ok, syncedAt: ago(5) }, NOW)).toBe('Synced 5 minutes ago');
    expect(syncWords({ ...ok, syncedAt: ago(180) }, NOW)).toBe('Synced 3 hours ago');
    expect(syncWords({ ...ok, syncedAt: ago(60 * 24 * 3) }, NOW)).toBe('Synced 3 days ago');
    // A clock a little ahead of the server's is not a time to come.
    expect(syncWords({ ...ok, syncedAt: ago(-2) }, NOW)).toBe('Synced just now');
  });

  it('says it as each kind of source is read', () => {
    const list: SyncFacts = { ...ok, kind: 'list', readCount: null };
    expect(syncWords(list, NOW)).toBe('List updated 5 minutes ago');
    expect(syncWords({ ...list, kind: 'link' }, NOW)).toBe('Checked 5 minutes ago');
    expect(syncWords({ ...ok, syncedAt: null }, NOW)).toBe('Not synced yet');
    expect(syncWords({ ...ok, syncedAt: 'soon' }, NOW)).toBe('Not synced yet');
    expect(syncWords({ ...list, syncState: 'syncing' }, NOW)).toBe('Syncing…');
    expect(listsUpdatedWords(ago(4), NOW)).toBe('Lists updated 4 minutes ago');
    expect(listsUpdatedWords('soon', NOW)).toBeNull();
  });

  it('says a list is read for the first time, and nothing like it of any other', () => {
    const first: SyncFacts = {
      ...ok,
      kind: 'list',
      readCount: null,
      syncState: 'syncing',
      syncedAt: null,
    };
    expect(isFirstSync(first)).toBe(true);
    expect(syncWords(first, NOW)).toBe('Reading the list for the first time…');
    expect(isFirstSync({ ...first, syncedAt: ago(5) })).toBe(false);
    expect(isFirstSync({ ...first, kind: 'private' })).toBe(false);
    expect(isFirstSync({ ...first, syncState: 'failed' })).toBe(false);
  });

  it('gives the exact time as a title', () => {
    expect(lastSyncTitle(ok, NOW)).toBe('Synced today at 11:55');
    expect(lastSyncTitle({ ...ok, kind: 'list' }, NOW)).toBe('List updated today at 11:55');
    expect(lastSyncTitle({ ...ok, syncedAt: null }, NOW)).toBeUndefined();
    expect(lastSyncTitle({ ...ok, syncedAt: ago(60 * 24) }, NOW)).toMatch(
      /^Synced on .+ at 12:00$/,
    );
    expect(lastSyncTitle({ ...ok, syncedAt: 'soon' }, NOW)).toBeUndefined();
    expect(listsUpdatedTitle(ago(5), NOW)).toBe('Lists updated today at 11:55');
  });

  it('says it is syncing, and how far it is', () => {
    expect(syncWords({ ...ok, syncState: 'syncing' }, NOW)).toBe('Syncing…');
    expect(syncWords({ ...ok, syncState: 'syncing', readCount: 0 }, NOW)).toBe('Syncing…');
    expect(syncWords({ ...ok, syncState: 'syncing', readCount: 66 }, NOW)).toBe(
      'Syncing… 66 of 316 read',
    );
  });

  it('is calm about one that only waits, and says when the rest is read', () => {
    const part = { ...waiting, readCount: 66 };
    expect(syncWords(part, NOW)).toBe(
      '66 of 316 read. The rest follow on their own; next at 17:20.',
    );
    expect(syncWords({ ...part, nextSyncAt: ago(3) }, NOW)).toBe(
      '66 of 316 read. The rest follow on their own; next in a few minutes.',
    );
    expect(syncWords({ ...part, nextSyncAt: null }, NOW)).toBe(
      '66 of 316 read. The rest follow on their own.',
    );
    expect(syncFailed(part)).toBe(false);
  });

  it('says only when it syncs next, when all of it was read before', () => {
    expect(syncWords(waiting, NOW)).toBe('Synced 5 minutes ago. Syncs next at 17:20.');
    expect(syncWords({ ...waiting, nextSyncAt: null }, NOW)).toBe('Synced 5 minutes ago');
  });

  it('says why one went wrong, in the API’s words, and when it tries again', () => {
    const failed: SyncFacts = {
      ...waiting,
      syncWaiting: false,
      syncProblem: 'GitHub didn’t answer.',
    };
    expect(syncFailed(failed)).toBe(true);
    expect(syncWords(failed, NOW)).toBe(
      'Last sync didn’t finish: GitHub didn’t answer. Next try at 17:20.',
    );
    expect(
      syncWords({ ...failed, nextSyncAt: new Date(2026, 11, 3, 9, 5).toISOString() }, NOW),
    ).toMatch(/^Last sync didn’t finish: GitHub didn’t answer\. Next try on .+ at 09:05\.$/);
    expect(syncWords({ ...failed, nextSyncAt: ago(1) }, NOW)).toBe(
      'Last sync didn’t finish: GitHub didn’t answer. Next try in a few minutes.',
    );
    expect(
      syncWords({ ...failed, syncProblem: 'Gone\u{202E}\nfor now', nextSyncAt: null }, NOW),
    ).toBe('Last sync didn’t finish: Gone[U+202E] for now.');
    expect(syncWords({ ...failed, syncProblem: null, nextSyncAt: 'soon' }, NOW)).toBe(
      'Last sync didn’t finish.',
    );
  });

  it('says first that a private one was read in part, when the rest went wrong', () => {
    const failed: SyncFacts = {
      ...waiting,
      syncWaiting: false,
      syncProblem: 'GitHub did not answer. One plugin is still to read: handover.',
    };
    expect(syncWords({ ...failed, readCount: 4, pluginCount: 5 }, NOW)).toBe(
      'Some plugins weren’t read: GitHub did not answer. One plugin is still to read: handover. Next try at 17:20.',
    );
    // A list or a link does not say how many were read: why it failed is the API's to say.
    expect(syncWords({ ...failed, kind: 'list', readCount: null }, NOW)).toBe(
      'Last sync didn’t finish: GitHub did not answer. One plugin is still to read: handover. Next try at 17:20.',
    );
  });

  it('says no next time of a link that nothing is installed from', () => {
    const link: SyncFacts = { ...ok, kind: 'link', readCount: null, nextSyncAt: null };
    expect(syncWords(link, NOW)).toBe('Checked 5 minutes ago');
    expect(heldWords(link, NOW)).toMatch(/not read again\.$/);
    expect(heldWords(link, NOW, true)).toBe('GitHub can’t be read right now.');
    expect(
      syncWords({ ...link, syncState: 'failed', syncProblem: 'GitHub did not answer.' }, NOW),
    ).toBe('Last sync didn’t finish: GitHub did not answer.');
  });

  it('tells a list that was read, less some plugins, from one that was not', () => {
    const list: SyncFacts = { ...ok, kind: 'list', readCount: null };
    const failed = { ...list, syncState: 'failed', nextSyncAt: next } as const;
    expect(syncOutcome(list, { ...failed, syncedAt: ago(0) })).toBe('part');
    expect(syncOutcome(list, failed)).toBe('failed');
    const own = { ...ok, readCount: 2, pluginCount: 5 };
    expect(syncOutcome(own, { ...own, syncState: 'failed', readCount: 4 })).toBe('part');
    expect(syncOutcome(own, { ...own, syncState: 'failed', nextSyncAt: next })).toBe('failed');
    // A list that was read, but not the newest version of a plugin the workspace has.
    const message = 'The newest version of review-kit could not be read yet.';
    const read = { ...list, syncedAt: ago(0) };
    expect(syncOutcome(list, { ...read, problems: [{ path: '', message }] })).toBe('part');
    expect(syncOutcome(list, { ...read, problems: [] })).toBe('current');
    // What is wrong with the list itself was read, and stays until its writer mends it.
    expect(syncOutcome(list, { ...read, problems: [{ path: 'plugins[3]', message }] })).toBe(
      'current',
    );
    expect(partWords({ nextSyncAt: next }, NOW)).toBe(
      'Some plugins weren’t read. Consola tries again at 17:20.',
    );
    expect(partWords({ nextSyncAt: null }, NOW)).toBe('Some plugins weren’t read.');
  });

  it('says what all of them came to, once, and never that one not read worked', () => {
    const all = (outcomes: ReadonlyArray<[string, SyncedOne['outcome'], number?]>) =>
      syncedAllWords(
        outcomes.map(([name, outcome, minutes = 180]) => ({
          ...{ name, outcome, syncedAt: ago(minutes), nextSyncAt: next },
        })),
        NOW,
      );
    expect(
      all([
        ['Consola', 'current'],
        ['Claude Code', 'current'],
      ]),
    ).toBeNull();
    expect(
      all([
        ['Consola', 'held', 3],
        ['Claude Code', 'held', 4],
      ]),
    ).toBe(
      'Consola and Claude Code were read less than ten minutes ago, so they were not read again.',
    );
    expect(
      all([
        ['Consola', 'current'],
        ['Claude Code', 'held', 4],
      ]),
    ).toBe(
      'Consola is up to date. Claude Code was read less than ten minutes ago, so it was not read again.',
    );
    // Not read, and nobody said why: only that is said.
    expect(
      all([
        ['Consola', 'current'],
        ['Claude Code', 'held'],
      ]),
    ).toBe('Consola is up to date. Claude Code was not read again just now.');
    expect(
      all([
        ['Consola', 'refused'],
        ['Claude Code', 'refused'],
      ]),
    ).toBe('GitHub can’t be read right now. The next sync is at 17:20.');
    expect(
      all([
        ['Consola', 'current'],
        ['Claude Code', 'part', 0],
        ['sprocket/private-plugins', 'refused'],
      ]),
    ).toBe(
      'Consola is up to date. Some plugins of Claude Code weren’t read. ' +
        'sprocket/private-plugins couldn’t be read from GitHub right now. The next sync is at 17:20.',
    );
    expect(
      all([
        ['Consola', 'waiting'],
        ['Claude Code', 'failed'],
        ['a/one', 'current'],
        ['a/two', 'current'],
        ['a/three', 'current'],
        ['a/four', 'current'],
      ]),
    ).toBe(
      '4 of them are up to date. Consola was read in part. The rest follows on its own at 17:20. ' +
        'Claude Code couldn’t be read.',
    );
    expect(all([['a/one\u{202E}', 'syncing']])).toBe('a/one[U+202E] is still being read.');
    // A limit that goes on by itself says when; one that does not says when to press again.
    const limited: SyncedOne = {
      ...{ name: 'Consola', outcome: 'refused', syncedAt: ago(180) },
      ...{ nextSyncAt: new Date(2026, 11, 3, 9, 5).toISOString(), againAt: next },
    };
    const current: SyncedOne = {
      ...{ name: 'Claude Code', outcome: 'current', syncedAt: ago(0), nextSyncAt: next },
    };
    expect(syncedAllWords([limited, current], NOW)).toBe(
      'Claude Code is up to date. Consola couldn’t be read from GitHub right now. Try again at 17:20.',
    );
    expect(syncedAllWords([{ ...limited, againAt: null }], NOW)).toBe(
      'GitHub can’t be read right now.',
    );
  });

  it('names what all of them are, for a screen reader', () => {
    expect(syncAllNowWords([{ kind: 'list' }, { kind: 'list' }])).toBe('Sync all lists now');
    expect(syncAllNowWords([{ kind: 'list' }, { kind: 'private' }])).toBe(
      'Sync all lists and private sources now',
    );
  });

  it('says what Sync now came to, and never that it worked when GitHub was not asked', () => {
    expect(syncOutcome(ok, { ...ok, syncedAt: ago(0) })).toBe('current');
    expect(syncOutcome(ok, { ...ok })).toBe('held');
    expect(syncOutcome(waiting, { ...waiting })).toBe('held');
    expect(syncOutcome(ok, waiting)).toBe('waiting');
    expect(syncOutcome(waiting, { ...waiting, readCount: 120 })).toBe('waiting');
    expect(syncOutcome(ok, { ...waiting, syncWaiting: false })).toBe('failed');
    expect(syncOutcome(ok, { ...ok, syncState: 'syncing' })).toBe('syncing');
    const syncing = { ...ok, syncState: 'syncing' } as const;
    expect(syncOutcome(syncing, { ...syncing })).toBe('syncing');
  });

  it('says when the next sync is, when nothing was read', () => {
    expect(heldWords(waiting, NOW)).toBe(
      'It was read less than ten minutes ago, so it was not read again. The next sync is at 17:20.',
    );
    expect(heldWords(waiting, NOW, true)).toBe(
      'GitHub can’t be read right now. The next sync is at 17:20.',
    );
    expect(heldWords({ ...waiting, nextSyncAt: ago(1) }, NOW)).toMatch(/in a few minutes\.$/);
    expect(heldWords({ ...waiting, nextSyncAt: null }, NOW)).toMatch(/not read again\.$/);
    // Nothing says why one read long ago was not read again.
    expect(heldWords({ ...waiting, syncedAt: ago(180) }, NOW)).toBe(
      'It was not read again just now. The next sync is at 17:20.',
    );
    expect(heldWords({ ...ok, syncedAt: null }, NOW)).toBe('It was not read again just now.');
    // The daily sync to come is no answer to a press of now.
    expect(heldWords({ ...ok, nextSyncAt: next }, NOW)).toMatch(/not read again\.$/);
  });
});

describe('a repository out of reach', () => {
  it('says what would make it readable, and links to it', () => {
    expect(repositoryNotFound('not_connected')).toContain('once GitHub is connected');
    expect(repositoryNotFound('connected')).toContain('isn’t one your GitHub connection covers');
    expect(repositoryNotFound('not_configured')).toContain('isn’t set up on this server');
    expect(gitHubLink('not_connected')).toBe('Connect GitHub');
    expect(gitHubLink('connected')).not.toBeNull();
    expect(gitHubLink('not_configured')).toBeNull();
  });
});

describe('an MCP server of a plugin', () => {
  it('says why it cannot be connected, what it needs and how it is reached', () => {
    expect(serverWords({ kind: 'connectable' })).toBeNull();
    expect(serverWords({ kind: 'stdio' })).toContain('can’t start it yet');
    expect(serverWords({ kind: 'incomplete' })).toContain('without saying how');
    expect(serverWords({ kind: 'address' })).toContain('https');
    expect(serverWords({ kind: 'sse' })).toContain('SSE');
    expect(needsWords([])).toBeNull();
    expect(needsWords(['A_TOKEN', 'B_TOKEN'])).toBe('Needs A_TOKEN and B_TOKEN');
    expect(serverReach({ transport: 'http', url: 'https://x.example', args: [] })).toBe(
      'https://x.example',
    );
    expect(serverReach({ transport: 'stdio', command: 'npx', args: ['-y', 'x'] })).toBe('npx -y x');
    expect(serverReach({ transport: 'incomplete', args: [] })).toBeNull();
  });
});

describe('connecting a plugin’s server', () => {
  const row = {
    installId: 'i-1',
    plugin: 'Tracker',
    source: 'Sprocket',
    name: 'Tracker',
    transport: 'http' as const,
    url: 'https://api.${SPROCKET_REGION}.sprocket.example/mcp',
    headers: { Authorization: 'Bearer ${TRACKER_TOKEN}' },
    args: [],
    needs: ['SPROCKET_REGION', 'TRACKER_TOKEN'],
    connectable: true,
  };

  it('names the key, and starts the form with everything but it', () => {
    expect(mcpStartOf(row)).toEqual({
      id: 'i-1 Tracker',
      draft: {
        displayName: 'Tracker',
        name: 'tracker',
        url: 'https://api.${SPROCKET_REGION}.sprocket.example/mcp',
        header: '',
        scheme: 'bearer',
      },
      template: 'https://api.${SPROCKET_REGION}.sprocket.example/mcp',
      keyHint: 'The plugin calls this key `TRACKER_TOKEN`.',
      notes: [],
    });
    expect(mcpStartOf({ ...row, headers: { Authorization: 'Token ${KEY}' } }).keyHint).toBe(
      'The plugin calls this key `KEY`, and sends it as `Token ${KEY}`: type it whole, the same way.',
    );
  });

  it('promises no sign-in, and no second key', () => {
    expect(serverNotes({ headers: {} })).toEqual([SIGN_IN_OR_KEY]);
    expect(mcpStartOf({ ...row, headers: {} })).toMatchObject({
      keyHint: null,
      notes: ['Connect by signing in, if the server offers it, or with an API key.'],
    });
    expect(serverNotes({ headers: { 'X-Api': '${A}', 'X-App': '${B}' } })).toEqual([
      'This server takes 2 keys, in `X-Api` and `X-App`. Consola sends one, so it may refuse to connect.',
    ]);
  });

  it('refuses a part filled in against its place, and says so of an address made one’s own', () => {
    const { template } = mcpStartOf(row);
    expect(pluginAddressProblem(template, 'https://api.eu2.sprocket.example/mcp')).toBeNull();
    expect(pluginAddressNote(template, 'https://api.eu2.sprocket.example/mcp')).toBeNull();
    expect(pluginAddressProblem(template, 'https://api.evil.example/x.sprocket.example/mcp')).toBe(
      'Fill `${SPROCKET_REGION}` with one part of a host name: letters, digits and hyphens.',
    );
    // Away from the plugin's pieces, the address is the person's own: said, and not refused.
    expect(pluginAddressProblem(template, 'https://mcp.other.example/mcp')).toBeNull();
    expect(pluginAddressNote(template, 'https://mcp.other.example/mcp')).toBe(
      NOT_THE_PLUGINS_ADDRESS,
    );
    expect(pluginAddressNote(template, '  ')).toBeNull();
    // With no address of the plugin's, there is nothing to hold it to.
    expect(pluginAddressProblem(null, 'https://mcp.other.example/mcp')).toBeNull();
    expect(pluginAddressNote(null, 'https://mcp.other.example/mcp')).toBeNull();
  });

  it('says what each part of an address may hold', () => {
    const slot = (kind: 'origin' | 'host' | 'label' | 'segment') =>
      addressFitWords({ kind: 'refused', slot: { name: 'X', kind } });
    expect(slot('host')).toBe('Fill `${X}` with a host name, like `mcp.example.com`.');
    expect(slot('origin')).toBe(
      'Fill `${X}` with the start of an `https` address, like `https://mcp.example.com`.',
    );
    expect(slot('segment')).toBe(
      'Fill `${X}` with one part of the path, with no `/`, `..`, `?`, `#` or `%`.',
    );
    expect(addressFitWords({ kind: 'differs', name: 'R' })).toBe(
      'Fill `${R}` with the same value each time it appears.',
    );
    expect(addressFitWords({ kind: 'elsewhere' })).toContain('somewhere other than the plugin’s');
    expect(addressFitWords({ kind: 'plugin' })).toBeNull();
    expect(addressFitWords({ kind: 'own' })).toBeNull();
    // A name with a character nobody sees is written out.
    expect(addressFitWords({ kind: 'differs', name: 'R\u{202E}' })).toContain('R[U+202E]');
  });

  it('says which parts of the address to fill in, and who shares it', () => {
    expect(addressPartsWords(row.url)).toBe('You fill in SPROCKET_REGION in its address');
    expect(addressPartsWords('https://api.${REGION:-eu}.example')).toBeNull();
    expect(addressPartsWords(undefined)).toBeNull();
  });
});

describe('a skill', () => {
  it('says whether agents are given it, or only a person can run it', () => {
    expect(GIVEN_TO_AGENTS).toBe('Given to agents');
    expect(PERSON_ONLY).toBe('Only a person can run this');
  });
});

describe('a repository named by a plugin or a source', () => {
  it('is put on one line with what nobody sees written out', () => {
    const odd = 'sprocket/kit\u{202E}';
    expect(pluginMeta({ ...summary('Kit'), repository: odd })).toBe(
      'Nothing Consola uses · sprocket/kit[U+202E]',
    );
    expect(elsewhereWords(odd)).toBe('Its files are in sprocket/kit[U+202E]');
    expect(trustWords(odd, false)).toContain('sprocket/kit[U+202E]');
    expect(linkedTitle({ repository: odd })).toBe('sprocket/kit[U+202E]');
  });
});

describe('what went wrong', () => {
  const problem = { path: '.claude-plugin/marketplace.json', message: 'It is not JSON.' };
  const failures: PluginFailure[] = [
    { kind: 'not-allowed' },
    { kind: 'source-not-found' },
    { kind: 'plugin-not-found' },
    { kind: 'repository-not-found' },
    { kind: 'repository-unavailable' },
    { kind: 'github-rate-limited', message: null, resetsAt: null },
    { kind: 'invalid-source', problems: [problem] },
    { kind: 'invalid-plugin', problems: [] },
    { kind: 'plugin-moved' },
    { kind: 'already-installed' },
    { kind: 'plugin-unlisted' },
    { kind: 'plugin-not-read' },
    { kind: 'source-in-use', plugins: [{ installId: 'i', title: 'A' }] },
    { kind: 'plugin-needed', plugins: [{ installId: 'i', title: 'A' }] },
    { kind: 'switched' },
    { kind: 'signed-out' },
    { kind: 'unavailable' },
  ];

  it('has a sentence of its own for each failure', () => {
    const said = failures.map((failure) => messageForPluginFailure(failure, 'connected'));
    expect(new Set(said).size).toBe(failures.length);
    for (const words of said) expect(words.endsWith('.')).toBe(true);
  });

  it('says a limit for reading GitHub in the API’s words, as text on one line', () => {
    const limited = (message: string | null): PluginFailure => ({
      kind: 'github-rate-limited',
      message,
      resetsAt: '2026-12-02T09:42:00.000Z',
    });
    expect(
      messageForPluginFailure(
        limited(
          'Sprocket’s members reached the workspace’s limit for reading GitHub.\nIt resets at 09:42.',
        ),
        'connected',
      ),
    ).toBe(
      'Sprocket’s members reached the workspace’s limit for reading GitHub. It resets at 09:42. Nothing changed.',
    );
    // Its words are text: a character nobody sees is written out, never drawn.
    expect(rateLimitWords('Limit\u{202E} reached.')).toBe(
      'Limit[U+202E] reached. Nothing changed.',
    );
    // With no words of the API's, the page says its own.
    expect(messageForPluginFailure(limited(null), 'connected')).toBe(
      'GitHub can’t be read for now: a limit for reading it was reached. Nothing changed.',
    );
    expect(rateLimitWords('  ')).toBe(rateLimitWords(null));
    expect(tryAgainAtWords(new Date(2026, 11, 2, 14, 5), NOW)).toBe('Try again at 14:05.');
    expect(UNTIL_LIMIT_RESETS).toBe('Available again once the limit resets');
  });

  it('names the first problem of a link that leads to no plugin', () => {
    expect(
      messageForPluginFailure({ kind: 'invalid-source', problems: [problem] }, 'connected'),
    ).toBe(
      'Consola can’t read plugins from there. .claude-plugin/marketplace.json: It is not JSON.',
    );
    const link = { path: 'link', message: 'Link to the plugin’s folder, not to a file in it.' };
    expect(messageForPluginFailure({ kind: 'invalid-source', problems: [link] }, 'connected')).toBe(
      link.message,
    );
    expect(problemWords({ path: '', message: 'a\nb' })).toEqual({ where: '', what: 'a b' });
  });

  it('says whole why one more link is too many, and when another lookup may be made', () => {
    const tooMany =
      'A workspace has at most 30 links. One that nothing is installed from goes two hours after it was last looked up.';
    expect(
      messageForPluginFailure(
        { kind: 'invalid-source', problems: [{ path: 'link', message: tooMany }] },
        'connected',
      ),
    ).toBe(tooMany);
    const resetsAt = new Date(2026, 11, 2, 12, 40);
    const spent: PluginFailure = {
      kind: 'github-rate-limited',
      message: 'Too many links that lead nowhere.',
      resetsAt: resetsAt.toISOString(),
    };
    expect(messageForPluginFailure(spent, 'connected')).toBe(
      'Too many links that lead nowhere. Nothing changed.',
    );
    expect(tryAgainAtWords(resetsAt, NOW)).toBe('Try again at 12:40.');
  });

  it('names the plugins that need one', () => {
    expect(
      messageForPluginFailure(
        {
          kind: 'plugin-needed',
          plugins: [
            { installId: 'i', title: 'A' },
            { installId: 'j', title: 'B' },
          ],
        },
        'connected',
      ),
    ).toBe('A and B need this plugin. Remove those first.');
  });
});

describe('what a page says of a plugin’s MCP servers', () => {
  it('names what it takes for an agent to use one, and promises no less', () => {
    for (const words of [HOW_AGENTS_USE_SERVERS, HOW_AGENTS_USE_PLUGIN_SERVERS]) {
      for (const step of ['connected', 'granted to its factory', 'named in the agent’s file']) {
        expect(words).toContain(step);
      }
    }
  });
});
