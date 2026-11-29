import type { ListedInvitation, InviteOutcome, MemberChange, WorkspaceRole } from './members';
import { messageForRefusal } from './refusal';
import { roleName } from './workspace';

/** What the Members page says, for each answer. */

export { roleName };

export const MEMBERS_INTRO = 'People in this workspace, and what they can do.';
export const PENDING_INVITES_TITLE = 'Pending invites';
export const EMAIL_NOT_SENT = 'Email not sent. Copy this link and send it yourself.';
export const NEW_LINK_WARNING = 'The earlier link will stop working.';
export const LAST_OWNER = 'A workspace needs an owner. Make someone else an owner first.';

const WITH_ARTICLE: Record<WorkspaceRole, string> = {
  owner: 'an owner',
  admin: 'an admin',
  member: 'a member',
};

/** Said on an invite whose sender can no longer invite as `role`. */
export function senderCannotGrant(role: WorkspaceRole): string {
  return `Sent by someone who can no longer invite as ${WITH_ARTICLE[role]}. Resend it to keep it.`;
}

const NOT_ALLOWED = 'You can’t do that. Your role may have changed; the list is up to date now.';

/** What a change to a member that did not go through says, or null for one that did. */
export function messageForMemberChange(change: MemberChange): string | null {
  switch (change.kind) {
    case 'changed':
    case 'left':
      return null;
    case 'not-allowed':
      return NOT_ALLOWED;
    case 'not-found':
      return 'That person isn’t a member any more. The list is up to date now.';
    case 'last-owner':
      return LAST_OWNER;
    case 'switched':
    case 'signed-out':
    case 'unavailable':
      return messageForRefusal(change);
  }
}

/** What an invite that did not go through says, or null for one that did. */
export function messageForInviteOutcome(outcome: InviteOutcome): string | null {
  switch (outcome.kind) {
    case 'invited':
    case 'linked':
    case 'revoked':
      return null;
    case 'already-member':
      return 'That person is already a member of this workspace.';
    case 'already-invited':
      return `${outcome.invitation.email} already has an invite. It is in the list below.`;
    case 'email-invalid':
      return 'That doesn’t look like an email address.';
    case 'unknown-team':
      return 'One of the teams you chose is gone. Choose again.';
    case 'limit':
      return 'Too many invites sent for now. Try again tomorrow.';
    case 'not-allowed':
      return NOT_ALLOWED;
    case 'not-found':
      return 'That invite is gone. The list is up to date now.';
    case 'expired':
      return 'That invite has expired, so a new link would not open it. Resend it instead.';
    case 'switched':
    case 'signed-out':
    case 'unavailable':
      return messageForRefusal(outcome);
  }
}

/** Where an invite stands, in a few words: when it expires, that it has, or what went wrong. */
export function invitationStateLabel(invitation: ListedInvitation, now: Date): string {
  switch (invitation.state) {
    case 'accepted':
      return 'Accepted';
    case 'declined':
      return 'Declined';
    case 'revoked':
      return 'Revoked';
    case 'expired':
      return 'Expired';
    case 'sender_cannot_grant':
      return 'Needs a resend';
    case 'pending': {
      const expires = new Date(invitation.expiresAt);
      if (Number.isNaN(expires.getTime()) || expires.getTime() <= now.getTime()) return 'Expired';
      if (invitation.emailStatus === 'failed') return 'Email not sent';
      const day = expires.toLocaleDateString('en-GB', {
        day: 'numeric',
        month: 'short',
        timeZone: 'UTC',
      });
      return `Expires ${day}`;
    }
  }
}
