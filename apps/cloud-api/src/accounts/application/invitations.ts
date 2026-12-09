import type { WorkspaceRole } from '../../shared/workspaceRole.js';
import {
  INVITATION_LIFETIME_MS,
  INVITE_LIMITS,
  invitationState,
  isInvitedPerson,
  maskEmail,
  normaliseEmail,
} from '../domain/invitation.js';
import type {
  ClosedInvitationState,
  InvitationEmailStatus,
  InvitationState,
} from '../domain/invitation.js';
import { invitationEmail } from '../domain/invitationEmail.js';
import { mayInviteAs, mayManageInvitation } from '../domain/memberRules.js';
import type { SignedIn } from '../domain/person.js';
import type { MyWorkspace } from '../domain/workspace.js';
import type { WorkspaceIcon } from '../domain/workspaceIcon.js';
import type {
  Clock,
  InvitationAnswerRefusal,
  InvitationKey,
  InvitationMailer,
  InvitationRow,
  InvitationStore,
  InvitationView,
  Invitee,
  InviteTokens,
  MembershipStore,
  PeopleStore,
  SessionStore,
} from './ports.js';

/** What the invite use cases need: the stores, the token maker, the mailer, a clock, the web app. */
export type InvitePorts = {
  memberships: MembershipStore;
  invitations: InvitationStore;
  tokens: InviteTokens;
  /** Sends the invite emails; null when none is configured, and then nothing is sent. */
  mailer: InvitationMailer | null;
  clock: Clock;
  /** The web app's address, which every invite link opens (`PUBLIC_URL`). */
  publicUrl: string;
};

/** An invitation as an owner or admin of its workspace sees it. */
export type ListedInvitation = {
  id: string;
  email: string;
  role: WorkspaceRole;
  /** Where it stands now (`invitationState`). */
  state: InvitationState;
  senderName: string | null;
  /** When it expires, as an ISO time. */
  expiresAt: string;
  emailStatus: InvitationEmailStatus;
  /** Whether the person asking may resend it, make a new link for it, or revoke it. */
  canManage: boolean;
};

/** An invite made or sent again, with the link that opens it and how its email went. */
type Sent<Kind extends string> = {
  kind: Kind;
  invitation: ListedInvitation;
  link: string;
  email: InvitationEmailStatus;
};

/** Why nothing was done: no workspace open, or one the person is not in. */
type NotInTheWorkspace = { kind: 'no-workspace' } | { kind: 'not-a-member' };

type NotAllowed = { kind: 'not-allowed' };
type NotFound = { kind: 'not-found' };
type Limit = { kind: 'limit' };

export type InviteAnswer =
  | Sent<'invited'>
  | NotInTheWorkspace
  | NotAllowed
  | { kind: 'email-invalid' }
  | { kind: 'already-member' }
  | { kind: 'already-invited'; invitation: ListedInvitation }
  | { kind: 'unknown-team' }
  | Limit;

/*
 * Invitations to the session's active workspace. The workspace and the caller's role there are
 * read from the database, never from the request, and every rule is a domain function: who may
 * invite as which role (`mayInviteAs`), who may manage an invite (`mayManageInvitation`), where
 * an invite stands (`invitationState`) and the send limits (`INVITE_LIMITS`). An invite's link
 * holds its token, which only the link holds: the store keeps its hash.
 *
 * The send limits count emails, so they apply only with a mailer; without one, nothing is sent
 * and only the pending limit holds. An email is reserved before the mailer is asked, in the
 * transaction that makes or renews the invite (`InvitationStore`), so the limits hold for any
 * number of requests at once; it counts whether it then goes or not: a failed email still
 * counts, and the invite stands, with its link to hand on.
 */

/**
 * Invites someone to the session's active workspace as `role`, holding `teamIds` for them, and
 * sends them the email when a mailer is configured. Answers, in the order it checks: the
 * caller's workspace (`no-workspace`, `not-a-member`), the role (`not-allowed` unless
 * `mayInviteAs` allows it), the address (`email-invalid`), someone with it in the workspace
 * already (`already-member`), the pending limit (`limit`), then what the store finds: with a
 * mailer, the send limits (`limit`), then a pending invite for the address (`already-invited`,
 * with it) or a team the workspace does not have (`unknown-team`), and nothing is written then.
 */
