/**
 * A model's speed, in the model picker's foot on the left, the access mode on its right
 * (`PermissionsControl`), and drawn as it is: a chip naming the speed (its glyph and its name) and
 * a chevron up, which opens a small panel above it, "Speed":
 *
 * - **The speeds**, a Radix Themes `SegmentedControl` of what the model offers, one glyph and a
 *   short name each: Claude's Fast mode as Standard and Fast, or a service tier's choices
 *   (Codex's Standard, Fast and Ultrafast; whatever tiers a Pi provider advertises).
 * - **The words of the speed the keyboard or the pointer is on**, else the chosen one's: its name,
 *   what it does and "Learn more" on its CLI's page (`modes.ts`), every speed's words laid in the
 *   same place so the panel never moves as they change; then when a change applies
 *   (`MODES_TIMING`).
 *
 * Only a model that offers a speed has the chip, read by option id (`modelModesOf`). Ultracode is
 * not here: it sits under the thinking levels (`ModelPicker.tsx`), as the Claude app's Effort menu
 * has it.
 *
 * - **A press changes it; the keyboard only looks.** The arrows move between the speeds (Radix's
 *   roving focus) and show that speed's words; a press, Enter or Space sets it on the selection
 *   and closes the panel, the keyboard back on the chip and the picker's panel still open, as the
 *   permissions switcher closes once its change is taken. The change is the picker's selection
 *   alone, sent with the next message, so nothing waits on a host. A press on the chosen speed
 *   closes it too, sending nothing. Escape, or a press outside, closes it, the keyboard back on
 *   the chip.
 * - **The words stay with what was looked at.** The pointer leaving a speed keeps its words until
 *   it is on another or leaves the panel, and the keyboard leaving one for its "Learn more" keeps
 *   them, so the link reached is that speed's.
 * - **Learn more** opens apart from the page (`target="_blank"`), its address its title.
 *
 * It does no I/O: the picker hands in what the model offers and sets what is pressed on its
 * selection.
 */
import type { ProviderDriverKind } from '@consola/conversation';
import { Popover, SegmentedControl } from '@radix-ui/themes';
import { useId, useRef, useState } from 'react';
import type { FocusEvent } from 'react';

import { ChevronUpGlyph, ExternalGlyph, SpeedGlyph } from './marks.tsx';
import { MODES_TIMING, SPEED_LABEL, speedChipName, speedWords } from './modes.ts';
import { currentSpeed } from './models.ts';
import type { ModelSpeed, SpeedChoice } from './models.ts';

/** Sets option `id` to `value` on the selection. */
type OptionChange = (id: string, value: string | boolean) => void;

export interface SpeedControlProps {
  /** The harness the model runs on, whose docs say what each speed does. */
  readonly driver: ProviderDriverKind;
  /** The speeds the model offers, with the one the selection chose (`modelModesOf`). */
  readonly speed: ModelSpeed;
  /** The person's press: the speed's option and its new value. */
  readonly onChange: OptionChange;
}

export function SpeedControl({ driver, speed, onChange }: SpeedControlProps) {
  const [panelOpen, setPanelOpen] = useState(false);
  const chosen = currentSpeed(speed);
  return (
    <Popover.Root onOpenChange={setPanelOpen} open={panelOpen}>
      <Popover.Trigger>
        <button aria-label={speedChipName(speed)} className="cui-speed-chip" type="button">
          <SpeedGlyph bolt={chosen?.bolt ?? null} />
          <span>{chosen?.label ?? speed.label}</span>
          <ChevronUpGlyph />
        </button>
      </Popover.Trigger>
      {panelOpen ? (
        <SpeedPanel
          close={() => setPanelOpen(false)}
          driver={driver}
          onChange={onChange}
          speed={speed}
        />
      ) : null}
    </Popover.Root>
  );
}

