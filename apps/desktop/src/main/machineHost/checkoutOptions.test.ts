import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Session, Workspace } from '../../shared/workspace';
import { SessionCheckoutService } from '../SessionCheckoutService';
import { WorktreeService } from '../WorktreeService';
import { answerCheckoutOptions, currentCheckoutOnly, readCheckoutOptions } from './checkoutOptions';
import type { CheckoutOptionsDeps } from './checkoutOptions';

/**
 * Where an empty conversation may start its work, read on real repositories in a temporary folder:
 * the managed root is a temporary one too, never the person's `~/.consola/worktrees`.
 */

let base: string;
let repo: string;
let other: string;
let root: string;

const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', ['-C', cwd, ...args], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();

const commit = (cwd: string) =>
  git(
    cwd,
    '-c',
    'user.name=Sprocket',
    '-c',
    'user.email=sprocket@example.com',
    'commit',
    '--allow-empty',
    '-m',
    'initial',
  );

const initRepository = (dir: string) => {
  fs.mkdirSync(dir, { recursive: true });
  git(dir, 'init', '-b', 'main');
  commit(dir);
};

beforeEach(() => {
  base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'consola-checkout-options-')));
  repo = path.join(base, 'catalog-portal');
  other = path.join(base, 'storefront');
  root = path.join(base, 'worktrees');
  initRepository(repo);
  initRepository(other);
  fs.mkdirSync(root);
});
afterEach(() => fs.rmSync(base, { recursive: true, force: true }));

const session = (overrides: Partial<Session> = {}): Session => ({
  id: 'session-1',
  name: 'New Session',
  workspaceId: 'ws-sprocket',
  instanceId: 'instance-1',
  claudeSessionId: 'thread-1',
  hasStarted: false,
  onMachineHost: true,
  harnessId: 'personal',
  scopeId: 'scope-1',
  kind: 'interactive',
  createdAt: 1,
  lastActiveAt: 1,
  ...overrides,
});

const workspace = (sessions: Session[], overrides: Partial<Workspace> = {}): Workspace => ({
  id: 'ws-sprocket',
  name: 'sprocket',
  defaultHarnessId: 'personal',
  scopes: [{ id: 'scope-1', name: 'catalog-portal', path: repo, isGitRepo: true, createdAt: 1 }],
  groups: [],
  labels: [],
  actions: [],
  sectionDefaults: {},
  sessions,
  createdAt: 1,
  updatedAt: 1,
  ...overrides,
});

const deps = (overrides: Partial<CheckoutOptionsDeps> = {}): CheckoutOptionsDeps => {
  const worktrees = new WorktreeService(root);
  const checkouts = new SessionCheckoutService(root);
  return {
    hostOffersWorktrees: true,
    isManagedPath: (dir) => worktrees.isManagedPath(dir),
    checkoutContext: (folder) => checkouts.list(folder),
    ...overrides,
  };
};

