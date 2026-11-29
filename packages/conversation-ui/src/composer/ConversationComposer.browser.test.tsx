/**
 * The composer in a real page, over a runner that records each command (the host's own path is
 * `host.browser.test.tsx`'s): Enter sends the text as typed and Shift+Enter breaks the line; a
 * message queues while a turn runs, the queue is shown, and Stop interrupts; a refusal shows the
 * host's words, and sending again unchanged sends the same ids; approvals and questions are
 * answered in place; an ended conversation shows only a line; the keyboard is never taken on
 * mount unless asked, and comes back to the message box when what held it goes away.
 */
import { CommandId, OrchestrationV2DispatchCommandError } from '@consola/conversation';
import type { OrchestrationV2ThreadProjection } from '@consola/conversation';
import type { ComposerCommand } from '@consola/conversation-client/operations';
import { describe, expect, it } from 'vite-plus/test';
import { userEvent } from 'vite-plus/test/browser';

import {
  APPROVAL,
  QUESTIONS,
  queuedMessage,
  RUN_ID,
  recordingRunner,
  runOf,
  runtimeRequestOf,
  threadWith,
} from '../testing/composer.ts';
import { FIXTURE_THREAD, userMessage } from '../testing/items.ts';
import { frames, render } from '../testing/render.tsx';
import type { Appearance } from '../testing/render.tsx';
import { ConversationComposer, ENDED_LINE } from './ConversationComposer.tsx';
import type { ConversationComposerProps } from './ConversationComposer.tsx';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

const composer = (
  props: Partial<ConversationComposerProps> & Pick<ConversationComposerProps, 'runCommand'>,
) => <ConversationComposer projection={threadWith([])} threadId={FIXTURE_THREAD} {...props} />;

const boxIn = (container: HTMLElement) =>
  container.querySelector('textarea') as HTMLTextAreaElement;

const buttonNamed = (container: HTMLElement, name: string) =>
  [...container.querySelectorAll('button')].find((button) => button.textContent === name);

const refusal = (message: string) =>
  new OrchestrationV2DispatchCommandError({
    commandId: CommandId.make('command-refused'),
    commandType: 'message.dispatch',
    message,
  });

const sent = (command: ComposerCommand | undefined) => {
  if (command?.type !== 'send-message') throw new Error(`Not a message: ${command?.type}`);
  return command.input;
};

