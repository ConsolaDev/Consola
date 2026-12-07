import { describe, expect, expectTypeOf, it } from 'vitest';
import type { components } from './apiContract';
import {
  DEFAULT_THEME,
  followed,
  initialChoice,
  isTheme,
  loaded,
  pressed,
  readThemeText,
  schemeOf,
  settled,
  systemHint,
  THEME_WORDS,
  THEMES,
  themeFailureWords,
} from './theme';
import type { Theme } from './theme';

describe("the API's contract", () => {
  it('has the themes the page offers, and no other', () => {
    expectTypeOf<(typeof THEMES)[number]>().toEqualTypeOf<
      components['schemas']['Preferences']['theme']
    >();
    expect(THEMES).toEqual(['system', 'light', 'dark']);
    expect(DEFAULT_THEME).toBe('system');
  });
});

describe('a theme', () => {
  it('comes to the computer’s scheme only for System', () => {
    expect(schemeOf('system', true)).toBe('dark');
    expect(schemeOf('system', false)).toBe('light');
    for (const systemDark of [true, false]) {
      expect(schemeOf('light', systemDark)).toBe('light');
      expect(schemeOf('dark', systemDark)).toBe('dark');
    }
  });

  it('is read back from this browser’s copy only when it is one of the three', () => {
    for (const theme of THEMES) expect(readThemeText(theme)).toBe(theme);
    for (const text of [null, '', 'Dark', 'auto', '"dark"']) {
      expect(readThemeText(text)).toBeNull();
      expect(isTheme(text)).toBe(false);
    }
  });

  it('has words for each, and System says what the computer asks for now', () => {
    for (const theme of THEMES) expect(THEME_WORDS[theme].label).not.toBe('');
    expect(systemHint(true)).toBe('Follows your computer, now dark');
    expect(systemHint(false)).toBe('Follows your computer, now light');
  });
});

describe('the theme the page wears', () => {
  const saved = (theme: Theme) => ({ kind: 'saved', theme }) as const;
  const down = { kind: 'unavailable' } as const;

  it('starts in this browser’s copy, else the default, and takes the account’s once read', () => {
    expect(initialChoice(null).shown).toBe('system');
    const start = initialChoice('dark');
    expect(start.shown).toBe('dark');
    const read = loaded(start, { kind: 'loaded', theme: 'light' });
    expect(read).toMatchObject({ shown: 'light', account: 'light', failed: null });
    expect(loaded(start, { kind: 'signed-out' })).toBe(start);
    expect(loaded(start, down)).toBe(start);
  });

  it('shows a press at once, and a read of the account that arrives after it changes nothing', () => {
    const choice = pressed(initialChoice('system'), 'dark');
    expect(choice).toMatchObject({ shown: 'dark', sending: 1, pressed: true });
    expect(loaded(choice, { kind: 'loaded', theme: 'light' })).toBe(choice);
  });

  it('keeps the press once the account took it', () => {
    const choice = settled(pressed(initialChoice('light'), 'dark'), 'dark', saved('dark'));
    expect(choice).toMatchObject({ shown: 'dark', account: 'dark', sending: 0, failed: null });
  });

  it('goes back to what the account holds when the last press fails, and says why', () => {
    let choice = loaded(initialChoice(null), { kind: 'loaded', theme: 'light' });
    choice = settled(pressed(choice, 'dark'), 'dark', down);
    expect(choice).toMatchObject({
      shown: 'light',
      sending: 0,
      failed: { theme: 'dark', reason: 'unavailable' },
    });
    expect(themeFailureWords('unavailable', choice.shown)).toBe(
      'Consola Cloud didn’t answer, so your theme wasn’t saved. It’s back to Light.',
    );
    // The next press clears it.
    expect(pressed(choice, 'dark').failed).toBeNull();
  });

  it('goes back to what it wore before the presses when the account was never read', () => {
    const choice = settled(pressed(initialChoice('dark'), 'light'), 'light', {
      kind: 'signed-out',
    });
    expect(choice).toMatchObject({ shown: 'dark', failed: { reason: 'signed-out' } });
    expect(themeFailureWords('signed-out', 'dark')).toBe(
      'You’re signed out, so your theme wasn’t saved. It’s back to Dark.',
    );
  });

  it('lets the last of several presses decide, whatever the earlier ones met', () => {
    let choice = loaded(initialChoice(null), { kind: 'loaded', theme: 'system' });
    choice = pressed(choice, 'light');
    choice = pressed(choice, 'dark');
    // The first failed, but the second is still on its way: nothing moves.
    choice = settled(choice, 'light', down);
    expect(choice).toMatchObject({ shown: 'dark', sending: 1, failed: null });
    choice = settled(choice, 'dark', saved('dark'));
    expect(choice).toMatchObject({ shown: 'dark', account: 'dark', sending: 0, failed: null });
  });

  it('goes back to the last theme the account took, when a later press fails', () => {
    let choice = loaded(initialChoice(null), { kind: 'loaded', theme: 'system' });
    choice = pressed(choice, 'light');
    choice = pressed(choice, 'dark');
    choice = settled(choice, 'light', saved('light'));
    choice = settled(choice, 'dark', down);
    expect(choice).toMatchObject({ shown: 'light', failed: { theme: 'dark' } });
  });

  it('follows another tab’s copy, unless a press of its own is on its way', () => {
    const resting = loaded(initialChoice(null), { kind: 'loaded', theme: 'light' });
    expect(followed(resting, 'dark')).toMatchObject({ shown: 'dark', failed: null });
    expect(followed(resting, 'light')).toBe(resting);
    const sending = pressed(resting, 'system');
    expect(followed(sending, 'dark')).toBe(sending);
  });
});
