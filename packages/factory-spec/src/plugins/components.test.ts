import { beforeEach, describe, expect, it, vi } from 'vitest';
import { COMPONENTS_MAX, MARKETPLACE_PATH, PATHS_MAX, PLUGIN_MANIFEST_PATH } from './limits';
import { readMarkdown } from './markdown';
import { entryOf, pluginOf, problemsOf, reviewKit } from './testing';
import type { PluginFiles } from './types';

vi.mock(import('./markdown'), async (original) => {
  const real = await original();
  return { ...real, readMarkdown: vi.fn(real.readMarkdown) };
});

beforeEach(() => {
  vi.mocked(readMarkdown).mockClear();
});

const skill = (frontmatter = 'description: Reviews.') => `---\n${frontmatter}\n---\nReview.`;
const names = (parts: ReadonlyArray<{ name: string }>) => parts.map((part) => part.name);
const said = (files: PluginFiles) => problemsOf(files).map((problem) => problem.message);

describe('skills', () => {
  it('is each folder of skills/ with a SKILL.md, and all of its files', () => {
    expect(
      pluginOf(
        reviewKit({
          'skills/review/SKILL.md': skill(
            'name: review-code\ndescription: Reviews.\nallowed-tools: Bash',
          ),
          'skills/review/refs/rules.md': 'Rules.',
          'skills/review/logo.png': null,
          'skills/triage/SKILL.md': skill(`description: Triages.\ndisable-model-invocation: true`),
          'skills/notes.md': 'Not a skill.',
          'skills/deep/inside/SKILL.md': skill(),
        }),
      ),
    ).toMatchObject({
      skills: [
        {
          name: 'review-code',
          description: 'Reviews.',
          path: 'skills/review',
          personOnly: false,
          files: [
            'skills/review/SKILL.md',
            'skills/review/logo.png',
            'skills/review/refs/rules.md',
          ],
        },
        {
          name: 'triage',
          description: 'Triages.',
          path: 'skills/triage',
          personOnly: true,
          files: ['skills/triage/SKILL.md'],
        },
      ],
      problems: [],
    });
  });

  it('adds the folders the manifest names: one of skills, or a skill itself', () => {
    const plugin = pluginOf(
      reviewKit(
        {
          'skills/a/SKILL.md': skill(),
          'more/b/SKILL.md': skill(),
          'one/SKILL.md': skill(),
          'one/inside/SKILL.md': skill(),
        },
        { skills: ['./skills/', './more', './one', 'one/', './one/SKILL.md'] },
      ),
    );
    expect(plugin.skills.map(({ name, path }) => [name, path])).toEqual([
      ['a', 'skills/a'],
      ['b', 'more/b'],
      ['one', 'one'],
    ]);
    expect(plugin.problems).toEqual([]);
  });

  it('is the plugin itself when SKILL.md is at its root and nothing else says', () => {
    const files = { 'SKILL.md': skill(), 'refs/rules.md': 'Rules.' };
    expect(pluginOf(reviewKit(files)).skills).toEqual([
      {
        name: 'review-kit',
        description: 'Reviews.',
        path: '',
        personOnly: false,
        files: ['SKILL.md', 'refs/rules.md'],
      },
    ]);
    expect(names(pluginOf(reviewKit(files, { skills: '.' })).skills)).toEqual(['review-kit']);
    expect(names(pluginOf(reviewKit({ ...files, 'skills/a/SKILL.md': skill() })).skills)).toEqual([
      'a',
    ]);
    expect(
      names(pluginOf(reviewKit({ ...files, 'b/SKILL.md': skill() }, { skills: './b' })).skills),
    ).toEqual(['b']);
  });

  it('is skills/ itself when it is one', () => {
    expect(pluginOf(reviewKit({ 'skills/SKILL.md': skill() })).skills).toMatchObject([
      { name: 'skills', path: 'skills' },
    ]);
  });

  it('is only what an entry at the root of its marketplace lists', () => {
    const files = reviewKit({ 'skills/a/SKILL.md': skill(), 'skills/b/SKILL.md': skill() });
    const root = { kind: 'path', path: '' } as const;
    const manifest = { skills: ['./skills/b'] };
    expect(names(pluginOf(files, entryOf({ source: root, manifest })).skills)).toEqual(['b']);
    expect(names(pluginOf(files, entryOf({ source: root })).skills)).toEqual(['a', 'b']);
    expect(names(pluginOf(files, entryOf({ manifest })).skills)).toEqual(['a', 'b']);
  });

  it('says what is wrong', () => {
    expect(said(reviewKit({ 'skills/a/SKILL.md': null }))).toEqual(['It is not text.']);
    expect(said(reviewKit({ 'skills/a/skill.md': skill() }))).toEqual([
      '`SKILL.md` is spelled another way, so it is not read as a skill.',
    ]);
    expect(said(reviewKit({ 'skills/constructor/SKILL.md': skill() }))).toEqual([
      'It has no name a skill can have.',
    ]);
    expect(
      said(
        reviewKit({ 'skills/a/SKILL.md': skill('name: X'), 'skills/b/SKILL.md': skill('name: x') }),
      ),
    ).toEqual(['It is a skill named `x`, as `skills/a` is, so it was left out.']);
    expect(
      said(reviewKit({ 'docs/a.md': '' }, { skills: ['./docs', './gone', '../x', 7] })),
    ).toEqual([
      '`skills` names `./gone`, which the plugin does not hold.',
      '`skills` names `../x`, which is not a path inside this folder: no `..`, no `\\`, and not absolute.',
      '`skills` holds something that is not a path.',
      '`skills` names `docs`, which holds no skill.',
    ]);
  });

  it('is never for an agent when it cannot be read', () => {
    const plugin = pluginOf(
      reviewKit({
        'skills/a/SKILL.md': '---\nname: a\n',
        'skills/b/SKILL.md': skill('description: Use when: asked'),
        'skills/c/SKILL.md': skill('description: Use when: asked\ndisable-model-invocation: false'),
      }),
    );
    expect(plugin.skills.map((one) => one.personOnly)).toEqual([true, true, false]);
    expect(plugin.problems).toHaveLength(3);
  });
});

