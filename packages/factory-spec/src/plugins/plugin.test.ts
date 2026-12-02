import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { DEPENDENCIES_MAX, KEYWORDS_MAX, MARKETPLACE_PATH, PLUGIN_MANIFEST_PATH } from './limits';
import { marketplaceOfOne } from './marketplace';
import { readPlugin } from './plugin';
import { entryOf, filesOf, pluginOf, problemsOf, reviewKit } from './testing';

const SKILL = '---\ndescription: Reviews.\n---\nReview.';

describe('what a plugin says of itself', () => {
  it('is its manifest, over the marketplace’s entry', () => {
    const entry = entryOf({
      name: 'kit',
      displayName: 'Entry',
      description: 'Entry.',
      version: '9',
      author: 'Entry',
      homepage: 'https://entry.example/',
      keywords: ['entry', 'code'],
      manifest: { license: 'ISC' },
    });
    expect(
      pluginOf(
        reviewKit(
          {},
          {
            displayName: 'Review kit',
            description: 'Reviews.',
            version: '1.0.0',
            author: { name: 'Amy' },
            homepage: 'https://sprocket.example/kit',
            license: 'MIT',
            keywords: ['Code'],
          },
        ),
        entry,
      ),
    ).toEqual({
      name: 'review-kit',
      displayName: 'Review kit',
      description: 'Reviews.',
      version: '1.0.0',
      author: 'Amy',
      homepage: 'https://sprocket.example/kit',
      license: 'MIT',
      keywords: ['Code', 'entry'],
      dependencies: [],
      skills: [],
      commands: [],
      agents: [],
      mcpServers: [],
      hooks: [],
      unused: [],
      problems: [],
    });
    expect(pluginOf(reviewKit(), entry)).toMatchObject({
      name: 'review-kit',
      displayName: 'Entry',
      description: 'Entry.',
      version: '9',
      author: 'Entry',
      homepage: 'https://entry.example/',
      license: 'ISC',
      keywords: ['entry', 'code'],
    });
  });

  it('is its entry when it has no manifest', () => {
    const plugin = pluginOf(
      filesOf({ 'more/a/SKILL.md': SKILL, 'b.md': 'B' }),
      entryOf({
        description: 'Entry.',
        manifest: {
          name: 'review-kit',
          skills: './more',
          commands: './b.md',
          mcpServers: { issues: { url: 'https://x.example' } },
          dependencies: ['ship-kit'],
          lspServers: {},
        },
      }),
    );
    expect(plugin).toMatchObject({
      name: 'review-kit',
      description: 'Entry.',
      skills: [{ name: 'a' }],
      commands: [{ name: 'b' }],
      mcpServers: [{ name: 'issues' }],
      dependencies: [{ name: 'ship-kit' }],
      unused: ['lspServers'],
      problems: [],
    });
  });

  it('adds the entry’s parts to a manifest, but not its servers', () => {
    const plugin = pluginOf(
      reviewKit({ 'x/a/SKILL.md': SKILL }),
      entryOf({
        manifest: { skills: './x', mcpServers: { issues: { url: 'https://x.example' } } },
      }),
    );
    expect(plugin).toMatchObject({ skills: [{ name: 'a' }], mcpServers: [] });
  });

  it.each([false, 'false', 0])(
    'reads the manifest alone when the entry’s `strict` is %j',
    (strict) => {
      const plugin = pluginOf(
        reviewKit({ 'x/a/SKILL.md': SKILL }),
        entryOf({ manifest: { strict, skills: './x' } }),
      );
      expect(plugin.skills).toEqual([]);
      expect(plugin.problems).toEqual([
        {
          path: MARKETPLACE_PATH,
          message:
            "The marketplace's entry names `skills` and is `strict: false`, but the plugin has its own `plugin.json`: only that is read.",
        },
      ]);
      expect(problemsOf(reviewKit(), entryOf({ manifest: { strict } }))).toEqual([]);
    },
  );

  it('reads a repository that is itself one plugin', () => {
    const files = reviewKit({ 'skills/a/SKILL.md': SKILL }, { skills: './skills' });
    const of = marketplaceOfOne(files.texts[0].content);
    if (!of.ok) throw new Error('It was refused.');
    expect(pluginOf(files, of.marketplace.plugins[0]).skills).toHaveLength(1);
  });
});

