import { describe, expect, it } from 'vitest';
import type { Session } from '../../../shared/workspace';
import {
  asksMainAboutWorktree,
  CHECKING_WORKTREE,
  deleteDescription,
  deleteOptionsOf,
  withPreview,
} from './deleteSessionChoice';
import type { DeleteRequest } from './deleteSessionChoice';

const session = { id: 's-1', name: 'Fix the login form' } as Session;
const request: DeleteRequest = { workspaceId: 'w-1', session, label: 'Fix the login form' };
const CHOICE = {
  path: '/Users/sprocket/.consola/worktrees/catalog-portal-5e6f7a8b',
  branch: 'consola/fix-login-form',
  defaultRemove: true,
};

describe('the delete confirmation', () => {
  it('asks main only about a session that works in a folder of its own, or did', () => {
    expect(asksMainAboutWorktree({})).toBe(false);
    expect(asksMainAboutWorktree({ cwd: '/w/catalog-portal-pr-12' })).toBe(true);
    // A conversation whose thread moved into a worktree has only agentCwd.
    expect(asksMainAboutWorktree({ agentCwd: '/w/catalog-portal-5e6f7a8b' })).toBe(true);
    expect(
      asksMainAboutWorktree({
        removedWorktree: { path: '/w/catalog-portal-pr-12' } as Session['removedWorktree'],
      }),
    ).toBe(true);
  });

  it("says what goes, then main's sentence, or that it is still asked", () => {
    expect(deleteDescription('Fix it', undefined)).toBe(
      `Delete session "Fix it"? This will remove the session and its chat history. ${CHECKING_WORKTREE}`,
    );
    expect(deleteDescription('Fix it', null)).toBe(
      'Delete session "Fix it"? This will remove the session and its chat history.',
    );
    expect(deleteDescription('Fix it', 'Removing its worktree keeps branch main.')).toBe(
      'Delete session "Fix it"? This will remove the session and its chat history. Removing its worktree keeps branch main.',
    );
  });

  it("starts the checkbox on main's default", () => {
    const answered = withPreview(request, { worktree: 'Removing its worktree…', choice: CHOICE });
    expect(answered.worktree).toBe('Removing its worktree…');
    expect(answered.choice).toEqual(CHOICE);
    expect(answered.removeWorktree).toBe(true);
    expect(
      withPreview(request, { worktree: null, choice: { ...CHOICE, defaultRemove: false } })
        .removeWorktree,
    ).toBe(false);
    const plain = withPreview(request, { worktree: 'Its worktree stays: in use.' });
    expect(plain.choice).toBeUndefined();
    expect(plain.removeWorktree).toBeUndefined();
  });

  it("carries the person's answer either way, and nothing without a choice", () => {
    expect(deleteOptionsOf({ choice: CHOICE, removeWorktree: false })).toEqual({
      removeWorktree: false,
    });
    expect(
      deleteOptionsOf({ choice: { ...CHOICE, defaultRemove: false }, removeWorktree: true }),
    ).toEqual({
      removeWorktree: true,
    });
    expect(deleteOptionsOf({ choice: CHOICE })).toEqual({ removeWorktree: true });
    expect(deleteOptionsOf({})).toBeUndefined();
  });
});
