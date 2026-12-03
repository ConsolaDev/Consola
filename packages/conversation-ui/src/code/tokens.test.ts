import { describe, expect, it } from 'vite-plus/test';

import { loadTokenizer } from './highlighter.ts';
import type { Tokenizer } from './highlighter.ts';
import type { CodeLine, TokenKind } from './kinds.ts';
import { CODE_LANGUAGES } from './languages.ts';
import type { CodeLanguage } from './languages.ts';
import { advance, colouredPart, keepColours, keptColours, MAX_COLOURED_CHARS } from './tokens.ts';
import type { ColouredCode } from './tokens.ts';

const textOf = (lines: readonly CodeLine[]) =>
  lines.map((line) => line.map((token) => token.text).join('')).join('');

const drawn = (coloured: ColouredCode) =>
  textOf(coloured.lines) + textOf(coloured.last?.lines ?? []);

/** Colours all of `code` at once, however many slices it takes. */
function whole(tokenizer: Tokenizer, language: CodeLanguage, code: string): ColouredCode {
  let from: ColouredCode | null = null;
  for (;;) {
    const { coloured, done } = advance(tokenizer, language, from, code);
    if (done) return coloured;
    from = coloured;
  }
}

/** The kind each piece of text was given. */
function kindsOf(coloured: ColouredCode): Map<string, TokenKind | null> {
  return new Map(
    [...coloured.lines, ...(coloured.last?.lines ?? [])]
      .flat()
      .map((token) => [token.text.trim(), token.kind]),
  );
}

const SAMPLES: Partial<Record<CodeLanguage, string>> = {
  typescript:
    "import { clock } from './clock';\nexport const wait = async (ms: number) => {\n  // moves the clock\n  return `${clock.now + 1}`;\n};",
  tsx: 'export const Row = () => <li className="row">{count}</li>;',
  javascript: 'function add(a, b) { return a + b; }',
  shellscript: 'cd catalog-portal && pnpm test --filter "$NAME" | tail -5 # the last lines',
  shellsession: '$ pnpm test\n ✓ search (3)',
  powershell: 'Get-ChildItem -Path $env:TEMP | Remove-Item -Force',
  json: '{ "name": "catalog-portal", "count": 3, "on": true }',
  jsonc: '{ "a": 1, // one\n}',
  python: 'def total(xs: list[int]) -> int:\n    return sum(xs)  # all\n',
  css: '.row { color: var(--gray-12); padding: 4px; }',
  scss: '$gap: 4px;\n.row { &:hover { padding: $gap; } }',
  html: '<a href="/">Home</a><script>let a = 1;</script>',
  markdown:
    '# Title\n\nA `word` and **bold** [link](https://sprocket.test).\n\n```ts\nconst a = 1;\n```\n',
  yaml: 'name: CI\non:\n  push: [main]\n',
  toml: '[package]\nname = "sprocket"\n',
  diff: '--- a/x\n+++ b/x\n@@ -1 +1 @@\n-old\n+new\n',
  go: 'package main\nfunc main() { fmt.Println("hi") }\n',
  rust: 'fn main() { println!("hi {}", 1); }\n',
  sql: "SELECT id FROM items WHERE name = 'sprocket';",
  c: '#include <stdio.h>\nint main(void) { return 0; }\n',
  csharp: 'class A { int B => 1; }',
  dart: "void main() { print('hi'); }",
  docker: 'FROM node:26\nRUN pnpm install\n',
  hcl: 'resource "a" "b" { c = 1 }',
  ini: '[core]\nname = catalog\n',
  java: 'class A { int b() { return 1; } }',
  kotlin: 'fun main() { println("hi") }',
  lua: 'local a = 1 -- one',
  make: 'build:\n\techo hi\n',
  proto: 'message A { string b = 1; }',
  swift: 'func a() -> Int { return 1 }',
  xml: '<a b="c">d</a>',
};

