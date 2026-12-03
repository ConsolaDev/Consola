import { describe, expect, it } from 'vite-plus/test';

import { hostileMarkdown } from '../testing/markdownShapes.ts';
import { CODE_ANSWER, LONG_MESSAGE, TABLE_ANSWER } from '../testing/textItems.ts';
import { messageCopyText } from './copyText.ts';
import { withinLimits } from './limits.ts';
import { readMarkdown } from './pipeline.ts';

const formats = (text: string) => readMarkdown(text, {}) !== null;

describe('what is formatted', () => {
  it('is everything people and agents write', () => {
    const rows = Array.from(
      { length: 80 },
      (_, row) => `| part ${row} | **bold** | \`code\` | 1 |`,
    );
    for (const [what, text] of [
      ['an answer', CODE_ANSWER],
      ['a table and a fold', TABLE_ANSWER],
      ['a long message', LONG_MESSAGE],
      ['nothing', ''],
      ['a long answer', `${CODE_ANSWER}\n\n${TABLE_ANSWER}\n\n`.repeat(10)],
      ['a long text', 'Some words that go on for a while, as they do.\n\n'.repeat(1500)],
      ['one long paragraph', 'words and words '.repeat(6000)],
      ['a table of 80 rows', ['| a | b | c | d |', '| - | - | - | - |', ...rows].join('\n')],
      ['400 bullets', '- an **item** of a list with `code`\n'.repeat(400)],
      ['a list ten deep', Array.from({ length: 10 }, (_, i) => `${'  '.repeat(i)}- a`).join('\n')],
      ['a quote five deep', '> > > > > quoted'],
      ['a rule of stars', '* * * * * * * * * *'],
      ['200 links', '[a link](https://sprocket.test/a) and more. '.repeat(200)],
      ['nested HTML', `${'<div>'.repeat(20)}\n\nwords\n\n${'</div>'.repeat(20)}`],
      ['60 folds', '<details><summary>More</summary>\n\nwords\n\n</details>\n\n'.repeat(60)],
      ['bold in HTML', '<p><b>one</b> and <code>two</code></p>\n\n'.repeat(100)],
      ['an HTML table', `<table>${'<tr><td>a</td><td>b</td></tr>'.repeat(100)}</table>`],
    ] as const) {
      expect(formats(text), what).toBe(true);
    }
  });

  it('is an answer with the code and output that agents show', () => {
    const typescript = [
      'export function search(parts: readonly Part[], words: string): Part[] {',
      '  // Every word has to be in the name.',
      "  const wanted = words.split(' ').filter((word) => word !== '');",
      '  return parts.filter((part) => wanted.every((word) => part.name.includes(word)));',
      '}',
      '',
    ];
    const json = JSON.stringify(
      Array.from({ length: 120 }, (_, index) => ({
        part_number: index,
        unit_price: 4,
        in_stock: true,
      })),
      null,
      2,
    );
    const html = Array.from({ length: 150 }, (_, row) => `<li class="part"><b>${row}</b></li>`);
    const output = Array.from(
      { length: 400 },
      (_, row) => ` ✓ src/catalog/part_${row}.test.ts (3 tests) | 12ms`,
    );
    const python = ['def total(*args, **kwargs):', '    return sum(a * b for a, b in args)', ''];
    for (const [what, code] of [
      [
        'TypeScript',
        Array.from({ length: 100 }, () => typescript)
          .flat()
          .join('\n'),
      ],
      ['JSON', json],
      ['HTML', html.join('\n')],
      ['output', output.join('\n')],
      [
        'Python',
        Array.from({ length: 150 }, () => python)
          .flat()
          .join('\n'),
      ],
      ['a diff', '@@ -1 +1 @@\n- old_name(a, b)\n+ new_name(a, b)\n'.repeat(150)],
    ] as const) {
      expect(formats(`Here it **is**:\n\n\`\`\`\n${code}\n\`\`\`\n\nDone.`), what).toBe(true);
    }
  });

  it('is decided the same wherever a line stands, and however it ends', () => {
    const marks = '*a '.repeat(3000);
    for (const text of [
      marks,
      `\`\`\`\n${marks}\n\`\`\``,
      `> \`\`\`\n${marks}`,
      `- a\n\n  \`\`\`\n\nwords ${marks}`,
      `<div>\n\`\`\`\n\n${marks}`,
      `<!-- a\n\n\`\`\`\n-->\n\n${marks}`,
      `words\r${'- '.repeat(1000)}x`,
      `words\r\n${'- '.repeat(1000)}x`,
      `words\r\r${'> '.repeat(1000)}x`,
    ]) {
      expect(withinLimits(text), JSON.stringify(text.slice(0, 20))).toBe(false);
    }
  });

  it('is not HTML whose closing tags close nothing', () => {
    for (const text of [
      '<div><object></div></object>'.repeat(300),
      '<div><table><tr><td></div>'.repeat(300),
      Array.from({ length: 300 }, (_, i) => `<b id=${i}></i>x\n\n`).join(''),
      Array.from({ length: 300 }, (_, i) => `<font color=${i}>x</b>\n\n`).join(''),
    ]) {
      expect(formats(text), text.slice(0, 30)).toBe(false);
    }
  });
});

describe('a hostile text', () => {
  // Each of these took the parser seconds or minutes, or overflowed its stack. The bound is wide,
  // for a busy machine: the slowest takes about 0.2 s of its time.
  for (const size of [2500, 30_000, 100_000]) {
    it(`of ${size} characters is read, or left plain, in bounded time`, () => {
      let slowest = { ms: 0, what: '' };
      for (const [what, text] of Object.entries(hostileMarkdown(size))) {
        const startedAt = performance.now();
        expect(() => formats(text), what).not.toThrow();
        const ms = performance.now() - startedAt;
        if (ms > slowest.ms) slowest = { ms, what };
      }
      expect(slowest.ms, slowest.what).toBeLessThan(5000);
    });
  }

  it('is left plain when it nests deeply, which overflowed the stack', () => {
    for (const unit of ['- ', '> ', '>', '1. ', '+ ', '<div>', '<details>', '<span>', '<b>']) {
      expect(formats(`${unit.repeat(3000)}x`), unit).toBe(false);
    }
    expect(formats(`${'- '.repeat(1000)}x`)).toBe(false);
    expect(formats(`${'*a '.repeat(10_000)}x${'*'.repeat(10_000)}`)).toBe(false);
  });

  it('is checked in time in proportion to it', () => {
    for (const [what, text] of Object.entries(hostileMarkdown(1_000_000))) {
      const startedAt = performance.now();
      withinLimits(text);
      expect(performance.now() - startedAt, what).toBeLessThan(2000);
    }
  });

  it('is copied as it is drawn: plain', () => {
    const text = `${'- '.repeat(1000)}x`;
    expect(messageCopyText(text, false)).toBe(text);
    expect(messageCopyText(`${text}‮​`, false)).toBe(text);
  });
});
