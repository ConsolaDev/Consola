import { describe, expect, it } from 'vitest';
import type { OrchestrationV2ThreadProjection } from '@consola/conversation';
import type { ConversationCheckoutOptions } from '../../../shared/machineConversation';
import { keepSessionsOf } from '../../services/conversationRegistry';
import {
  checkoutFor,
  checkoutReadFailed,
  checkoutReadStarted,
  heldCheckoutOf,
  keepCheckoutOptions,
  pickCheckout,
} from './checkoutChoice';
import type { CheckoutPick } from './checkoutChoice';

type Projection = Pick<OrchestrationV2ThreadProjection, 'thread' | 'runs'>;

const OPTIONS: ConversationCheckoutOptions = {
  folder: '/Users/sprocket/code/catalog-portal',
  offersWorktrees: true,
  current: { branch: 'main', isWorktree: false },
  bases: ['main', 'release', 'origin/main'],
  defaultBase: 'main',
  hasRemote: true,
  previous: {
    path: '/Users/sprocket/.consola/worktrees/catalog-portal-1a2b3c4d',
    branch: 'consola/fix-login',
  },
  defaultChoice: 'current',
};

const projectionOf = (
  more: { worktreePath?: string | null; branch?: string | null; runs?: number } = {},
): Projection =>
  ({
    thread: { worktreePath: more.worktreePath ?? null, branch: more.branch ?? null },
    runs: Array.from({ length: more.runs ?? 0 }, () => ({})),
  }) as unknown as Projection;

const readAgain = () => undefined;

function checkout(
  options: ConversationCheckoutOptions | null,
  projection: Projection | null = projectionOf(),
  pick: CheckoutPick = {},
  read: {
    workspaceDefault?: 'current' | 'new-worktree';
    readFailed?: boolean;
    liveBranch?: string | null;
  } = {},
) {
  const changes: CheckoutPick[] = [];
  const made = checkoutFor({
    options,
    pick,
    projection,
    change: (update) => changes.push(update),
    workspaceDefault: read.workspaceDefault ?? 'current',
    readFailed: read.readFailed ?? false,
    retry: readAgain,
    liveBranch: read.liveBranch,
  });
  return { made, changes };
}