describe('commands', () => {
  it('is each Markdown file of commands/, named by its folders', () => {
    expect(
      pluginOf(
        reviewKit({
          'commands/review.md': skill('description: Reviews.'),
          'commands/db/migrate.md': '# Migrate the database\n\nMore.',
          'commands/ship/SKILL.md': skill(),
          'commands/notes.txt': 'x',
          'commands/._review.md': 'x',
        }),
      ),
    ).toMatchObject({
      commands: [
        { name: 'db:migrate', description: 'Migrate the database', path: 'commands/db/migrate.md' },
        { name: 'review', description: 'Reviews.', path: 'commands/review.md' },
        { name: 'ship', path: 'commands/ship/SKILL.md' },
      ],
      problems: [],
    });
  });

  it('is what the manifest names in their place: files and folders', () => {
    const files = { 'commands/a.md': 'A', 'more/b.md': 'B', 'more/in/c.md': 'C', 'd.md': 'D' };
    const plugin = pluginOf(reviewKit(files, { commands: ['./more', './d.md', './more/b.md'] }));
    expect(names(plugin.commands)).toEqual(['b', 'in:c', 'd']);
    expect(plugin.problems).toEqual([
      {
        path: PLUGIN_MANIFEST_PATH,
        message: '`commands/` is not read, because `commands` names other files.',
      },
    ]);
    const both = pluginOf(reviewKit(files, { commands: ['./commands/', './d.md'] }));
    expect(names(both.commands)).toEqual(['a', 'd']);
    expect(both.problems).toEqual([]);
  });

  it('is a map of names to files and texts', () => {
    const plugin = pluginOf(
      reviewKit(
        { 'x/status.md': skill('description: Says.') },
        {
          commands: {
            status: { source: './x/status.md' },
            told: { source: './x/status.md', description: 'Told.' },
            short: './x/status.md',
            about: { content: 'About the plugin.' },
            none: {},
            constructor: { content: 'x' },
            gone: { source: './gone.md' },
          },
        },
      ),
    );
    expect(plugin.commands).toEqual([
      { name: 'status', description: 'Says.', path: 'x/status.md' },
      { name: 'told', description: 'Told.', path: 'x/status.md' },
      { name: 'short', description: 'Says.', path: 'x/status.md' },
      { name: 'about', description: 'About the plugin.', path: PLUGIN_MANIFEST_PATH },
    ]);
    expect(plugin.problems.map((problem) => problem.message)).toEqual([
      '`commands` has `none` with neither a `source` file nor its `content`.',
      '`commands` names `constructor`, which is not a name.',
      '`commands` names `./gone.md`, which the plugin does not hold.',
    ]);
  });

  it('adds what the marketplace entry names', () => {
    const files = reviewKit({ 'commands/a.md': 'A', 'b.md': 'B' });
    const plugin = pluginOf(files, entryOf({ manifest: { commands: ['./b.md', './gone.md'] } }));
    expect(names(plugin.commands)).toEqual(['a', 'b']);
    expect(plugin.problems).toEqual([
      {
        path: MARKETPLACE_PATH,
        message: '`commands` names `./gone.md`, which the plugin does not hold.',
      },
    ]);
  });

  it('says what is wrong', () => {
    expect(said(reviewKit({ 'commands/a.md': null }))).toEqual(['It is not text.']);
    expect(said(reviewKit({ 'commands/constructor.md': 'x' }))).toEqual([
      'It has no name a command can have.',
    ]);
    expect(said(reviewKit({ 'a.txt': 'x' }, { commands: './a.txt' }))).toEqual([
      '`commands` names `./a.txt`, which is not a Markdown file.'.replace('./', ''),
    ]);
    expect(said(reviewKit({ 'x/a.md': 'x', 'y/a.md': 'x' }, { commands: ['./x', './y'] }))).toEqual(
      ['It is a command named `a`, as `x/a.md` is, so it was left out.'],
    );
    expect(said(reviewKit({ 'commands/a.md': '---\nx: y: z\n---\n' }))).toEqual([
      'Its frontmatter is not YAML Consola can read (line 2), so it was read line by line.',
    ]);
    expect(said(reviewKit({}, { commands: { A: { content: 'x' }, a: { content: 'y' } } }))).toEqual(
      [`It is a command named \`a\`, as \`${PLUGIN_MANIFEST_PATH}\` is, so it was left out.`],
    );
  });
});

