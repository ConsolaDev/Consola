import { describe, expect, it } from 'vitest';
import {
  changedLines,
  charactersOf,
  CHANGES_OPEN,
  fileChanges,
  givenFiles,
  givenGroups,
  onlyLineEndsDiffer,
  openAtFirst,
  shownAtFirst,
  spanEnd,
  TEXT_SHOWN_MAX,
} from './pluginGiven';

const file = (path: string, characters = 10) => ({ path, characters });

describe('givenGroups', () => {
  const given = {
    skills: [
      {
        name: 'kit:review',
        path: 'skills/review/SKILL.md',
        files: [file('skills/review/CHECKS.md', 50), file('skills/review/SKILL.md', 100)],
      },
      {
        name: 'kit:changelog',
        path: 'skills/changelog/SKILL.md',
        files: [file('skills/changelog/SKILL.md')],
      },
    ],
    shared: [file('scripts/run.sh', 7), file('README.md', 5)],
  };

  it('lists each skill’s files, its SKILL.md first, then the shared ones', () => {
    expect(
      givenGroups(given).map((group) => [
        group.skill?.name ?? null,
        group.files.map(({ path }) => path),
        group.characters,
      ]),
    ).toEqual([
      ['kit:review', ['skills/review/SKILL.md', 'skills/review/CHECKS.md'], 150],
      ['kit:changelog', ['skills/changelog/SKILL.md'], 10],
      [null, ['README.md', 'scripts/run.sh'], 12],
    ]);
  });

  it('leaves no file out', () => {
    const listed = givenGroups(given).flatMap((group) => group.files);
    expect(new Set(listed)).toEqual(new Set(givenFiles(given)));
    expect(listed).toHaveLength(5);
    expect(charactersOf(listed)).toBe(172);
  });

  it('has no group for shared files when there are none', () => {
    expect(givenGroups({ skills: [], shared: [] })).toEqual([]);
  });
});

describe('fileChanges', () => {
  const given = { skills: [], shared: [file('a.md', 2), file('b.md', 3)] };

  it('pairs each changed file with what it was, and finds the added ones', () => {
    expect(
      fileChanges(
        {
          added: ['a.md'],
          removed: [file('gone.md')],
          changed: [{ path: 'b.md', was: file('b.md', 1) }],
        },
        given,
      ),
    ).toEqual({
      changed: [{ path: 'b.md', before: file('b.md', 1), after: file('b.md', 3) }],
      added: [file('a.md', 2)],
      removed: [file('gone.md')],
    });
  });

  it('is nothing to go by when a file it names is not among what agents get', () => {
    const none = { added: [], removed: [], changed: [] };
    expect(fileChanges({ ...none, added: ['x.md'] }, given)).toBe(null);
    expect(fileChanges({ ...none, changed: [{ path: 'x.md', was: file('x.md') }] }, given)).toBe(
      null,
    );
    expect(fileChanges(none, given)).toEqual({ changed: [], added: [], removed: [] });
  });
});

describe('openAtFirst', () => {
  it('opens the first few, as long as they hold little', () => {
    expect(openAtFirst([])).toBe(0);
    expect(openAtFirst([10, 10])).toBe(2);
    expect(openAtFirst(Array.from({ length: 9 }, () => 10))).toBe(CHANGES_OPEN.files);
    expect(openAtFirst([20_000, 3_000, 2_000])).toBe(2);
  });

  it('always opens the first', () => {
    expect(openAtFirst([1_000_000, 1])).toBe(1);
  });
});

