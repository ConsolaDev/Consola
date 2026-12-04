/**
 * The worktree setup's facts and words: a failed preparation read from the thread (only the
 * latest run's, only before it started, only with the host's failure item), which card shows, its
 * heading, what a screen reader is told, and what a stage says.
 */
import { RunId } from '@consola/conversation';
import { describe, expect, it } from 'vite-plus/test';

import { RUN_ID, runOf, threadWith } from '../testing/composer.ts';
import {
  failedSetupRun,
  preparingRun,
  setupFailureItem,
  snapshotOf,
  stageOf,
} from '../testing/worktreeSetup.ts';
import {
  NO_SETUP_REASON_WORDS,
  SETTING_UP_WORDS,
  SETUP_CANCELLED_WORDS,
  SETUP_FAILED_WORDS,
  setupPlaceWords,
  shownStages,
  stageTrailing,
  worktreeSetupAnnouncement,
  worktreeSetupFailure,
  worktreeSetupHeading,
  worktreeSetupShown,
} from './worktreeSetup.ts';

describe('a failed preparation, read from the thread', () => {
  it('is the latest run’s, failed before it started, with the host’s words', () => {
    const projection = threadWith([setupFailureItem('The base branch main was not found.')], {
      runs: [failedSetupRun()],
    });
    expect(worktreeSetupFailure(projection)).toEqual({
      runId: RUN_ID,
      words: 'The base branch main was not found.',
    });
  });

  it('says the host gave no reason when it gave none', () => {
    const projection = threadWith([setupFailureItem('  ')], { runs: [failedSetupRun()] });
    expect(worktreeSetupFailure(projection)?.words).toBe(NO_SETUP_REASON_WORDS);
  });

  it('is none while it prepares, once retried, or once the run started', () => {
    expect(worktreeSetupFailure(threadWith([], { runs: [preparingRun()] }))).toBeNull();
    // Retried: the failure item is cancelled and the run prepares again.
    expect(
      worktreeSetupFailure(
        threadWith([setupFailureItem('Gone', 'cancelled')], { runs: [preparingRun()] }),
      ),
    ).toBeNull();
    expect(
      worktreeSetupFailure(
        threadWith([setupFailureItem('Gone')], { runs: [{ ...runOf('failed') }] }),
      ),
    ).toBeNull();
    expect(worktreeSetupFailure(null)).toBeNull();
  });

  it('is none for a run that asked for no worktree, or with no failure item', () => {
    const plain = { ...runOf('failed'), startedAt: null };
    expect(
      worktreeSetupFailure(threadWith([setupFailureItem('Gone')], { runs: [plain] })),
    ).toBeNull();
    expect(worktreeSetupFailure(threadWith([], { runs: [failedSetupRun()] }))).toBeNull();
  });

  it('is none once a later run has run past it', () => {
    const later = {
      ...runOf('completed', RunId.make('run-sprocket-2')),
      ordinal: 2,
      completedAt: runOf('completed').requestedAt,
    };
    expect(
      worktreeSetupFailure(
        threadWith([setupFailureItem('Gone')], { runs: [failedSetupRun(), later] }),
      ),
    ).toBeNull();
  });
});

describe('the card', () => {
  const failed = { runId: RUN_ID, words: 'The base branch main was not found.' };

  it('shows a failure first, then a setup under way, and nothing once it finished', () => {
    expect(worktreeSetupShown({ snapshot: null, failed })).toBe('failed');
    expect(worktreeSetupShown({ snapshot: snapshotOf('running', []), failed })).toBe('failed');
    expect(worktreeSetupShown({ snapshot: snapshotOf('running', []), failed: null })).toBe(
      'running',
    );
    expect(worktreeSetupShown({ snapshot: snapshotOf('done', []), failed: null })).toBeNull();
    // Cancelled to work in the current checkout: the run goes on, so nothing is said.
    expect(worktreeSetupShown({ snapshot: snapshotOf('cancelled', []), failed: null })).toBeNull();
    expect(worktreeSetupShown({ snapshot: null, failed: null })).toBeNull();
    expect(worktreeSetupShown(null)).toBeNull();
  });

  it('heads a setup, a failure and a cancel', () => {
    expect(worktreeSetupHeading({ snapshot: snapshotOf('running', []), failed: null })).toBe(
      SETTING_UP_WORDS,
    );
    expect(worktreeSetupHeading({ snapshot: null, failed })).toBe(SETUP_FAILED_WORDS);
    expect(worktreeSetupHeading({ snapshot: snapshotOf('cancelled', []), failed })).toBe(
      SETUP_CANCELLED_WORDS,
    );
  });

  it('tells a screen reader what it says, never a stage’s progress', () => {
    expect(
      worktreeSetupAnnouncement({
        snapshot: snapshotOf('running', [stageOf('checkout', 'running', { percent: 40 })]),
        failed: null,
      }),
    ).toBe('Setting up a worktree. Your message runs once the worktree is ready.');
    expect(worktreeSetupAnnouncement({ snapshot: null, failed })).toBe(
      'The worktree could not be set up: The base branch main was not found.',
    );
    expect(worktreeSetupAnnouncement(null)).toBe('');
  });

  it('names the branch and the base', () => {
    expect(setupPlaceWords(snapshotOf('running', []))).toBe('consola/1a2b3c4d, from main');
    expect(setupPlaceWords(snapshotOf('running', [], { baseRef: null }))).toBe('consola/1a2b3c4d');
    expect(setupPlaceWords(snapshotOf('running', [], { branch: null }))).toBe('From main');
    expect(setupPlaceWords(null)).toBeNull();
  });
});

describe('a stage', () => {
  it('lists the host’s stages but a setup script', () => {
    const stages = [
      stageOf('fetch', 'done'),
      stageOf('checkout', 'running'),
      stageOf('setup-script', 'pending'),
      stageOf('agent', 'pending'),
    ];
    expect(shownStages(snapshotOf('running', stages)).map((stage) => stage.id)).toEqual([
      'fetch',
      'checkout',
      'agent',
    ]);
    expect(shownStages(null)).toEqual([]);
  });

  it('says how far a checkout is, a skip, or the host’s detail', () => {
    expect(stageTrailing(stageOf('checkout', 'running', { percent: 40 }))).toBe('40%');
    expect(stageTrailing(stageOf('checkout', 'done', { percent: 100 }))).toBeNull();
    expect(stageTrailing(stageOf('fetch', 'skipped'))).toBe('skipped');
    expect(stageTrailing(stageOf('fetch', 'skipped', { detail: 'no remote' }))).toBe('no remote');
    expect(stageTrailing(stageOf('fetch', 'pending', { detail: 'origin' }))).toBeNull();
    expect(stageTrailing(stageOf('fetch', 'done', { detail: 'origin/main' }))).toBe('origin/main');
  });
});
