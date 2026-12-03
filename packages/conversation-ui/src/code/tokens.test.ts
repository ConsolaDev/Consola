import { describe, expect, it } from 'vite-plus/test';

import { GRAMMARS } from './grammars.ts';
import { loadTokenizer, safeRegex } from './highlighter.ts';
import type { Tokenizer } from './highlighter.ts';
import type { CodeLine, TokenKind } from './kinds.ts';
import { CODE_LANGUAGES } from './languages.ts';
import type { CodeLanguage } from './languages.ts';
import {
  advance,
  colouredPart,
  keepColours,
  keptColours,
  FIRST_LINES,
  keptStart,
  leftPlain,
  MAX_COLOURED_CHARS,
  MAX_LINE_CHARS,
  MOST_MS,
  SLOW_LINE_MS,
} from './tokens.ts';
import type { ColouredCode } from './tokens.ts';

const textOf = (lines: readonly CodeLine[]) =>
  lines.map((line) => line.map((token) => token.text).join('')).join('');

const drawn = (coloured: ColouredCode) =>
  textOf(coloured.lines) + textOf(coloured.last?.lines ?? []);

/** A tokenizer given all the time it wants, so a busy machine changes no test. */
const patient =
  (tokenizer: Tokenizer): Tokenizer =>
  (text, state) =>
    tokenizer(text, state, 600_000);

/** Colours all of `code` at once, whatever time it takes. */
function whole(tokenizer: Tokenizer, language: CodeLanguage, code: string): ColouredCode {
  let from: ColouredCode | null = null;
  const unhurried = patient(tokenizer);
  for (;;) {
    from = advance(unhurried, language, from, code, () => 0);
    if (from.stage !== 'partial') return from;
  }
}

