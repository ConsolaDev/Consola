/**
 * `/side` and `/btw` (CON-262), as t3's chat had them, in a real page: the `/` menu lists both at a
 * message's start, with t3's words or the reason side chats are not available; sending `/side`
 * with a question starts a side chat with it (before a question waiting in the thread), never a
 * message to the thread, clears the box and gives it back if the start fails; where side chats say
 * why not, the draft stays and the reason is said. The side chats' view lists each as a tab.
 */
import type { ThreadId } from '@consola/conversation';
import { useState } from 'react';
import { describe, expect, it } from 'vite-plus/test';
import { userEvent } from 'vite-plus/test/browser';

import { ConversationComposer, SIDE_CHAT_NOT_STARTED } from '../composer/ConversationComposer.tsx';
import type { ComposerMenusSource, ComposerSideChatMessage } from '../composer/menus.tsx';
import {
  QUESTIONS,
  queuedMessage,
  recordingRunner,
  runtimeRequestOf,
  threadWith,
} from '../testing/composer.ts';
import { FIXTURE_THREAD } from '../testing/items.ts';
import { render } from '../testing/render.tsx';
import { NO_SIDE_CHATS_WORDS, SideChatView } from './SideChatView.tsx';
import type { SideChatTab } from './SideChatView.tsx';

/** A side chat start the test answers, recording what each start was handed. */
const sideChats = (
  answer: () => Promise<
    { started: true } | { started: false; reason: string | null }
  > = async () => ({ started: true }),
  disabledReason: string | null = null,
) => {
  const starts: Array<ComposerSideChatMessage | undefined> = [];
  return {
    starts,
    sideChat: {
      disabledReason,
      start: (message: ComposerSideChatMessage | undefined) => {
        starts.push(message);
        return answer();
      },
    },
  };
};

const source = (sideChat: ComposerMenusSource['sideChat']): ComposerMenusSource => ({
  provider: 'claudeAgent',
  catalog: { slashCommands: [], skills: [], scanning: false },
  freshContext: true,
  sideChat,
});

const spoken = {
  ...threadWith([]),
  messages: [queuedMessage('run-earlier', 1, 'Earlier').message],
};

const boxIn = (container: HTMLElement) =>
  container.querySelector('textarea') as HTMLTextAreaElement;
const rows = (container: HTMLElement) =>
  [...container.querySelectorAll('[role="option"]')].map((row) => [
    row.querySelector('.cui-menu-label')?.textContent,
    row.querySelector('.cui-menu-description')?.textContent,
  ]);
const alerts = (container: HTMLElement) =>
  [...container.querySelectorAll('.cui-composer-error')].map((alert) => alert.textContent);

