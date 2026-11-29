import type { WorkspaceRole } from '../../shared/workspaceRole.js';
import { mayInviteAs } from './memberRules.js';

/** How long an invitation can be accepted: seven days from the send. */
export const INVITATION_LIFETIME_MS = 7 * 24 * 60 * 60 * 1000;

/** Random bytes of an invitation's token (base64url); only its SHA-256 is stored. */
export const INVITE_TOKEN_BYTES = 32;

/** The longest address an invitation takes. */
export const EMAIL_MAX = 254;

/**
 * The emails one person (in any workspace), one workspace and one address in a workspace may be
 * sent, per `windowMs`; and the open backlog. `perInvitation` counts every invite to the address
 * in the workspace, revoked ones too, so revoking and inviting again sends it no more.
 */
export const INVITE_LIMITS = {
  perSender: 50,
  perWorkspace: 50,
  perInvitation: 3,
  pendingPerWorkspace: 200,
  windowMs: 24 * 60 * 60 * 1000,
} as const;

const EMAIL_SHAPE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** An address as invitations keep it: trimmed, lowercase, and shaped like one. */
export function normaliseEmail(input: unknown): { ok: true; email: string } | { ok: false } {
  if (typeof input !== 'string') return { ok: false };
  const email = input.trim().toLowerCase();
  if (email.length > EMAIL_MAX || !EMAIL_SHAPE.test(email)) return { ok: false };
  return { ok: true, email };
}

/** An address with all but the first character of its local part hidden: `c…@acme.example`. */
export function maskEmail(email: string): string {
  const at = email.lastIndexOf('@');
  const local = at === -1 ? email : email.slice(0, at);
  const domain = at === -1 ? '' : email.slice(at);
  return `${Array.from(local)[0] ?? ''}…${domain}`;
}

/** What the database keeps (Better Auth's words). */
export type InvitationStatus = 'pending' | 'accepted' | 'rejected' | 'canceled';

/** Where an invitation stands once it can no longer be accepted (`invitationState`). */
export const CLOSED_INVITATION_STATES = [
  'accepted',
  'declined',
  'revoked',
  'expired',
  'sender_cannot_grant',
] as const;

/** What the API says of where an invitation stands (`invitationState`). */
export const INVITATION_STATES = ['pending', ...CLOSED_INVITATION_STATES] as const;

export type InvitationState = (typeof INVITATION_STATES)[number];

export type ClosedInvitationState = (typeof CLOSED_INVITATION_STATES)[number];

/**
 * How an invitation's last email went: `sent` (the mailer took it), `failed` (it did not), or
 * `off` (no mailer is configured, or none was sent for its link yet).
 */
export const INVITATION_EMAIL_STATUSES = ['sent', 'failed', 'off'] as const;

export type InvitationEmailStatus = (typeof INVITATION_EMAIL_STATUSES)[number];

/**
 * Where an invitation stands: the stored status first, then expiry, then whether its sender may
 * still grant the role (gone, or demoted below it), else pending.
 */
export function invitationState(
  facts: {
    status: InvitationStatus;
    expiresAt: Date;
    role: WorkspaceRole;
    senderRole: WorkspaceRole | null;
  },
  now: Date,
): InvitationState {
  if (facts.status === 'accepted') return 'accepted';
  if (facts.status === 'rejected') return 'declined';
  if (facts.status === 'canceled') return 'revoked';
  if (facts.expiresAt.getTime() <= now.getTime()) return 'expired';
  if (facts.senderRole === null || !mayInviteAs(facts.senderRole).includes(facts.role)) {
    return 'sender_cannot_grant';
  }
  return 'pending';
}

/**
 * Whether the invitation is this person's to answer: their address is verified and is the invited
 * one, whatever its case (an invitation keeps its address lowercase, `normaliseEmail`; Google's
 * may not be).
 */
export function isInvitedPerson(facts: {
  invitedEmail: string;
  person: { email: string; emailVerified: boolean };
}): boolean {
  const { person } = facts;
  return person.emailVerified && person.email.toLowerCase() === facts.invitedEmail.toLowerCase();
}

export type Acceptance =
  | { kind: 'join' }
  | { kind: 'already-member' }
  | { kind: 'for-another-email' }
  | { kind: 'closed'; state: ClosedInvitationState };

/**
 * What accepting does for this person: the address first (it must be verified and the invited
 * one, `isInvitedPerson`), then a member already in the workspace, then any state but pending,
 * else they join.
 */
export function judgeAcceptance(facts: {
  state: InvitationState;
  invitedEmail: string;
  person: { email: string; emailVerified: boolean };
  alreadyMember: boolean;
}): Acceptance {
  const { state } = facts;
  if (!isInvitedPerson(facts)) return { kind: 'for-another-email' };
  if (facts.alreadyMember && (state === 'pending' || state === 'accepted')) {
    return { kind: 'already-member' };
  }
  if (state !== 'pending') return { kind: 'closed', state };
  return { kind: 'join' };
}

export type Declining =
  | { kind: 'decline' }
  | { kind: 'for-another-email' }
  | { kind: 'closed'; state: ClosedInvitationState };

/**
 * What declining does for this person: the address first, as for accepting
 * (`isInvitedPerson`), then any state but pending, which can no longer be declined; else it is.
 */
export function judgeDecline(facts: {
  state: InvitationState;
  invitedEmail: string;
  person: { email: string; emailVerified: boolean };
}): Declining {
  const { state } = facts;
  if (!isInvitedPerson(facts)) return { kind: 'for-another-email' };
  if (state !== 'pending') return { kind: 'closed', state };
  return { kind: 'decline' };
}

/**
 * Whether another email would pass a limit: any count at or over its own. The counts are the
 * window's emails from the sender (in any workspace), in the workspace, and to the address in the
 * workspace.
 */
export function sendLimitReached(counts: {
  bySender: number;
  byWorkspace: number;
  byAddress: number;
}): boolean {
  return (
    counts.bySender >= INVITE_LIMITS.perSender ||
    counts.byWorkspace >= INVITE_LIMITS.perWorkspace ||
    counts.byAddress >= INVITE_LIMITS.perInvitation
  );
}
