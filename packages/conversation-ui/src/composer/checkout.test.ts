/**
 * The checkout strip's words and choices: whether a strip is drawn at all, which choices are
 * offered and in what order, the choice shown, what a read-only strip says, the base picker's search, what a first message carries for
 * each choice, and when a choice cannot be sent.
 */
import { describe, expect, it } from 'vite-plus/test';

import {
  CHECKOUT_NOT_READY_WORDS,
  CHECKOUT_READ_FAILED_WORDS,
  CHOOSE_A_BASE_WORDS,
  checkoutPendingWords,
  checkoutProblem,
  choiceDetail,
  choiceWords,
  CURRENT_CHECKOUT,
  firstMessageWorkspace,
  folderNameOf,
  fromBaseWords,
  lockedWords,
  matchingBases,
  NEW_WORKTREE,
  NO_BASE_WORDS,
  NO_PREVIOUS_WORKTREE_WORDS,
  offeredChoices,
  PREVIOUS_WORKTREE,
  sameWorkspace,
  shownCheckout,
  shownChoice,
  workspaceStartFor,
} from './checkout.ts';
import type { ComposerCheckout } from './checkout.ts';

const ignore = () => undefined;

const checkoutOf = (overrides: Partial<ComposerCheckout> = {}): ComposerCheckout => ({
  locked: false,
  where: { folder: '/Users/sprocket/code/catalog-portal', branch: 'main', worktree: false },
  choices: ['current', 'new-worktree', 'previous-worktree'],
  chosen: 'current',
  previous: { folderName: 'catalog-portal-1a2b3c4d', branch: 'consola/fix-login' },
  bases: ['main', 'release', 'origin/main'],
  base: 'main',
  startFromOrigin: true,
  choose: ignore,
  chooseBase: ignore,
  setStartFromOrigin: ignore,
  start: null,
  ...overrides,
});

describe('the strip', () => {
  it('is drawn before the first message alone, whatever the app hands in after', () => {
    const offered = checkoutOf();
    const lockedOne = checkoutOf({
      locked: true,
      where: { folder: '/w/catalog-portal-5e6f7a8b', branch: 'consola/fix', worktree: true },
    });
    expect(shownCheckout(offered, true)).toBe(offered);
    expect(shownCheckout(lockedOne, true)).toBe(lockedOne);
    // Once the thread has a run, none: the app says where it works elsewhere.
    expect(shownCheckout(offered, false)).toBeNull();
    expect(shownCheckout(lockedOne, false)).toBeNull();
    expect(shownCheckout(null, true)).toBeNull();
  });
});

describe('the choices', () => {
  it('lists the choices in its own order, each once', () => {
    expect(
      offeredChoices(
        checkoutOf({ choices: ['previous-worktree', 'new-worktree', 'current', 'new-worktree'] }),
      ),
    ).toEqual(['current', 'new-worktree', 'previous-worktree']);
  });

  it('offers the previous worktree only when there is one', () => {
    expect(offeredChoices(checkoutOf({ previous: null }))).toEqual(['current', 'new-worktree']);
  });

  it('stands the current checkout in when nothing is offered', () => {
    expect(offeredChoices(checkoutOf({ choices: [] }))).toEqual(['current']);
    expect(offeredChoices(checkoutOf({ choices: ['previous-worktree'], previous: null }))).toEqual([
      'current',
    ]);
  });

  it('shows the app’s choice when offered, else the first offered', () => {
    expect(shownChoice(checkoutOf({ chosen: 'new-worktree' }))).toBe('new-worktree');
    expect(shownChoice(checkoutOf({ chosen: 'previous-worktree', previous: null }))).toBe(
      'current',
    );
    expect(shownChoice(checkoutOf({ chosen: 'new-worktree', choices: ['current'] }))).toBe(
      'current',
    );
  });

  it('names each choice, the previous worktree by its branch', () => {
    expect(choiceWords('current', null)).toBe(CURRENT_CHECKOUT);
    expect(choiceWords('new-worktree', null)).toBe(NEW_WORKTREE);
    expect(choiceWords('previous-worktree', null)).toBe(PREVIOUS_WORKTREE);
    expect(choiceWords('previous-worktree', { folderName: 'x', branch: null })).toBe(
      PREVIOUS_WORKTREE,
    );
    expect(choiceWords('previous-worktree', { folderName: 'x', branch: 'consola/fix' })).toBe(
      'Previous worktree (consola/fix)',
    );
  });

  it('says the current branch beside the current checkout, the folder beside the previous', () => {
    const checkout = checkoutOf();
    expect(choiceDetail('current', checkout)).toBe('main');
    expect(choiceDetail('new-worktree', checkout)).toBeNull();
    expect(choiceDetail('previous-worktree', checkout)).toBe('catalog-portal-1a2b3c4d');
    expect(
      choiceDetail(
        'current',
        checkoutOf({ where: { folder: '/x', branch: null, worktree: false } }),
      ),
    ).toBeNull();
  });

  it('names the base a new worktree starts from', () => {
    expect(fromBaseWords('main')).toBe('From main');
    expect(fromBaseWords('origin/release')).toBe('From origin/release');
    expect(fromBaseWords(null)).toBe(NO_BASE_WORDS);
  });
});

