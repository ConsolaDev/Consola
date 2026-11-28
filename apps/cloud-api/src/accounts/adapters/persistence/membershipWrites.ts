import { and, asc, eq, or } from 'drizzle-orm';
import type { MembershipWrites } from '../../application/ports.js';
import { wouldLeaveNoOwner } from '../../domain/memberRules.js';
import type { Database, Transaction } from './database.js';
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

/**
 * The workspace's owners and the person's own row, locked (`FOR UPDATE`) until the transaction
 * ends, in the order of their ids so two changes at once take them in the same order. A change
 * that waits on another's lock reads the rows as that one left them, since Postgres reads a
 * locked row again once it is free: an owner the other demoted is no longer among them.
 */
async function lockedRows(tx: Transaction, workspaceId: string, personId: string) {
  const rows = await tx
    .select({ userId: schema.member.userId, role: schema.member.role })
    .from(schema.member)
    .where(
      and(
        eq(schema.member.organizationId, workspaceId),
        or(eq(schema.member.role, 'owner'), eq(schema.member.userId, personId)),
      ),
    )
    .orderBy(asc(schema.member.id))
    .for('update');
  return {
    ownerIds: rows.filter((row) => row.role === 'owner').map((row) => row.userId),
    isMember: rows.some((row) => row.userId === personId),
  };
}

const ofThePerson = (workspaceId: string, personId: string) =>
  and(eq(schema.member.organizationId, workspaceId), eq(schema.member.userId, personId));

/**
 * Role changes and removals in Better Auth's `member` table, each in one transaction that holds
 * the workspace's owners and the person's row while it judges whether the change would leave the
 * workspace with no owner (`wouldLeaveNoOwner`). So two owners who demote or remove each other at
 * once leave one owner: the second change is judged on the rows the first left. A removal calls
 * `onLeft` inside the same transaction.
 *
 * Who may make a change is the use case's to judge, before it asks; these keep the workspace
 * owned whoever asks.
 */
export function createMembershipWrites(
  db: Database,
  hooks: MembershipHooks = {},
): MembershipWrites {
  return {
    changeRole({ workspaceId, personId, role }) {
      return db.transaction(async (tx) => {
        const { ownerIds, isMember } = await lockedRows(tx, workspaceId, personId);
        if (!isMember) return 'not-a-member' as const;
        if (wouldLeaveNoOwner(ownerIds, { personId, role })) return 'last-owner' as const;
        await tx.update(schema.member).set({ role }).where(ofThePerson(workspaceId, personId));
        return 'changed' as const;
      });
    },

    remove(left) {
      const { workspaceId, personId } = left;
      return db.transaction(async (tx) => {
        const { ownerIds, isMember } = await lockedRows(tx, workspaceId, personId);
        if (!isMember) return 'not-a-member' as const;
        if (wouldLeaveNoOwner(ownerIds, { personId, role: null })) return 'last-owner' as const;
        await tx.delete(schema.member).where(ofThePerson(workspaceId, personId));
        await hooks.onLeft?.(tx, { workspaceId, personId });
        return 'removed' as const;
      });
    },
  };
}
