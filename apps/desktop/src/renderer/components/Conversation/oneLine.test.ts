import { describe, expect, it } from 'vitest';
import { oneLine } from './oneLine';

describe("a line of the host's folder question", () => {
  it('keeps plain text as it is', () => {
    expect(oneLine('/Users/sprocket/catalog-portal/.claude/settings.json')).toBe(
      '/Users/sprocket/catalog-portal/.claude/settings.json',
    );
  });

  it('writes out what could break the line or hide a name', () => {
    expect(oneLine('a\nb')).toBe(String.raw`a\u{a}b`);
    expect(oneLine('evil\u202Etxt.sh')).toBe(String.raw`evil\u{202e}txt.sh`);
    expect(oneLine('x\u2028y')).toBe(String.raw`x\u{2028}y`);
    expect(oneLine('zero\u200Dwidth')).toBe(String.raw`zero\u{200d}width`);
  });
});