describe('a read-only strip', () => {
  it('names a worktree by its folder, and its branch', () => {
    expect(
      lockedWords({
        folder: '/Users/sprocket/.consola/worktrees/catalog-portal-1a2b3c4d',
        branch: 'consola/fix-login',
        worktree: true,
      }),
    ).toEqual({
      label: 'catalog-portal-1a2b3c4d',
      branch: 'consola/fix-login',
      spoken: 'Works in the worktree catalog-portal-1a2b3c4d, on consola/fix-login',
    });
  });

  it('calls the session’s own folder the current checkout', () => {
    expect(
      lockedWords({
        folder: '/Users/sprocket/code/catalog-portal/',
        branch: null,
        worktree: false,
      }),
    ).toEqual({
      label: CURRENT_CHECKOUT,
      branch: null,
      spoken: 'Works in the current checkout, catalog-portal',
    });
  });

  it('reads a folder’s name from either separator', () => {
    expect(folderNameOf(String.raw`C:\code\catalog-portal`)).toBe('catalog-portal');
    expect(folderNameOf('/')).toBe('/');
  });
});

describe('the base picker’s search', () => {
  const bases = ['main', 'release/1.2', 'feature/login-form', 'origin/main', 'origin/LOGIN'];

  it('keeps the app’s order and matches every word, any case', () => {
    expect(matchingBases(bases, '').shown).toEqual(bases);
    expect(matchingBases(bases, 'MAIN').shown).toEqual(['main', 'origin/main']);
    expect(matchingBases(bases, 'login').shown).toEqual(['feature/login-form', 'origin/LOGIN']);
    expect(matchingBases(bases, 'login form').shown).toEqual(['feature/login-form']);
    expect(matchingBases(bases, 'nothing').shown).toEqual([]);
  });

  it('lists a few and counts the rest', () => {
    expect(matchingBases(bases, '', 2)).toEqual({ shown: ['main', 'release/1.2'], more: 3 });
  });
});

