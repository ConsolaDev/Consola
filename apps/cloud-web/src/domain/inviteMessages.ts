import type { ClosedState, InvitationPreview } from './invites';

/** What the invite page says. */

const WITH_ARTICLE = {
  member: 'a member',
  admin: 'an admin',
  owner: 'an owner',
} satisfies Record<InvitationPreview['role'], string>;

export const SIGN_IN_WITH_GOOGLE = 'Sign in with Google';
export const DECLINE = 'Decline';
export const SIGN_IN_WITH_ANOTHER_ACCOUNT = 'Sign in with another account';
export const NOT_FOUND_WORDS = 'This invite link doesn’t work any more. Ask for a new one.';

export function inviteTitle(senderName: string | null, workspaceName: string): string {
  return `${senderName ?? 'Someone'} invited you to ${workspaceName}`;
}

export function inviteDetail(role: InvitationPreview['role'], maskedEmail: string): string {
  return `as ${WITH_ARTICLE[role]} · for ${maskedEmail}`;
}

export function joinLabel(workspaceName: string): string {
  return `Join ${workspaceName}`;
}

export function otherAccountWords(maskedEmail: string, signedInAs: string): string {
  return `This invite is for ${maskedEmail}, and you’re signed in as ${signedInAs}.`;
}

const CLOSED: Record<ClosedState, string> = {
  expired: 'This invite has expired.',
  revoked: 'This invite was revoked.',
  declined: 'This invite was declined.',
  accepted: 'This invite was already used.',
  sender_cannot_grant: 'This invite can’t be accepted right now.',
};

/** The sentence for a closed invite, and who to ask for a new one. */
export function closedWords(
  state: ClosedState,
  senderName: string | null,
  workspaceName: string,
): string {
  const ask =
    state === 'sender_cannot_grant' || senderName === null
      ? `Ask an admin of ${workspaceName} for a new one.`
      : `Ask ${senderName} for a new one.`;
  return `${CLOSED[state]} ${ask}`;
}
