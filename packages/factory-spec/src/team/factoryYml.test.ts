import { describe, expect, it } from 'vitest';
import { parseFactory, storedFactoryFiles } from '../factory';
import { MODEL_ID_PATTERN } from '../names';
import {
  FACTORY_ALIAS_PATTERN,
  FACTORY_YML_VERSION,
  FALLBACK_FACTORY_ALIAS,
  MAX_FACTORY_NAME_LENGTH,
  completedFactoryYmlText,
  factoryRepositories,
  factoryYmlNames,
  factoryYmlOf,
  newFactoryYmlText,
  readFactoryYml,
  renameFactoryYmlText,
  suggestFactoryAlias,
} from './factoryYml';

const CURRENT =
  'version: 2\nname: Code review team\nalias: code-review-team\nrepos: [sprocket/catalog-portal]\ndefaults:\n  harness: claude\n  model: claude-sonnet-5-5\n';

/** The issues of `text`, each as its line and message. */
const said = (text: string) =>
  readFactoryYml(text).issues.map(({ line, message }) => ({ line, message }));

describe('readFactoryYml, version 2', () => {
  it('reads every key', () => {
    expect(readFactoryYml(CURRENT)).toEqual({
      factory: {
        version: 2,
        name: 'Code review team',
        alias: 'code-review-team',
        repos: ['sprocket/catalog-portal'],
        defaults: { harness: 'claude', model: 'claude-sonnet-5-5' },
      },
      issues: [],
    });
  });

  it('takes repos and defaults as optional, and defaults with nothing under it as none', () => {
    const bare = readFactoryYml('version: 2\nname: Sprocket\nalias: sprocket\n');
    expect(bare).toEqual({
      factory: { version: 2, name: 'Sprocket', alias: 'sprocket', repos: [], defaults: {} },
      issues: [],
    });
    const commented = readFactoryYml(
      'version: 2\nname: Sprocket\nalias: sprocket\ndefaults:\n  # model: claude-opus-5-5\n',
    );
    expect(commented.issues).toEqual([]);
    expect(commented.factory?.defaults).toEqual({});
  });

  it("trims the name, as a factory's name is kept", () => {
    expect(
      readFactoryYml('version: 2\nname: "  Catalog reviews  "\nalias: catalog\n').factory?.name,
    ).toBe('Catalog reviews');
  });

  it('is version 2 now', () => {
    expect(FACTORY_YML_VERSION).toBe(2);
  });
});

describe('readFactoryYml, version 1', () => {
  it('reads it in the current shape, with no name, alias or defaults, and says how to move', () => {
    const read = readFactoryYml('version: 1\nrepos: [sprocket/catalog-portal]\n');
    expect(read.factory).toEqual({
      version: 1,
      name: null,
      alias: null,
      repos: ['sprocket/catalog-portal'],
      defaults: {},
    });
    expect(read.issues).toEqual([
      {
        file: 'factory.yml',
        path: 'version',
        line: 1,
        message: 'This factory.yml is version 1. Set `version: 2` and add `name` and `alias`.',
      },
    ]);
  });

  it('names only what is still missing', () => {
    expect(said('version: 1\nname: Sprocket\n')).toEqual([
      { line: 1, message: 'This factory.yml is version 1. Set `version: 2` and add `alias`.' },
    ]);
    expect(said('repos: []\nversion: 1\nname: Sprocket\nalias: sprocket\n')).toEqual([
      { line: 2, message: 'This factory.yml is version 1. Set `version: 2`.' },
    ]);
  });

  it("reads past the steps design's keys, which a version 1 file may carry, and names them", () => {
    const read = readFactoryYml(
      'version: 1\nrepos: [sprocket/catalog-portal]\nautomations:\n  - name: nightly\nmcpServers:\n  tracker: { url: https://example.com/mcp }\n',
    );
    expect(read.factory?.repos).toEqual(['sprocket/catalog-portal']);
    expect(read.issues.map(({ line, message }) => ({ line, message }))).toEqual([
      {
        line: 1,
        message: 'This factory.yml is version 1. Set `version: 2` and add `name` and `alias`.',
      },
      {
        line: 3,
        message:
          '`automations:` is in the old steps format, which factories no longer run. An automation is a file of its own now: `automations/<name>/automation.md`.',
      },
      {
        line: 5,
        message:
          '`mcpServers:` is in the old steps format, which factories no longer run. An agent names the MCP servers it uses in its own `agent.md`.',
      },
    ]);
  });

  it('reads its repositories exactly as the steps design read them, so older versions run as before', () => {
    for (const text of [
      'version: 1\n',
      'version: 1\nrepos: [sprocket/catalog-portal, sprocket/catalog-api]\n',
      'version: 1\nrepos:\n  - sprocket/catalog-portal\n',
      'version: 1\nrepos: [sprocket/.github]\n',
      'version: 1\nrepos: sprocket/catalog-portal\n',
      'version: 1\nrepos: [sprocket/catalog-portal, Sprocket/Catalog-Portal]\n',
      'version: 1\nrepos: [sprocket/catalog-portal]\nautomations:\n  - name: broken\n',
      'version: 1\nrepos: [sprocket/catalog-portal]\nmcpServers:\n  broken: 5\n',
      'version: 1\nrepos: [sprocket/catalog-portal]\ncolour: blue\n',
      'version: 1\nrepos: [sprocket/catalog-portal]\nname: Sprocket\n',
      'version: 1\nrepos: [sprocket/catalog-portal\n',
      'repos: [sprocket/catalog-portal]\n',
      '',
    ]) {
      const files = [{ path: 'factory.yml', content: text }];
      expect(factoryRepositories(files), text).toEqual(
        parseFactory(storedFactoryFiles(files)).repos,
      );
    }
  });
});

