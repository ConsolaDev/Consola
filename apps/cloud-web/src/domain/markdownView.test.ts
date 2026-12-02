import { describe, expect, it } from 'vitest';
import {
  isMarksOnly,
  isMarkdownPath,
  linkTarget,
  listContinuation,
  listLineOf,
  listMarkerAt,
  markdownViewSaid,
  otherView,
  toggledTaskBox,
} from './markdownView';

describe('the Markdown views', () => {
  it('gives a Markdown file the two views, by its name', () => {
    expect(isMarkdownPath('agents/review/agent.md')).toBe(true);
    expect(isMarkdownPath('skills/release/SKILL.MD')).toBe(true);
    expect(isMarkdownPath('factory.yml')).toBe(false);
    expect(isMarkdownPath('agents/md')).toBe(false);
  });

  it('turns to the other view, and says which', () => {
    expect(otherView('rendered')).toBe('source');
    expect(otherView('source')).toBe('rendered');
    expect(markdownViewSaid('rendered')).toBe('Markdown shown rendered');
    expect(markdownViewSaid('source')).toBe('Markdown shown as source');
  });
});

describe('a list item’s line', () => {
  it('reads a bullet, its indent and where its text starts', () => {
    expect(listLineOf('- one')).toEqual({
      indent: '',
      markerStart: 0,
      contentStart: 2,
      box: null,
      next: '- ',
      empty: false,
    });
    expect(listLineOf('  * two')).toMatchObject({ indent: '  ', markerStart: 2, contentStart: 4 });
    expect(listLineOf('+   three')).toMatchObject({ contentStart: 4, next: '+   ' });
  });

  it('numbers the next item of an ordered list, keeping its delimiter', () => {
    expect(listLineOf('1. first')).toMatchObject({ contentStart: 3, next: '2. ' });
    expect(listLineOf('9) ninth')).toMatchObject({ next: '10) ' });
  });

  it('reads a task’s box, and gives the next item an empty one', () => {
    expect(listLineOf('- [ ] open')).toMatchObject({
      contentStart: 6,
      box: { from: 2, to: 5, checked: false },
      next: '- [ ] ',
    });
    expect(listLineOf('- [x] done')?.box).toEqual({ from: 2, to: 5, checked: true });
    expect(listLineOf('- [X]')).toMatchObject({ box: { checked: true }, empty: true });
  });

  it('takes a lone marker as an empty item', () => {
    expect(listLineOf('-')).toMatchObject({ contentStart: 1, next: '- ', empty: true });
    expect(listLineOf('- ')).toMatchObject({ empty: true });
  });

  it('turns a tab after the marker into a space for the next item', () => {
    expect(listLineOf('-\tone')?.next).toBe('- ');
  });

  it('reads no item where the marker runs into text', () => {
    expect(listLineOf('**bold**')).toBeNull();
    expect(listLineOf('---')).toBeNull();
    expect(listLineOf('-one')).toBeNull();
    expect(listLineOf('plain text')).toBeNull();
    expect(listLineOf('')).toBeNull();
  });
});

describe('Enter on a list item', () => {
  it('starts the next item, with the indent and the text after the caret', () => {
    expect(listContinuation('- one', 5)).toEqual({ kind: 'continue', insert: '\n- ' });
    expect(listContinuation('  1. one', 8)).toEqual({ kind: 'continue', insert: '\n  2. ' });
    expect(listContinuation('- [x] done', 10)).toEqual({ kind: 'continue', insert: '\n- [ ] ' });
    // Mid-text: what follows the caret moves into the new item with the editor's own insert.
    expect(listContinuation('- one two', 5)).toEqual({ kind: 'continue', insert: '\n- ' });
  });

  it('ends the list on an empty item', () => {
    expect(listContinuation('- ', 2)).toEqual({ kind: 'end' });
    expect(listContinuation('  - [ ] ', 8)).toEqual({ kind: 'end' });
  });

  it('stays Enter inside the marker, and on any other line', () => {
    expect(listContinuation('- one', 1)).toBeNull();
    expect(listContinuation('just text', 9)).toBeNull();
  });
});

describe('Backspace at a list item’s start', () => {
  it('takes the marker, its spaces and a task’s box as one', () => {
    expect(listMarkerAt('- one', 2)).toEqual({ from: 0, to: 2 });
    expect(listMarkerAt('  - [ ] task', 8)).toEqual({ from: 2, to: 8 });
    expect(listMarkerAt('-', 1)).toEqual({ from: 0, to: 1 });
  });

  it('takes nothing anywhere else', () => {
    expect(listMarkerAt('- one', 3)).toBeNull();
    expect(listMarkerAt('- one', 1)).toBeNull();
    expect(listMarkerAt('text', 0)).toBeNull();
  });
});

describe('a task’s box', () => {
  it('ticks and clears', () => {
    expect(toggledTaskBox('[ ]')).toBe('[x]');
    expect(toggledTaskBox('[x]')).toBe('[ ]');
    expect(toggledTaskBox('[X]')).toBe('[ ]');
    expect(toggledTaskBox('[-]')).toBeNull();
  });
});

describe('where a link may lead', () => {
  it('leads only to an address written out in full', () => {
    expect(linkTarget(' https://consola.dev/docs ')).toBe('https://consola.dev/docs');
    expect(linkTarget('http://localhost:5175/#/runs')).toBe('http://localhost:5175/#/runs');
  });

  it('leads nowhere from anything else', () => {
    expect(linkTarget('javascript:alert(1)')).toBeNull();
    expect(linkTarget('/agents/review')).toBeNull();
    expect(linkTarget('#procedure')).toBeNull();
    expect(linkTarget('mailto:someone@example.com')).toBeNull();
    expect(linkTarget('https://example.com/a b')).toBeNull();
  });
});

describe('isMarksOnly', () => {
  it('is only marks and plain space', () => {
    for (const text of [
      '',
      '# ',
      '**',
      '~~',
      '```',
      '~~~  ',
      '> ',
      '- ',
      '  10. ',
      '2)',
      '[x]',
      '[ ]',
      '---',
      '* * *',
      '\\',
    ]) {
      expect(isMarksOnly(text), JSON.stringify(text)).toBe(true);
    }
  });

  it('is nothing that says something, seen or not', () => {
    for (const text of [
      '```js',
      '](https://docs.sprocket.example)',
      '![',
      'x',
      '1',
      '[y]',
      '<!--',
      '\u{FEFF}',
      '\u{A0}',
      '--\u{200B}-',
      '**\n**',
      '12345678901. ',
    ]) {
      expect(isMarksOnly(text), JSON.stringify(text)).toBe(false);
    }
  });
});
