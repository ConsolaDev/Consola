import * as fs from 'node:fs';
import * as path from 'node:path';
import type { Workspace } from '../../shared/workspace';
import type { MachineWorktrees } from '../machineHost/machineHostClient';

/**
 * The managed worktrees no session names any more (a session deleted while its worktree was kept,
 * or before main looked at `agentCwd`): orphans, which the "you delete the session" rule removes
 * as it would a deleted session's, every guard of the tree still applying.
 *
 * Main and the machine host share no lock, so a folder is an orphan only on the host's whole
 * answer (`GET /machine/worktrees`): none while the host has not answered. Each guard keeps it:
 *
 * 1. a session in any workspace names it: its own folder, the one its agent or its thread moved
 *    it into, or a removal recorded over it (the rebuild's);
 * 2. a thread on the host names it whose session lives (a side chat's, by its session's thread):
 *    main may not have recorded the move yet;
 * 3. the host is preparing it: claimed, not yet bound or removed;
 * 4. it was made or changed within the hour (`ORPHAN_MIN_AGE_MS`), by its folder's time.
 */

/** How old a folder must be before it can be an orphan. */
export const ORPHAN_MIN_AGE_MS = 60 * 60_000;

/** How an orphan is listed: the reason it may go, as the preview and the sweep's report say it. */
export const ORPHAN_REASON = 'No session uses it any more';

/** A path as the disk names it: its real path, or its folder's when it is not there (yet). */
export function canonicalPath(target: string): string {
  try {
    return fs.realpathSync(target);
  } catch {
    try {
      return path.join(fs.realpathSync(path.dirname(target)), path.basename(target));
    } catch {
      return path.resolve(target);
    }
  }
}

/** When a folder last changed (its modification time, epoch ms), or null when it cannot say. */
export function folderChangedAt(dir: string): number | null {
  try {
    return fs.statSync(dir).mtimeMs;
  } catch {
    return null;
  }
}

export interface OrphanFacts {
  /** The managed worktrees to judge, by real path (`WorktreeService.managedFolders`). */
  folders: readonly string[];
  workspaces: readonly Workspace[];
  /** The managed worktree a folder is or lies in (`WorktreeService.managedTreeOf`). */
  treeOf(dir: string): string | null;
  /** The host's answer; null when it did not answer, which finds no orphan. */
  host: MachineWorktrees | null;
  changedAt(dir: string): number | null;
  now: number;
}

/** The folders of `facts.folders` that are orphans now. */
export function findOrphans(facts: OrphanFacts): string[] {
  const { host } = facts;
  if (host === null) return [];
  const named = new Set<string>();
  const liveThreads = new Set<string>();
  for (const workspace of facts.workspaces) {
    for (const session of workspace.sessions) {
      liveThreads.add(session.claudeSessionId);
      for (const dir of [session.cwd, session.agentCwd]) {
        const tree = dir ? facts.treeOf(dir) : null;
        if (tree) named.add(canonicalPath(tree));
      }
      if (session.removedWorktree) named.add(canonicalPath(session.removedWorktree.path));
    }
  }
  const threadHeld = new Set<string>();
  for (const entry of host.worktrees) {
    const live =
      liveThreads.has(entry.threadId) ||
      (entry.parentThreadId !== null && liveThreads.has(entry.parentThreadId));
    if (!live) continue;
    threadHeld.add(canonicalPath(facts.treeOf(entry.worktreePath) ?? entry.worktreePath));
  }
  const preparing = new Set(host.preparing.map(canonicalPath));
  return facts.folders.filter((folder) => {
    const key = canonicalPath(folder);
    if (named.has(key) || threadHeld.has(key) || preparing.has(key)) return false;
    const changed = facts.changedAt(folder);
    return changed !== null && facts.now - changed >= ORPHAN_MIN_AGE_MS;
  });
}

/**
 * The workspaces that hold `mainRepo` through a scope: the clone itself, a folder inside it, or a
 * folder that holds it. Their rules decide an orphan of that repository with the global one.
 */
export function workspacesOfRepository(
  workspaces: readonly Workspace[],
  mainRepo: string,
): Workspace[] {
  const repo = canonicalPath(mainRepo);
  return workspaces.filter((workspace) =>
    workspace.scopes.some((scope) => {
      const folder = canonicalPath(scope.path);
      return isWithin(folder, repo) || isWithin(repo, folder);
    }),
  );
}

/** Whether `child` is `parent` or lies below it. Both already resolved. */
function isWithin(child: string, parent: string): boolean {
  const relative = path.relative(parent, child);
  return relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative));
}
