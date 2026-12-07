import { useState } from 'react';
import type { FocusEvent, KeyboardEvent } from 'react';
import { Link2, Unlink2, X } from 'lucide-react';
import {
  BROWSER_VIEWPORT_MAX_AREA,
  BROWSER_VIEWPORT_MAX_DIMENSION,
  BROWSER_VIEWPORT_MIN_DIMENSION,
  BROWSER_VIEWPORT_PRESETS,
  FILL_VIEWPORT,
  isBrowserViewportPresetId,
  isViewportDimension,
  presetOf,
  presetViewport,
  rotateViewport,
} from '../../../shared/browserViewport';
import type { BrowserViewport, SizedBrowserViewport } from '../../../shared/browserViewport';
import { resizeAtAspectRatio } from './browserViewportLayout';
import { ScreenRotationIcon } from './ScreenRotationIcon';

const RESPONSIVE_VALUE = 'responsive';

/** What the fields show while the person types: their own text, and the side they last set. */
interface TypedSize {
  width: string;
  height: string;
  axis?: 'width' | 'height';
}

interface BrowserDeviceToolbarProps {
  /** The tab's size. The toolbar shows only while the page has one. */
  viewport: SizedBrowserViewport;
  /** Sends a new viewport to main; settles once main has answered. */
  onChange: (next: BrowserViewport) => Promise<boolean>;
}

/**
 * The row above a sized page, as t3code's device toolbar is
 * (`apps/web/src/browser/BrowserDeviceToolbar.tsx`): a device, the width and
 * height, a lock that keeps their ratio, rotate, and × to fill the panel
 * again. Key it by the tab: what is being typed belongs to one page.
 *
 * A typed size is kept only once the keyboard leaves the toolbar, or on
 * Enter, so a page is not resized at every digit. Each change goes to main,
 * which keeps it with the tab; the controls wait for its answer.
 */
