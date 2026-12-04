/**
 * The worktree setup card in a real page, on the composer's box: while the host sets the worktree
 * up, its stages with how each stands, the branch and the base, Cancel and Work in the current
 * checkout; after a failure (read from the thread, with no snapshot, as after a restart) the host's
 * words, Retry and Work in the current checkout; after a cancel, its heading; nothing once the
 * setup finished, or with no `worktreeSetup`. A move is one at a time, `aria-disabled` while the
 * host has it, and a refusal is said in the host's words; the card takes no keyboard as it comes,
 * announces itself politely, and a move or the card that goes with the keyboard hands it to the
 * box. It reads in both appearances.
 */
import type { WorktreeSetupAction } from '@consola/conversation/worktrees';
import { act } from 'react';
import { describe, expect, it } from 'vite-plus/test';
import { userEvent } from 'vite-plus/test/browser';

import { RUN_ID, recordingRunner, threadWith } from '../testing/composer.ts';
import { FIXTURE_THREAD } from '../testing/items.ts';
import { render } from '../testing/render.tsx';
import type { Appearance } from '../testing/render.tsx';
import {
  failedSetupRun,
  preparingRun,
  setupFailureItem,
  snapshotOf,
  stageOf,
} from '../testing/worktreeSetup.ts';
import { ConversationComposer } from './ConversationComposer.tsx';
import type { ConversationComposerProps } from './ConversationComposer.tsx';
import {
  CANCEL_SETUP_WORDS,
  RETRY_SETUP_WORDS,
  SETTING_UP_WORDS,
  SETUP_CANCELLED_WORDS,
  SETUP_FAILED_WORDS,
  WORK_IN_CURRENT_CHECKOUT,
  worktreeSetupFailure,
} from './worktreeSetup.ts';
import type { ComposerWorktreeSetup } from './worktreeSetup.ts';

const RUNNING = snapshotOf('running', [
  stageOf('fetch', 'done', { detail: 'origin/main' }),
  stageOf('checkout', 'running', { percent: 40 }),
  stageOf('submodules', 'skipped'),
  stageOf('agent', 'pending'),
]);

const FAILED_THREAD = threadWith([setupFailureItem('The base branch main was not found.')], {
  runs: [failedSetupRun()],
});

/** A setup whose every action is recorded, and settles as `answer` says. */
function setupOf(
  more: Partial<ComposerWorktreeSetup> = {},
  answer: (action: WorktreeSetupAction) => Promise<void> = async () => undefined,
) {
  const actions: WorktreeSetupAction[] = [];
  const setup: ComposerWorktreeSetup = {
    snapshot: RUNNING,
    failed: null,
    act: (action) => {
      actions.push(action);
      return answer(action);
    },
    ...more,
  };
  return { setup, actions };
}

const composer = (props: Partial<ConversationComposerProps>) => (
  <ConversationComposer
    projection={threadWith([], { runs: [preparingRun()] })}
    runCommand={recordingRunner().run}
    threadId={FIXTURE_THREAD}
    {...props}
  />
);

const cardIn = (container: HTMLElement) =>
  container.querySelector<HTMLElement>('section.cui-worktree-setup');

const moveNamed = (container: HTMLElement, name: string) =>
  [...container.querySelectorAll<HTMLButtonElement>('.cui-worktree-setup button')].find(
    (button) => button.textContent === name,
  );

const moves = (container: HTMLElement) =>
  [...container.querySelectorAll('.cui-worktree-setup button')].map((button) => button.textContent);

const statusRegions = (container: HTMLElement) =>
  [...container.querySelectorAll('[role="status"]')].map((region) => region.textContent);

