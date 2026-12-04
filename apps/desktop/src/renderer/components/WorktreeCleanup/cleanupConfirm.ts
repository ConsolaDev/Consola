import type { CleanupEntry } from '../../../shared/worktreeCleanup';

/** The last part of a worktree's path, its folder's name. */
function folderName(tree: string): string {
  return tree.split(/[\\/]/).filter(Boolean).pop() ?? tree;
}

/**
 * What the question before turning on a rule that removes worktrees right away says goes: the
 * worktrees of the sessions named, and those no session uses (orphans, which "You delete the
 * session" removes), named by their folders. Only a session's worktree comes back when its session
 * is opened, so only then is that said.
 */
export function turnOnDescription(going: ReadonlyArray<Pick<CleanupEntry, 'tree' | 'sessions'>>) {
  const held = going.filter((entry) => entry.sessions.length > 0);
  const orphans = going.filter((entry) => entry.sessions.length === 0);
  const parts: string[] = [];
  if (held.length > 0) {
    const names = held
      .map((entry) => entry.sessions.map((session) => `“${session.name}”`).join(' and '))
      .join(', ');
    parts.push(`${held.length === 1 ? 'the worktree of' : 'the worktrees of'} ${names}`);
  }
  if (orphans.length > 0) {
    const folders = orphans.map((entry) => `“${folderName(entry.tree)}”`).join(', ');
    parts.push(
      `${orphans.length === 1 ? 'the worktree' : `the ${orphans.length} worktrees`} no session uses (${folders})`,
    );
  }
  const sessionsStay =
    held.length > 0
      ? ' Their sessions stay, and a worktree is rebuilt when its session is opened.'
      : '';
  return `Turning this on removes ${parts.join(' and ')} right away.${sessionsStay} Dependencies and build output are not restored.`;
}
