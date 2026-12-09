import { useId, useRef } from 'react';
import { RotateCcw } from 'lucide-react';
import { DEFAULT_PREFERENCES } from '../../../shared/preferences';
import { preferencesBridge } from '../../services/preferencesBridge';
import { usePreferencesStore } from '../../stores/preferencesStore';
import './styles.css';

/**
 * Settings → Browser → Agent browser access: whether agents may use the
 * in-app browser, as t3code's setting has it. A workspace follows it unless
 * its own Browser page says on or off (`Workspace.browserAgentAccess`). Main
 * keeps it for every window, and asks it on each agent's call: off stops
 * agents at once, on reaches a session the next time it starts.
 *
 * A switch, named by the label and described by the line under it. While it
 * is off, a reset button follows the label; it gives the keyboard to the
 * switch, since it goes once it has done its work.
 */
export function AgentBrowserAccessOption() {
  const allowed = usePreferencesStore((state) => state.agentBrowserAccess);
  const toggle = useRef<HTMLInputElement>(null);
  const id = useId();
  const choose = (on: boolean) => void preferencesBridge.setAgentBrowserAccess(on);

  return (
    <div className="settings-modal-option">
      <div className="settings-switch-option">
        <input
          ref={toggle}
          id={`${id}-switch`}
          type="checkbox"
          role="switch"
          checked={allowed}
          aria-checked={allowed}
          aria-labelledby={`${id}-label`}
          aria-describedby={`${id}-description`}
          onChange={(event) => choose(event.target.checked)}
        />
        <span className="settings-modal-option-info">
          <span className="link-target-heading">
            <label
              id={`${id}-label`}
              htmlFor={`${id}-switch`}
              className="settings-modal-option-label"
            >
              Agent browser access
            </label>
            {allowed !== DEFAULT_PREFERENCES.agentBrowserAccess && (
              <button
                type="button"
                className="link-target-reset"
                aria-label="Reset agent browser access to default"
                title="Reset to default"
                onClick={() => {
                  choose(DEFAULT_PREFERENCES.agentBrowserAccess);
                  toggle.current?.focus();
                }}
              >
                <RotateCcw size={12} aria-hidden="true" />
              </button>
            )}
          </span>
          <span id={`${id}-description`} className="settings-modal-option-description">
            Allow agents to use the shared browser. Workspaces can override it. Turning it off stops
            agents at once; turning it on reaches a session the next time it starts.
          </span>
        </span>
      </div>
    </div>
  );
}
