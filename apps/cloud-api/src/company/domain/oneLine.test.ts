import { describe, expect, it } from 'vitest';
import { cutTo, firstLineOf, oneLineOf } from './oneLine.js';

describe('cutTo', () => {
  it('keeps a line that fits, and ends one cut with an ellipsis, by code point', () => {
    expect(cutTo('abcde', 5)).toBe('abcde');
    expect(cutTo('abcdefgh', 5)).toBe('abcd…');
    expect(cutTo('🙂🙂🙂🙂🙂🙂', 3)).toBe('🙂🙂…');
    // What the cut leaves at its end is no space before the ellipsis.
    expect(cutTo('abc  defgh', 6)).toBe('abc…');
  });
});

describe('oneLineOf', () => {
  it('puts the text on one line, trimmed, then cuts it', () => {
    expect(oneLineOf('  review · sprocket/catalog-portal#7\nPrices\t ', 200)).toBe(
      'review · sprocket/catalog-portal#7 Prices',
    );
    expect(oneLineOf('a\nb\nc\nd', 4)).toBe('a b…');
  });
});

describe('firstLineOf', () => {
  it('is the first line that says something, cut', () => {
    expect(firstLineOf('\n \t\n  Price the\tcatalog  \r\nin euros', 200)).toBe('Price the catalog');
    expect(firstLineOf('One Two', 200)).toBe('One');
    expect(firstLineOf('   \n\n', 200)).toBe('');
  });
});
