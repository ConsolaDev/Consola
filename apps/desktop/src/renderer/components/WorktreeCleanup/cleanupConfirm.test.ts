import { describe, expect, it } from 'vitest';
import { cleanUpNowDescription, cleanUpNowTitle, turnOnDescription } from './cleanupConfirm';

const held = (name: string, tree: string) => ({
  tree,
  sessions: [{ id: `s-${name}`, name, workspaceId: 'ws-1' }],
});
const orphan = (tree: string) => ({ tree, sessions: [] });

describe('the question before a rule that removes worktrees now', () => {
  it('names the sessions whose worktrees go, as before', () => {
    expect(turnOnDescription([held('Ship the redirect', '/w/catalog-portal-session-done')])).toBe(
      'Turning this on removes the worktree of “Ship the redirect” right away. Their sessions stay, and a worktree is rebuilt when its session is opened. Dependencies and build output are not restored.',
    );
  });

  it('names a worktree no session uses by its folder, with nothing said of sessions', () => {
    expect(turnOnDescription([orphan('/w/catalog-portal-9f8e7d6c')])).toBe(
      'Turning this on removes the worktree no session uses (“catalog-portal-9f8e7d6c”) right away. Dependencies and build output are not restored.',
    );
  });

  it('says both when both go', () => {
    expect(
      turnOnDescription([
        held('Ship the redirect', '/w/a'),
        held('Old experiment', '/w/b'),
        orphan('/w/catalog-portal-9f8e7d6c'),
        orphan('/w/catalog-portal-1a2b3c4d'),
      ]),
    ).toBe(
      'Turning this on removes the worktrees of “Ship the redirect”, “Old experiment” and the 2 worktrees no session uses (“catalog-portal-9f8e7d6c”, “catalog-portal-1a2b3c4d”) right away. Their sessions stay, and a worktree is rebuilt when its session is opened. Dependencies and build output are not restored.',
    );
  });
});

describe('the question before Clean up now removes worktrees no session uses', () => {
  it('counts them and names each by its folder', () => {
    expect(cleanUpNowTitle([orphan('/w/catalog-portal-9f8e7d6c')])).toBe(
      'Remove 1 worktree no session uses?',
    );
    expect(cleanUpNowDescription([orphan('/w/catalog-portal-9f8e7d6c')])).toBe(
      'Clean up now removes the worktree no session uses (“catalog-portal-9f8e7d6c”), and its branch if Consola made it. No session will rebuild it.',
    );
    const two = [orphan('/w/catalog-portal-9f8e7d6c'), orphan('/w/catalog-portal-1a2b3c4d')];
    expect(cleanUpNowTitle(two)).toBe('Remove 2 worktrees no session uses?');
    expect(cleanUpNowDescription(two)).toBe(
      'Clean up now removes the 2 worktrees no session uses (“catalog-portal-9f8e7d6c”, “catalog-portal-1a2b3c4d”), and each one’s branch if Consola made it. No session will rebuild them.',
    );
  });
});
