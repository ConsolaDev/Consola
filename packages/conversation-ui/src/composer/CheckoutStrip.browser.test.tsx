/**
 * The checkout strip in a real page, under the composer's box: nothing without the app's
 * `checkout`; the choice as a chip whose menu lists the choices, a pick handed to the app; a new
 * worktree's base picker (its search keeping the keyboard, Up, Down and Enter, a press) and the
 * origin switch only where there is a remote; read only for a folder that is a worktree already,
 * saying where it works; no strip at all once the thread has a run; the keyboard never taken as it
 * mounts. The first message carries the choice, the second
 * does not; a worktree with no base is refused before it is sent; a refused first message sent
 * with another choice is a new message.
 */
import { CommandId, OrchestrationV2DispatchCommandError } from '@consola/conversation';
import type { ConversationWorkspaceStart } from '@consola/conversation/worktrees';
import type { ComposerCommand } from '@consola/conversation-client/operations';
import { act } from 'react';
import { describe, expect, it } from 'vite-plus/test';
import { userEvent } from 'vite-plus/test/browser';

import { recordingRunner, runOf, threadWith } from '../testing/composer.ts';
import { FIXTURE_THREAD } from '../testing/items.ts';
import { render } from '../testing/render.tsx';
import type { Appearance } from '../testing/render.tsx';
import {
  CHECKOUT_LABEL,
  CHECKOUT_NOT_READY_WORDS,
  CHECKOUT_READ_FAILED_WORDS,
  CHOOSE_A_BASE_WORDS,
  START_FROM_ORIGIN,
  workspaceStartFor,
} from './checkout.ts';
import type { CheckoutChoice, ComposerCheckout } from './checkout.ts';
import { ConversationComposer } from './ConversationComposer.tsx';
import type { ConversationComposerProps } from './ConversationComposer.tsx';

/** What the app was told, in order. */
interface Told {
  readonly chosen: CheckoutChoice[];
  readonly bases: string[];
  readonly origin: boolean[];
}

/** A checkout as an app hands it in, its choices recorded in `told`. */
function checkoutOf(
  told: Told,
  overrides: Partial<Omit<ComposerCheckout, 'start'>> = {},
): ComposerCheckout {
  const base = overrides.base === undefined ? 'main' : overrides.base;
  const chosen = overrides.chosen ?? 'current';
  const startFromOrigin =
    overrides.startFromOrigin === undefined ? true : overrides.startFromOrigin;
  return {
    locked: false,
    where: { folder: '/Users/sprocket/code/catalog-portal', branch: 'main', worktree: false },
    choices: ['current', 'new-worktree', 'previous-worktree'],
    previous: { folderName: 'catalog-portal-1a2b3c4d', branch: 'consola/fix-login' },
    bases: ['main', 'release/1.2', 'feature/login-form', 'origin/main'],
    choose: (choice) => told.chosen.push(choice),
    chooseBase: (next) => told.bases.push(next),
    setStartFromOrigin: (on) => told.origin.push(on),
    ...overrides,
    chosen,
    base,
    startFromOrigin,
    start: workspaceStartFor({
      chosen,
      base,
      startFromOrigin,
      previousPath: '/Users/sprocket/.consola/worktrees/catalog-portal-1a2b3c4d',
    }),
  };
}

const freshTold = (): Told => ({ chosen: [], bases: [], origin: [] });

const composer = (
  props: Partial<ConversationComposerProps> & Pick<ConversationComposerProps, 'runCommand'>,
) => <ConversationComposer projection={threadWith([])} threadId={FIXTURE_THREAD} {...props} />;

const stripIn = (container: HTMLElement) =>
  container.querySelector<HTMLElement>('section.cui-checkout');

const boxIn = (container: HTMLElement) =>
  container.querySelector('textarea') as HTMLTextAreaElement;

const chipNamed = (container: HTMLElement, start: string) =>
  [...container.querySelectorAll<HTMLButtonElement>('button.cui-checkout-chip')].find((chip) =>
    chip.getAttribute('aria-label')?.startsWith(start),
  );

/** The radio items of the open choice menu (Radix draws it in a portal, outside the container). */
const menuChoices = () => [...document.querySelectorAll<HTMLElement>('[role="menuitemradio"]')];

const sentWorkspace = (command: ComposerCommand | undefined) => {
  if (command?.type !== 'send-message') throw new Error(`Not a message: ${command?.type}`);
  return command.input.workspace;
};