describe("an empty conversation's checkout", () => {
  it('offers the current checkout, a new worktree and the previous one, on the default', () => {
    const { made } = checkout(OPTIONS);
    expect(made?.locked).toBe(false);
    expect(made?.choices).toEqual(['current', 'new-worktree', 'previous-worktree']);
    expect(made?.chosen).toBe('current');
    expect(made?.where).toEqual({
      folder: '/Users/sprocket/code/catalog-portal',
      branch: 'main',
      worktree: false,
    });
    expect(made?.previous).toEqual({
      folderName: 'catalog-portal-1a2b3c4d',
      branch: 'consola/fix-login',
    });
    expect(made?.base).toBe('main');
    expect(made?.startFromOrigin).toBe(true);
    expect(made?.start).toBeNull();
  });

  it("starts on the workspace's choice, and carries the worktree it asks for", () => {
    const { made } = checkout({ ...OPTIONS, defaultChoice: 'new-worktree' });
    expect(made?.chosen).toBe('new-worktree');
    expect(made?.start).toEqual({ type: 'worktree', baseRef: 'main', startFromOrigin: true });
  });

  it("follows the person's pick over the defaults", () => {
    const { made } = checkout(OPTIONS, projectionOf(), {
      choice: 'new-worktree',
      base: 'release',
      startFromOrigin: false,
    });
    expect(made?.start).toEqual({ type: 'worktree', baseRef: 'release', startFromOrigin: false });
    const previous = checkout(OPTIONS, projectionOf(), { choice: 'previous-worktree' }).made;
    expect(previous?.start).toEqual({
      type: 'existing_worktree',
      worktreePath: '/Users/sprocket/.consola/worktrees/catalog-portal-1a2b3c4d',
    });
  });

  it('drops a base the person picked once the refreshed list no longer has it', () => {
    const gone = checkout({ ...OPTIONS, bases: ['main', 'origin/main'] }, projectionOf(), {
      choice: 'new-worktree',
      base: 'release',
    }).made;
    expect(gone?.base).toBe('main');
    expect(gone?.start).toEqual({ type: 'worktree', baseRef: 'main', startFromOrigin: true });
    // Still listed: kept.
    expect(
      checkout(OPTIONS, projectionOf(), { choice: 'new-worktree', base: 'release' }).made?.base,
    ).toBe('release');
    // No branch left at all: no new worktree to offer.
    const none = checkout({ ...OPTIONS, bases: [], defaultBase: null }, projectionOf(), {
      choice: 'new-worktree',
      base: 'release',
    }).made;
    expect(none?.base).toBeNull();
    expect(none?.choices).not.toContain('new-worktree');
  });

  it('hands each change to the store', () => {
    const { made, changes } = checkout(OPTIONS);
    made?.choose('new-worktree');
    made?.chooseBase('origin/main');
    made?.setStartFromOrigin(false);
    expect(changes).toEqual([
      { choice: 'new-worktree' },
      { base: 'origin/main' },
      { startFromOrigin: false },
    ]);
  });

  it('offers no new worktree with no base, and no previous one with none found', () => {
    const { made } = checkout({
      ...OPTIONS,
      bases: [],
      defaultBase: null,
      previous: null,
      defaultChoice: 'new-worktree',
    });
    expect(made?.choices).toEqual(['current']);
    expect(made?.chosen).toBe('current');
    expect(made?.start).toBeNull();
  });

  it('draws no origin switch without a remote', () => {
    expect(checkout({ ...OPTIONS, hasRemote: false }).made?.startFromOrigin).toBeNull();
  });

  it('draws nothing until the options and the thread have come', () => {
    expect(checkout(null).made).toBeNull();
    expect(checkout(OPTIONS, null).made).toBeNull();
  });

  it('holds the first message while the options are unread and new conversations get a worktree', () => {
    const { made } = checkout(null, projectionOf(), {}, { workspaceDefault: 'new-worktree' });
    expect(made?.locked).toBe(false);
    expect(made?.pending).toEqual({ retry: null });
    expect(made?.start).toBeNull();
    // Nothing to choose until they come.
    expect(made?.choices).toEqual(['current']);
    // Not before the thread has come, nor for a thread that has a run.
    expect(checkout(null, null, {}, { workspaceDefault: 'new-worktree' }).made).toBeNull();
    expect(
      checkout(null, projectionOf({ runs: 1 }), {}, { workspaceDefault: 'new-worktree' }).made,
    ).toBeNull();
  });

  it('offers to read again once the read failed', () => {
    const { made } = checkout(
      null,
      projectionOf(),
      {},
      { workspaceDefault: 'new-worktree', readFailed: true },
    );
    expect(made?.pending).toEqual({ retry: readAgain });
  });

  it('sends the first message as today while unread where the default is the current checkout', () => {
    expect(checkout(null, projectionOf(), {}, { workspaceDefault: 'current' }).made).toBeNull();
    expect(
      checkout(null, projectionOf(), {}, { workspaceDefault: 'current', readFailed: true }).made,
    ).toBeNull();
  });

  it('is pending no more once the options come, whatever an earlier read did', () => {
    const { made } = checkout(
      { ...OPTIONS, defaultChoice: 'new-worktree' },
      projectionOf(),
      {},
      { workspaceDefault: 'new-worktree', readFailed: true },
    );
    expect(made?.pending).toBeUndefined();
    expect(made?.start).toEqual({ type: 'worktree', baseRef: 'main', startFromOrigin: true });
    // A folder that offers no worktrees: the first message goes as today.
    expect(
      checkout(
        { ...OPTIONS, offersWorktrees: false, defaultChoice: 'new-worktree' },
        projectionOf(),
        {},
        { workspaceDefault: 'new-worktree' },
      ).made,
    ).toBeNull();
  });

  it('draws nothing where there is nothing to choose and nothing to say', () => {
    const none = {
      ...OPTIONS,
      offersWorktrees: false,
      current: { branch: null, isWorktree: false },
    };
    expect(checkout(none).made).toBeNull();
  });
});

describe('the current branch', () => {
  it('follows the checkout as the window reads it now, not as main read it', () => {
    const { made } = checkout(OPTIONS, projectionOf(), {}, { liveBranch: 'release' });
    expect(made?.where.branch).toBe('release');
    // The base followed the current branch, so it follows it on.
    expect(made?.base).toBe('release');
    // A detached checkout names no branch.
    expect(checkout(OPTIONS, projectionOf(), {}, { liveBranch: null }).made?.where.branch).toBe(
      null,
    );
    // Not read yet: main's word stands.
    expect(checkout(OPTIONS).made?.where.branch).toBe('main');
  });

  it('keeps a base that was not the current branch, one not listed, and the person’s', () => {
    expect(
      checkout(
        { ...OPTIONS, defaultBase: 'origin/main' },
        projectionOf(),
        {},
        { liveBranch: 'release' },
      ).made?.base,
    ).toBe('origin/main');
    // A branch made since main read the bases is not one to start from yet.
    const fresh = checkout(OPTIONS, projectionOf(), {}, { liveBranch: 'feature/new' }).made;
    expect(fresh?.where.branch).toBe('feature/new');
    expect(fresh?.base).toBe('main');
    expect(
      checkout(OPTIONS, projectionOf(), { base: 'origin/main' }, { liveBranch: 'release' }).made
        ?.base,
    ).toBe('origin/main');
  });

  it("never replaces the thread's own worktree's branch", () => {
    const { made } = checkout(
      OPTIONS,
      projectionOf({ worktreePath: '/w/catalog-portal-5e6f7a8b', branch: 'consola/fix', runs: 1 }),
      {},
      { liveBranch: 'release' },
    );
    expect(made?.where.branch).toBe('consola/fix');
  });
});