/** The open panel: mounted only while open, so each opening starts on the chosen speed's words. */
function SpeedPanel({
  driver,
  speed,
  onChange,
  close,
}: SpeedControlProps & {
  /** Closes the panel: Radix's popover gives the keyboard back to the chip. */
  readonly close: () => void;
}) {
  const ids = useId();
  const headingId = `${ids}-heading`;
  const chosen = currentSpeed(speed);

  // Each speed is known by its value written out, as the segmented control names it.
  const entries = speed.choices.map((choice, index) => ({
    key: String(choice.value),
    choice,
    words: speedWords(driver, speed, choice),
    wordsId: `${ids}-${index}-words`,
  }));
  const current = chosen === undefined ? entries[0]?.key : String(chosen.value);

  // What the keyboard and the pointer are on, and the speed whose words show.
  const keyboardOn = useRef<string | null>(null);
  const pointerOn = useRef<string | null>(null);
  const linkHasKeyboard = useRef(false);
  const wordsArea = useRef<HTMLDivElement>(null);
  const [preview, setPreview] = useState<string | null>(null);
  const shown = entries.some((entry) => entry.key === preview) ? preview : current;

  const lookingAt = (key: string) => ({
    onFocus: () => {
      keyboardOn.current = key;
      setPreview(key);
    },
    onBlur: (event: FocusEvent) => {
      keyboardOn.current = null;
      // To its words' "Learn more": they stay, so the link the keyboard reaches is this speed's.
      const to = event.relatedTarget;
      if (to instanceof HTMLElement && wordsArea.current?.contains(to) === true) return;
      setPreview(pointerOn.current);
    },
    onPointerEnter: () => {
      pointerOn.current = key;
      setPreview(key);
    },
  });

  // A press, Enter or Space on a speed (a button's click) sets it, then closes the panel; on the
  // chosen speed it only closes, since the segmented control reports no change for it.
  const choose = (choice: SpeedChoice) => {
    if (choice.value !== speed.current) onChange(speed.id, choice.value);
    close();
  };

  const onPointerLeave = () => {
    pointerOn.current = null;
    if (keyboardOn.current !== null) setPreview(keyboardOn.current);
    else if (!linkHasKeyboard.current) setPreview(null);
  };

  return (
    <Popover.Content
      align="start"
      aria-labelledby={headingId}
      className="consola-conversation cui-speed-popover"
      onPointerLeave={onPointerLeave}
      side="top"
      sideOffset={6}
    >
      <div className="cui-speed-heading" id={headingId}>
        {SPEED_LABEL}
      </div>
      <SegmentedControl.Root
        aria-labelledby={headingId}
        className="cui-speed-choices"
        // Radix's single toggle group is a group of radios: name it a radio group.
        role="radiogroup"
        size="1"
        // A speed the selection does not name, and the model sets none, fills no segment.
        value={chosen === undefined ? '' : String(chosen.value)}
      >
        {entries.map(({ key, choice, words, wordsId }) => (
          <SegmentedControl.Item
            aria-describedby={words.description === undefined ? undefined : wordsId}
            aria-label={choice.label}
            className="cui-speed-choice"
            key={key}
            onClick={() => choose(choice)}
            value={key}
            {...lookingAt(key)}
          >
            <span className="cui-speed-choice-words">
              <SpeedGlyph bolt={choice.bolt} />
              <span className="cui-speed-choice-name">{choice.label}</span>
            </span>
          </SegmentedControl.Item>
        ))}
      </SegmentedControl.Root>
      {/* What each speed does, for a screen reader; the words below are drawn for the eye. */}
      {entries.map(({ key, words, wordsId }) =>
        words.description === undefined ? null : (
          <span className="cui-visually-hidden" id={wordsId} key={key}>
            {words.description}
          </span>
        ),
      )}
      {/*
        Every speed's words share one cell, the shown one alone visible, so the cell is as tall as
        the longest and the panel never moves as the keyboard or the pointer goes from one to another.
      */}
      <div className="cui-speed-shown" ref={wordsArea}>
        {entries.map(({ key, words }) => (
          <div className="cui-speed-option" data-shown={key === shown ? '' : undefined} key={key}>
            <span
              aria-hidden="true"
              className="cui-speed-name"
              data-previewing={key === current ? undefined : ''}
            >
              {words.name}
            </span>
            <p className="cui-speed-description">
              {/* Said to a screen reader by the segment it describes. */}
              {words.description === undefined ? null : (
                <span aria-hidden="true">{words.description}</span>
              )}
              {words.description === undefined || words.href === undefined ? null : ' '}
              {words.href === undefined ? null : (
                // biome-ignore lint/a11y/noAmbiguousAnchorText: its name is its words and the speed's ("Learn more about Fast"), from a template the rule cannot read.
                <a
                  aria-label={`Learn more about ${words.name}`}
                  className="cui-speed-learn"
                  href={words.href}
                  onBlur={() => {
                    linkHasKeyboard.current = false;
                    setPreview(pointerOn.current);
                  }}
                  onFocus={() => {
                    linkHasKeyboard.current = true;
                  }}
                  rel="noopener noreferrer"
                  target="_blank"
                  title={words.href}
                >
                  Learn more
                  <ExternalGlyph />
                </a>
              )}
            </p>
          </div>
        ))}
      </div>
      <p className="cui-speed-note">{MODES_TIMING}</p>
    </Popover.Content>
  );
}
