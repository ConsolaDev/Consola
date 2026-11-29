import { and, asc, eq, inArray, or, sql } from 'drizzle-orm';
import type { MembershipWriteRefusal, MembershipWrites } from '../../application/ports.js';
import { mayChangeRoleTo, mayTakeOut, wouldLeaveNoOwner } from '../../domain/memberRules.js';
import type { WorkspaceRole } from '../../../shared/workspaceRole.js';
import type { Database, Transaction } from './database.js';
import type { InvitationHooks } from './invitationStore.js';
import { roleOf } from './roleOf.js';
import { schema } from './schema.js';

/** Who left a workspace, as `onLeft` is told of it. */
export type LeftWorkspace = { workspaceId: string; personId: string };

export type MembershipHooks = {
  /**
   * Runs inside the transaction that takes a person out of a workspace, after their `member` row
   * is gone, so what it writes commits with the removal or not at all: the composition hands in
   * the company part's side of it (their places in the workspace's teams, their Slack links).
   * One that throws undoes the removal, and `remove` rejects with its error.
   */
  onLeft?: (tx: Transaction, left: LeftWorkspace) => Promise<void>;
};

/** What a removal also needs: to tell company of the invitations it cancels. */
export type RemovalHooks = MembershipHooks & Pick<InvitationHooks, 'onInvitationClosed'>;

/**
 * Cancels the pending invitations to the person's address in the workspace, in the removal's
 * transaction: one made in the gap before they joined would otherwise bring them back after it.
 */
async function cancelInvitationsTo(
  tx: Transaction,
  workspaceId: string,
  personId: string,
  hooks: RemovalHooks,
): Promise<void> {
  const [person] = await tx
    .select({ email: schema.user.email })
    .from(schema.user)
    .where(eq(schema.user.id, personId));
  if (!person) return;
  const canceled = await tx
    .update(schema.invitation)
    .set({ status: 'canceled' })
    .where(
      and(
        eq(schema.invitation.organizationId, workspaceId),
        eq(schema.invitation.status, 'pending'),
        eq(sql`lower(${schema.invitation.email})`, person.email.toLowerCase()),
      ),
    )
    .returning({ id: schema.invitation.id });
  for (const { id } of canceled) {
    await hooks.onInvitationClosed?.(tx, { workspaceId, invitationId: id });
  }
}

/** The facts a change is judged on, as the locked rows hold them. */
type Locked = {
  ownerIds: string[];
  /** The asker's role, or null when they are not in the workspace. */
  callerRole: WorkspaceRole | null;
  /** The person's role, or null when they are not in the workspace. */
  targetRole: WorkspaceRole | null;
};

/**
 * The workspace's owners, the person's row and the asker's, locked (`FOR UPDATE`) until the
 * transaction ends, in the order of their ids so two changes at once take them in the same order
 * and neither waits on the other in a circle. A change that waits on another's lock reads the rows
 * as that one left them, since Postgres reads a locked row again once it is free: an owner the
 * other demoted is no longer among the owners, and a role the other changed is read as it is now.
 */
async function lockedRows(
  tx: Transaction,
  workspaceId: string,
  ids: { personId: string; by: string },
): Promise<Locked> {
  const rows = await tx
    .select({ userId: schema.member.userId, role: schema.member.role })
    .from(schema.member)
    .where(
      and(
        eq(schema.member.organizationId, workspaceId),
        or(eq(schema.member.role, 'owner'), inArray(schema.member.userId, [ids.personId, ids.by])),
      ),
    )
    .orderBy(asc(schema.member.id))
    .for('update');
  const roleOfPerson = (userId: string) => {
    const row = rows.find((each) => each.userId === userId);
    return row ? roleOf({ slug: workspaceId, role: row.role }) : null;
  };
  return {
    ownerIds: rows.filter((row) => row.role === 'owner').map((row) => row.userId),
    callerRole: roleOfPerson(ids.by),
    targetRole: roleOfPerson(ids.personId),
  };
}

/**
 * What stops a change, judged on the locked rows, in the order `MembershipWrites` names: the
 * asker or the person not in the workspace, the workspace left with no owner (whoever asks, so
 * two owners demoting each other at once get one change and one `last-owner`, whichever goes
 * first), and an asker who may not make it. Null when nothing does.
 */
function refusal(
  locked: Locked,
  change: { personId: string; by: string; role: WorkspaceRole | null },
  may: (caller: WorkspaceRole, target: WorkspaceRole) => boolean,
): MembershipWriteRefusal | null {
  const { callerRole, targetRole, ownerIds } = locked;
  if (callerRole === null) return 'caller-not-a-member';
  if (targetRole === null) return 'not-a-member';
  if (wouldLeaveNoOwner(ownerIds, { personId: change.personId, role: change.role })) {
    return 'last-owner';
  }
  if (!may(callerRole, targetRole)) return 'not-allowed';
  return null;
}

const ofThePerson = (workspaceId: string, personId: string) =>
  and(eq(schema.member.organizationId, workspaceId), eq(schema.member.userId, personId));

/**
 * Role changes and removals in Better Auth's `member` table, each in one transaction that locks
 * the workspace's owners, the person's row and the asker's, and judges on them as they are at the
 * write: who may make the change (`mayChangeRoleTo`, `mayTakeOut`) and whether it would leave the
 * workspace with no owner (`wouldLeaveNoOwner`). The use case judges the same rules on what it
 * read first, for its answers; these hold them whatever changed since. So an admin whose change
 * was judged on a member's role is refused once an owner has made that member an owner, and two
 * owners who demote or remove each other at once leave one owner. A removal calls `onLeft` inside
 * the same transaction, and cancels the pending invitations to the person's address there.
 */
export function createMembershipWrites(
  db: Database,
  hooks: RemovalHooks = {},
): MembershipWrites {
  return {
    changeRole({ workspaceId, personId, role, by }) {
      return db.transaction(async (tx) => {
        const locked = await lockedRows(tx, workspaceId, { personId, by });
        const refused = refusal(locked, { personId, by, role }, (caller, target) =>
          mayChangeRoleTo(caller, target).includes(role),
        );
        if (refused) return refused;
        await tx.update(schema.member).set({ role }).where(ofThePerson(workspaceId, personId));
        return 'changed' as const;
      });
    },

    remove({ workspaceId, personId, by }) {
      return db.transaction(async (tx) => {
        const locked = await lockedRows(tx, workspaceId, { personId, by });
        const refused = refusal(locked, { personId, by, role: null }, (caller, target) =>
          mayTakeOut({ personId: by, role: caller }, { id: personId, role: target }),
        );
        if (refused) return refused;
        await tx.delete(schema.member).where(ofThePerson(workspaceId, personId));
        await hooks.onLeft?.(tx, { workspaceId, personId });
        await cancelInvitationsTo(tx, workspaceId, personId, hooks);
        return 'removed' as const;
      });
    },
  };
}