describe('shownAtFirst', () => {
  it('is all of a short text, and of one barely over', () => {
    expect(shownAtFirst('short')).toBe('short');
    const barely = 'x'.repeat(TEXT_SHOWN_MAX + 100);
    expect(shownAtFirst(barely)).toBe(barely);
  });

  it('is cut at the end of a line when one is near', () => {
    const text = `${'x'.repeat(TEXT_SHOWN_MAX + 10)}\n${'y'.repeat(TEXT_SHOWN_MAX)}`;
    expect(shownAtFirst(text)).toBe('x'.repeat(TEXT_SHOWN_MAX + 10));
  });

  it('never cuts through a character', () => {
    const text = `${'x'.repeat(TEXT_SHOWN_MAX - 1)}${'😀'.repeat(TEXT_SHOWN_MAX)}`;
    expect(shownAtFirst(text)).toBe('x'.repeat(TEXT_SHOWN_MAX - 1));
  });

  it('never cuts before what must be seen', () => {
    const text = `${'x\n'.repeat(TEXT_SHOWN_MAX)}changed\n${'y\n'.repeat(TEXT_SHOWN_MAX)}`;
    const shown = shownAtFirst(text, text.indexOf('changed') + 'changed'.length);
    expect(shown.endsWith('changed')).toBe(true);
  });
});

describe('changedLines', () => {
  it('is the lines from the first that differs to the last', () => {
    expect(changedLines('a\nb\nc\nd', 'a\nB\nC\nd')).toEqual({
      before: { from: 2, to: 3 },
      after: { from: 2, to: 3 },
    });
  });

  it('is empty in the text that lacks the lines', () => {
    expect(changedLines('a\nc', 'a\nb\nc')).toEqual({
      before: { from: 2, to: 1 },
      after: { from: 2, to: 2 },
    });
    expect(changedLines('a\nb\nc', 'a\nc').after).toEqual({ from: 2, to: 1 });
  });

  it('is nothing when nothing differs', () => {
    expect(changedLines('a\nb', 'a\nb')).toEqual({
      before: { from: 3, to: 2 },
      after: { from: 3, to: 2 },
    });
  });

  it('counts lines as the reader does, and sees a change of line ends alone', () => {
    expect(changedLines('a\rb\r\nc', 'a\rb\r\nd').after).toEqual({ from: 3, to: 3 });
    expect(changedLines('a\r\nb', 'a\nb').after).toEqual({ from: 1, to: 1 });
    expect(onlyLineEndsDiffer('a\r\nb\rc', 'a\nb\nc')).toBe(true);
    expect(onlyLineEndsDiffer('a\nb', 'a\nb')).toBe(false);
    expect(onlyLineEndsDiffer('a\nb', 'a\n\nb')).toBe(false);
  });

  it('does not call a line changed for being the last no more', () => {
    expect(changedLines('a', 'a\nb').after).toEqual({ from: 2, to: 2 });
    expect(changedLines('a', 'a\n').after).toEqual({ from: 2, to: 2 });
  });

  it('counts a line once when both ends repeat it', () => {
    expect(changedLines('a\na', 'a\na\na')).toEqual({
      before: { from: 3, to: 2 },
      after: { from: 3, to: 3 },
    });
  });

  it('holds every line that differs, whatever the texts', () => {
    const texts = [
      '',
      'a',
      'a\n',
      'a\nb',
      'b\na',
      'a\nb\na',
      'a\nb\r\nc',
      'a\r',
      '\n\n',
      'c\nb\na\n',
    ];
    for (const before of texts) {
      for (const after of texts) {
        const spans = changedLines(before, after);
        const bare = (lines: string[]) => lines.map((line) => line.replace(/[\r\n]+$/, ''));
        const outside = (text: string, span: { from: number; to: number }) => {
          const lines = text.split(/(?<=\n|\r(?!\n))/);
          if (/[\r\n]$/.test(text)) lines.push('');
          return [bare(lines.slice(0, span.from - 1)), bare(lines.slice(span.to))];
        };
        expect(outside(before, spans.before)).toEqual(outside(after, spans.after));
      }
    }
  });
});

describe('spanEnd', () => {
  it('is where the span’s last line ends', () => {
    expect(spanEnd('a\nbb\nc', { from: 2, to: 2 })).toBe(5);
    expect(spanEnd('a\nbb\nc', { from: 3, to: 3 })).toBe(6);
    expect(spanEnd('a\nbb', { from: 1, to: 0 })).toBe(0);
  });
});
