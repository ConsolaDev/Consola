import { describe, expect, it } from 'vite-plus/test';

import { linksAsText, linksWithTextAsText } from './markdownLinks.ts';
import { expectQuick, LONG } from '../testing/quick.ts';

/** Every string of up to `maxLength` of `alphabet`'s pieces. */
function* allStrings(alphabet: readonly string[], maxLength: number): Generator<string> {
  let level = [''];
  yield '';
  for (let length = 1; length <= maxLength; length += 1) {
    const next: string[] = [];
    for (const shorter of level) {
      for (const piece of alphabet) {
        next.push(shorter + piece);
        yield shorter + piece;
      }
    }
    level = next;
  }
}

const SIMPLE = /!?\[([^\]]*)\]\([^)]*\)/g;
const BALANCED = /!?\[([^\]]+)\]\((?:\\.|[^\\()]|\((?:\\.|[^\\()])*\))*\)/g;

describe('markdown links as their text', () => {
  it('answer as the expressions they stand for, on every short string', () => {
    const pieces = ['[', ']', '(', ')', '!', '\\', 'a', '\n', '](', '[a]('];
    const differ: string[] = [];
    for (const markdown of allStrings(pieces, 5)) {
      if (
        linksAsText(markdown) !== markdown.replaceAll(SIMPLE, '$1') ||
        linksWithTextAsText(markdown) !== markdown.replaceAll(BALANCED, '$1')
      ) {
        differ.push(markdown);
      }
    }
    expect(differ).toEqual([]);
  });

  it('keep the text of links and images, and the rest as written', () => {
    expect(linksAsText('see ![chart](a.png) and [docs](https://example.test/a) [](x) [a]b')).toBe(
      'see chart and docs  [a]b',
    );
    expect(linksWithTextAsText('[Run (1)](https://example.test/a_(b)\\)) [](x) [c](d\\')).toBe(
      'Run (1) [](x) [c](d\\',
    );
  });

  it('take time in proportion to a long run of `[` with no link after it', () => {
    for (const markdown of ['['.repeat(LONG), '[]('.repeat(LONG), `[${'[\\'.repeat(LONG)}`]) {
      expectQuick(() => expect(linksAsText(markdown)).toBe(markdown));
      expectQuick(() => expect(linksWithTextAsText(markdown)).toBe(markdown));
    }
    for (const markdown of ['[a]('.repeat(LONG), '[a]((x'.repeat(LONG), '[a](\\\n'.repeat(LONG)]) {
      expectQuick(() => expect(linksWithTextAsText(markdown)).toBe(markdown));
    }
  });
});
