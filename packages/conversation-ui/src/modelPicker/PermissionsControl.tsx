/**
 * The thread's access mode (`RuntimeMode`), beside the model picker's chip (t3's
 * chat kept it in the picker's panel; here it is always in sight): a chip
 * naming the mode (its glyph, its name and a chevron), which opens a small panel above it,
 * "Permissions": a segmented control of the modes the thread's harness offers, one glyph each,
 * and under it the name and what it lets the agent do, of the mode the keyboard or the pointer is
 * on, else the thread's.
 *
 * - **Only where the app can change it** (`onRuntimeModeChange`, which runs the change through the
 *   app's runner and settles once the host took it) is it a chip that opens the panel; otherwise
 *   it is said, not offered (a cloud session, whose host offers no change).
 * - **A press changes the mode**; moving the keyboard with the arrows only shows another mode's
 *   words, since a change is sent to the host. One change at a time; once the host took it the
 *   panel closes and the keyboard goes back to the chip, whose name follows the thread once its
 *   projection says the new mode. A refusal is said in the host's words, and the panel stays.
 * - **When it applies** is said under it (`RUNTIME_MODE_TIMING`): from the next message.
 * - **A mode the harness does not offer** is named as the thread holds it, with no segment
 *   filled, and the panel says the harness runs it as Supervised (`runtimeModeNote`).
 *
 * It does no I/O: the app hands in the mode, the modes offered and the change.
 */
import type { RuntimeMode } from '@consola/conversation';
import { Popover, SegmentedControl } from '@radix-ui/themes';
import { useId, useRef, useState } from 'react';

import { refusalText } from '../composer/runner.ts';
import { unavailable } from '../composer/unavailable.ts';
import { AccessGlyph, ChevronUpGlyph } from './marks.tsx';
import {
  PERMISSIONS_HEADING,
  RUNTIME_MODE_TIMING,
  RUNTIME_MODE_WORDS,
  RUNTIME_MODES,
  runtimeModeNote,
} from './permissions.ts';

export interface PermissionsControlProps {
  /** The thread's access mode, as its projection says it. */
  readonly runtimeMode: RuntimeMode;
  /** The modes its harness offers (`runtimeModesOffered`; default: every mode). */
  readonly runtimeModes?: readonly RuntimeMode[] | undefined;
  /**
   * Changes the thread's mode: the app runs `set-runtime-mode` through its runner. It settles once
   * the host took the change, and fails with what refused it. Left out, the mode is said, not
   * offered.
   */
  readonly onRuntimeModeChange?: ((mode: RuntimeMode) => Promise<unknown>) | undefined;
}

export function PermissionsControl({
  runtimeMode,
  runtimeModes = RUNTIME_MODES,
  onRuntimeModeChange,
}: PermissionsControlProps) {
  const [panelOpen, setPanelOpen] = useState(false);
  const words = RUNTIME_MODE_WORDS[runtimeMode];
  if (onRuntimeModeChange === undefined) {
    return (
      <span className="cui-model-access" data-mode={runtimeMode} title={words.description}>
        <AccessGlyph mode={runtimeMode} />
        <span>{words.label}</span>
        <span className="cui-visually-hidden">{`: ${words.description}`}</span>
      </span>
    );
  }
  return (
    <Popover.Root onOpenChange={setPanelOpen} open={panelOpen}>
      <Popover.Trigger>
        <button
          aria-label={`${PERMISSIONS_HEADING}: ${words.label}`}
          className="cui-model-access"
          data-mode={runtimeMode}
          title={words.description}
          type="button"
        >
          <AccessGlyph mode={runtimeMode} />
          <span>{words.label}</span>
          <ChevronUpGlyph />
        </button>
      </Popover.Trigger>
      {panelOpen ? (
        <PermissionsPanel
          close={() => setPanelOpen(false)}
          onRuntimeModeChange={onRuntimeModeChange}
          runtimeMode={runtimeMode}
          runtimeModes={runtimeModes}
        />
      ) : null}
    </Popover.Root>
  );
}

