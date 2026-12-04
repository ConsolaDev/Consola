/**
 * The composer in a real page, over a runner that records each command (the host's own path is
 * `host.browser.test.tsx`'s): Enter sends the text as typed and Shift+Enter breaks the line; a
 * message queues while a turn runs, the queue is shown, and Stop interrupts; a queue a stop held
 * runs now on Run now, and Remove takes a queued message out by its run; a refusal shows the
 * host's words, and sending again unchanged sends the same ids; approvals and questions are
 * answered in place, those the provider no longer waits on included; a message over the length
 * limit is refused before it is sent; a draft the app holds outlives the view, a send that settles
 * meanwhile included; an ended conversation shows only a line; the keyboard is never taken on
 * mount unless asked, and comes back to the message box when what held it goes away. While a turn
 * runs, Stop shows alone until there is something to queue, then Queue beside it; the app's
 * controls sit in the box's bottom row; the keys are the box's description, never drawn. Files are
 * attached by picking, pasting or dropping them, where the app offers it: each is checked as it is
 * attached, an image is previewed from a `blob:` URL, and the message carries each to upload,
 * read a chunk at a time. Under a timeline in a wide pane, the box is a little wider than the
 * timeline's items, both centred.
 */
import {
  CommandId,
  MessageId,
  OrchestrationV2DispatchCommandError,
  PROVIDER_SEND_TURN_MAX_INPUT_CHARS,
  RunId,
} from '@consola/conversation';
import type { OrchestrationV2ThreadProjection } from '@consola/conversation';
import type { ComposerCommand } from '@consola/conversation-client/operations';
import { useState } from 'react';
import { describe, expect, it, vi } from 'vite-plus/test';
import { page, userEvent } from 'vite-plus/test/browser';

import {
  APPROVAL,
  QUESTIONS,
  queuedMessage,
  RUN_ID,
  recordingRunner,
  runningThread,
  runOf,
  runtimeRequestOf,
  threadWith,
} from '../testing/composer.ts';
import { ConversationTimeline } from '../timeline/ConversationTimeline.tsx';
import { assistantMessage, FIXTURE_THREAD, projectionOf, userMessage } from '../testing/items.ts';
import { frames, render } from '../testing/render.tsx';
import type { Appearance } from '../testing/render.tsx';
import {
  ConversationComposer,
  ENDED_LINE,
  KEYS_HINT,
  NOT_REMOVABLE_NOTE,
} from './ConversationComposer.tsx';
import type { ConversationComposerProps } from './ConversationComposer.tsx';
import { EMPTY_DRAFT } from './draft.ts';
import type { ComposerDraft } from './draft.ts';
import type { QuestionDrafts } from './questionDrafts.ts';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

const composer = (
  props: Partial<ConversationComposerProps> & Pick<ConversationComposerProps, 'runCommand'>,
) => <ConversationComposer projection={threadWith([])} threadId={FIXTURE_THREAD} {...props} />;

const boxIn = (container: HTMLElement) =>
  container.querySelector('textarea') as HTMLTextAreaElement;

/** A button by its name: its text, which for the box's round buttons only a screen reader reads. */
const buttonNamed = (container: HTMLElement, name: string) =>
  [...container.querySelectorAll('button')].find((button) => button.textContent === name);

/** The names of the buttons in the box's bottom row, in their order. */
const rowButtons = (container: HTMLElement) =>
  [...container.querySelectorAll('.cui-composer-card .cui-composer-actions button')].map(
    (button) => button.textContent,
  );

const refusal = (message: string) =>
  new OrchestrationV2DispatchCommandError({
    commandId: CommandId.make('command-refused'),
    commandType: 'message.dispatch',
    message,
  });

/** The menu items open on the page (Radix draws a menu in a portal, outside the container). */
const menuItems = (page: HTMLElement) => [
  ...page.ownerDocument.querySelectorAll<HTMLElement>('[role="menuitem"]'),
];

/** A runner whose every command waits until the test settles it. */
function heldRunner() {
  const settles: Array<(failure?: Error) => void> = [];
  const runner = recordingRunner(
    () =>
      new Promise((resolve, reject) => {
        settles.push((failure) =>
          failure === undefined ? resolve({ sequence: 6 }) : reject(failure),
        );
      }),
  );
  return { ...runner, settle: (index: number, failure?: Error) => settles[index]?.(failure) };
}

/** An app that holds the draft per session and unmounts the view (a tab switch), as the desktop does. */
function HeldDraft({
  shown,
  runCommand,
  seen,
}: {
  readonly shown: boolean;
  readonly runCommand: ConversationComposerProps['runCommand'];
  readonly seen: (draft: ComposerDraft) => void;
}) {
  const [draft, setDraft] = useState<ComposerDraft>(EMPTY_DRAFT);
  seen(draft);
  return shown ? (
    <ConversationComposer
      draft={draft}
      onDraftChange={setDraft}
      projection={threadWith([])}
      runCommand={runCommand}
      threadId={FIXTURE_THREAD}
    />
  ) : null;
}