describe('readFactoryYml, the version', () => {
  it('refuses a version newer than it reads, saying which it reads', () => {
    const read = readFactoryYml('version: 3\nname: Sprocket\nalias: sprocket\n');
    expect(read.factory).toBeUndefined();
    expect(read.issues).toEqual([
      {
        file: 'factory.yml',
        path: 'version',
        line: 1,
        message: 'This factory.yml is version 3, and this Consola reads only versions 1 and 2.',
      },
    ]);
  });

  it.each([
    ['no version', 'name: Sprocket\nalias: sprocket\n'],
    ['a version in words', 'version: two\nname: Sprocket\nalias: sprocket\n'],
    ['a version as text', 'version: "2"\nname: Sprocket\nalias: sprocket\n'],
    ['a fraction', 'version: 1.5\nname: Sprocket\nalias: sprocket\n'],
    ['version 0', 'version: 0\nname: Sprocket\nalias: sprocket\n'],
  ])('refuses %s, and reads nothing for a run', (_kind, text) => {
    const read = readFactoryYml(text);
    expect(read.factory).toBeUndefined();
    expect(read.issues).toEqual([
      expect.objectContaining({
        path: 'version',
        line: 1,
        message: 'Expected `version: 2` at the top of the file.',
      }),
    ]);
  });

  it("checks the rest as the current version's when the version cannot be read", () => {
    expect(said('alias: Sprocket\ncolour: blue\n')).toEqual([
      { line: 1, message: 'Expected `version: 2` at the top of the file.' },
      {
        line: 2,
        message:
          'Unknown key `colour` in factory.yml: it takes `version`, `name`, `alias`, `repos` and `defaults`.',
      },
      {
        line: 1,
        message:
          "factory.yml needs `name`: the factory's name, as people see it, e.g. `name: Code review team`.",
      },
      {
        line: 1,
        message:
          '`alias` is not a handle: lowercase letters, digits, `-` and `_`, starting with a letter or a digit, at most 63 characters, e.g. `alias: code-review-team`.',
      },
    ]);
  });
});

describe('readFactoryYml, name and alias', () => {
  const v2 = (rest: string) => `version: 2\n${rest}`;

  it('needs both', () => {
    expect(said(v2('repos: []\n'))).toEqual([
      {
        line: 1,
        message:
          "factory.yml needs `name`: the factory's name, as people see it, e.g. `name: Code review team`.",
      },
      {
        line: 1,
        message:
          "factory.yml needs `alias`: the factory's short handle, e.g. `alias: code-review-team`.",
      },
    ]);
    expect(readFactoryYml(v2('repos: []\n')).factory).toBeUndefined();
  });

  it.each([
    ['empty', 'name: ""\n'],
    ['blank', 'name: "   "\n'],
    ['nothing', 'name:\n'],
    ['two lines', 'name: "Code\\nreview"\n'],
    ['a tab inside', 'name: "Code\\treview"\n'],
    ['a list', 'name: [Code, review]\n'],
  ])('refuses a name that is %s', (_kind, name) => {
    expect(said(v2(`${name}alias: sprocket\n`))).toEqual([
      {
        line: 2,
        message:
          "Expected `name` to be the factory's name on one line, e.g. `name: Code review team`.",
      },
    ]);
  });

  it('says to quote a name or an alias YAML reads as a number or as true or false', () => {
    expect(said(v2('name: 2024\nalias: 42\n'))).toEqual([
      { line: 2, message: '`name` reads as a number here, not as text: put it in quotes.' },
      { line: 3, message: '`alias` reads as a number here, not as text: put it in quotes.' },
    ]);
    expect(said(v2('name: "2024"\nalias: true\n'))).toEqual([
      {
        line: 3,
        message: '`alias` reads as `true` or `false` here, not as text: put it in quotes.',
      },
    ]);
    expect(readFactoryYml(v2('name: "2024"\nalias: "2024"\n')).factory).toMatchObject({
      name: '2024',
      alias: '2024',
    });
  });

  it(`takes a name of at most ${MAX_FACTORY_NAME_LENGTH} characters, counted as people count them`, () => {
    expect(said(v2(`name: ${'a'.repeat(64)}\nalias: sprocket\n`))).toEqual([]);
    expect(said(v2(`name: ${'🏭'.repeat(64)}\nalias: sprocket\n`))).toEqual([]);
    expect(said(v2(`name: ${'a'.repeat(65)}\nalias: sprocket\n`))).toEqual([
      { line: 2, message: '`name` is at most 64 characters; this one has 65.' },
    ]);
  });

  it('takes a name with a block scalar line break at its end, as it is trimmed', () => {
    expect(readFactoryYml(v2('name: |\n  Sprocket\nalias: sprocket\n')).factory?.name).toBe(
      'Sprocket',
    );
  });

  it.each([
    ['capitals', 'Sprocket'],
    ['a space', 'sprocket reviews'],
    ['a leading dash', '-sprocket'],
    ['a dot', 'sprocket.reviews'],
    ['64 characters', 'a'.repeat(64)],
    ['nothing', ''],
  ])('refuses an alias with %s', (_kind, alias) => {
    const text = v2(`name: Sprocket\nalias: ${JSON.stringify(alias)}\n`);
    expect(said(text)).toEqual([
      {
        line: 3,
        message:
          '`alias` is not a handle: lowercase letters, digits, `-` and `_`, starting with a letter or a digit, at most 63 characters, e.g. `alias: code-review-team`.',
      },
    ]);
  });

  it("takes an alias by the rule of an agent's name", () => {
    for (const alias of ['sprocket', 'code-review_team', '9lives', 'a'.repeat(63)]) {
      expect(FACTORY_ALIAS_PATTERN.test(alias)).toBe(true);
      expect(readFactoryYml(v2(`name: Sprocket\nalias: ${alias}\n`)).issues).toEqual([]);
    }
  });
});

