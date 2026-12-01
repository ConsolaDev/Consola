import { DropdownMenu, Tooltip } from '@radix-ui/themes';
import { Code, LogOut, Plus, Settings, Users, X } from 'lucide-react';
import { useRef, useState } from 'react';
import { DECLINE, INVITED_TAG, inviteRowWords, JOIN } from '../domain/inviteMessages';
import type { MyInvitation } from '../domain/invites';
import type { Me } from '../domain/me';
import { WORKSPACES_UNAVAILABLE } from '../domain/messages';
import { sourceUrl } from '../domain/source';
import { regionName, roleName } from '../domain/workspace';
import type { MyWorkspace } from '../domain/workspace';
import { openInNewTab } from '../services/address';
import { signOut } from '../services/authClient';
import { openSettingsPage } from '../services/settingsAddress';
import { Avatar } from './Avatar';
import { useInviteAnswers } from './useInviteAnswers';
import { useWorkspaceSwitch } from './useWorkspaceSwitch';
import { WorkspaceIcon } from './WorkspaceIcon';

/**
 * The rail's foot: the open workspace's tile stacked over the person's picture, one button that
 * opens one menu for both, as Notion's workspace menu holds its accounts. It opens beside the
 * rail on who the workspace is (its icon, name, region and the person's role), Settings… and
 * Members… (Settings' General and Members pages, which every member has); then, under the
 * person's email, their workspaces to switch to (✓ on the open one, each with its region), the
 * invites they may answer (Join and Decline) and Create workspace…; then the running code's
 * source (AGPL §13, with its commit) and Sign out.
 *
 * What fails says so beside the rail's foot until the person closes it or opens the menu again:
 * a switch (`useWorkspaceSwitch`), an invite's answer (`useInviteAnswers`) or a sign-out. The
 * button waits while a switch or a sign-out is on its way. Settings takes the keyboard as it
 * opens, so the menu does not hand it back to the button when it opens a settings page.
 */
