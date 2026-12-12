import type { Session, Workspace } from '../../shared/workspace';
import { canonicalPath } from './orphans';

export interface TreeUser {
  workspace: Workspace;
  session: Session;
}

/**
 * Every Consola worktree some session uses, with the sessions using it, across
 * every workspace.
 *
 * A session uses the tree its `cwd` is in and the tree its `agentCwd` is in —
 * an agent can move itself into another checkout, and removing that one from
 * under it is the same loss. Paths are compared as real paths, so a symlinked
 * spelling of one folder is one tree. A session whose worktree a rule already
 * removed (`removedWorktree`) uses nothing until it is rebuilt.
 */
export function indexTrees(
  workspaces: readonly Workspace[],
  managedTreeOf: (dir: string) => string | null,
): Map<string, TreeUser[]> {
  const trees = new Map<string, TreeUser[]>();
  for (const workspace of workspaces) {
    for (const session of workspace.sessions) {
      for (const tree of treesOfSession(session, managedTreeOf)) {
        const users = trees.get(tree) ?? [];
        users.push({ workspace, session });
        trees.set(tree, users);
      }
    }
  }
  return trees;
}

/**
 * The index with every run's own checkout (slice 3-B) that no session
 * uses added, with no users: such a folder is its run's, and its run's
 * rules decide it (`policy.runOwnedDue`). `runOwned` is what
 * `FactGatherer.runOwnedTrees` recognised.
 */
export function withRunOwnedTrees(
  trees: Map<string, TreeUser[]>,
  runOwned: ReadonlyArray<{ tree: string }>,
): Map<string, TreeUser[]> {
  for (const { tree } of runOwned) if (!trees.has(tree)) trees.set(tree, []);
  return trees;
}

/** The Consola worktrees one session uses: its own checkout's first. */
export function treesOfSession(
  session: Session,
  managedTreeOf: (dir: string) => string | null,
): string[] {
  if (session.removedWorktree) return [];
  const trees: string[] = [];
  for (const dir of [session.cwd, session.agentCwd]) {
    if (!dir) continue;
    const tree = managedTreeOf(dir);
    if (tree && !trees.includes(tree)) trees.push(tree);
  }
  return trees;
}

/**
 * The sessions that name `worktreePath` as their own folder (`cwd`), the one their agent or their
 * conversation's thread moved them into (`agentCwd`), or a removal recorded over it, compared as
 * the disk names each path (through links, and through its folder once it is gone): what the
 * cleanup history says a worktree was.
 */
export function sessionsNaming(workspaces: readonly Workspace[], worktreePath: string): TreeUser[] {
  const target = canonicalPath(worktreePath);
  const named: TreeUser[] = [];
  for (const workspace of workspaces) {
    for (const session of workspace.sessions) {
      const folders = [session.cwd, session.agentCwd, session.removedWorktree?.path];
      if (folders.some((dir) => !!dir && canonicalPath(dir) === target)) {
        named.push({ workspace, session });
      }
    }
  }
  return named;
}
