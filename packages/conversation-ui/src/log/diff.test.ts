import { describe, expect, it } from 'vite-plus/test';

import {
  cutDiff,
  diffLines,
  MAX_DIFF_CHARS,
  MAX_DIFF_LINES,
  MAX_LINE_CHARS,
  replacementLines,
} from './diff.ts';

const read = (lines: ReadonlyArray<{ kind: string; text: string }>) =>
  lines.map(({ kind, text }) => `${kind}: ${text}`);

describe('diffLines', () => {
  it('reads a diff, without the lines that only name its file', () => {
    const text = [
      'diff --git a/src/a.ts b/src/a.ts',
      'index 123abc..456def 100644',
      '--- a/src/a.ts',
      '+++ b/src/a.ts',
      '@@ -1,3 +1,3 @@',
      ' const a = 1;',
      '-const b = 2;',
      '+const b = 3;',
      '--- not a header',
      String.raw`\ No newline at end of file`,
      '',
    ].join('\n');
    expect(read(diffLines(text))).toEqual([
      'hunk: a/src/a.ts b/src/a.ts',
      'hunk: @@ -1,3 +1,3 @@',
      'context: const a = 1;',
      'remove: const b = 2;',
      'add: const b = 3;',
      'remove: -- not a header',
      String.raw`hunk: \ No newline at end of file`,
    ]);
  });

  it('draws what is no diff as it is', () => {
    expect(read(diffLines('The file was not found.'))).toEqual(['plain: The file was not found.']);
    expect(read(diffLines('+added\n-gone'))).toEqual(['add: added', 'remove: gone']);
  });
});

describe('replacementLines', () => {
  it('keeps three lines of what the two texts share on either side', () => {
    expect(
      read(replacementLines('1\n2\n3\n4\nold\n5\n6\n7\n8', '1\n2\n3\n4\nnew\n5\n6\n7\n8')),
    ).toEqual([
      'context: 2',
      'context: 3',
      'context: 4',
      'remove: old',
      'add: new',
      'context: 5',
      'context: 6',
      'context: 7',
    ]);
  });

  it('is all added for a new text, and all removed for one that went', () => {
    expect(read(replacementLines('', 'a\nb'))).toEqual(['add: a', 'add: b']);
    expect(read(replacementLines('a', ''))).toEqual(['remove: a']);
    expect(read(replacementLines('a\na', 'a'))).toEqual(['context: a', 'remove: a']);
  });
});

describe('cutDiff', () => {
  const add = (text: string) => ({ kind: 'add', text }) as const;

  it('draws a change whole where it fits', () => {
    const lines = [add('one'), add('two')];
    expect(cutDiff(lines)).toEqual({ lines, missing: 0, shortened: 0 });
  });

  it('draws no more than so many lines', () => {
    const { lines, missing, shortened } = cutDiff(
      Array.from({ length: MAX_DIFF_LINES + 7 }, () => add('x')),
    );
    expect([lines.length, missing, shortened]).toEqual([MAX_DIFF_LINES, 7, 0]);
  });

  it('draws no more than so many characters, of a line and of all of them', () => {
    const one = cutDiff([add('x'.repeat(5_000_000)), add('y')]);
    expect(one.lines.map(({ text }) => text.length)).toEqual([MAX_LINE_CHARS, 1]);
    expect([one.missing, one.shortened]).toEqual([0, 1]);
    const all = cutDiff(Array.from({ length: 3000 }, () => add('x'.repeat(MAX_LINE_CHARS))));
    expect(all.lines).toHaveLength(MAX_DIFF_CHARS / MAX_LINE_CHARS);
    expect(all.missing).toBe(3000 - all.lines.length);
    // A character is never cut in two.
    const emoji = cutDiff([add(`${'x'.repeat(MAX_LINE_CHARS - 1)}😀`)]);
    expect(emoji.lines[0]?.text).toBe('x'.repeat(MAX_LINE_CHARS - 1));
  });
});