describe('without a checkout', () => {
  it('draws no strip, and a first message carries no place', async () => {
    const runner = recordingRunner();
    const { container } = await render(composer({ runCommand: runner.run }));
    expect(stripIn(container)).toBeNull();
    await userEvent.fill(boxIn(container), 'Fix the flaky test');
    await userEvent.keyboard('{Enter}');
    await expect.poll(() => runner.commands.length).toBe(1);
    expect(sentWorkspace(runner.commands[0])).toBeUndefined();
  });
});

describe('the choice', () => {
  it('draws under the box, names the choice and the branch, and takes no keyboard', async () => {
    const told = freshTold();
    const runner = recordingRunner();
    const { container } = await render(
      composer({ runCommand: runner.run, checkout: checkoutOf(told) }),
    );
    const strip = stripIn(container);
    expect(strip).not.toBeNull();
    expect(strip?.getAttribute('aria-label')).toBe(CHECKOUT_LABEL);
    // Under the card, inside the form.
    const card = container.querySelector('.cui-composer-card') as HTMLElement;
    expect(card.compareDocumentPosition(strip as HTMLElement)).toBe(
      Node.DOCUMENT_POSITION_FOLLOWING,
    );
    expect(strip?.getBoundingClientRect().top).toBeGreaterThanOrEqual(
      card.getBoundingClientRect().bottom - 1,
    );
    const chip = chipNamed(container, CHECKOUT_LABEL);
    expect(chip?.getAttribute('aria-label')).toBe(`${CHECKOUT_LABEL}: Current checkout`);
    expect(strip?.textContent).toContain('Current checkout');
    expect(strip?.textContent).toContain('main');
    expect(strip?.contains(document.activeElement)).toBe(false);
    expect(document.activeElement).not.toBe(boxIn(container));
  });

  it('lists the choices in a menu, and hands a pick to the app', async () => {
    const told = freshTold();
    const { container } = await render(
      composer({ runCommand: recordingRunner().run, checkout: checkoutOf(told) }),
    );
    const chip = chipNamed(container, CHECKOUT_LABEL) as HTMLButtonElement;
    await userEvent.click(chip);
    await expect.poll(() => menuChoices().length).toBe(3);
    expect(menuChoices().map((item) => item.textContent)).toEqual([
      'Current checkoutmain',
      'New worktree',
      'Previous worktreecatalog-portal-1a2b3c4d',
    ]);
    expect(menuChoices()[0]?.getAttribute('aria-checked')).toBe('true');
    await userEvent.click(menuChoices()[1] as HTMLElement);
    expect(told.chosen).toEqual(['new-worktree']);
    // The menu closes and gives the keyboard back to its chip.
    await expect.poll(() => menuChoices().length).toBe(0);
    await expect.poll(() => document.activeElement).toBe(chip);
  });

  it('says one choice alone, with nothing to press', async () => {
    const { container } = await render(
      composer({
        runCommand: recordingRunner().run,
        checkout: checkoutOf(freshTold(), { choices: ['current'] }),
      }),
    );
    expect(stripIn(container)?.textContent).toContain('Current checkout');
    expect(stripIn(container)?.querySelector('button')).toBeNull();
  });

  it('shows the previous worktree by its folder and branch', async () => {
    const { container } = await render(
      composer({
        runCommand: recordingRunner().run,
        checkout: checkoutOf(freshTold(), { chosen: 'previous-worktree' }),
      }),
    );
    const strip = stripIn(container);
    expect(chipNamed(container, CHECKOUT_LABEL)?.getAttribute('aria-label')).toBe(
      `${CHECKOUT_LABEL}: Previous worktree (consola/fix-login)`,
    );
    expect(strip?.textContent).toContain('catalog-portal-1a2b3c4d');
    expect(strip?.textContent).toContain('consola/fix-login');
  });
});

