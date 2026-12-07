/**
 * The key chords the app binds, over a minimal key shape so the renderer's
 * `KeyboardEvent` and main's guest `Input` can both be asked the same question.
 *
 * Main needs them because a focused `<webview>` swallows keys: the renderer's
 * window never hears a chord pressed while a page has focus, so main matches
 * the chords the app owns and forwards them. No DOM or Node imports.
 */

/** What a key press is, whichever process saw it. */
export interface KeyChord {
  key: string;
  /** The physical key (`Digit1`, `Backquote`), for layouts where `key` differs. */
  code?: string;
  meta: boolean;
  ctrl: boolean;
  shift: boolean;
  alt: boolean;
  isComposing?: boolean;
}

/**
 * macOS binds app chords to Cmd; everywhere else they take Ctrl. A bare
 * Ctrl+letter becomes PTY bytes before the window's listener runs, which is why
 * several chords below carry Shift off macOS.
 */
export type ShortcutPlatform = 'mac' | 'other';

export function shortcutPlatformOf(platform: string): ShortcutPlatform {
  return platform === 'darwin' ? 'mac' : 'other';
}

/** The platform's application modifier held, and the other one not. */
function hasPrimary(chord: KeyChord, platform: ShortcutPlatform): boolean {
  return platform === 'mac' ? chord.meta && !chord.ctrl : chord.ctrl && !chord.meta;
}

/** Cmd/Ctrl + 1–9 follows the workspace rail's order. */
export function matchWorkspaceShortcut(chord: KeyChord, platform: ShortcutPlatform): number | null {
  if (!hasPrimary(chord, platform) || chord.alt || chord.shift || chord.isComposing) return null;
  const digit = /^Digit[1-9]$/.test(chord.code ?? '') ? (chord.code as string).slice(5) : chord.key;
  return /^[1-9]$/.test(digit) ? Number(digit) - 1 : null;
}

/**
 * The command palette chord: Cmd+K on macOS, Ctrl+Shift+P everywhere else.
 *
 * The split is not cosmetic. xterm only turns a key into PTY bytes for a bare
 * Ctrl+letter, so Ctrl+K would reach Claude as U+000B (kill-to-end-of-line)
 * before the listener ever saw it. Cmd carries `meta` and Ctrl+Shift+P carries
 * `shift`, so neither chord produces a keypress the terminal would forward.
 */
export function isCommandPaletteShortcut(chord: KeyChord, platform: ShortcutPlatform): boolean {
  if (chord.alt) return false;
  if (platform === 'mac') {
    return chord.meta && !chord.ctrl && !chord.shift && chord.key.toLowerCase() === 'k';
  }
  return chord.ctrl && chord.shift && !chord.meta && chord.key.toLowerCase() === 'p';
}

export type ScopeShortcut = 'sessions' | 'workspaces' | 'files';

const SCOPE_SHORTCUTS: Record<
  ShortcutPlatform,
  ReadonlyArray<{ scope: ScopeShortcut; key: string; shift: boolean; label: string }>
> = {
  mac: [
    { scope: 'sessions', key: 'p', shift: false, label: '⌘P' },
    { scope: 'workspaces', key: 'p', shift: true, label: '⇧⌘P' },
    { scope: 'files', key: 'o', shift: true, label: '⇧⌘O' },
  ],
  other: [
    { scope: 'sessions', key: 's', shift: true, label: 'Ctrl+Shift+S' },
    { scope: 'workspaces', key: 'w', shift: true, label: 'Ctrl+Shift+W' },
    { scope: 'files', key: 'o', shift: true, label: 'Ctrl+Shift+O' },
  ],
};

/** The scope a key press asks the palette to open on, or null if it is not one of these chords. */
export function matchScopeShortcut(
  chord: KeyChord,
  platform: ShortcutPlatform,
): ScopeShortcut | null {
  if (!hasPrimary(chord, platform) || chord.alt) return null;
  const key = chord.key.toLowerCase();
  const match = SCOPE_SHORTCUTS[platform].find(
    (entry) => entry.key === key && entry.shift === chord.shift,
  );
  return match?.scope ?? null;
}

/** How each scope chord is written, for the palette's section headers. */
export function scopeShortcutLabels(
  platform: ShortcutPlatform,
): Partial<Record<ScopeShortcut, string>> {
  return Object.fromEntries(SCOPE_SHORTCUTS[platform].map((entry) => [entry.scope, entry.label]));
}

