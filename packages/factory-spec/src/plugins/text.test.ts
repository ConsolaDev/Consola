import { describe, expect, it } from 'vitest';
import { PROBLEMS_MAX, VALUE_CHARS_MAX } from './limits';
import {
  cut,
  labelOf,
  lineOf,
  oneLine,
  plainValue,
  Problems,
  quoted,
  readJson,
  visibleText,
  wellFormed,
  wholeLine,
} from './text';

describe('texts', () => {
  it('keeps no NUL and no half of a character', () => {
    expect(wellFormed('a\0b\uD83D\uDE42\uD83D\uDE42\uD83D c\uDE42')).toBe('ab🙂🙂\uFFFD c\uFFFD');
  });

  it('cuts without halving a character', () => {
    expect(cut('abc', 3)).toBe('abc');
    expect(cut('abcd', 3)).toBe('ab…');
    expect(cut('a🙂bc', 3)).toBe('a…');
  });

  it('keeps one visible line', () => {
    expect(oneLine(' a\u202Eb\r\n\tc\u200B \u0007d\u{E0041} ')).toBe('ab c d');
    expect(lineOf('  ')).toBeUndefined();
    expect(lineOf(1.5)).toBe('1.5');
    expect(lineOf(true)).toBe('true');
    expect(lineOf({})).toBeUndefined();
  });

  it('keeps visible lines', () => {
    expect(visibleText('\u202Ea\r\nb\rc\n', 100)).toBe('a\nb\nc');
    expect(visibleText('abcdef', 3)).toBe('abc');
  });

  it('keeps a whole value or none', () => {
    expect(wholeLine('x'.repeat(VALUE_CHARS_MAX))).toHaveLength(VALUE_CHARS_MAX);
    expect(wholeLine('x'.repeat(VALUE_CHARS_MAX + 1))).toBeUndefined();
    expect(wholeLine(7)).toBeUndefined();
  });

  it('quotes without a credential', () => {
    expect(quoted('a`b')).toBe("`a'b`");
    expect(quoted(null)).toBe('`object`');
    expect(quoted('x'.repeat(100))).toBe(`\`${'x'.repeat(79)}…\``);
    expect(quoted(`${'x '.repeat(30)}ghp_a1B2c3D4e5F6g7H8i9J0a1B2c3`)).not.toContain('ghp_');
  });

  it('names a component', () => {
    expect(labelOf(' My\nserver ')).toBe('My server');
    expect(labelOf('x'.repeat(101))).toBeUndefined();
    expect(labelOf(7)).toBeUndefined();
    expect(labelOf('hasOwnProperty')).toBeUndefined();
    expect(labelOf('has\u200BOwnProperty')).toBeUndefined();
  });
});

describe('JSON', () => {
  it('never quotes what it could not read', () => {
    const read = readJson('{"token": hunter2}');
    expect(JSON.stringify(read)).not.toContain('hunter2');
  });

  it('copies, so nothing is shared', () => {
    const given = { a: [{ b: 1 }] };
    const copy = plainValue(given);
    expect(copy).toEqual(given);
    expect(copy).not.toBe(given);
  });
});

describe('Problems', () => {
  it('says each once', () => {
    const problems = new Problems();
    problems.add('a', 'x');
    problems.add('a', 'x');
    problems.add('b', 'x');
    expect(problems.list()).toEqual([
      { path: 'a', message: 'x' },
      { path: 'b', message: 'x' },
    ]);
  });

  it('counts those past its cap', () => {
    const problems = new Problems();
    for (let i = 0; i < PROBLEMS_MAX + 7; i++) problems.add('a', `x${i}`);
    expect(problems.list()).toHaveLength(PROBLEMS_MAX + 1);
    expect(problems.list()[PROBLEMS_MAX]).toEqual({
      path: '',
      message: 'There are 7 more problems.',
    });
  });
});