describe('sending a message', () => {
  it('sends what was typed, as text, on Enter, and Shift+Enter breaks the line', async () => {
    const runner = recordingRunner();
    const { container } = await render(composer({ runCommand: runner.run }));
    const box = boxIn(container);
    await userEvent.fill(box, 'Fix <b>the</b> flaky test');
    await userEvent.keyboard('{Shift>}{Enter}{/Shift}');
    await userEvent.type(box, '<img src=x onerror=alert(1)>');
    expect(runner.commands).toEqual([]);
    await userEvent.keyboard('{Enter}');

    await expect.poll(() => runner.commands.length).toBe(1);
    const input = sent(runner.commands[0]);
    expect(input.message.text).toBe('Fix <b>the</b> flaky test\n<img src=x onerror=alert(1)>');
    expect(input.message.attachments).toEqual([]);
    expect(input.threadId).toBe(FIXTURE_THREAD);
    expect(input.dispatchMode).toBe('auto');
    // A thread's first message seeds its title, as t3's chat sends it.
    expect(input.titleSeed).toBe(input.message.text);
    expect(input.commandId).toMatch(UUID);
    expect(input.message.messageId).toMatch(UUID);
    await expect.poll(() => box.value).toBe('');
    // Nothing of the text was drawn as HTML.
    expect(container.querySelector('.cui-composer img, .cui-composer b')).toBeNull();
  });

  it("leaves an input method's Enter to the method, and sends nothing empty", async () => {
    const runner = recordingRunner();
    const { container } = await render(composer({ runCommand: runner.run }));
    const box = boxIn(container);
    await userEvent.fill(box, 'にほんご');
    box.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Enter', isComposing: true, bubbles: true }),
    );
    await userEvent.fill(box, '   ');
    await userEvent.keyboard('{Enter}');
    await frames();
    expect(runner.commands).toEqual([]);
    expect(buttonNamed(container, 'Send')?.disabled).toBe(true);
  });

  it('sends nothing before the thread is loaded, or once its host refused it', async () => {
    const runner = recordingRunner();
    const loading = await render(composer({ projection: null, runCommand: runner.run }));
    await userEvent.fill(boxIn(loading.container), 'Hello');
    await userEvent.keyboard('{Enter}');
    const failed = await render(composer({ status: 'failed', runCommand: runner.run }));
    await userEvent.fill(boxIn(failed.container), 'Hello');
    await userEvent.keyboard('{Enter}');
    await frames();
    expect(runner.commands).toEqual([]);
  });

  it('sends the model the app picked with the message, and the thread title only once', async () => {
    const runner = recordingRunner();
    const modelSelection = { instanceId: 'claude', model: 'claude-opus-4-6' } as const;
    const { container } = await render(
      composer({
        modelSelection: modelSelection as ConversationComposerProps['modelSelection'],
        projection: threadWith([userMessage('first', 1, 'Hello')], { runs: [runOf('completed')] }),
        runCommand: runner.run,
      }),
    );
    await userEvent.fill(boxIn(container), 'And the next one');
    await userEvent.keyboard('{Enter}');
    await expect.poll(() => runner.commands.length).toBe(1);
    expect(sent(runner.commands[0]).modelSelection).toEqual(modelSelection);
    expect(sent(runner.commands[0])).not.toHaveProperty('titleSeed');
  });
});

describe('while a turn runs', () => {
  const running = threadWith(
    [
      userMessage('first', 1, 'Fix the flaky search test'),
      queuedMessage('queued', 2, 'Then open a pull request'),
    ],
    { runs: [runOf('running')] },
  );

  it('queues a message, shows the queue, and stops the turn', async () => {
    const runner = recordingRunner();
    const { container } = await render(composer({ projection: running, runCommand: runner.run }));
    const queue = container.querySelector('[aria-label="Queued messages"]');
    expect(queue?.textContent).toContain('Then open a pull request');
    expect(buttonNamed(container, 'Queue')).toBeDefined();

    await userEvent.fill(boxIn(container), 'And run the whole suite');
    await userEvent.keyboard('{Enter}');
    await expect.poll(() => runner.commands.length).toBe(1);
    expect(sent(runner.commands[0]).dispatchMode).toBe('queue');
    expect(sent(runner.commands[0])).not.toHaveProperty('titleSeed');

    const stop = buttonNamed(container, 'Stop');
    if (stop === undefined) throw new Error('No Stop button');
    await userEvent.click(stop);
    await expect.poll(() => runner.commands.length).toBe(2);
    const interrupt = runner.commands[1];
    expect(interrupt?.type).toBe('interrupt');
    if (interrupt?.type !== 'interrupt') return;
    expect(interrupt.input.threadId).toBe(FIXTURE_THREAD);
    expect(interrupt.input.projection).toBe(running);
    expect(interrupt.input.commandId).toMatch(UUID);
  });

  it('gives the keyboard to the message box when Stop goes away under it', async () => {
    const runner = recordingRunner();
    const { container, rerender } = await render(
      composer({ projection: running, runCommand: runner.run }),
    );
    buttonNamed(container, 'Stop')?.focus();
    expect(container.ownerDocument.activeElement?.textContent).toBe('Stop');
    await rerender(
      composer({
        projection: threadWith([userMessage('first', 1, 'Fix it')], { runs: [runOf('completed')] }),
        runCommand: runner.run,
      }),
    );
    expect(buttonNamed(container, 'Stop')).toBeUndefined();
    expect(container.ownerDocument.activeElement).toBe(boxIn(container));
  });
});