describe('readFactoryYml, defaults', () => {
  const v2 = (rest: string) => `version: 2\nname: Sprocket\nalias: sprocket\n${rest}`;

  it('refuses defaults that are not a mapping', () => {
    expect(said(v2('defaults: claude-sonnet-5-5\n'))).toEqual([
      {
        line: 4,
        message:
          'Expected `defaults` to be a mapping of settings every agent gets, e.g. `harness: claude`.',
      },
    ]);
  });

  it('names a key it does not take, on its line', () => {
    expect(
      said(v2('defaults:\n  harness: claude\n  model: claude-sonnet-5-5\n  effort: high\n')),
    ).toEqual([
      { line: 7, message: 'Unknown key `effort` in `defaults`: it takes `harness` and `model`.' },
    ]);
    expect(readFactoryYml(v2('defaults:\n  effort: high\n')).factory).toBeUndefined();
  });

  it('takes a harness, claude or codex, alone or with a model of it', () => {
    for (const harness of ['claude', 'codex'] as const) {
      expect(readFactoryYml(v2(`defaults:\n  harness: ${harness}\n`))).toMatchObject({
        factory: { defaults: { harness } },
        issues: [],
      });
    }
    expect(
      readFactoryYml(v2('defaults:\n  harness: codex\n  model: gpt-5.1-codex\n')),
    ).toMatchObject({
      factory: { defaults: { harness: 'codex', model: 'gpt-5.1-codex' } },
      issues: [],
    });
  });

  it.each([
    ['another harness', 'harness: gemini'],
    ['a name in capitals', 'harness: Claude'],
    ['empty', 'harness: ""'],
    ['nothing', 'harness:'],
    ['a number', 'harness: 5'],
    ['a list', 'harness: [claude]'],
  ])("refuses a harness that is %s, as an agent's harness is refused", (_kind, harness) => {
    const text = v2(`defaults:\n  ${harness}\n`);
    expect(said(text)).toEqual([{ line: 5, message: HARNESS_WORDS }]);
    expect(readFactoryYml(text).factory).toBeUndefined();
  });

  it('needs defaults.harness beside defaults.model, the harness the model is for', () => {
    const text = v2('repos: [sprocket/catalog-portal]\ndefaults:\n  model: claude-sonnet-5-5\n');
    expect(said(text)).toEqual([{ line: 6, message: MODEL_NEEDS_HARNESS_WORDS }]);
    // A run still reads the file: the model is no harness's, so no agent is given it.
    expect(readFactoryYml(text).factory).toMatchObject({
      repos: ['sprocket/catalog-portal'],
      defaults: { model: 'claude-sonnet-5-5' },
    });
    // A harness that is no harness is said once, as itself.
    expect(said(v2('defaults:\n  harness: gemini\n  model: claude-sonnet-5-5\n'))).toEqual([
      { line: 5, message: HARNESS_WORDS },
    ]);
  });

  it.each([
    ['empty', 'model: ""'],
    ['a number', 'model: 5'],
    ['two lines', String.raw`model: "claude\nopus"`],
    ['nothing', 'model:'],
    ['words with a space', 'model: claude sonnet'],
    ['led by a dash', 'model: -claude'],
    ['an @', 'model: claude@5'],
    ['129 characters long', `model: ${'a'.repeat(129)}`],
  ])("refuses a model that is %s, as an agent's model is refused", (_kind, model) => {
    expect(said(v2(`defaults:\n  harness: claude\n  ${model}\n`))).toEqual([
      { line: 6, message: MODEL_WORDS },
    ]);
  });

  it('takes a model id a run can carry', () => {
    for (const model of [
      'claude-sonnet-5-5',
      'gpt-5.1-codex',
      'us.anthropic.claude-opus-5-5:0',
      'openrouter/anthropic/claude',
      'a'.repeat(128),
      '7b_model',
    ]) {
      expect(MODEL_ID_PATTERN.test(model), model).toBe(true);
      expect(said(v2(`defaults:\n  harness: codex\n  model: "${model}"\n`)), model).toEqual([]);
    }
  });
});

