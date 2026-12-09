import { useId, useRef, useState } from 'react';
import { RotateCcw } from 'lucide-react';
import {
  BROWSER_VIEWPORT_MAX_DIMENSION,
  BROWSER_VIEWPORT_MIN_DIMENSION,
  BROWSER_VIEWPORT_PRESETS,
  DEFAULT_BROWSER_VIEWPORT,
  FILL_VIEWPORT,
  RESPONSIVE_SEED_SIZE,
  isBrowserViewportPresetId,
  isSizedViewport,
  isViewportSize,
  presetOf,
  presetViewport,
  rotateViewport,
} from '../../../shared/browserViewport';
import type { BrowserViewport } from '../../../shared/browserViewport';
import { preferencesBridge } from '../../services/preferencesBridge';
import { usePreferencesStore } from '../../stores/preferencesStore';
import { ScreenRotationIcon } from '../Browser/ScreenRotationIcon';
import './styles.css';

const FILL_VALUE = 'fill';
const RESPONSIVE_VALUE = 'responsive';

/** What the list shows for a viewport: the panel, Responsive, or the device it names. */
function choiceOf(viewport: BrowserViewport): string {
  if (viewport.kind === 'fill') return FILL_VALUE;
  return presetOf(viewport)?.id ?? RESPONSIVE_VALUE;
}

/**
 * Settings → Browser → Default browser viewport: the size a new tab's page
 * starts at, for the person's tabs and agents' alike, as t3code's setting
 * has it. Fill panel (the default), Responsive, or a device; each tab then
 * keeps its own, and any size but the panel's shows the device toolbar.
 *
 * A native select, as Settings' other lists are. While a size is chosen its
 * width and height follow, kept as the keyboard leaves a field or on Enter,
 * with rotate beside them. While the choice is not the default, a reset button
 * follows the label, as Open links in has one.
 */
export function BrowserViewportOption() {
  const viewport = usePreferencesStore((state) => state.browserDefaultViewport);
  const select = useRef<HTMLSelectElement>(null);
  const id = useId();
  const save = (next: BrowserViewport) => void preferencesBridge.setBrowserDefaultViewport(next);
  const sized = isSizedViewport(viewport) ? viewport : null;
  const size = sized ?? RESPONSIVE_SEED_SIZE;

  const choose = (value: string) => {
    if (value === FILL_VALUE) save(FILL_VIEWPORT);
    else if (value === RESPONSIVE_VALUE) save({ kind: 'freeform', ...size });
    else if (isBrowserViewportPresetId(value)) save(presetViewport(value));
  };

  /** A typed side, kept only when it makes a size within the limits that is not the one held. */
  const commit = (axis: 'width' | 'height', value: number): boolean => {
    const next = { width: size.width, height: size.height, [axis]: value };
    if (!isViewportSize(next.width, next.height)) return false;
    if (next.width !== size.width || next.height !== size.height) {
      save({ kind: 'freeform', ...next });
    }
    return true;
  };

  return (
    <div className="settings-modal-option">
      <div className="settings-modal-option-info">
        <span className="link-target-heading">
          <span id={`${id}-label`} className="settings-modal-option-label">
            Default browser viewport
          </span>
          {viewport.kind !== DEFAULT_BROWSER_VIEWPORT.kind && (
            <button
              type="button"
              className="link-target-reset"
              aria-label="Reset default browser viewport to default"
              title="Reset to default"
              onClick={() => {
                save(DEFAULT_BROWSER_VIEWPORT);
                select.current?.focus();
              }}
            >
              <RotateCcw size={12} aria-hidden="true" />
            </button>
          )}
        </span>
        <span id={`${id}-description`} className="settings-modal-option-description">
          Tab size for you and agents. Fill fits the panel; other sizes show the device toolbar.
        </span>
      </div>
      <div className="browser-viewport-controls">
        <select
          ref={select}
          className="dialog-input link-target-select"
          aria-labelledby={`${id}-label`}
          aria-describedby={`${id}-description`}
          value={choiceOf(viewport)}
          onChange={(event) => choose(event.target.value)}
        >
          <option value={FILL_VALUE}>Fill panel</option>
          <option value={RESPONSIVE_VALUE}>Responsive</option>
          <optgroup label="Standard">
            {BROWSER_VIEWPORT_PRESETS.map((preset) => (
              <option key={preset.id} value={preset.id}>
                {preset.label}
              </option>
            ))}
          </optgroup>
        </select>
        {sized && (
          <span className="browser-viewport-size">
            <DimensionField
              label="Default viewport width"
              value={sized.width}
              onCommit={(value) => commit('width', value)}
            />
            <span className="browser-viewport-times" aria-hidden="true">
              ×
            </span>
            <DimensionField
              label="Default viewport height"
              value={sized.height}
              onCommit={(value) => commit('height', value)}
            />
            <button
              type="button"
              className="link-target-reset browser-viewport-rotate"
              aria-label={
                sized.height >= sized.width ? 'Rotate to landscape' : 'Rotate to portrait'
              }
              title="Rotate"
              onClick={() => save(rotateViewport(sized))}
            >
              <ScreenRotationIcon size={14} />
            </button>
          </span>
        )}
      </div>
    </div>
  );
}

interface DimensionFieldProps {
  label: string;
  value: number;
  /** False when the typed side was not kept, and the field shows the held one again. */
  onCommit: (value: number) => boolean;
}

/**
 * One side of the default size: kept as the keyboard leaves it, or on Enter.
 * A size kept elsewhere (rotate, a device, another window) replaces what was
 * typed, and the keyboard stays where it is.
 */
function DimensionField({ label, value, onCommit }: DimensionFieldProps) {
  const [text, setText] = useState(String(value));
  const [held, setHeld] = useState(value);
  if (value !== held) {
    setHeld(value);
    setText(String(value));
  }
  const commit = () => {
    if (!onCommit(Number(text))) setText(String(value));
  };
  return (
    <input
      className="dialog-input browser-viewport-input"
      type="number"
      inputMode="numeric"
      min={BROWSER_VIEWPORT_MIN_DIMENSION}
      max={BROWSER_VIEWPORT_MAX_DIMENSION}
      aria-label={label}
      value={text}
      onChange={(event) => setText(event.target.value)}
      onBlur={commit}
      onKeyDown={(event) => {
        if (event.key === 'Enter') commit();
      }}
    />
  );
}
