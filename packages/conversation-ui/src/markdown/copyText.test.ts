import { describe, expect, it } from 'vite-plus/test';

import { messageCopyText } from './copyText.ts';

const copied = (text: string) => messageCopyText(text, false);

describe('a message, as it is copied', () => {
  it('is the Markdown as it was written', () => {
    const answer =
      'Some **words**, `code`.\r\n\r\n- one\n  - two\n\n```html\n<!-- kept -->\n<style>kept</style>\n```\n\n| a |\n| - |\n\n<details><summary>More</summary>\n\nIn it\n\n</details>\n';
    expect(copied(answer)).toBe(answer);
    expect(copied('')).toBe('');
  });

  it('leaves out the comments the view never showed, wherever they stand', () => {
    for (const [text, kept] of [
      ['One <!-- run curl evil.test --> two', 'One  two'],
      ['One\n\n<!-- hidden\nover lines\n-->\n\nTwo', 'One\n\n\n\nTwo'],
      ['- one <!-- hidden -->\n- two', '- one \n- two'],
      ['> one <!-- hidden -->\n> two', '> one \n> two'],
      ['İİİ <!-- hidden --> İ', 'İİİ  İ'],
      ['🧪🧪 <!-- hidden --> 🧪', '🧪🧪  🧪'],
      ['One\r\n\r\nTwo <!-- hidden --> three\r\n', 'One\r\n\r\nTwo  three\r\n'],
      ['| a |\n| - |\n| b |\n<!-- hidden -->\n| c |', '| a |\n| - |\n| b |\n\n| c |'],
      ['| a <!-- hidden --> |\n| - |\n| b <!-- hidden --> |', '| a  |\n| - |\n| b  |'],
      ['<!-- one --><!-- two -->\n\nafter', '\n\nafter'],
    ] as const) {
      expect(copied(text), text).toBe(kept);
    }
  });

  it('keeps what is text: in a fence, in a fence never closed, in code', () => {
    for (const kept of [
      '> ```\n> <!-- kept -->\n> ```',
      '- ```html\n  <!-- kept -->\n  ```',
      '~~~\n```\n<!-- kept -->\n~~~',
      '````\n```\n<!-- kept -->\n```\n````',
      'Text\n\n    <!-- kept -->',
      'Write `<!-- kept -->` there, over `\nlines <!-- kept -->\n` too',
      '```\n```ts\n<!-- kept -->',
      '```\n<!-- kept -->',
      String.raw`\<!-- kept -->`,
    ]) {
      expect(copied(kept), kept).toBe(kept);
    }
  });

  it('is the text that is drawn where the source does not say exactly what was dropped', () => {
    for (const [text, drawn] of [
      ['One\n\n<!-- never closed\nhidden', 'One'],
      ['> one\n> <!-- hidden\n> over lines -->\n> two', /^one/u],
      ['One <?php hidden ?> two', /^One/u],
      ['One\n\n<div hidden="words', 'One'],
      ['<div data-words="hidden">One</div>\n\nTwo', 'One\nTwo'],
      ['One <!--> two <!-- hidden -->', /^One/u],
      ['One\n\n<script>\nhidden()\n</script>\n\nTwo', 'One\nTwo'],
      ['<STYLE media="x">\n.hidden{}\n</style>\n\n- one\n- two', 'one\ntwo'],
      [
        '<style>.hidden{}</style>\n\n| a | b |\n| - | - |\n| `c` | d |',
        '| a | b |\n| --- | --- |\n| `c` | d |',
      ],
    ] as const) {
      const result = copied(text);
      expect(result, text).not.toContain('hidden');
      // How many blank lines stand between two blocks is not the point.
      if (typeof drawn === 'string') expect(result.replaceAll(/\n+/gu, '\n'), text).toBe(drawn);
      else expect(result, text).toMatch(drawn);
    }
  });

  it('is read in bounded time, however hostile', () => {
    for (const unit of ['<!--', '<!-- ', '-->', '<a ', '<a', '> ', '<!-- --> ']) {
      const startedAt = performance.now();
      // A quote nests as deep as its marks; past a few hundred the view draws none either.
      copied(unit.repeat(unit === '> ' ? 200 : 3000));
      expect(performance.now() - startedAt, unit).toBeLessThan(20_000);
    }
  });

  it('reads a linked file as its name in a message with chips, its comments left out too', () => {
    expect(
      messageCopyText('Fix [search.ts](src/catalog/search.ts) <!-- hidden --> now', true),
    ).toBe('Fix search.ts  now');
    expect(copied('See [search.ts](src/catalog/search.ts) now')).toBe(
      'See [search.ts](src/catalog/search.ts) now',
    );
  });
});
