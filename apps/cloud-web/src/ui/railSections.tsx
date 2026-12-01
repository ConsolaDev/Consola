import { Bot } from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import type { RailSectionId } from '../domain/shell';

/**
 * One section of the rail down the window's left edge: its button (`label` and `icon`, from the
 * desktop's set, never coloured), and the panel beside the rail while it is open, which lists the
 * dashboard's pages that name it (`Section.rail`, `sections.tsx`) and, with `factories`, the
 * factories under them.
 */
export type RailSection = {
  id: RailSectionId;
  label: string;
  icon: LucideIcon;
  factories?: boolean;
};

/**
 * The rail's sections, in its order, and the one list of them: a new one is one entry here, its
 * id in `RAIL_SECTION_IDS` (`domain/shell.ts`), and its pages in `SECTIONS`. The address never
 * names one: a page or a factory says which section is open (`railSectionOf`).
 *
 * Agents holds everything for now: the Overview, Runs and Sessions, and the factories.
 */
export const RAIL_SECTIONS: readonly [RailSection, ...RailSection[]] = [
  { id: 'agents', label: 'Agents', icon: Bot, factories: true },
];