describe('what is refused', () => {
  it.each([
    [filesOf({}), undefined, 'The plugin has no manifest, and no marketplace lists it.'],
    [filesOf({ [PLUGIN_MANIFEST_PATH]: '{' }), entryOf(), 'It is not valid JSON (line 1).'],
    [filesOf({ [PLUGIN_MANIFEST_PATH]: '[]' }), entryOf(), 'It holds no JSON object (`{ … }`).'],
    [filesOf({ [PLUGIN_MANIFEST_PATH]: null }), entryOf(), 'It is not text.'],
    [filesOf({ [PLUGIN_MANIFEST_PATH]: '{}' }), undefined, 'The plugin has no `name`.'],
    [
      reviewKit({}, { name: 'a b' }),
      undefined,
      'The plugin is named `a b`, but a name is letters, digits, `.`, `_` and `-`, starts with a letter or a digit, and has at most 100 characters.',
    ],
  ])('says why (%#)', (files, entry, message) => {
    expect(readPlugin(files, entry)).toEqual({
      ok: false,
      problems: [{ path: PLUGIN_MANIFEST_PATH, message }],
    });
  });

  it('is named by its entry when its manifest does not name it', () => {
    const plugin = pluginOf(reviewKit({}, { name: 'a b' }), entryOf());
    expect(plugin.name).toBe('review-kit');
    expect(plugin.problems).toHaveLength(1);
  });

  it('has no name when neither does', () => {
    expect(readPlugin(filesOf({}), entryOf({ name: 'constructor' }))).toEqual({
      ok: false,
      problems: [],
    });
  });

  it('never throws', () => {
    const odd = [null, 7, 'x', [], {}, [[]], [null], { a: null }, true, [{}], { source: {} }];
    for (const key of [
      'skills',
      'commands',
      'agents',
      'hooks',
      'mcpServers',
      'dependencies',
      'keywords',
      'author',
      'homepage',
      'version',
      'experimental',
      'strict',
      'license',
      'lspServers',
    ]) {
      for (const value of odd) {
        expect(() => readPlugin(reviewKit({ 'a.md': '' }, { [key]: value }))).not.toThrow();
        expect(() =>
          readPlugin(reviewKit(), entryOf({ manifest: { [key]: value } })),
        ).not.toThrow();
        expect(() =>
          readPlugin(filesOf({}), entryOf({ manifest: { [key]: value } })),
        ).not.toThrow();
      }
    }
  });
});

describe('dependencies', () => {
  it('reads each form, each once', () => {
    expect(
      pluginOf(
        reviewKit(
          {},
          {
            dependencies: [
              'ship-kit',
              'ship-kit',
              'docs-kit@sprocket-docs',
              { name: 'a', marketplace: 'b', version: '^1' },
              { name: 'c', marketplace: null },
            ],
          },
        ),
      ).dependencies,
    ).toEqual([
      { name: 'ship-kit' },
      { name: 'docs-kit', marketplace: 'sprocket-docs' },
      { name: 'a', marketplace: 'b' },
      { name: 'c' },
    ]);
  });

  it('is the manifest’s when it says, else the entry’s', () => {
    const entry = entryOf({ manifest: { dependencies: ['entry-kit'] } });
    expect(pluginOf(reviewKit({}, { dependencies: [] }), entry).dependencies).toEqual([]);
    expect(pluginOf(reviewKit(), entry).dependencies).toEqual([{ name: 'entry-kit' }]);
  });

  it.each([
    ['ship-kit', '`dependencies` is not a list of plugins.'],
    [[7], '`dependencies` holds `number`, which names no plugin.'],
    [['a b'], '`dependencies` holds `a b`, which names no plugin.'],
    [['a@'], '`dependencies` holds `a@`, which names no plugin.'],
    [['a@b@c'], '`dependencies` holds `a@b@c`, which names no plugin.'],
    [['constructor'], '`dependencies` holds `constructor`, which names no plugin.'],
    [[{ name: 'a', marketplace: 7 }], '`dependencies` holds `a`, which names no plugin.'],
    [
      ['https://amy:hunter2@x.example'],
      '`dependencies` holds `https://[removed]@x.example`, which names no plugin.',
    ],
    [
      Array.from({ length: DEPENDENCIES_MAX + 1 }, (_, i) => `p${i}`),
      `\`dependencies\` holds more than the ${DEPENDENCIES_MAX} Consola reads.`,
    ],
  ])('says what is wrong with %j', (dependencies, message) => {
    expect(problemsOf(reviewKit({}, { dependencies }))).toEqual([
      { path: PLUGIN_MANIFEST_PATH, message },
    ]);
  });
});

