import { DropdownMenu } from '@radix-ui/themes';
import { ChevronDown, Plus } from 'lucide-react';
import { DECLINE, INVITES_LABEL, inviteRowWords, JOIN } from '../domain/inviteMessages';
import type { MyInvitation } from '../domain/invites';
import { WORKSPACES_UNAVAILABLE } from '../domain/messages';
import { regionName, roleName } from '../domain/workspace';
import type { MyWorkspace } from '../domain/workspace';
import { useInviteAnswers } from './useInviteAnswers';
import { useWorkspaceSwitch } from './useWorkspaceSwitch';
import { WorkspaceIcon } from './WorkspaceIcon';

/**
 * The workspace's menu on the narrow page's topbar (the create form, a Slack link), where there is
 * no dashboard and so no rail: its trigger is the workspace's icon and name, and it opens on who
 * the workspace is, then the person's workspaces to switch to, their invites, and Create
 * workspace…. `workspaces` is null when they could not be listed. The dashboard's own menu, at
 * the rail's foot, is `WorkspaceAccountMenu`, which holds the same and the person's account.
 */
export function WorkspaceSwitcher({
  active,
  workspaces,
  onSwitched,
  onCreate,
  invites = null,
}: {
  active: MyWorkspace | null;
  workspaces: MyWorkspace[] | null;
  onSwitched: () => Promise<void>;
  onCreate: () => void;
  /** The invites the person may accept now; null when they could not be read. */
  invites?: MyInvitation[] | null;
}) {
  const switching = useWorkspaceSwitch(active?.id ?? null, onSwitched);
  const inviteAnswers = useInviteAnswers(onSwitched);
  const failure = switching.failure ?? inviteAnswers.failure;

  return (
    <>
      <DropdownMenu.Root>
        <DropdownMenu.Trigger disabled={switching.pending}>
          <button
            type="button"
            className="switcher-trigger"
            aria-label={active ? `${active.name} workspace menu` : 'Open a workspace'}
          >
            {active && (
              <span className="icon-slot">
                <WorkspaceIcon icon={active.icon} name={active.name} size={16} />
              </span>
            )}
            <span className="switcher-name">{active?.name ?? 'Open a workspace'}</span>
            <ChevronDown size={14} aria-hidden="true" />
          </button>
        </DropdownMenu.Trigger>
        <DropdownMenu.Content align="start" variant="soft" color="gray" className="workspace-menu">
          {active && (
            <>
              <div className="workspace-menu-identity">
                <span className="workspace-menu-avatar">
                  <WorkspaceIcon icon={active.icon} name={active.name} size={20} />
                </span>
                <span className="workspace-menu-details">
                  <span className="workspace-menu-title">{active.name}</span>
                  <span className="workspace-menu-summary">
                    {regionName(active.region)} region · {roleName(active.role)}
                  </span>
                </span>
              </div>
              <DropdownMenu.Separator />
            </>
          )}
          {workspaces === null ? (
            <DropdownMenu.Label>{WORKSPACES_UNAVAILABLE}</DropdownMenu.Label>
          ) : (
            <>
              <DropdownMenu.Label>Switch workspace</DropdownMenu.Label>
              <DropdownMenu.RadioGroup
                value={active?.id ?? ''}
                onValueChange={(workspaceId) => void switching.open(workspaceId)}
              >
                {workspaces.map((workspace) => (
                  <DropdownMenu.RadioItem key={workspace.id} value={workspace.id}>
                    <span className="icon-slot">
                      <WorkspaceIcon icon={workspace.icon} name={workspace.name} size={16} />
                    </span>
                    <span className="switcher-item-name">{workspace.name}</span>
                    <span className="switcher-item-region">{regionName(workspace.region)}</span>
                  </DropdownMenu.RadioItem>
                ))}
              </DropdownMenu.RadioGroup>
            </>
          )}
          {invites && invites.length > 0 && (
            <>
              <DropdownMenu.Separator />
              <DropdownMenu.Label>{INVITES_LABEL}</DropdownMenu.Label>
              {invites.map((invite) => (
                <DropdownMenu.Sub key={invite.id}>
                  <DropdownMenu.SubTrigger disabled={inviteAnswers.pendingId !== null}>
                    <span className="icon-slot">
                      <WorkspaceIcon
                        icon={invite.workspace.icon}
                        name={invite.workspace.name}
                        size={16}
                      />
                    </span>
                    <span className="switcher-item-name">{invite.workspace.name}</span>
                  </DropdownMenu.SubTrigger>
                  <DropdownMenu.SubContent className="workspace-menu">
                    <DropdownMenu.Label>
                      {inviteRowWords(invite.senderName, invite.role)}
                    </DropdownMenu.Label>
                    <DropdownMenu.Item onSelect={() => void inviteAnswers.answer(invite, 'join')}>
                      {JOIN}
                    </DropdownMenu.Item>
                    <DropdownMenu.Item
                      onSelect={() => void inviteAnswers.answer(invite, 'decline')}
                    >
                      {DECLINE}
                    </DropdownMenu.Item>
                  </DropdownMenu.SubContent>
                </DropdownMenu.Sub>
              ))}
            </>
          )}
          <DropdownMenu.Separator />
          <DropdownMenu.Item onSelect={onCreate}>
            <Plus size={16} aria-hidden="true" />
            Create workspace…
          </DropdownMenu.Item>
        </DropdownMenu.Content>
      </DropdownMenu.Root>
      {failure && (
        <p className="error" role="alert">
          {failure}
        </p>
      )}
    </>
  );
}
