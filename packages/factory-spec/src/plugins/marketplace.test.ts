import { describe, expect, it } from 'vitest';
import {
  MARKETPLACE_PATH,
  MARKETPLACE_PLUGINS_MAX,
  MARKETPLACE_TEXT_MAX,
  PLUGIN_MANIFEST_PATH,
  PROBLEMS_MAX,
} from './limits';
import { marketplaceOfOne, readMarketplace, readMarketplaceFolder } from './marketplace';

const SOURCE = './plugins/review-kit';
const entry = (fields: object = {}) => ({ name: 'review-kit', source: SOURCE, ...fields });
const file = (fields: object = {}) =>
  JSON.stringify({
    name: 'sprocket-tools',
    owner: { name: 'Sprocket' },
    plugins: [entry()],
    ...fields,
  });

function marketplace(fields: object = {}) {
  const read = readMarketplace(file(fields));
  if (!read.ok) throw new Error(JSON.stringify(read.problems));
  return { ...read.marketplace, said: read.problems.map((problem) => problem.message) };
}

describe('readMarketplace', () => {
  it('reads a marketplace and its plugins', () => {
    expect(
      readMarketplace(
        file({
          $schema: 'x',
          unknown: true,
          metadata: { description: 'Tools of Sprocket.' },
          plugins: [
            entry({
              displayName: 'Review kit',
              description: 'Reviews\npull requests.',
              version: '1.2.0',
              category: 'review',
              keywords: ['code', 'review'],
              tags: ['Review', 'quality', 7],
              author: { name: 'Amy', email: 'amy@sprocket.example' },
              homepage: 'https://sprocket.example/review-kit',
              strict: false,
              skills: ['./skills/a'],
              relevance: {},
            }),
            {
              name: 'ship.kit',
              source: { source: 'github', repo: 'sprocket/ship-kit' },
              author: 'Bo <bo@sprocket.example>',
            },
          ],
        }),
      ),
    ).toEqual({
      ok: true,
      marketplace: {
        name: 'sprocket-tools',
        description: 'Tools of Sprocket.',
        owner: 'Sprocket',
        plugins: [
          {
            name: 'review-kit',
            displayName: 'Review kit',
            description: 'Reviews pull requests.',
            version: '1.2.0',
            category: 'review',
            keywords: ['code', 'review', 'quality'],
            author: 'Amy',
            homepage: 'https://sprocket.example/review-kit',
            source: { kind: 'path', path: 'plugins/review-kit' },
            manifest: {
              name: 'review-kit',
              displayName: 'Review kit',
              description: 'Reviews\npull requests.',
              version: '1.2.0',
              author: { name: 'Amy', email: 'amy@sprocket.example' },
              homepage: 'https://sprocket.example/review-kit',
              keywords: ['code', 'review'],
              strict: false,
              skills: ['./skills/a'],
            },
          },
          {
            name: 'ship.kit',
            description: '',
            keywords: [],
            author: 'Bo',
            source: { kind: 'github', repository: 'sprocket/ship-kit' },
            manifest: { name: 'ship.kit', author: 'Bo <bo@sprocket.example>' },
          },
        ],
      },
      problems: [],
    });
  });

  it('takes its own description over its metadata’s, and may have none', () => {
    expect(marketplace({ description: 'a', metadata: { description: 'b' } }).description).toBe('a');
    expect(marketplace({ metadata: 7 }).description).toBe('');
  });

  it('looks for bare names under `metadata.pluginRoot`', () => {
    const plugins = [entry({ source: 'review-kit' })];
    expect(
      marketplace({ metadata: { pluginRoot: './plugins' }, plugins }).plugins[0].source,
    ).toEqual({
      kind: 'path',
      path: 'plugins/review-kit',
    });
    expect(marketplace({ metadata: { pluginRoot: '../x' }, plugins })).toMatchObject({
      plugins: [{ source: { kind: 'unsupported' } }],
      said: [
        '`metadata.pluginRoot` `../x` is not a path inside this folder: no `..`, no `\\`, and not absolute.',
      ],
    });
  });

  it.each([
    ['[]', 'It holds no JSON object (`{ … }`).'],
    ['null', 'It holds no JSON object (`{ … }`).'],
    [' '.repeat(MARKETPLACE_TEXT_MAX + 1), 'It is larger than the 2 MB Consola reads.'],
    ['{"plugins":[]}', 'The marketplace has no `name`.'],
    ['{"name":"","plugins":[]}', 'The marketplace has no `name`.'],
    [
      '{"name":"a b","plugins":[]}',
      'The marketplace is named `a b`, but a name is letters, digits, `.`, `_` and `-`, starts with a letter or a digit, and has at most 100 characters.',
    ],
    [
      '{"name":7,"plugins":[]}',
      'The marketplace is named `number`, but a name is letters, digits, `.`, `_` and `-`, starts with a letter or a digit, and has at most 100 characters.',
    ],
    ['{"name":"a"}', 'The marketplace lists no plugins (`plugins`).'],
    ['{"name":"a","plugins":{}}', 'The marketplace lists no plugins (`plugins`).'],
  ])('refuses %j', (text, message) => {
    expect(readMarketplace(text)).toEqual({
      ok: false,
      problems: [{ path: MARKETPLACE_PATH, message }],
    });
  });

  it.each(['', '{', '{\n"name": }', '{"name":"hunter2" x', 'hunter2'])(
    'refuses %j, which it does not repeat',
    (text) => {
      const read = readMarketplace(text);
      expect(read).toMatchObject({ ok: false, problems: [{ path: MARKETPLACE_PATH }] });
      // Whether a line is named is the JavaScript engine's to say.
      expect(read.problems[0].message).toMatch(/^It is not valid JSON(?: \(line \d+\))?\.$/);
    },
  );

  it('reads past a byte order mark', () => {
    expect(readMarketplace(`\uFEFF${file()}`).ok).toBe(true);
  });

  it.each([
    'constructor',
    '__proto__',
    'toString',
    'prototype',
    'a..b',
    '-a',
    '.a',
    'a/b',
    'a@b',
    'é',
    'a'.repeat(101),
  ])('takes %s for no name', (name) => {
    expect(readMarketplace(file({ name })).ok).toBe(false);
    const read = marketplace({ plugins: [entry({ name })] });
    expect(read.plugins).toEqual([]);
    expect(read.said).toHaveLength(1);
  });

  it.each([
    [[7], 'Plugin 1 is not a plugin\'s entry (`{ "name": …, "source": … }`).'],
    [[{ source: SOURCE }], 'Plugin 1 has no `name`.'],
    [[entry({ name: '' })], 'Plugin 1 has no `name`.'],
    [
      [entry({ homepage: 'javascript:alert(1)' })],
      '`review-kit`: `homepage` is not a web address (`https://…`).',
    ],
    [[entry(), entry()], 'It lists `review-kit` twice; the first is read.'],
    [
      [entry(), entry({ name: 'Review-Kit' })],
      'It lists `review-kit` and `Review-Kit`, one name in two cases; the first is read.',
    ],
  ])('says what is wrong with %j', (plugins, message) => {
    expect(marketplace({ plugins }).said).toEqual([message]);
  });

  it('says when it names no owner', () => {
    expect(marketplace({ owner: undefined }).said).toEqual([
      'The marketplace does not name its `owner`.',
    ]);
    expect(marketplace({ owner: {} }).said).toEqual(['The marketplace does not name its `owner`.']);
  });

  it('keeps an entry it cannot fetch, saying why', () => {
    const read = marketplace({ plugins: [entry({ source: { source: 'npm' } })] });
    expect(read.plugins[0].source).toEqual({
      kind: 'unsupported',
      message: 'It is an npm package, which Consola does not fetch.',
    });
    expect(read.said).toEqual([]);
  });

  it('is safe whatever its texts hold', () => {
    const read = readMarketplace(
      `{"name":"a","owner":{"name":"S\\u0000p\\u202Er"},"plugins":[{"name":"b","source":"./b","__proto__":{"x":1},
        "description":"a\\uD800\\u0000b \\u200Bc","mcpServers":{"__proto__":{"x":1},"k\\uDC00":["\\u0000z"]}}]}`,
    );
    expect(read).toMatchObject({
      ok: true,
      marketplace: {
        owner: 'Spr',
        plugins: [{ description: 'a\uFFFDb c', manifest: { mcpServers: { 'k\uFFFD': ['z'] } } }],
      },
    });
    expect(JSON.stringify(read)).not.toContain('__proto__');
    expect(({} as Record<string, unknown>).x).toBeUndefined();
  });

  it('leaves out what nests too deep, and reads the rest', () => {
    const deep = `${'['.repeat(5000)}${']'.repeat(5000)}`;
    const read = readMarketplace(
      `{"name":"a","owner":{"name":"b"},"plugins":[{"name":"c","source":"./c","hooks":${deep}}]}`,
    );
    expect(read).toMatchObject({ ok: true, marketplace: { plugins: [{ name: 'c' }] } });
    expect(JSON.stringify(read).length).toBeLessThan(500);
  });

  it('cuts what is too long', () => {
    const [plugin] = marketplace({
      plugins: [entry({ description: 'x'.repeat(5000), version: '1'.repeat(5000) })],
    }).plugins;
    expect(plugin.description).toHaveLength(2000);
    expect(plugin.version).toHaveLength(200);
  });

  it('reads no more plugins, and says no more, than its caps', () => {
    const many = Array.from({ length: MARKETPLACE_PLUGINS_MAX + 1 }, (_, i) =>
      entry({ name: `p${i}` }),
    );
    const read = marketplace({ plugins: many });
    expect(read.plugins).toHaveLength(MARKETPLACE_PLUGINS_MAX);
    expect(read.said).toEqual([
      `It lists ${MARKETPLACE_PLUGINS_MAX + 1} plugins; Consola reads the first ${MARKETPLACE_PLUGINS_MAX}.`,
    ]);
    const wrong = marketplace({ plugins: Array(5000).fill(0) });
    expect(wrong.said).toHaveLength(PROBLEMS_MAX + 1);
    expect(wrong.said[PROBLEMS_MAX]).toBe(
      `There are ${MARKETPLACE_PLUGINS_MAX + 1 - PROBLEMS_MAX} more problems.`,
    );
  });
});

