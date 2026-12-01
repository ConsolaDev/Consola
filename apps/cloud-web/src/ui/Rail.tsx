import { Tooltip } from '@radix-ui/themes';
import type { ReactNode } from 'react';
import { hashOfSection } from '../domain/sections';
import { pagesOf } from '../domain/shell';
import type { RailSectionId } from '../domain/shell';
import { BrandMark } from './BrandMark';
import type { RailSection } from './railSections';
import { RAIL_SECTIONS } from './railSections';
import { SECTIONS } from './sections';

/** Where a rail section's button goes: its first page, or its factories when it lists no page. */
function landingOf(rail: RailSection): string {
  const [first] = pagesOf(SECTIONS, rail.id);
  return first ? hashOfSection(first.id) : '#/factories';
}

/**
 * The rail down the window's left edge, as slim as an icon: Consola's C at its top, the rail's
 * sections under it (`RAIL_SECTIONS`), each a link to its first page whose name shows beside it on
 * hover or focus, the open one marked by its fill and a bar at the rail's edge, never by colour;
 * and at its foot `foot`, the workspace and account menu. The panel beside it is the open
 * section's, and its toggle (`PanelToggle`) hides and shows it, never the rail.
 */
export function Rail({ active, foot }: { active: RailSectionId; foot: ReactNode }) {
  return (
    <div className="rail">
      <span className="brand rail-brand" aria-hidden="true">
        <BrandMark />
      </span>
      <nav className="rail-nav" aria-label="Sections">
        <ul className="rail-list">
          {RAIL_SECTIONS.map((rail) => {
            const Icon = rail.icon;
            return (
              <li key={rail.id}>
                <Tooltip content={rail.label} side="right" sideOffset={10} delayDuration={300}>
                  <a
                    className="rail-item"
                    href={landingOf(rail)}
                    aria-label={rail.label}
                    aria-current={rail.id === active ? 'true' : undefined}
                  >
                    <Icon size={18} strokeWidth={1.75} aria-hidden="true" />
                  </a>
                </Tooltip>
              </li>
            );
          })}
        </ul>
      </nav>
      {foot}
    </div>
  );
}
