import type { Session } from '../../../shared/workspace';
import type { SessionDeletePreview } from '../../../shared/worktreeCleanup';

/*
 * What the delete confirmation asks main and offers the person about the session's worktree: main
 * judges the folder the session works in (`cwd`, or the worktree its agent moved to, `agentCwd`)
 * with the rules the delete itself will use, and says what happens in a sentence. When the
 * worktree is the session's own, main also offers a choice (`SessionDeletePreview.choice`): "Also
 * remove its worktree", checked when the "you delete the session" rule would remove it, and the
 * person's answer goes with the delete (`removeWorktree`). Pure: the dialog draws what this says.
 */

/** The checkbox's words. */
export const ALSO_REMOVE_WORKTREE = 'Also remove its worktree';
/** What the confirmation says while main judges the worktree. */
export const CHECKING_WORKTREE = 'Checking its worktree…';

/** A delete the person asked for, as the confirmation holds it. */
export interface DeleteRequest {
  workspaceId: string;
  session: Session;
  /** What the person calls it where they asked: the row's label, or its name. */
  label: string;
  /** Main's sentence about the worktree; undefined while it is being asked. */
  worktree?: string | null;
  /** Main's offer to remove the session's own worktree with it, if it made one. */
  choice?: SessionDeletePreview['choice'];
  /** The person's answer to `choice`; it starts as main's default. */
  removeWorktree?: boolean;
}

/**
 * Whether main has anything to say about the session's worktree: only for a session that works in
 * a folder of its own (`cwd`), moved its work to one (`agentCwd`), or had its worktree removed.
 * Any other delete is just a delete.
 */
export function asksMainAboutWorktree(
  session: Pick<Session, 'cwd' | 'agentCwd' | 'removedWorktree'>,
): boolean {
  return Boolean(session.cwd || session.agentCwd || session.removedWorktree);
}

/** The request once main answered: its sentence, its choice, and the choice's default. */
export function withPreview(request: DeleteRequest, preview: SessionDeletePreview): DeleteRequest {
  const { choice } = preview;
  return choice === undefined
    ? { ...request, worktree: preview.worktree }
    : { ...request, worktree: preview.worktree, choice, removeWorktree: choice.defaultRemove };
}

/** The confirmation's text: what goes, then main's sentence, or that it is still asked. */
export function deleteDescription(label: string, worktree: string | null | undefined): string {
  return [
    `Delete session "${label}"? This will remove the session and its chat history.`,
    worktree === undefined ? CHECKING_WORKTREE : worktree,
  ]
    .filter(Boolean)
    .join(' ');
}

/**
 * What the delete carries: the person's answer to main's choice, either way, when main offered
 * one; nothing otherwise, so the rule decides as it always did.
 */
export function deleteOptionsOf(
  request: Pick<DeleteRequest, 'choice' | 'removeWorktree'>,
): { removeWorktree: boolean } | undefined {
  if (request.choice === undefined) return undefined;
  return { removeWorktree: request.removeWorktree ?? request.choice.defaultRemove };
}
