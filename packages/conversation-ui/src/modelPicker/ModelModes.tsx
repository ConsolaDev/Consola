/**
 * A model's speed and Ultracode, in the model picker's foot left of the access mode, as t3's chat
 * has them (its `ComposerPickerFooter`: `SpeedControl`, then `UltracodeControl`, then the
 * permissions): one click away once the panel is open, never in the composer's row, where the
 * chip says them with a bolt and a workflow glyph instead.
 *
 * - **The speed** is a Radix Themes `SegmentedControl` named by its option ("Fast Mode", "Service
 *   Tier"): a fast toggle's two sides, "Standard" and "Fast" with a bolt (Claude's Fast mode), or
 *   a service tier's choices, a bolt on the one its harness labels Fast and an echoed one on
 *   Ultrafast (Codex's). Each choice's own words, where its harness gives some (Codex's
 *   Ultrafast: "Even faster, more expensive"), are its tooltip and its description, as t3 shows
 *   them; t3 says nothing more of Claude's Fast mode, and neither does this.
 * - **Ultracode** is a toggle button (`aria-pressed`) with a workflow glyph, drawn as a segmented
 *   control of one segment, filled while on.
 * - **A press changes the selection** and the panel stays open, as t3's does, so the person can
 *   set both and a level; the arrows only move the keyboard between a speed's choices (Radix's
 *   roving focus). The change goes out with the next message, as the level does.
 *
 * It does no I/O: the picker hands in what the model offers and sets what is pressed on its
 * selection.
 */
import { SegmentedControl } from '@radix-ui/themes';

import { BoltGlyph, WorkflowGlyph } from './marks.tsx';
import type { ModelModes, ModelSpeed, ModelToggle } from './models.ts';

/** Sets option `id` to `value` on the selection. */
type OptionChange = (id: string, value: string | boolean) => void;

export interface ModelModeControlsProps {
  /** What the model offers, with what the selection chose (`modelModesOf`). */
  readonly modes: ModelModes;
  /** The person's press: the option and its new value. */
  readonly onChange: OptionChange;
}

export function ModelModeControls({ modes, onChange }: ModelModeControlsProps) {
  return (
    <div className="cui-model-modes">
      {modes.speed === null ? null : <SpeedControl onChange={onChange} speed={modes.speed} />}
      {modes.ultracode === null ? null : (
        <UltracodeToggle onChange={onChange} toggle={modes.ultracode} />
      )}
    </div>
  );
}

function SpeedControl({
  speed,
  onChange,
}: {
  readonly speed: ModelSpeed;
  readonly onChange: OptionChange;
}) {
  const chosen = speed.choices.find((choice) => choice.value === speed.current);
  return (
    <SegmentedControl.Root
      aria-label={speed.label}
      className="cui-model-speed"
      onValueChange={(value) => {
        // A segmented control's values are strings: a toggle's `false` and `true` written out.
        const choice = speed.choices.find((each) => String(each.value) === value);
        if (choice !== undefined && choice.value !== speed.current) {
          onChange(speed.id, choice.value);
        }
      }}
      // Radix's single toggle group is a group of radios: name it a radio group.
      role="radiogroup"
      size="1"
      title={speed.description}
      // A speed the selection does not name, and the model sets none, fills no segment.
      value={chosen === undefined ? '' : String(chosen.value)}
    >
      {speed.choices.map((choice) => (
        <SegmentedControl.Item
          className="cui-model-speed-choice"
          key={String(choice.value)}
          title={choice.description}
          value={String(choice.value)}
        >
          <span className="cui-model-speed-words">
            {choice.bolt === null ? null : <BoltGlyph ultra={choice.bolt === 'ultrafast'} />}
            {choice.label}
          </span>
        </SegmentedControl.Item>
      ))}
    </SegmentedControl.Root>
  );
}

function UltracodeToggle({
  toggle,
  onChange,
}: {
  readonly toggle: ModelToggle;
  readonly onChange: OptionChange;
}) {
  return (
    <button
      aria-pressed={toggle.on}
      className="cui-model-ultracode"
      onClick={() => onChange(toggle.id, !toggle.on)}
      title={toggle.description}
      type="button"
    >
      <WorkflowGlyph />
      {/*
        Its words keep the width they take on, so a press never moves what is beside it: a copy
        in the weight they take on holds the width, hidden from the eye and a screen reader, as
        Radix's segmented control holds its own.
      */}
      <span className="cui-model-ultracode-label">
        <span>{toggle.label}</span>
        <span aria-hidden="true" className="cui-model-ultracode-width">
          {toggle.label}
        </span>
      </span>
    </button>
  );
}