describe('a new worktree', () => {
  it('names its base and lets the person pick another, the search keeping the keyboard', async () => {
    const told = freshTold();
    const { container } = await render(
      composer({
        runCommand: recordingRunner().run,
        checkout: checkoutOf(told, { chosen: 'new-worktree' }),
      }),
    );
    const base = chipNamed(container, 'Base branch') as HTMLButtonElement;
    expect(base.textContent).toBe('From main');
    await userEvent.click(base);
    await expect.poll(() => document.querySelector('.cui-checkout-popover input')).not.toBeNull();
    const search = document.querySelector('.cui-checkout-popover input') as HTMLInputElement;
    await expect.poll(() => document.activeElement).toBe(search);
    const options = () => [
      ...document.querySelectorAll<HTMLElement>('.cui-checkout-popover [role="option"]'),
    ];
    expect(options().map((option) => option.textContent)).toEqual([
      'main',
      'release/1.2',
      'feature/login-form',
      'origin/main',
    ]);
    // It opens on the base chosen.
    expect(options()[0]?.getAttribute('aria-selected')).toBe('true');
    await userEvent.keyboard('{ArrowDown}');
    expect(options()[1]?.getAttribute('aria-selected')).toBe('true');
    await userEvent.type(search, 'login');
    expect(options().map((option) => option.textContent)).toEqual(['feature/login-form']);
    await userEvent.keyboard('{Enter}');
    expect(told.bases).toEqual(['feature/login-form']);
    await expect.poll(() => document.querySelector('.cui-checkout-popover')).toBeNull();
    await expect.poll(() => document.activeElement).toBe(base);

    // A press picks too.
    await userEvent.click(base);
    await expect.poll(() => options().length).toBe(4);
    await userEvent.click(options()[3] as HTMLElement);
    expect(told.bases).toEqual(['feature/login-form', 'origin/main']);
  });

  it('says when no branch matches', async () => {
    const { container } = await render(
      composer({
        runCommand: recordingRunner().run,
        checkout: checkoutOf(freshTold(), { chosen: 'new-worktree' }),
      }),
    );
    await userEvent.click(chipNamed(container, 'Base branch') as HTMLButtonElement);
    await expect.poll(() => document.querySelector('.cui-checkout-popover input')).not.toBeNull();
    await userEvent.type(
      document.querySelector('.cui-checkout-popover input') as HTMLInputElement,
      'nothing-like-it',
    );
    expect(document.querySelector('.cui-checkout-popover')?.textContent).toContain(
      'No branch matches.',
    );
  });

  it('offers to start from origin only where there is a remote', async () => {
    const told = freshTold();
    const { container, rerender } = await render(
      composer({
        runCommand: recordingRunner().run,
        checkout: checkoutOf(told, { chosen: 'new-worktree' }),
      }),
    );
    const toggle = container.querySelector<HTMLElement>('[role="switch"]');
    expect(toggle?.getAttribute('aria-checked')).toBe('true');
    expect(stripIn(container)?.textContent).toContain(START_FROM_ORIGIN);
    await userEvent.click(toggle as HTMLElement);
    expect(told.origin).toEqual([false]);
    // Its words toggle it too.
    await userEvent.click(
      [...container.querySelectorAll('label')].find(
        (label) => label.textContent === START_FROM_ORIGIN,
      ) as HTMLElement,
    );
    expect(told.origin).toEqual([false, false]);

    await rerender(
      composer({
        runCommand: recordingRunner().run,
        checkout: checkoutOf(told, { chosen: 'new-worktree', startFromOrigin: null }),
      }),
    );
    expect(container.querySelector('[role="switch"]')).toBeNull();
    expect(stripIn(container)?.textContent).not.toContain(START_FROM_ORIGIN);
  });
});