/** What a harness that is neither `claude` nor `codex` is told, in `defaults.harness`. */
const HARNESS_WORDS = 'Expected `defaults.harness` to be `claude` or `codex`.';

/** What a `defaults.model` with no `defaults.harness` beside it is told. */
const MODEL_NEEDS_HARNESS_WORDS =
  '`defaults.model` is a model of `defaults.harness`: add the harness it is for, `claude` or `codex`, e.g. `harness: claude`.';

/** What a model id the runner protocol would refuse is told, in `defaults.model`. */
const MODEL_WORDS =
  'Expected `defaults.model` to be a model id: a letter or a digit, then letters, digits, `.`, `_`, `:`, `/` or `-`, at most 128 characters, e.g. `claude-sonnet-5-5`.';

describe('readFactoryYml, the file', () => {
  const v2 = (rest: string) => `version: 2\nname: Sprocket\nalias: sprocket\n${rest}`;

  it('names a key it does not take, and the steps keys by what replaced them, each on its line', () => {
    const read = readFactoryYml(
      v2('automations:\n  - name: nightly\nmcpServers: {}\npolicy: {}\n'),
    );
    expect(read.factory).toBeUndefined();
    expect(read.issues).toEqual([
      {
        file: 'factory.yml',
        path: 'automations',
        line: 4,
        message:
          '`automations:` is in the old steps format, which factories no longer run. An automation is a file of its own now: `automations/<name>/automation.md`.',
      },
      {
        file: 'factory.yml',
        path: 'mcpServers',
        line: 6,
        message:
          '`mcpServers:` is in the old steps format, which factories no longer run. An agent names the MCP servers it uses in its own `agent.md`.',
      },
      {
        file: 'factory.yml',
        path: 'policy',
        line: 7,
        message:
          'Unknown key `policy` in factory.yml: it takes `version`, `name`, `alias`, `repos` and `defaults`.',
      },
    ]);
  });

  it("pins repos:' problems to their lines", () => {
    expect(said(v2('repos:\n  - sprocket/catalog-portal\n  - not a repo\n'))).toEqual([
      { line: 6, message: expect.stringContaining('Each entry of `repos:`') },
    ]);
    expect(said(v2('repos: [a/b, A/B]\n'))).toEqual([
      { line: 4, message: '`A/B` is listed twice in `repos:`.' },
    ]);
    expect(readFactoryYml(v2('repos: [a/b, A/B]\n')).factory).toBeUndefined();
  });

  it('says an empty file needs its keys', () => {
    for (const text of ['', '# Nothing yet.\n', '\n\n']) {
      expect(readFactoryYml(text)).toEqual({
        factory: undefined,
        issues: [
          {
            file: 'factory.yml',
            path: '',
            line: 1,
            message:
              "factory.yml is empty. It needs `version: 2`, the factory's `name` and its `alias`.",
          },
        ],
      });
    }
  });

  it('refuses a file that is not a mapping, or not YAML', () => {
    expect(said('- version\n')).toEqual([
      { line: 1, message: 'factory.yml is a mapping of keys, such as `version: 2`.' },
    ]);
    const broken = readFactoryYml('version: 2\nrepos: [\n');
    expect(broken.factory).toBeUndefined();
    expect(broken.issues[0]?.line).toBeGreaterThan(0);
    const lines = ['version: 2', 'a: &a [x, x, x, x, x, x, x, x, x, x]'];
    for (let index = 0; index < 150; index++) lines.push(`b${index}: *a`);
    const bomb = readFactoryYml(`${lines.join('\n')}\n`);
    expect(bomb.factory).toBeUndefined();
    expect(bomb.issues.map((issue) => issue.message)).toEqual([
      expect.stringContaining('YAML aliases'),
    ]);
  });

  it('never throws', () => {
    for (const text of [
      '\u0000',
      '---\n---\n',
      '? [a]\n: b\n',
      'version: 2\n...\nmore\n',
      '!!binary x',
    ]) {
      expect(() => readFactoryYml(text)).not.toThrow();
    }
  });
});

describe('factoryYmlOf', () => {
  it("reads a set's factory.yml as a run does, or nothing", () => {
    expect(factoryYmlOf([])).toBeUndefined();
    expect(factoryYmlOf([{ path: 'agents/a/agent.md', content: CURRENT }])).toBeUndefined();
    expect(factoryYmlOf([{ path: 'factory.yml', content: 'version: 9\n' }])).toBeUndefined();
    expect(factoryYmlOf([{ path: 'factory.yml', content: CURRENT }])).toMatchObject({
      version: 2,
      name: 'Code review team',
      alias: 'code-review-team',
    });
  });

  it('reads the last of a path given twice, as storedFactoryFiles does', () => {
    const read = factoryYmlOf([
      { path: 'factory.yml', content: CURRENT },
      { path: 'factory.yml', content: 'version: 1\nrepos: [sprocket/catalog-api]\n' },
    ]);
    expect(read).toEqual({
      version: 1,
      name: null,
      alias: null,
      repos: ['sprocket/catalog-api'],
      defaults: {},
    });
  });
});

