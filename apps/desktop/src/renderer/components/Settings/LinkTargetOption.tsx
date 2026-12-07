import { useId, useRef } from 'react';
import { RotateCcw } from 'lucide-react';
import type { LinkTarget } from '../../../shared/browser';
import { DEFAULT_PREFERENCES, LINK_TARGETS, isLinkTarget } from '../../../shared/preferences';
import { preferencesBridge } from '../../services/preferencesBridge';
import { usePreferencesStore } from '../../stores/preferencesStore';
import './styles.css';

/** What each choice is called in the list. */
const LINK_TARGET_LABELS: Record<LinkTarget, string> = {
  system: 'Your default browser',
  consola: 'Consola',
};

/**
 * Settings → Browser links → Open links in: where a link the person clicks in a
 * conversation or a terminal opens, as t3code's setting has it. Shared by every
 * window: the choice is a preference main keeps, read at each click.
 *
 * A native select, as Settings' other lists are, named by the label and
 * described by the line under it. While the choice is not the default, a reset
 * button follows the label; it gives the keyboard to the list, since it goes
 * once it has done its work.
 */
export function LinkTargetOption() {
  const linkTarget = usePreferencesStore((state) => state.linkTarget);
  const select = useRef<HTMLSelectElement>(null);
  const id = useId();
  const choose = (target: LinkTarget) => void preferencesBridge.setLinkTarget(target);

  return (
    <div className="settings-modal-option">
      <div className="settings-modal-option-info">
        <span className="link-target-heading">
          <span id={`${id}-label`} className="settings-modal-option-label">
            Open links in
          </span>
          {linkTarget !== DEFAULT_PREFERENCES.linkTarget && (
            <button
              type="button"
              className="link-target-reset"
              aria-label="Reset link target to default"
              title="Reset to default"
              onClick={() => {
                choose(DEFAULT_PREFERENCES.linkTarget);
                select.current?.focus();
              }}
            >
              <RotateCcw size={12} aria-hidden="true" />
            </button>
          )}
        </span>
        <span id={`${id}-description`} className="settings-modal-option-description">
          Where links in the conversation and the terminal open. Hold ⌘, Ctrl, Shift or Alt while
          you click a link, or middle-click it, to open it in your default browser either way.
        </span>
      </div>
      <select
        ref={select}
        className="dialog-input link-target-select"
        aria-labelledby={`${id}-label`}
        aria-describedby={`${id}-description`}
        value={linkTarget}
        onChange={(event) => {
          if (isLinkTarget(event.target.value)) choose(event.target.value);
        }}
      >
        {LINK_TARGETS.map((target) => (
          <option key={target} value={target}>
            {LINK_TARGET_LABELS[target]}
          </option>
        ))}
      </select>
    </div>
  );
}