describe('/side and /btw', () => {
  it('are listed at a message’s start with t3’s words, and nowhere else', async () => {
    const { sideChat } = sideChats();
    const { container } = await render(
      <ConversationComposer
        menus={source(sideChat)}
        projection={spoken}
        runCommand={recordingRunner().run}
        threadId={FIXTURE_THREAD}
      />,
    );
    const box = boxIn(container);
    await userEvent.type(box, '/');
    await expect
      .poll(() => rows(container))
      .toEqual([
        ['/model', 'Switch response model for this thread'],
        ['/side', 'Ask a side question in a new side chat'],
        ['/btw', 'Same as /side'],
        ['/clear', 'Start a fresh session; earlier messages stay visible'],
      ]);
    // t3's ranking: the name first, then a description that holds the query (`/btw`'s).
    await userEvent.type(box, 'sid');
    await expect.poll(() => rows(container).map(([label]) => label)).toEqual(['/side', '/btw']);
    await userEvent.keyboard('{Enter}');
    await expect.poll(() => box.value).toBe('/side ');

    // Past a message's start, `/` lists neither (nor `/clear`), as t3's does.
    await userEvent.clear(box);
    await userEvent.type(box, 'Then /');
    await expect.poll(() => rows(container).map(([label]) => label)).toEqual(['/model']);
  });

  it('say why where side chats are not available, and a pick of one does nothing', async () => {
    const { sideChat } = sideChats(undefined, 'Side chats start after the first message.');
    const { container } = await render(
      <ConversationComposer
        menus={source(sideChat)}
        projection={spoken}
        runCommand={recordingRunner().run}
        threadId={FIXTURE_THREAD}
      />,
    );
    const box = boxIn(container);
    await userEvent.type(box, '/bt');
    await expect
      .poll(() => rows(container))
      .toEqual([['/btw', 'Side chats start after the first message.']]);
    await userEvent.keyboard('{Enter}');
    expect(box.value).toBe('/bt');
  });

  it('starts a side chat with the text after /side, never a message to the thread, and clears the box', async () => {
    const runner = recordingRunner();
    const { sideChat, starts } = sideChats();
    const { container } = await render(
      <ConversationComposer
        menus={source(sideChat)}
        projection={spoken}
        runCommand={runner.run}
        threadId={FIXTURE_THREAD}
      />,
    );
    const box = boxIn(container);
    await userEvent.type(box, '/btw Which file holds the parser?');
    await userEvent.keyboard('{Escape}{Enter}');
    await expect.poll(() => starts.length).toBe(1);
    expect(starts[0]).toEqual({
      text: 'Which file holds the parser?',
      attachments: [],
      titleSeed: 'Which file holds the parser?',
    });
    expect(runner.commands).toEqual([]);
    await expect.poll(() => box.value).toBe('');

    // A bare `/side` starts an empty side chat, as t3's does.
    await userEvent.type(box, '/side');
    await userEvent.keyboard('{Escape}{Enter}');
    await expect.poll(() => starts.length).toBe(2);
    expect(starts[1]).toBeUndefined();
    expect(runner.commands).toEqual([]);
  });

  it('beats a question the thread waits on: the text goes to the side chat, not to the thread', async () => {
    const runner = recordingRunner();
    const { sideChat, starts } = sideChats();
    const waiting = threadWith([QUESTIONS], { requests: [runtimeRequestOf(QUESTIONS.requestId)] });
    const { container } = await render(
      <ConversationComposer
        menus={source(sideChat)}
        projection={waiting}
        runCommand={runner.run}
        threadId={FIXTURE_THREAD}
      />,
    );
    const box = boxIn(container);
    await userEvent.type(box, '/side Is the old parser still used?');
    await userEvent.keyboard('{Escape}{Enter}');
    await expect.poll(() => starts.length).toBe(1);
    expect(runner.commands).toEqual([]);
  });

  it('gives the draft back with the reason when the start fails, and keeps it where side chats say why not', async () => {
    const { sideChat } = sideChats(async () => ({
      started: false,
      reason: 'Could not start a side chat.',
    }));
    const { container, rerender } = await render(
      <ConversationComposer
        menus={source(sideChat)}
        projection={spoken}
        runCommand={recordingRunner().run}
        threadId={FIXTURE_THREAD}
      />,
    );
    const box = boxIn(container);
    await userEvent.type(box, '/side Which file holds the parser?');
    await userEvent.keyboard('{Escape}{Enter}');
    await expect.poll(() => box.value).toBe('/side Which file holds the parser?');
    expect(alerts(container)).toEqual([`${SIDE_CHAT_NOT_STARTED}. Could not start a side chat.`]);
    // Typing again lets the reason go.
    await userEvent.type(box, ' ');
    expect(alerts(container)).toEqual([]);

    const unavailable = sideChats(
      undefined,
      'Side chats are not ready yet. Try again in a moment.',
    );
    await rerender(
      <ConversationComposer
        menus={source(unavailable.sideChat)}
        projection={spoken}
        runCommand={recordingRunner().run}
        threadId={FIXTURE_THREAD}
      />,
    );
    await userEvent.keyboard('{Escape}{Enter}');
    await expect
      .poll(() => alerts(container))
      .toEqual([`${SIDE_CHAT_NOT_STARTED}. Side chats are not ready yet. Try again in a moment.`]);
    expect(unavailable.starts).toEqual([]);
    expect(boxIn(container).value).toBe('/side Which file holds the parser? ');
  });
});

const tabs: readonly SideChatTab[] = [
  { threadId: 'side-1' as ThreadId, title: 'Side chat' },
  { threadId: 'side-2' as ThreadId, title: 'Side chat' },
  { threadId: 'side-3' as ThreadId, title: 'Parser questions' },
];

function Chats({ initial }: { readonly initial: ThreadId | null }) {
  const [selected, setSelected] = useState<ThreadId | null>(initial);
  return (
    <SideChatView
      composer={
        selected === null
          ? null
          : {
              threadId: selected,
              projection: threadWith([]),
              runCommand: recordingRunner().run,
              'aria-label': `Message ${selected}`,
            }
      }
      onSelect={setSelected}
      selected={selected}
      sideChats={tabs}
      timeline={selected === null ? null : { projection: threadWith([]) }}
    />
  );
}

describe('the side chats’ view', () => {
  it('says how to start one where the session has none', async () => {
    const { container } = await render(
      <SideChatView
        composer={null}
        onSelect={() => {}}
        selected={null}
        sideChats={[]}
        timeline={null}
      />,
    );
    expect(container.textContent).toContain(NO_SIDE_CHATS_WORDS);
  });

  it('names each side chat in a tab, numbers those that share a title, and moves with the arrows', async () => {
    const { container } = await render(<Chats initial={'side-1' as ThreadId} />);
    const tabNames = () =>
      [...container.querySelectorAll('[role="tab"]')].map((tab) => [
        tab.textContent,
        tab.getAttribute('aria-selected'),
      ]);
    expect(tabNames()).toEqual([
      ['Side chat 1', 'true'],
      ['Side chat 2', 'false'],
      ['Parser questions', 'false'],
    ]);
    expect(container.querySelector('textarea')?.getAttribute('aria-label')).toBe('Message side-1');
    // The view takes no keyboard by itself.
    expect(document.activeElement?.closest('[role="tablist"]')).toBeNull();

    (container.querySelector('[role="tab"]') as HTMLButtonElement).focus();
    await userEvent.keyboard('{ArrowLeft}');
    await expect.poll(() => tabNames()[2]?.[1]).toBe('true');
    expect(document.activeElement?.textContent).toBe('Parser questions');
    expect(container.querySelector('textarea')?.getAttribute('aria-label')).toBe('Message side-3');
    await userEvent.keyboard('{Home}');
    await expect.poll(() => tabNames()[0]?.[1]).toBe('true');
    await userEvent.click(container.querySelectorAll('[role="tab"]')[1] as HTMLElement);
    await expect.poll(() => tabNames()[1]?.[1]).toBe('true');
  });
});
