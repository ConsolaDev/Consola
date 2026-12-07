import type { components } from './apiContract';

/*
 * How the page looks to the person: their theme, which the API keeps on their account
 * (`GET /api/me/preferences`), the scheme it comes to on this computer, and what the page shows
 * while a choice is on its way to the account.
 */

/** A theme the person can choose, as the API names it: the desktop app's ids. */
export type Theme = components['schemas']['Preferences']['theme'];

/** Every theme, in the order Settings › Appearance offers them. */
export const THEMES = ['system', 'light', 'dark'] as const satisfies readonly Theme[];

/** What someone who never chose wears, as the API answers for them. */
export const DEFAULT_THEME: Theme = 'system';

/** What a page is drawn in: one of the stylesheets' two sets of colours. */
export type Scheme = 'light' | 'dark';

/** Whether `value`, read from storage or an answer, is one of the themes. */
export function isTheme(value: string | null | undefined): value is Theme {
  return typeof value === 'string' && (THEMES as readonly string[]).includes(value);
}

/** The scheme `theme` comes to on a computer that asks for dark (`systemDark`) or not. */
export function schemeOf(theme: Theme, systemDark: boolean): Scheme {
  if (theme === 'system') return systemDark ? 'dark' : 'light';
  return theme;
}

/** What the page calls each theme, and the line under it. */
export const THEME_WORDS: Readonly<Record<Theme, { label: string; hint: string }>> = {
  system: { label: 'System', hint: 'Follows your computer' },
  light: { label: 'Light', hint: 'Dark text on white' },
  dark: { label: 'Dark', hint: 'Light text on near-black' },
};

/** The System choice's line, which says what the computer asks for right now, on one line. */
export function systemHint(systemDark: boolean): string {
  return `${THEME_WORDS.system.hint}, now ${systemDark ? 'dark' : 'light'}`;
}

/*
 * This browser's copy of the person's choice, under `THEME_KEY`: only so the page paints in it
 * before the account answers (and on the sign-in screen, which has no account to ask). The
 * account is the authority, and its answer replaces the copy. `build/themeBeforePaint.ts` reads
 * the same key before the page's scripts load.
 */

/** Where this browser keeps its copy of the person's theme. */
export const THEME_KEY = 'consola-cloud.theme';

/** The theme the copy holds, or null when it holds nothing this build can read. */
export function readThemeText(text: string | null): Theme | null {
  return isTheme(text) ? text : null;
}

/** The API's answer for the person's settings. */
export type PreferencesState =
  | { kind: 'loaded'; theme: Theme }
  | { kind: 'signed-out' }
  | { kind: 'unavailable' };

/** The API's answer to a theme chosen. */
export type ThemeSaveAnswer =
  | { kind: 'saved'; theme: Theme }
  | { kind: 'signed-out' }
  | { kind: 'unavailable' };

/** Why a choice did not reach the account. */
export type ThemeSaveFailure = Exclude<ThemeSaveAnswer, { kind: 'saved' }>['kind'];

/**
 * What the page wears and why. A press shows at once and goes to the account, one after another,
 * so the account ends as the last press says. Should the last one fail, the page goes back to
 * what the account holds (or to what it wore before the presses, when the account was never
 * read), and says so until the next press.
 */
export type ThemeChoice = {
  /** What the page wears now. */
  readonly shown: Theme;
  /** What the account holds, as last read or saved; null while it is not known. */
  readonly account: Theme | null;
  /** What the page wore before the presses on their way began. */
  readonly before: Theme;
  /** The presses on their way to the account. */
  readonly sending: number;
  /** Whether the person pressed since the page loaded: then the account's first read is old. */
  readonly pressed: boolean;
  /** The last press, which did not reach the account, and why; null once a press does. */
  readonly failed: { readonly theme: Theme; readonly reason: ThemeSaveFailure } | null;
};

/** The page as it loads: in this browser's copy, or the default, until the account answers. */
export function initialChoice(copy: Theme | null): ThemeChoice {
  const shown = copy ?? DEFAULT_THEME;
  return { shown, account: null, before: shown, sending: 0, pressed: false, failed: null };
}

/** The account's answer as the page loads. A press since then is newer, and wins. */
export function loaded(choice: ThemeChoice, state: PreferencesState): ThemeChoice {
  if (state.kind !== 'loaded' || choice.pressed) return choice;
  return { ...choice, shown: state.theme, account: state.theme, before: state.theme };
}

/** The person chose `theme`: it shows at once, and is on its way. */
export function pressed(choice: ThemeChoice, theme: Theme): ThemeChoice {
  return {
    ...choice,
    shown: theme,
    before: choice.sending === 0 ? choice.shown : choice.before,
    sending: choice.sending + 1,
    pressed: true,
    failed: null,
  };
}

/** The account answered a press, `theme` being what that press chose. */
export function settled(choice: ThemeChoice, theme: Theme, answer: ThemeSaveAnswer): ThemeChoice {
  const sending = Math.max(0, choice.sending - 1);
  if (answer.kind === 'saved') {
    return { ...choice, account: answer.theme, sending, failed: null };
  }
  // A later press is still on its way, and decides.
  if (sending > 0) return { ...choice, sending };
  const back = choice.account ?? choice.before;
  return { ...choice, shown: back, before: back, sending, failed: { theme, reason: answer.kind } };
}

/**
 * Another tab of this browser changed its copy. Nothing of this tab's is on its way, so the page
 * follows it, as the account will once that tab's press arrives.
 */
export function followed(choice: ThemeChoice, theme: Theme): ThemeChoice {
  if (choice.sending > 0 || theme === choice.shown) return choice;
  return { ...choice, shown: theme, before: theme, failed: null };
}

/** The line a choice that did not reach the account leaves, naming what the page went back to. */
export function themeFailureWords(failure: ThemeSaveFailure, back: Theme): string {
  const reason =
    failure === 'signed-out'
      ? 'You’re signed out, so your theme wasn’t saved.'
      : 'Consola Cloud didn’t answer, so your theme wasn’t saved.';
  return `${reason} It’s back to ${THEME_WORDS[back].label}.`;
}
