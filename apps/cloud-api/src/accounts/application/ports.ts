import type { WorkspaceRole } from '../../shared/workspaceRole.js';
import type {
  ClosedInvitationState,
  InvitationEmailStatus,
  InvitationStatus,
} from '../domain/invitation.js';
import type { Preferences, Theme } from '../domain/preferences.js';
import type { Region } from '../domain/region.js';
import type { MyWorkspace, NewWorkspace, Workspace, WorkspaceMember } from '../domain/workspace.js';
import type { WorkspaceIcon } from '../domain/workspaceIcon.js';

// What the use cases need from the world outside, each implemented by an adapter.

/** What accounts says happened: ids and kinds as fields, a failure's cause as `err`. */
export type LogFields = Readonly<Record<string, unknown>>;

/**
 * Where accounts says what happened, one line per event, filled by the ring's one logger. A field
 * is an id, a kind or a count, and a caught error is `err`; never an address, a code, a token or
 * a config.
 */
export type Log = {
  debug(message: string, fields?: LogFields): void;
  info(message: string, fields?: LogFields): void;
  warn(message: string, fields?: LogFields): void;
  error(message: string, fields?: LogFields): void;
  child(fields: LogFields): Log;
};

export type WorkspaceStore = {
  /**
   * Makes the workspace in `region` and its first member, together with whatever the rest of the
   * app opens for a new workspace, or none of them. A slug that any workspace has is
   * `slug-taken`, and then nothing is written. A failure part-way writes nothing either, and
   * rejects.
   */
  create(
    workspace: NewWorkspace & { region: Region },
    firstMember: { userId: string; role: WorkspaceRole },
  ): Promise<{ kind: 'created'; workspace: Workspace } | { kind: 'slug-taken' }>;
  /** Sets the workspace's icon, or clears it (null), and nothing else on the row. */
  setIcon(change: { workspaceId: string; icon: WorkspaceIcon | null }): Promise<void>;
};

export type MembershipStore = {
  /** The workspace as this person sees it, or null when they are not in it or it is not there. */
  workspaceFor(ids: { workspaceId: string; userId: string }): Promise<MyWorkspace | null>;
  /** Every workspace the person is in, in the order they joined. */
  workspacesOf(userId: string): Promise<MyWorkspace[]>;
  /** Every member of the workspace, with their role, in the order they joined. */
  membersOf(workspaceId: string): Promise<WorkspaceMember[]>;
};

/**
 * Changes to who is in a workspace and as what, each asked `by` someone. Each is one transaction
 * that locks the workspace's owners, the person's row and the asker's row, then judges on those
 * rows as they are at the write: who may make the change (`mayChangeRoleTo`, `mayTakeOut`) and
 * whether it would leave the workspace with no owner (`wouldLeaveNoOwner`). So a change judged
 * on roles another change has since moved is judged again on the roles it finds, and two changes
 * at once never leave a workspace without an owner: the second is judged on what the first left.
 *
 * Each answers, in this order: `caller-not-a-member` when the asker is not in the workspace,
 * `not-a-member` when the person is not, `last-owner` when the change would leave it with no
 * owner (whoever asks), `not-allowed` when the asker may not make it, and nothing changes then.
 */
export type MembershipWrites = {
  /** Gives the person `role` in the workspace. */
  changeRole(change: {
    workspaceId: string;
    personId: string;
    role: WorkspaceRole;
    by: string;
  }): Promise<'changed' | MembershipWriteRefusal>;
  /**
   * Takes the person out of the workspace, together with whatever the rest of the app keeps of
   * them there (their places in its teams, their Slack links), or none of it: someone the asker
   * may act on, or the asker themselves, who leaves. A failure part-way changes nothing, and
   * rejects.
   */
  remove(ids: {
    workspaceId: string;
    personId: string;
    by: string;
  }): Promise<'removed' | MembershipWriteRefusal>;
};

/** Why `MembershipWrites` made no change, judged on the rows it locked. */
export type MembershipWriteRefusal =
  | 'caller-not-a-member'
  | 'not-a-member'
  | 'last-owner'
  | 'not-allowed';

/**
 * What the rest of the app does once someone is out of a workspace, after their removal (or
 * their leaving) is written: it ends their cloud sessions there. It never rejects: a failure is
 * the adapter's to log, and the removal stands.
 */
