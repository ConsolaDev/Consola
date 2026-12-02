import { describe, expect, it } from 'vitest';
import {
  changedLines,
  charactersOf,
  CHANGES_OPEN,
  groupGiven,
  isSkillFile,
  onlyLineEndsDiffer,
  openAtFirst,
  pathInGroup,
  shownAtFirst,
  skillFolder,
  spanEnd,
  TEXT_SHOWN_MAX,
} from './pluginGiven';

const file = (path: string, characters = 10) => ({ path, characters });
const skill = (name: string, path = `skills/${name}/SKILL.md`) => ({ name, path });

describe('groupGiven', () => {
  it('puts each file with its skill, its SKILL.md first, then the shared ones', () => {
    const groups = groupGiven(
      [skill('review'), skill('changelog')],
      [
        file('README.md', 5),
        file('scripts/run.sh', 7),
        file('skills/changelog/SKILL.md'),
        file('skills/review/SKILL.md', 100),
        file('skills/review/CHECKS.md', 50),
        file('skills/reviewer.md'),
      ],
    );
    expect(groups.map((group) => [group.skill?.name, group.files.map(({ path }) => path)])).toEqual(
      [
        ['review', ['skills/review/SKILL.md', 'skills/review/CHECKS.md']],
        ['changelog', ['skills/changelog/SKILL.md']],
        [undefined, ['README.md', 'scripts/run.sh', 'skills/reviewer.md']],
      ],
    );
    expect(groups.map(({ characters }) => characters)).toEqual([150, 10, 22]);
  });

  it('puts a file with the skill whose folder holds it most closely', () => {
    const groups = groupGiven(
      [skill('root', 'SKILL.md'), skill('inner', 'skills/inner/SKILL.md')],
      [file('SKILL.md'), file('skills/inner/SKILL.md'), file('skills/inner/a.md'), file('b.md')],
    );
    expect(groups.map((group) => [group.skill?.name, group.files.map(({ path }) => path)])).toEqual(
      [
        ['root', ['SKILL.md', 'b.md']],
        ['inner', ['skills/inner/SKILL.md', 'skills/inner/a.md']],
      ],
    );
  });

  it('lists every file once, whatever the skills say', () => {
    const files = ['a.md', 'skills/x/SKILL.md', 'skills/x/b.md', 'skills/x/y/SKILL.md'].map(
      (path) => file(path),
    );
    for (const skills of [
      [],
      [skill('x'), skill('again', 'skills/x/SKILL.md')],
      [skill('gone', 'skills/gone/SKILL.md')],
      [skill('x'), skill('y', 'skills/x/y/SKILL.md')],
    ]) {
      const listed = groupGiven(skills, files).flatMap((group) => group.files);
      expect(listed.map(({ path }) => path).sort()).toEqual(files.map(({ path }) => path).sort());
    }
  });

  it('adds up the text', () => {
    expect(charactersOf([file('a', 1), file('b', 2)])).toBe(3);
    expect(charactersOf([])).toBe(0);
  });
});

describe('a file’s path', () => {
  it('is said from its skill’s folder', () => {
    expect(skillFolder('skills/review/SKILL.md')).toBe('skills/review');
    expect(skillFolder('SKILL.md')).toBe('');
    expect(pathInGroup('skills/review/a/b.md', skill('review'))).toBe('a/b.md');
    expect(pathInGroup('a/b.md', skill('root', 'SKILL.md'))).toBe('a/b.md');
    expect(pathInGroup('scripts/run.sh', null)).toBe('scripts/run.sh');
    expect(pathInGroup('elsewhere.md', skill('review'))).toBe('elsewhere.md');
  });

  it('says whether it is a skill’s own file', () => {
    expect(isSkillFile('skills/review/SKILL.md')).toBe(true);
    expect(isSkillFile('SKILL.md')).toBe(true);
    expect(isSkillFile('MY-SKILL.md')).toBe(false);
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
