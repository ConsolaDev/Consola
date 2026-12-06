import { Blocks, Bot } from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import type { RailSectionId } from '../domain/shell';

/**
 * One section of the rail down the window's left edge: its button (`label` and `icon`, from the
 * desktop's set, never coloured), and the panel beside the rail while it is open, which lists the
 * dashboard's pages that name it (`Section.rail`, `sections.tsx`) and, with `factories`, the
 * Factory group under them (the picker and the current factory's pages, `FactoryGroup`). A `foot` section's button sits at the rail's foot, directly above the
 * workspace and account menu, rather than under Consola's C.
 */
export type RailSection = {
  id: RailSectionId;
  label: string;
  icon: LucideIcon;
  factories?: boolean;
  foot?: boolean;
};

/**
 * The rail's sections, in its order, and the one list of them: a new one is one entry here, its
 * id in `RAIL_SECTION_IDS` (`domain/shell.ts`), and its pages in `SECTIONS`. The address never
 * names one: a page or a factory says which section is open (`railSectionOf`).
 *
 * Agents holds the work: the Overview, Runs and the Factories page, and the current factory.
 * Customize, at the foot, holds what the workspace adds to its agents: its plugins, and what they
 * bring (skills, and MCP servers beside the workspace's own MCPs), each a page.
 */
export const RAIL_SECTIONS: readonly [RailSection, ...RailSection[]] = [
  { id: 'agents', label: 'Agents', icon: Bot, factories: true },
  { id: 'customize', label: 'Customize', icon: Blocks, foot: true },
];