export type Departures = {
  left(ids: { workspaceId: string; personId: string }): Promise<void>;
};

export type SessionStore = {
  /** Makes the workspace the session's active one, or leaves it with none (null). */
  setActiveWorkspace(ids: { sessionId: string; workspaceId: string | null }): Promise<void>;
  /** The active workspace of the person's most recently used session that has one, if any. */
  lastActiveWorkspace(userId: string): Promise<string | null>;
};

export type PeopleStore = {
  /** The person's address and whether it is verified, as stored now; null for no such person. */
  addressOf(userId: string): Promise<{ email: string; emailVerified: boolean } | null>;
};

/** A person's own settings, kept on their account rather than in any workspace. */
export type PreferencesStore = {
  /** The person's settings as stored now, or `DEFAULT_PREFERENCES` for a setting never chosen. */
  of(userId: string): Promise<Preferences>;
  /** Keeps the theme the person chose, in place of any before it, and nothing else. */
  setTheme(change: { userId: string; theme: Theme }): Promise<void>;
};

export type HealthProbe = {
  /** Whether the database answers a query, never throwing when it does not. */
  databaseAnswers(): Promise<boolean>;
};

/** An invitation's secret token: made once, kept only as its hash. */
export type InviteTokens = {
  newToken(): string;
  /** The SHA-256 of the token, in hex: what the database keeps. */
  hashOf(token: string): string;
};

/**
 * Sends an email: an invitation, or a sign-in code. `failed` covers every way it did not go;
 * nothing throws.
 */
export type InvitationMailer = {
  send(message: {
    to: string;
    subject: string;
    text: string;
    html: string;
    idempotencyKey: string;
  }): Promise<'sent' | 'failed'>;
};

export type Clock = { now(): Date };

/** An invitation as Better Auth's `invitation` row holds it, its token aside (only its hash). */
export type Invitation = {
  id: string;
  workspaceId: string;
  /** Trimmed and lowercase (`normaliseEmail`). */
  email: string;
  role: WorkspaceRole;
  status: InvitationStatus;
  expiresAt: Date;
  createdAt: Date;
  /** Who sent it last: who made it, or who last resent it or made a new link for it. */
  senderId: string;
  emailStatus: InvitationEmailStatus;
  emailSentAt: Date | null;
};

/**
 * An invitation with what is read beside it: its sender's name, and their role in its workspace
 * now (null once they are out of it), which decides whether it can still be accepted.
 */
export type InvitationRow = Invitation & {
  senderName: string | null;
  senderRole: WorkspaceRole | null;
};

/** An invitation with the workspace it is to, as the person invited sees it: its name and icon. */
export type InvitationView = InvitationRow & {
  workspaceName: string;
  workspaceIcon: WorkspaceIcon | null;
};

/** Which invitation an invitee answers: by its id, or by its link's token, as its hash. */
export type InvitationKey = { invitationId: string } | { tokenHash: string };

/**
 * Who answers an invitation: their id, their address as their account holds it (as Google gave
 * it), and whether it is verified, as stored now.
 */
export type Invitee = { id: string; email: string; emailVerified: boolean };

/** Why an invitee's answer changed nothing, of what both answers share. */
export type InvitationAnswerRefusal =
  | { kind: 'for-another-email'; invitedEmail: string }
  | { kind: 'closed'; state: ClosedInvitationState }
  | { kind: 'not-found' };

/**
 * A workspace's invitations in Better Auth's `invitation` table, and the log of their emails
 * (`invitation_send`). Every call that names an invitation names its workspace too, and an
 * invitation of another workspace is one the store does not have.
 *
 * An email is reserved before anyone sends it: the change it goes with (`create` with
 * `reserveEmail`, or `renewWithEmail`) logs it in its own transaction, judged by the send limits
 * (`sendLimitReached`) on the emails logged in the last `INVITE_LIMITS.windowMs` (from the sender
 * in any workspace, in the workspace, and to the address in the workspace, revoked invites
 * included), under locks for the sender and the workspace. So however many ask at once, no more
 * pass than the limits leave, and one refused (`limit`) changes nothing. An email reserved
 * counts whether the mailer then sends it or not.
 */
