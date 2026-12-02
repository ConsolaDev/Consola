import { describe, expect, it } from 'vitest';
import {
  addressFitWords,
  addressPartsWords,
  alsoInstalled,
  changedPart,
  countsWords,
  dayWords,
  dependencyWords,
  elsewhereWords,
  GIVEN_TO_AGENTS,
  gitHubLink,
  hookTitle,
  installedNotice,
  installedWords,
  listed,
  marketplaceInUse,
  marketplaceMeta,
  MAY_ASK_TO_SIGN_IN,
  mcpStartOf,
  messageForPluginFailure,
  missingWords,
  needsWords,
  neededByWords,
  NOT_THE_PLUGINS_ADDRESS,
  notRunWords,
  pluginFacts,
  previewFacts,
  pluginAddressNote,
  pluginAddressProblem,
  PERSON_ONLY,
  pluginMeta,
  previewMovedWords,
  problemWords,
  rateLimitWords,
  readWords,
  repositoryNotFound,
  sameAddressWords,
  serverNotes,
  serverReach,
  serverWords,
  sourceWords,
  syncWords,
  trustUpdateWords,
  trustWords,
  UNTIL_LIMIT_RESETS,
  updatedNotice,
  versionWords,
} from './pluginMessages';
import type { PluginFailure, PluginPartsHeld, PluginSummary, PreviewedPlugin } from './plugins';

const COMMIT = '4f1c2d3e4f5a6b7c8d9e0f1a2b3c4d5e6f7a8b9c';
const NOW = new Date(2026, 11, 2, 12, 0);
const NONE = { skills: 0, mcpServers: 0, agents: 0, commands: 0, hooks: 0 };

const summary = (title: string): PluginSummary => ({
  installId: `i-${title}`,
  name: title,
  title,
  description: '',
  marketplaceId: 'm-1',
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
    expect(countsWords({ ...NONE, hooks: 1, commands: 2 })).toBe('2 commands · 1 hook');
    expect(countsWords(NONE)).toBe('Nothing Consola uses');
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
      agents: [],
      commands: [{ name: 'c', description: '', path: 'commands/c.md', text: '' }],
      hooks: [{ event: 'Stop', type: 'command' }],
    };
    expect(notRunWords(held)).toEqual([
      '1 hook: Consola never runs a plugin’s hooks.',
      '1 command: shown, and not run yet.',
      '1 MCP server that runs as a program: the cloud can’t start it yet.',
      '1 skill only a person may run: agents don’t get it.',
    ]);
    expect(
      notRunWords({ skills: [], mcpServers: [], agents: [], commands: [], hooks: [] }),
    ).toEqual([]);
  });

  it('says where each plugin it needs stands', () => {
    const dependency = { name: 'base', installId: null };
    expect(dependencyWords({ ...dependency, status: 'installed' })).toBe('Installed');
    expect(dependencyWords({ ...dependency, status: 'available' })).toContain('has it');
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

  it('names every repository its instructions come from, each once', () => {
    expect(trustWords([previewed('A'), previewed('B'), previewed('C', 'sprocket/base')])).toContain(
      'from sprocket/claude-code-marketplace and sprocket/base, and your agents will follow them',
    );
    expect(trustUpdateWords([previewed('A')])).toContain('new instructions');
  });

  it('says what moved since the person saw it', () => {
    const none = { moved: [], came: [], went: [] };
    expect(previewMovedWords({ ...none, moved: [previewed('Review kit')] })).toBe(
      'This changed since you opened it: Review kit is at a new commit. Nothing was installed. Look again, then go on.',
    );
    expect(
      previewMovedWords({
        moved: [previewed('A'), previewed('B')],
        came: [previewed('C')],
        went: [previewed('D')],
      }),
    ).toContain(
      'A and B are at new commits; C would be installed too; D would no longer be installed',
    );
    expect(previewMovedWords(none)).toContain('the marketplace was read again');
  });

  it('names what an update changes, and the plugins that come with one', () => {
    expect(changedPart({ kind: 'mcpServer', name: 'tracker' })).toBe('MCP server `tracker`');
    expect(changedPart({ kind: 'agent', name: 'a\nb' })).toBe('subagent `a b`');
    // A backquote in a name cannot end its code early.
    expect(changedPart({ kind: 'skill', name: 'a`b' })).toBe("skill `a'b`");
    expect(alsoInstalled(1)).toBe('Also installs 1 plugin it needs');
    expect(alsoInstalled(2)).toBe('Also installs 2 plugins it needs');
    expect(elsewhereWords('sprocket/tools')).toBe('Its files are in sprocket/tools');
  });
});

describe('a marketplace', () => {
  it('says its repository, who can see it and how much it lists', () => {
    const marketplace = {
      repository: 'sprocket/claude-code-marketplace',
      visibility: 'private' as const,
      pluginCount: 1,
      commit: COMMIT,
      readAt: NOW.toISOString(),
    };
    expect(marketplaceMeta(marketplace)).toBe(
      'sprocket/claude-code-marketplace · Private · 1 plugin',
    );
    expect(marketplaceMeta({ ...marketplace, ref: 'next', visibility: 'public' })).toBe(
      'sprocket/claude-code-marketplace at next · Public · 1 plugin',
    );
    expect(marketplaceMeta({ ...marketplace, owner: 'Sprocket' })).toBe(
      'sprocket/claude-code-marketplace · Private · 1 plugin · By Sprocket',
    );
    expect(readWords(marketplace, NOW)).toBe('Read today, at commit 4f1c2d3');
    expect(readWords({ ...marketplace, readAt: 'x' }, NOW)).toBe('Read at commit 4f1c2d3');
  });

  it('names the plugins that keep it', () => {
    expect(marketplaceInUse([{ title: 'A' }])).toBe(
      'A is installed from it. Remove that plugin first.',
    );
    expect(marketplaceInUse([{ title: 'A' }, { title: 'B' }])).toBe(
      'A and B are installed from it. Remove those plugins first.',
    );
  });
});