export function BrowserDeviceToolbar({ viewport, onChange }: BrowserDeviceToolbarProps) {
  const [pending, setPending] = useState(false);
  const [typed, setTyped] = useState<TypedSize | null>(null);
  const [locked, setLocked] = useState(false);
  const aspectRatio = locked ? viewport.width / viewport.height : null;

  const shown = typed ?? { width: String(viewport.width), height: String(viewport.height) };
  const selected = presetOf(viewport)?.id ?? RESPONSIVE_VALUE;
  const typedWidth = Number(shown.width);
  const typedHeight = Number(shown.height);
  const custom =
    aspectRatio === null || typed?.axis === undefined
      ? { width: typedWidth, height: typedHeight }
      : resizeAtAspectRatio(
          typed.axis === 'height' ? typedHeight : typedWidth,
          aspectRatio,
          typed.axis,
        );
  const customValid =
    isViewportDimension(typedWidth) &&
    isViewportDimension(typedHeight) &&
    custom.width * custom.height <= BROWSER_VIEWPORT_MAX_AREA;
  const customChanged = custom.width !== viewport.width || custom.height !== viewport.height;

  const apply = (next: BrowserViewport) => {
    setPending(true);
    onChange(next).then(
      () => {
        setPending(false);
        setTyped(null);
      },
      () => setPending(false),
    );
  };

  const applyTyped = () => {
    if (!customValid || !customChanged) {
      setTyped(null);
      return;
    }
    apply({ kind: 'freeform', width: custom.width, height: custom.height });
  };

  /** A digit typed in one field; with the ratio locked, the other field follows it. */
  const type = (axis: 'width' | 'height', value: string) => {
    setTyped((current) => {
      const next = {
        width: axis === 'width' ? value : (current?.width ?? String(viewport.width)),
        height: axis === 'height' ? value : (current?.height ?? String(viewport.height)),
        axis,
      };
      const numeric = Number(value);
      if (aspectRatio === null || !isViewportDimension(numeric)) return next;
      const resized = resizeAtAspectRatio(numeric, aspectRatio, axis);
      return {
        ...next,
        width: axis === 'width' ? value : String(resized.width),
        height: axis === 'height' ? value : String(resized.height),
      };
    });
  };

  const choose = (value: string) => {
    if (value === RESPONSIVE_VALUE) {
      if (viewport.kind === 'freeform') return;
      apply({ kind: 'freeform', width: viewport.width, height: viewport.height });
      return;
    }
    if (isBrowserViewportPresetId(value)) apply(presetViewport(value));
  };

  // A size typed and not kept yet is what turns, as t3's does.
  const rotate = () => {
    const source: SizedBrowserViewport =
      customValid && customChanged ? { kind: 'freeform', ...custom } : viewport;
    apply(rotateViewport(source));
  };

  const close = () => {
    setLocked(false);
    apply(FILL_VIEWPORT);
  };

  // Leaving the toolbar keeps what was typed; moving between its controls does not.
  const onBlur = (event: FocusEvent<HTMLDivElement>) => {
    const next = event.relatedTarget;
    if (next instanceof Node && event.currentTarget.contains(next)) return;
    applyTyped();
  };

  const keepOnEnter = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key !== 'Enter') return;
    event.preventDefault();
    applyTyped();
  };

  const startTyping = () =>
    setTyped(
      (current) => current ?? { width: String(viewport.width), height: String(viewport.height) },
    );

  return (
    <div
      className="browser-device-toolbar"
      role="toolbar"
      aria-label="Browser device toolbar"
      data-testid="browser-device-toolbar"
      onBlur={onBlur}
    >
      <span className="browser-device-label">Dimensions</span>
      <select
        className="browser-device-select"
        aria-label="Browser device preset"
        value={selected}
        disabled={pending}
        onChange={(event) => choose(event.target.value)}
      >
        <option value={RESPONSIVE_VALUE}>Responsive</option>
        <optgroup label="Standard">
          {BROWSER_VIEWPORT_PRESETS.map((preset) => (
            <option key={preset.id} value={preset.id}>
              {preset.label}
            </option>
          ))}
        </optgroup>
      </select>
      {/* Two fields and no submit button submit nothing on Enter, so each field keeps its own. */}
      <form
        className="browser-device-size"
        aria-label="Viewport dimensions"
        onSubmit={(event) => event.preventDefault()}
      >
        <input
          className="browser-device-input"
          type="number"
          inputMode="numeric"
          min={BROWSER_VIEWPORT_MIN_DIMENSION}
          max={BROWSER_VIEWPORT_MAX_DIMENSION}
          value={shown.width}
          disabled={pending}
          aria-label="Viewport width"
          aria-invalid={!customValid}
          onFocus={startTyping}
          onChange={(event) => type('width', event.target.value)}
          onKeyDown={keepOnEnter}
        />
        <span className="browser-device-times" aria-hidden="true">
          ×
        </span>
        <input
          className="browser-device-input"
          type="number"
          inputMode="numeric"
          min={BROWSER_VIEWPORT_MIN_DIMENSION}
          max={BROWSER_VIEWPORT_MAX_DIMENSION}
          value={shown.height}
          disabled={pending}
          aria-label="Viewport height"
          aria-invalid={!customValid}
          onFocus={startTyping}
          onChange={(event) => type('height', event.target.value)}
          onKeyDown={keepOnEnter}
        />
      </form>
      <button
        type="button"
        className="browser-toolbar-button"
        aria-label={locked ? 'Unlock viewport aspect ratio' : 'Lock viewport aspect ratio'}
        title={locked ? 'Unlock aspect ratio' : 'Lock aspect ratio'}
        aria-pressed={locked}
        disabled={pending || !customValid}
        // Keeps the keyboard in a field being typed in: locking is not leaving it.
        onPointerDown={(event) => event.preventDefault()}
        onClick={() => setLocked(!locked)}
      >
        {locked ? <Link2 size={14} /> : <Unlink2 size={14} />}
      </button>
      <button
        type="button"
        className="browser-toolbar-button"
        aria-label="Rotate viewport"
        title="Rotate"
        disabled={pending}
        onClick={rotate}
      >
        <ScreenRotationIcon />
      </button>
      <button
        type="button"
        className="browser-toolbar-button browser-device-close"
        aria-label="Close device toolbar"
        title="Close device toolbar"
        disabled={pending}
        onClick={close}
      >
        <X size={14} />
      </button>
    </div>
  );
}