/**
 * Cmd/Ctrl + \ shows or hides the sidebar.
 *
 * Deliberately loose, as it always was: either modifier on any platform, and
 * no check on Alt or Shift, because a layout that types backslash with Option
 * or AltGr (Spanish, for one) reports `key === '\'` with those held.
 */
export function isSidebarShortcut(chord: KeyChord): boolean {
  return (chord.meta || chord.ctrl) && chord.key === '\\';
}

/**
 * Ctrl+` brings the session's last used terminal forward, making one if it
 * has none, or hides the side panel while a terminal is in front, on every
 * platform.
 */
export function isShellShortcut(chord: KeyChord): boolean {
  return (
    chord.ctrl &&
    !chord.meta &&
    !chord.alt &&
    !chord.shift &&
    (chord.code === 'Backquote' || chord.key === '`')
  );
}

/**
 * Ctrl+Shift+` makes a new terminal in the session's side panel, on every
 * platform. Matched as Ctrl+` is: by the physical key, or by what the
 * backtick key types, which with Shift is `~` wherever the two share a key
 * (a US or UK layout on an ISO Mac keyboard, whose backtick key is not
 * `Backquote`). Never by a `key` of `` ` `` with Shift: a layout that types
 * the backtick with Shift (German) makes that the person's Ctrl+`.
 */
export function isNewShellShortcut(chord: KeyChord): boolean {
  return (
    chord.ctrl &&
    !chord.meta &&
    !chord.alt &&
    chord.shift &&
    (chord.code === 'Backquote' || chord.key === '~')
  );
}

/**
 * Shows or hides the browser panel: Shift+Cmd+L on macOS, Ctrl+Shift+L
 * elsewhere. Shift keeps it clear of a bare Ctrl+L (a PTY byte) and of Cmd+L,
 * which a page in the panel uses for its address bar.
 */
export function isBrowserShortcut(chord: KeyChord, platform: ShortcutPlatform): boolean {
  return (
    hasPrimary(chord, platform) && chord.shift && !chord.alt && chord.key.toLowerCase() === 'l'
  );
}

export const BROWSER_SHORTCUT_LABELS: Record<ShortcutPlatform, string> = {
  mac: '⇧⌘L',
  other: 'Ctrl+Shift+L',
};

/**
 * Shows or hides the side panel beside the session: Option+Cmd+B on macOS,
 * Ctrl+Alt+B elsewhere. Matched on the physical key, because Option turns
 * `key` into `∫` on a Mac. Never with Shift: the chord is exactly these keys.
 * Shift+Option+Cmd+B is no chord of the app's, and the Working shelf's is
 * Shift+Cmd+B, without Option.
 */
export function isSidePanelShortcut(chord: KeyChord, platform: ShortcutPlatform): boolean {
  return hasPrimary(chord, platform) && chord.alt && !chord.shift && chord.code === 'KeyB';
}

export const SIDE_PANEL_SHORTCUT_LABELS: Record<ShortcutPlatform, string> = {
  mac: '⌥⌘B',
  other: 'Ctrl+Alt+B',
};

/**
 * Shows or hides the info panel beside the session: Option+Cmd+J on macOS,
 * Ctrl+Alt+J elsewhere. Matched on the physical key, because Option turns
 * `key` into `∆` on a Mac. Not ⌥⌘I, the obvious one, which is Toggle
 * Developer Tools in the View menu the app ships. Never with Shift.
 */
export function isInfoPanelShortcut(chord: KeyChord, platform: ShortcutPlatform): boolean {
  return hasPrimary(chord, platform) && chord.alt && !chord.shift && chord.code === 'KeyJ';
}

export const INFO_PANEL_SHORTCUT_LABELS: Record<ShortcutPlatform, string> = {
  mac: '⌥⌘J',
  other: 'Ctrl+Alt+J',
};

/**
 * Opens the session's folder in the app the person last picked from the
 * info panel's "Open in" (`renderer/utils/openInActions`): Cmd+O on macOS,
 * Ctrl+Alt+O elsewhere. A bare Ctrl+O there is the terminal's (Claude Code
 * and nano use it), so the chord takes Alt, matched on the physical key as
 * the info panel's is, since Alt can change the letter. Never with Shift:
 * Shift+Cmd+O is the palette's Files scope.
 */
export function isOpenInShortcut(chord: KeyChord, platform: ShortcutPlatform): boolean {
  if (!hasPrimary(chord, platform) || chord.shift || chord.isComposing) return false;
  return platform === 'mac'
    ? !chord.alt && chord.key.toLowerCase() === 'o'
    : chord.alt && chord.code === 'KeyO';
}

