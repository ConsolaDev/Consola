import type { MyWorkspace } from './workspace';

/**
 * What the app does when the workspace the page shows stops answering because the person is no
 * longer a member (403 `not_a_member`): it says so, and moves to another workspace the person
 * is in (`moveTo`), or, with none, to the create page (`moveTo` null). The server does not move
 * the session of a removed person, so the page does.
 */
export type Removal = { notice: string; moveTo: string | null };

/** The sentence for a workspace the person was removed from. */
export function removedNotice(workspaceName: string): string {
  return `You’re no longer in ${workspaceName}.`;
}

/**
 * The decision, from the workspace that refused (`removedId`), the one the session has open
 * (`active`) and the person's workspaces (`workspaces`, null when they could not be listed). A
 * refusal for a workspace that is not the active one is stale (the person has moved on since)
 * and decides nothing.
 */
export function removalOf(facts: {
  removedId: string;
  active: MyWorkspace | null;
  workspaces: MyWorkspace[] | null;
}): Removal | null {
  const { removedId, active, workspaces } = facts;
  if (active === null || active.id !== removedId) return null;
  const other = workspaces?.find((workspace) => workspace.id !== removedId) ?? null;
  return { notice: removedNotice(active.name), moveTo: other?.id ?? null };
}
