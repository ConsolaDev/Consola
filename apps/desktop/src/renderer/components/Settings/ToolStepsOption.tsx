import { useId } from 'react';
import { TOOL_CALL_VISIBILITIES, useSettingsStore } from '../../stores/settingsStore';
import type { ToolCallVisibility } from '../../stores/settingsStore';
import './styles.css';

/** Each choice, and in one line what a conversation then shows. */
export const TOOL_STEPS_COPY: Record<ToolCallVisibility, { label: string; hint: string }> = {
  showAll: { label: 'Show all', hint: 'Every step the agent takes is listed.' },
  hideSuccessful: {
    label: 'Hide successful',
    hint: 'Steps that worked are left out. Failed and running ones stay.',
  },
  hideAll: {
    label: 'Hide all',
    hint: 'Commands, edits, searches and tools are left out. Thoughts and messages stay.',
  },
  zen: { label: 'Zen', hint: 'Only your messages, the final answers and what needs you.' },
};

/**
 * Settings → Appearance → Tool steps in conversations: which of an agent's steps every
 * conversation lists. Each open conversation reads it from the store, so a choice shows at once.
 *
 * Native radios, so Tab reaches the chosen one and the arrow keys move the choice.
 */
export function ToolStepsOption() {
  const visibility = useSettingsStore((state) => state.toolCallVisibility);
  const setVisibility = useSettingsStore((state) => state.setToolCallVisibility);
  const id = useId();

  return (
    <div className="settings-modal-option">
      <div className="settings-modal-option-info">
        <span id={`${id}-label`} className="settings-modal-option-label">
          Tool steps in conversations
        </span>
        <span id={`${id}-description`} className="settings-modal-option-description">
          Which of the agent’s steps a conversation lists. Nothing is lost: hidden steps come back
          when you change this.
        </span>
      </div>
      <div
        className="tool-steps-picker"
        role="radiogroup"
        aria-labelledby={`${id}-label`}
        aria-describedby={`${id}-description`}
      >
        {TOOL_CALL_VISIBILITIES.map((choice) => {
          const { label, hint } = TOOL_STEPS_COPY[choice];
          return (
            <label key={choice} className="tool-steps-choice">
              <input
                type="radio"
                name={`${id}-tool-steps`}
                value={choice}
                checked={visibility === choice}
                onChange={() => setVisibility(choice)}
                aria-label={label}
                aria-describedby={`${id}-${choice}`}
              />
              <span className="tool-steps-choice-text">
                <span className="tool-steps-choice-label">{label}</span>
                <span id={`${id}-${choice}`} className="tool-steps-choice-hint">
                  {hint}
                </span>
              </span>
            </label>
          );
        })}
      </div>
    </div>
  );
}