describe('a command the host refuses', () => {
  it("shows the host's words, keeps the message, and sends the same ids again", async () => {
    let refuse = true;
    const runner = recordingRunner(async () => {
      if (refuse) throw refusal('This host runs one thread, not thread-sprocket-other.');
      return { sequence: 3 };
    });
    const { container } = await render(composer({ runCommand: runner.run }));
    const box = boxIn(container);
    await userEvent.fill(box, 'Fix the flaky search test');
    await userEvent.keyboard('{Enter}');

    await expect
      .poll(() => container.querySelector('[role="alert"]')?.textContent)
      .toContain('This host runs one thread, not thread-sprocket-other.');
    expect(box.value).toBe('Fix the flaky search test');
    expect(buttonNamed(container, 'Send again')).toBeDefined();

    refuse = false;
    await userEvent.keyboard('{Enter}');
    await expect.poll(() => box.value).toBe('');
    const [first, second] = runner.commands.map(sent);
    expect(second?.commandId).toBe(first?.commandId);
    expect(second?.message.messageId).toBe(first?.message.messageId);
    expect(container.querySelector('[role="alert"]')).toBeNull();

    await userEvent.fill(box, 'Fix the flaky search test');
    await userEvent.keyboard('{Enter}');
    await expect.poll(() => runner.commands.length).toBe(3);
    // Confirmed, it is gone: the same text again is a new message.
    expect(sent(runner.commands[2]).commandId).not.toBe(first?.commandId);
  });

  it('makes an edited message a new one, with new ids', async () => {
    const runner = recordingRunner(async () => {
      throw new Error("Sprocket's host did not confirm the message within 60 seconds.");
    });
    const { container } = await render(composer({ runCommand: runner.run }));
    const box = boxIn(container);
    await userEvent.fill(box, 'Fix the flaky search test');
    await userEvent.keyboard('{Enter}');
    await expect
      .poll(() => container.querySelector('[role="alert"]')?.textContent)
      .toContain('did not confirm the message within 60 seconds');
    await userEvent.fill(box, 'Fix the flaky search test, please');
    expect(container.querySelector('[role="alert"]')).toBeNull();
    await userEvent.keyboard('{Enter}');
    await expect.poll(() => runner.commands.length).toBe(2);
    const [first, second] = runner.commands.map(sent);
    expect(second?.commandId).not.toBe(first?.commandId);
    expect(second?.message.messageId).not.toBe(first?.message.messageId);
  });
});

