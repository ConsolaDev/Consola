import { DropdownMenu } from '@radix-ui/themes';
import { ChevronDown, UserPlus } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { teamNamesOf } from '../domain/members';
import type {
  InviteOutcome,
  ListedInvitation,
  ListedMember,
  MemberChange,
  MembersState,
  WorkspaceRole,
} from '../domain/members';
import {
  invitationStateLabel,
  MEMBERS_INTRO,
  messageForInviteOutcome,
  messageForMemberChange,
  NEW_LINK_WARNING,
  PENDING_INVITES_TITLE,
  roleName,
  senderCannotGrant,
} from '../domain/memberMessages';
import { messageForRefusal } from '../domain/refusal';
import type { Team } from '../domain/teams';
import type { MyWorkspace } from '../domain/workspace';
import { copyText } from '../services/clipboard';
import { membersService } from '../services/members';
import { Avatar } from './Avatar';
import { InviteForm, LinkCopy } from './InviteForm';
import './MembersPage.css';
import type { SectionProps } from './sections';
import { useSettingsMenuHost } from './SettingsDialog';

/**
 * Settings → Members: who is in the workspace, their roles, and the invites waiting. The API says
 * what the person may do (`canInvite`, each member's `actions`, each invite's `canManage`), so
 * the page shows controls by those answers. After every change it loads again, so it shows what
 * the API holds.
 */
export function MembersPage({ workspace, onWorkspaceChanged }: SectionProps) {
  const [state, setState] = useState<MembersState | null>(null);
  const [inviting, setInviting] = useState(false);
  // Each load is numbered, so only the latest one's answer is shown.
  const latest = useRef(0);
  const workspaceId = workspace.id;

  const load = useCallback(async () => {
    const asked = ++latest.current;
    const next = await membersService.loadMembers({ id: workspaceId });
    if (asked === latest.current) setState(next);
  }, [workspaceId]);

  useEffect(() => {
    void load();
    return () => {
      latest.current++;
    };
  }, [load]);

  const listed = state?.kind === 'listed' ? state : null;

  return (
    <div className="settings-section members">
      <div className="members-header">
        <div className="settings-option-info">
          <h2 className="settings-section-title">Members</h2>
          <p className="settings-option-description">{MEMBERS_INTRO}</p>
        </div>
        {listed?.canInvite && !inviting && (
          <button
            type="button"
            className="settings-button accent"
            onClick={() => setInviting(true)}
          >
            <UserPlus size={16} aria-hidden="true" />
            Invite people
          </button>
        )}
      </div>

      {state === null && <p className="settings-option-description">Loading members…</p>}

      {state && state.kind !== 'listed' && (
        <div className="members-card members-notice">
          <p role="alert">{messageForRefusal(state)}</p>
          {state.kind === 'unavailable' && (
            <button type="button" className="settings-button" onClick={() => void load()}>
              Try again
            </button>
          )}
        </div>
      )}

      {listed?.canInvite && inviting && (
        <InviteForm
          workspace={workspace}
          inviteRoles={listed.inviteRoles}
          teams={listed.teams}
          onSent={load}
          onClose={() => setInviting(false)}
        />
      )}

      {listed && (
        <ul className="members-list members-card">
          {listed.members.map((member) => (
            <MemberRow
              key={member.id}
              member={member}
              workspace={workspace}
              onChanged={load}
              onLeft={onWorkspaceChanged}
            />
          ))}
        </ul>
      )}

      {listed?.invitations && (
        <section className="members-pending" aria-label={PENDING_INVITES_TITLE}>
          <h3 className="settings-option-label">{PENDING_INVITES_TITLE}</h3>
          {listed.invitations.length === 0 ? (
            <p className="settings-option-description">Nobody has a pending invite.</p>
          ) : (
            <ul className="members-list members-card">
              {listed.invitations.map((invitation) => (
                <InviteRow
                  key={invitation.id}
                  invitation={invitation}
                  teams={listed.teams}
                  workspace={workspace}
                  onChanged={load}
                />
              ))}
            </ul>
          )}
        </section>
      )}
    </div>
  );
}

