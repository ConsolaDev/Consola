import { execFile } from 'node:child_process';
import * as fs from 'node:fs';
import { promisify } from 'node:util';
import type { ConversationCheckoutOptions } from '../../shared/machineConversation';
import type { CheckoutContext } from '../../shared/sessionCheckout';
import { checkoutPathForSession } from '../../shared/workspace';
import type { Session, Workspace } from '../../shared/workspace';
import { sessionFolder } from './ConversationService';

/**
 * Where an empty conversation may start its work, for the composer's checkout strip
 * (`conversation:checkout-options`): main's answer, from its own records and git.
 *
 * - **A new worktree** is offered only where the machine host can make one: the session is a
 *   conversation, the host was started with Consola's managed worktrees folder, and the session's
 *   folder is a repository's top level, not a linked worktree (the host refuses anything else).
 * - **The bases** are the repository's branches, local first, then remote ones; the default is the
 *   current branch, else the branch `origin/HEAD` names.
 * - **The previous worktree** is the most recently active other session's tree (of the ten most
 *   recent at most) that is one of Consola's own worktrees, exists, and belongs to the same
 *   repository (its git common dir). The host checks it again before it binds a thread to it.
 *
 * Git is only read here, with no prompt and a timeout, and a read that fails offers less, never
 * more.
 */

const exec = promisify(execFile);

/** How long one read of git may take. */
const GIT_TIMEOUT_MS = 10_000;

/** How many of the most recently active other sessions are looked at for the previous worktree. */
export const PREVIOUS_LOOKUP = 10;

export interface CheckoutOptionsDeps {
  /** Whether the machine host was started with the managed worktrees folder. */
  hostOffersWorktrees: boolean;
  /** Whether a folder is one of Consola's own worktrees (`WorktreeService.isManagedPath`). */
  isManagedPath(dir: string): boolean;
  /** The folder's branches and worktrees (`SessionCheckoutService.list`). */
  checkoutContext(folder: string): Promise<CheckoutContext>;
}

/** The workspace's choice for new conversations: a new worktree, or (absent) the current checkout. */
export function defaultCheckoutChoice(
  workspace: Pick<Workspace, 'conversationCheckout'> | undefined,
): ConversationCheckoutOptions['defaultChoice'] {
  return workspace?.conversationCheckout === 'new-worktree' ? 'new-worktree' : 'current';
}

/** Options that offer nothing but the current checkout: no worktree, no base, no previous one. */
export function currentCheckoutOnly(
  folder: string,
  defaultChoice: ConversationCheckoutOptions['defaultChoice'] = 'current',
): ConversationCheckoutOptions {
  return {
    folder,
    offersWorktrees: false,
    current: { branch: null, isWorktree: false },
    bases: [],
    defaultBase: null,
    hasRemote: false,
    previous: null,
    defaultChoice,
  };
}

/** One read of git in `cwd`, trimmed; throws when git fails. */
async function readGit(cwd: string, args: string[]): Promise<string> {
  const { stdout } = await exec('git', ['-C', cwd, ...args], {
    timeout: GIT_TIMEOUT_MS,
    maxBuffer: 10 * 1024 * 1024,
    env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_OPTIONAL_LOCKS: '0' },
  });
  return stdout.trim();
}

const orNull = async (read: Promise<string>): Promise<string | null> => {
  try {
    const value = await read;
    return value === '' ? null : value;
  } catch {
    return null;
  }
};

const realpathOrNull = (dir: string): string | null => {
  try {
    return fs.realpathSync(dir);
  } catch {
    return null;
  }
};

/** Where a folder sits in its repository: its top level, its git folder and the common one. */
interface Placement {
  topLevel: string;
  gitDir: string;
  commonDir: string;
}

