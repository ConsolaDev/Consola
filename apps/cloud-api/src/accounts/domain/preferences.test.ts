import { describe, expect, it } from 'vitest';
import { checkTheme, DEFAULT_PREFERENCES, isTheme, THEMES } from './preferences.js';

describe('a theme', () => {
  it('is one of the desktop app’s three, and an account that chose none follows the computer', () => {
    expect(THEMES).toEqual(['system', 'light', 'dark']);
    expect(DEFAULT_PREFERENCES).toEqual({ theme: 'system' });
  });

  it('takes each of the three', () => {
    for (const theme of THEMES) {
      expect(isTheme(theme)).toBe(true);
      expect(checkTheme(theme)).toEqual({ ok: true, theme });
    }
  });

  it('refuses anything else, a near miss included', () => {
    for (const value of ['', 'Dark', 'auto', 'sepia', ' light', null, undefined, 7, {}]) {
      expect(isTheme(value)).toBe(false);
      expect(checkTheme(value)).toEqual({ ok: false, problem: 'theme_unknown' });
    }
  });
});
