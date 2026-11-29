import type { WorkspaceRole } from '../../shared/workspaceRole.js';
import type { MemberActions } from '../domain/memberRules.js';
import { mayChangeRoleTo, mayInviteAs, mayManage, memberActions } from '../domain/memberRules.js';
import type { SignedIn } from '../domain/person.js';
import type { MyWorkspace, WorkspaceMember } from '../domain/workspace.js';
import type {
  Departures,
  MembershipStore,
  MembershipWriteRefusal,
  MembershipWrites,
  SessionStore,
} from './ports.js';
import { workspaceForNewSession } from './workspaces.js';

/** A member with what the caller may do with them. */
export type ListedMember = WorkspaceMember & { actions: MemberActions };

/**
 * A workspace's members as one of them sees the list: each with what they may do with them, and
 * whether, and as which roles, they may invite someone.
 */
export type MembersList = {
  members: ListedMember[];
  canInvite: boolean;
  inviteRoles: WorkspaceRole[];
};

/** Why a change to the active workspace's members was not made, before anything was written. */
type NotInTheWorkspace = { kind: 'no-workspace' } | { kind: 'not-a-member' };

/** Why a change to another member was not made, judged on what was read or at the write. */
type ChangeRefused = { kind: 'not-a-member' | 'member-not-found' | 'not-allowed' | 'last-owner' };

/**
 * The members of the session's active workspace, with their roles, in the order they joined.
 * Every member may see them: a person's teammates are the people they share the workspace with.
 * A session that names no workspace is `no-workspace`; one that names a workspace the person is
 * not in (any more, or ever), or one that is not there, is `not-a-member`, and lists no one.
 */
export async function listActiveWorkspaceMembers(
  memberships: MembershipStore,
  session: SignedIn,
): Promise<({ kind: 'listed' } & MembersList) | NotInTheWorkspace> {
  const found = await callerWorkspace(memberships, session);
  if (found.kind !== 'found') return found;
  const { workspace } = found;
  const members = await memberships.membersOf(workspace.id);
  const ownerCount = members.filter((member) => member.role === 'owner').length;
  const caller = { personId: session.person.id, role: workspace.role };
  const inviteRoles = [...mayInviteAs(workspace.role)];
  return {
    kind: 'listed',
    members: members.map((member) => ({
      ...member,
      actions: memberActions(caller, member, ownerCount),
    })),
    canInvite: inviteRoles.length > 0,
    inviteRoles,
  };
}

/**
 * Gives a member of the session's active workspace another role. The caller's role and the
 * member's are read from the database, never from the request, and the caller may give only a
 * role `mayChangeRoleTo` allows (`not-allowed` otherwise). Someone not in the workspace is
 * `member-not-found`. A change that would leave the workspace with no owner is `last-owner`.
 * The write judges both again on the rows as they are when it is written (`MembershipWrites`),
 * so a role another change has moved since this read counts as it is now, and two owners
 * demoting each other at once leave one. Answers the members as the caller now sees them.
 */
export async function changeMemberRole(
  stores: { memberships: MembershipStore; membershipWrites: MembershipWrites },
  session: SignedIn,
  personId: string,
  request: { role: WorkspaceRole },
): Promise<({ kind: 'changed' } & MembersList) | NotInTheWorkspace | ChangeRefused> {
  const found = await callerAndMember(stores.memberships, session, personId);
  if (found.kind !== 'found') return found;
  const { workspace, member } = found;
  if (!mayChangeRoleTo(workspace.role, member.role).includes(request.role)) {
    return { kind: 'not-allowed' };
  }

  const changed = await stores.membershipWrites.changeRole({
    workspaceId: workspace.id,
    personId,
    role: request.role,
    by: session.person.id,
  });
  if (changed !== 'changed') return refusedAtTheWrite(changed);
  return listedAs('changed', stores.memberships, session);
}

/**
 * Takes a member out of the session's active workspace, with their places in its teams and
 * their Slack links there, then ends their cloud sessions there (`Departures`). Only someone who
 * may act on them may (`mayManage`); nobody removes themselves (`not-allowed`: they leave
 * instead). Someone not in the workspace is `member-not-found`, and the last owner is
 * `last-owner`. The write judges again on the rows as they are when it is written, as a role
 * change does. Answers the members as the caller now sees them.
 */