async function placementOf(folder: string): Promise<Placement | null> {
  const read = await orNull(
    readGit(folder, [
      'rev-parse',
      '--path-format=absolute',
      '--show-toplevel',
      '--git-dir',
      '--git-common-dir',
    ]),
  );
  const [topLevel, gitDir, commonDir] = read?.split('\n') ?? [];
  if (!topLevel || !gitDir || !commonDir) return null;
  return {
    topLevel: realpathOrNull(topLevel) ?? topLevel,
    gitDir: realpathOrNull(gitDir) ?? gitDir,
    commonDir: realpathOrNull(commonDir) ?? commonDir,
  };
}

/** The branch checked out in `folder`, or null for a detached HEAD or a failed read. */
const branchOf = (folder: string): Promise<string | null> =>
  orNull(readGit(folder, ['symbolic-ref', '--quiet', '--short', 'HEAD']));

/**
 * The most recently active other session's tree, of the ten most recent at most, that is one of
 * Consola's own worktrees, exists, and shares `commonDir`.
 */
async function previousWorktree(
  workspace: Workspace,
  session: Session,
  commonDir: string,
  deps: CheckoutOptionsDeps,
): Promise<ConversationCheckoutOptions['previous']> {
  const recent = workspace.sessions
    .filter((candidate) => candidate.id !== session.id)
    .sort((a, b) => b.lastActiveAt - a.lastActiveAt)
    .slice(0, PREVIOUS_LOOKUP);
  for (const candidate of recent) {
    const tree = checkoutPathForSession(workspace, candidate);
    if (!tree || !deps.isManagedPath(tree) || !fs.existsSync(tree)) continue;
    const placement = await placementOf(tree);
    if (placement?.commonDir !== commonDir || placement.gitDir === commonDir) continue;
    return { path: tree, branch: await branchOf(tree) };
  }
  return null;
}

/** Where the session's empty conversation may start its work. */
export async function readCheckoutOptions(
  workspace: Workspace,
  session: Session,
  deps: CheckoutOptionsDeps,
): Promise<ConversationCheckoutOptions> {
  const folder = sessionFolder(workspace, session);
  if (!folder) return currentCheckoutOnly('');
  const placement = await placementOf(folder);
  if (!placement) return currentCheckoutOnly(folder);
  const isWorktree = placement.gitDir !== placement.commonDir;
  const branch = await branchOf(folder);
  const atTopLevel = realpathOrNull(folder) === placement.topLevel;
  if (session.onMachineHost !== true || !deps.hostOffersWorktrees || !atTopLevel || isWorktree) {
    return { ...currentCheckoutOnly(folder), current: { branch, isWorktree } };
  }
  let context: CheckoutContext;
  try {
    context = await deps.checkoutContext(folder);
  } catch {
    return { ...currentCheckoutOnly(folder), current: { branch, isWorktree } };
  }
  const [remotes, originHead, previous] = await Promise.all([
    orNull(readGit(folder, ['remote'])),
    orNull(readGit(folder, ['symbolic-ref', '--quiet', '--short', 'refs/remotes/origin/HEAD'])),
    previousWorktree(workspace, session, placement.commonDir, deps),
  ]);
  return {
    folder,
    offersWorktrees: true,
    current: { branch, isWorktree },
    bases: context.refs,
    defaultBase: branch ?? originHead,
    hasRemote: remotes !== null,
    previous,
    defaultChoice: defaultCheckoutChoice(workspace),
  };
}

/**
 * Main's answer to a window's ask (`conversation:checkout-options`): only a window that holds the
 * session's workspace is told anything of its folder; any other, and a session there is not, is
 * offered nothing.
 */
export function answerCheckoutOptions(
  windowWorkspaceId: string | null | undefined,
  located: { workspace: Workspace; session: Session } | undefined,
  deps: CheckoutOptionsDeps,
): Promise<ConversationCheckoutOptions> {
  if (!located || windowWorkspaceId !== located.workspace.id) {
    return Promise.resolve(currentCheckoutOnly(''));
  }
  return readCheckoutOptions(located.workspace, located.session, deps);
}