describe('what a turn waits on', () => {
  const asking = (requests = [runtimeRequestOf(APPROVAL.requestId)]) =>
    threadWith([APPROVAL], { runs: [runOf('waiting')], requests });

  it('answers an approval in place, and shows a refusal under it', async () => {
    let refuse = true;
    const runner = recordingRunner(async () => {
      if (refuse) throw refusal('The request is no longer pending.');
      return { sequence: 4 };
    });
    const { container } = await render(composer({ projection: asking(), runCommand: runner.run }));
    const card = container.querySelector('[data-request-kind="approval"]') as HTMLElement;
    // A fieldset: a group, named by its title.
    expect(card.matches('fieldset[aria-labelledby]')).toBe(true);
    expect(card.textContent).toContain('git push origin fix/flaky-search');
    expect([...card.querySelectorAll('button')].map((button) => button.textContent)).toEqual([
      'Cancel',
      'Decline',
      'Always allow this session',
      'Approve',
    ]);

    await userEvent.click(buttonNamed(card, 'Approve') as HTMLButtonElement);
    await expect
      .poll(() => card.querySelector('[role="alert"]')?.textContent)
      .toBe('The request is no longer pending.');
    refuse = false;
    await userEvent.click(buttonNamed(card, 'Approve') as HTMLButtonElement);
    await userEvent.click(buttonNamed(card, 'Decline') as HTMLButtonElement);
    await expect.poll(() => runner.commands.length).toBe(3);
    const answers = runner.commands.map((command) => {
      if (command.type !== 'answer-approval') throw new Error(command.type);
      return command.input;
    });
    expect(answers.map((answer) => [answer.requestId, answer.decision])).toEqual([
      [APPROVAL.requestId, 'accept'],
      [APPROVAL.requestId, 'accept'],
      [APPROVAL.requestId, 'decline'],
    ]);
    // The same answer again is the same command; another answer is a new one.
    expect(answers[1]?.commandId).toBe(answers[0]?.commandId);
    expect(answers[2]?.commandId).not.toBe(answers[0]?.commandId);
  });

  it("offers the provider's own answers, with their warnings", async () => {
    const runner = recordingRunner();
    const projection = threadWith(
      [
        {
          ...APPROVAL,
          options: [
            { decision: 'decline', label: 'No' },
            { decision: 'acceptAlways', label: 'Always', warning: 'Every push from now on' },
          ],
        },
      ],
      { requests: [runtimeRequestOf(APPROVAL.requestId)] },
    );
    const { container } = await render(composer({ projection, runCommand: runner.run }));
    const always = buttonNamed(container, 'Always') as HTMLButtonElement;
    const warning = container.querySelector(`[id="${always.getAttribute('aria-describedby')}"]`);
    expect(warning?.textContent).toBe('Every push from now on');
    await userEvent.click(always);
    await expect.poll(() => runner.commands[0]?.type).toBe('answer-approval');
  });

  it("answers an agent's questions, by a choice or in the person's own words", async () => {
    const runner = recordingRunner();
    const projection = threadWith([QUESTIONS], {
      requests: [runtimeRequestOf(QUESTIONS.requestId)],
    });
    const { container } = await render(composer({ projection, runCommand: runner.run }));
    const form = container.querySelector('[data-request-kind="questions"]') as HTMLFormElement;
    const submit = buttonNamed(form, 'Send the answer') as HTMLButtonElement;
    expect(form.querySelector('legend')?.textContent).toBe('Scope');
    expect(submit.disabled).toBe(true);

    const radios = [...form.querySelectorAll<HTMLInputElement>('input[type="radio"]')];
    await userEvent.click(radios[1] as HTMLInputElement);
    expect(radios.map((radio) => radio.checked)).toEqual([false, true]);
    await userEvent.click(submit);
    await expect.poll(() => runner.commands.length).toBe(1);

    await userEvent.fill(
      form.querySelector('input[type="text"]') as HTMLInputElement,
      'Only the search helper',
    );
    await userEvent.click(submit);
    await expect.poll(() => runner.commands.length).toBe(2);
    const answers = runner.commands.map((command) => {
      if (command.type !== 'answer-questions') throw new Error(command.type);
      return command.input;
    });
    expect(answers.map((answer) => [answer.requestId, answer.answers])).toEqual([
      [QUESTIONS.requestId, { scope: 'Both' }],
      [QUESTIONS.requestId, { scope: 'Only the search helper' }],
    ]);
    expect(answers[1]?.commandId).not.toBe(answers[0]?.commandId);
  });

  it('says why a request cannot be answered here, and offers nothing', async () => {
    const runner = recordingRunner();
    const projection = asking([
      runtimeRequestOf(APPROVAL.requestId, 'pending', {
        type: 'not_resumable',
        reason: 'The provider session restarted.',
      }),
    ]);
    const { container } = await render(composer({ projection, runCommand: runner.run }));
    const card = container.querySelector('[data-request-kind="approval"]') as HTMLElement;
    expect(card.textContent).toContain(
      'It can no longer be answered: The provider session restarted.',
    );
    expect(card.querySelector('button')).toBeNull();
  });

  it('keeps the keyboard on a pressed answer, and gives it to the message box once it goes', async () => {
    let taken: (() => void) | undefined;
    const runner = recordingRunner(
      () =>
        new Promise((resolve) => {
          taken = () => resolve({ sequence: 5 });
        }),
    );
    const { container, rerender } = await render(
      composer({ projection: asking(), runCommand: runner.run }),
    );
    const approve = buttonNamed(container, 'Approve') as HTMLButtonElement;
    await userEvent.click(approve);
    await expect.poll(() => approve.getAttribute('aria-disabled')).toBe('true');
    // On its way: a second press sends nothing (Playwright would wait for the button to be
    // enabled, so the page presses it), and the keyboard stays where it was.
    approve.click();
    expect(runner.commands).toHaveLength(1);
    expect(container.ownerDocument.activeElement).toBe(approve);
    taken?.();
    await rerender(
      composer({
        projection: asking([runtimeRequestOf(APPROVAL.requestId, 'resolved')]),
        runCommand: runner.run,
      }),
    );
    expect(container.querySelector('[data-request-kind]')).toBeNull();
    expect(container.ownerDocument.activeElement).toBe(boxIn(container));
  });
});

