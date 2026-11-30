import type { ServerProviderSkill, ServerProviderSlashCommand } from '@consola/harness-core';
import { describe, expect, it } from 'vite-plus/test';

import {
  composerMenu,
  composerPick,
  detectComposerTrigger,
  nudgedComposerMenuItemId,
  pastedPathQueryLength,
  resolveComposerMenuActiveItemId,
  searchProviderSkills,
} from './composerMenu.ts';
import type { ComposerMenuInput } from './composerMenu.ts';

const skill = (name: string, extra: Partial<ServerProviderSkill> = {}): ServerProviderSkill => ({
  name,
  path: `/Users/sprocket/.claude/skills/${name}/SKILL.md`,
  enabled: true,
  ...extra,
});

const slashCommands: ServerProviderSlashCommand[] = [
  { name: 'review', description: 'Review the changes' },
  { name: 'compact', description: 'Compact the conversation' },
  { name: 'clear', description: 'Clear the conversation' },
  { name: 'ui', description: 'The ui command' },
];
const skills = [
  skill('ui', { description: 'Design the interface', scope: 'user' }),
  skill('release-notes', { shortDescription: 'Write release notes', scope: 'project' }),
  skill('hidden', { userInvocable: false }),
];

const menuFor = (text: string, overrides: Partial<ComposerMenuInput> = {}) =>
  composerMenu({
    trigger: detectComposerTrigger(text, text.length),
    text,
    provider: 'claudeAgent',
    slashCommands,
    skills,
    scanning: false,
    paths: { entries: [], searchedQuery: '', pending: false },
    freshSession: true,
    hasAttachments: false,
    ...overrides,
  });

describe('which word opens which menu', () => {
  it.each([
    ['/', 'slash-command'],
    ['fix $', 'skill'],
    ['see @', 'path'],
    ['see @src/ma', 'path'],
  ])('%j opens the %s menu', (text, kind) => {
    expect(detectComposerTrigger(text, text.length)?.kind).toBe(kind);
  });

  it.each(['costs $5', 'about $10k', 'about €9.99', 'run /usr/bin', 'plain words'])(
    '%j opens no menu',
    (text) => {
      expect(detectComposerTrigger(text, text.length)).toBeNull();
    },
  );
});

describe('the / menu', () => {
  it("lists t3's own commands first, then the harness's for the folder, then skills as /skill:name", () => {
    const { items } = menuFor('/');
    expect(items.map((item) => item.label)).toEqual([
      '/model',
      '/clear',
      '/review',
      '/compact',
      '/skill:ui',
      '/skill:release-notes',
    ]);
  });

  it("hides the harness's /clear behind t3's own, and /compact unless it stands alone", () => {
    const labels = menuFor('/').items.map((item) => item.label);
    expect(labels.filter((label) => label === '/clear')).toHaveLength(1);
    expect(menuFor('/', { freshSession: false }).items.map((item) => item.id)).toContain(
      'provider-slash-command:claudeAgent:clear',
    );
    expect(menuFor('/comp').items.map((item) => item.label)).toEqual(['/compact']);
    expect(menuFor('/comp', { hasAttachments: true }).items).toEqual([]);
    const text = '/comp then more';
    const followed = composerMenu({
      trigger: detectComposerTrigger(text, 5),
      text,
      provider: 'claudeAgent',
      slashCommands,
      skills,
      scanning: false,
      paths: { entries: [], searchedQuery: '', pending: false },
      freshSession: true,
      hasAttachments: false,
    });
    expect(followed.items).toEqual([]);
  });

  it('drops a command whose name a listed skill takes', () => {
    expect(menuFor('/ui').items.map((item) => item.id)).toEqual(['skill:claudeAgent:ui']);
  });

  it('lists skills alone past the start of a message, and /model', () => {
    expect(menuFor('fix this /').items.map((item) => item.label)).toEqual([
      '/model',
      '/skill:ui',
      '/skill:release-notes',
    ]);
  });

  it('ranks by name before description', () => {
    expect(menuFor('/rev').items.map((item) => item.label)).toEqual(['/review']);
    expect(menuFor('/changes').items.map((item) => item.label)).toEqual(['/review']);
  });

  it('offers /side and /btw only once a session offers side chats', () => {
    expect(menuFor('/').items.map((item) => item.label)).not.toContain('/side');
    const offered = menuFor('/', { sideChat: { disabledReason: null } });
    expect(offered.items.map((item) => item.label)).toContain('/side');
    expect(offered.items.map((item) => item.label)).toContain('/btw');
  });

  it('says it searches while the folder is scanned, and t3’s words with no row', () => {
    expect(menuFor('/', { scanning: true }).isLoading).toBe(true);
    expect(menuFor('/zzzz').emptyState).toBe('No matching command.');
  });
});

