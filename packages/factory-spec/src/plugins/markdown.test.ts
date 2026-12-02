import { describe, expect, it } from 'vitest';
import { FRONTMATTER_CHARS_MAX } from './limits';
import { describedBy, isPersonOnly, readMarkdown } from './markdown';

const PERSON_ONLY = 'disable-model-invocation';
const file = (frontmatter: string, body = 'Review.') =>
  readMarkdown(`---\n${frontmatter}\n---\n${body}`);

describe('readMarkdown', () => {
  it('reads any key, as Claude Code does', () => {
    expect(file('name: review\nallowed-tools: [Read]\nhooks: {Stop: []}')).toEqual({
      data: { name: 'review', 'allowed-tools': ['Read'], hooks: { Stop: [] } },
      body: 'Review.',
    });
  });

  it.each([
    ['﻿---\nname: a\n---\nBody'],
    ['---\r\nname: a\r\n---\r\nBody'],
    ['---  \nname: a\n--- \t\nBody'],
  ])('takes a fence as a person writes it: %j', (text) => {
    expect(readMarkdown(text)).toEqual({ data: { name: 'a' }, body: 'Body' });
  });

  it('has no keys without frontmatter, or with an empty one', () => {
    expect(readMarkdown('Review.')).toEqual({ data: {}, body: 'Review.' });
    expect(readMarkdown('')).toEqual({ data: {}, body: '' });
    expect(file('# nothing')).toEqual({ data: {}, body: 'Review.' });
  });

  it.each([
    ['---\nname: a\nReview.', 'Its frontmatter never ends (a line of `---`).'],
    ['\n---\nname: a\n---\n', 'Its frontmatter is not on its first line.'],
    ['  ---\nname: a\n---\n', 'Its frontmatter is not on its first line.'],
    ['---\nname: a\nname: b\n---\n', 'Its frontmatter writes one key twice.'],
    [
      '---\n- a\n---\n',
      'Its frontmatter is not YAML Consola can read (line 2), so it was read line by line.',
    ],
    [
      '---\nname: a\ndescription: Use when: asked\n---\n',
      'Its frontmatter is not YAML Consola can read (line 3), so it was read line by line.',
    ],
    [`---\n${'['.repeat(5000)}\n---\n`, 'Its frontmatter is not YAML Consola can read'],
    [
      `---\nname: ${'a'.repeat(FRONTMATTER_CHARS_MAX)}\n---\n`,
      'Its frontmatter is not YAML Consola can read, so it was read line by line.',
    ],
    [
      '---\na: &a [1]\nb: [*a,*a,*a,*a,*a,*a,*a,*a,*a,*a,*a,*a,*a,*a,*a,*a,*a,*a,*a,*a,*a,*a,*a,*a,*a,*a,*a,*a,*a,*a,*a,*a,*a,*a,*a,*a,*a,*a,*a,*a,*a,*a,*a,*a,*a,*a,*a,*a,*a,*a,*a,*a,*a,*a,*a,*a,*a,*a,*a,*a,*a,*a,*a,*a,*a,*a,*a,*a,*a,*a,*a,*a,*a,*a,*a,*a,*a,*a,*a,*a,*a,*a,*a,*a,*a,*a,*a,*a,*a,*a,*a,*a,*a,*a,*a,*a,*a,*a,*a,*a,*a,*a,*a]\n---\n',
      'Its frontmatter is not YAML Consola can read',
    ],
  ])('says when it was not read as written (%#)', (text, problem) => {
    expect(readMarkdown(text).problem).toContain(problem);
  });

  it('reads line by line what is not YAML', () => {
    expect(
      file(
        'name: "review"  # its name\ndescription: Use when: asked # not this\n  and more\nlong: >-\n  one\n  two\nempty:\n  # x\nconstructor: a\n__proto__: b\nquote: \'it\' # x',
      ).data,
    ).toEqual({
      name: 'review',
      description: 'Use when: asked and more',
      long: 'one two',
      empty: '# x',
      constructor: 'a',
      quote: 'it',
    });
  });

  it('takes a key written twice, line by line too, for one that says nothing', () => {
    expect(file('a: 1\nb: x: y\na: 2').data).toEqual({ a: null, b: 'x: y' });
  });

  it('stops reading YAML once its plugin has had enough', () => {
    const budget = { left: 12 };
    expect(readMarkdown('---\nname: a\n---\n', budget).problem).toBeUndefined();
    expect(readMarkdown('---\nname: b\n---\n', budget)).toMatchObject({
      data: { name: 'b' },
      problem: 'Its frontmatter is not YAML Consola can read, so it was read line by line.',
    });
  });
});

describe('describedBy', () => {
  it('is its description, or the first line of its text', () => {
    expect(describedBy(file('description: |\n  Reviews a\n  pull request.'))).toBe(
      'Reviews a pull request.',
    );
    expect(describedBy(file('name: a', '\n\n## Review a pull request\n\nMore.'))).toBe(
      'Review a pull request',
    );
    expect(describedBy(file('description: ""', ''))).toBe('');
    expect(describedBy(file('description: [a]', 'Text'))).toBe('Text');
  });
});

describe('isPersonOnly', () => {
  it.each(['true', 'True', 'yes', 'YES', 'on', 'y', '1', '"true"', 'maybe', '[x]', '{a: b}'])(
    'is a yes for %s',
    (value) => {
      expect(isPersonOnly(file(`${PERSON_ONLY}: ${value}`))).toBe(true);
    },
  );

  it.each(['false', 'False', 'no', 'off', 'n', '0', '"false"'])('is a no for %s', (value) => {
    expect(isPersonOnly(file(`${PERSON_ONLY}: ${value}`))).toBe(false);
  });

  it('is a no when a file read as written does not say', () => {
    expect(isPersonOnly(file('name: a'))).toBe(false);
    expect(isPersonOnly(file(`${PERSON_ONLY}:`))).toBe(false);
    expect(isPersonOnly(readMarkdown('Review.'))).toBe(false);
  });

  it.each([
    ['never closed', '---\nname: a\nReview.'],
    ['not on the first line', `\n---\n${PERSON_ONLY}: false\n---\n`],
    ['malformed', '---\ndescription: Use when: asked\n---\n'],
    [
      'malformed, and says yes',
      `---\ndescription: Use when: asked\n${PERSON_ONLY}: yes # ask\n---\n`,
    ],
    [
      'past the cap',
      `---\nname: ${'a'.repeat(FRONTMATTER_CHARS_MAX)}\n${PERSON_ONLY}: false\n---\n`,
    ],
    ['says both', `---\n${PERSON_ONLY}: true\n${PERSON_ONLY}: false\n---\n`],
    [
      'malformed, and says both',
      `---\na: b: c\n${PERSON_ONLY}: true\n${PERSON_ONLY}: false\n---\n`,
    ],
    [
      'malformed, and says it over two lines',
      `---\na: b: c\n${PERSON_ONLY}: false\n  maybe\n---\n`,
    ],
  ])('is a yes when it cannot be read: %s', (_why, text) => {
    expect(isPersonOnly(readMarkdown(text))).toBe(true);
  });

  it.each([
    `${PERSON_ONLY}: false`,
    `${PERSON_ONLY}: no # anyone`,
    `${PERSON_ONLY}: "false" # anyone`,
  ])('is a no when a malformed file clearly says so: %s', (line) => {
    expect(isPersonOnly(file(`description: Use when: asked\n${line}`))).toBe(false);
  });
});
