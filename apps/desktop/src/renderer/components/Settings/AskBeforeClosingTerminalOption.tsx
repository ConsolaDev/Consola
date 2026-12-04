import { useId } from 'react';
import { useSettingsStore } from '../../stores/settingsStore';
import './styles.css';

/**
 * Settings → Sessions → whether closing a terminal's tab asks first while
 * something besides its shell runs in it. The close question's own "Don't
 * ask again" turns it off; this is where it comes back on.
 *
 * A native checkbox, named by the label and described by the line under it,
 * with the whole row its click target.
 */
export function AskBeforeClosingTerminalOption() {
  const ask = useSettingsStore((state) => state.askBeforeClosingTerminal);
  const setAsk = useSettingsStore((state) => state.setAskBeforeClosingTerminal);
  const id = useId();

  return (
    <div className="settings-modal-option">
      <label className="settings-checkbox-option" htmlFor={`${id}-ask`}>
        <input
          id={`${id}-ask`}
          type="checkbox"
          checked={ask}
          aria-labelledby={`${id}-label`}
          aria-describedby={`${id}-description`}
          onChange={(event) => setAsk(event.target.checked)}
        />
        <span className="settings-modal-option-info">
          <span id={`${id}-label`} className="settings-modal-option-label">
            Ask before closing a terminal with running processes
          </span>
          <span id={`${id}-description`} className="settings-modal-option-description">
            Closing a terminal’s tab ends its shell and everything running in it. On: Consola asks
            first, and lists what runs, unless the shell is idle. Off: the tab closes at once.
          </span>
        </span>
      </label>
    </div>
  );
}
