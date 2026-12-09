import { useId, useRef } from 'react';
import { RotateCcw } from 'lucide-react';
import { DEFAULT_PREFERENCES } from '../../../shared/preferences';
import { preferencesBridge } from '../../services/preferencesBridge';
import { usePreferencesStore } from '../../stores/preferencesStore';
import './styles.css';

/**
 * Settings → Browser → whether a page an agent opens brings the session's
 * Browser tab forward (`Preferences.autoShowBrowser`), t3code's "Auto-show
 * floating preview" for a window with no floating preview: on by default, the
 * reveal is the session's side panel showing its Browser tab on the agent's
 * page (`revealAgentTab`). Shared by every window: the choice is a preference
 * main keeps, read as each page opens.
 *
 * A native checkbox drawn as a switch, named by the label and described by the
 * line under it. While it is off, a reset button follows the label; it gives
 * the keyboard to the switch, since it goes once it has done its work.
 */
export function AutoShowBrowserOption() {
  const on = usePreferencesStore((state) => state.autoShowBrowser);
  const toggle = useRef<HTMLInputElement>(null);
  const id = useId();
  const choose = (next: boolean) => void preferencesBridge.setAutoShowBrowser(next);

  return (
    <div className="settings-modal-option">
      <div className="auto-show-browser-row">
        <div className="settings-modal-option-info">
          <span className="auto-show-browser-heading">
            <label
              id={`${id}-label`}
              htmlFor={`${id}-switch`}
              className="settings-modal-option-label"
            >
              Show the browser when an agent opens a page
            </label>
            {on !== DEFAULT_PREFERENCES.autoShowBrowser && (
              <button
                type="button"
                className="auto-show-browser-reset"
                aria-label="Reset auto-show browser to default"
                title="Reset to default"
                onClick={() => {
                  choose(DEFAULT_PREFERENCES.autoShowBrowser);
                  toggle.current?.focus();
                }}
              >
                <RotateCcw size={12} aria-hidden="true" />
              </button>
            )}
          </span>
          <span id={`${id}-description`} className="settings-modal-option-description">
            Bring the session's Browser tab forward when an agent opens a page, unless the agent
            asks not to. It never takes your keyboard.
          </span>
        </div>
        <input
          ref={toggle}
          id={`${id}-switch`}
          type="checkbox"
          role="switch"
          className="auto-show-browser-switch"
          checked={on}
          aria-checked={on}
          aria-labelledby={`${id}-label`}
          aria-describedby={`${id}-description`}
          onChange={(event) => choose(event.target.checked)}
        />
      </div>
    </div>
  );
}
