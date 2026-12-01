import { describe, expect, it } from 'vite-plus/test';

import { collectComposerInlineTokens } from './composerInlineTokens.ts';
import {
  detectComposerTrigger,
  isCurrencyAmountQuery,
  parseSideChatCommand,
  serializeComposerFileLink,
} from './composerTrigger.ts';
import { parseMarkdownFileLink } from './markdownFileLinks.ts';

/**
 * The file a composer link names, as the composer's chips read it back (t3 read the label with
 * remark, which this package does not hold): a mention token, made only when the label is the
 * file's name.
 */
function mentionedPath(markdown: string): string | undefined {
  const [token] = collectComposerInlineTokens(`${markdown} `);
  return token?.type === 'mention' ? token.value : undefined;
}

describe('detectComposerTrigger', () => {
  it.each(['\u3000', '\u00a0'])('detects completion after Unicode space %j', (space) => {
    for (const [token, kind, query] of [
      ['@src', 'path', 'src'],
      ['#123', 'pull-request', '123'],
      ['$review', 'skill', 'review'],
      ['/model', 'slash-command', 'model'],
    ]) {
      const prefix = `日本語${space}`;
      const text = `${prefix}${token}`;
      expect(detectComposerTrigger(text, text.length)).toEqual({
        kind,
        query,
        rangeStart: prefix.length,
        rangeEnd: text.length,
      });
    }
  });

  it.each([
    ['Run /tmp/build.sh', 'Run /tmp/build.sh'.length],
    ['/etc/hosts', '/etc/hosts'.length],
    ['Use /etc/hosts now', 'Use /et'.length],
    [String.raw`cmd /foo\bar`, String.raw`cmd /foo\bar`.length],
    [String.raw`/Windows\System32`, String.raw`/Windows\System32`.length],
  ])('keeps the path in %j out of the slash menu', (text, cursor) => {
    expect(detectComposerTrigger(text, cursor)).toBeNull();
  });

  it.each([
    ['/model', 0],
    ['Question\n/MODEL', 9],
  ])('offers typed %j as a slash command', (text, rangeStart) => {
    expect(detectComposerTrigger(text, text.length)).toEqual({
      kind: 'slash-command',
      query: text.slice(rangeStart + 1),
      rangeStart,
      rangeEnd: text.length,
    });
  });

  it('does not reopen a menu after /model arguments', () => {
    expect(detectComposerTrigger('/Model opus', '/Model opus'.length)).toBeNull();
  });

  it.each(['Use /', 'Use /review'])('detects the inline slash token in %j', (text) => {
    expect(detectComposerTrigger(text, text.length)).toEqual({
      kind: 'slash-command',
      query: text.slice(5),
      rangeStart: 4,
      rangeEnd: text.length,
    });
  });

  it.each(['Use/review', 'https://example.com/review', 'Use /review '])(
    'does not trigger for %j',
    (text) => expect(detectComposerTrigger(text, text.length)).toBeNull(),
  );

  it.each([
    ['', '', ''],
    ['Compare ', '8737', ''],
    ['Compare (', '', ')'],
    ['Compare(', 'fix-name', ')'],
    ['((', 'fix_name', '))'],
    ['[', '8737', ']'],
    ['{', '8737', '}'],
    ['【', '修正', '】'],
  ])('keeps brackets outside the PR range after %j', (prefix, query, suffix) => {
    const text = `${prefix}#${query}`;
    expect(detectComposerTrigger(`${text}${suffix}`, text.length)).toEqual({
      kind: 'pull-request',
      query,
      rangeStart: prefix.length,
      rangeEnd: text.length,
    });
  });

  it.each([
    '# Heading',
    'issue#123',
    'https://example.com/#123',
    '(#123)',
    '[issue#123',
    '[#_fix',
    ']#123',
  ])('does not detect a pull request in %j', (text) => {
    expect(detectComposerTrigger(text, text.length)).toBeNull();
  });

  it.each([
    ['@src/(#1', 'path', 'src/(#1'],
    ['$review(#1', 'skill', 'review(#1'],
  ])('keeps explicit completion for %j', (token, kind, query) => {
    const text = `Use ${token}`;
    expect(detectComposerTrigger(text, text.length)).toEqual({
      kind,
      query,
      rangeStart: 4,
      rangeEnd: text.length,
    });
  });

  it.each(['$', '€', '𑿝'])('detects %s skill prefixes and their source range', (prefix) => {
    const text = `Use ${prefix}review`;
    expect(detectComposerTrigger(text, text.length)).toEqual({
      kind: 'skill',
      query: 'review',
      rangeStart: 4,
      rangeEnd: text.length,
    });
  });

  it.each([
    'budget $9.99',
    'only $.99',
    'about €20',
    'raise $10k',
    '$1,000',
    '£2e6',
    'raise $10k.',
  ])('does not open the skill menu for the amount in %j', (text) =>
    expect(detectComposerTrigger(text, text.length)).toBeNull(),
  );

  it.each(['$', '$1password', '$2fa'])('still detects the skill prefix %j', (text) => {
    expect(detectComposerTrigger(text, text.length)).toMatchObject({
      kind: 'skill',
      query: text.slice(1),
    });
  });
});

