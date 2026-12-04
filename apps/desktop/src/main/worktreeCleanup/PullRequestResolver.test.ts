import { describe, expect, it } from 'vitest';
import type { Session, Workspace } from '../../shared/workspace';
import type { GitProviderDriver } from '../providers/GitProviderDriver';
import type { WorktreeInspection } from '../WorktreeService';
import { PullRequestResolver } from './PullRequestResolver';

/**
 * Which pull request explains a session, read from the worktree it works in: a conversation's
 * thread moves it into its own worktree (`agentCwd`), its own folder staying the scope's.
 */

const ROOT = '/Users/sprocket/.consola/worktrees';
const SCOPE = '/Users/sprocket/catalog-portal';

const workspace = { id: 'ws-1', provider: { id: 'github', accountLogin: 'sprocket' } } as Workspace;
const driver = {
  repoOfRemote: () => 'sprocket/catalog-portal',
  lookupPullRequests: async () => [],
} as unknown as GitProviderDriver;

const session = (overrides: Partial<Session>): Session =>
  ({ id: 's-1', name: 'Fix search', ...overrides }) as Session;

function resolver(inspected: string[]) {
  return new PullRequestResolver({
    driverFor: () => driver,
    composeEnv: async () => ({}),
    worktrees: {
      isManagedPath: (dir) => dir.startsWith(`${ROOT}/`),
      inspect: async (dir) => {
        inspected.push(dir);
        return {
          isLinkedWorktree: true,
          remoteBranch: `consola/${dir.slice(ROOT.length + 1)}`,
          originUrl: 'git@github.com:sprocket/catalog-portal.git',
        } as WorktreeInspection;
      },
    },
  });
}

describe('PullRequestResolver.attribute', () => {
  it('reads the worktree a conversation’s thread moved into', async () => {
    const inspected: string[] = [];
    const attribution = await resolver(inspected).attribute(
      workspace,
      session({ onMachineHost: true, agentCwd: `${ROOT}/catalog-portal-1a2b3c4d` }),
    );
    expect(inspected).toEqual([`${ROOT}/catalog-portal-1a2b3c4d`]);
    expect(attribution).toMatchObject({
      query: { repo: 'sprocket/catalog-portal', headBranch: 'consola/catalog-portal-1a2b3c4d' },
    });
  });

  it('prefers a conversation’s own worktree, and falls back to the session’s folder', async () => {
    const inspected: string[] = [];
    await resolver(inspected).attribute(
      workspace,
      session({
        onMachineHost: true,
        cwd: `${ROOT}/catalog-portal-own`,
        agentCwd: `${ROOT}/catalog-portal-moved`,
      }),
    );
    // A folder that is no worktree of Consola's leaves the session's own.
    await resolver(inspected).attribute(
      workspace,
      session({
        onMachineHost: true,
        cwd: `${ROOT}/catalog-portal-own`,
        agentCwd: `${SCOPE}/.claude/worktrees/x`,
      }),
    );
    expect(inspected).toEqual([`${ROOT}/catalog-portal-moved`, `${ROOT}/catalog-portal-own`]);
  });

  it('counts a terminal agent’s visit to another worktree as no reason the session exists', async () => {
    const inspected: string[] = [];
    expect(
      await resolver(inspected).attribute(
        workspace,
        session({ cwd: SCOPE, agentCwd: `${ROOT}/catalog-portal-visited` }),
      ),
    ).toBeNull();
    expect(inspected).toEqual([]);
  });

  it('attributes nothing to a session in no worktree of Consola’s', async () => {
    const inspected: string[] = [];
    expect(
      await resolver(inspected).attribute(
        workspace,
        session({ onMachineHost: true, agentCwd: `${SCOPE}/packages` }),
      ),
    ).toBeNull();
    expect(inspected).toEqual([]);
  });
});
