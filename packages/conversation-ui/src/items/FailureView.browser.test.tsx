/**
 * A failed run's row: what each step of a sign-in says and offers, that nothing is pressed for the
 * person, where the keyboard goes, and that a failure the thread moved past is one quiet line.
 */
import { PROVIDER_SIGNED_OUT_CODE, RunId } from '@consola/conversation';
import type { OrchestrationV2ThreadProjection } from '@consola/conversation';
import { act } from 'react';
import { describe, expect, it, vi } from 'vite-plus/test';

import { CLAUDE_THREAD, RUN_ID, runOf } from '../testing/composer.ts';
import { itemBase, projectionOf, userMessage } from '../testing/items.ts';
import { frames, render } from '../testing/render.tsx';
import { ConversationTimeline } from '../timeline/ConversationTimeline.tsx';
import { PRESS_GUARD_MS } from './FailureView.tsx';
import type { ItemOf } from './messages.tsx';
import type { ConversationSignIn, ConversationSignInState } from './signIn.ts';

type Failure = ItemOf<'error'>['failure'];

const HOST_WORDS =
  'Claude is signed out. Run `claude auth login` on this machine, then send the message again.';
const SIGNED_OUT: Failure = {
  class: 'provider_error',
  message: HOST_WORDS,
  code: PROVIDER_SIGNED_OUT_CODE,
  retryable: null,
};

let made = 0;
/** A thread whose run failed. Each has an id of its own: a failure is an alert once a page. */
function failedThread(failure: Failure = SIGNED_OUT): OrchestrationV2ThreadProjection {
  made += 1;
  return {
    ...projectionOf([
      userMessage('ask', 0, 'Fix it.'),
      {
        ...itemBase(`failed-${made}`, 1, 'failed'),
        providerThreadId: CLAUDE_THREAD.id,
        type: 'error',
        failure,
      },
    ]),
    providerThreads: [CLAUDE_THREAD],
    runs: [runOf('failed')],
  };
}

/** The same thread once another run started. */
const movedOn = (projection: OrchestrationV2ThreadProjection): OrchestrationV2ThreadProjection => ({
  ...projection,
  runs: [...projection.runs, { ...runOf('running', RunId.make('run-sprocket-2')), ordinal: 2 }],
});

const signInAt = (
  state: ConversationSignInState,
  over: Partial<ConversationSignIn> = {},
): ConversationSignIn => ({
  agent: 'Claude',
  profile: 'Personal',
  state,
  start: () => undefined,
  cancel: () => undefined,
  ...over,
});

const row = (container: HTMLElement) =>
  container.querySelector('[data-item-kind="error"]') as HTMLElement;
const buttons = (container: HTMLElement) =>
  [...row(container).querySelectorAll('button')].map((button) => button.textContent);
/** The buttons a person sees before they unfold anything. */
const buttonsInSight = (container: HTMLElement) =>
  [...row(container).querySelectorAll('button')]
    .filter((button) => button.checkVisibility())
    .map((button) => button.textContent);
const unfold = (container: HTMLElement) =>
  act(async () => {
    row(container).querySelector('summary')?.click();
  });
const buttonNamed = (container: HTMLElement, name: string) =>
  [...row(container).querySelectorAll('button')].find(
    (button) => button.textContent === name,
  ) as HTMLButtonElement;
const press = (button: HTMLButtonElement) =>
  act(async () => {
    button.focus();
    button.click();
  });
/** Waits until a press counts for the step now drawn. */
const settle = () =>
  act(async () => {
    await new Promise((resolve) => setTimeout(resolve, PRESS_GUARD_MS + 50));
  });

