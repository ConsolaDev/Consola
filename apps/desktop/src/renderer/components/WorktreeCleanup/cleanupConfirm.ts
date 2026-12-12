import type { CleanupEntry } from '../../../shared/worktreeCleanup';

/** The last part of a worktree's path, its folder's name. */
function folderName(tree: string): string {
  return tree.split(/[\\/]/).filter(Boolean).pop() ?? tree;
}

/**
 * What the question before turning on a rule that removes worktrees right away says goes: the
 * worktrees of the sessions named, and any no session uses (main's preview of rules lists none
 * today: only Clean up now removes one, once confirmed), named by their folders. Only a session's worktree comes back when its session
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

/** The question before Clean up now removes worktrees no session uses: how many. */
export function cleanUpNowTitle(orphans: ReadonlyArray<Pick<CleanupEntry, 'tree'>>): string {
  return `Remove ${orphans.length === 1 ? '1 worktree' : `${orphans.length} worktrees`} no session uses?`;
}

/**
 * What it says goes: each worktree no session uses, by its folder, and its branch where Consola
 * made it (`consola/…`, deleted as a deleted session's is). Nothing rebuilds one.
 */
export function cleanUpNowDescription(orphans: ReadonlyArray<Pick<CleanupEntry, 'tree'>>): string {
  const folders = orphans.map((entry) => `“${folderName(entry.tree)}”`).join(', ');
  return orphans.length === 1
    ? `Clean up now removes the worktree no session uses (${folders}), and its branch if Consola made it. No session will rebuild it.`
    : `Clean up now removes the ${orphans.length} worktrees no session uses (${folders}), and each one’s branch if Consola made it. No session will rebuild them.`;
}
