import { chordOf } from './platform';
import {
  isNewShellShortcut as isNewShell,
  isShellShortcut as isShell,
} from '../../shared/shortcuts';

export const SHELL_SHORTCUT_LABEL = 'Ctrl+`';
export const NEW_SHELL_SHORTCUT_LABEL = 'Ctrl+Shift+`';

/** Use the physical key as well so the chord works on non-US layouts. */
export function isShellShortcut(event: KeyboardEvent): boolean {
  return isShell(chordOf(event));
}

/** Ctrl+Shift+`: a new terminal in the session's side panel. */
export function isNewShellShortcut(event: KeyboardEvent): boolean {
  return isNewShell(chordOf(event));
}