describe('a run that failed signed out', () => {
  const at = (state: ConversationSignInState, over: Partial<ConversationSignIn> = {}) =>
    ({ signIn: signInAt(state, over), onTryAgain: async () => undefined }) as const;

  it('says who is signed out and offers to sign in, with the host’s words folded', async () => {
    const { container } = await render(
      <ConversationTimeline projection={failedThread()} {...at({ phase: 'signed_out' })} />,
    );
    await frames();
    expect(row(container).textContent).toContain('Claude is signed out');
    expect(row(container).textContent).toContain(
      'Sign in to the Personal profile, then resend your message.',
    );
    const details = row(container).querySelector('details') as HTMLDetailsElement;
    // One move in sight: sending again without signing in is for who signed in elsewhere.
    expect(buttonsInSight(container)).toEqual(['Sign in']);
    expect(details.textContent).toContain('Already signed in?Resend message');
    expect(details.open).toBe(false);
    expect(details.querySelector('code')?.textContent).toBe('claude auth login');
    expect(details.textContent).toContain(PROVIDER_SIGNED_OUT_CODE);
  });

  it('leaves out a profile that only repeats the agent', async () => {
    const { container } = await render(
      <ConversationTimeline
        projection={failedThread()}
        {...at({ phase: 'signed_out' }, { profile: 'Claude' })}
      />,
    );
    await frames();
    expect(row(container).textContent).toContain('Sign in, then resend your message.');
  });

  it.each([
    [{ phase: 'waiting' }, 'Finish signing in', ['Cancel']],
    [
      { phase: 'signed_in', account: 'sam@sprocket.test' },
      'as sam@sprocket.test',
      ['Resend message'],
    ],
    [{ phase: 'failed', words: 'The browser closed.' }, 'The browser closed.', ['Sign in']],
  ] as const)('draws %o', async (state, words, offered) => {
    const { container } = await render(
      <ConversationTimeline projection={failedThread()} {...at(state)} />,
    );
    await frames();
    expect(row(container).textContent).toContain(words);
    expect(buttonsInSight(container)).toEqual(offered);
    expect(row(container).querySelector('.cui-failure')?.getAttribute('data-unlocked')).toBe(
      String(state.phase === 'signed_in'),
    );
  });

  it('offers no button without the app’s sign-in, and says the host’s words', async () => {
    const { container } = await render(<ConversationTimeline projection={failedThread()} />);
    await frames();
    expect(row(container).querySelector('.cui-failure-title')?.textContent).toBe(
      'Claude is signed out',
    );
    expect(row(container).querySelector('.cui-failure-line')?.textContent).toBe(
      'Run claude auth login on this machine, then send the message again.',
    );
    expect(buttons(container)).toEqual([]);
    expect(row(container).querySelector('details')).toBeNull();
  });

  it('presses nothing by itself, and keeps the keyboard on the button through each step', async () => {
    const start = vi.fn();
    const cancel = vi.fn();
    const onTryAgain = vi.fn(async () => undefined);
    const projection = failedThread();
    const draw = (state: ConversationSignInState) => (
      <ConversationTimeline
        onTryAgain={onTryAgain}
        projection={projection}
        signIn={signInAt(state, { start, cancel })}
      />
    );
    const { container, rerender } = await render(draw({ phase: 'signed_out' }));
    await frames();
    await press(buttonNamed(container, 'Sign in'));
    expect(start).toHaveBeenCalledTimes(1);

    await rerender(draw({ phase: 'waiting' }));
    const main = buttonNamed(container, 'Cancel');
    expect(main.ownerDocument.activeElement).toBe(main);
    // A second press of the first step lands on Cancel, and cancels nothing.
    await act(async () => main.click());
    expect(cancel).not.toHaveBeenCalled();
    await settle();

    await rerender(draw({ phase: 'signed_in' }));
    expect(buttonNamed(container, 'Resend message')).toBe(main);
    expect(main.ownerDocument.activeElement).toBe(main);
    await act(async () => main.click());
    expect(onTryAgain).not.toHaveBeenCalled();
    await settle();
    await act(async () => main.click());
    expect(onTryAgain).toHaveBeenCalledExactlyOnceWith(RUN_ID);
    expect(main.textContent).toBe('Sending…');
    expect(main.getAttribute('aria-disabled')).toBe('true');
    expect(main.disabled).toBe(false);
    // Taken, it does not send again while its run starts.
    await act(async () => main.click());
    expect(onTryAgain).toHaveBeenCalledTimes(1);
  });

  it('says what refused a resend, and lets the person press it again', async () => {
    const onTryAgain = vi
      .fn<(runId: RunId) => Promise<void>>()
      .mockRejectedValueOnce(new Error('The host did not take it.'))
      .mockResolvedValue(undefined);
    const { container } = await render(
      <ConversationTimeline
        onTryAgain={onTryAgain}
        projection={failedThread()}
        signIn={signInAt({ phase: 'signed_out' })}
      />,
    );
    await frames();
    await unfold(container);
    await press(buttonNamed(container, 'Resend message'));
    expect(row(container).querySelector('[role="alert"].cui-failure-refusal')?.textContent).toBe(
      'The host did not take it.',
    );
    await press(buttonNamed(container, 'Resend message'));
    expect(onTryAgain).toHaveBeenCalledTimes(2);
    expect(row(container).querySelector('.cui-failure-refusal')).toBeNull();
  });

  it('hands the keyboard from a choice that goes to the one that stays', async () => {
    const projection = failedThread();
    const draw = (state: ConversationSignInState) => (
      <ConversationTimeline projection={projection} {...at(state)} />
    );
    const { container, rerender } = await render(draw({ phase: 'signed_out' }));
    await frames();
    await unfold(container);
    act(() => buttonNamed(container, 'Resend message').focus());
    await rerender(draw({ phase: 'waiting' }));
    const main = buttonNamed(container, 'Cancel');
    expect(main.ownerDocument.activeElement).toBe(main);
  });

  it('hands the keyboard to the list once the thread moves on', async () => {
    const projection = failedThread();
    const props = at({ phase: 'signed_in' });
    const { container, rerender } = await render(
      <ConversationTimeline projection={projection} {...props} />,
    );
    await frames();
    act(() => buttonNamed(container, 'Resend message').focus());
    await rerender(<ConversationTimeline projection={movedOn(projection)} {...props} />);
    await frames();
    expect(row(container).textContent).toBe('Claude was signed out');
    expect(buttons(container)).toEqual([]);
    expect(container.ownerDocument.activeElement?.className).toBe('cui-timeline');
  });

  it('is an alert once, and says each later step politely', async () => {
    const projection = failedThread();
    const draw = (state: ConversationSignInState) => (
      <ConversationTimeline projection={projection} {...at(state)} />
    );
    const first = await render(draw({ phase: 'signed_out' }));
    await frames();
    expect(row(first.container).querySelector('.cui-failure')?.getAttribute('role')).toBe('alert');
    const status = () => row(first.container).querySelector('[aria-live="polite"]')?.textContent;
    expect(status()).toBe('');
    await first.rerender(draw({ phase: 'signed_in', account: 'sam@sprocket.test' }));
    expect(status()).toBe('You’re signed in. as sam@sprocket.test');
    // The same failure drawn again, as the list scrolls back to it.
    const second = await render(draw({ phase: 'signed_out' }));
    await frames();
    expect(row(second.container).querySelector('.cui-failure')?.getAttribute('role')).toBeNull();
  });
});

