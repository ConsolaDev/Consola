import type { WorkspaceRole } from '../../shared/workspaceRole.js';

/**
 * Who may do what with the people in a workspace. Pure: the routes and the use cases ask these,
 * and the members answer carries their answers so the web app never reads a role to decide.
 */

/** The roles `role` may invite someone as: up to its own, and none for a member. */
export function mayInviteAs(role: WorkspaceRole): readonly WorkspaceRole[] {
  if (role === 'owner') return ['owner', 'admin', 'member'];
  if (role === 'admin') return ['admin', 'member'];
  return [];
}

/**
 * Whether `caller` may act on someone who is, or is invited as, `target`: an owner on anyone, an
 * admin on anyone but an owner, a member on no one. Removing a member and resending or revoking
 * an invitation are both this rule.
 */
export function mayManage(caller: WorkspaceRole, target: WorkspaceRole): boolean {
  if (caller === 'owner') return true;
  return caller === 'admin' && target !== 'owner';
}

/** Whether `caller` may resend or revoke an invitation to `invited`'s role: not an admin an owner's. */
export function mayManageInvitation(caller: WorkspaceRole, invited: WorkspaceRole): boolean {
  return mayManage(caller, invited);
}

/**
 * The roles `caller` may give someone who is `target` now: none unless they may act on them
 * (`mayManage`), and never one above the caller's own. Whether the change would leave the
 * workspace with no owner is decided apart (`wouldLeaveNoOwner`), over the rows as they are when
 * it is written.
 */
export function mayChangeRoleTo(
  caller: WorkspaceRole,
  target: WorkspaceRole,
): readonly WorkspaceRole[] {
  return mayManage(caller, target) ? mayInviteAs(caller) : [];
}

/**
 * Whether `caller` may take `member` out of the workspace: themselves, which is leaving, or
 * someone they may act on (`mayManage`). Whether it would leave the workspace with no owner is
 * decided apart (`wouldLeaveNoOwner`).
 */
export function mayTakeOut(
  caller: { personId: string; role: WorkspaceRole },
  member: { id: string; role: WorkspaceRole },
): boolean {
  return caller.personId === member.id || mayManage(caller.role, member.role);
}

/** What the caller may do with one member's row. */
export type MemberActions = { roles: WorkspaceRole[]; remove: boolean; leave: boolean };

/**
 * What `caller` may do with `member`: the roles they may set them to (none on the last owner,
 * whoever asks), whether they may remove them, and whether it is the caller's own row to leave
 * (not the last owner's).
 */
export function memberActions(
  caller: { personId: string; role: WorkspaceRole },
  member: { id: string; role: WorkspaceRole },
  ownerCount: number,
): MemberActions {
  const self = caller.personId === member.id;
  const lastOwner = member.role === 'owner' && ownerCount === 1;
  return {
    roles: lastOwner ? [] : [...mayChangeRoleTo(caller.role, member.role)],
    remove: !self && mayManage(caller.role, member.role),
    leave: self && !lastOwner,
  };
}

/**
 * Whether making `change` would leave the workspace with no owner. `role: null` is the person
 * leaving or being removed.
 */
export function wouldLeaveNoOwner(
  ownerIds: readonly string[],
  change: { personId: string; role: WorkspaceRole | null },
): boolean {
  const owners = new Set(ownerIds);
  if (change.role === 'owner') owners.add(change.personId);
  else owners.delete(change.personId);
  return owners.size === 0;
}
