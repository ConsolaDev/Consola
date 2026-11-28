import { and, eq } from 'drizzle-orm';
import type { Transaction } from './database.js';
import { slackPersonLinks } from './slackTables.js';
import { teamMembers } from './tables.js';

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