describe('the first message', () => {
  it('carries the worktree chosen, and the second message does not', async () => {
    const told = freshTold();
    const runner = recordingRunner();
    const checkout = checkoutOf(told, { chosen: 'new-worktree' });
    const { container, rerender } = await render(composer({ runCommand: runner.run, checkout }));
    await userEvent.fill(boxIn(container), 'Fix the login form');
    await userEvent.keyboard('{Enter}');
    await expect.poll(() => runner.commands.length).toBe(1);
    const expected: ConversationWorkspaceStart = {
      type: 'worktree',
      baseRef: 'main',
      startFromOrigin: true,
    };
    expect(sentWorkspace(runner.commands[0])).toEqual(expected);

    // The thread has a run now: no strip, though the app still hands one in.
    await rerender(
      composer({
        runCommand: runner.run,
        projection: threadWith([], { runs: [runOf('running')] }),
        checkout: {
          ...checkout,
          locked: true,
          where: {
            folder: '/Users/sprocket/.consola/worktrees/catalog-portal-5e6f7a8b',
            branch: 'consola/fix-login-form',
            worktree: true,
          },
        },
      }),
    );
    expect(stripIn(container)).toBeNull();
    await userEvent.fill(boxIn(container), 'And the tests');
    await userEvent.keyboard('{Enter}');
    await expect.poll(() => runner.commands.length).toBe(2);
    expect(sentWorkspace(runner.commands[1])).toBeUndefined();
  });

  it('carries nothing for the current checkout, and the previous worktree by its path', async () => {
    const runner = recordingRunner();
    const { container, rerender } = await render(
      composer({ runCommand: runner.run, checkout: checkoutOf(freshTold()) }),
    );
    await userEvent.fill(boxIn(container), 'First');
    await userEvent.keyboard('{Enter}');
    await expect.poll(() => runner.commands.length).toBe(1);
    expect(sentWorkspace(runner.commands[0])).toBeUndefined();

    await rerender(
      composer({
        runCommand: runner.run,
        checkout: checkoutOf(freshTold(), { chosen: 'previous-worktree' }),
      }),
    );
    await userEvent.fill(boxIn(container), 'Again');
    await userEvent.keyboard('{Enter}');
    await expect.poll(() => runner.commands.length).toBe(2);
    expect(sentWorkspace(runner.commands[1])).toEqual({
      type: 'existing_worktree',
      worktreePath: '/Users/sprocket/.consola/worktrees/catalog-portal-1a2b3c4d',
    });
  });

  it('refuses a new worktree with no base before anything is sent', async () => {
    const runner = recordingRunner();
    const { container } = await render(
      composer({
        runCommand: runner.run,
        checkout: checkoutOf(freshTold(), { chosen: 'new-worktree', base: null }),
      }),
    );
    expect(chipNamed(container, 'Base branch')?.textContent).toBe('Choose a base');
    await userEvent.fill(boxIn(container), 'Fix it');
    await userEvent.keyboard('{Enter}');
    await expect
      .poll(() => container.querySelector('.cui-composer-error')?.textContent)
      .toBe(CHOOSE_A_BASE_WORDS);
    expect(runner.commands).toEqual([]);
    // Typing again takes the words away.
    await userEvent.type(boxIn(container), '!');
    expect(container.querySelector('.cui-composer-error')).toBeNull();
  });

  it('is a new message when sent again with another choice', async () => {
    let refuse = true;
    const runner = recordingRunner(async () => {
      if (!refuse) return { sequence: 2 };
      throw new OrchestrationV2DispatchCommandError({
        commandId: CommandId.make('command-refused'),
        commandType: 'message.dispatch',
        message: 'The host is busy.',
      });
    });
    const told = freshTold();
    const { container, rerender } = await render(
      composer({ runCommand: runner.run, checkout: checkoutOf(told, { chosen: 'new-worktree' }) }),
    );
    await userEvent.fill(boxIn(container), 'Fix it');
    await userEvent.keyboard('{Enter}');
    await expect
      .poll(() => container.querySelector('.cui-composer-error')?.textContent)
      .toContain('The host is busy.');
    refuse = false;
    await rerender(
      composer({ runCommand: runner.run, checkout: checkoutOf(told, { chosen: 'current' }) }),
    );
    // Not "Send again": another place makes another message.
    expect(
      [...container.querySelectorAll('button')].some(
        (button) => button.textContent === 'Send again',
      ),
    ).toBe(false);
    await act(async () => {
      boxIn(container).focus();
    });
    await userEvent.keyboard('{Enter}');
    await expect.poll(() => runner.commands.length).toBe(2);
    const [first, second] = runner.commands;
    if (first?.type !== 'send-message' || second?.type !== 'send-message') throw new Error();
    expect(second.input.commandId).not.toBe(first.input.commandId);
    expect(second.input.message.messageId).not.toBe(first.input.message.messageId);
    expect(second.input.workspace).toBeUndefined();
  });
});