export type InvitationStore = {
  /**
   * Makes a pending invitation and holds `teamIds` for it (the teams the person joins with it),
   * in one transaction, with its first email reserved when `reserveEmail` is set (`limit` past a
   * send limit, judged first). A team that is not one of the workspace's is `unknown-team`. An
   * address the workspace has a pending invitation for already, expired or not, whatever its
   * case, is `already-invited`, with that invitation. Any answer but `created` writes nothing.
   */
  create(
    invitation: {
      workspaceId: string;
      email: string;
      role: WorkspaceRole;
      senderId: string;
      tokenHash: string;
      expiresAt: Date;
      at: Date;
      reserveEmail: boolean;
    },
    teamIds: readonly string[],
  ): Promise<
    | { kind: 'created'; invitation: InvitationRow }
    | { kind: 'already-invited'; invitation: InvitationRow }
    | { kind: 'unknown-team' }
    | { kind: 'limit' }
  >;
  /** The workspace's pending invitations, expired ones included, newest first. */
  pendingOf(workspaceId: string): Promise<InvitationRow[]>;
  /** One invitation of the workspace, whatever its status, or null. */
  find(workspaceId: string, invitationId: string): Promise<InvitationRow | null>;
  /**
   * Gives a pending invitation a new token (so the earlier link stops working) and a new sender,
   * and a new expiry only when one is given, in one write that also turns its email `off`: no
   * email carries the new link. One no longer pending is `not-pending`.
   */
  renew(change: {
    workspaceId: string;
    invitationId: string;
    tokenHash: string;
    senderId: string;
    expiresAt?: Date;
  }): Promise<InvitationRow | 'not-pending'>;
  /**
   * Renews a pending invitation as `renew` does, with a new expiry, and reserves the email that
   * carries its new link, in one transaction: `limit` past a send limit, and nothing changes.
   */
  renewWithEmail(change: {
    workspaceId: string;
    invitationId: string;
    tokenHash: string;
    senderId: string;
    expiresAt: Date;
    at: Date;
  }): Promise<InvitationRow | 'not-pending' | 'limit'>;
  /** Records how the invitation's email went, and when it went (null when it did not). */
  recordEmail(entry: {
    invitationId: string;
    status: InvitationEmailStatus;
    at: Date | null;
  }): Promise<void>;
  /** How many of the workspace's invitations are pending and not yet expired at `now`. */
  pendingCount(workspaceId: string, now: Date): Promise<number>;
  /** Whether someone with this address (any case) is a member of the workspace. */
  isMember(workspaceId: string, email: string): Promise<boolean>;
  /**
   * Revokes a pending invitation (Better Auth's `canceled`), and lets go of the teams it held, in
   * one transaction. False when the workspace has no pending invitation with that id.
   */
  revoke(workspaceId: string, invitationId: string): Promise<boolean>;

  // What the invitee reads and answers. These name no workspace: the invitation names its own.

  /** The invitation whose token has this hash, whatever its status, or null. */
  findByTokenHash(tokenHash: string): Promise<InvitationView | null>;
  /** The invitation with this id, in any workspace, whatever its status, or null. */
  findById(invitationId: string): Promise<InvitationView | null>;
  /**
   * Every pending invitation to the address (any case), in any workspace, expired ones included,
   * newest first.
   */
  pendingFor(email: string): Promise<InvitationView[]>;
  /**
   * Accepts the invitation for the person, in one transaction that locks it, so two answers to
   * it at once take turns, and holds its sender's role and the person's membership until it
   * ends: judged by `judgeAcceptance` on where the invitation stands at `at`
   * (`invitationState`). Someone who joins is made a member with the invited role, the
   * invitation is accepted, and the rest of the app takes them in (their teams), in the same
   * transaction; a member already is answered as joined, and a pending invitation of theirs is
   * accepted and lets go of its teams. A token a new link replaced finds no invitation. Any
   * answer but `joined` writes nothing; a failure part-way writes nothing, and rejects.
   */
  accept(entry: {
    by: InvitationKey;
    person: Invitee;
    at: Date;
  }): Promise<{ kind: 'joined'; workspaceId: string } | InvitationAnswerRefusal>;
  /**
   * Declines the invitation for the person (Better Auth's `rejected`), and lets go of the teams
   * it held, in one transaction that locks it, judged by `judgeDecline` on where it stands at
   * `at`. Any answer but `declined` writes nothing.
   */
  decline(entry: {
    by: InvitationKey;
    person: Invitee;
    at: Date;
  }): Promise<{ kind: 'declined' } | InvitationAnswerRefusal>;
};