describe('while it is set up', () => {
  it('shows the stages, the branch and the base, and Cancel and the current checkout', async () => {
    const { setup } = setupOf();
    const { container } = await render(composer({ worktreeSetup: setup }));
    const card = cardIn(container);
    expect(card?.getAttribute('aria-label')).toBe('Worktree setup');
    expect(card?.dataset.phase).toBe('running');
    expect(card?.textContent).toContain(SETTING_UP_WORDS);
    expect(card?.textContent).toContain('consola/1a2b3c4d, from main');
    const stages = [...(card?.querySelectorAll('li') ?? [])];
    expect(stages.map((stage) => stage.dataset.stage)).toEqual([
      'fetch',
      'checkout',
      'submodules',
      'agent',
    ]);
    expect(stages.map((stage) => stage.dataset.status)).toEqual([
      'done',
      'running',
      'skipped',
      'pending',
    ]);
    expect(stages.map((stage) => stage.textContent)).toEqual([
      'Fetch base branch, doneorigin/main',
      'Check out files, under way40%',
      'Init submodules, skippedskipped',
      'Start agent, to come',
    ]);
    expect(moves(container)).toEqual([CANCEL_SETUP_WORDS, WORK_IN_CURRENT_CHECKOUT]);
    // Wholly above the box, none of it under it, once it has come in (the spinner turns for
    // good, so only the card's own entrance is waited for).
    await Promise.all(card!.getAnimations().map((animation) => animation.finished));
    const box = container.querySelector('.cui-composer-card') as HTMLElement;
    expect(card!.getBoundingClientRect().bottom).toBeLessThanOrEqual(
      box.getBoundingClientRect().top,
    );
  });

  it('takes no keyboard as it comes, and says itself politely', async () => {
    const { setup } = setupOf();
    const { container, rerender } = await render(composer({}));
    expect(statusRegions(container)).toContain('');
    await rerender(composer({ worktreeSetup: setup }));
    expect(cardIn(container)?.contains(document.activeElement)).toBe(false);
    expect(statusRegions(container)).toContain(
      'Setting up a worktree. Your message runs once the worktree is ready.',
    );
  });

  it('cancels, and works in the current checkout, one move at a time', async () => {
    const settles: Array<() => void> = [];
    const { setup, actions } = setupOf(
      {},
      () =>
        new Promise<void>((resolve) => {
          settles.push(resolve);
        }),
    );
    const { container } = await render(composer({ worktreeSetup: setup }));
    const cancel = moveNamed(container, CANCEL_SETUP_WORDS) as HTMLButtonElement;
    await userEvent.click(cancel);
    expect(actions).toEqual(['cancel']);
    expect(cancel.getAttribute('aria-disabled')).toBe('true');
    expect(moveNamed(container, WORK_IN_CURRENT_CHECKOUT)?.getAttribute('aria-disabled')).toBe(
      'true',
    );
    // Pressed again while the host has it (Playwright presses no button that says it is
    // unavailable, so the page's own click): nothing more is sent.
    await act(async () => moveNamed(container, WORK_IN_CURRENT_CHECKOUT)?.click());
    expect(actions).toEqual(['cancel']);
    await act(async () => settles[0]?.());
    expect(cancel.getAttribute('aria-disabled')).not.toBe('true');
    await userEvent.click(moveNamed(container, WORK_IN_CURRENT_CHECKOUT) as HTMLButtonElement);
    expect(actions).toEqual(['cancel', 'current-checkout']);
  });

  it('says a refusal in the host’s words', async () => {
    const { setup } = setupOf({}, async () => {
      throw new Error('The worktree is already made.');
    });
    const { container } = await render(composer({ worktreeSetup: setup }));
    await userEvent.click(moveNamed(container, CANCEL_SETUP_WORDS) as HTMLButtonElement);
    await expect
      .poll(() => cardIn(container)?.querySelector('[role="alert"]')?.textContent)
      .toBe('The worktree is already made.');
  });
});