describe('before the app has read where it may work', () => {
  /** What an app hands in while its read is under way, or once it failed with a way to retry. */
  const pendingCheckout = (retry: (() => void) | null): ComposerCheckout => ({
    ...checkoutOf(freshTold(), { choices: ['current'] }),
    pending: { retry },
    start: null,
  });

  it('sends no first message until it has, then sends it with the worktree', async () => {
    const runner = recordingRunner();
    const { container, rerender } = await render(
      composer({ runCommand: runner.run, checkout: pendingCheckout(null) }),
    );
    expect(stripIn(container)?.textContent).toContain(CHECKOUT_NOT_READY_WORDS);
    expect(stripIn(container)?.querySelector('button')).toBeNull();
    await userEvent.fill(boxIn(container), 'Fix the login form');
    await userEvent.keyboard('{Enter}');
    await expect
      .poll(() => container.querySelector('.cui-composer-error')?.textContent)
      .toBe(CHECKOUT_NOT_READY_WORDS);
    expect(runner.commands).toEqual([]);
    expect(boxIn(container).value).toBe('Fix the login form');

    // The options came: the words go, and the message is sent with the place chosen.
    await rerender(
      composer({
        runCommand: runner.run,
        checkout: checkoutOf(freshTold(), { chosen: 'new-worktree' }),
      }),
    );
    expect(container.querySelector('.cui-composer-error')).toBeNull();
    await act(async () => {
      boxIn(container).focus();
    });
    await userEvent.keyboard('{Enter}');
    await expect.poll(() => runner.commands.length).toBe(1);
    expect(sentWorkspace(runner.commands[0])).toEqual({
      type: 'worktree',
      baseRef: 'main',
      startFromOrigin: true,
    });
  });

  it('offers to read again once the read failed, and still sends nothing', async () => {
    const runner = recordingRunner();
    let retried = 0;
    const { container } = await render(
      composer({
        runCommand: runner.run,
        checkout: pendingCheckout(() => {
          retried += 1;
        }),
      }),
    );
    expect(stripIn(container)?.textContent).toContain(CHECKOUT_READ_FAILED_WORDS);
    await userEvent.fill(boxIn(container), 'Fix it');
    await userEvent.keyboard('{Enter}');
    await expect
      .poll(() => container.querySelector('.cui-composer-error')?.textContent)
      .toBe(CHECKOUT_READ_FAILED_WORDS);
    expect(runner.commands).toEqual([]);
    const again = [...(stripIn(container)?.querySelectorAll('button') ?? [])].find(
      (button) => button.textContent === 'Try again',
    );
    await userEvent.click(again as HTMLButtonElement);
    expect(retried).toBe(1);
  });
});

describe('once the thread has a run', () => {
  it('draws no strip, whatever the app hands in', async () => {
    const worktree = {
      folder: '/Users/sprocket/.consola/worktrees/catalog-portal-5e6f7a8b',
      branch: 'consola/fix-login-form',
      worktree: true,
    };
    for (const status of ['running', 'completed', 'failed'] as const) {
      for (const checkout of [
        checkoutOf(freshTold(), { locked: true, where: worktree }),
        checkoutOf(freshTold(), { chosen: 'new-worktree' }),
      ]) {
        const { container } = await render(
          composer({
            runCommand: recordingRunner().run,
            projection: threadWith([], { runs: [runOf(status)] }),
            checkout,
          }),
        );
        expect(stripIn(container), status).toBeNull();
        expect(container.textContent, status).not.toContain('catalog-portal');
      }
    }
  });
});

describe('read only', () => {
  it('names a worktree the folder already is by its folder and branch, said whole, with nothing to press', async () => {
    const { container } = await render(
      composer({
        runCommand: recordingRunner().run,
        checkout: checkoutOf(freshTold(), {
          locked: true,
          where: {
            folder: '/Users/sprocket/.consola/worktrees/catalog-portal-5e6f7a8b',
            branch: 'consola/fix-login-form',
            worktree: true,
          },
        }),
      }),
    );
    const strip = stripIn(container);
    expect(strip?.querySelector('button')).toBeNull();
    expect(strip?.querySelector('[role="switch"]')).toBeNull();
    expect(strip?.querySelector('.cui-visually-hidden')?.textContent).toBe(
      'Works in the worktree catalog-portal-5e6f7a8b, on consola/fix-login-form',
    );
    expect(strip?.querySelector('[title]')?.getAttribute('title')).toBe(
      '/Users/sprocket/.consola/worktrees/catalog-portal-5e6f7a8b',
    );
  });

  it('calls the session’s own folder the current checkout', async () => {
    const { container } = await render(
      composer({
        runCommand: recordingRunner().run,
        checkout: checkoutOf(freshTold(), { locked: true }),
      }),
    );
    expect(stripIn(container)?.querySelector('.cui-visually-hidden')?.textContent).toBe(
      'Works in the current checkout, catalog-portal, on main',
    );
  });
});

describe('the look', () => {
  for (const appearance of ['light', 'dark'] as const satisfies readonly Appearance[]) {
    it(`reads in the ${appearance} appearance`, async () => {
      const { container } = await render(
        composer({
          runCommand: recordingRunner().run,
          checkout: checkoutOf(freshTold(), { chosen: 'new-worktree' }),
        }),
        { appearance },
      );
      const chip = chipNamed(container, CHECKOUT_LABEL) as HTMLElement;
      const style = getComputedStyle(chip);
      expect(style.backgroundColor).toBe('rgba(0, 0, 0, 0)');
      expect(chip.getBoundingClientRect().height).toBe(26);
      // The strip is quieter than the message box's text.
      const strip = stripIn(container) as HTMLElement;
      expect(getComputedStyle(strip).color).not.toBe(getComputedStyle(boxIn(container)).color);
    });
  }
});
