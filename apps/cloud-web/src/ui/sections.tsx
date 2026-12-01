import { LayoutGrid, MessagesSquare, Server, Zap } from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import type { ReactNode } from 'react';
import { MCP_SERVERS_SECTION_ID } from '../domain/mcpConnections';
import type { Me } from '../domain/me';
import { SESSIONS_SECTION_ID } from '../domain/sessionsRoute';
import type { RailSectionId } from '../domain/shell';
import type { MyWorkspace } from '../domain/workspace';
import { McpServersPage } from './McpServersPage';
import { OverviewPage } from './OverviewPage';
import { RunsSection } from './RunsSection';
import { SessionsSection } from './SessionsSection';

/**
 * What every section is shown with: the person, the workspace open (never null), and what to
 * call once a page has changed the workspace, which loads the page's state again so everything
 * showing it (the rail, its menu, the panel) catches up.
 */
export type SectionProps = {
  me: Me;
  workspace: MyWorkspace;
  onWorkspaceChanged: () => Promise<void>;
};

/**
 * One page of the dashboard. `id` names it in the address (`#/<id>`), so it never changes once
 * a link may hold it; `label` and `icon` are how the panel shows it, the icon from the
 * desktop's set (`lucide-react`); `rail` is the rail section whose panel lists it
 * (`railSections.tsx`), which the address never names. A `wide` page has the whole of the page's
 * sheet, edge to edge, and lays itself out; any other sits in the dashboard's reading column.
 */
export type Section = {
  id: string;
  label: string;
  icon: LucideIcon;
  rail: RailSectionId;
  View: (props: SectionProps) => ReactNode;
  layout?: 'wide';
};

/**
 * The dashboard's sections, in the panel's order, and the one list of them: a new page of the
 * workspace's own is one entry here, naming the rail section it belongs to. The first is the one
 * an address naming no section opens. The factories are no section: the Agents panel lists them
 * in a group of their own, each with its pages (`FactoriesNav`, `#/factories/<id>/<page>`).
 * Customize lists MCP servers, where the workspace's remote MCP servers are connected and granted
 * to its factories; its skills, plugins and hooks join it later as pages of their own.
 *
 * Every member of the workspace sees every section. What a person may do on a page is the
 * page's to show or hide, by what the server answers. Settings is no section: it is a dialog
 * over the open one, with pages of its own (`settingsPages.tsx`), Teams and Connections among them.
 */
export const SECTIONS: readonly [Section, ...Section[]] = [
  { id: 'overview', label: 'Overview', icon: LayoutGrid, rail: 'agents', View: OverviewPage },
  { id: 'runs', label: 'Runs', icon: Zap, rail: 'agents', View: RunsSection, layout: 'wide' },
  {
    id: SESSIONS_SECTION_ID,
    label: 'Sessions',
    icon: MessagesSquare,
    rail: 'agents',
    View: SessionsSection,
    layout: 'wide',
  },
  {
    id: MCP_SERVERS_SECTION_ID,
    label: 'MCP servers',
    icon: Server,
    rail: 'customize',
    View: McpServersPage,
  },
];
