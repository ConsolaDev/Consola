import { Tooltip } from '@radix-ui/themes';
import type { Ref } from 'react';
import { panelToggleWords } from '../domain/shell';
import { panelShortcutAria, panelShortcutWords } from '../services/keyboard';

/**
 * The thin bar over the panel and the page: the panel's toggle at its left, as Amp keeps its
 * sidebar's toggle in the title bar rather than in the sidebar, so it stays put whether the panel
 * shows or not; then where the person is, the rail section first (the panel's own name) and the
 * page after it. The toggle names the panel it controls and says whether it is open
 * (`aria-expanded`); its tip says what pressing it does, with ⌘\ or Ctrl+\.
 */
export function TopNav({
  panelId,
  panelLabel,
  shown,
  onToggle,
  toggleRef,
  crumbs,
}: {
  panelId: string;
  /** The open rail section's name, which is the panel's. */
  panelLabel: string;
  shown: boolean;
  onToggle: () => void;
  toggleRef: Ref<HTMLButtonElement>;
  /** Where the person is under the rail section, outermost first. */
  crumbs: readonly string[];
}) {
  return (
    <header className="topnav">
      <Tooltip
        side="bottom"
        align="start"
        delayDuration={400}
        content={
          <span className="topnav-tip">
            {panelToggleWords(shown)}
            <kbd>{panelShortcutWords()}</kbd>
          </span>
        }
      >
        <button
          ref={toggleRef}
          type="button"
          className="topnav-toggle"
          aria-label={`${panelLabel} panel`}
          aria-expanded={shown}
          aria-controls={panelId}
          aria-keyshortcuts={panelShortcutAria()}
          onClick={onToggle}
        >
          <PanelGlyph shown={shown} />
        </button>
      </Tooltip>
      <p className="topnav-crumbs">
        <span className="topnav-section">{panelLabel}</span>
        {crumbs.map((crumb, at) => (
          <span key={`${at} ${crumb}`} className="topnav-crumb">
            <span className="topnav-slash" aria-hidden="true">
              /
            </span>
            <span className="topnav-crumb-text">{crumb}</span>
          </span>
        ))}
      </p>
    </header>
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