function uncut(coloured: ColouredCode | null): ColouredCode {
  if (coloured === null) throw new Error('Nothing was coloured.');
  return coloured;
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
      'const emoji = "👩\u200d👩\u200d👧\u200d👦 \u202eabc";\n\tconst tab = 1;',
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
    const counting: Tokenizer = (text, state, limitMs) => {
      read += text.length;
      return patient(tokenizer)(text, state, limitMs);
    };
    let from: ColouredCode | null = null;
    for (let end = 1; end <= code.length; end += 1) {
      const coloured = advance(counting, 'typescript', from, code.slice(0, end), () => 0);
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
    const coloured = advance(
      patient(tokenizer),
      'typescript',
      first,
      '// other\nconst b = 2;\n',
      () => 0,
    );
    expect(drawn(coloured)).toBe('// other\nconst b = 2;\n');
    expect(coloured.lines[0]?.[0]?.kind).toBe('comment');
  });

  it('stops for the page after a slice, the clock read after every line', async () => {
    const tokenizer = await loadTokenizer('json');
    const code = '{"a": 1}\n'.repeat(500);
    let clock = 0;
    const coloured = advance(tokenizer, 'json', null, code, () => (clock += 4));
    expect(coloured.stage).toBe('partial');
    expect(coloured.lines).toHaveLength(2);
    expect(coloured.spentMs).toBe(8);
    expect(code.startsWith(coloured.text)).toBe(true);
  });

  it('gives up on a block with a slow line, and leaves it plain from there', async () => {
    const tokenizer = await loadTokenizer('json');
    const code = '{"a": 1}\n{"b": 2}\n{"c": 3}\n';
    let clock = 0;
    let limits: number[] = [];
    const slow: Tokenizer = (text, state, limitMs) => {
      limits.push(limitMs);
      clock += text.includes('b') ? SLOW_LINE_MS + 1 : 0;
      return tokenizer(text, state, limitMs);
    };
    // A language's first lines are given more, as its regexes are made then.
    expect(advance(slow, 'json', null, code, () => clock).stage).not.toBe('gave-up');
    advance(slow, 'json', null, '[1]\n'.repeat(FIRST_LINES), () => clock);
    const coloured = advance(slow, 'json', null, code, () => clock);
    expect(coloured.stage).toBe('gave-up');
    expect(drawn(coloured)).toBe('{"a": 1}\n');
    // Grown or asked again, it stays given up on, with nothing read.
    limits = [];
    expect(advance(slow, 'json', coloured, `${code}{"d": 4}\n`, () => clock)).toBe(coloured);
    expect(limits).toEqual([]);
  });

  it('keeps the time a block took as it grows, and gives each line only what is left', async () => {
    const tokenizer = await loadTokenizer('json');
    let clock = 0;
    const limits: number[] = [];
    const steady: Tokenizer = (text, state, limitMs) => {
      limits.push(limitMs);
      clock += 200;
      return patient(tokenizer)(text, state, limitMs);
    };
    let from: ColouredCode | null = null;
    let code = '';
    for (let grown = 0; grown < 40; grown += 1) {
      code += '{"a": 1}\n';
      from = advance(steady, 'json', from, code, () => clock);
    }
    expect(from?.stage).toBe('gave-up');
    expect(from?.spentMs).toBe(MOST_MS);
    expect(limits).toHaveLength(MOST_MS / 200);
    expect(limits.at(-1)).toBe(200);
    // Another text in the same block carries the time on.
    const other = advance(
      steady,
      'json',
      { ...uncut(from), stage: 'partial' },
      '[1]\n',
      () => clock,
    );
    expect(other.stage).toBe('gave-up');
  });

  it('asks no grammar to read a very long line, or one that repeats a character at length', async () => {
    expect(leftPlain('x'.repeat(MAX_LINE_CHARS + 1))).toBe(true);
    expect(leftPlain(`a${'<'.repeat(101)}b`)).toBe(true);
    expect(leftPlain(`${' '.repeat(200)}const a = 1;`)).toBe(false);
    expect(leftPlain(`// ${'-'.repeat(80)}`)).toBe(false);
    const asked: string[] = [];
    const tokenizer = await loadTokenizer('json');
    const noting: Tokenizer = (text, state, limitMs) => {
      asked.push(text);
      return tokenizer(text, state, limitMs);
    };
    const code = `{"a": "${'ab'.repeat(300)}"}\n[${'<'.repeat(200)}\n{"b": 2}`;
    expect(drawn(whole(noting, 'json', code))).toBe(code);
    expect(asked).toEqual(['{"b": 2}']);
  });

  // Nothing can stop a regex half way, so no grammar may hold one that takes exponential time. What
  // fuzzing found is taken out as a grammar loads: CSS's and SCSS's escapes, and a rule of Go's.
  it('is given no regex that takes exponential time', async () => {
    const found: string[] = [];
    const collect = (part: unknown): void => {
      if (Array.isArray(part)) part.forEach(collect);
      else if (part !== null && typeof part === 'object') Object.values(part).forEach(collect);
      else if (typeof part === 'string' && part.length > 8) found.push(part);
    };
    for (const language of CODE_LANGUAGES) collect((await GRAMMARS[language]()).default);
    const slow = (pattern: string) =>
      pattern.includes(String.raw`\\(?:\h{1,6}|.)`) ||
      pattern.includes(String.raw`(?:\w+,\s*)+{0,1}\w+\s+)?(?:\s*`);
    // Should a new version of the grammars write them another way, this says so.
    expect(found.filter(slow).length).toBeGreaterThan(10);
    expect(found.map(safeRegex).filter(slow)).toEqual([]);
  });

  // The lines that took minutes before that, in every language. No clock is read: a regex that takes
  // exponential time does not come back at all.
  it('reads a hostile line in any language, its text exact', async () => {
    const back = '\\';
    const units = [
      ...[`a${back}`, `${back}a`, `.a${back}aa`, back, '{', '(', '<', '[', '"', 'a<', 'a(', '(a,'],
      ...['<a ', 'a ', 'a_', 'A', '1.', '$(', '${', '/*', '//', '- ', '# ', '=>', 'a.', '<<'],
    ];
    for (const language of CODE_LANGUAGES) {
      const tokenizer = patient(await loadTokenizer(language));
      for (const before of ['', 'a', '{', '(', '.']) {
        for (const unit of units) {
          const line = (before + unit.repeat(MAX_LINE_CHARS)).slice(0, MAX_LINE_CHARS);
          if (leftPlain(line)) continue;
          expect(textOf(tokenizer(line, undefined, 0).lines), `${language} ${unit}`).toBe(line);
        }
      }
    }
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

  it('finds the longest block kept that a text starts with', async () => {
    const tokenizer = await loadTokenizer('yaml');
    const short = 'name: a\n';
    const longer = 'name: a\non: push\n';
    keepColours(short, whole(tokenizer, 'yaml', short));
    keepColours(longer, whole(tokenizer, 'yaml', longer));
    expect(keptStart('yaml', `${longer}jobs: {}`)?.text).toBe(longer);
    expect(keptStart('yaml', 'name: b')).toBeNull();
    expect(keptStart('json', longer)).toBeNull();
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