describe('colouring code', () => {
  it('has a sample of every language', () => {
    expect(Object.keys(SAMPLES).sort()).toEqual([...CODE_LANGUAGES].sort());
  });

  for (const language of CODE_LANGUAGES) {
    it(`colours ${language}, its text exact`, async () => {
      const code = SAMPLES[language] ?? '';
      const coloured = whole(await loadTokenizer(language), language, code);
      expect(drawn(coloured)).toBe(code);
      expect([...kindsOf(coloured).values()].some((kind) => kind !== null)).toBe(true);
    });
  }

  it('says what each piece is', async () => {
    const ts = kindsOf(
      whole(await loadTokenizer('typescript'), 'typescript', SAMPLES.typescript ?? ''),
    );
    expect(ts.get('import')).toBe('keyword');
    expect(ts.get("'./clock'")).toBe('string');
    expect(ts.get('// moves the clock')).toBe('comment');
    expect(ts.get('number')).toBe('type');
    expect(ts.get('1')).toBe('constant');
    const shell = kindsOf(
      whole(await loadTokenizer('shellscript'), 'shellscript', SAMPLES.shellscript ?? ''),
    );
    expect(shell.get('pnpm')).toBe('function');
    expect(shell.get('# the last lines')).toBe('comment');
    const json = kindsOf(whole(await loadTokenizer('json'), 'json', SAMPLES.json ?? ''));
    expect(json.get('"name"')).toBe('property');
    expect(json.get('"catalog-portal"')).toBe('string');
    expect(json.get('true')).toBe('constant');
    const diff = kindsOf(whole(await loadTokenizer('diff'), 'diff', SAMPLES.diff ?? ''));
    expect(diff.get('-old')).toBe('deleted');
    expect(diff.get('+new')).toBe('inserted');
  });

  it('keeps line endings, blank lines and a very long line as they are', async () => {
    const tokenizer = await loadTokenizer('typescript');
    for (const code of [
      '',
      '\n',
      '\n\n\n',
      'const a = 1;\r\n\r\nconst b = 2;\r\n',
      'a\rb\nc',
      `const long = '${'x'.repeat(5000)}';\nconst b = 2;\n`,
      'const emoji = "👩‍👩‍👧‍👦 ‮abc";\n\tconst tab = 1;',
    ]) {
      expect(drawn(whole(tokenizer, 'typescript', code)), JSON.stringify(code.slice(0, 40))).toBe(
        code,
      );
    }
  });

  it('carries a block that grows on from its last whole line', async () => {
    const tokenizer = await loadTokenizer('typescript');
    const code = `/* a comment\nover lines */\nconst a = \`one\n\${two}\`;\n${'const b = 2;\n'.repeat(30)}export {};`;
    let read = 0;
    const counting: Tokenizer = (text, state) => {
      read += text.length;
      return tokenizer(text, state);
    };
    let from: ColouredCode | null = null;
    for (let end = 1; end <= code.length; end += 1) {
      const { coloured } = advance(counting, 'typescript', from, code.slice(0, end), () => 0);
      expect(drawn(coloured)).toBe(code.slice(0, end));
      if (from !== null) {
        // A line drawn before is the same line, so it is not drawn again.
        expect(from.lines.every((line, index) => coloured.lines[index] === line)).toBe(true);
      }
      from = coloured;
    }
    // Every letter once more than its own line's length at most, never the whole text each time.
    expect(read).toBeLessThan(code.length * 30);
    const atOnce = whole(tokenizer, 'typescript', code);
    expect(from?.lines).toEqual(atOnce.lines);
  });

  it('starts again when the text it carried on from changed', async () => {
    const tokenizer = await loadTokenizer('typescript');
    const first = whole(tokenizer, 'typescript', 'const a = 1;\nconst b = 2;\n');
    const { coloured } = advance(tokenizer, 'typescript', first, '// other\nconst b = 2;\n');
    expect(drawn(coloured)).toBe('// other\nconst b = 2;\n');
    expect(coloured.lines[0]?.[0]?.kind).toBe('comment');
  });

  it('stops for the page after a slice', async () => {
    const tokenizer = await loadTokenizer('json');
    const code = '{"a": 1}\n'.repeat(500);
    let clock = 0;
    const { coloured, done } = advance(tokenizer, 'json', null, code, () => (clock += 10));
    expect(done).toBe(false);
    expect(coloured.lines).toHaveLength(10);
    expect(code.startsWith(coloured.text)).toBe(true);
  });

  it('colours the start of a very long text alone', async () => {
    const code = 'const a = 1;\n'.repeat(4000);
    expect(code.length).toBeGreaterThan(MAX_COLOURED_CHARS);
    const part = colouredPart(code);
    expect(part.length).toBeLessThanOrEqual(MAX_COLOURED_CHARS + 1);
    expect(part.endsWith('\n')).toBe(true);
    expect(colouredPart('x'.repeat(MAX_COLOURED_CHARS + 1))).toBe('');
    const coloured = whole(await loadTokenizer('typescript'), 'typescript', code);
    expect(drawn(coloured)).toBe(part);
  });

  it('keeps what it coloured, and a longer block in place of the one it grew from', async () => {
    const tokenizer = await loadTokenizer('json');
    const short = '{"a": 1';
    const long = '{"a": 1}';
    keepColours(short, whole(tokenizer, 'json', short));
    expect(keptColours('json', short)).toBeDefined();
    expect(keptColours('typescript', short)).toBeUndefined();
    keepColours(long, whole(tokenizer, 'json', long), short);
    expect(keptColours('json', short)).toBeUndefined();
    expect(keptColours('json', long)).toBeDefined();
    for (let index = 0; index < 400; index += 1) {
      const other = `[${index}]`;
      keepColours(other, whole(tokenizer, 'json', other));
    }
    expect(keptColours('json', long)).toBeUndefined();
    expect(keptColours('json', '[399]')).toBeDefined();
  });
});