describe('the $ menu', () => {
  it('lists the skills a person may run, once each', () => {
    expect(
      searchProviderSkills([...skills, skill('ui', { enabled: false })], '').map((s) => s.name),
    ).toEqual(['ui', 'release-notes']);
    expect(menuFor('$').items.map((item) => item.label)).toEqual(['ui', 'release-notes']);
  });

  it('ranks by name, then display name, then description', () => {
    expect(menuFor('$rel').items.map((item) => item.label)).toEqual(['release-notes']);
    expect(menuFor('$interface').items.map((item) => item.label)).toEqual(['ui']);
  });

  it("says t3's words with none", () => {
    expect(menuFor('$zzzz').emptyState).toBe('No skills found. Try / to browse provider commands.');
  });
});

describe('the @ menu', () => {
  it('lists what the search found, each by its name with its folder beside it', () => {
    const { items } = menuFor('@main', {
      paths: {
        entries: [
          { path: 'src/main.ts', kind: 'file' },
          { path: 'docs', kind: 'directory' },
        ],
        searchedQuery: 'main',
        pending: false,
      },
    });
    expect(items.map((item) => [item.label, item.description])).toEqual([
      ['main.ts', 'src'],
      ['docs', ''],
    ]);
    expect(
      menuFor('@', { paths: { entries: [], searchedQuery: '', pending: true } }).isLoading,
    ).toBe(true);
    expect(menuFor('@zz').emptyState).toBe('No matching files or folders.');
  });
});

describe('what a pick puts in the text', () => {
  const pick = (text: string, label: string, overrides: Partial<ComposerMenuInput> = {}) => {
    const trigger = detectComposerTrigger(text, text.length);
    const item = menuFor(text, overrides).items.find((each) => each.label === label);
    if (trigger === null || item === undefined) throw new Error(`no ${label} for ${text}`);
    return composerPick(item, trigger, text);
  };

  it('a command, a skill or a file replaces the word with its text and a space', () => {
    expect(pick('/rev', '/review')).toEqual({
      kind: 'replace',
      rangeStart: 0,
      rangeEnd: 4,
      text: '/review ',
    });
    expect(pick('fix $re', 'release-notes')).toMatchObject({ text: '$release-notes ' });
    expect(pick('/skill:u', '/skill:ui')).toMatchObject({ text: '$ui ' });
    expect(
      pick('see @ma', 'main.ts', {
        paths: {
          entries: [{ path: 'src/main.ts', kind: 'file' }],
          searchedQuery: 'ma',
          pending: false,
        },
      }),
    ).toMatchObject({ rangeStart: 4, rangeEnd: 7, text: '[main.ts](src/main.ts) ' });
  });

  it('a file row from an older search is not picked', () => {
    expect(
      pick('see @ma', 'main.ts', {
        paths: {
          entries: [{ path: 'src/main.ts', kind: 'file' }],
          searchedQuery: 'm',
          pending: false,
        },
      }),
    ).toBeNull();
  });

  it("/model and /clear are t3's own: they remove the word and act", () => {
    expect(pick('/mod', '/model')).toEqual({
      kind: 'command',
      command: 'model',
      rangeStart: 0,
      rangeEnd: 4,
    });
    expect(pick('/cl', '/clear')).toMatchObject({ kind: 'command', command: 'clear' });
  });
});

describe('the highlight', () => {
  const items = [{ id: 'a' }, { id: 'b' }, { id: 'c' }];

  it('moves round the rows with the arrows', () => {
    expect(nudgedComposerMenuItemId(items, null, 'ArrowDown')).toBe('a');
    expect(nudgedComposerMenuItemId(items, 'c', 'ArrowDown')).toBe('a');
    expect(nudgedComposerMenuItemId(items, 'a', 'ArrowUp')).toBe('c');
    expect(nudgedComposerMenuItemId([], 'a', 'ArrowUp')).toBeNull();
  });

  it('keeps the highlighted row while it is listed for the same search, else the first', () => {
    const highlighted = { items, highlightedItemId: 'b', currentSearchKey: 'k' };
    expect(resolveComposerMenuActiveItemId({ ...highlighted, highlightedSearchKey: 'k' })).toBe(
      'b',
    );
    expect(resolveComposerMenuActiveItemId({ ...highlighted, highlightedSearchKey: 'j' })).toBe(
      'a',
    );
  });
});

it('a paste after @ is read as the file query up to its first space', () => {
  expect(pastedPathQueryLength('see @', 'src/main.ts and more')).toBe('src/main.ts'.length);
  expect(pastedPathQueryLength('see ', 'src/main.ts')).toBe(0);
});