function MemberRow({
  member,
  workspace,
  onChanged,
  onLeft,
}: {
  member: ListedMember;
  workspace: MyWorkspace;
  onChanged: () => Promise<void>;
  onLeft: () => Promise<void>;
}) {
  const [confirm, setConfirm] = useState<'remove' | 'leave' | null>(null);
  const [pending, setPending] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const { ref: row, container: menuHost } = useSettingsMenuHost();
  const ws = { id: workspace.id };
  const { actions } = member;
  const canChangeRole = actions.roles.length > 1;

  async function run(send: () => Promise<MemberChange>) {
    setPending(true);
    setFailure(null);
    const answer = await send();
    setPending(false);
    setFailure(messageForMemberChange(answer));
    if (answer.kind === 'left') {
      await onLeft();
      return;
    }
    // A change that went through, or found the list out of date, loads it again.
    if (['changed', 'not-allowed', 'not-found', 'last-owner'].includes(answer.kind)) {
      setConfirm(null);
      await onChanged();
    }
  }

  return (
    <li ref={row} className="members-row">
      <div className="members-row-main">
        <Avatar user={member} size={30} />
        <span className="members-text">
          <span className="members-name">{member.name}</span>
          <span className="members-email">{member.email}</span>
        </span>
        {canChangeRole ? (
          <DropdownMenu.Root>
            <DropdownMenu.Trigger disabled={pending}>
              <button
                type="button"
                className="members-role-button"
                aria-label={`${member.name}: role ${roleName(member.role)}`}
              >
                {roleName(member.role)}
                <ChevronDown size={14} aria-hidden="true" />
              </button>
            </DropdownMenu.Trigger>
            <DropdownMenu.Content align="end" size="2" container={menuHost}>
              {actions.roles.map((role: WorkspaceRole) => (
                <DropdownMenu.Item
                  key={role}
                  disabled={role === member.role}
                  onSelect={() => void run(() => membersService.changeRole(ws, member.id, role))}
                >
                  {roleName(role)}
                </DropdownMenu.Item>
              ))}
            </DropdownMenu.Content>
          </DropdownMenu.Root>
        ) : (
          <span className="members-role">{roleName(member.role)}</span>
        )}
        {actions.remove && (
          <button
            type="button"
            className="settings-button"
            disabled={pending}
            onClick={() => setConfirm('remove')}
          >
            Remove
          </button>
        )}
        {actions.leave && (
          <button
            type="button"
            className="settings-button"
            disabled={pending}
            onClick={() => setConfirm('leave')}
          >
            Leave
          </button>
        )}
      </div>

      {confirm === 'remove' && (
        <div className="members-confirm" role="alertdialog" aria-label={`Remove ${member.name}`}>
          <p>
            Remove <strong>{member.name}</strong> from {workspace.name}? They lose access to it and
            leave its teams.
          </p>
          <div className="members-buttons">
            <button
              type="button"
              className="settings-button"
              disabled={pending}
              onClick={() => setConfirm(null)}
            >
              Cancel
            </button>
            <button
              type="button"
              className="settings-button danger"
              disabled={pending}
              onClick={() => void run(() => membersService.remove(ws, member.id))}
            >
              Remove member
            </button>
          </div>
        </div>
      )}

      {confirm === 'leave' && (
        <div className="members-confirm" role="alertdialog" aria-label={`Leave ${workspace.name}`}>
          <p>
            Leave <strong>{workspace.name}</strong>? You lose access to it and its teams.
          </p>
          <div className="members-buttons">
            <button
              type="button"
              className="settings-button"
              disabled={pending}
              onClick={() => setConfirm(null)}
            >
              Cancel
            </button>
            <button
              type="button"
              className="settings-button danger"
              disabled={pending}
              onClick={() => void run(() => membersService.leave(ws))}
            >
              Leave workspace
            </button>
          </div>
        </div>
      )}

      {failure && (
        <p className="members-error" role="alert">
          {failure}
        </p>
      )}
    </li>
  );
}

function InviteRow({
  invitation,
  teams,
  workspace,
  onChanged,
}: {
  invitation: ListedInvitation;
  teams: Team[];
  workspace: MyWorkspace;
  onChanged: () => Promise<void>;
}) {
  const [asking, setAsking] = useState(false);
  const [pending, setPending] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [link, setLink] = useState<string | null>(null);
  const ws = { id: workspace.id };
  const teamNames = teamNamesOf(invitation.id, teams);

  async function run(send: () => Promise<InviteOutcome>) {
    setPending(true);
    setFailure(null);
    setNote(null);
    setLink(null);
    const answer = await send();
    setPending(false);
    setFailure(messageForInviteOutcome(answer));
    if (answer.kind === 'linked') {
      setLink(answer.link);
      const copied = await copyText(answer.link);
      setNote(copied ? 'New link copied.' : 'Copy the new link below.');
    } else if (answer.kind === 'invited') {
      setNote(answer.email === 'sent' ? 'Sent again.' : 'Email not sent. Copy the link below.');
      if (answer.email !== 'sent') setLink(answer.link);
    }
    if (
      ['not-found', 'not-allowed', 'revoked', 'invited', 'linked', 'expired'].includes(answer.kind)
    ) {
      await onChanged();
    }
  }

  return (
    <li className="members-row">
      <div className="members-row-main">
        <span className="members-text">
          <span className="members-name">{invitation.email}</span>
          <span className="members-email">
            {[roleName(invitation.role), ...teamNames, invitationStateLabel(invitation, new Date())]
              .filter(Boolean)
              .join(' · ')}
          </span>
        </span>
        {invitation.canManage && (
          <div className="members-actions">
            <button
              type="button"
              className="settings-button"
              disabled={pending}
              onClick={() => setAsking(true)}
            >
              Copy new link
            </button>
            <button
              type="button"
              className="settings-button"
              disabled={pending}
              onClick={() => void run(() => membersService.resend(ws, invitation.id))}
            >
              Resend
            </button>
            <button
              type="button"
              className="settings-button danger"
              disabled={pending}
              onClick={() => void run(() => membersService.revoke(ws, invitation.id))}
            >
              Revoke
            </button>
          </div>
        )}
      </div>

      {invitation.state === 'sender_cannot_grant' && (
        <p className="members-warning">{senderCannotGrant(invitation.role)}</p>
      )}

      {asking && (
        <div className="members-confirm" role="alertdialog" aria-label="Make a new link">
          <p>{NEW_LINK_WARNING}</p>
          <div className="members-buttons">
            <button
              type="button"
              className="settings-button"
              disabled={pending}
              onClick={() => setAsking(false)}
            >
              Cancel
            </button>
            <button
              type="button"
              className="settings-button accent"
              disabled={pending}
              onClick={() => {
                setAsking(false);
                void run(() => membersService.newLink(ws, invitation.id));
              }}
            >
              Make new link and copy
            </button>
          </div>
        </div>
      )}

      {note && (
        <p className="members-note" role="status">
          {note}
        </p>
      )}
      {link && <LinkCopy link={link} />}
      {failure && (
        <p className="members-error" role="alert">
          {failure}
        </p>
      )}
    </li>
  );
}
