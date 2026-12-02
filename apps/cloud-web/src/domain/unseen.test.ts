import { describe, expect, it } from 'vitest';
import {
  holdsDeceiving,
  oneLineOf,
  UNSEEN_SPECIAL_CHARS,
  writeOutUnseen,
  writtenOut,
} from './unseen';

const at = (code: number) => String.fromCodePoint(code);

describe('characters a person cannot see', () => {
  it('are written out by their code point, never dropped', () => {
    expect(writtenOut(at(0x20_0b))).toBe('[U+200B]');
    expect(writtenOut(at(0xe_00_41))).toBe('[U+E0041]');
    expect(writeOutUnseen(`a${at(0x20_0d)}b${at(0xfe_0f)}c${at(0xe_01_00)}d`)).toBe(
      'a[U+200D]b[U+FE0F]c[U+E0100]d',
    );
    // The Hangul fillers, which draw as nothing in most fonts.
    expect(writeOutUnseen(`${at(0x11_5f)}${at(0x11_60)}${at(0x31_64)}`)).toBe(
      '[U+115F][U+1160][U+3164]',
    );
    // Controls too, and plain text stays as it is.
    expect(writeOutUnseen(`ok${at(0x1b)}[31m`)).toBe('ok[U+001B][31m');
    expect(writeOutUnseen('Review kit, ünïcode ✓ 🧩')).toBe('Review kit, ünïcode ✓ 🧩');
  });

  it('are what a reader draws as marks: the format characters, the selectors, the fillers', () => {
    const drawn = (code: number) => new RegExp(UNSEEN_SPECIAL_CHARS.source, 'u').test(at(code));
    for (const code of [
      0x20_0b, 0x20_2e, 0x20_66, 0xe_00_41, 0xfe_0f, 0xe_01_00, 0x11_5f, 0x11_60, 0x31_64,
    ]) {
      expect(drawn(code)).toBe(true);
    }
    expect(drawn(0x41)).toBe(false);
    expect(drawn(0x1_f9_e9)).toBe(false);
  });

  it('that make a text read other than it is: tag characters and bidirectional controls', () => {
    expect(holdsDeceiving(`run this${at(0xe_00_72)}${at(0xe_00_6d)}`)).toBe(true);
    expect(holdsDeceiving(`file${at(0x20_2e)}txt.exe`)).toBe(true);
    expect(holdsDeceiving(`a${at(0x20_67)}b${at(0x20_69)}`)).toBe(true);
    expect(holdsDeceiving(`a${at(0x20_0f)}b`)).toBe(true);
    // A zero-width space hides, but reorders nothing: the reader draws it, with no warning.
    expect(holdsDeceiving(`a${at(0x20_0b)}b`)).toBe(false);
    expect(holdsDeceiving('plain text')).toBe(false);
  });
});

describe('oneLineOf', () => {
  it('folds every kind of space and line break into one space, and trims the ends', () => {
    expect(oneLineOf(` a \t\n b${at(0x20_28)}c${at(0x30_00)}d `, 100)).toBe('a b c d');
  });

  it('cuts by character before writing out, so a mark is never cut in half', () => {
    expect(oneLineOf(`abc${at(0x20_0b)}def`, 5)).toBe('abc[U+200B]…');
    expect(oneLineOf('ab cdef', 4)).toBe('ab…');
  });
});
