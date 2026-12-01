/**
 * A model's speed and Ultracode, in the model picker's foot on the left, the access mode on its
 * right (`PermissionsControl`), and drawn as it is: a chip naming the speed (its glyph and its
 * name), Ultracode's glyph while it is on, and a chevron up, which opens a small panel above it,
 * "Speed & mode":
 *
 * - **The speed**, a Radix Themes `SegmentedControl` of what the model offers, one glyph and a
 *   short name each: Claude's Fast mode as Standard and Fast, or a service tier's choices
 *   (Codex's Standard, Fast and Ultrafast; whatever tiers a Pi provider advertises).
 * - **Ultracode**, a switch (`role="switch"`) on its own row. It is independent of the speed: both
 *   can be on.
 * - **The words of the option the keyboard or the pointer is on**, else the chosen speed's: its
 *   name, what it does and "Learn more" on its CLI's page (`modes.ts`), every option's words laid
 *   in the same place so the panel never moves as they change; then when a change applies
 *   (`MODES_TIMING`).
 *
 * Only a model that offers one of them has the chip, read by option id (`modelModesOf`), and a
 * model that offers one alone has that row alone.
 *
 * - **A press changes it; the keyboard only looks.** The arrows move between the speeds (Radix's
 *   roving focus) and show that speed's words; a press, Enter or Space sets it on the selection.
 *   The change is the picker's selection alone, sent with the next message, so nothing waits on a
 *   host: the panel stays open, so the speed and Ultracode can both be set. Escape, or a press
 *   outside, closes it, the keyboard back on the chip.
 * - **The words stay with what was looked at.** The pointer leaving an option keeps its words
 *   until it is on another or leaves the panel, and the keyboard leaving one for its "Learn more"
 *   keeps them, so the link reached is that option's.
 * - **Learn more** opens apart from the page (`target="_blank"`), its address its title.
 *
 * It does no I/O: the picker hands in what the model offers and sets what is pressed on its
 * selection.
 */
import type { ProviderDriverKind } from '@consola/conversation';
import { Popover, SegmentedControl, Switch } from '@radix-ui/themes';
import { useId, useRef, useState } from 'react';
import type { FocusEvent } from 'react';

import { ChevronUpGlyph, ExternalGlyph, SpeedGlyph, WorkflowGlyph } from './marks.tsx';
import {
  MODES_TIMING,
  modesChipName,
  modesHeading,
  SPEED_LABEL,
  speedWords,
  ultracodeWords,
} from './modes.ts';
import type { ModeWords } from './modes.ts';
import { currentSpeed } from './models.ts';
import type { ModelModes } from './models.ts';

/** Sets option `id` to `value` on the selection. */
type OptionChange = (id: string, value: string | boolean) => void;

export interface ModesControlProps {
  /** The harness the model runs on, whose docs say what each option does. */
  readonly driver: ProviderDriverKind;
  /** What the model offers, with what the selection chose (`modelModesOf`). */
  readonly modes: ModelModes;
  /** The person's press: the option and its new value. */
  readonly onChange: OptionChange;
}

export function ModesControl({ driver, modes, onChange }: ModesControlProps) {
  const [panelOpen, setPanelOpen] = useState(false);
  const speed = modes.speed === null ? undefined : currentSpeed(modes.speed);
  const ultracode = modes.ultracode;
  const name = modesChipName(modes);
  return (
    <Popover.Root onOpenChange={setPanelOpen} open={panelOpen}>
      <Popover.Trigger>
        <button aria-label={name} className="cui-modes-chip" type="button">
          {modes.speed === null ? null : (
            <>
              <SpeedGlyph bolt={speed?.bolt ?? null} />
              <span>{speed?.label ?? modes.speed.label}</span>
            </>
          )}
          {ultracode === null || (modes.speed !== null && !ultracode.on) ? null : <WorkflowGlyph />}
          {modes.speed === null && ultracode !== null ? (
            <span>{`${ultracode.label} ${ultracode.on ? 'on' : 'off'}`}</span>
          ) : null}
          <ChevronUpGlyph />
        </button>
      </Popover.Trigger>
      {panelOpen ? <ModesPanel driver={driver} modes={modes} onChange={onChange} /> : null}
    </Popover.Root>
  );
}

/** The key the words of a speed are known by, and Ultracode's. */
const speedKey = (value: string | boolean): string => `speed:${String(value)}`;
const ULTRACODE_KEY = 'ultracode';

