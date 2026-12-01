import { Tooltip } from '@radix-ui/themes';
import type { Ref } from 'react';
import { panelToggleWords } from '../domain/shell';
import { panelShortcutAria, panelShortcutWords } from '../services/keyboard';

/**
 * The panel's toggle: one button in one place, at the top just right of the rail, as Amp keeps
 * its sidebar's toggle. While the panel shows it heads the panel, beside the section's name;
 * while it hides, the page's sheet wraps around it (`SheetNotch`). It never moves or remounts,
 * so the keyboard, its tip and ⌘\ or Ctrl+\ find it wherever the panel is. It names the panel it
 * controls and says whether it is open (`aria-expanded`); its tip says what pressing it does.
 */
export function PanelToggle({
  panelId,
  panelLabel,
  shown,
  onToggle,
  toggleRef,
}: {
  panelId: string;
  /** The open rail section's name, which is the panel's. */
  panelLabel: string;
  shown: boolean;
  onToggle: () => void;
  toggleRef: Ref<HTMLButtonElement>;
}) {
  return (
    <Tooltip
      side="bottom"
      align="start"
      delayDuration={400}
      content={
        <span className="panel-toggle-tip">
          {panelToggleWords(shown)}
          <kbd>{panelShortcutWords()}</kbd>
        </span>
      }
    >
      <button
        ref={toggleRef}
        type="button"
        className="panel-toggle"
        aria-label={`${panelLabel} panel`}
        aria-expanded={shown}
        aria-controls={panelId}
        aria-keyshortcuts={panelShortcutAria()}
        onClick={onToggle}
      >
        <PanelGlyph shown={shown} />
      </button>
    </Tooltip>
  );
}

/**
 * The toggle's glyph: a window with a pane down its left side that is filled while the panel
 * shows and drains as it hides, in step with the panel itself.
 */
function PanelGlyph({ shown }: { shown: boolean }) {
  return (
    <svg
      className="panel-glyph"
      data-shown={shown || undefined}
      width="16"
      height="16"
      viewBox="0 0 16 16"
      fill="none"
      aria-hidden="true"
    >
      <rect className="panel-glyph-pane" x="2" y="3" width="4.25" height="10" rx="1" />
      <rect
        x="1.75"
        y="2.75"
        width="12.5"
        height="10.5"
        rx="2.25"
        stroke="currentColor"
        strokeWidth="1.5"
      />
      <path d="M6.25 3v10" stroke="currentColor" strokeWidth="1.5" />
    </svg>
  );
}

/*
 * The notch's shape, in the sheet's own pixels from its top-left corner: 44px wide and 32px
 * tall (`--notch-width`, `--notch-height` in `styles.css`), its three turns rounded at the
 * sheet's 10px. The fill gives the corner back to the chrome; the edge runs half a pixel inside
 * the sheet, so it lies exactly on the sheet's own 1px edge where the two meet.
 */
const NOTCH_FILL = 'M0 0H54A10 10 0 0 0 44 10V22A10 10 0 0 1 34 32H10A10 10 0 0 0 0 42Z';
const NOTCH_EDGE =
  'M54 0.5A9.5 9.5 0 0 0 44.5 10V22A10.5 10.5 0 0 1 34 32.5H10A9.5 9.5 0 0 0 0.5 42';

/**
 * The notch the page's sheet makes around the toggle while the panel hides, drawn over the
 * sheet's top-left corner and shown only from where the sheet's edge has reached, so it forms
 * as the sheet arrives (`.sheet-notch`). Decoration only: the toggle is what a person uses.
 */
export function SheetNotch() {
  return (
    <svg className="sheet-notch" width="54" height="42" viewBox="0 0 54 42" aria-hidden="true">
      <path className="sheet-notch-fill" d={NOTCH_FILL} />
      <path className="sheet-notch-edge" d={NOTCH_EDGE} />
    </svg>
  );
}