export async function removeMember(
  stores: {
    memberships: MembershipStore;
    membershipWrites: MembershipWrites;
    departures: Departures;
  },
  session: SignedIn,
  personId: string,
): Promise<({ kind: 'removed' } & MembersList) | NotInTheWorkspace | ChangeRefused> {
  const found = await callerAndMember(stores.memberships, session, personId);
  if (found.kind !== 'found') return found;
  const { workspace, member } = found;
  if (personId === session.person.id || !mayManage(workspace.role, member.role)) {
    return { kind: 'not-allowed' };
  }

  const removed = await stores.membershipWrites.remove({
    workspaceId: workspace.id,
    personId,
    by: session.person.id,
  });
  if (removed !== 'removed') return refusedAtTheWrite(removed);
  await stores.departures.left({ workspaceId: workspace.id, personId });
  return listedAs('removed', stores.memberships, session);
}

/**
 * Takes the person out of their session's active workspace, as a removal does (`removeMember`),
 * unless they are its last owner (`last-owner`). Their session then opens the workspace a new
 * one would (`defaultActiveWorkspace`, of those they are still in), or none, which is the answer.
 */
export async function leaveWorkspace(
  stores: {
    memberships: MembershipStore;
    membershipWrites: MembershipWrites;
    sessions: SessionStore;
    departures: Departures;
  },
  session: SignedIn,
): Promise<
  { kind: 'left'; workspace: MyWorkspace | null } | NotInTheWorkspace | { kind: 'last-owner' }
> {
  const found = await callerWorkspace(stores.memberships, session);
  if (found.kind !== 'found') return found;
  const workspaceId = found.workspace.id;
  const personId = session.person.id;

  const removed = await stores.membershipWrites.remove({ workspaceId, personId, by: personId });
  if (removed === 'last-owner') return { kind: 'last-owner' };
  // Anyone may take themselves out (`mayTakeOut`), so the one other refusal is that they are out.
  if (removed !== 'removed') return { kind: 'not-a-member' };
  await stores.departures.left({ workspaceId, personId });

  const next = await workspaceForNewSession(stores, personId);
  await stores.sessions.setActiveWorkspace({ sessionId: session.sessionId, workspaceId: next });
  const workspace =
    next === null
      ? null
      : await stores.memberships.workspaceFor({ workspaceId: next, userId: personId });
  return { kind: 'left', workspace };
}

/**
 * A change to another member the write refused, on the rows it locked: the caller out of the
 * workspace by then is `not-a-member`, the member out of it `member-not-found`.
 */
function refusedAtTheWrite(refusal: MembershipWriteRefusal): ChangeRefused {
  switch (refusal) {
    case 'caller-not-a-member':
      return { kind: 'not-a-member' };
    case 'not-a-member':
      return { kind: 'member-not-found' };
    case 'not-allowed':
      return { kind: 'not-allowed' };
    case 'last-owner':
      return { kind: 'last-owner' };
  }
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

/** The caller's workspace and the member a change is for, with each one's role as stored. */
async function callerAndMember(
  memberships: MembershipStore,
  session: SignedIn,
  personId: string,
): Promise<
  | { kind: 'found'; workspace: MyWorkspace; member: { role: WorkspaceRole } }
  | NotInTheWorkspace
  | { kind: 'member-not-found' }
> {
  const found = await callerWorkspace(memberships, session);
  if (found.kind !== 'found') return found;
  const member = await memberships.workspaceFor({
    workspaceId: found.workspace.id,
    userId: personId,
  });
  if (!member) return { kind: 'member-not-found' };
  return { kind: 'found', workspace: found.workspace, member };
}

/**
 * The members as the caller sees them once a change is written, under `kind`. A caller no longer
 * in the workspace by then (another change took them out meanwhile) is `not-a-member`.
 */
async function listedAs<const Kind extends string>(
  kind: Kind,
  memberships: MembershipStore,
  session: SignedIn,
): Promise<({ kind: Kind } & MembersList) | NotInTheWorkspace> {
  const listed = await listActiveWorkspaceMembers(memberships, session);
  if (listed.kind !== 'listed') return listed;
  const { kind: _listed, ...list } = listed;
  return { kind, ...list };
}