export function WorkspaceAccountMenu({
  me,
  workspace,
  workspaces,
  invites,
  onSwitched,
  onCreate,
}: {
  me: Me;
  workspace: MyWorkspace;
  /** The person's workspaces; null when they could not be listed. */
  workspaces: MyWorkspace[] | null;
  /** The invites the person may accept now; null when they could not be read. */
  invites: MyInvitation[] | null;
  onSwitched: () => Promise<void>;
  onCreate: () => void;
}) {
  const switching = useWorkspaceSwitch(workspace.id, onSwitched);
  const inviteAnswers = useInviteAnswers(onSwitched);
  const [signingOut, setSigningOut] = useState(false);
  const [signOutFailure, setSignOutFailure] = useState<string | null>(null);
  const openingSettings = useRef(false);
  const busy = switching.pending || signingOut;
  const failure = switching.failure ?? inviteAnswers.failure ?? signOutFailure;
  const commit = __CONSOLA_COMMIT__.slice(0, 7);
  const { user } = me;

  function dismiss() {
    switching.dismiss();
    inviteAnswers.dismiss();
    setSignOutFailure(null);
  }

  function openSettings(page: string) {
    openingSettings.current = true;
    openSettingsPage(page);
  }

  async function leave() {
    setSigningOut(true);
    setSignOutFailure(null);
    // Signed out, the page reloads; only a failure comes back.
    const result = await signOut();
    if (result !== null) {
      setSignOutFailure(result);
      setSigningOut(false);
    }
  }

  return (
    <div className="rail-foot">
      <DropdownMenu.Root
        onOpenChange={(isOpen) => {
          if (!isOpen) return;
          openingSettings.current = false;
          dismiss();
        }}
      >
        <Tooltip
          side="right"
          sideOffset={10}
          delayDuration={400}
          content={
            <span className="rail-tip-lines">
              <span>{workspace.name}</span>
              <span className="rail-tip-quiet">{user.name}</span>
            </span>
          }
        >
          <DropdownMenu.Trigger disabled={busy}>
            <button
              type="button"
              className="rail-identity"
              aria-label={`${workspace.name} workspace and your account`}
              aria-busy={busy || undefined}
            >
              <span className="rail-workspace">
                <WorkspaceIcon icon={workspace.icon} name={workspace.name} size={16} />
              </span>
              <Avatar user={user} size={26} />
            </button>
          </DropdownMenu.Trigger>
        </Tooltip>
        <DropdownMenu.Content
          side="right"
          align="end"
          sideOffset={10}
          variant="soft"
          color="gray"
          className="rail-menu"
          onCloseAutoFocus={(event) => {
            if (openingSettings.current) event.preventDefault();
          }}
        >
          <div className="rail-menu-identity">
            <span className="rail-menu-tile">
              <WorkspaceIcon icon={workspace.icon} name={workspace.name} size={20} />
            </span>
            <span className="rail-menu-details">
              <span className="rail-menu-title">{workspace.name}</span>
              <span className="rail-menu-summary">
                {regionName(workspace.region)} region · {roleName(workspace.role)}
              </span>
            </span>
          </div>
          <DropdownMenu.Item onSelect={() => openSettings('general')}>
            <Settings size={16} aria-hidden="true" />
            Settings…
          </DropdownMenu.Item>
          <DropdownMenu.Item onSelect={() => openSettings('members')}>
            <Users size={16} aria-hidden="true" />
            Members…
          </DropdownMenu.Item>

          <DropdownMenu.Separator />
          <DropdownMenu.Label title={user.email}>
            <span className="rail-menu-email">{user.email}</span>
          </DropdownMenu.Label>
          {workspaces === null ? (
            <p className="rail-menu-note" role="status">
              {WORKSPACES_UNAVAILABLE}
            </p>
          ) : (
            <DropdownMenu.RadioGroup
              aria-label="Switch workspace"
              value={workspace.id}
              onValueChange={(workspaceId) => void switching.open(workspaceId)}
            >
              {workspaces.map((each) => (
                <DropdownMenu.RadioItem key={each.id} value={each.id} disabled={switching.pending}>
                  <span className="icon-slot">
                    <WorkspaceIcon icon={each.icon} name={each.name} size={16} />
                  </span>
                  <span className="switcher-item-name">{each.name}</span>
                  <span className="switcher-item-region">{regionName(each.region)}</span>
                </DropdownMenu.RadioItem>
              ))}
            </DropdownMenu.RadioGroup>
          )}
          {invites?.map((invite) => (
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
                <span className="rail-menu-tag">{INVITED_TAG}</span>
              </DropdownMenu.SubTrigger>
              <DropdownMenu.SubContent className="rail-menu">
                <DropdownMenu.Label>
                  {inviteRowWords(invite.senderName, invite.role)}
                </DropdownMenu.Label>
                <DropdownMenu.Item onSelect={() => void inviteAnswers.answer(invite, 'join')}>
                  {JOIN}
                </DropdownMenu.Item>
                <DropdownMenu.Item onSelect={() => void inviteAnswers.answer(invite, 'decline')}>
                  {DECLINE}
                </DropdownMenu.Item>
              </DropdownMenu.SubContent>
            </DropdownMenu.Sub>
          ))}
          <DropdownMenu.Item className="rail-menu-quiet" onSelect={onCreate}>
            <Plus size={16} aria-hidden="true" />
            Create workspace…
          </DropdownMenu.Item>

          <DropdownMenu.Separator />
          <DropdownMenu.Item
            className="rail-menu-source"
            shortcut={commit || undefined}
            onSelect={() => openInNewTab(sourceUrl(__CONSOLA_COMMIT__))}
          >
            <Code size={16} aria-hidden="true" />
            Source code
          </DropdownMenu.Item>
          <DropdownMenu.Item disabled={signingOut} onSelect={() => void leave()}>
            <LogOut size={16} aria-hidden="true" />
            Sign out
          </DropdownMenu.Item>
        </DropdownMenu.Content>
      </DropdownMenu.Root>

      {failure && (
        <div className="rail-notice" role="alert">
          <p>{failure}</p>
          <button
            type="button"
            className="rail-notice-close"
            aria-label="Dismiss"
            onClick={dismiss}
          >
            <X size={14} aria-hidden="true" />
          </button>
        </div>
      )}
    </div>
  );
}