describe('what the first message carries', () => {
  it('carries nothing for the current checkout', () => {
    expect(
      workspaceStartFor({
        chosen: 'current',
        base: 'main',
        startFromOrigin: true,
        previousPath: '/x',
      }),
    ).toBeNull();
  });

  it('carries a new worktree from the base, fetched first only when asked', () => {
    expect(
      workspaceStartFor({
        chosen: 'new-worktree',
        base: 'main',
        startFromOrigin: true,
        previousPath: null,
      }),
    ).toEqual({ type: 'worktree', baseRef: 'main', startFromOrigin: true });
    expect(
      workspaceStartFor({
        chosen: 'new-worktree',
        base: 'main',
        startFromOrigin: null,
        previousPath: null,
      }),
    ).toEqual({ type: 'worktree', baseRef: 'main', startFromOrigin: false });
    expect(
      workspaceStartFor({
        chosen: 'new-worktree',
        base: null,
        startFromOrigin: true,
        previousPath: null,
      }),
    ).toBeNull();
  });

  it('carries the previous worktree by its path', () => {
    expect(
      workspaceStartFor({
        chosen: 'previous-worktree',
        base: 'main',
        startFromOrigin: true,
        previousPath: '/Users/sprocket/.consola/worktrees/catalog-portal-1a2b3c4d',
      }),
    ).toEqual({
      type: 'existing_worktree',
      worktreePath: '/Users/sprocket/.consola/worktrees/catalog-portal-1a2b3c4d',
    });
    expect(
      workspaceStartFor({
        chosen: 'previous-worktree',
        base: null,
        startFromOrigin: null,
        previousPath: null,
      }),
    ).toBeNull();
  });

  it('carries it with the first message alone, and never once read only', () => {
    const start = { type: 'worktree', baseRef: 'main', startFromOrigin: true } as const;
    const checkout = checkoutOf({ chosen: 'new-worktree', start });
    expect(firstMessageWorkspace(checkout, true)).toEqual(start);
    expect(firstMessageWorkspace(checkout, false)).toBeUndefined();
    expect(firstMessageWorkspace({ ...checkout, locked: true }, true)).toBeUndefined();
    expect(firstMessageWorkspace(null, true)).toBeUndefined();
    expect(firstMessageWorkspace(checkoutOf(), true)).toBeUndefined();
  });

  it('refuses a first message whose worktree cannot be described', () => {
    expect(checkoutProblem(checkoutOf({ chosen: 'new-worktree', base: null }), true)).toBe(
      CHOOSE_A_BASE_WORDS,
    );
    expect(checkoutProblem(checkoutOf({ chosen: 'previous-worktree' }), true)).toBe(
      NO_PREVIOUS_WORKTREE_WORDS,
    );
    expect(checkoutProblem(checkoutOf({ chosen: 'current' }), true)).toBeNull();
    expect(checkoutProblem(checkoutOf({ chosen: 'new-worktree' }), false)).toBeNull();
    expect(checkoutProblem(checkoutOf({ chosen: 'new-worktree', locked: true }), true)).toBeNull();
    expect(
      checkoutProblem(
        checkoutOf({
          chosen: 'new-worktree',
          start: { type: 'worktree', baseRef: 'main', startFromOrigin: false },
        }),
        true,
      ),
    ).toBeNull();
  });

  it('refuses a first message while the app has not read where it may work', () => {
    const reading = checkoutOf({ pending: { retry: null } });
    expect(checkoutProblem(reading, true)).toBe(CHECKOUT_NOT_READY_WORDS);
    const failed = checkoutOf({ pending: { retry: ignore } });
    expect(checkoutProblem(failed, true)).toBe(CHECKOUT_READ_FAILED_WORDS);
    // Only the first message waits.
    expect(checkoutProblem(reading, false)).toBeNull();
    expect(firstMessageWorkspace(reading, true)).toBeUndefined();
  });

  it('says while it reads, and that the read failed', () => {
    expect(checkoutPendingWords({ retry: null })).toBe(CHECKOUT_NOT_READY_WORDS);
    expect(checkoutPendingWords({ retry: ignore })).toBe(CHECKOUT_READ_FAILED_WORDS);
  });

  it('tells the same place from another', () => {
    const fresh = { type: 'worktree', baseRef: 'main', startFromOrigin: true } as const;
    expect(sameWorkspace(undefined, undefined)).toBe(true);
    expect(sameWorkspace(fresh, { ...fresh })).toBe(true);
    expect(sameWorkspace(fresh, undefined)).toBe(false);
    expect(sameWorkspace(fresh, { ...fresh, startFromOrigin: false })).toBe(false);
    expect(sameWorkspace(fresh, { ...fresh, baseRef: 'release' })).toBe(false);
    expect(
      sameWorkspace(
        { type: 'existing_worktree', worktreePath: '/a' },
        { type: 'existing_worktree', worktreePath: '/a' },
      ),
    ).toBe(true);
    expect(sameWorkspace({ type: 'existing_worktree', worktreePath: '/a' }, fresh)).toBe(false);
  });
});
