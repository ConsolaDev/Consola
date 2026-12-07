import { useId, useRef } from 'react';
import { RotateCcw } from 'lucide-react';
import { BROWSER_APPEARANCES, isBrowserAppearance } from '../../../shared/browser';
import type { BrowserAppearance } from '../../../shared/browser';
import { DEFAULT_PREFERENCES } from '../../../shared/preferences';
import { preferencesBridge } from '../../services/preferencesBridge';
import { usePreferencesStore } from '../../stores/preferencesStore';
import './styles.css';

/** What each choice is called in the list. */
const APPEARANCE_LABELS: Record<BrowserAppearance, string> = {
  system: 'System',
  light: 'Light',
  dark: 'Dark',
};

/**
 * Settings → Browser → Default browser appearance: the colour scheme a new
 * browser tab's pages are told to prefer (`prefers-color-scheme`), as t3code's
 * setting has it. Each tab keeps the one it opened with, so a change reaches
 * only tabs opened after it. A preference main keeps, read as each tab opens.
 *
 * Laid out as `LinkTargetOption` is: a native select named by the label and
 * described by the line under it, and while the choice is not System a reset
 * button after the label, which gives the keyboard to the list.
 */
export function BrowserAppearanceOption() {
  const appearance = usePreferencesStore((state) => state.browserDefaultAppearance);
  const select = useRef<HTMLSelectElement>(null);
  const id = useId();
  const choose = (next: BrowserAppearance) =>
    void preferencesBridge.setBrowserDefaultAppearance(next);

  return (
    <div className="settings-modal-option">
      <div className="settings-modal-option-info">
        <span className="link-target-heading">
          <span id={`${id}-label`} className="settings-modal-option-label">
            Default browser appearance
          </span>
          {appearance !== DEFAULT_PREFERENCES.browserDefaultAppearance && (
            <button
              type="button"
              className="link-target-reset"
              aria-label="Reset default browser appearance to default"
              title="Reset to default"
              onClick={() => {
                choose(DEFAULT_PREFERENCES.browserDefaultAppearance);
                select.current?.focus();
              }}
            >
              <RotateCcw size={12} aria-hidden="true" />
            </button>
          )}
        </span>
        <span id={`${id}-description`} className="settings-modal-option-description">
          The colour scheme pages in new browser tabs are told to prefer. System follows your
          computer’s setting.
        </span>
      </div>
      <select
        ref={select}
        className="dialog-input link-target-select"
        aria-labelledby={`${id}-label`}
        aria-describedby={`${id}-description`}
        value={appearance}
        onChange={(event) => {
          if (isBrowserAppearance(event.target.value)) choose(event.target.value);
        }}
      >
        {BROWSER_APPEARANCES.map((choice) => (
          <option key={choice} value={choice}>
            {APPEARANCE_LABELS[choice]}
          </option>
        ))}
      </select>
    </div>
  );
}