describe('serializeComposerFileLink', () => {
  it.each(['reports:final.md', 'file:notes.md'])('disambiguates the colon filename %s', (path) => {
    const link = serializeComposerFileLink(path);
    expect(link).toBe(`[${path}](./${path})`);
    expect(parseMarkdownFileLink(`./${path}`)?.path).toBe(`./${path}`);
    expect(mentionedPath(link)).toBe(path);
  });

  it('encodes markdown-sensitive destination characters', () => {
    expect(serializeComposerFileLink('docs/My File (draft).md')).toBe(
      '[My File (draft).md](docs/My%20File%20%28draft%29.md)',
    );
  });

  it('preserves literal HTML entities in the file label and destination', () => {
    const path = 'docs/R&copy;.md';
    const link = serializeComposerFileLink(path);
    expect(link).toBe(String.raw`[R\&copy;.md](./docs/R%26copy;.md)`);
    expect(mentionedPath(link)).toBe(path);
  });

  it('supports windows paths', () => {
    expect(serializeComposerFileLink(String.raw`C:\repo\src\index.ts`)).toBe(
      '[index.ts](C:%5Crepo%5Csrc%5Cindex.ts)',
    );
  });

  it.each([
    ['pkg/__init__.py', '__init__.py'],
    ['notes/*draft*.md', '*draft*.md'],
    ['notes/[TODO].md', '[TODO].md'],
    ['notes/~~draft~~.md', '~~draft~~.md'],
    ['notes/&#91;TODO&#93;.md', '&#91;TODO&#93;.md'],
  ])('renders the mention of %j with its file name as the label', (path, basename) => {
    expect(basename.length).toBeGreaterThan(0);
    expect(mentionedPath(serializeComposerFileLink(path))).toBe(path);
  });

  it('preserves paths that legitimately start with an at sign', () => {
    expect(serializeComposerFileLink('@scope/package.json')).toBe(
      '[package.json](@scope/package.json)',
    );
  });
});

describe('parseSideChatCommand', () => {
  it('reads an optional prompt after /side or /btw', () => {
    expect(parseSideChatCommand('/side')).toEqual({ prompt: '' });
    expect(parseSideChatCommand('  /SIDE  why does this fail?\nline two ')).toEqual({
      prompt: 'why does this fail?\nline two',
    });
    expect(parseSideChatCommand('/btw check @src/a.ts')).toEqual({ prompt: 'check @src/a.ts' });
  });

  it('ignores other commands and inline mentions', () => {
    expect(parseSideChatCommand('/sidebar')).toBeNull();
    expect(parseSideChatCommand('/btwx')).toBeNull();
    expect(parseSideChatCommand('ask /side later')).toBeNull();
  });
});

describe('isCurrencyAmountQuery', () => {
  /** t3's own expression, which backtracked on a long run of commas or dots. */
  const t3Amount = /^\.?[0-9][0-9,._]*(?:[kKmMbBtT]|[eE][0-9]+)?[.,;:!?)]*$/;

  it('reads the amounts t3 read, and nothing else', () => {
    const queries = [
      ...['5', '9.99', '10k', '10k.', '5)', '5.)', '1e5', '1.5e10,', '1,000', '1_000', '.5'],
      ...['5;', '10k!?', '5,', '5.', '7m', '3T)', '2e', '1e5e', 'skill', '5x', '1.0.0', 'a5'],
      ...['5)k', '5!.', '5!5', '', '.', '1,,,', '1..', '9_.,;:!?)', '1e10.)', '1k1'],
    ];
    for (const query of queries) {
      expect(isCurrencyAmountQuery(query), query).toBe(t3Amount.test(query));
    }
  });

  it('answers a long run of commas or dots at once', () => {
    const started = performance.now();
    expect(isCurrencyAmountQuery(`0${','.repeat(50_000)}x`)).toBe(false);
    expect(isCurrencyAmountQuery(`0${'.'.repeat(50_000)}x`)).toBe(false);
    expect(performance.now() - started).toBeLessThan(500);
  });
});
