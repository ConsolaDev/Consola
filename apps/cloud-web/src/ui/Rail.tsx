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

/** A rail section's button: a link to its first page, its name beside it on hover or focus. */
function RailItem({ rail, active }: { rail: RailSection; active: boolean }) {
  const Icon = rail.icon;
  return (
    <li>
      <Tooltip content={rail.label} side="right" sideOffset={10} delayDuration={300}>
        <a
          className="rail-item"
          href={landingOf(rail)}
          aria-label={rail.label}
          aria-current={active ? 'true' : undefined}
        >
          <Icon size={18} strokeWidth={1.75} aria-hidden="true" />
        </a>
      </Tooltip>
    </li>
  );
}

/**
 * The rail down the window's left edge, as slim as an icon: Consola's C at its top, the rail's
 * sections under it (`RAIL_SECTIONS`), each a link to its first page whose name shows beside it on
 * hover or focus, the open one marked by its fill and a bar at the rail's edge, never by colour;
 * and at its foot the `foot` sections (Customize), then `foot`, the workspace and account menu.
 * Both lists are one navigation, the sections, which runs the rail's height so its second list
 * rests on the menu. The panel beside it is the open section's, and its toggle (`PanelToggle`)
 * hides and shows it, never the rail.
 */
export function Rail({ active, foot }: { active: RailSectionId; foot: ReactNode }) {
  const top = RAIL_SECTIONS.filter((rail) => !rail.foot);
  const bottom = RAIL_SECTIONS.filter((rail) => rail.foot);
  return (
    <div className="rail">
      <span className="brand rail-brand" aria-hidden="true">
        <BrandMark />
      </span>
      <nav className="rail-nav" aria-label="Sections">
        <ul className="rail-list">
          {top.map((rail) => (
            <RailItem key={rail.id} rail={rail} active={rail.id === active} />
          ))}
        </ul>
        {bottom.length > 0 && (
          <ul className="rail-list rail-list-foot">
            {bottom.map((rail) => (
              <RailItem key={rail.id} rail={rail} active={rail.id === active} />
            ))}
          </ul>
        )}
      </nav>
      {foot}
    </div>
  );
}