export async function inviteToWorkspace(
  ports: InvitePorts,
  session: SignedIn,
  request: { email: string; role: WorkspaceRole; teamIds: readonly string[] },
): Promise<InviteAnswer> {
  const found = await callerWorkspace(ports.memberships, session);
  if (found.kind !== 'found') return found;
  const { workspace } = found;
  if (!mayInviteAs(workspace.role).includes(request.role)) return NOT_ALLOWED;
  const address = normaliseEmail(request.email);
  if (!address.ok) return { kind: 'email-invalid' };
  const { email } = address;
  if (await ports.invitations.isMember(workspace.id, email)) return { kind: 'already-member' };

  const now = ports.clock.now();
  const pending = await ports.invitations.pendingCount(workspace.id, now);
  if (pending >= INVITE_LIMITS.pendingPerWorkspace) return LIMIT;

  const token = ports.tokens.newToken();
  const made = await ports.invitations.create(
    {
      workspaceId: workspace.id,
      email,
      role: request.role,
      senderId: session.person.id,
      tokenHash: ports.tokens.hashOf(token),
      expiresAt: new Date(now.getTime() + INVITATION_LIFETIME_MS),
      at: now,
      reserveEmail: ports.mailer !== null,
    },
    request.teamIds,
  );
  if (made.kind === 'unknown-team' || made.kind === 'limit') return made;
  if (made.kind === 'already-invited') {
    return { kind: 'already-invited', invitation: listed(made.invitation, workspace.role, now) };
  }
  return sent('invited', ports, { session, workspace, invitation: made.invitation, token, now });
}

/**
 * The pending invites of the session's active workspace, newest first, expired ones included,
 * each with where it stands and whether the caller may manage it. For owners and admins alone
 * (`not-allowed` for a member, before anything is read).
 */
export async function listInvitations(
  ports: InvitePorts,
  session: SignedIn,
): Promise<{ kind: 'listed'; invitations: ListedInvitation[] } | NotInTheWorkspace | NotAllowed> {
  const found = await callerWorkspace(ports.memberships, session);
  if (found.kind !== 'found') return found;
  const { workspace } = found;
  if (mayInviteAs(workspace.role).length === 0) return NOT_ALLOWED;
  const now = ports.clock.now();
  const pending = await ports.invitations.pendingOf(workspace.id);
  return {
    kind: 'listed',
    invitations: pending.map((invitation) => listed(invitation, workspace.role, now)),
  };
}

/**
 * Sends a pending invite again: a new link (the earlier one stops working), a new week from now,
 * and the caller as its sender, then the email when a mailer is configured, reserved with the
 * new link under the send limits (`limit`, and nothing changes); with none, its email is `off`.
 * An expired invite is pending again once resent, so the workspace's pending limit is checked
 * for it first, as for a new invite (`limit`).
 */
export async function resendInvitation(
  ports: InvitePorts,
  session: SignedIn,
  invitationId: string,
): Promise<Sent<'resent'> | NotInTheWorkspace | NotAllowed | NotFound | Limit> {
  const found = await managedInvitation(ports, session, invitationId);
  if (found.kind !== 'found') return found;
  const { workspace, invitation } = found;
  const now = ports.clock.now();
  if (hasExpired(invitation, now)) {
    const pending = await ports.invitations.pendingCount(workspace.id, now);
    if (pending >= INVITE_LIMITS.pendingPerWorkspace) return LIMIT;
  }

  const token = ports.tokens.newToken();
  const change = {
    workspaceId: workspace.id,
    invitationId,
    tokenHash: ports.tokens.hashOf(token),
    senderId: session.person.id,
    expiresAt: new Date(now.getTime() + INVITATION_LIFETIME_MS),
  };
  const renewed =
    ports.mailer === null
      ? await ports.invitations.renew(change)
      : await ports.invitations.renewWithEmail({ ...change, at: now });
  if (renewed === 'not-pending') return NOT_FOUND;
  if (renewed === 'limit') return LIMIT;
  return sent('resent', ports, { session, workspace, invitation: renewed, token, now });
}

/**
 * Gives a pending invite a new link, for the caller to hand on themselves: the earlier link stops
 * working and the caller is its sender, but its expiry stays, and no email is sent. No email
 * carries the new link, so the invite's email is `off` from then on. An expired invite is
 * `expired`, and nothing changes: it is resent instead, which gives it a new week.
 */