describe('read only', () => {
  it('once the thread has a run, saying the current checkout', () => {
    const { made } = checkout(OPTIONS, projectionOf({ runs: 1 }), { choice: 'new-worktree' });
    expect(made?.locked).toBe(true);
    expect(made?.where.worktree).toBe(false);
    expect(made?.start).toBeNull();
  });

  it('says nothing while the first run waits on its worktree, or its making failed or stopped', () => {
    const firstRun = (status: string, startedAt: string | null): Projection =>
      ({
        thread: { worktreePath: null, branch: null },
        runs: [
          {
            id: 'run-1',
            ordinal: 1,
            status,
            startedAt,
            completedAt: null,
            workspacePreparation: { type: 'worktree' },
          },
        ],
      }) as unknown as Projection;
    // The setup card says where it will work: no strip says "current checkout" meanwhile.
    for (const status of ['preparing', 'failed', 'interrupted']) {
      expect(checkout(OPTIONS, firstRun(status, null)).made).toBeNull();
    }
    // Released in the session's own folder: it started there, and the strip says so.
    const { made } = checkout(OPTIONS, firstRun('running', '2026-12-04T08:00:00.000Z'));
    expect(made?.locked).toBe(true);
    expect(made?.where.worktree).toBe(false);
  });

  it("names the thread's own worktree, whatever main read of the folder", () => {
    const { made } = checkout(
      OPTIONS,
      projectionOf({
        worktreePath: '/Users/sprocket/.consola/worktrees/catalog-portal-5e6f7a8b',
        branch: 'consola/fix-login-form',
        runs: 1,
      }),
    );
    expect(made?.locked).toBe(true);
    expect(made?.where).toEqual({
      folder: '/Users/sprocket/.consola/worktrees/catalog-portal-5e6f7a8b',
      branch: 'consola/fix-login-form',
      worktree: true,
    });
    // Even where main offers no worktrees there (a host started without them).
    expect(
      checkout(
        { ...OPTIONS, offersWorktrees: false },
        projectionOf({ worktreePath: '/w/catalog-portal-5e6f7a8b', runs: 1 }),
      ).made?.where.worktree,
    ).toBe(true);
  });

  it('for a folder that is a worktree already, before any message', () => {
    const { made } = checkout({
      ...OPTIONS,
      folder: '/Users/sprocket/.consola/worktrees/catalog-portal-pr-12',
      offersWorktrees: false,
      current: { branch: 'fix/search', isWorktree: true },
    });
    expect(made?.locked).toBe(true);
    expect(made?.where).toEqual({
      folder: '/Users/sprocket/.consola/worktrees/catalog-portal-pr-12',
      branch: 'fix/search',
      worktree: true,
    });
    expect(made?.start).toBeNull();
  });
});

describe('the store', () => {
  it('keeps the pick and the options across a remount, and lets them go with the session', () => {
    pickCheckout('s-1', { choice: 'new-worktree' });
    pickCheckout('s-1', { base: 'release' });
    keepCheckoutOptions('s-1', OPTIONS);
    pickCheckout('s-2', { choice: 'previous-worktree' });
    expect(heldCheckoutOf('s-1')).toEqual({
      pick: { choice: 'new-worktree', base: 'release' },
      options: OPTIONS,
      readFailed: false,
    });

    keepSessionsOf(new Set(['s-1']));
    expect(heldCheckoutOf('s-1').pick.choice).toBe('new-worktree');
    expect(heldCheckoutOf('s-2')).toEqual({ pick: {}, options: null, readFailed: false });
    keepSessionsOf(new Set());
    expect(heldCheckoutOf('s-1')).toEqual({ pick: {}, options: null, readFailed: false });
  });

  it('says a read failed until it is read again or read', () => {
    checkoutReadFailed('s-3');
    expect(heldCheckoutOf('s-3').readFailed).toBe(true);
    checkoutReadStarted('s-3');
    expect(heldCheckoutOf('s-3').readFailed).toBe(false);
    checkoutReadFailed('s-3');
    keepCheckoutOptions('s-3', OPTIONS);
    expect(heldCheckoutOf('s-3')).toEqual({ pick: {}, options: OPTIONS, readFailed: false });
    keepSessionsOf(new Set());
  });
});
