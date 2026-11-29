import type { components } from './apiContract';
import type { Refusal } from './refusal';
import type { Team } from './teams';
import type { MyWorkspace } from './workspace';

/**
 * A workspace's members and invites as the web app sees them. The API is the authority: it says
 * what the person may do with each member (`actions`) and whether they may invite (`canInvite`),
 * so the page shows controls by those answers and never by reading a role.
 */

export type ListedMember = components['schemas']['ListedMember'];
export type ListedInvitation = components['schemas']['ListedInvitation'];
export type WorkspaceRole = MyWorkspace['role'];

/** The members page's state: the people, who may invite, the invites (owners and admins) and the teams. */
export type MembersState =
  | {
      kind: 'listed';
      members: ListedMember[];
      canInvite: boolean;
      /** The roles the person may invite as. */
      inviteRoles: WorkspaceRole[];
      /** The pending invites; null when the person may not see them (`!canInvite`). */
      invitations: ListedInvitation[] | null;
      teams: Team[];
    }
  | Refusal;

/** What a change to a member, or the person leaving, came to. */
export type MemberChange =
  | { kind: 'changed' }
  /** The person left; `workspace` is the one their session opens now, or null for none. */
  | { kind: 'left'; workspace: MyWorkspace | null }
  | { kind: 'not-allowed' }
  | { kind: 'not-found' }
  /** It would leave the workspace with no owner. */
  | { kind: 'last-owner' }
  | Refusal;

/** What inviting, sending again, a new link or revoking came to. */
export type InviteOutcome =
  | {
      kind: 'invited';
      invitation: ListedInvitation;
      link: string;
      email: 'sent' | 'failed' | 'off';
    }
  | { kind: 'linked'; invitation: ListedInvitation; link: string }
  | { kind: 'already-member' }
  | { kind: 'already-invited'; invitation: ListedInvitation }
  | { kind: 'email-invalid' }
  | { kind: 'unknown-team' }
  | { kind: 'limit' }
  | { kind: 'not-allowed' }
  | { kind: 'not-found' }
  /** The invite has expired: a new link would not open it; send it again. */
  | { kind: 'expired' }
  | { kind: 'revoked' }
  | Refusal;

/**
 * The addresses in what the person typed or pasted: split on commas, semicolons and whitespace,
 * trimmed, without empties or repeats (compared ignoring case), in the order written.
 */
export function splitAddresses(text: string): string[] {
  const seen = new Set<string>();
  const addresses: string[] = [];
  for (const part of text.split(/[\s,;]+/)) {
    const address = part.trim();
    if (address === '') continue;
    const key = address.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    addresses.push(address);
  }
  return addresses;
}

/** The names of the teams an invite adds the person to, the first team first. */
export function teamNamesOf(invitationId: string, teams: readonly Team[]): string[] {
  const held = teams.filter((team) => team.invitationIds.includes(invitationId));
  return [...held.filter((team) => team.first), ...held.filter((team) => !team.first)].map(
    (team) => team.name,
  );
}
