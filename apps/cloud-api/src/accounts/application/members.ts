import type { SignedIn } from '../domain/person.js';
import type { WorkspaceRole } from '../../shared/workspaceRole.js';
import type { MemberActions } from '../domain/memberRules.js';
import { mayInviteAs, memberActions } from '../domain/memberRules.js';
import type { WorkspaceMember } from '../domain/workspace.js';
import type { MembershipStore } from './ports.js';

/** A member with what the caller may do with them. */
export type ListedMember = WorkspaceMember & { actions: MemberActions };

/**
 * The members of the session's active workspace, with their roles, in the order they joined.
 * Every member may see them: a person's teammates are the people they share the workspace with.
 * A session that names no workspace is `no-workspace`; one that names a workspace the person is
 * not in (any more, or ever), or one that is not there, is `not-a-member`, and lists no one.
 */
export async function listActiveWorkspaceMembers(
  memberships: MembershipStore,
  session: SignedIn,
): Promise<
  | {
      kind: 'listed';
      members: ListedMember[];
      canInvite: boolean;
      inviteRoles: WorkspaceRole[];
    }
  | { kind: 'no-workspace' }
  | { kind: 'not-a-member' }
> {
  const { person, activeWorkspaceId } = session;
  if (activeWorkspaceId === null) return { kind: 'no-workspace' };
  const workspace = await memberships.workspaceFor({
    workspaceId: activeWorkspaceId,
    userId: person.id,
  });
  if (!workspace) return { kind: 'not-a-member' };
  const members = await memberships.membersOf(workspace.id);
  const ownerCount = members.filter((member) => member.role === 'owner').length;
  const caller = { personId: person.id, role: workspace.role };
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