describe('any other failure', () => {
  it('draws a message’s backticks as code and nothing else of it as markup', async () => {
    const { container } = await render(
      <ConversationTimeline
        projection={failedThread({
          class: 'provider_error',
          message: 'Run `claude doctor` <b>now</b> [here](https://sprocket.test).',
          code: 'api_error',
          retryable: null,
        })}
      />,
    );
    await frames();
    const line = row(container).querySelector('.cui-failure-line') as HTMLElement;
    expect(line.textContent).toBe('Run claude doctor <b>now</b> [here](https://sprocket.test).');
    expect(line.querySelector('code')?.textContent).toBe('claude doctor');
    expect(line.querySelector('b, a')).toBeNull();
    // The code is for whoever looks further, never beside the title.
    expect(row(container).querySelector('.cui-failure-title')?.textContent).toBe(
      'The agent failed',
    );
    expect(row(container).querySelector('details')?.textContent).toContain('api_error');
  });

  it('offers to resend after a dropped connection, and never at a usage limit', async () => {
    const onTryAgain = async () => undefined;
    const dropped = await render(
      <ConversationTimeline
        onTryAgain={onTryAgain}
        projection={failedThread({
          class: 'transport_error',
          message: 'The stream closed.',
          code: null,
          retryable: null,
        })}
      />,
    );
    await frames();
    expect(buttons(dropped.container)).toEqual(['Resend message']);
    const limited = await render(
      <ConversationTimeline
        onTryAgain={onTryAgain}
        projection={failedThread({
          class: 'usage_limit',
          message: 'You have reached your limit.',
          code: 'api_error_429',
          retryable: true,
        })}
      />,
    );
    await frames();
    expect(buttons(limited.container)).toEqual([]);
    expect(row(limited.container).querySelector('.cui-failure')?.getAttribute('data-tone')).toBe(
      'warning',
    );
  });

  it('folds to one line once the thread moved past it', async () => {
    const { container } = await render(
      <ConversationTimeline
        onTryAgain={async () => undefined}
        projection={movedOn(
          failedThread({
            class: 'transport_error',
            message: 'The stream closed.',
            code: 'stream_closed',
            retryable: null,
          }),
        )}
      />,
    );
    await frames();
    const details = row(container).querySelector('details') as HTMLDetailsElement;
    expect(details.querySelector('summary')?.textContent).toBe(
      'The connection to the agent failed',
    );
    expect(details.open).toBe(false);
    expect(details.textContent).toContain('The stream closed.');
    expect(buttons(container)).toEqual([]);
  });
});