/** The open panel: mounted only while open, so each opening starts from the thread's mode. */
function PermissionsPanel({
  runtimeMode,
  runtimeModes,
  onRuntimeModeChange,
  close,
}: {
  readonly runtimeMode: RuntimeMode;
  readonly runtimeModes: readonly RuntimeMode[];
  readonly onRuntimeModeChange: (mode: RuntimeMode) => Promise<unknown>;
  readonly close: () => void;
}) {
  const ids = useId();
  const headingId = `${ids}-heading`;
  // The mode the keyboard or the pointer is on, whose words show before a press.
  const [preview, setPreview] = useState<RuntimeMode | null>(null);
  // The mode a change was sent for, until the host took it or refused it.
  const [sending, setSending] = useState<RuntimeMode | null>(null);
  const [refusal, setRefusal] = useState<string | null>(null);
  // A second press before the first has re-rendered must not send twice.
  const inFlight = useRef(false);
  const shown = preview ?? sending ?? runtimeMode;
  const note = runtimeModeNote(runtimeMode, runtimeModes);

  const change = async (mode: RuntimeMode) => {
    if (inFlight.current || mode === runtimeMode) return;
    inFlight.current = true;
    setSending(mode);
    setRefusal(null);
    try {
      await onRuntimeModeChange(mode);
      close();
    } catch (failure: unknown) {
      setRefusal(refusalText(failure));
    } finally {
      inFlight.current = false;
      setSending(null);
    }
  };

  const previewOn = (mode: RuntimeMode) => () => setPreview(mode);
  const previewOff = () => setPreview(null);

  return (
    <Popover.Content
      align="end"
      aria-labelledby={headingId}
      className="consola-conversation cui-permissions-popover"
      side="top"
      sideOffset={6}
    >
      <div className="cui-permissions-heading" id={headingId}>
        {PERMISSIONS_HEADING}
      </div>
      <SegmentedControl.Root
        aria-busy={sending !== null}
        aria-labelledby={headingId}
        className="cui-permissions-modes"
        onValueChange={(value) => {
          const mode = runtimeModes.find((each) => each === value);
          if (mode !== undefined) void change(mode);
        }}
        size="1"
        // A mode the harness does not offer fills no segment.
        value={runtimeModes.includes(runtimeMode) ? runtimeMode : ''}
      >
        {runtimeModes.map((mode) => (
          <SegmentedControl.Item
            aria-describedby={`${ids}-${mode}`}
            aria-label={RUNTIME_MODE_WORDS[mode].label}
            className="cui-permissions-mode"
            data-mode={mode}
            key={mode}
            onBlur={previewOff}
            onFocus={previewOn(mode)}
            onPointerEnter={previewOn(mode)}
            onPointerLeave={previewOff}
            value={mode}
            {...unavailable(sending !== null)}
          >
            <AccessGlyph mode={mode} />
          </SegmentedControl.Item>
        ))}
      </SegmentedControl.Root>
      {/* What each mode does, for a screen reader; the words below are drawn for the eye. */}
      {runtimeModes.map((mode) => (
        <span className="cui-visually-hidden" id={`${ids}-${mode}`} key={mode}>
          {RUNTIME_MODE_WORDS[mode].description}
        </span>
      ))}
      <div aria-hidden="true" className="cui-permissions-shown">
        <span
          className="cui-permissions-name"
          data-previewing={shown === runtimeMode ? undefined : ''}
        >
          {RUNTIME_MODE_WORDS[shown].label}
        </span>
        <span className="cui-permissions-description">{RUNTIME_MODE_WORDS[shown].description}</span>
      </div>
      {note === undefined ? null : <p className="cui-permissions-note">{note}</p>}
      <p className="cui-permissions-note">{RUNTIME_MODE_TIMING}</p>
      {refusal === null ? null : (
        <p className="cui-permissions-error" role="alert">
          {refusal}
        </p>
      )}
    </Popover.Content>
  );
}
