import { describe, expect, it } from 'vite-plus/test';

import { messageCopyText } from './copyText.ts';

const copied = (text: string) => messageCopyText(text, false);

/** A text with its blank lines taken out: how many stand between two blocks is not the point. */
const lines = (text: string) => text.replaceAll(/\n+/gu, '\n');

describe('a message, as it is copied', () => {
  it('is its Markdown byte for byte, when that is plain', () => {
    for (const plain of [
      '',
      'Some **words**, *some* ~~more~~, `code <!-- text -->`.  \nA line\\\nbroken.',
      '# Title #\n\nUnder\n===\n\n- one\n  1. two\n- [x] done\n\n> quoted\n\n---\n',
      'One\r\n\r\nTwo\r\n',
      '```html\n<!-- kept --><style>kept</style>\n```\n\n~~~\nno language\n~~~\n\n    indented <!-- kept -->\n',
      '```c++\nint a;\n```\n\n> ``` objective-c \n> int a;\n> ```\n',
      'Write to mail@sprocket.test or <mail@sprocket.test>',
      '[One](https://sprocket.test/a?b=c) <mail@sprocket.test> [`code`](http://sprocket.test)',
      '```\nnever closed <!-- kept -->',
      '| a | b |\n| :-- | --: |\n| `c` | [d](https://sprocket.test/d) |\n',
      '[a link](https://sprocket.test) and https://sprocket.test and <https://sprocket.test>',
      String.raw`\<!-- kept --> &lt;b&gt; 1 < 2`,
      'İ 🧪 مرحبا',
    ]) {
      expect(copied(plain), plain).toBe(plain);
    }
  });

  it('is the text that is drawn for anything else, so nothing unseen is copied', () => {
    for (const [what, text, drawn] of [
      ['a comment', 'One <!-- hidden --> two', 'One  two'],
      ['a comment in a list', '- one <!-- hidden -->\n- two', 'one \ntwo'],
      ['a comment in a quote', '> one\n> <!-- hidden\n> over lines -->\n> two', null],
      ['a comment never closed', 'One\n\n<!-- hidden\nwords', 'One'],
      ['a comment between a table’s rows', '| a |\n| - |\n| b |\n<!-- hidden -->\nc', null],
      ['a script', 'One\n\n<script>\nhidden()\n</script>\n\nTwo', 'One\nTwo'],
      ['a style', '<STYLE media="x">\n.hidden{}\n</style>\n\n- one\n- two', 'one\ntwo'],
      ['a template', 'One\n\n<template>hidden</template>\n\nTwo', 'One\nTwo'],
      ['a tag never closed', 'One\n\n<div hidden="words', 'One'],
      ['an attribute', '<div data-words="hidden">One</div>', 'One'],
      ['a processing instruction', 'One <?php hidden ?> two', 'One  two'],
      ['a CDATA section', 'One <![CDATA[ hidden ]]> two', null],
      ['a definition used as a comment', 'One\n\n[//]: # (hidden)\n\nTwo', 'One\nTwo'],
      ['a reference', '[One][two]\n\n[two]: https://sprocket.test "hidden"', 'One'],
      ['an image', 'One ![](https://sprocket.test/hidden.png) two', null],
      ['a link’s title', '[One](https://sprocket.test "hidden") two', 'One two'],
      ['a link with no words', '[](<hidden words>) two', 'two'],
      ['a fragment with no words', '[](#hidden) two', 'two'],
      ['a relative link', '[One](<hidden words>)', 'One'],
      ['a web link with no words', '[](https://sprocket.test/hidden) two', 'two'],
      ['a link of words nobody sees', '[\u200b\u00ad](https://sprocket.test/hidden)', null],
      ['an email with words of its own', '[Write](mailto:a@sprocket.test) two', 'Write two'],
      ['an email’s query', '[Write](mailto:a@sprocket.test?body=hidden)', 'Write'],
      ['a fence after a byte order mark', '\ufeffOne\n\n```ts hidden\nconst a = 1;\n```', null],
      ['another scheme', '[One](javascript:hidden)', 'One'],
      ['a fence’s other words', '```ts hidden words\nconst a = 1;\n```', 'const a = 1;'],
      ['a fence’s title', '```ts title="hidden.ts"\nconst a = 1;\n```', 'const a = 1;'],
      ['a fence’s entity', '```ts&quot;hidden\nconst a = 1;\n```', 'const a = 1;'],
      ['a fence’s escape', String.raw`~~~ts\"hidden`.concat('\nconst a = 1;\n~~~'), 'const a = 1;'],
      [
        'a long word for a language',
        `\`\`\`${'hidden'.repeat(6)}\nconst a = 1;\n\`\`\``,
        'const a = 1;',
      ],
      ['a row’s cells past its table', '| a |\n| - |\n| b | hidden |', '| a |\n| --- |\n| b |'],
    ] as const) {
      const result = copied(text);
      expect(result, what).not.toContain('hidden');
      if (drawn !== null) expect(lines(result), what).toBe(drawn);
    }
  });

  it('is the text that is drawn of a fold and a footnote, whose words the view shows', () => {
    expect(lines(copied('<details><summary>More</summary>\n\nIn it\n\n</details>\n\nAfter'))).toBe(
      'More\nIn it\nAfter',
    );
    const footnote = copied('One[^1]\n\n[^1]: Two');
    expect(footnote).toContain('One');
    expect(footnote).toContain('Two');
    expect(footnote).not.toContain('[^1]');
  });

  it('reads a linked file as its name in a message with chips, and checks what that makes', () => {
    expect(messageCopyText('Fix [search.ts](src/catalog/search.ts) now', true)).toBe(
      'Fix search.ts now',
    );
    // Each name would make a comment or a tag of the line it stands on: the text that is drawn is
    // copied, which is the name and the words after it, as the view shows them.
    for (const [text, drawn] of [
      ['[<!--](src/%3C!--) shown', '<!-- shown'],
      ['[<div](src/%3Cdiv) shown', '<div shown'],
    ] as const) {
      expect(copied(text), text).toBe(drawn);
      expect(messageCopyText(text, true), text).toBe(drawn);
    }
  });

  it('is without the characters that do not show, as it is drawn', () => {
    const tags = Array.from('rm -rf ~', (each) =>
      String.fromCodePoint(0xe_00_00 + each.charCodeAt(0)),
    );
    expect(copied(`Run **the** tests.${tags.join('')} Then push.`)).toBe(
      'Run the tests. Then push.',
    );
    expect(copied('a \u202e b')).toBe('a  b');
    expect(messageCopyText('a\u200bb', true)).toBe('ab');
    expect(copied('| a\u200b |\n| - |\n| `b\u202e` |')).toBe('| a |\n| --- |\n| `b` |');
    // Emoji, and the joiners of scripts written with them, are ordinary: the source, as written.
    for (const ordinary of ['**👩‍💻** ❤️', 'می‌خواهم *x*', 'क्‍ष']) {
      expect(copied(ordinary)).toBe(ordinary);
    }
  });

  it('is read in bounded time, however hostile', () => {
    for (const unit of ['<!--', '<!-- ', '-->', '<a ', '<a', '<!-- --> ', '[a]: b\n']) {
      const startedAt = performance.now();
      copied(unit.repeat(3000));
      expect(performance.now() - startedAt, unit).toBeLessThan(20_000);
    }
  });
});
