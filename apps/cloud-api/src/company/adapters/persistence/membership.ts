import { and, eq, inArray, or } from 'drizzle-orm';
import type { Transaction } from './database.js';
import { dropInvitationTeams } from './invitationTeams.js';
import { slackPersonLinks } from './slackTables.js';
import { invitationTeams, teamMembers, teams } from './tables.js';

/**
 * Takes a person who left a workspace out of company's tables there, inside the transaction that
 * takes them out of accounts' `member` (accounts' `MembershipWrites.remove`, handed this as its
 * hook by the composition): their places in every team of the workspace and their Slack links
 * in it. So no team lists someone who is not in the workspace, and no Slack account acts as them
 * there; a failure anywhere in the transaction leaves both. Every team stays, the first one
 * included, even one they leave empty. Another workspace's places and links are its own.
 */
export async function leaveWorkspace(
  tx: Transaction,
  left: { workspaceId: string; personId: string },
): Promise<void> {
  const { workspaceId, personId } = left;
  await tx
    .delete(teamMembers)
    .where(and(eq(teamMembers.workspaceId, workspaceId), eq(teamMembers.personId, personId)));
  await tx
    .delete(slackPersonLinks)
    .where(
      and(eq(slackPersonLinks.workspaceId, workspaceId), eq(slackPersonLinks.personId, personId)),
    );
}

/**
 * Takes a person who joined a workspace by an invitation into company's tables there, inside the
 * transaction that makes them a member (accounts' `InvitationStore.accept`, handed this as its
 * hook by the composition). What was left of them there from an earlier stay goes first (their
 * places and Slack links, as `leaveWorkspace` takes them), so they come back with only their new
 * places: the first team and every team the invitation held, each once. Then the invitation's
 * holds go. The teams are locked (`FOR KEY SHARE`) until the transaction ends, so none is deleted
 * between the read and the place, and one deleted before (its hold went with it) is not among
 * them. A workspace with no first team is an error, which undoes the joining.
 */
export async function joinWorkspace(
  tx: Transaction,
  joined: { workspaceId: string; personId: string; invitationId: string },
): Promise<void> {
  const { workspaceId, personId, invitationId } = joined;
  await leaveWorkspace(tx, { workspaceId, personId });

  const held = tx
    .select({ teamId: invitationTeams.teamId })
    .from(invitationTeams)
    .where(
      and(
        eq(invitationTeams.workspaceId, workspaceId),
        eq(invitationTeams.invitationId, invitationId),
      ),
    );
  const places = await tx
    .select({ teamId: teams.teamId, first: teams.isFirst })
    .from(teams)
    .where(
      and(
        eq(teams.workspaceId, workspaceId),
        or(eq(teams.isFirst, true), inArray(teams.teamId, held)),
      ),
    )
    .for('key share');
  if (!places.some((place) => place.first)) {
    throw new Error(`Workspace ${workspaceId} has no first team.`);
  }

  await tx
    .insert(teamMembers)
    .values(places.map(({ teamId }) => ({ workspaceId, teamId, personId })))
    .onConflictDoNothing();
  await dropInvitationTeams(tx, { workspaceId, invitationId });
}