export async function newInvitationLink(
  ports: InvitePorts,
  session: SignedIn,
  invitationId: string,
): Promise<
  | { kind: 'linked'; invitation: ListedInvitation; link: string }
  | NotInTheWorkspace
  | NotAllowed
  | NotFound
  | { kind: 'expired' }
> {
  const found = await managedInvitation(ports, session, invitationId);
  if (found.kind !== 'found') return found;
  const { workspace, invitation } = found;
  const now = ports.clock.now();
  if (hasExpired(invitation, now)) return { kind: 'expired' };

  const token = ports.tokens.newToken();
  const renewed = await ports.invitations.renew({
    workspaceId: workspace.id,
    invitationId,
    tokenHash: ports.tokens.hashOf(token),
    senderId: session.person.id,
  });
  if (renewed === 'not-pending') return NOT_FOUND;
  return {
    kind: 'linked',
    invitation: listed(renewed, workspace.role, now),
    link: linkFor(ports.publicUrl, token),
  };
}

/** Revokes a pending invite, and the teams it held let go of it. */
export async function revokeInvitation(
  ports: InvitePorts,
  session: SignedIn,
  invitationId: string,
): Promise<{ kind: 'revoked' } | NotInTheWorkspace | NotAllowed | NotFound> {
  const found = await managedInvitation(ports, session, invitationId);
  if (found.kind !== 'found') return found;
  const revoked = await ports.invitations.revoke(found.workspace.id, invitationId);
  return revoked ? { kind: 'revoked' } : NOT_FOUND;
}

const NOT_ALLOWED: NotAllowed = { kind: 'not-allowed' };
const NOT_FOUND: NotFound = { kind: 'not-found' };
const LIMIT: Limit = { kind: 'limit' };

/** Whether a pending invite is past its expiry at `now` (`invitationState`'s `expired`). */
function hasExpired(invitation: InvitationRow, now: Date): boolean {
  return invitationState(invitation, now) === 'expired';
}

/** The link an invite's email holds: the web app's invite page, with the token. */
function linkFor(publicUrl: string, token: string): string {
  return `${publicUrl}/#/invite/${token}`;
}

/** An invitation as `role` sees it at `now`. */
function listed(invitation: InvitationRow, role: WorkspaceRole, now: Date): ListedInvitation {
  return {
    id: invitation.id,
    email: invitation.email,
    role: invitation.role,
    state: invitationState(invitation, now),
    senderName: invitation.senderName,
    expiresAt: invitation.expiresAt.toISOString(),
    emailStatus: invitation.emailStatus,
    canManage: mayManageInvitation(role, invitation.role),
  };
}

/**
 * An invite made or renewed, with its link, once its email is sent: with no mailer, `off` (as the
 * store left it) and nothing sent; with one, the email (reserved already, so it counts) goes and
 * its outcome is recorded, `sent` or `failed`, and the invite stands either way.
 */
async function sent<Kind extends string>(
  kind: Kind,
  ports: InvitePorts,
  made: {
    session: SignedIn;
    workspace: MyWorkspace;
    invitation: InvitationRow;
    token: string;
    now: Date;
  },
): Promise<Sent<Kind>> {
  const { session, workspace, token, now } = made;
  const link = linkFor(ports.publicUrl, token);
  let invitation = made.invitation;
  let email: InvitationEmailStatus = 'off';
  if (ports.mailer !== null) {
    const words = invitationEmail({
      senderName: session.person.name,
      workspaceName: workspace.name,
      role: invitation.role,
      link,
      expiresAt: invitation.expiresAt,
      webHost: new URL(ports.publicUrl).host,
    });
    email = await ports.mailer.send({
      to: invitation.email,
      ...words,
      // One send, once: a resend carries a new link, so a key of its own, which no two sends in
      // the same millisecond can share.
      idempotencyKey: `invitation-${invitation.id}-${ports.tokens.hashOf(token)}`,
    });
    const at = email === 'sent' ? now : null;
    await ports.invitations.recordEmail({ invitationId: invitation.id, status: email, at });
    invitation = { ...invitation, emailStatus: email, emailSentAt: at };
  }
  return { kind, invitation: listed(invitation, workspace.role, now), link, email };
}