describe('after a failure', () => {
  it('says the host’s words, read from the thread with no snapshot, with Retry', async () => {
    const failed = worktreeSetupFailure(FAILED_THREAD);
    expect(failed).toEqual({ runId: RUN_ID, words: 'The base branch main was not found.' });
    const { setup, actions } = setupOf({ snapshot: null, failed });
    const { container } = await render(
      composer({ projection: FAILED_THREAD, worktreeSetup: setup }),
    );
    const card = cardIn(container);
    expect(card?.dataset.phase).toBe('failed');
    expect(card?.textContent).toContain(SETUP_FAILED_WORDS);
    expect(card?.querySelector('.cui-worktree-setup-reason')?.textContent).toBe(
      'The base branch main was not found.',
    );
    expect(card?.querySelectorAll('li')).toHaveLength(0);
    expect(moves(container)).toEqual([RETRY_SETUP_WORDS, WORK_IN_CURRENT_CHECKOUT]);
    expect(statusRegions(container)).toContain(
      'The worktree could not be set up: The base branch main was not found.',
    );
    await userEvent.click(moveNamed(container, RETRY_SETUP_WORDS) as HTMLButtonElement);
    await userEvent.click(moveNamed(container, WORK_IN_CURRENT_CHECKOUT) as HTMLButtonElement);
    expect(actions).toEqual(['retry', 'current-checkout']);
  });

  it('heads a cancel as one, its stages as the host left them', async () => {
    const { setup } = setupOf({
      snapshot: snapshotOf('cancelled', [
        stageOf('fetch', 'done'),
        stageOf('checkout', 'failed'),
        stageOf('agent', 'pending'),
      ]),
      failed: { runId: RUN_ID, words: 'Cancelled.' },
    });
    const { container } = await render(composer({ worktreeSetup: setup }));
    expect(cardIn(container)?.textContent).toContain(SETUP_CANCELLED_WORDS);
    expect(
      [...(cardIn(container)?.querySelectorAll('li') ?? [])].map((stage) => stage.dataset.status),
    ).toEqual(['done', 'failed', 'pending']);
  });

  it('hands the keyboard to the box when Retry goes with it', async () => {
    const { setup } = setupOf({ snapshot: null, failed: { runId: RUN_ID, words: 'Gone.' } });
    const { container, rerender } = await render(composer({ worktreeSetup: setup }));
    const retry = moveNamed(container, RETRY_SETUP_WORDS) as HTMLButtonElement;
    await act(async () => retry.focus());
    // Retried: it prepares again, so Cancel stands where Retry stood.
    await rerender(composer({ worktreeSetup: { ...setup, failed: null, snapshot: RUNNING } }));
    expect(moves(container)).toEqual([CANCEL_SETUP_WORDS, WORK_IN_CURRENT_CHECKOUT]);
    expect(document.activeElement).toBe(container.querySelector('textarea'));
  });
});

describe('when it goes', () => {
  it('draws nothing once the setup finished, or without a setup', async () => {
    const { container, rerender } = await render(
      composer({ worktreeSetup: setupOf({ snapshot: snapshotOf('done', []) }).setup }),
    );
    expect(cardIn(container)).toBeNull();
    await rerender(composer({ worktreeSetup: null }));
    expect(cardIn(container)).toBeNull();
    await rerender(composer({}));
    expect(cardIn(container)).toBeNull();
  });

  it('hands the keyboard to the box when it goes with it', async () => {
    const { setup } = setupOf();
    const { container, rerender } = await render(composer({ worktreeSetup: setup }));
    const current = moveNamed(container, WORK_IN_CURRENT_CHECKOUT) as HTMLButtonElement;
    await act(async () => current.focus());
    await rerender(
      composer({ worktreeSetup: { ...setup, snapshot: snapshotOf('cancelled', []) } }),
    );
    expect(cardIn(container)).toBeNull();
    expect(document.activeElement).toBe(container.querySelector('textarea'));
  });
});

describe('the look', () => {
  for (const appearance of ['light', 'dark'] as const satisfies readonly Appearance[]) {
    it(`reads in the ${appearance} appearance`, async () => {
      const { setup } = setupOf();
      const { container } = await render(composer({ worktreeSetup: setup }), { appearance });
      const card = cardIn(container) as HTMLElement;
      const style = getComputedStyle(card);
      // A card of its own above the box: outlined all round, every corner round, and none of it
      // under the box, so its last stage is never hidden.
      expect(style.borderBottomWidth).toBe('1px');
      expect(Number.parseFloat(style.borderTopLeftRadius)).toBeGreaterThan(0);
      expect(Number.parseFloat(style.borderBottomLeftRadius)).toBeGreaterThan(0);
      await Promise.all(card.getAnimations().map((animation) => animation.finished));
      const box = container.querySelector('.cui-composer-card') as HTMLElement;
      const cardBox = card.getBoundingClientRect();
      const boxBox = box.getBoundingClientRect();
      expect(cardBox.bottom).toBeLessThanOrEqual(boxBox.top);
      // Its last stage is inside its own outline, above the box.
      const stages = card.querySelectorAll('.cui-worktree-setup-stage');
      const last = stages[stages.length - 1]?.getBoundingClientRect();
      expect(last?.bottom).toBeLessThanOrEqual(cardBox.bottom);
      // Its title reads stronger than its stages.
      const title = card.querySelector('.cui-worktree-setup-title') as HTMLElement;
      const stage = card.querySelector('.cui-worktree-setup-stage') as HTMLElement;
      expect(getComputedStyle(title).color).not.toBe(getComputedStyle(stage).color);
    });
  }
});
