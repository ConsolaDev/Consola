import { panelText, readPanelText } from '../domain/shell';

/*
 * Whether the person hid the panel beside the rail, in this browser's storage. Only a
 * convenience: storage that is missing, full or refused (a private window, blocked site data)
 * reads as shown and keeps nothing, and the panel works the same.
 */

const KEY = 'consola-cloud.panel';

/** Whether the panel is shown, as storage last kept it: shown when it holds nothing readable. */
export function readPanelShown(): boolean {
  try {
    return readPanelText(window.localStorage.getItem(KEY));
  } catch {
    return true;
  }
}

/** Keeps whether the panel is shown, when storage takes it. */
export function writePanelShown(shown: boolean): void {
  try {
    window.localStorage.setItem(KEY, panelText(shown));
  } catch {
    // Only a convenience: the panel works the same without it.
  }
}