/** The session's active workspace as the person sees it, or why there is none to act in. */
async function callerWorkspace(
  memberships: MembershipStore,
  session: SignedIn,
): Promise<{ kind: 'found'; workspace: MyWorkspace } | NotInTheWorkspace> {
  if (session.activeWorkspaceId === null) return { kind: 'no-workspace' };
  const workspace = await memberships.workspaceFor({
    workspaceId: session.activeWorkspaceId,
    userId: session.person.id,
  });
  return workspace ? { kind: 'found', workspace } : { kind: 'not-a-member' };
}

/**
 * A pending invite of the caller's workspace that the caller may manage: a member manages none
 * (`not-allowed`, before anything is read); an invite the workspace does not have, or one no
 * longer pending, is `not-found`; one to a role the caller may not act on is `not-allowed`
 * (`mayManageInvitation`: an admin never an owner's).
 */
async function managedInvitation(
  ports: InvitePorts,
  session: SignedIn,
  invitationId: string,
): Promise<
  | { kind: 'found'; workspace: MyWorkspace; invitation: InvitationRow }
  | NotInTheWorkspace
  | NotAllowed
  | NotFound
> {
  const found = await callerWorkspace(ports.memberships, session);
  if (found.kind !== 'found') return found;
  const { workspace } = found;
  if (mayInviteAs(workspace.role).length === 0) return NOT_ALLOWED;
  const invitation = await ports.invitations.find(workspace.id, invitationId);
  if (invitation === null || invitation.status !== 'pending') return NOT_FOUND;
  if (!mayManageInvitation(workspace.role, invitation.role)) return NOT_ALLOWED;
  return { kind: 'found', workspace, invitation };
}

/*
 * The person invited: what an invite link shows, accepting and declining (by the link, or by id
 * from their own list), and the invites they may accept. Whose an invite is is decided by the
 * person's address as their account holds it (as Google gave it) and whether it is verified, read
 * as stored now, never by anything the request says; the invite's own address is shown to anyone
 * else only masked (`maskEmail`). An invite link's token is its secret: the store finds the invite
 * by its hash, and a token a new link replaced finds none.
 */

/** What the invitee's use cases need: the stores, the token's hash, and a clock. */
export type InviteePorts = {
  memberships: MembershipStore;
  invitations: InvitationStore;
  tokens: InviteTokens;
  sessions: SessionStore;
  people: PeopleStore;
  clock: Clock;
};

/** The workspace an invite is to, as its invitee sees it before joining. */
export type InvitedWorkspace = { name: string; icon: WorkspaceIcon | null };

/** What an invite link shows to whoever holds it. */
export type InvitationPreview = {
  /** Where it stands now (`invitationState`). */
  state: InvitationState;
  workspace: InvitedWorkspace;
  senderName: string | null;
  role: WorkspaceRole;
  /** The invited address, masked (`maskEmail`). */
  invitedEmail: string;
  /** Whether it is for the person signed in (`isInvitedPerson`); null with nobody signed in. */
  forYou: boolean | null;
};

/** An invite the person may accept, as their own list shows it. */
export type MyInvitation = {
  id: string;
  workspace: InvitedWorkspace;
  senderName: string | null;
  role: WorkspaceRole;
  /** When it expires, as an ISO time. */
  expiresAt: string;
};

/** Which invite the person answers: by its link's token, or by its id from their own list. */
export type InvitationBy = { token: string } | { invitationId: string };

/** Why an answer to an invite changed nothing, with the invited address masked. */
export type InvitationRefusal =
  | { kind: 'for-another-email'; invitedEmail: string }
  | { kind: 'closed'; state: ClosedInvitationState }
  | { kind: 'not-found' };

/**
 * What the invite `token` opens, to whoever holds it: where it stands (closed ones included, so
 * the page can say so), the workspace, who sent it, the role, the invited address masked, and,
 * with someone signed in, whether it is theirs. A token no invite has (never one, or one a new
 * link replaced) is `not-found`.
 */
