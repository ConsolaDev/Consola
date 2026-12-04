import { execFileSync } from 'node:child_process';
import * as childProcess from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { GitProviderId } from '../shared/providers';
import type { WorkItemRef } from '../shared/workItems';
import type { Scope, Workspace } from '../shared/workspace';
import { getProviderDriver } from './providers';
import type { GitProviderDriver } from './providers';
import { createStubDriver } from './providers/stubDriver.test-helpers';
import { HeadCheckoutError, WorktreeService, worktreeDirName } from './WorktreeService';

vi.mock('child_process', async (importOriginal) => ({
  ...(await importOriginal<typeof import('child_process')>()),
}));

const STUB_GH = path.resolve(__dirname, '../../tests/fixtures/stub-gh/gh');

// The service resolves its driver from the registry, and the GitHub driver
// resolves `gh` through CONSOLA_GH_PATH on every call — so pointing that at
// the fixture is the whole test seam, exactly as the Playwright rig does it.
beforeEach(() => {
  process.env.CONSOLA_GH_PATH = STUB_GH;
});

afterEach(() => {
  delete process.env.CONSOLA_GH_PATH;
});

// Every dir handed out by tmpDir(), swept in one afterAll — these tests spin
// up several independent roots and repos rather than sharing one temp dir.
const createdDirs: string[] = [];

function tmpDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  createdDirs.push(dir);
  return dir;
}