describe('marketplaceOfOne', () => {
  it('is a marketplace of the plugin at the root of its repository', () => {
    expect(
      marketplaceOfOne(
        JSON.stringify({
          name: 'review-kit',
          displayName: 'Review kit',
          description: 'Reviews.',
          version: '1.0.0',
          author: { name: 'Amy' },
          homepage: 'https://sprocket.example',
          keywords: ['code'],
          skills: './more',
        }),
      ),
    ).toEqual({
      ok: true,
      marketplace: {
        name: 'review-kit',
        description: 'Reviews.',
        owner: 'Amy',
        plugins: [
          {
            name: 'review-kit',
            displayName: 'Review kit',
            description: 'Reviews.',
            version: '1.0.0',
            author: 'Amy',
            homepage: 'https://sprocket.example/',
            keywords: ['code'],
            source: { kind: 'path', path: '' },
            manifest: {},
          },
        ],
      },
      problems: [],
    });
  });

  it.each([
    ['{', 'It is not valid JSON (line 1).'],
    ['[]', 'It holds no JSON object (`{ … }`).'],
    ['{}', 'The plugin has no `name`.'],
    [
      '{"name":"a b"}',
      'The plugin is named `a b`, but a name is letters, digits, `.`, `_` and `-`, starts with a letter or a digit, and has at most 100 characters.',
    ],
  ])('refuses %j', (text, message) => {
    expect(marketplaceOfOne(text)).toEqual({
      ok: false,
      problems: [{ path: PLUGIN_MANIFEST_PATH, message }],
    });
  });

  it('says what it left out', () => {
    expect(marketplaceOfOne('{"name":"a","homepage":"x"}')).toMatchObject({
      ok: true,
      problems: [
        { path: PLUGIN_MANIFEST_PATH, message: '`homepage` is not a web address (`https://…`).' },
      ],
    });
  });
});

describe('readMarketplaceFolder', () => {
  const manifest = JSON.stringify({ name: 'review-kit' });

  it('reads the marketplace, and the plugin only when there is none', () => {
    const texts = [
      { path: 'plugin.json', content: manifest },
      { path: 'marketplace.json', content: file() },
    ];
    expect(readMarketplaceFolder({ texts, binaries: [] })).toEqual(readMarketplace(file()));
    expect(readMarketplaceFolder({ texts: texts.slice(0, 1), binaries: [] })).toEqual(
      marketplaceOfOne(manifest),
    );
  });

  it('refuses a folder with neither, and a marketplace that is not text', () => {
    expect(readMarketplaceFolder({ texts: [], binaries: ['logo.png'] })).toMatchObject({
      ok: false,
      problems: [{ path: MARKETPLACE_PATH }],
    });
    const texts = [{ path: 'plugin.json', content: manifest }];
    expect(readMarketplaceFolder({ texts, binaries: ['marketplace.json'] })).toEqual({
      ok: false,
      problems: [{ path: MARKETPLACE_PATH, message: 'It is not text.' }],
    });
  });
});
