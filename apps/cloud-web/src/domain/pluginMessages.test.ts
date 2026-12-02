import { describe, expect, it } from 'vitest';
import {
  countsWords,
  dayWords,
  dependencyWords,
  gitHubLink,
  hookTitle,
  installedNotice,
  installedWords,
  listed,
  marketplaceInUse,
  marketplaceMeta,
  messageForPluginFailure,
  missingWords,
  needsWords,
  neededByWords,
  notRunWords,
  problemWords,
  readWords,
  repositoryNotFound,
  serverReach,
  serverWords,
  versionWords,
} from './pluginMessages';
import type { PluginFailure, PluginPartsHeld, PluginSummary } from './plugins';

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
    expect(notRunWords({ skills: [], mcpServers: [], agents: [], commands: [], hooks: [] })).toEqual(
      [],
    );
  });

  it('says where each plugin it needs stands', () => {
    const dependency = { name: 'base', installId: null };
    expect(dependencyWords({ ...dependency, status: 'available' })).toBe('Installed with it');
    expect(dependencyWords({ ...dependency, status: 'installed' })).toBe('Installed');
    expect(dependencyWords({ ...dependency, status: 'missing' })).toBe('Not in this marketplace');
    expect(dependencyWords({ ...dependency, status: 'missing', marketplace: 'sprocket' })).toBe(
      'In sprocket: install it yourself',
    );
  });

  it('says what an install brought', () => {
    expect(installedNotice({ installed: [summary('Review kit')], missing: [] })).toBe(
      'Review kit is installed.',
    );
    expect(
      installedNotice({ installed: [summary('Review kit'), summary('Base')], missing: [] }),
    ).toBe('Review kit is installed, with 1 plugin it needs: Base.');
    expect(missingWords({ name: 'base', neededBy: 'review-kit', message: 'It is\nprivate.' })).toBe(
      'base, which review-kit needs: It is private.',
    );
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

describe('a repository out of reach', () => {
  it('says what would make it readable, and links to it', () => {
    expect(repositoryNotFound('not_connected')).toContain('connect GitHub');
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
    expect(needsWords([])).toBeNull();
    expect(needsWords(['A_TOKEN', 'B_TOKEN'])).toBe('Needs A_TOKEN and B_TOKEN');
    expect(serverReach({ transport: 'http', url: 'https://x.example', args: [] })).toBe(
      'https://x.example',
    );
    expect(serverReach({ transport: 'stdio', command: 'npx', args: ['-y', 'x'] })).toBe('npx -y x');
    expect(serverReach({ transport: 'incomplete', args: [] })).toBeNull();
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