describe('the rest', () => {
  it.each([
    'x',
    '/x',
    'javascript:alert(1)',
    'data:text/html,x',
    'https://amy:hunter2@x.example',
    'https://x.example/?token=hunter2',
    'https://x.example/ghp_a1B2c3D4e5F6g7H8i9J0',
    7,
    `https://x.example/${'a'.repeat(600)}`,
  ])('opens no homepage that is %j', (homepage) => {
    const plugin = pluginOf(reviewKit({}, { homepage }));
    expect(plugin).not.toHaveProperty('homepage');
    expect(plugin.problems).toEqual([
      { path: PLUGIN_MANIFEST_PATH, message: '`homepage` is not a web address (`https://…`).' },
    ]);
  });

  it('keeps keywords up to their cap', () => {
    const keywords = Array.from({ length: 100 }, (_, i) => `k${i}`);
    expect(pluginOf(reviewKit({}, { keywords })).keywords).toHaveLength(KEYWORDS_MAX);
  });

  it('names the parts Consola does not use', () => {
    expect(
      pluginOf(
        reviewKit(
          {
            '.lsp.json': '{}',
            'output-styles/a.md': '',
            'themes/a.json': '{}',
            'monitors/monitors.json': '[]',
            'workflows/a.js': '',
            'bin/tool': null,
          },
          { channels: [], userConfig: {} },
        ),
      ).unused,
    ).toEqual([
      'lspServers',
      'outputStyles',
      'themes',
      'monitors',
      'workflows',
      'channels',
      'userConfig',
      'bin',
    ]);
    expect(
      pluginOf(
        reviewKit(
          {},
          { experimental: { themes: './x', monitors: [] }, outputStyles: './y', lspServers: null },
        ),
      ).unused,
    ).toEqual(['outputStyles', 'themes', 'monitors']);
  });
});

describe('the reader outside Node', () => {
  // The web app may read a plugin in the browser.
  it('imports no Node builtin outside its tests', () => {
    const builtin = /from ['"](?:node:|(?:crypto|fs|path|os|child_process|util|stream|buffer)['"])/;
    const importing = readdirSync(__dirname)
      .filter((file) => file.endsWith('.ts') && !file.endsWith('.test.ts'))
      .filter((file) => builtin.test(readFileSync(join(__dirname, file), 'utf8')));
    expect(importing).toEqual([]);
  });
});

describe('how much is kept of one plugin', () => {
  const body = '---\nname: a\ndescription: A.\n---\nDo it.';

  it('lists a file in the skill that holds it most closely, and in no other', () => {
    const inner = Object.fromEntries(
      Array.from({ length: 30 }, (_, index) => [
        `skills/a/x${index}/SKILL.md`,
        body.replace('name: a', `name: x${index}`),
      ]),
    );
    const skills = ['./skills/a', ...Object.keys(inner).map((path) => `./${path}`)];
    const files = reviewKit(
      { 'skills/a/SKILL.md': body, 'skills/a/notes.md': 'N', ...inner },
      { skills },
    );
    const plugin = pluginOf(files);
    const listed = plugin.skills.flatMap((each) => each.files);
    expect(new Set(listed).size).toBe(listed.length);
    expect(plugin.skills.find((each) => each.path === 'skills/a')?.files).toEqual([
      'skills/a/SKILL.md',
      'skills/a/notes.md',
    ]);
  });

  it('refuses one that describes more than Consola keeps', () => {
    const commands = Object.fromEntries(
      Array.from({ length: 390 }, (_, index) => [
        `commands/c${index}.md`,
        `---\ndescription: ${'d'.repeat(1900)}\n---\nGo.`,
      ]),
    );
    expect(readPlugin(reviewKit(commands))).toMatchObject({
      ok: false,
      problems: [{ message: expect.stringContaining('more parts than Consola keeps') }],
    });
  });

  it('refuses one whose entry is too long', () => {
    const entry = entryOf({ manifest: { description: 'x'.repeat(70 * 1024) } });
    expect(readPlugin(reviewKit(), entry)).toMatchObject({
      ok: false,
      problems: [{ message: "The marketplace's entry for it is over 64 KB." }],
    });
  });
});