/** The open panel: mounted only while open, so each opening starts on the chosen speed's words. */
function ModesPanel({ driver, modes, onChange }: ModesControlProps) {
  const ids = useId();
  const headingId = `${ids}-heading`;
  const speedLabelId = `${ids}-speed`;
  const switchId = `${ids}-ultracode`;
  const wordsId = (key: string) => `${ids}-${key}-words`;
  const { speed, ultracode } = modes;
  const heading = modesHeading(modes);
  const chosen = speed === null ? undefined : currentSpeed(speed);

  const entries: ReadonlyArray<{ readonly key: string; readonly words: ModeWords }> = [
    ...(speed === null
      ? []
      : speed.choices.map((choice) => ({
          key: speedKey(choice.value),
          words: speedWords(driver, speed, choice),
        }))),
    ...(ultracode === null
      ? []
      : [{ key: ULTRACODE_KEY, words: ultracodeWords(driver, ultracode) }]),
  ];
  const current =
    chosen === undefined
      ? ultracode === null
        ? entries[0]?.key
        : ULTRACODE_KEY
      : speedKey(chosen.value);
  // The words a control is described by, for a screen reader, where it has some.
  const describedBy = (key: string): string | undefined =>
    entries.find((entry) => entry.key === key)?.words.description === undefined
      ? undefined
      : wordsId(key);

  // What the keyboard and the pointer are on, and the option whose words show.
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
      // To its words' "Learn more": they stay, so the link the keyboard reaches is this option's.
      const to = event.relatedTarget;
      if (to instanceof HTMLElement && wordsArea.current?.contains(to) === true) return;
      setPreview(pointerOn.current);
    },
    onPointerEnter: () => {
      pointerOn.current = key;
      setPreview(key);
    },
  });

  const onPointerLeave = () => {
    pointerOn.current = null;
    if (keyboardOn.current !== null) setPreview(keyboardOn.current);
    else if (!linkHasKeyboard.current) setPreview(null);
  };

  return (
    <Popover.Content
      align="start"
      aria-labelledby={headingId}
      className="consola-conversation cui-modes-popover"
      onPointerLeave={onPointerLeave}
      side="top"
      sideOffset={6}
    >
      <div className="cui-modes-heading" id={headingId}>
        {heading}
      </div>
      {speed === null ? null : (
        <>
          {heading === SPEED_LABEL ? null : (
            <div className="cui-modes-label" id={speedLabelId}>
              {SPEED_LABEL}
            </div>
          )}
          <SegmentedControl.Root
            aria-labelledby={heading === SPEED_LABEL ? headingId : speedLabelId}
            className="cui-modes-speeds"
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
            // A speed the selection does not name, and the model sets none, fills no segment.
            value={chosen === undefined ? '' : String(chosen.value)}
          >
            {speed.choices.map((choice) => {
              const key = speedKey(choice.value);
              return (
                <SegmentedControl.Item
                  aria-describedby={describedBy(key)}
                  aria-label={choice.label}
                  className="cui-modes-speed"
                  key={key}
                  value={String(choice.value)}
                  {...lookingAt(key)}
                >
                  <span className="cui-modes-speed-words">
                    <SpeedGlyph bolt={choice.bolt} />
                    <span className="cui-modes-speed-name">{choice.label}</span>
                  </span>
                </SegmentedControl.Item>
              );
            })}
          </SegmentedControl.Root>
        </>
      )}
      {ultracode === null ? null : (
        <div className="cui-modes-row">
          <label className="cui-modes-label" htmlFor={switchId}>
            <WorkflowGlyph />
            {ultracode.label}
          </label>
          <Switch
            aria-describedby={describedBy(ULTRACODE_KEY)}
            checked={ultracode.on}
            className="cui-modes-ultracode"
            id={switchId}
            onCheckedChange={(on) => onChange(ultracode.id, on)}
            size="1"
            {...lookingAt(ULTRACODE_KEY)}
          />
        </div>
      )}
      {/* What each option does, for a screen reader; the words below are drawn for the eye. */}
      {entries.map(({ key, words }) =>
        words.description === undefined ? null : (
          <span className="cui-visually-hidden" id={wordsId(key)} key={key}>
            {words.description}
          </span>
        ),
      )}
      {/*
        Every option's words share one cell, the shown one alone visible, so the cell is as tall as
        the longest and the panel never moves as the keyboard or the pointer goes from one to another.
      */}
      <div className="cui-modes-shown" ref={wordsArea}>
        {entries.map(({ key, words }) => (
          <div className="cui-modes-option" data-shown={key === shown ? '' : undefined} key={key}>
            <span
              aria-hidden="true"
              className="cui-modes-name"
              data-previewing={key === current ? undefined : ''}
            >
              {words.name}
            </span>
            <p className="cui-modes-description">
              {/* Said to a screen reader by the control it describes. */}
              {words.description === undefined ? null : (
                <span aria-hidden="true">{words.description}</span>
              )}
              {words.description === undefined || words.href === undefined ? null : ' '}
              {words.href === undefined ? null : (
                // biome-ignore lint/a11y/noAmbiguousAnchorText: its name is its words and the option's ("Learn more about Fast"), from a template the rule cannot read.
                <a
                  aria-label={`Learn more about ${words.name}`}
                  className="cui-modes-learn"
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
      <p className="cui-modes-note">{MODES_TIMING}</p>
    </Popover.Content>
  );
}