describe('the keyboard and the end', () => {
  it('never takes the keyboard as it mounts, unless the person asked', async () => {
    const runner = recordingRunner();
    const quiet = await render(composer({ runCommand: runner.run }));
    expect(quiet.container.ownerDocument.activeElement).not.toBe(boxIn(quiet.container));
    const asked = await render(composer({ autoFocus: true, runCommand: runner.run }));
    expect(asked.container.ownerDocument.activeElement).toBe(boxIn(asked.container));
  });

  it('is a labelled box that says which keys send', async () => {
    const runner = recordingRunner();
    const { container } = await render(composer({ runCommand: runner.run }));
    const box = boxIn(container);
    expect(box.getAttribute('aria-label')).toBe('Message');
    const hint = container.querySelector(`[id="${box.getAttribute('aria-describedby')}"]`);
    expect(hint?.textContent).toBe('Enter sends, Shift+Enter starts a new line.');
  });

  it('shows no composer for a conversation that has ended, or one read from its record', async () => {
    const runner = recordingRunner();
    for (const phase of ['ended', 'stored'] as const) {
      const projection: OrchestrationV2ThreadProjection = threadWith([APPROVAL], {
        runs: [runOf('running', RUN_ID)],
        requests: [runtimeRequestOf(APPROVAL.requestId)],
      });
      const { container } = await render(composer({ phase, projection, runCommand: runner.run }));
      expect(container.querySelector('textarea, button'), phase).toBeNull();
      expect(container.textContent, phase).toBe(ENDED_LINE);
    }
    expect(runner.commands).toEqual([]);
  });
});

/** The relative luminance of a computed `rgb()`/`rgba()` colour. */
function luminance(color: string): number {
  const [r = 0, g = 0, b = 0] = (color.match(/[\d.]+/g) ?? []).map(Number);
  const channel = (value: number) => {
    const c = value / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
}

async function drawnIn(appearance: Appearance) {
  const runner = recordingRunner();
  const { container } = await render(composer({ runCommand: runner.run }), { appearance });
  await frames();
  const box = boxIn(container);
  return {
    text: getComputedStyle(box).color,
    background: getComputedStyle(container.querySelector('.cui-composer') as HTMLElement)
      .backgroundColor,
  };
}

describe('light and dark', () => {
  it("reads in both appearances, from the page's theme", async () => {
    const light = await drawnIn('light');
    const dark = await drawnIn('dark');
    expect(luminance(light.text)).toBeLessThan(0.2);
    expect(luminance(light.background)).toBeGreaterThan(0.8);
    expect(luminance(dark.text)).toBeGreaterThan(0.6);
    expect(luminance(dark.background)).toBeLessThan(0.1);
  });
});
