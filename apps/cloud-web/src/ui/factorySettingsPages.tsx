import { Info, MessageSquare, Plug } from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import type { ReactNode } from 'react';
import type { Factory } from '../domain/factories';
import type { FactorySettingsSectionId } from '../domain/factoryNav';
import type { Team } from '../domain/teams';
import type { MyWorkspace } from '../domain/workspace';
import { FactoryMcpSection } from './FactoryMcpSection';
import { FactorySettingsPage } from './FactorySettingsPage';
import { FactorySlackSection } from './FactorySlackSection';

/**
 * Groups in the Factory Settings modal's left navigation, mirroring `settingsPages.tsx` so new
 * factory subsections (Repositories, Agents, Skills, …) can be added as single entries.
 */
export type FactorySettingsGroup = 'factory' | 'connections';

export const FACTORY_SETTINGS_GROUP_LABELS: Record<FactorySettingsGroup, string> = {
  factory: 'Factory',
  connections: 'Connections',
};

/** Props passed to every subsection rendered inside `FactorySettingsDialog`. */
export type FactorySettingsPageProps = {
  factory: Factory;
  teams: Team[];
  workspace: MyWorkspace;
  onChanged: () => Promise<void>;
};

/** One subsection of Factory Settings: its id in the address, its nav entry, and its view. */
export type FactorySettingsPageEntry = {
  id: FactorySettingsSectionId;
  label: string;
  icon: LucideIcon;
  group: FactorySettingsGroup;
  View: (props: FactorySettingsPageProps) => ReactNode;
};

/** Factory Settings' nav groups, in the order the modal lists them. */
export const FACTORY_SETTINGS_GROUPS: readonly FactorySettingsGroup[] = ['factory', 'connections'];

function FactoryMcpSettingsPage({ factory, workspace }: FactorySettingsPageProps) {
  return <FactoryMcpSection factory={factory} workspace={workspace} variant="page" />;
}

function FactorySlackSettingsPage({ factory, workspace }: FactorySettingsPageProps) {
  return <FactorySlackSection factory={factory} workspace={workspace} variant="page" />;
}

/**
 * Factory Settings' subsections, in the order its left nav lists them. The first (`general`) is
 * what `#/factories/<id>/settings` opens when no subsection is named.
 */
export const FACTORY_SETTINGS_PAGES: readonly [
  FactorySettingsPageEntry,
  ...FactorySettingsPageEntry[],
] = [
  {
    id: 'general',
    label: 'General',
    icon: Info,
    group: 'factory',
    View: FactorySettingsPage,
  },
  {
    id: 'mcps',
    label: 'MCP servers',
    icon: Plug,
    group: 'connections',
    View: FactoryMcpSettingsPage,
  },
  {
    id: 'slack',
    label: 'Slack',
    icon: MessageSquare,
    group: 'connections',
    View: FactorySlackSettingsPage,
  },
];
