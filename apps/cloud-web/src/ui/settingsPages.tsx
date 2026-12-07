import { Info, KeyRound, Palette, Plug, UserPlus, Users } from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import type { ReactNode } from 'react';
import { AppearancePage } from './AppearancePage';
import { ConnectionsPage } from './ConnectionsPage';
import { GeneralPage } from './GeneralPage';
import { MembersPage } from './MembersPage';
import { ModelKeysPage } from './ModelKeysPage';
import type { SectionProps } from './sections';
import { TeamsPage } from './TeamsPage';

/**
 * Whose a settings page is: the person's own (the same in every workspace, kept on their
 * account), or the workspace's, which the list names.
 */
export type SettingsGroup = 'account' | 'workspace';

/** One page of Settings: its id in the address, its entry in the list, and what it shows. */
export type SettingsPage = {
  id: string;
  label: string;
  icon: LucideIcon;
  group: SettingsGroup;
  View: (props: SectionProps) => ReactNode;
};

/** Settings' groups, in the order its list shows them: the person's own above the workspace's. */
export const SETTINGS_GROUPS: readonly SettingsGroup[] = ['account', 'workspace'];

/**
 * Settings' pages, in the order its list shows them, and the one list of them: a new settings
 * page (the workspace's details, its members, billing) is one entry here, in its group. Each is
 * shown with the dashboard's `SectionProps`. The first is the one `#/settings` opens.
 *
 * An id never changes once a link may hold it: the API sends a person back to
 * `#/settings/connections` after a GitHub Connect. The icons are the desktop app's, from the
 * same set (`lucide-react`).
 */
export const SETTINGS_PAGES: readonly [SettingsPage, ...SettingsPage[]] = [
  { id: 'appearance', label: 'Appearance', icon: Palette, group: 'account', View: AppearancePage },
  { id: 'general', label: 'General', icon: Info, group: 'workspace', View: GeneralPage },
  {
    id: 'connections',
    label: 'Connections',
    icon: Plug,
    group: 'workspace',
    View: ConnectionsPage,
  },
  {
    id: 'model-keys',
    label: 'Model keys',
    icon: KeyRound,
    group: 'workspace',
    View: ModelKeysPage,
  },
  { id: 'members', label: 'Members', icon: UserPlus, group: 'workspace', View: MembersPage },
  { id: 'teams', label: 'Teams', icon: Users, group: 'workspace', View: TeamsPage },
];