export async function previewInvitation(
  ports: InviteePorts,
  token: string,
  session: SignedIn | null,
): Promise<{ kind: 'found'; preview: InvitationPreview } | { kind: 'not-found' }> {
  const invitation = await ports.invitations.findByTokenHash(ports.tokens.hashOf(token));
  if (invitation === null) return { kind: 'not-found' };
  const forYou =
    session === null
      ? null
      : isInvitedPerson({ invitedEmail: invitation.email, person: await invitee(ports, session) });
  return {
    kind: 'found',
    preview: {
      state: invitationState(invitation, ports.clock.now()),
      workspace: invitedWorkspace(invitation),
      senderName: invitation.senderName,
      role: invitation.role,
      invitedEmail: maskEmail(invitation.email),
      forYou,
    },
  };
}

/**
 * Accepts an invite for the person signed in: once the store has made them a member (or found
 * them one), their session opens the workspace, which is answered as they see it. Refused, in
 * the order the store judges (`judgeAcceptance`): an invite no one has (`not-found`), one for
 * another or an unverified address (`for-another-email`, the invited one masked), and one that is
 * not pending (`closed`, with where it stands); nothing changes then. Someone taken out again
 * before their workspace is read is answered as an invite used up (`closed`, `accepted`).
 */
export async function acceptInvitation(
  ports: InviteePorts,
  session: SignedIn,
  by: InvitationBy,
): Promise<{ kind: 'joined'; workspace: MyWorkspace } | InvitationRefusal> {
  const answer = await ports.invitations.accept({
    by: keyOf(ports, by),
    person: await invitee(ports, session),
    at: ports.clock.now(),
  });
  if (answer.kind !== 'joined') return refused(answer);
  const workspace = await ports.memberships.workspaceFor({
    workspaceId: answer.workspaceId,
    userId: session.person.id,
  });
  if (workspace === null) return { kind: 'closed', state: 'accepted' };
  await ports.sessions.setActiveWorkspace({
    sessionId: session.sessionId,
    workspaceId: workspace.id,
  });
  return { kind: 'joined', workspace };
}

/**
 * Declines an invite for the person signed in, and the teams it held let go of it. Refused as
 * accepting is (`judgeDecline`), and nothing changes then.
 */
export async function declineInvitation(
  ports: InviteePorts,
  session: SignedIn,
  by: InvitationBy,
): Promise<{ kind: 'declined' } | InvitationRefusal> {
  const answer = await ports.invitations.decline({
    by: keyOf(ports, by),
    person: await invitee(ports, session),
    at: ports.clock.now(),
  });
  return answer.kind === 'declined' ? answer : refused(answer);
}

/**
 * The invites the person signed in may accept now, in every workspace, newest first: those to
 * their address that are pending (`invitationState`: not expired, and from a sender who may still
 * grant the role). None while their address is not verified, since none of them would be theirs
 * to accept.
 */
export async function listMyInvitations(
  ports: InviteePorts,
  session: SignedIn,
): Promise<{ kind: 'listed'; invitations: MyInvitation[] }> {
  const person = await invitee(ports, session);
  if (!person.emailVerified) return { kind: 'listed', invitations: [] };
  const now = ports.clock.now();
  const pending = await ports.invitations.pendingFor(person.email);
  return {
    kind: 'listed',
    invitations: pending
      .filter((invitation) => invitationState(invitation, now) === 'pending')
      .map((invitation) => ({
        id: invitation.id,
        workspace: invitedWorkspace(invitation),
        senderName: invitation.senderName,
        role: invitation.role,
        expiresAt: invitation.expiresAt.toISOString(),
      })),
  };
}

/** The person signed in as an invitation judges them: whether their address is verified now. */
async function invitee(ports: InviteePorts, session: SignedIn): Promise<Invitee> {
  const { id, email } = session.person;
  return { id, email, emailVerified: (await ports.people.addressOf(id))?.emailVerified === true };
}

/** The store's key for the invite a person names: a token only as its hash. */
function keyOf(ports: InviteePorts, by: InvitationBy): InvitationKey {
  return 'token' in by ? { tokenHash: ports.tokens.hashOf(by.token) } : by;
}

function invitedWorkspace(invitation: InvitationView): InvitedWorkspace {
  return { name: invitation.workspaceName, icon: invitation.workspaceIcon };
}

/** The store's refusal, with the invited address masked for the person who asked. */
function refused(answer: InvitationAnswerRefusal): InvitationRefusal {
  return answer.kind === 'for-another-email'
    ? { kind: 'for-another-email', invitedEmail: maskEmail(answer.invitedEmail) }
    : answer;
}