export const OPEN_IN_SHORTCUT_LABELS: Record<ShortcutPlatform, string> = {
  mac: '⌘O',
  other: 'Ctrl+Alt+O',
};

/**
 * Cmd+W closes the nearest thing on screen (`renderer/utils/closeShortcut`).
 * macOS only: elsewhere it would be Ctrl+W, which the terminal needs, as
 * delete-word-backwards in every shell and in Claude's composer. Shift+Cmd+W
 * is not it: that closes the window, from the menu.
 */
export function isCloseShortcut(chord: KeyChord, platform: ShortcutPlatform): boolean {
  return (
    platform === 'mac' &&
    hasPrimary(chord, platform) &&
    !chord.alt &&
    !chord.shift &&
    chord.key.toLowerCase() === 'w'
  );
}

/** What a chord pressed inside a page asks the browser panel to do. */
export type BrowserFocusedAction =
  | 'focus-address'
  | 'reload'
  | 'hard-reload'
  | 'back'
  | 'forward'
  | 'find'
  | 'zoom-in'
  | 'zoom-out'
  | 'zoom-reset';

/**
 * The browser's own chords, as a person would press them in a page: ⌘L, ⌘R,
 * ⇧⌘R, ⌘[, ⌘], ⌘F, ⌘+, ⌘-, ⌘0 (Ctrl elsewhere). They only mean something
 * while a page has focus, which is why the renderer never binds them itself.
 */
export function matchBrowserFocusedShortcut(
  chord: KeyChord,
  platform: ShortcutPlatform,
): BrowserFocusedAction | null {
  if (!hasPrimary(chord, platform) || chord.alt || chord.isComposing) return null;
  const key = chord.key.toLowerCase();
  const code = chord.code;
  if (key === 'l' && !chord.shift) return 'focus-address';
  if (key === 'r') return chord.shift ? 'hard-reload' : 'reload';
  if (chord.shift) {
    // Zoom in is Cmd+Shift+= on a US layout, which reports `+`.
    return key === '+' ? 'zoom-in' : null;
  }
  if (key === '[' || code === 'BracketLeft') return 'back';
  if (key === ']' || code === 'BracketRight') return 'forward';
  if (key === 'f') return 'find';
  if (key === '=' || key === '+') return 'zoom-in';
  if (key === '-' || code === 'Minus') return 'zoom-out';
  if (key === '0' || code === 'Digit0') return 'zoom-reset';
  return null;
}

/** An app chord, or a browser chord, pressed while a page had focus. */
export type ForwardedShortcut =
  | { kind: 'command-palette' }
  | { kind: 'scoped-palette'; scope: ScopeShortcut }
  | { kind: 'workspace'; index: number }
  | { kind: 'sidebar' }
  | { kind: 'terminal' }
  | { kind: 'new-terminal' }
  | { kind: 'browser' }
  | { kind: 'side-panel' }
  | { kind: 'info-panel' }
  | { kind: 'open-in' }
  | { kind: 'close' }
  | { kind: BrowserFocusedAction };

/**
 * Which chord, if any, main should take from a page and send to the window.
 *
 * App chords come first so the toggle (⇧⌘L) wins over focus-address (⌘L) and
 * nothing else about a page's own keys is ever claimed: copy, paste, typing and
 * every chord not listed here stay with the page.
 */
export function forwardedShortcutFor(
  chord: KeyChord,
  platform: ShortcutPlatform,
): ForwardedShortcut | null {
  const workspace = matchWorkspaceShortcut(chord, platform);
  if (workspace !== null) return { kind: 'workspace', index: workspace };
  if (isCommandPaletteShortcut(chord, platform)) return { kind: 'command-palette' };
  const scope = matchScopeShortcut(chord, platform);
  if (scope) return { kind: 'scoped-palette', scope };
  if (isSidebarShortcut(chord)) return { kind: 'sidebar' };
  if (isShellShortcut(chord)) return { kind: 'terminal' };
  if (isNewShellShortcut(chord)) return { kind: 'new-terminal' };
  if (isBrowserShortcut(chord, platform)) return { kind: 'browser' };
  if (isSidePanelShortcut(chord, platform)) return { kind: 'side-panel' };
  if (isInfoPanelShortcut(chord, platform)) return { kind: 'info-panel' };
  if (isOpenInShortcut(chord, platform)) return { kind: 'open-in' };
  if (isCloseShortcut(chord, platform)) return { kind: 'close' };
  const action = matchBrowserFocusedShortcut(chord, platform);
  return action ? { kind: action } : null;
}
