import { describe, expect, it } from 'vitest';
import { matchedParts } from './highlight';

const marked = (text: string, query: string) =>
  matchedParts(text, query)
    .map(({ text: part, matched }) => (matched ? `[${part}]` : part))
    .join('');

describe('matchedParts', () => {
  it('marks every place each word is, in any case', () => {
    expect(marked('Atlassian', 'at')).toBe('[At]lassian');
    expect(marked('Review and preview', 'VIEW re')).toBe('[Review] and p[review]');
    expect(marked('Notion', 'x')).toBe('Notion');
  });

  it('joins words that touch or overlap', () => {
    expect(marked('notion', 'not oti')).toBe('[noti]on');
  });

  it('keeps the text whole', () => {
    for (const query of ['', ' ', 'a', 'a a', '.*', '(', '\\']) {
      const text = String.raw`a.b (c) \ İstanbul a`;
      expect(
        matchedParts(text, query)
          .map((part) => part.text)
          .join(''),
      ).toBe(text);
    }
    expect(matchedParts('', 'a')).toEqual([{ text: '', matched: false }]);
  });

  it('reads a query as letters, never as a pattern', () => {
    expect(marked('a.b', '.')).toBe('a[.]b');
    expect(marked('aab', 'a*')).toBe('aab');
  });

  it('marks nothing in a text whose letters change length in lower case', () => {
    expect(marked('İstanbul', 'stan')).toBe('İstanbul');
  });
});
