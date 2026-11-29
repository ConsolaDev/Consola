import type { WorkspaceRole } from '../../shared/workspaceRole.js';
import type { Region } from '../domain/region.js';
import type { MyWorkspace, NewWorkspace, Workspace, WorkspaceMember } from '../domain/workspace.js';
import type { WorkspaceIcon } from '../domain/workspaceIcon.js';

// What the use cases need from the world outside, each implemented by an adapter.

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
  /** Whether the person's email is verified, as stored now; null when there is no such person. */
  emailVerified(userId: string): Promise<boolean | null>;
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

/** Sends an invitation's email. `failed` covers every way it did not go; nothing throws. */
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