describe('readCheckoutOptions', () => {
  it("offers a new worktree in a repository's top level, with its bases and no remote", async () => {
    git(repo, 'branch', 'feature/search');
    const me = session();
    const options = await readCheckoutOptions(workspace([me]), me, deps());
    expect(options).toEqual({
      folder: repo,
      offersWorktrees: true,
      current: { branch: 'main', isWorktree: false },
      bases: ['feature/search', 'main'],
      defaultBase: 'main',
      hasRemote: false,
      previous: null,
      defaultChoice: 'current',
    });
  });

  it("takes the workspace's choice, and a remote's branches after the local ones", async () => {
    const origin = path.join(base, 'origin.git');
    git(base, 'clone', '--bare', '--quiet', repo, origin);
    git(repo, 'remote', 'add', 'origin', origin);
    git(repo, 'fetch', '--quiet', 'origin');
    git(repo, 'remote', 'set-head', 'origin', 'main');
    git(repo, 'checkout', '--quiet', '--detach');
    const me = session();
    const options = await readCheckoutOptions(
      workspace([me], { conversationCheckout: 'new-worktree' }),
      me,
      deps(),
    );
    expect(options).toMatchObject({
      offersWorktrees: true,
      current: { branch: null, isWorktree: false },
      bases: ['main', 'origin/main'],
      // Detached: the branch origin/HEAD names.
      defaultBase: 'origin/main',
      hasRemote: true,
      defaultChoice: 'new-worktree',
    });
  });

  it('offers no worktree in a linked worktree, a subfolder or a folder that is no repository', async () => {
    const linked = path.join(root, 'catalog-portal-1a2b3c4d');
    git(repo, 'worktree', 'add', '--quiet', '-b', 'consola/1a2b3c4d', linked);
    const inLinked = session({ cwd: linked });
    expect(
      await readCheckoutOptions(
        workspace([inLinked], { conversationCheckout: 'new-worktree' }),
        inLinked,
        deps(),
      ),
    ).toEqual({
      ...currentCheckoutOnly(linked),
      current: { branch: 'consola/1a2b3c4d', isWorktree: true },
    });

    const subfolder = path.join(repo, 'packages');
    fs.mkdirSync(subfolder);
    const inSubfolder = session({ cwd: subfolder });
    expect(await readCheckoutOptions(workspace([inSubfolder]), inSubfolder, deps())).toMatchObject({
      folder: subfolder,
      offersWorktrees: false,
      bases: [],
    });

    const plain = path.join(base, 'notes');
    fs.mkdirSync(plain);
    const inPlain = session({ cwd: plain });
    expect(await readCheckoutOptions(workspace([inPlain]), inPlain, deps())).toEqual(
      currentCheckoutOnly(plain),
    );
  });

  it('offers no worktree to a terminal session, or while the host has no worktrees folder', async () => {
    const { onMachineHost: _conversation, ...terminal } = session();
    expect(
      (await readCheckoutOptions(workspace([terminal]), terminal, deps())).offersWorktrees,
    ).toBe(false);
    const me = session();
    expect(
      (await readCheckoutOptions(workspace([me]), me, deps({ hostOffersWorktrees: false })))
        .offersWorktrees,
    ).toBe(false);
  });

  it("picks the previous worktree from the most recent other session of the same repository's managed trees", async () => {
    const older = path.join(root, 'catalog-portal-older');
    const newer = path.join(root, 'catalog-portal-newer');
    const foreign = path.join(root, 'storefront-5e6f7a8b');
    const outside = path.join(base, 'catalog-portal-by-hand');
    git(repo, 'worktree', 'add', '--quiet', '-b', 'consola/older', older);
    git(repo, 'worktree', 'add', '--quiet', '-b', 'consola/newer', newer);
    git(other, 'worktree', 'add', '--quiet', '-b', 'consola/other', foreign);
    git(repo, 'worktree', 'add', '--quiet', '-b', 'by-hand', outside);
    const me = session({ lastActiveAt: 900 });
    const sessions = [
      me,
      session({ id: 'older', cwd: older, lastActiveAt: 100 }),
      // Moved into its tree by its thread: where it works counts.
      session({ id: 'newer', agentCwd: newer, lastActiveAt: 200 }),
      // Of another repository, outside the managed root, removed, gone from disk: never.
      session({ id: 'foreign', cwd: foreign, lastActiveAt: 500 }),
      session({ id: 'outside', cwd: outside, lastActiveAt: 600 }),
      session({
        id: 'removed',
        cwd: path.join(root, 'catalog-portal-removed'),
        removedWorktree: {
          path: path.join(root, 'catalog-portal-removed'),
        } as Session['removedWorktree'],
        lastActiveAt: 700,
      }),
      session({ id: 'gone', cwd: path.join(root, 'catalog-portal-gone'), lastActiveAt: 800 }),
    ];
    const options = await readCheckoutOptions(workspace(sessions), me, deps());
    expect(options.previous).toEqual({ path: newer, branch: 'consola/newer' });
  });

  it('looks at the ten most recent other sessions at most', async () => {
    const tree = path.join(root, 'catalog-portal-old');
    git(repo, 'worktree', 'add', '--quiet', '-b', 'consola/old', tree);
    const me = session();
    const recent = Array.from({ length: 10 }, (_, index) =>
      session({ id: `recent-${index}`, lastActiveAt: 1000 + index }),
    );
    const sessions = [me, ...recent, session({ id: 'old', cwd: tree, lastActiveAt: 10 })];
    expect((await readCheckoutOptions(workspace(sessions), me, deps())).previous).toBeNull();
  });
});

describe('answerCheckoutOptions', () => {
  it("tells only a window that holds the session's workspace anything of its folder", async () => {
    const me = session();
    const located = { workspace: workspace([me]), session: me };
    expect(await answerCheckoutOptions('ws-sprocket', located, deps())).toMatchObject({
      folder: repo,
      offersWorktrees: true,
    });
    expect(await answerCheckoutOptions('ws-other', located, deps())).toEqual(
      currentCheckoutOnly(''),
    );
    expect(await answerCheckoutOptions(undefined, located, deps())).toEqual(
      currentCheckoutOnly(''),
    );
    expect(await answerCheckoutOptions('ws-sprocket', undefined, deps())).toEqual(
      currentCheckoutOnly(''),
    );
  });
});