describe('newFactoryYmlText', () => {
  it('writes the current version with the name, the alias, no repositories and a commented-out default', () => {
    const text = newFactoryYmlText({ name: 'Code review team', alias: 'code-review-team' });
    expect(readFactoryYml(text)).toEqual({
      factory: {
        version: FACTORY_YML_VERSION,
        name: 'Code review team',
        alias: 'code-review-team',
        repos: [],
        defaults: {},
      },
      issues: [],
    });
    expect(text).toContain('\nrepos: []\n');
    expect(text).toMatch(/^# defaults:\n# {3}harness: claude\n# {3}model: claude-sonnet-5-5\n$/m);
    expect(text.endsWith('\n')).toBe(true);
    for (const line of text.split('\n')) expect(line.length).toBeLessThanOrEqual(100);
  });

  it('says what each key is for', () => {
    const comments = newFactoryYmlText({ name: 'Sprocket', alias: 'sprocket' })
      .split('\n')
      .filter((line) => line.startsWith('#'))
      .join('\n');
    for (const key of ['format', 'name', 'handle', 'repositories', 'agent.md']) {
      expect(comments).toContain(key);
    }
  });

  it('writes defaults that read once they are uncommented: a harness and a model of it', () => {
    const text = newFactoryYmlText({ name: 'Sprocket', alias: 'sprocket' }).replace(
      /^# (defaults:\n)# ( {2}harness: .+\n)# ( {2}model: .+)$/m,
      '$1$2$3',
    );
    expect(readFactoryYml(text)).toMatchObject({
      factory: { defaults: { harness: 'claude', model: 'claude-sonnet-5-5' } },
      issues: [],
    });
  });

  it('reads back any name a factory may have, quoted as YAML needs', () => {
    for (const name of [
      'a: b',
      '#1 reviews',
      '- dash',
      'yes',
      'null',
      '2024',
      '"quoted"',
      "it's ours",
      '@bot',
      '[x]',
      '*star',
      '&amp',
      '!tag',
      '%pct',
      '`code`',
      'Café ☕ reviews',
      'a'.repeat(64),
      '🏭'.repeat(64),
      'tab space',
    ]) {
      const read = readFactoryYml(newFactoryYmlText({ name, alias: 'sprocket' }));
      expect(read.issues, name).toEqual([]);
      expect(read.factory?.name, name).toBe(name);
    }
  });

  it('quotes an alias YAML would read as a number or as true or false', () => {
    for (const alias of ['2024', 'true', 'null', '0x1f', '1e3', '007']) {
      const read = readFactoryYml(newFactoryYmlText({ name: 'Sprocket', alias }));
      expect(read.issues, alias).toEqual([]);
      expect(read.factory?.alias, alias).toBe(alias);
    }
  });

  it('writes the name trimmed', () => {
    const read = readFactoryYml(newFactoryYmlText({ name: '  Sprocket  ', alias: 'sprocket' }));
    expect(read.factory?.name).toBe('Sprocket');
  });

  it('refuses a name or an alias factory.yml does not take: the caller checks them first', () => {
    expect(() => newFactoryYmlText({ name: '', alias: 'sprocket' })).toThrow(/name/);
    expect(() => newFactoryYmlText({ name: 'a'.repeat(65), alias: 'sprocket' })).toThrow(/name/);
    expect(() => newFactoryYmlText({ name: 'Two\nlines', alias: 'sprocket' })).toThrow(/name/);
    expect(() => newFactoryYmlText({ name: 'Sprocket', alias: 'Sprocket' })).toThrow(/alias/);
    expect(() => newFactoryYmlText({ name: 'Sprocket', alias: '' })).toThrow(/alias/);
  });
});

describe('suggestFactoryAlias', () => {
  it.each([
    ['Code review team', 'code-review-team'],
    ['  Catalog   Portal!  ', 'catalog-portal'],
    ['Café Reviews', 'cafe-reviews'],
    ['Straße & Æsir', 'strasse-aesir'],
    ['release_bot v2', 'release-bot-v2'],
    ['2024 plan', '2024-plan'],
    ['ALL CAPS', 'all-caps'],
    // Each is taken apart (NFKD) before it is lowercased, as migration 0020 does.
    ['𝐁old', 'bold'],
    ['℃ heat', 'c-heat'],
    ['ǣ', 'ae'],
    ['ǢON', 'aeon'],
    ['ＦＵＬＬ ｗｉｄｔｈ', 'full-width'],
    ['ẞTRASSE ØL ÐATA ŁÓDŹ ÞING', 'sstrasse-ol-data-lodz-thing'],
    ['İstanbul', 'istanbul'],
  ])('suggests %j as %j', (name, alias) => {
    expect(suggestFactoryAlias(name)).toBe(alias);
  });

  it('falls back to a plain alias for a name with nothing it can use', () => {
    expect(FALLBACK_FACTORY_ALIAS).toBe('factory');
    for (const name of ['', '   ', '日本語', '!!!', '🏭🏭', '---', '\u0000']) {
      expect(suggestFactoryAlias(name), name).toBe(FALLBACK_FACTORY_ALIAS);
    }
  });

  it('keeps whole words that fit, and cuts one word that alone is too long', () => {
    const words = `${'a'.repeat(30)} ${'b'.repeat(30)} ${'c'.repeat(30)}`;
    expect(suggestFactoryAlias(words)).toBe(`${'a'.repeat(30)}-${'b'.repeat(30)}`);
    expect(suggestFactoryAlias('x'.repeat(100))).toBe('x'.repeat(63));
  });

  it('always suggests an alias factory.yml takes', () => {
    for (const name of [
      'Code review team',
      'a'.repeat(200),
      `${'word '.repeat(40)}`,
      'İstanbul ıi',
      'Ærø Œuvre ðþ ł đ',
      'x-'.repeat(50),
      '_leading underscore',
      '9',
      '日本 review',
    ]) {
      const alias = suggestFactoryAlias(name);
      expect(FACTORY_ALIAS_PATTERN.test(alias), `${name} → ${alias}`).toBe(true);
      const written = readFactoryYml(newFactoryYmlText({ name: 'Sprocket', alias }));
      expect(written.issues, alias).toEqual([]);
      expect(written.factory?.alias).toBe(alias);
    }
  });
});

describe('renameFactoryYmlText', () => {
  it('changes the name and the alias alone, keeping every other byte as written', () => {
    const text = [
      '# What this factory is.',
      'version: 2',
      'name: Code review team # as people see it',
      "alias: 'code-review-team'",
      'repos: [ sprocket/catalog-portal ] # the one it works in',
      '',
      '# Every agent gets this.',
      'defaults: # unless its agent.md says otherwise',
      '  harness: claude',
      '  model: claude-sonnet-5-5',
      '# the end',
      '',
    ].join('\n');
    const renamed = renameFactoryYmlText(text, { name: 'Ship it', alias: 'ship-it' });
    expect(renamed).toBe(
      text
        .replace('name: Code review team #', 'name: Ship it #')
        .replace("alias: 'code-review-team'", 'alias: ship-it'),
    );
    expect(readFactoryYml(renamed)).toMatchObject({
      factory: { name: 'Ship it', alias: 'ship-it', repos: ['sprocket/catalog-portal'] },
      issues: [],
    });
  });

  it('changes only what it is given', () => {
    const text = newFactoryYmlText({ name: 'Deploys', alias: 'deploys' });
    expect(renameFactoryYmlText(text, { name: 'Ship it' })).toBe(
      text.replace('name: Deploys', 'name: Ship it'),
    );
    expect(renameFactoryYmlText(text, { alias: 'ship' })).toBe(
      text.replace('alias: deploys', 'alias: ship'),
    );
    expect(renameFactoryYmlText(text, {})).toBe(text);
  });

  it('quotes a name as YAML needs, so it reads back as written', () => {
    for (const name of ['a: b', '#1 reviews', '2024', 'null', 'yes', "it's ours", 'Café ☕']) {
      const renamed = renameFactoryYmlText(CURRENT, { name });
      expect(readFactoryYml(renamed), name).toMatchObject({ factory: { name }, issues: [] });
    }
  });

  it('adds a key the file lacks at its end', () => {
    expect(renameFactoryYmlText('version: 2\nname: Deploys\n', { alias: 'deploys' })).toBe(
      'version: 2\nname: Deploys\nalias: deploys\n',
    );
    expect(renameFactoryYmlText('version: 2\nname: Deploys', { alias: 'deploys' })).toBe(
      'version: 2\nname: Deploys\nalias: deploys\n',
    );
    // A version 1 file stays version 1: the stored check says how to move it.
    const old = renameFactoryYmlText('version: 1\nrepos: [a/b]\n', { name: 'A', alias: 'a' });
    expect(readFactoryYml(old).issues[0]?.message).toBe(
      'This factory.yml is version 1. Set `version: 2`.',
    );
  });

  it('sets a value that is empty, a block or a mapping, and a key of a flow mapping', () => {
    for (const text of [
      'version: 2\nname:\nalias: x\n',
      'version: 2\nname: |\n  Deploys\nalias: x\n',
      'version: 2\nname:\n  first: Deploys\nalias: x\n',
      '{ version: 2, name: Deploys }\n',
    ]) {
      const renamed = renameFactoryYmlText(text, { name: 'Ship it', alias: 'ship-it' });
      expect(readFactoryYml(renamed), text).toMatchObject({
        factory: { name: 'Ship it', alias: 'ship-it' },
        issues: [],
      });
    }
  });

  it('answers a text that is no mapping, or does not parse, as it is', () => {
    for (const text of ['', '- a\n- b\n', 'name: [unclosed\n', 'name: a\nname: b\n']) {
      expect(renameFactoryYmlText(text, { name: 'Ship it' }), text).toBe(text);
    }
  });

  it('renames in a flow mapping to a name with a comma, quoted as the braces need', () => {
    const renamed = renameFactoryYmlText('{version: 2, name: Deploys, alias: deploys}\n', {
      name: 'Review, triage',
      alias: 'review',
    });
    expect(readFactoryYml(renamed)).toMatchObject({
      factory: { name: 'Review, triage', alias: 'review' },
      issues: [],
    });
  });

  it('adds a key inside the document, never past its end marker, its start marker or its margin', () => {
    for (const text of [
      '---\nversion: 2\nname: Deploys\n',
      'version: 2\nname: Deploys\n...\n',
      '%YAML 1.2\n---\nversion: 2\nname: Deploys\n...\n# the end\n',
      '  version: 2\n  name: Deploys\n',
    ]) {
      const renamed = renameFactoryYmlText(text, { name: 'Ship it', alias: 'ship-it' });
      expect(readFactoryYml(renamed), JSON.stringify(text)).toMatchObject({
        factory: { name: 'Ship it', alias: 'ship-it' },
        issues: [],
      });
    }
  });
});

describe('factoryYmlNames', () => {
  it('reads the name, the alias and the version of a file whatever else is wrong with it', () => {
    expect(
      factoryYmlNames(
        'version: 2\nname: " Deploys "\nalias: deploys\ncolour: blue\ndefaults:\n  model: claude sonnet\n',
      ),
    ).toEqual({ version: 2, name: 'Deploys', alias: 'deploys' });
    expect(factoryYmlNames('version: 1\nrepos: [a/b]\n')).toEqual({
      version: 1,
      name: null,
      alias: null,
    });
    expect(factoryYmlNames('name: 2024\nalias: [x]\nversion: two\n')).toEqual({
      version: null,
      name: null,
      alias: null,
    });
  });

  it('reads nothing of a text that does not parse, or is no mapping', () => {
    for (const text of ['', '# nothing\n', '- a\n', 'name: [unclosed\n', 'name: a\nname: b\n']) {
      expect(factoryYmlNames(text), text).toBeUndefined();
    }
  });
});

describe('completedFactoryYmlText', () => {
  const factory = { name: 'Catalog reviews', alias: 'catalog-reviews' };
  const defaults = { harness: 'claude', model: 'claude-sonnet-5-5' } as const;
  const DEFAULTS = 'defaults:\n  harness: claude\n  model: claude-sonnet-5-5\n';

  it('adds each default the file sets none of at its end, keeping every other byte as written', () => {
    const text = newFactoryYmlText(factory);
    const completed = completedFactoryYmlText(text, { factory, defaults });
    expect(completed).toBe(`${text}${DEFAULTS}`);
    expect(readFactoryYml(completed)).toMatchObject({
      factory: { ...factory, defaults },
      issues: [],
    });
    expect(completedFactoryYmlText('version: 2\nname: A\nalias: a', { factory, defaults })).toBe(
      `version: 2\nname: A\nalias: a\n${DEFAULTS}`,
    );
  });

  it('keeps a default the file sets, its name, its alias and its repositories', () => {
    const own = CURRENT.replace('claude-sonnet-5-5', 'claude-opus-5-5');
    expect(completedFactoryYmlText(own, { factory, defaults })).toBe(own);
    expect(completedFactoryYmlText(CURRENT, { factory })).toBe(CURRENT);
  });

  it("never splits the harness and its model: a file that sets either takes neither of the template's", () => {
    const head = 'version: 2\nname: A\nalias: a\n';
    for (const own of [
      `${head}defaults:\n  harness: codex\n`,
      `${head}defaults:\n  harness: claude\n`,
      `${head}defaults:\n  model: gpt-5.1-codex\n`,
      `${head}defaults:\n  harness: codex\n  model: gpt-5.1-codex\n`,
      '{ version: 2, name: A, alias: a, defaults: { harness: codex } }\n',
    ]) {
      expect(completedFactoryYmlText(own, { factory, defaults }), own).toBe(own);
    }
    // A file the document completes, moving it to the current version, keeps its harness alone.
    const old = 'version: 1\nrepos: [a/b]\ndefaults:\n  harness: codex\n';
    const moved = completedFactoryYmlText(`---\n${old}`, { factory, defaults });
    expect(readFactoryYml(moved).factory?.defaults).toEqual({ harness: 'codex' });
  });

  it('sets a default under a defaults that holds none, keeping its comments', () => {
    for (const text of [
      'version: 2\nname: A\nalias: a\ndefaults:\n  # model: claude-opus-5-5\n',
      'version: 2\nname: A\nalias: a\ndefaults: {}\n',
      'version: 2\nname: A\nalias: a\ndefaults:\n',
    ]) {
      const completed = completedFactoryYmlText(text, { factory, defaults });
      expect(readFactoryYml(completed), text).toMatchObject({
        factory: { name: 'A', alias: 'a', defaults },
        issues: [],
      });
    }
    expect(
      completedFactoryYmlText('version: 2\nname: A\nalias: a\ndefaults:\n  # model: x\n', {
        factory,
        defaults,
      }),
    ).toContain('# model: x');
  });

  it('moves a version 1 file to the current version, naming the factory, its repositories and comments kept', () => {
    const old = [
      '# The repositories this factory works in.',
      'version: 1',
      'repos: [sprocket/catalog-portal] # the one',
      '',
    ].join('\n');
    const completed = completedFactoryYmlText(old, { factory, defaults });
    expect(completed).toBe(
      [
        '# The repositories this factory works in.',
        `version: ${FACTORY_YML_VERSION}`,
        "# The factory's name, as people see it.",
        'name: Catalog reviews',
        '# Its short handle: lowercase letters, digits, `-` and `_`.',
        'alias: catalog-reviews',
        'repos: [sprocket/catalog-portal] # the one',
        'defaults:',
        '  harness: claude',
        '  model: claude-sonnet-5-5',
        '',
      ].join('\n'),
    );
    expect(readFactoryYml(completed)).toEqual({
      factory: {
        version: FACTORY_YML_VERSION,
        ...factory,
        repos: ['sprocket/catalog-portal'],
        defaults,
      },
      issues: [],
    });
  });

  it('adds only the name or alias the file lacks, under the last of the three, and a version it lacks at its top', () => {
    const aliasLine = '# Its short handle: lowercase letters, digits, `-` and `_`.\n';
    expect(completedFactoryYmlText('version: 2\nname: Ours\nrepos: []\n', { factory })).toBe(
      `version: 2\nname: Ours\n${aliasLine}alias: catalog-reviews\nrepos: []\n`,
    );
    // A name written after the repositories keeps the alias beside it.
    expect(completedFactoryYmlText('version: 2\nrepos: []\nname: Ours', { factory })).toBe(
      `version: 2\nrepos: []\nname: Ours\n${aliasLine}alias: catalog-reviews\n`,
    );
    expect(completedFactoryYmlText('name: Ours\nalias: ours\n', { factory })).toBe(
      `version: ${FACTORY_YML_VERSION}\nname: Ours\nalias: ours\n`,
    );
    expect(completedFactoryYmlText('repos: []\n', { factory })).toBe(
      `version: ${FACTORY_YML_VERSION}\n# The factory's name, as people see it.\nname: Catalog reviews\n${aliasLine}alias: catalog-reviews\nrepos: []\n`,
    );
  });

  it('completes a flow mapping through the document', () => {
    const completed = completedFactoryYmlText('{ version: 1, repos: [a/b] }\n', {
      factory,
      defaults,
    });
    expect(readFactoryYml(completed)).toMatchObject({
      factory: { ...factory, repos: ['a/b'], defaults },
      issues: [],
    });
  });

  it('answers a newer version, a text that is no mapping, or one that does not parse, as it is', () => {
    for (const text of [
      'version: 3\nname: A\n',
      '- a\n- b\n',
      'name: [unclosed\n',
      'name: a\nname: b\n',
    ]) {
      expect(completedFactoryYmlText(text, { factory, defaults }), text).toBe(text);
    }
  });

  it('writes an empty file, or one of comments alone, as a new one naming the factory, keeping the comments', () => {
    for (const text of ['', '\n\n', '# Nothing yet.\n', '---\n', 'null\n', '~']) {
      const completed = completedFactoryYmlText(text, { factory, defaults });
      expect(readFactoryYml(completed), JSON.stringify(text)).toEqual({
        factory: { version: FACTORY_YML_VERSION, ...factory, repos: [], defaults },
        issues: [],
      });
    }
    expect(completedFactoryYmlText('# Nothing yet.\n', { factory })).toBe(
      `# Nothing yet.\n${newFactoryYmlText(factory)}`,
    );
    expect(completedFactoryYmlText('', { factory })).toBe(newFactoryYmlText(factory));
    // The newlines after the comments become one, in one pass however many there are.
    expect(completedFactoryYmlText('# Nothing yet.\n\n\n', { factory })).toBe(
      `# Nothing yet.\n${newFactoryYmlText(factory)}`,
    );
    const many = `# Nothing yet.${'\n'.repeat(200_000)}`;
    expect(completedFactoryYmlText(many, { factory })).toBe(
      `# Nothing yet.\n${newFactoryYmlText(factory)}`,
    );
  });

  it('never throws, even for a name or an alias factory.yml does not take', () => {
    const bad = { name: '', alias: 'Not An Alias' };
    for (const text of ['', 'version: 1\n', '{ version: 1 }\n']) {
      expect(() => completedFactoryYmlText(text, { factory: bad }), text).not.toThrow();
    }
  });

  it('completes a document with a start or an end marker, or set off the margin, inside it', () => {
    for (const text of [
      '---\nname: Ours\nalias: ours\n',
      '---\nversion: 1\nrepos: [a/b]\n',
      'version: 1\nrepos: [a/b]\n...\n',
      '%YAML 1.2\n---\nversion: 1\nrepos: [a/b]\n...\n# the end\n',
      '  version: 1\n  repos: [a/b]\n',
    ]) {
      const completed = completedFactoryYmlText(text, { factory, defaults });
      const read = readFactoryYml(completed);
      expect(read.issues, JSON.stringify(text)).toEqual([]);
      expect(read.factory?.version, JSON.stringify(text)).toBe(FACTORY_YML_VERSION);
      expect(read.factory?.defaults, JSON.stringify(text)).toEqual(defaults);
    }
  });

  it('leaves a defaults that is no mapping for the stored check to name', () => {
    const text = 'version: 2\nname: A\nalias: a\ndefaults: fast\n';
    expect(completedFactoryYmlText(text, { factory, defaults })).toBe(text);
  });
});
