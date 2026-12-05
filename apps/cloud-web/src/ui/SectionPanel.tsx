import type { ReactNode, Ref } from 'react';
import { hashOfSection } from '../domain/sections';
import type { RailSection } from './railSections';
import type { Section } from './sections';

/**
 * The panel beside the rail: a head row holding the toggle's place and the section's name, then
 * the open rail section's pages, laid out and drawn as the desktop's sidebar (`.sidebar`), then
 * whatever else the section lists under them (`children`: the Factory group, for Agents).
 * Every row is a link and the address picks the page. The toggle itself is not in it
 * (`PanelToggle`): it stays where it is, above the panel, when the panel hides.
 *
 * Hidden, it stays on the page, so the toggle still names it (`aria-controls`), but it is
 * `inert`: out of the keyboard's way and unseen by a screen reader, while the shell slides it
 * shut. On a narrow window it opens over the page instead (`styles.css`), and Escape, the shade
 * over the page or a page chosen closes it (`Dashboard`).
 */
export function SectionPanel({
  id,
  rail,
  pages,
  current,
  shown,
  panelRef,
  children,
}: {
  id: string;
  rail: RailSection;
  /** The section's pages, in their order. */
  pages: readonly Section[];
  /** The page on screen, or null when it is none of them (a factory's, a run, or under Settings). */
  current: string | null;
  shown: boolean;
  panelRef: Ref<HTMLElement>;
  children?: ReactNode;
}) {
  return (
    <nav
      ref={panelRef}
      id={id}
      className="panel"
      aria-label={rail.label}
      data-shown={shown || undefined}
      inert={!shown}
    >
      <div className="panel-head">
        <p className="panel-title">{rail.label}</p>
      </div>
      <div className="sidebar">
        {pages.length > 0 && (
          <ul className="nav-list">
            {pages.map(({ id: pageId, label, icon: Icon }) => (
              <li key={pageId}>
                <a
                  className="nav-row nav-row-front"
                  href={hashOfSection(pageId)}
                  aria-current={pageId === current ? 'page' : undefined}
                >
                  <Icon size={14} aria-hidden="true" />
                  <span className="nav-row-label">{label}</span>
                </a>
              </li>
            ))}
          </ul>
        )}
        {children}
      </div>
    </nav>
  );
}