describe('subagents', () => {
  const agent = (frontmatter: string) => `---\n${frontmatter}\n---\nYou review.`;

  it('is each Markdown file of agents/, named by its folders and its own name', () => {
    expect(
      pluginOf(
        reviewKit({
          'agents/reviewer.md': agent('name: code-reviewer\ndescription: Reviews.\nmodel: sonnet'),
          'agents/team/security.md': agent('description: Secures.\nmodel: [x]'),
          'agents/team/audit.md': agent('name: auditor\ndescription: Audits.'),
        }),
      ),
    ).toMatchObject({
      agents: [
        {
          name: 'code-reviewer',
          description: 'Reviews.',
          model: 'sonnet',
          path: 'agents/reviewer.md',
        },
        { name: 'team:auditor', description: 'Audits.', path: 'agents/team/audit.md' },
        { name: 'team:security', description: 'Secures.', path: 'agents/team/security.md' },
      ],
      problems: [],
    });
  });

  it('is what the manifest names in their place, a folder too', () => {
    const files = { 'agents/a.md': agent('description: A'), 'more/b.md': agent('description: B') };
    expect(names(pluginOf(reviewKit(files, { agents: './more' })).agents)).toEqual(['b']);
    expect(said(reviewKit(files, { agents: './more' }))).toEqual([
      '`agents/` is not read, because `agents` names other files.',
    ]);
    expect(said(reviewKit(files, { agents: ['./agents/a.md'] }))).toEqual([]);
  });

  it('says what is wrong', () => {
    expect(said(reviewKit({ 'agents/a.md': null }))).toEqual(['It is not text.']);
    expect(said(reviewKit({ 'agents/a.md': 'You review.' }))).toEqual(['It has no `description`.']);
    expect(said(reviewKit({ 'agents/valueOf.md': agent('description: x') }))).toEqual([
      'It has no name a subagent can have.',
    ]);
    expect(said(reviewKit({ 'agents/a.md': agent('a: b: c\ndescription: x') }))).toEqual([
      'Its frontmatter is not YAML Consola can read (line 2), so it was read line by line.',
    ]);
    expect(
      said(
        reviewKit({
          'agents/a.md': agent('description: x'),
          'agents/b.md': agent('name: A\ndescription: x'),
        }),
      ),
    ).toEqual(['It is a subagent named `A`, as `agents/a.md` is, so it was left out.']);
  });
});