afterAll(() => {
  for (const dir of createdDirs) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

function initRepo(dir: string, origin?: string): void {
  fs.mkdirSync(dir, { recursive: true });
  execFileSync('git', ['init', '-q', '-b', 'main', dir]);
  if (origin) execFileSync('git', ['-C', dir, 'remote', 'add', 'origin', origin]);
}

function makeScope(dir: string, isGitRepo: boolean): Scope {
  return {
    id: `scope-${path.basename(dir)}`,
    name: path.basename(dir),
    path: dir,
    isGitRepo,
    createdAt: Date.now(),
  };
}

function makeWorkspace(scopes: Scope[], overrides: Partial<Workspace> = {}): Workspace {
  const now = Date.now();
  return {
    id: 'ws-1',
    name: 'Sprocket',
    defaultHarnessId: 'default',
    scopes,
    groups: [],
    labels: [],
    provider: { id: 'github', accountLogin: 'JaviDev', org: 'sprocket' },
    actions: [],
    sectionDefaults: {},
    sessions: [],
    createdAt: now,
    updatedAt: now,
    ...overrides,
  };
}

describe('worktreeDirName', () => {
  it('is <repo-basename>-<type>-<number>', () => {
    expect(
      worktreeDirName({
        provider: 'github',
        repo: 'sprocket/catalog-portal',
        type: 'pr',
        number: 51,
      }),
    ).toBe('catalog-portal-pr-51');
    expect(
      worktreeDirName({
        provider: 'github',
        repo: 'sprocket/media-upload-api',
        type: 'issue',
        number: 87,
      }),
    ).toBe('media-upload-api-issue-87');
  });
});

describe('WorktreeService.resolveRepo', () => {
  let repoScope: string;
  let containerScope: string;
  let childClone: string;

  beforeAll(() => {
    repoScope = path.join(tmpDir('consola-wt-repo-'), 'catalog-portal');
    initRepo(repoScope, 'git@github.com:sprocket/catalog-portal.git');

    containerScope = tmpDir('consola-wt-container-');
    childClone = path.join(containerScope, 'forum-admin');
    initRepo(childClone, 'https://github.com/sprocket/forum-admin.git');
    // A non-repo child, to prove the scan skips it quietly.
    fs.mkdirSync(path.join(containerScope, 'notes'), { recursive: true });
  });

  it('matches a repo scope on its origin remote', () => {
    const service = new WorktreeService(tmpDir('consola-wt-root-'));
    const workspace = makeWorkspace([makeScope(repoScope, true)]);
    expect(service.resolveRepo(workspace, 'sprocket/catalog-portal')).toBe(repoScope);
  });

  it('recognizes a scope whose origin uses a configured GitHub SSH alias', () => {
    const dir = tmpDir('consola-wt-ssh-alias-');
    initRepo(dir, 'git@github.com-personal:ConsolaDev/Consola.git');
    const run = childProcess.execFileSync;
    const spy = vi.spyOn(childProcess, 'execFileSync').mockImplementation((...args) => {
      if (args[0] === 'ssh') return 'hostname github.com\n';
      return run(...args);
    });
    try {
      const service = new WorktreeService(tmpDir('consola-wt-root-'));
      expect(service.resolveRepo(makeWorkspace([makeScope(dir, true)]), 'ConsolaDev/Consola')).toBe(
        dir,
      );
      expect(spy).toHaveBeenCalledWith('ssh', ['-G', 'github.com-personal'], expect.any(Object));
    } finally {
      spy.mockRestore();
    }
  });

  it('scans a container scope one level deep', () => {
    const service = new WorktreeService(tmpDir('consola-wt-root-'));
    const workspace = makeWorkspace([makeScope(containerScope, false)]);
    expect(service.resolveRepo(workspace, 'sprocket/forum-admin')).toBe(childClone);
  });

  it('returns null when no scope holds the repo', () => {
    const service = new WorktreeService(tmpDir('consola-wt-root-'));
    const workspace = makeWorkspace([makeScope(repoScope, true), makeScope(containerScope, false)]);
    expect(service.resolveRepo(workspace, 'sprocket/media-upload-api')).toBeNull();
  });

  it('caches remote lookups until invalidate()', () => {
    const service = new WorktreeService(tmpDir('consola-wt-root-'));
    const dir = path.join(tmpDir('consola-wt-cache-'), 'renamed');
    initRepo(dir, 'git@github.com:sprocket/old-name.git');
    const workspace = makeWorkspace([makeScope(dir, true)]);

    expect(service.resolveRepo(workspace, 'sprocket/old-name')).toBe(dir);

    execFileSync('git', [
      '-C',
      dir,
      'remote',
      'set-url',
      'origin',
      'git@github.com:sprocket/new-name.git',
    ]);
    // Stale until told otherwise — scope changes are what invalidate it.
    expect(service.resolveRepo(workspace, 'sprocket/new-name')).toBeNull();

    service.invalidate();
    expect(service.resolveRepo(workspace, 'sprocket/new-name')).toBe(dir);
  });

  it('resolves to null rather than throwing when a scope path no longer exists', () => {
    const service = new WorktreeService(tmpDir('consola-wt-root-'));
    const missing = path.join(tmpDir('consola-wt-missing-'), 'moved-away');
    const workspace = makeWorkspace([makeScope(missing, false)]);

    expect(service.resolveRepo(workspace, 'sprocket/catalog-portal')).toBeNull();
  });

  it('resolves nothing for a workspace without a provider binding', () => {
    const service = new WorktreeService(tmpDir('consola-wt-root-'));
    const workspace = makeWorkspace([makeScope(repoScope, true)], { provider: undefined });

    // Which URLs count as this repo is the provider's call; with no
    // provider there is nothing to match against.
    expect(service.resolveRepo(workspace, 'sprocket/catalog-portal')).toBeNull();
  });

  it('resolves nothing, rather than throwing, when the provider is unknown to this build', () => {
    const service = new WorktreeService(tmpDir('consola-wt-root-'), () => {
      throw new Error('Unknown git provider "gitlab".');
    });
    const workspace = makeWorkspace([makeScope(repoScope, true)]);

    expect(service.resolveRepo(workspace, 'sprocket/catalog-portal')).toBeNull();
  });
});

function initCloneWithCommit(dir: string, origin: string): void {
  initRepo(dir, origin);
  execFileSync('git', ['-C', dir, 'config', 'user.email', 'test@consola.test']);
  execFileSync('git', ['-C', dir, 'config', 'user.name', 'Consola Test']);
  fs.writeFileSync(path.join(dir, 'README.md'), 'fixture');
  execFileSync('git', ['-C', dir, 'add', '.']);
  execFileSync('git', ['-C', dir, 'commit', '-q', '-m', 'init']);
}

function currentBranch(dir: string): string {
  return execFileSync('git', ['-C', dir, 'rev-parse', '--abbrev-ref', 'HEAD'], {
    encoding: 'utf8',
  }).trim();
}

// These tests spawn real `git worktree add/remove` and `gh` processes, which can
// exceed 5 seconds under parallel suite load. Using a per-test timeout instead
// of raising the global default documents which tests need the allowance and why.
describe('WorktreeService.ensureWorktree', () => {
  const pr51 = {
    provider: 'github',
    repo: 'sprocket/catalog-portal',
    type: 'pr',
    number: 51,
  } as const;
  const issue87 = {
    provider: 'github',
    repo: 'sprocket/catalog-portal',
    type: 'issue',
    number: 87,
  } as const;

  function setup(resolveDriver?: (id: GitProviderId) => GitProviderDriver) {
    const clone = path.join(tmpDir('consola-wt-clone-'), 'catalog-portal');
    initCloneWithCommit(clone, 'git@github.com:sprocket/catalog-portal.git');
    const root = tmpDir('consola-wt-worktrees-');
    const service = new WorktreeService(root, resolveDriver);
    return { clone, root, service };
  }

  it('creates a PR worktree under the spec name and checks the PR out via gh', async () => {
    const { clone, root, service } = setup();

    const dir = await service.ensureWorktree(clone, pr51, { ...process.env });

    expect(dir).toBe(path.join(root, 'catalog-portal-pr-51'));
    expect(fs.existsSync(path.join(dir, '.git'))).toBe(true);
    expect(currentBranch(dir)).toBe('stub-pr-51'); // the stub's checkout branch
  }, 30_000);

  it('is idempotent — a second call returns the same directory untouched', async () => {
    const { clone, service } = setup();

    const first = await service.ensureWorktree(clone, pr51, { ...process.env });
    fs.writeFileSync(path.join(first, 'wip.txt'), 'uncommitted');
    const second = await service.ensureWorktree(clone, pr51, { ...process.env });

    expect(second).toBe(first);
    expect(fs.readFileSync(path.join(first, 'wip.txt'), 'utf8')).toBe('uncommitted');
  }, 30_000);

  it('a second launch on the same item returns the same directory without a second checkout', async () => {
    // The stub driver's own checkout is real GitHubDriver.checkout, wrapped
    // in a vi.fn only to count calls — the PR checkout still runs against
    // the fixture gh, exactly like the other ensureWorktree cases.
    const real = getProviderDriver('github');
    const checkout = vi.fn((dir: string, ref: WorkItemRef, env: NodeJS.ProcessEnv) =>
      real.checkout(dir, ref, env),
    );
    const driver = createStubDriver({ checkout });
    const { clone, service } = setup(() => driver);

    const first = await service.ensureWorktree(clone, pr51, { ...process.env });
    const second = await service.ensureWorktree(clone, pr51, { ...process.env });

    // Shared by every session on the item: the fast path must not re-run the
    // provider's checkout, which would reset a branch someone is working on.
    expect(second).toBe(first);
    expect(checkout).toHaveBeenCalledTimes(1);
  }, 30_000);

  it('recreates a worktree whose directory was deleted', async () => {
    const { clone, service } = setup();

    const dir = await service.ensureWorktree(clone, pr51, { ...process.env });
    fs.rmSync(dir, { recursive: true, force: true });

    const again = await service.ensureWorktree(clone, pr51, { ...process.env });
    expect(again).toBe(dir);
    expect(fs.existsSync(path.join(dir, '.git'))).toBe(true);
  }, 30_000);

  it('creates issue worktrees on a consola/issue-<n> branch, reusing it if present', async () => {
    const { clone, root, service } = setup();

    const dir = await service.ensureWorktree(clone, issue87, { ...process.env });
    expect(dir).toBe(path.join(root, 'catalog-portal-issue-87'));
    expect(currentBranch(dir)).toBe('consola/issue-87');

    fs.rmSync(dir, { recursive: true, force: true });
    const again = await service.ensureWorktree(clone, issue87, { ...process.env });
    expect(currentBranch(again)).toBe('consola/issue-87');
  }, 30_000);

  it('rejects with git stderr when the clone cannot host a worktree', async () => {
    const empty = path.join(tmpDir('consola-wt-empty-'), 'empty');
    initRepo(empty, 'git@github.com:sprocket/empty.git'); // no commits: worktree add fails
    const service = new WorktreeService(tmpDir('consola-wt-root-'));

    // git's own message for "worktree add on a repo with no commits yet" —
    // asserting this exact substring, not just "something was thrown",
    // proves the real stderr travels up rather than a generic wrapper.
    await expect(service.ensureWorktree(empty, pr51, { ...process.env })).rejects.toThrow(
      /invalid reference: HEAD/,
    );
  }, 30_000);

  it('cleans up a worktree it created when the gh checkout step fails, so a later call retries', async () => {
    const { clone, root, service } = setup();
    const failEnv = { ...process.env, STUB_GH_FAIL: '1' };

    await expect(service.ensureWorktree(clone, pr51, failEnv)).rejects.toThrow(
      /gh: canned failure \(STUB_GH_FAIL=1\)/,
    );

    const dir = path.join(root, 'catalog-portal-pr-51');
    // The half-created worktree must not survive the failed checkout, or the
    // next call's fast path would treat it as already done and never retry.
    expect(fs.existsSync(dir)).toBe(false);

    const again = await service.ensureWorktree(clone, pr51, { ...process.env });
    expect(again).toBe(dir);
    expect(fs.existsSync(path.join(dir, '.git'))).toBe(true);
    expect(currentBranch(dir)).toBe('stub-pr-51');
  }, 30_000);

  it('unwinds the worktree it just added when the provider is unknown to this build', async () => {
    const { clone, root, service } = setup(() => {
      throw new Error('Unknown git provider "github".');
    });

    // resolveDriver is called inside the try — same branch as a failed
    // checkout — so an unknown provider must unwind the worktree it just
    // added exactly like a failed gh checkout does, never leave it behind
    // for the fast path to mistake for done.
    await expect(service.ensureWorktree(clone, pr51, { ...process.env })).rejects.toThrow(
      /Unknown git provider "github"/,
    );

    const dir = path.join(root, 'catalog-portal-pr-51');
    expect(fs.existsSync(dir)).toBe(false);
    const list = execFileSync('git', ['-C', clone, 'worktree', 'list'], { encoding: 'utf8' });
    expect(list).not.toContain('catalog-portal-pr-51');
  }, 30_000);

  it('refuses a worktree-name collision between two repos with the same basename', async () => {
    // Two different clones — different orgs, same basename "catalog-portal" —
    // land in the same worktrees root, so `worktreeDirName` collides:
    // both would compute "catalog-portal-pr-51".
    const root = tmpDir('consola-wt-worktrees-');
    const service = new WorktreeService(root);

    const cloneA = path.join(tmpDir('consola-wt-clone-a-'), 'catalog-portal');
    initCloneWithCommit(cloneA, 'git@github.com:sprocket/catalog-portal.git');
    const dirA = await service.ensureWorktree(cloneA, pr51, { ...process.env });
    expect(dirA).toBe(path.join(root, 'catalog-portal-pr-51'));

    const cloneB = path.join(tmpDir('consola-wt-clone-b-'), 'catalog-portal');
    initCloneWithCommit(cloneB, 'git@github.com:javier/catalog-portal.git');

    // cloneB's work item hashes to the exact same directory name as cloneA's,
    // which the fast path must recognise as belonging to cloneA and refuse —
    // never silently hand back cloneA's worktree for cloneB's PR.
    await expect(service.ensureWorktree(cloneB, pr51, { ...process.env })).rejects.toThrow(
      /different repository/,
    );
    // Refusing must not touch cloneA's worktree.
    expect(fs.existsSync(path.join(dirA, '.git'))).toBe(true);
  }, 30_000);
});

function revParse(dir: string, rev = 'HEAD'): string {
  return execFileSync('git', ['-C', dir, 'rev-parse', rev], { encoding: 'utf8' }).trim();
}

function isDetached(dir: string): boolean {
  try {
    execFileSync('git', ['-C', dir, 'symbolic-ref', '--quiet', 'HEAD'], { stdio: 'ignore' });
    return false;
  } catch {
    return true;
  }
}

function localBranches(dir: string): string[] {
  return execFileSync('git', ['-C', dir, 'branch', '--list', '--format=%(refname:short)'], {
    encoding: 'utf8',
  })
    .split('\n')
    .filter(Boolean)
    .sort();
}

/** A commit on `branch` changing `file`, leaving `dir` on the branch it was on. */
function commitOnBranch(dir: string, branch: string, file: string, content: string): string {
  const back = currentBranch(dir);
  execFileSync('git', ['-C', dir, 'checkout', '-q', '-B', branch]);
  fs.writeFileSync(path.join(dir, file), content);
  execFileSync('git', ['-C', dir, 'add', '.']);
  execFileSync('git', ['-C', dir, 'commit', '-q', '-m', `change ${file}`]);
  const sha = revParse(dir);
  execFileSync('git', ['-C', dir, 'checkout', '-q', back]);
  return sha;
}

describe('WorktreeService.syncAutomationCheckout', () => {
  const pr51 = {
    provider: 'github',
    repo: 'sprocket/catalog-portal',
    type: 'pr',
    number: 51,
  } as const;
  const issue87 = {
    provider: 'github',
    repo: 'sprocket/catalog-portal',
    type: 'issue',
    number: 87,
  } as const;

  function setup() {
    const clone = path.join(tmpDir('consola-ac-clone-'), 'catalog-portal');
    initCloneWithCommit(clone, 'git@github.com:sprocket/catalog-portal.git');
    const root = tmpDir('consola-ac-worktrees-');
    return { clone, root, service: new WorktreeService(root) };
  }

  it("prepares a detached automation checkout beside the Inbox worktree, at the PR's head", async () => {
    const { clone, root, service } = setup();
    // The PR's head: a commit the clone has that neither checkout is at yet.
    const prHead = commitOnBranch(clone, 'pr-51-head', 'feature.txt', 'from the pull request');
    const inbox = await service.ensureWorktree(clone, pr51, { ...process.env });
    const inboxHead = revParse(inbox);
    const branchesBefore = localBranches(clone);
    expect(currentBranch(inbox)).toBe('stub-pr-51');

    const { dir, head } = await service.syncAutomationCheckout(clone, pr51, {
      ...process.env,
      STUB_GH_PR_HEAD: prHead,
    });

    expect(dir).toBe(path.join(root, 'catalog-portal-pr-51-automation'));
    expect(service.automationCheckoutPathFor(pr51)).toBe(dir);
    // A direct child of the root, so cleanup treats it as one of Consola's own.
    expect(service.isManagedPath(dir)).toBe(true);
    expect(isDetached(dir)).toBe(true);
    expect(head).toBe(prHead);
    expect(head).toBe(revParse(dir));
    expect(fs.readFileSync(path.join(dir, 'feature.txt'), 'utf8')).toBe('from the pull request');
    // The Inbox's worktree is untouched, and no branch was made for this one.
    expect(revParse(inbox)).toBe(inboxHead);
    expect(currentBranch(inbox)).toBe('stub-pr-51');
    expect(localBranches(clone)).toEqual(branchesBefore);
  }, 30_000);

  it('a second preparation resets what a command left behind', async () => {
    const { clone, service } = setup();
    fs.writeFileSync(path.join(clone, '.gitignore'), 'build/\n');
    execFileSync('git', ['-C', clone, 'add', '.gitignore']);
    execFileSync('git', ['-C', clone, 'commit', '-q', '-m', 'ignore build output']);

    const { dir } = await service.syncAutomationCheckout(clone, pr51, { ...process.env });
    fs.writeFileSync(path.join(dir, 'left-behind.txt'), 'a command wrote this');
    fs.mkdirSync(path.join(dir, 'scratch'));
    fs.writeFileSync(path.join(dir, 'scratch', 'notes.txt'), 'and this');
    fs.writeFileSync(path.join(dir, 'README.md'), 'edited by a command');
    fs.mkdirSync(path.join(dir, 'build'));
    fs.writeFileSync(path.join(dir, 'build', 'out.js'), 'cached build');

    const again = await service.syncAutomationCheckout(clone, pr51, { ...process.env });

    expect(again.dir).toBe(dir);
    expect(fs.existsSync(path.join(dir, 'left-behind.txt'))).toBe(false);
    expect(fs.existsSync(path.join(dir, 'scratch'))).toBe(false);
    expect(fs.readFileSync(path.join(dir, 'README.md'), 'utf8')).toBe('fixture');
    // Ignored files are kept: a build cache survives between runs.
    expect(fs.readFileSync(path.join(dir, 'build', 'out.js'), 'utf8')).toBe('cached build');
    expect(isDetached(dir)).toBe(true);
  }, 30_000);

  it("an issue checks out origin's HEAD detached", async () => {
    const upstream = path.join(tmpDir('consola-ac-upstream-'), 'catalog-portal');
    initCloneWithCommit(upstream, 'git@github.com:sprocket/catalog-portal.git');
    const clone = path.join(tmpDir('consola-ac-clone-'), 'catalog-portal');
    execFileSync('git', ['clone', '-q', upstream, clone]);
    // origin moved on since the clone was made: the checkout must not read the clone's stale HEAD.
    fs.writeFileSync(path.join(upstream, 'README.md'), 'newer on origin');
    execFileSync('git', ['-C', upstream, 'commit', '-q', '-am', 'newer']);
    const originHead = revParse(upstream);
    expect(revParse(clone)).not.toBe(originHead);
    const root = tmpDir('consola-ac-worktrees-');
    const service = new WorktreeService(root);

    const { dir, head } = await service.syncAutomationCheckout(clone, issue87, { ...process.env });

    expect(dir).toBe(path.join(root, 'catalog-portal-issue-87-automation'));
    expect(isDetached(dir)).toBe(true);
    expect(head).toBe(originHead);
    expect(revParse(dir)).toBe(originHead);
    expect(fs.readFileSync(path.join(dir, 'README.md'), 'utf8')).toBe('newer on origin');
    // Unlike the Inbox's issue worktree, no consola/issue-<n> branch.
    expect(localBranches(clone)).toEqual(['main']);
  }, 30_000);

  it('marks only a failure to reach the head as one, and passes others through', async () => {
    const { clone, service } = setup();

    const unreachable = await service
      .syncAutomationCheckout(clone, pr51, { ...process.env, STUB_GH_FAIL: '1' })
      .catch((error: unknown) => error);
    expect(unreachable).toBeInstanceOf(HeadCheckoutError);
    expect((unreachable as Error).message).toMatch(/gh: canned failure \(STUB_GH_FAIL=1\)/);

    // A folder a crashed `worktree add` left without .git fails on every retry, saying so.
    const pr52 = { ...pr51, number: 52 };
    fs.mkdirSync(service.automationCheckoutPathFor(pr52));
    fs.writeFileSync(path.join(service.automationCheckoutPathFor(pr52), 'half-made.txt'), '');
    const stuck = await service
      .syncAutomationCheckout(clone, pr52, { ...process.env })
      .catch((error: unknown) => error);
    expect(stuck).not.toBeInstanceOf(HeadCheckoutError);
    expect((stuck as Error).message).toMatch(/already exists/);
  }, 30_000);

  it('says a provider this build lacks is not a failure to reach the head, before making anything', async () => {
    const clone = path.join(tmpDir('consola-ac-clone-'), 'catalog-portal');
    initCloneWithCommit(clone, 'git@github.com:sprocket/catalog-portal.git');
    const service = new WorktreeService(tmpDir('consola-ac-worktrees-'), () => {
      throw new Error('Unknown git provider "github".');
    });

    const error = await service
      .syncAutomationCheckout(clone, pr51, { ...process.env })
      .catch((caught: unknown) => caught);

    expect(error).not.toBeInstanceOf(HeadCheckoutError);
    expect((error as Error).message).toBe('Unknown git provider "github".');
    expect(fs.existsSync(service.automationCheckoutPathFor(pr51))).toBe(false);
  }, 30_000);

  it('turns git hooks off itself, whatever env it is given', async () => {
    const { clone, service } = setup();
    const marker = path.join(tmpDir('consola-ac-hook-'), 'hook-ran');
    fs.mkdirSync(path.join(clone, '.husky'));
    fs.writeFileSync(
      path.join(clone, '.husky', 'post-checkout'),
      `#!/bin/sh\ntouch '${marker}'\n`,
      { mode: 0o755 },
    );
    execFileSync('git', ['-C', clone, 'config', 'core.hooksPath', '.husky']);
    execFileSync('git', ['-C', clone, 'add', '.husky']);
    execFileSync('git', ['-C', clone, 'commit', '-q', '-m', 'husky']);
    execFileSync('git', ['-C', clone, 'remote', 'set-url', 'origin', clone]);

    await service.syncAutomationCheckout(clone, pr51, { ...process.env });
    await service.syncAutomationCheckout(clone, pr51, { ...process.env });
    await service.syncAutomationCheckout(clone, issue87, { ...process.env });
    expect(fs.existsSync(marker)).toBe(false);

    // The tree's hook is live: a plain checkout there runs it.
    execFileSync('git', [
      '-C',
      service.automationCheckoutPathFor(pr51),
      'checkout',
      '-q',
      '--detach',
      'HEAD',
    ]);
    expect(fs.existsSync(marker)).toBe(true);
  }, 30_000);
});

describe('WorktreeService.prune', () => {
  const pr51 = {
    provider: 'github',
    repo: 'sprocket/catalog-portal',
    type: 'pr',
    number: 51,
  } as const;

  it('refuses while the worktree holds uncommitted changes', async () => {
    const clone = path.join(tmpDir('consola-wt-prune-'), 'catalog-portal');
    initCloneWithCommit(clone, 'git@github.com:sprocket/catalog-portal.git');
    const service = new WorktreeService(tmpDir('consola-wt-root-'));
    const dir = await service.ensureWorktree(clone, pr51, { ...process.env });

    fs.writeFileSync(path.join(dir, 'wip.txt'), 'uncommitted');
    await expect(service.prune(dir)).rejects.toThrow(/uncommitted/);
    expect(fs.existsSync(dir)).toBe(true);
  }, 30_000);

  it('removes a clean worktree and unregisters it', async () => {
    const clone = path.join(tmpDir('consola-wt-prune-'), 'catalog-portal');
    initCloneWithCommit(clone, 'git@github.com:sprocket/catalog-portal.git');
    const service = new WorktreeService(tmpDir('consola-wt-root-'));
    const dir = await service.ensureWorktree(clone, pr51, { ...process.env });

    await service.prune(dir);

    expect(fs.existsSync(dir)).toBe(false);
    const list = execFileSync('git', ['-C', clone, 'worktree', 'list'], { encoding: 'utf8' });
    expect(list).not.toContain('catalog-portal-pr-51');
  }, 30_000);
});

describe('WorktreeService.managedFolders', () => {
  it("lists the root's linked worktrees, never a plain folder, a link or a run's own checkout", async () => {
    const base = fs.realpathSync(tmpDir('consola-wt-managed-'));
    const clone = path.join(base, 'catalog-portal');
    initCloneWithCommit(clone, 'git@github.com:sprocket/catalog-portal.git');
    const root = path.join(base, 'worktrees');
    fs.mkdirSync(root);
    const service = new WorktreeService(root);

    const linked = path.join(root, 'catalog-portal-1a2b3c4d');
    execFileSync('git', ['-C', clone, 'worktree', 'add', '-q', '-b', 'consola/1a2b3c4d', linked]);
    fs.mkdirSync(path.join(root, 'notes'));
    fs.symlinkSync(linked, path.join(root, 'catalog-portal-link'));
    // A run's own checkout: a `.git` pointer, its git folder in `run-git/` beside the root.
    const runOwned = path.join(root, 'catalog-portal-run-0f1e2d3c');
    fs.mkdirSync(runOwned);
    fs.writeFileSync(path.join(runOwned, '.git'), 'gitdir: elsewhere\n');
    fs.mkdirSync(path.join(base, 'run-git', 'catalog-portal-run-0f1e2d3c.git'), {
      recursive: true,
    });

    expect(service.managedFolders()).toEqual([linked]);
    await expect(service.mainRepoOf(linked)).resolves.toBe(clone);
    await expect(service.mainRepoOf(path.join(root, 'notes'))).resolves.toBeNull();
    // No root yet: nothing.
    expect(new WorktreeService(path.join(base, 'missing')).managedFolders()).toEqual([]);
  }, 30_000);
});
