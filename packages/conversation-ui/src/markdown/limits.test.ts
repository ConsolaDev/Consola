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
    ] as const) {
      expect(formats(text), what).toBe(true);
    }
  });

  it('is code of any length and kind, in a fence', () => {
    for (const code of [
      'const a_b_c = (x: Map<string, Array<number>>) => x[0] | y | **z**;\n'.repeat(1500),
      `${'<div class="a"><b>'.repeat(40)}\n`.repeat(100),
      `${JSON.stringify(Object.fromEntries(Array.from({ length: 2000 }, (_, i) => [`snake_case_${i}`, [i]])), null, 2)}\n`,
      '> > > > > > > > > > > > > > > > > > > > > > > > > > > > > > > > > > > > > > > > > > > >\n',
      `${'*a '.repeat(10_000)}\n`,
    ]) {
      expect(formats(`Here:\n\n\`\`\`\n${code}\`\`\`\n\nAnd **more**.`), code.slice(0, 40)).toBe(
        true,
      );
    }
  });

  it('is not what only looks like code in a fence', () => {
    const marks = '*a '.repeat(3000);
    for (const text of [
      // HTML holds the fence's marks as text, and a blank line ends it.
      `<div>\n\`\`\`\n\n${marks}`,
      `<!-- a\n\n\`\`\`\n-->\n\n${marks}`,
      // The list ends, and the fence in it.
      `- a\n\n  \`\`\`\n\nwords ${marks}`,
      // No fence at all: a backtick after its marks, or too far in.
      `\`\`\`a\`b\n${marks}`,
      `words\n    \`\`\`\n${marks}`,
      // A fence that closed.
      `\`\`\`\ncode\n\`\`\`\n${marks}`,
      `~~~\n\`\`\`\n~~~~\n${marks}`,
    ]) {
      expect(withinLimits(text), text.slice(0, 20)).toBe(false);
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