/** An app that holds the half-filled answers and unmounts the view, as the desktop does. */
function HeldAnswers({
  shown,
  waiting,
  seen,
}: {
  readonly shown: boolean;
  /** The thread waits for the answer. */
  readonly waiting: boolean;
  readonly seen: (drafts: QuestionDrafts) => void;
}) {
  const [drafts, setDrafts] = useState<QuestionDrafts>({});
  seen(drafts);
  return shown ? (
    <ConversationComposer
      onQuestionDraftsChange={setDrafts}
      projection={threadWith(waiting ? [QUESTIONS] : [], {
        requests: waiting ? [runtimeRequestOf(QUESTIONS.requestId)] : [],
      })}
      questionDrafts={drafts}
      runCommand={recordingRunner().run}
      status="live"
      threadId={FIXTURE_THREAD}
    />
  ) : null;
}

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

  it('sends nothing on an Enter held down since before it had the keyboard', async () => {
    const runner = recordingRunner();
    const { container } = await render(composer({ runCommand: runner.run }));
    const box = boxIn(container);
    await userEvent.fill(box, 'Fix the flaky test');
    const press = (init: KeyboardEventInit) => {
      const event = new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init });
      box.dispatchEvent(event);
      return event;
    };
    const held = press({ key: 'Enter', repeat: true });
    await frames();
    expect(runner.commands).toEqual([]);
    // It breaks no line either; a held Shift+Enter still breaks them.
    expect(held.defaultPrevented).toBe(true);
    expect(press({ key: 'Enter', shiftKey: true, repeat: true }).defaultPrevented).toBe(false);
    for (const modifier of ['metaKey', 'ctrlKey', 'altKey']) {
      press({ key: 'Enter', repeat: true, [modifier]: true });
    }
    await frames();
    expect(runner.commands).toEqual([]);
    expect(press({ key: 'Enter', isComposing: true, repeat: true }).defaultPrevented).toBe(false);
    box.focus();
    await userEvent.keyboard('{Enter}');
    await expect.poll(() => runner.commands.length).toBe(1);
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
    // Nothing to send: the button says so, and keeps the keyboard if it has it.
    expect(buttonNamed(container, 'Send')?.getAttribute('aria-disabled')).toBe('true');
    expect(buttonNamed(container, 'Send')?.disabled).toBe(false);
  });

  it('refuses a message over the length limit before sending it, and says so', async () => {
    const runner = recordingRunner();
    const { container } = await render(composer({ runCommand: runner.run }));
    const box = boxIn(container);
    await userEvent.fill(box, 'x'.repeat(PROVIDER_SEND_TURN_MAX_INPUT_CHARS + 2));
    await userEvent.keyboard('{Enter}');
    await expect
      .poll(() => container.querySelector('[role="alert"]')?.textContent)
      .toBe(
        'This message is too long to send: it is 2 characters over the 120,000-character limit. Shorten it, or split it into several messages.',
      );
    expect(runner.commands).toEqual([]);
    await userEvent.fill(box, 'x'.repeat(PROVIDER_SEND_TURN_MAX_INPUT_CHARS));
    expect(container.querySelector('[role="alert"]')).toBeNull();
    await userEvent.keyboard('{Enter}');
    await expect.poll(() => runner.commands.length).toBe(1);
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

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

const pngFile = (name: string, size = 64) => {
  const bytes = new Uint8Array(size);
  bytes.set(PNG_SIGNATURE);
  return new File([bytes], name, { type: 'image/png' });
};

const textFile = (name: string, text: string) => new File([text], name, { type: 'text/plain' });

const pickerIn = (container: HTMLElement) =>
  container.querySelector<HTMLInputElement>('input[type="file"]');

/** The files attached, in order: a thumbnail draws no name, so its button's is read. */
const attachedNames = (container: HTMLElement) =>
  [...container.querySelectorAll('.cui-composer-attachments .cui-attachment')].map(
    (item) =>
      item.querySelector('.cui-attachment-name')?.textContent ??
      item
        .querySelector('.cui-attachment-thumbnail')
        ?.getAttribute('aria-label')
        ?.slice('Preview '.length),
  );

/** Files as a page hands them over in a paste or a drop. */
const transferOf = (...files: File[]) => {
  const transfer = new DataTransfer();
  for (const file of files) transfer.items.add(file);
  return transfer;
};

describe('attachments', () => {
  it('attaches picked files, previews an image from a blob: URL, and sends them to upload', async () => {
    const runner = recordingRunner();
    const { container } = await render(
      composer({ runCommand: runner.run, allowAttachments: true }),
    );
    const picker = pickerIn(container);
    if (picker === null) throw new Error('No file picker');
    await userEvent.upload(picker, [
      pngFile('catalog-portal.png'),
      textFile('notes.txt', 'Sprocket'),
    ]);

    await expect.poll(() => attachedNames(container)).toEqual(['catalog-portal.png', 'notes.txt']);
    const previews = [...container.querySelectorAll<HTMLImageElement>('.cui-composer img')];
    expect(previews).toHaveLength(1);
    expect(previews[0]?.src.startsWith('blob:')).toBe(true);
    // The image is a thumbnail with no text of its own; the file a tile with its name and size.
    expect(container.textContent).not.toContain('catalog-portal.png');
    expect(container.textContent).toContain('notes.txt8 bytes');

    await userEvent.fill(boxIn(container), 'What do these say?');
    await userEvent.keyboard('{Enter}');
    await expect.poll(() => runner.commands.length).toBe(1);
    const [image, notes] = sent(runner.commands[0]).message.attachments;
    expect(image).toMatchObject({
      type: 'image',
      name: 'catalog-portal.png',
      mimeType: 'image/png',
      sizeBytes: 64,
    });
    expect(notes).toMatchObject({ type: 'file', name: 'notes.txt', mimeType: 'text/plain' });
    if (image === undefined || !('read' in image) || notes === undefined || !('read' in notes)) {
      throw new Error('Not attachments to upload');
    }
    expect(image.uploadId).toMatch(UUID);
    expect(Array.from(await image.read(0, 8))).toEqual(PNG_SIGNATURE);
    expect(new TextDecoder().decode(await notes.read(2, 4))).toBe('rock');
    // Confirmed, the message's attachments go with its text.
    await expect.poll(() => attachedNames(container)).toEqual([]);
  });

  it('refuses a file too large as it is attached, says so, and sends nothing', async () => {
    const runner = recordingRunner();
    const { container } = await render(
      composer({ runCommand: runner.run, allowAttachments: true }),
    );
    const picker = pickerIn(container);
    if (picker === null) throw new Error('No file picker');
    await userEvent.upload(picker, [pngFile('scan.png', 11 * 1024 * 1024)]);

    await expect
      .poll(() => container.querySelector('[role="alert"]')?.textContent)
      .toBe('"scan.png" is too large to attach: it is 11 MiB, and an image can be at most 10 MiB.');
    expect(attachedNames(container)).toEqual([]);
    expect(buttonNamed(container, 'Send')?.getAttribute('aria-disabled')).toBe('true');
    expect(runner.commands).toEqual([]);
  });

  it('takes a pasted image and a dropped file, and sends a message of attachments alone', async () => {
    const runner = recordingRunner();
    const { container } = await render(
      composer({ runCommand: runner.run, allowAttachments: true }),
    );
    const box = boxIn(container);
    box.dispatchEvent(
      new ClipboardEvent('paste', {
        clipboardData: transferOf(pngFile('')),
        bubbles: true,
        cancelable: true,
      }),
    );
    const form = container.querySelector('form');
    form?.dispatchEvent(
      new DragEvent('drop', {
        dataTransfer: transferOf(textFile('build.log', 'ok')),
        bubbles: true,
        cancelable: true,
      }),
    );
    await expect.poll(() => attachedNames(container)).toEqual(['pasted image.png', 'build.log']);
    expect(box.value).toBe('');

    await userEvent.click(buttonNamed(container, 'Send') as HTMLButtonElement);
    await expect.poll(() => runner.commands.length).toBe(1);
    const input = sent(runner.commands[0]);
    expect(input.message.text).toBe('');
    // A title is never seeded with nothing: the first attachment's name stands in.
    expect(input.titleSeed).toBe('pasted image.png');
    expect(input.message.attachments.map((attachment) => attachment.name)).toEqual([
      'pasted image.png',
      'build.log',
    ]);
  });

  it('sends the same uploads again with an unchanged message; a removed one makes a new message', async () => {
    let refuse = true;
    const runner = recordingRunner(async () => {
      if (refuse) throw refusal("Sprocket's host did not confirm the message within 60 seconds.");
      return { sequence: 3 };
    });
    const { container } = await render(
      composer({ runCommand: runner.run, allowAttachments: true }),
    );
    const picker = pickerIn(container);
    if (picker === null) throw new Error('No file picker');
    await userEvent.upload(picker, [pngFile('a.png'), pngFile('b.png')]);
    await expect.poll(() => attachedNames(container)).toEqual(['a.png', 'b.png']);
    await userEvent.fill(boxIn(container), 'Compare these');
    await userEvent.keyboard('{Enter}');
    await expect.poll(() => buttonNamed(container, 'Send again')).toBeDefined();
    await userEvent.keyboard('{Enter}');
    await expect.poll(() => runner.commands.length).toBe(2);
    const [first, again] = runner.commands.map(sent);
    expect(again?.commandId).toBe(first?.commandId);
    const ids = (input: typeof first) =>
      input?.message.attachments.map((attachment) =>
        'uploadId' in attachment ? attachment.uploadId : attachment.id,
      );
    expect(ids(again)).toEqual(ids(first));

    // Removing one keeps the keyboard in the composer, and the message is a new one.
    await userEvent.click(container.querySelector('[aria-label="Remove a.png"]') as HTMLElement);
    await expect.poll(() => attachedNames(container)).toEqual(['b.png']);
    expect(container.ownerDocument.activeElement).toBe(boxIn(container));
    refuse = false;
    await userEvent.keyboard('{Enter}');
    await expect.poll(() => runner.commands.length).toBe(3);
    const third = sent(runner.commands[2]);
    expect(third.commandId).not.toBe(first?.commandId);
    expect(ids(third)).toEqual([ids(first)?.[1]]);
  });

  it('offers nothing to attach unless the app says the host stores uploads', async () => {
    const runner = recordingRunner();
    const { container } = await render(composer({ runCommand: runner.run }));
    expect(pickerIn(container)).toBeNull();
    expect(buttonNamed(container, 'Attach')).toBeUndefined();
    boxIn(container).dispatchEvent(
      new ClipboardEvent('paste', {
        clipboardData: transferOf(pngFile('catalog-portal.png')),
        bubbles: true,
        cancelable: true,
      }),
    );
    await frames();
    expect(container.querySelector('.cui-composer-attachments')).toBeNull();
  });
});

describe('while a turn runs', () => {
  const running = threadWith([userMessage('first', 1, 'Fix the flaky search test')], {
    runs: [runOf('running')],
    queued: [queuedMessage('run-sprocket-2', 2, 'Then open a pull request')],
  });

  it('queues a message, shows the queue, and stops the turn', async () => {
    const runner = recordingRunner();
    const { container } = await render(composer({ projection: running, runCommand: runner.run }));
    const queue = container.querySelector('[aria-label="Queued messages"]');
    expect(queue?.textContent).toContain('Then open a pull request');
    // Nothing is held while the turn runs: its queue runs after it by itself.
    expect(buttonNamed(container, 'Run now')).toBeUndefined();

    await userEvent.fill(boxIn(container), 'And run the whole suite');
    expect(buttonNamed(container, 'Queue')).toBeDefined();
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

  it('says held messages run now or with the next message, once a stop held the queue', async () => {
    const runner = recordingRunner();
    const held = threadWith([], {
      runs: [runOf('interrupted')],
      queued: [queuedMessage('run-sprocket-2', 2, 'Then open a pull request', true)],
    });
    const { container } = await render(composer({ projection: held, runCommand: runner.run }));
    expect(container.querySelector('[aria-label="Queued messages"]')?.textContent).toContain(
      'Held since the turn was stopped: run it now, or it runs with the next message you send',
    );
    expect(buttonNamed(container, 'Send')).toBeDefined();
    expect(buttonNamed(container, 'Run now')).toBeDefined();
  });

  it('shows Stop alone while the box is empty, and Queue beside it once there is something to queue', async () => {
    const runner = recordingRunner();
    const { container } = await render(
      composer({ projection: running, runCommand: runner.run, allowAttachments: true }),
    );
    expect(rowButtons(container)).toEqual(['Attach', 'Stop']);
    // No menus handed in: the box names none.
    expect(boxIn(container).placeholder).toBe('Queue a message for after this turn');

    await userEvent.fill(boxIn(container), 'And run the whole suite');
    expect(rowButtons(container)).toEqual(['Attach', 'Queue', 'Stop']);
    expect(buttonNamed(container, 'Queue')?.getAttribute('aria-disabled')).toBe('false');

    // Spaces are nothing to queue; a file attached alone is.
    await userEvent.fill(boxIn(container), '   ');
    expect(rowButtons(container)).toEqual(['Attach', 'Stop']);
    const picker = pickerIn(container);
    if (picker === null) throw new Error('No file picker');
    await userEvent.upload(picker, [pngFile('catalog-portal.png')]);
    await expect.poll(() => rowButtons(container)).toEqual(['Attach', 'Queue', 'Stop']);
  });

  it('gives the keyboard to the message box when Queue goes away under it', async () => {
    const runner = recordingRunner();
    const holding = (text: string) =>
      composer({
        projection: running,
        runCommand: runner.run,
        draft: { ...EMPTY_DRAFT, text },
        onDraftChange: () => {},
      });
    const { container, rerender } = await render(holding('And run the whole suite'));
    buttonNamed(container, 'Queue')?.focus();
    expect(container.ownerDocument.activeElement?.textContent).toBe('Queue');
    // The app empties the draft it holds: nothing is left to queue, and Queue goes.
    await rerender(holding(''));
    expect(buttonNamed(container, 'Queue')).toBeUndefined();
    expect(container.ownerDocument.activeElement).toBe(boxIn(container));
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

describe('the queue behind a turn', () => {
  const THIRD = RunId.make('run-sprocket-3');
  const first = userMessage('first', 1, 'Fix the flaky search test');
  const second = queuedMessage('run-sprocket-2', 2, 'Then open a pull request');
  const third = queuedMessage(THIRD, 3, 'And tag the release');
  const heldBy = (queued: typeof second) => ({
    ...queued,
    run: { ...queued.run, queueHeld: true },
  });
  /** The first turn, stopped, and two messages a stop held behind it. */
  const held = threadWith([first], {
    runs: [runOf('interrupted')],
    queued: [heldBy(second), heldBy(third)],
  });
  /** The same two, waiting for the running first turn. */
  const waiting = threadWith([first], { runs: [runOf('running')], queued: [second, third] });

  const queuedRows = (container: HTMLElement) => [
    ...container.querySelectorAll<HTMLElement>('.cui-composer-queued-message'),
  ];
  const removeIn = (row: HTMLElement | undefined) => {
    const button = [...(row?.querySelectorAll('button') ?? [])].find(
      (candidate) => candidate.textContent === 'Remove',
    );
    if (button === undefined) throw new Error('No Remove button');
    return button;
  };

  it('runs a held queue now, and gives the keyboard to the message box once it runs', async () => {
    const runner = recordingRunner();
    const { container, rerender } = await render(
      composer({ projection: held, runCommand: runner.run }),
    );
    expect(container.querySelector('[aria-label="Queued messages"]')?.textContent).toContain(
      '2 held since the turn was stopped: run them now, or they run with the next message you send',
    );
    const runNow = buttonNamed(container, 'Run now');
    if (runNow === undefined) throw new Error('No Run now button');
    await userEvent.click(runNow);
    await expect.poll(() => runner.commands.length).toBe(1);
    const command = runner.commands[0];
    expect(command?.type).toBe('resume-queue');
    if (command?.type !== 'resume-queue') return;
    // The whole queue, in order: no run named.
    expect(command.input).toEqual({ threadId: FIXTURE_THREAD, commandId: command.input.commandId });
    expect(command.input.commandId).toMatch(UUID);

    // The host let the queue go: its first message's turn started, the other waits for it.
    runNow.focus();
    expect(container.ownerDocument.activeElement).toBe(runNow);
    await rerender(
      composer({
        projection: threadWith([first, userMessage('queued-2', 2, 'Then open a pull request')], {
          runs: [runOf('interrupted'), { ...second.run, status: 'running' }],
          queued: [third],
        }),
        runCommand: runner.run,
      }),
    );
    expect(buttonNamed(container, 'Run now')).toBeUndefined();
    expect(container.ownerDocument.activeElement).toBe(boxIn(container));
  });

  it("shows the host's words when it will not run the queue, and keeps Run now", async () => {
    const runner = recordingRunner(async () => {
      throw refusal('This thread stopped on a usage limit, so its queue cannot run yet.');
    });
    const { container } = await render(composer({ projection: held, runCommand: runner.run }));
    const runNow = buttonNamed(container, 'Run now');
    if (runNow === undefined) throw new Error('No Run now button');
    await userEvent.click(runNow);
    await expect
      .poll(
        () => container.querySelector('[aria-label="Queued messages"] [role="alert"]')?.textContent,
      )
      .toBe('This thread stopped on a usage limit, so its queue cannot run yet.');
    expect(buttonNamed(container, 'Run now')).toBeDefined();
    // A press again is a new command, as a stop is.
    await userEvent.click(runNow);
    await expect.poll(() => runner.commands.length).toBe(2);
    const [once, again] = runner.commands;
    if (once?.type !== 'resume-queue' || again?.type !== 'resume-queue') {
      throw new Error('Not a resume');
    }
    expect(again.input.commandId).not.toBe(once.input.commandId);
  });

  it.each([
    ['while the turn runs', waiting],
    ['once a stop held it', held],
  ])('removes a queued message by its run, %s', async (_, projection) => {
    const runner = recordingRunner();
    const { container } = await render(composer({ projection, runCommand: runner.run }));
    const rows = queuedRows(container);
    expect(rows.map((row) => row.querySelector('.cui-composer-queued-text')?.textContent)).toEqual([
      'Then open a pull request',
      'And tag the release',
    ]);
    const remove = removeIn(rows[1]);
    // Each Remove says which message it takes out.
    const describedBy = remove.getAttribute('aria-describedby') ?? '';
    expect(container.ownerDocument.getElementById(describedBy)?.textContent).toBe(
      'And tag the release',
    );
    await userEvent.click(remove);
    await expect.poll(() => runner.commands.length).toBe(1);
    const command = runner.commands[0];
    expect(command?.type).toBe('remove-queued-message');
    if (command?.type !== 'remove-queued-message') return;
    expect(command.input.threadId).toBe(FIXTURE_THREAD);
    expect(command.input.runId).toBe(THIRD);
    expect(command.input.commandId).toMatch(UUID);
  });

  it('gives the keyboard to the message box once the host removed the message', async () => {
    const runner = recordingRunner();
    const { container, rerender } = await render(
      composer({ projection: waiting, runCommand: runner.run }),
    );
    const remove = removeIn(queuedRows(container)[1]);
    await userEvent.click(remove);
    await expect.poll(() => runner.commands.length).toBe(1);
    remove.focus();
    expect(container.ownerDocument.activeElement).toBe(remove);

    await rerender(
      composer({
        projection: threadWith([first], {
          runs: [runOf('running'), { ...third.run, status: 'cancelled' }],
          queued: [second],
        }),
        runCommand: runner.run,
      }),
    );
    expect(queuedRows(container)).toHaveLength(1);
    expect(container.ownerDocument.activeElement).toBe(boxIn(container));

    // The last one too: the queue goes with it, and the keyboard still lands in the box.
    removeIn(queuedRows(container)[0]).focus();
    await rerender(
      composer({
        projection: threadWith([first], { runs: [runOf('running')] }),
        runCommand: runner.run,
      }),
    );
    expect(container.querySelector('[aria-label="Queued messages"]')).toBeNull();
    expect(container.ownerDocument.activeElement).toBe(boxIn(container));
  });

  it("shows the host's words under a message it will not remove, and keeps the message", async () => {
    const runner = recordingRunner(async () => {
      throw refusal('That message is no longer queued.');
    });
    const { container } = await render(composer({ projection: waiting, runCommand: runner.run }));
    await userEvent.click(removeIn(queuedRows(container)[1]));
    await expect
      .poll(() => queuedRows(container)[1]?.querySelector('[role="alert"]')?.textContent)
      .toBe('That message is no longer queued.');
    expect(queuedRows(container)[0]?.querySelector('[role="alert"]')).toBeNull();
    expect(queuedRows(container)).toHaveLength(2);
  });

  it('sends nothing more from a message whose Remove the host took, until the message goes', async () => {
    const runner = recordingRunner();
    const { container } = await render(composer({ projection: waiting, runCommand: runner.run }));
    const remove = removeIn(queuedRows(container)[1]);
    await userEvent.click(remove);
    await expect.poll(() => runner.commands.length).toBe(1);
    // The projection has not caught up yet: the row is still there, and says it is done.
    await expect.poll(() => remove.getAttribute('aria-disabled')).toBe('true');
    remove.click();
    await frames();
    expect(runner.commands).toHaveLength(1);
    expect(queuedRows(container)[1]?.querySelector('[role="alert"]')).toBeNull();
  });

  /** A turn that runs on a provider that takes messages in it. */
  const joinable = runningThread([second, third]);
  const sendNowIn = (row: HTMLElement | undefined) =>
    [...(row?.querySelectorAll('button') ?? [])].find(
      (candidate) => candidate.textContent === 'Send now',
    );
  const mod = 'Control';

  it('sends a queued message into the turn under way, once', async () => {
    const runner = recordingRunner();
    const { container, rerender } = await render(
      composer({ projection: joinable, runCommand: runner.run }),
    );
    const button = sendNowIn(queuedRows(container)[1]);
    if (button === undefined) throw new Error('No Send now');
    const describedBy = button.getAttribute('aria-describedby') ?? '';
    expect(container.ownerDocument.getElementById(describedBy)?.textContent).toBe(
      'And tag the release',
    );
    button.focus();
    await userEvent.keyboard('{Enter}');
    await expect.poll(() => runner.commands.length).toBe(1);
    const command = runner.commands[0];
    if (command?.type !== 'send-queued-now') throw new Error(`Not a send: ${command?.type}`);
    expect(command.input).toEqual({
      threadId: FIXTURE_THREAD,
      queuedRunId: THIRD,
      targetRunId: RUN_ID,
      commandId: command.input.commandId,
    });
    expect(command.input.commandId).toMatch(UUID);
    // Taken: the row says so, and the keyboard goes to the box rather than the page.
    await expect.poll(() => queuedRows(container)[1]?.textContent).toContain('Sending…');
    expect(sendNowIn(queuedRows(container)[1])).toBeUndefined();
    expect(container.ownerDocument.activeElement).toBe(boxIn(container));
    await rerender(
      composer({
        projection: runningThread([second]),
        runCommand: runner.run,
      }),
    );
    expect(queuedRows(container)).toHaveLength(1);
  });

  it('says a message is on its way from the press, and offers it again once refused', async () => {
    let refuse: (() => void) | undefined;
    const runner = recordingRunner(
      () =>
        new Promise((_, reject) => {
          refuse = () => reject(refusal('The current turn can take no more messages.'));
        }),
    );
    const { container } = await render(composer({ projection: joinable, runCommand: runner.run }));
    sendNowIn(queuedRows(container)[0])?.click();
    await expect.poll(() => queuedRows(container)[0]?.textContent).toContain('Sending…');
    expect(queuedRows(container)[1]?.textContent).not.toContain('Sending…');
    await expect.poll(() => refuse).toBeDefined();
    refuse?.();
    await expect.poll(() => sendNowIn(queuedRows(container)[0])).toBeDefined();
    expect(queuedRows(container)[0]?.textContent).not.toContain('Sending…');
  });

  it("offers no Send now on a held queue, and shows the host's words when it refuses one", async () => {
    const runner = recordingRunner(async () => {
      throw refusal('The current turn can take no more messages.');
    });
    const { container, rerender } = await render(
      composer({ projection: held, runCommand: runner.run }),
    );
    expect(sendNowIn(queuedRows(container)[0])).toBeUndefined();
    await rerender(composer({ projection: joinable, runCommand: runner.run }));
    sendNowIn(queuedRows(container)[0])?.click();
    await expect
      .poll(() => queuedRows(container)[0]?.querySelector('[role="alert"]')?.textContent)
      .toBe('The current turn can take no more messages.');
    expect(sendNowIn(queuedRows(container)[0])).toBeDefined();
  });

  it('sends what is typed with the modifier and Enter, and queues it with Enter alone', async () => {
    const runner = recordingRunner();
    const { container } = await render(composer({ projection: joinable, runCommand: runner.run }));
    await userEvent.fill(boxIn(container), 'Taller, not wider');
    await userEvent.keyboard(`{${mod}>}{Enter}{/${mod}}`);
    await expect.poll(() => runner.commands.length).toBe(1);
    expect(sent(runner.commands[0]).dispatchMode).toBe('steer');
    await userEvent.fill(boxIn(container), 'Then run the tests');
    await userEvent.keyboard('{Enter}');
    await expect.poll(() => runner.commands.length).toBe(2);
    expect(sent(runner.commands[1]).dispatchMode).toBe('queue');
    // A slash command joins no turn.
    await userEvent.fill(boxIn(container), '/review it');
    await userEvent.keyboard(`{${mod}>}{Enter}{/${mod}}`);
    await expect.poll(() => runner.commands.length).toBe(3);
    expect(sent(runner.commands[2]).dispatchMode).toBe('queue');
  });

  it('queues with the modifier too while the turn waits on an approval', async () => {
    const runner = recordingRunner();
    const { container } = await render(
      composer({
        projection: runningThread([second], { items: [APPROVAL] }),
        runCommand: runner.run,
      }),
    );
    expect(sendNowIn(queuedRows(container)[0])).toBeUndefined();
    await userEvent.fill(boxIn(container), 'Taller, not wider');
    await userEvent.keyboard(`{${mod}>}{Enter}{/${mod}}`);
    await expect.poll(() => runner.commands.length).toBe(1);
    expect(sent(runner.commands[0]).dispatchMode).toBe('queue');
  });

  it.each([
    ['with Shift, past what is typed', 'A draft', `{${mod}>}{Shift>}{Enter}{/Shift}{/${mod}}`],
    ['from an empty box', '', `{${mod}>}{Enter}{/${mod}}`],
  ])('sends the first queued message by its keys, %s', async (_, text, keys) => {
    const runner = recordingRunner();
    const { container } = await render(composer({ projection: joinable, runCommand: runner.run }));
    if (text !== '') await userEvent.fill(boxIn(container), text);
    boxIn(container).focus();
    await userEvent.keyboard(keys);
    await expect.poll(() => runner.commands.length).toBe(1);
    const command = runner.commands[0];
    if (command?.type !== 'send-queued-now') throw new Error(`Not a send: ${command?.type}`);
    expect(command.input.queuedRunId).toBe(second.run.id);
    expect(boxIn(container).value).toBe(text);
  });

  it('keeps a message’s ids when a failure may have come after the host took it', async () => {
    const runner = recordingRunner(async () => {
      throw refusal('Failed to dispatch orchestration V2 command');
    });
    const { container } = await render(composer({ projection: joinable, runCommand: runner.run }));
    await userEvent.fill(boxIn(container), 'Taller, not wider');
    await userEvent.keyboard(`{${mod}>}{Enter}{/${mod}}`);
    await expect.poll(() => buttonNamed(container, 'Send again')).toBeDefined();
    await userEvent.keyboard('{Enter}');
    await expect.poll(() => runner.commands.length).toBe(2);
    expect(runner.commands[1]).toEqual(runner.commands[0]);
  });

  it('makes a message again once the host refused to send it into the turn', async () => {
    const runner = recordingRunner(async () => {
      throw refusal('The current turn can take no more messages.');
    });
    const { container } = await render(composer({ projection: joinable, runCommand: runner.run }));
    await userEvent.fill(boxIn(container), 'Taller, not wider');
    await userEvent.keyboard(`{${mod}>}{Enter}{/${mod}}`);
    await expect
      .poll(() => container.querySelector('.cui-composer-card [role="alert"]')?.textContent)
      .toBe('The current turn can take no more messages.');
    await userEvent.keyboard('{Enter}');
    await expect.poll(() => runner.commands.length).toBe(2);
    const [once, again] = [sent(runner.commands[0]), sent(runner.commands[1])];
    expect(again.commandId).not.toBe(once.commandId);
    expect(again.dispatchMode).toBe('queue');
  });

  it('offers no Remove on a message the host queued itself, and says who sent it', async () => {
    const runner = recordingRunner();
    const report = queuedMessage('run-sprocket-4', 4, 'Report from agent `reviewer`: looks good.');
    const reportId = MessageId.make('consola-host:message:thread-sprocket:report:run-1');
    const { container } = await render(
      composer({
        projection: threadWith([first], {
          runs: [runOf('running')],
          queued: [
            second,
            {
              run: { ...report.run, userMessageId: reportId },
              message: { ...report.message, id: reportId },
            },
          ],
        }),
        runCommand: runner.run,
      }),
    );
    const [mine, theHosts] = queuedRows(container);
    expect(removeIn(mine)).toBeDefined();
    expect(theHosts?.querySelector('button')).toBeNull();
    expect(theHosts?.textContent).toContain(NOT_REMOVABLE_NOTE);
  });

  it('sends one Remove at a time, and says so while it is on its way', async () => {
    const runner = heldRunner();
    const { container } = await render(composer({ projection: waiting, runCommand: runner.run }));
    const remove = removeIn(queuedRows(container)[1]);
    await userEvent.click(remove);
    await expect.poll(() => remove.getAttribute('aria-disabled')).toBe('true');
    expect(container.ownerDocument.activeElement).toBe(remove);
    // Pressed again while it is on its way, it sends nothing (a page's press, as Playwright waits
    // for a button that says it is unavailable).
    remove.click();
    await frames();
    expect(runner.commands).toHaveLength(1);
    // The other message's Remove is its own.
    expect(removeIn(queuedRows(container)[0]).getAttribute('aria-disabled')).toBe('false');
    // Refused, it can be pressed again.
    runner.settle(0, refusal('That message is no longer queued.'));
    await expect.poll(() => remove.getAttribute('aria-disabled')).toBe('false');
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

  it('keeps a draft the app holds across a remount mid-send, and resends it by the same ids', async () => {
    const runner = heldRunner();
    let draft: ComposerDraft = EMPTY_DRAFT;
    const seen = (next: ComposerDraft) => {
      draft = next;
    };
    const app = (shown: boolean) => <HeldDraft runCommand={runner.run} seen={seen} shown={shown} />;
    const { container, rerender } = await render(app(true));
    await userEvent.fill(boxIn(container), 'Fix the flaky search test');
    await userEvent.keyboard('{Enter}');
    await expect.poll(() => runner.commands.length).toBe(1);

    // A tab switch: the view goes while the message is on its way, and the host does not confirm.
    await rerender(app(false));
    expect(container.querySelector('textarea')).toBeNull();
    runner.settle(0, new Error("Sprocket's host did not confirm the message within 60 seconds."));
    await expect.poll(() => draft.unconfirmed?.reason).toContain('within 60 seconds');

    await rerender(app(true));
    const box = boxIn(container);
    expect(box.value).toBe('Fix the flaky search test');
    expect(container.querySelector('[role="alert"]')?.textContent).toContain('within 60 seconds');
    expect(buttonNamed(container, 'Send again')).toBeDefined();
    await userEvent.click(box);
    await userEvent.keyboard('{Enter}');
    await expect.poll(() => runner.commands.length).toBe(2);
    const [first, second] = runner.commands.map(sent);
    expect(second?.commandId).toBe(first?.commandId);
    expect(second?.message.messageId).toBe(first?.message.messageId);

    // Away again while the resend is on its way; the host takes it, and the draft empties.
    await rerender(app(false));
    runner.settle(1);
    await expect.poll(() => draft).toEqual(EMPTY_DRAFT);
    await rerender(app(true));
    expect(boxIn(container).value).toBe('');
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
    // Approve and Decline in sight, as t3's chat draws them; the rest under More.
    expect([...card.querySelectorAll('button')].map((button) => button.textContent)).toEqual([
      'Decline',
      'Approve',
      'More',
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

    await userEvent.click(buttonNamed(card, 'More') as HTMLButtonElement);
    await expect
      .poll(() => menuItems(card).map((item) => item.textContent))
      .toEqual(['Always allow this session', 'Decline and stop']);
    await userEvent.click(menuItems(card)[1] as HTMLElement);
    await expect.poll(() => runner.commands.length).toBe(4);
    expect(runner.commands[3]).toMatchObject({
      type: 'answer-approval',
      input: { requestId: APPROVAL.requestId, decision: 'cancel' },
    });
  });

  it('offers only a refusal for an approval the provider no longer waits on', async () => {
    const runner = recordingRunner();
    const projection = asking([
      runtimeRequestOf(APPROVAL.requestId, 'pending', { type: 'message' }),
    ]);
    const { container } = await render(composer({ projection, runCommand: runner.run }));
    const card = container.querySelector('[data-request-kind="approval"]') as HTMLElement;
    expect(card.textContent).toContain('it can only be declined');
    expect([...card.querySelectorAll('button')].map((button) => button.textContent)).toEqual([
      'Decline',
      'More',
    ]);
    await userEvent.click(buttonNamed(card, 'More') as HTMLButtonElement);
    await expect
      .poll(() => menuItems(card).map((item) => item.textContent))
      .toEqual(['Decline and stop']);
    await userEvent.keyboard('{Escape}');
    await userEvent.click(buttonNamed(card, 'Decline') as HTMLButtonElement);
    await expect
      .poll(() => runner.commands[0])
      .toMatchObject({
        type: 'answer-approval',
        input: { decision: 'decline' },
      });
  });

  it("offers the provider's own answers, with their warnings", async () => {
    const runner = recordingRunner();
    const projection = threadWith(
      [
        {
          ...APPROVAL,
          options: [
            { decision: 'decline', label: 'No' },
            { decision: 'accept', label: 'Yes', warning: 'Pushes the branch now' },
            { decision: 'acceptAlways', label: 'Always', warning: 'Every push from now on' },
          ],
        },
      ],
      { requests: [runtimeRequestOf(APPROVAL.requestId)] },
    );
    const { container } = await render(composer({ projection, runCommand: runner.run }));
    const yes = buttonNamed(container, 'Yes') as HTMLButtonElement;
    const warning = container.querySelector(`[id="${yes.getAttribute('aria-describedby')}"]`);
    expect(warning?.textContent).toBe('Pushes the branch now');
    await userEvent.click(buttonNamed(container, 'More') as HTMLButtonElement);
    await expect
      .poll(() => menuItems(container).map((item) => item.textContent))
      .toEqual(['AlwaysEvery push from now on']);
    await userEvent.click(menuItems(container)[0] as HTMLElement);
    await expect
      .poll(() => runner.commands[0])
      .toMatchObject({
        type: 'answer-approval',
        input: { decision: 'acceptAlways' },
      });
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
    expect(submit.getAttribute('aria-disabled')).toBe('true');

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

  it('keeps a half-filled answer where the app holds it, until its request is gone', async () => {
    const seen = vi.fn<(drafts: QuestionDrafts) => void>();
    const app = (shown: boolean, waiting: boolean) => (
      <HeldAnswers seen={seen} shown={shown} waiting={waiting} />
    );
    const { container, rerender } = await render(app(true, true));
    const radios = () => [...container.querySelectorAll<HTMLInputElement>('input[type="radio"]')];
    const words = () => container.querySelector('input[type="text"]') as HTMLInputElement;
    await userEvent.click(radios()[1] as HTMLInputElement);
    expect(radios().map((radio) => radio.checked)).toEqual([false, true]);
    await rerender(app(false, true));
    await rerender(app(true, true));
    expect(radios().map((radio) => radio.checked)).toEqual([false, true]);

    await userEvent.fill(words(), 'Only the search');
    await rerender(app(false, true));
    await rerender(app(true, true));
    expect(words().value).toBe('Only the search');
    expect(Object.keys(seen.mock.lastCall?.[0] ?? {})).toEqual([QUESTIONS.requestId]);

    // Answered, or gone: nothing is kept of it.
    await rerender(app(true, false));
    expect(seen).toHaveBeenLastCalledWith({});
  });

  it('forgets a half-filled answer only once the thread says its request is gone', async () => {
    const onQuestionDraftsChange = vi.fn();
    const props = {
      runCommand: recordingRunner().run,
      questionDrafts: { 'request-1': {} },
      onQuestionDraftsChange,
    };
    const { rerender } = await render(composer({ ...props, projection: null, status: 'loading' }));
    await rerender(composer({ ...props, projection: threadWith([]), status: 'synchronizing' }));
    await rerender(composer({ ...props, projection: threadWith([]), status: 'reconnecting' }));
    await rerender(composer({ ...props, projection: threadWith([]), status: 'failed' }));
    expect(onQuestionDraftsChange).not.toHaveBeenCalled();
    await rerender(composer({ ...props, projection: threadWith([]), status: 'live' }));
    expect(onQuestionDraftsChange).toHaveBeenCalledOnce();
  });

  it('draws a recommended option as a badge, and sends its label whole', async () => {
    const runner = recordingRunner();
    const question = {
      id: 'scope',
      header: 'Scope',
      question: 'Which packages?',
      options: [
        { label: 'Both (Recommended)', description: 'Fix the helper too' },
        { label: '(Recommended)', description: 'A label of nothing else is left alone' },
      ],
    };
    const projection = threadWith([{ ...QUESTIONS, questions: [question] }], {
      requests: [runtimeRequestOf(QUESTIONS.requestId)],
    });
    const { container } = await render(composer({ projection, runCommand: runner.run }));
    const form = container.querySelector('[data-request-kind="questions"]') as HTMLFormElement;
    expect(
      [...form.querySelectorAll('.cui-composer-choice-label')].map((label) => label.textContent),
    ).toEqual(['Both Recommended', '(Recommended)']);
    // The row is the target, not only its mark.
    await userEvent.click(form.querySelector('.cui-composer-choice .cui-muted') as HTMLElement);
    await userEvent.click(buttonNamed(form, 'Send the answer') as HTMLButtonElement);
    await expect
      .poll(() => runner.commands[0])
      .toMatchObject({ input: { answers: { scope: 'Both (Recommended)' } } });
  });

  it('keeps the button and the message box in view under many questions', async () => {
    const questions = Array.from({ length: 8 }, (_, index) => ({
      id: `question-${index}`,
      header: `Question ${index}`,
      question: 'Which packages?',
      options: [
        { label: 'One', description: 'Only this one' },
        { label: 'All', description: 'Every one' },
      ],
    }));
    const projection = threadWith([{ ...QUESTIONS, questions }], {
      requests: [runtimeRequestOf(QUESTIONS.requestId)],
    });
    const { container } = await render(composer({ projection, runCommand: recordingRunner().run }));
    const list = container.querySelector('.cui-composer-questions') as HTMLElement;
    expect(list.scrollHeight).toBeGreaterThan(list.clientHeight);
    expect(list.clientHeight).toBeLessThanOrEqual(window.innerHeight / 2);
  });

  it('answers questions the provider no longer waits on in place, a recovered one included', async () => {
    for (const projection of [
      // Asked asynchronously: the provider takes the answer as a message (Codex's questions).
      threadWith([{ ...QUESTIONS, responseMode: 'message' }]),
      // Still pending when the host restarted: recovery says the answer goes as a message.
      threadWith([QUESTIONS], {
        requests: [runtimeRequestOf(QUESTIONS.requestId, 'pending', { type: 'message' })],
      }),
    ]) {
      const runner = recordingRunner();
      const { container } = await render(composer({ projection, runCommand: runner.run }));
      const form = container.querySelector('[data-request-kind="questions"]') as HTMLFormElement;
      expect(form.textContent).toContain('it goes to the agent as your next message');
      const radios = [...form.querySelectorAll<HTMLInputElement>('input[type="radio"]')];
      await userEvent.click(radios[0] as HTMLInputElement);
      await userEvent.click(buttonNamed(form, 'Send the answer') as HTMLButtonElement);
      await expect
        .poll(() => runner.commands[0])
        .toMatchObject({
          type: 'answer-questions',
          input: { requestId: QUESTIONS.requestId, answers: { scope: 'Only catalog-portal' } },
        });
    }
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

  it('is a labelled box that says which keys send to a screen reader, and draws nothing of it', async () => {
    const runner = recordingRunner();
    const { container } = await render(composer({ runCommand: runner.run }));
    const box = boxIn(container);
    expect(box.getAttribute('aria-label')).toBe('Message');
    const hint = container.querySelector<HTMLElement>(
      `[id="${box.getAttribute('aria-describedby')}"]`,
    );
    expect(hint?.textContent).toBe(KEYS_HINT);
    expect(KEYS_HINT).toBe('Enter sends, Shift+Enter starts a new line.');
    // Read, never drawn: clipped to nothing.
    const drawn = hint?.getBoundingClientRect();
    expect((drawn?.width ?? 0) <= 1 && (drawn?.height ?? 0) <= 1).toBe(true);
    expect(getComputedStyle(hint as HTMLElement).clipPath).toBe('inset(50%)');
    // The box promises nothing it does not offer: no menus handed in, none named.
    expect(box.placeholder).toBe('Ask anything');
  });

  it("draws the app's own controls in the box's bottom row, before Send and Stop", async () => {
    const runner = recordingRunner();
    const picker = (
      <button className="sprocket-model" type="button">
        Sonnet 4.6
      </button>
    );
    const idle = await render(
      composer({ runCommand: runner.run, controls: picker, allowAttachments: true }),
    );
    expect(rowButtons(idle.container)).toEqual(['Attach', 'Sonnet 4.6', 'Send']);
    const slot = idle.container.querySelector('.cui-composer-card .cui-composer-controls');
    expect(slot?.contains(idle.container.querySelector('.sprocket-model'))).toBe(true);

    const running = threadWith([userMessage('first', 1, 'Fix it')], { runs: [runOf('running')] });
    const busy = await render(
      composer({ projection: running, runCommand: runner.run, controls: picker }),
    );
    expect(rowButtons(busy.container)).toEqual(['Sonnet 4.6', 'Stop']);
    // Without controls, the row holds none of their place.
    const plain = await render(composer({ runCommand: runner.run }));
    expect(plain.container.querySelector('.cui-composer-controls')).toBeNull();
    expect(rowButtons(plain.container)).toEqual(['Send']);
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

/**
 * What the eye sees of an element's fill, as `rgb(…)`: its colour laid over each fill behind it,
 * up to the first opaque one. The card's own fill is a faint tint of the page, so its colour
 * alone reads as neither light nor dark.
 */
function seenFill(element: HTMLElement): string {
  const layers: Array<[number, number, number, number]> = [];
  for (let node: HTMLElement | null = element; node !== null; node = node.parentElement) {
    const [r = 0, g = 0, b = 0, a = 1] = (
      getComputedStyle(node).backgroundColor.match(/[\d.]+/g) ?? []
    ).map(Number);
    if (a === 0) continue;
    layers.push([r, g, b, a]);
    if (a >= 1) break;
  }
  let seen: [number, number, number] = [255, 255, 255];
  for (const [r, g, b, a] of layers.reverse()) {
    seen = [r * a + seen[0] * (1 - a), g * a + seen[1] * (1 - a), b * a + seen[2] * (1 - a)];
  }
  return `rgb(${seen.map(Math.round).join(', ')})`;
}

async function drawnIn(appearance: Appearance) {
  const runner = recordingRunner();
  const { container } = await render(composer({ runCommand: runner.run }), { appearance });
  await frames();
  const box = boxIn(container);
  return {
    text: getComputedStyle(box).color,
    background: seenFill(container.querySelector('.cui-composer-card') as HTMLElement),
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

describe('under the timeline', () => {
  it("is a little wider than the timeline's items, both centred, and as wide in a narrow pane", async () => {
    const answer = assistantMessage(
      'assistant-1',
      1,
      `An answer. ${'A long line of text. '.repeat(40)}`,
    );
    const stacked = (
      <>
        <ConversationTimeline projection={projectionOf([answer])} />
        <ConversationComposer
          projection={threadWith([])}
          runCommand={recordingRunner().run}
          threadId={FIXTURE_THREAD}
        />
      </>
    );
    const measure = async () => {
      const { container } = await render(stacked);
      await expect.poll(() => container.querySelector('.cui-item')).not.toBeNull();
      await frames();
      const item = (container.querySelector('.cui-item') as HTMLElement).getBoundingClientRect();
      const card = (
        container.querySelector('.cui-composer-card') as HTMLElement
      ).getBoundingClientRect();
      return { item, card };
    };
    try {
      await page.viewport(1400, 900);
      const wide = await measure();
      // Twice `--space-8` wider: the box stands 48 pixels past the items on either side, at the apps' scaling.
      expect(Math.round(wide.card.width - wide.item.width)).toBe(96);
      expect(Math.round(wide.item.left + wide.item.width / 2)).toBe(
        Math.round(wide.card.left + wide.card.width / 2),
      );
      // Narrower than both caps, both fill the pane less its gutter.
      await page.viewport(600, 900);
      const narrow = await measure();
      expect(Math.round(narrow.item.width)).toBe(Math.round(narrow.card.width));
    } finally {
      await page.viewport(414, 896);
    }
  });
});