describe('a marketplace’s sync', () => {
  const ok = { syncState: 'ok', syncProblem: null, nextSyncAt: null } as const;
  const ago = (minutes: number) => new Date(NOW.getTime() - minutes * 60_000).toISOString();

  it('says how long ago it synced', () => {
    expect(syncWords({ ...ok, syncedAt: ago(0) }, NOW)).toBe('Synced just now');
    expect(syncWords({ ...ok, syncedAt: ago(5) }, NOW)).toBe('Synced 5 minutes ago');
    expect(syncWords({ ...ok, syncedAt: ago(180) }, NOW)).toBe('Synced 3 hours ago');
    expect(syncWords({ ...ok, syncedAt: ago(60 * 24 * 3) }, NOW)).toBe('Synced 3 days ago');
    expect(syncWords({ ...ok, syncedAt: null }, NOW)).toBe('Not synced yet');
    // A clock a little ahead of the server's is not a time to come.
    expect(syncWords({ ...ok, syncedAt: ago(-2) }, NOW)).toBe('Synced just now');
  });

  it('says it is syncing', () => {
    expect(syncWords({ ...ok, syncState: 'syncing', syncedAt: ago(90) }, NOW)).toBe('Syncing…');
  });

  it('says why the last sync failed, in the API’s words, and when it tries again', () => {
    const failed = {
      syncState: 'failed',
      syncedAt: ago(600),
      syncProblem: 'GitHub didn’t answer.',
      nextSyncAt: new Date(2026, 11, 2, 14, 0).toISOString(),
    } as const;
    expect(syncWords(failed, NOW)).toBe(
      'Last sync failed: GitHub didn’t answer. Next try at 14:00.',
    );
    expect(
      syncWords({ ...failed, nextSyncAt: new Date(2026, 11, 3, 9, 5).toISOString() }, NOW),
    ).toMatch(/^Last sync failed: GitHub didn’t answer\. Next try on .+ at 09:05\.$/);
    expect(
      syncWords({ ...failed, syncProblem: 'Gone\u{202E}\nfor now', nextSyncAt: null }, NOW),
    ).toBe('Last sync failed: Gone[U+202E] for now.');
    expect(syncWords({ ...failed, syncProblem: null, nextSyncAt: 'soon' }, NOW)).toBe(
      'Last sync failed.',
    );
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
    marketplace: 'Sprocket',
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
    expect(serverNotes({ headers: {} })).toEqual([MAY_ASK_TO_SIGN_IN]);
    expect(mcpStartOf({ ...row, headers: {} })).toMatchObject({
      keyHint: null,
      notes: ['This server may ask you to sign in. Consola connects with an API key for now.'],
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
    expect(sameAddressWords(['Atlas', 'Jig'])).toBe('Same address as Atlas and Jig');
    expect(sameAddressWords([])).toBeNull();
  });
});

describe('a skill', () => {
  it('says whether agents are given it, or only a person can run it', () => {
    expect(GIVEN_TO_AGENTS).toBe('Given to agents');
    expect(PERSON_ONLY).toBe('Only a person can run this');
  });
});

describe('a repository named by a plugin or a marketplace', () => {
  it('is put on one line with what nobody sees written out', () => {
    const odd = 'sprocket/kit\u{202E}';
    expect(pluginMeta({ ...summary('Kit'), repository: odd })).toBe(
      'Nothing Consola uses · sprocket/kit[U+202E]',
    );
    expect(elsewhereWords(odd)).toBe('Its files are in sprocket/kit[U+202E]');
    expect(trustWords([{ repository: odd }])).toContain('sprocket/kit[U+202E]');
    expect(marketplaceMeta({ repository: odd, visibility: 'public', pluginCount: 1 })).toBe(
      'sprocket/kit[U+202E] · Public · 1 plugin',
    );
  });
});

describe('a hook', () => {
  it('is named by its event and what it matches', () => {
    expect(hookTitle({ event: 'PostToolUse', matcher: 'Edit|Write' })).toBe(
      'PostToolUse on Edit|Write',
    );
    expect(hookTitle({ event: 'Stop', matcher: '' })).toBe('Stop');
  });
});

describe('what went wrong', () => {
  const problem = { path: '.claude-plugin/marketplace.json', message: 'It is not JSON.' };
  const failures: PluginFailure[] = [
    { kind: 'not-allowed' },
    { kind: 'marketplace-not-found' },
    { kind: 'plugin-not-found' },
    { kind: 'repository-not-found' },
    { kind: 'repository-unavailable' },
    { kind: 'github-rate-limited', message: null, resetsAt: null },
    { kind: 'marketplace-exists' },
    { kind: 'invalid-marketplace', problems: [problem] },
    { kind: 'invalid-plugin', problems: [] },
    { kind: 'plugin-moved' },
    { kind: 'already-installed' },
    { kind: 'plugin-unlisted' },
    { kind: 'marketplace-in-use', plugins: [{ installId: 'i', title: 'A' }] },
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
    expect(UNTIL_LIMIT_RESETS).toBe('Available again once the limit resets');
  });

  it('names the first problem of a repository that is no marketplace', () => {
    expect(
      messageForPluginFailure({ kind: 'invalid-marketplace', problems: [problem] }, 'connected'),
    ).toBe(
      'That repository isn’t a marketplace Consola can read. .claude-plugin/marketplace.json: It is not JSON.',
    );
    expect(problemWords({ path: '', message: 'a\nb' })).toEqual({ where: '', what: 'a b' });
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
