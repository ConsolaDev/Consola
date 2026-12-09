import { useId, useRef } from 'react';
import { RotateCcw } from 'lucide-react';
import { BROWSER_ZOOM_LEVELS, isBrowserZoom, zoomPercent } from '../../../shared/browserTools';
import { DEFAULT_PREFERENCES } from '../../../shared/preferences';
import { preferencesBridge } from '../../services/preferencesBridge';
import { usePreferencesStore } from '../../stores/preferencesStore';
import './styles.css';

/**
 * Settings → Browser → Default browser zoom: the zoom a new browser tab opens
 * at, as t3code's setting has it, from its seventeen levels. Each tab then
 * keeps its own (the More menu's zoom), so a change reaches only tabs opened
 * after it. A preference main keeps, read as each tab opens.
 *
 * Laid out as `LinkTargetOption` is: a native select named by the label and
 * described by the line under it, and while the choice is not 100% a reset
 * button after the label, which gives the keyboard to the list.
 */
export function BrowserZoomOption() {
  const zoom = usePreferencesStore((state) => state.browserDefaultZoom);
  const select = useRef<HTMLSelectElement>(null);
  const id = useId();
  const choose = (next: number) => void preferencesBridge.setBrowserDefaultZoom(next);

  return (
    <div className="settings-modal-option">
      <div className="settings-modal-option-info">
        <span className="link-target-heading">
          <span id={`${id}-label`} className="settings-modal-option-label">
            Default browser zoom
          </span>
          {zoom !== DEFAULT_PREFERENCES.browserDefaultZoom && (
            <button
              type="button"
              className="link-target-reset"
              aria-label="Reset default browser zoom to default"
              title="Reset to default"
              onClick={() => {
                choose(DEFAULT_PREFERENCES.browserDefaultZoom);
                select.current?.focus();
              }}
            >
              <RotateCcw size={12} aria-hidden="true" />
            </button>
          )}
        </span>
        <span id={`${id}-description`} className="settings-modal-option-description">
          Page zoom applied to new browser tabs. Each tab keeps its own zoom after that.
        </span>
      </div>
      <select
        ref={select}
        className="dialog-input link-target-select"
        aria-labelledby={`${id}-label`}
        aria-describedby={`${id}-description`}
        value={String(zoom)}
        onChange={(event) => {
          const next = Number(event.target.value);
          if (isBrowserZoom(next)) choose(next);
        }}
      >
        {BROWSER_ZOOM_LEVELS.map((level) => (
          <option key={level} value={String(level)}>
            {zoomPercent(level)}%
          </option>
        ))}
      </select>
    </div>
  );
}