describe('the work a plugin can ask for', () => {
  const deep = (file: string) => `${'a/'.repeat(40)}${file}`;
  /** Every folder down to the deepest, so each names every file. */
  const everyFolder = Array.from({ length: 40 }, (_, depth) => `./${'a/'.repeat(depth)}`);

  it.each(['commands', 'agents', 'skills'])(
    'reads a file once however many times %s names it',
    (key) => {
      const files = Object.fromEntries(
        Array.from({ length: 50 }, (_, i) => [
          key === 'skills' ? deep(`s${i}/SKILL.md`) : deep(`${i}.md`),
          skill(),
        ]),
      );
      const named = [...everyFolder, ...Array.from({ length: 5000 }, () => `./${'a/'.repeat(40)}`)];
      const plugin = pluginOf(reviewKit(files, { [key]: named }));
      expect(plugin[key as 'commands' | 'agents' | 'skills']).toHaveLength(50);
      expect(vi.mocked(readMarkdown)).toHaveBeenCalledTimes(50);
    },
  );

  it('reads a command map’s file once', () => {
    const commands = Object.fromEntries(
      Array.from({ length: 300 }, (_, i) => [`c${i}`, { source: './x.md' }]),
    );
    expect(pluginOf(reviewKit({ 'x.md': skill() }, { commands })).commands).toHaveLength(300);
    expect(vi.mocked(readMarkdown)).toHaveBeenCalledTimes(1);
  });

  it('counts a path once before it counts them', () => {
    const files = { 'commands/a.md': 'A', 'x/b.md': 'B' };
    const same = [...Array.from({ length: 5000 }, () => './commands/a.md'), './x/b.md'];
    const plugin = pluginOf(reviewKit(files, { commands: same }));
    expect(names(plugin.commands)).toEqual(['a', 'b']);
    expect(plugin.problems).toEqual([]);
  });

  it('reads no more than its caps', () => {
    const commands = Object.fromEntries(
      Array.from({ length: COMPONENTS_MAX + 1 }, (_, i) => [`c${i}`, { content: 'x' }]),
    );
    const plugin = pluginOf(reviewKit({}, { commands }));
    expect(plugin.commands).toHaveLength(COMPONENTS_MAX);
    expect(vi.mocked(readMarkdown)).toHaveBeenCalledTimes(COMPONENTS_MAX);
    expect(plugin.problems).toEqual([
      { path: '', message: `It has more than the ${COMPONENTS_MAX} commands Consola reads.` },
    ]);
    const paths = Array.from({ length: PATHS_MAX + 1 }, (_, i) => `./${i}.md`);
    expect(said(reviewKit({}, { agents: paths }))).toContain(
      `\`agents\` names more than the ${PATHS_MAX} paths Consola reads.`,
    );
  });

  it('parses optional mcpServers and skills from plugin subagent frontmatter', () => {
    const plugin = pluginOf(
      reviewKit({
        'agents/triager.md': [
          '---',
          'description: Triages incoming issues.',
          'model: claude-sonnet-5-5',
          'mcpServers:',
          '  - tracker',
          '  - docs:',
          '      - search_pages',
          '      - read_page',
          'skills:',
          '  - triage-guide',
          '  - review-kit:checklist',
          '  - triage-guide',
          '---',
          'Triage carefully.',
        ].join('\n'),
      }),
    );
    expect(plugin.problems).toEqual([]);
    expect(plugin.agents).toEqual([
      {
        name: 'triager',
        description: 'Triages incoming issues.',
        model: 'claude-sonnet-5-5',
        path: 'agents/triager.md',
        mcpServers: [{ name: 'tracker' }, { name: 'docs', tools: ['search_pages', 'read_page'] }],
        skills: ['triage-guide', 'review-kit:checklist'],
      },
    ]);
  });

  it('reports problems and omits invalid mcpServers or skills on plugin subagents', () => {
    const plugin = pluginOf(
      reviewKit({
        'agents/broken.md': [
          '---',
          'description: Broken metadata.',
          'mcpServers: tracker',
          'skills: checklist',
          '---',
          'Still runs.',
        ].join('\n'),
      }),
    );
    expect(plugin.agents).toEqual([
      { name: 'broken', description: 'Broken metadata.', path: 'agents/broken.md' },
    ]);
    expect(plugin.problems.map((problem) => problem.message)).toEqual([
      expect.stringContaining('Expected `mcpServers`'),
      'Expected `skills` to be a list of skill names.',
    ]);
  });
});
