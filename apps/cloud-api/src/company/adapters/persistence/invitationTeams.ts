import { and, eq, inArray } from 'drizzle-orm';
import type { Transaction } from './database.js';
import { invitationTeams, teams } from './tables.js';

/**
 * Holds the teams an invitation puts the person in, inside the transaction that makes the
 * invitation (accounts' `InvitationStore.create`, handed this as its hook by the composition).
 * Each team is held once, whatever the list repeats, the first team included. Every id must be a
 * team of the invitation's workspace, or nothing is held and the answer is `unknown-team`, which
 * undoes the invitation too. The teams are locked (`FOR KEY SHARE`) until the transaction ends, so
 * none is deleted between the check and the hold.
 */
export async function holdInvitationTeams(
  tx: Transaction,
  held: { workspaceId: string; invitationId: string; teamIds: readonly string[] },
): Promise<'held' | 'unknown-team'> {
  const { workspaceId, invitationId } = held;
  const teamIds = [...new Set(held.teamIds)];
  if (teamIds.length === 0) return 'held';

  const found = await tx
    .select({ id: teams.teamId })
    .from(teams)
    .where(and(eq(teams.workspaceId, workspaceId), inArray(teams.teamId, teamIds)))
    .for('key share');
  if (found.length !== teamIds.length) return 'unknown-team';

  await tx
    .insert(invitationTeams)
    .values(teamIds.map((teamId) => ({ workspaceId, invitationId, teamId })))
    .onConflictDoNothing();
  return 'held';
}

/**
 * Lets go of every team an invitation held, inside the transaction that closes it without anyone
 * joining (a revoke, handed this as its hook by the composition). Another workspace's holds are
 * its own.
 */
export async function dropInvitationTeams(
  tx: Transaction,
  closed: { workspaceId: string; invitationId: string },
): Promise<void> {
  await tx
    .delete(invitationTeams)
    .where(
      and(
        eq(invitationTeams.workspaceId, closed.workspaceId),
        eq(invitationTeams.invitationId, closed.invitationId),
      ),
    );
}
