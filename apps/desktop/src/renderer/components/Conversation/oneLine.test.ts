import { describe, expect, it } from 'vitest';
import { oneLine } from './oneLine';

describe("a line of the host's folder question", () => {
  it('keeps plain text as it is', () => {
    expect(oneLine('/Users/sprocket/catalog-portal/.claude/settings.json')).toBe(
      '/Users/sprocket/catalog-portal/.claude/settings.json',
    );
  });

  it('writes out what could break the line or hide a name', () => {
    expect(oneLine('a\nb')).toBe('a\\u{a}b');
    expect(oneLine(`evil${String.fromCodePoint(0x202e)}txt.sh`)).toBe('evil\\u{202e}txt.sh');
    expect(oneLine(`x${String.fromCodePoint(0x2028)}y`)).toBe('x\\u{2028}y');
    expect(oneLine(`zero${String.fromCodePoint(0x200d)}width`)).toBe('zero\\u{200d}width');
  });
});
