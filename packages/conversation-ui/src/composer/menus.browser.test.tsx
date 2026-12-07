/**
 * The composer's `/`, `$` and `@` menus in a real page (CON-262), as t3's chat had them: each opens
 * on its word, lists what the session offers, moves with ↑ and ↓, picks with Enter, Tab or a click
 * and closes with Escape until the word changes; `$5` and `/usr/bin` open none; a pick writes its
 * text and draws a chip behind it; `/model` opens the picker in the box's row; `/clear` arms a
 * fresh context, which the next message carries; a sent message draws its skills and files as
 * chips.
 */
import { useContext, useEffect, useState } from 'react';
import { describe, expect, it } from 'vite-plus/test';
import { userEvent } from 'vite-plus/test/browser';

import { ConversationViewContext } from '../context.ts';
import { TurnItemView } from '../items/TurnItemView.tsx';
import { NO_IMAGES } from '../markdown/imagePolicy.ts';
import {
  queuedMessage,
  recordingRunner,
  runOf,
  runningThread,
  threadWith,
} from '../testing/composer.ts';
import { FIXTURE_THREAD, userMessage } from '../testing/items.ts';
import { frames, render } from '../testing/render.tsx';
import {
  ConversationComposer,
  FRESH_SESSION_TITLE,
  KEEP_SESSION_WORDS,
} from './ConversationComposer.tsx';
import type { ConversationComposerProps } from './ConversationComposer.tsx';
import { ComposerModelPickerContext } from './menus.tsx';
import type { ComposerMenusSource } from './menus.tsx';

const skills = [
  {
    name: 'ui',
    description: 'Design the interface',
    path: '/Users/sprocket/.claude/skills/ui/SKILL.md',
    scope: 'user',
    enabled: true,
  },
  {
    name: 'release-notes',
    shortDescription: 'Write release notes',
    path: '/workspace/catalog-portal/.claude/skills/release-notes/SKILL.md',
    scope: 'project',
    enabled: true,
  },
];

const searches: string[] = [];
const source = (overrides: Partial<ComposerMenusSource> = {}): ComposerMenusSource => ({
  provider: 'claudeAgent',
  catalog: {
    slashCommands: [
      { name: 'review', description: 'Review the changes' },
      { name: 'clear', description: 'Clear the conversation' },
    ],
    skills,
    scanning: false,
  },
  searchPaths: async (query) => {
    searches.push(query);
    return [
      { path: 'src/main.ts', kind: 'file' as const },
      { path: 'docs', kind: 'directory' as const },
    ].filter((entry) => entry.path.includes(query));
  },
  freshContext: true,
  ...overrides,
});

/** A thread the person has written in: `/clear` is offered once there is something to clear. */
const spoken = {
  ...threadWith([]),
  messages: [queuedMessage('run-earlier', 1, 'Earlier').message],
};

const composer = (
  props: Partial<ConversationComposerProps> & Pick<ConversationComposerProps, 'runCommand'>,
) => (
  <ConversationComposer menus={source()} projection={spoken} threadId={FIXTURE_THREAD} {...props} />
);

const boxIn = (container: HTMLElement) =>
  container.querySelector('textarea') as HTMLTextAreaElement;
const rows = (container: HTMLElement) =>
  [...container.querySelectorAll('[role="option"] .cui-menu-label')].map((row) => row.textContent);
const highlighted = (container: HTMLElement) =>
  container.querySelector('[role="option"][aria-selected="true"] .cui-menu-label')?.textContent;
const menuWords = (container: HTMLElement) =>
  container.querySelector('.cui-menu-empty')?.textContent ?? null;

describe('the placeholder', () => {
  it("names the menus in t3's words, only those that open, and keeps the queue's meaning", async () => {
    const runCommand = recordingRunner().run;
    const { container, rerender } = await render(composer({ runCommand }));
    expect(boxIn(container).placeholder).toBe('Ask anything. @ files, $ skills, / commands');
    // With no file search, `@` opens nothing, so it is not named.
    await rerender(composer({ menus: source({ searchPaths: undefined }), runCommand }));
    expect(boxIn(container).placeholder).toBe('Ask anything. $ skills, / commands');
    // While a turn runs, a message waits for it, and the box says so first.
    await rerender(
      composer({ projection: threadWith([], { runs: [runOf('running')] }), runCommand }),
    );
    expect(boxIn(container).placeholder).toBe(
      'Queue a message for after this turn. @ files, $ skills, / commands',
    );
    // No menus handed in (an ended session's, the website's demo): none named.
    await rerender(composer({ menus: undefined, runCommand }));
    expect(boxIn(container).placeholder).toBe('Ask anything');
  });
});

describe('the modifier and Enter while a menu is open', () => {
  it('picks rather than send the half-typed word, and sends a word nothing matches', async () => {
    const runner = recordingRunner();
    const { container } = await render(
      composer({ projection: runningThread([]), runCommand: runner.run }),
    );
    const box = boxIn(container);
    await userEvent.type(box, '/rev');
    await expect.poll(() => highlighted(container)).toBe('/review');
    await userEvent.keyboard('{Control>}{Enter}{/Control}');
    expect(box.value).toBe('/review ');
    await userEvent.fill(box, '');
    expect(runner.commands).toEqual([]);
    await userEvent.type(box, 'Print $HOME');
    await expect.poll(() => menuWords(container)).not.toBeNull();
    await userEvent.keyboard('{Control>}{Enter}{/Control}');
    await expect.poll(() => runner.commands.length).toBe(1);
    const [command] = runner.commands;
    if (command?.type !== 'send-message') throw new Error(`Not a message: ${command?.type}`);
    expect(command.input.message.text).toBe('Print $HOME');
    expect(command.input.dispatchMode).toBe('steer');
  });
});

describe('the / menu', () => {
  it("lists t3's own commands and the harness's, narrows as the person types, and picks with Enter", async () => {
    const runner = recordingRunner();
    const { container } = await render(composer({ runCommand: runner.run }));
    const box = boxIn(container);
    await userEvent.type(box, '/');
    await expect
      .poll(() => rows(container))
      .toEqual(['/model', '/clear', '/review', '/skill:ui', '/skill:release-notes']);
    expect(container.querySelector('[role="listbox"]')?.getAttribute('aria-label')).toBe(
      'Commands',
    );
    // The first row is the one Enter picks; the text box names it for a screen reader.
    expect(highlighted(container)).toBe('/model');
    expect(box.getAttribute('aria-activedescendant')).toBe(
      container.querySelector('[role="option"][aria-selected="true"]')?.id,
    );
    await userEvent.keyboard('{ArrowDown}');
    expect(highlighted(container)).toBe('/clear');
    await userEvent.keyboard('{ArrowUp}{ArrowUp}');
    expect(highlighted(container)).toBe('/skill:release-notes');
    await userEvent.type(box, 'rev');
    await expect.poll(() => rows(container)).toEqual(['/review']);
    await userEvent.keyboard('{Enter}');
    await expect.poll(() => box.value).toBe('/review ');
    // The pick is no message: nothing was sent, and the menu closed.
    expect(runner.commands).toEqual([]);
    expect(container.querySelector('[role="listbox"]')).toBeNull();
  });

  it('lists skills alone past the start of a message, and none of the harness’s commands', async () => {
    const { container } = await render(composer({ runCommand: recordingRunner().run }));
    await userEvent.type(boxIn(container), 'Then /');
    await expect
      .poll(() => rows(container))
      .toEqual(['/model', '/skill:ui', '/skill:release-notes']);
  });

  it('closes with Escape until another word is typed, and opens for no path', async () => {
    const { container } = await render(composer({ runCommand: recordingRunner().run }));
    const box = boxIn(container);
    await userEvent.type(box, '/re');
    await expect.poll(() => rows(container)[0]).toBe('/review');
    await userEvent.keyboard('{Escape}');
    expect(container.querySelector('.cui-composer-menu')).toBeNull();
    // The same word stays closed as it grows (t3 knows a word by where it starts)…
    await userEvent.type(box, 'v');
    await frames();
    expect(container.querySelector('.cui-composer-menu')).toBeNull();
    // …and a new word opens its own menu.
    await userEvent.type(box, ' $');
    await expect.poll(() => rows(container)).toEqual(['ui', 'release-notes']);
    await userEvent.fill(box, '');
    await userEvent.type(box, 'see /usr/bin');
    await frames();
    expect(container.querySelector('.cui-composer-menu')).toBeNull();
  });

  it("says t3's words while the folder is scanned, and with nothing to list", async () => {
    const runCommand = recordingRunner().run;
    const scanning = source({
      catalog: { slashCommands: [], skills: [], scanning: true },
    });
    const { container, rerender } = await render(composer({ menus: scanning, runCommand }));
    await userEvent.type(boxIn(container), '$');
    await expect.poll(() => menuWords(container)).toBe('Searching workspace skills...');
    await rerender(
      composer({
        menus: source({ catalog: { slashCommands: [], skills: [], scanning: false } }),
        runCommand,
      }),
    );
    await expect
      .poll(() => menuWords(container))
      .toBe('No skills found. Try / to browse provider commands.');
  });
});

describe('the $ menu', () => {
  it('lists the skills, picks the first with Tab, and draws a chip behind what it wrote', async () => {
    const { container } = await render(composer({ runCommand: recordingRunner().run }));
    const box = boxIn(container);
    await userEvent.type(box, 'Use $');
    await expect.poll(() => rows(container)).toEqual(['ui', 'release-notes']);
    expect(
      [...container.querySelectorAll('.cui-menu-badge')].map((badge) => badge.textContent),
    ).toEqual(['Personal Skill', 'Project Skill']);
    await userEvent.keyboard('{Tab}');
    await expect.poll(() => box.value).toBe('Use $ui ');
    await expect
      .poll(() => container.querySelector('.cui-chip-mark[data-chip="skill"]')?.textContent)
      .toBe('$ui');
  });

  it.each(['$5', '$10k', '€9.99'])('opens no menu for money: %s', async (money) => {
    const { container } = await render(composer({ runCommand: recordingRunner().run }));
    await userEvent.type(boxIn(container), `It costs ${money}`);
    await frames();
    expect(container.querySelector('.cui-composer-menu')).toBeNull();
  });
});

describe('the @ menu', () => {
  it('searches the folder as the word changes, lists files and folders, and a click writes a link', async () => {
    const { container } = await render(composer({ runCommand: recordingRunner().run }));
    const box = boxIn(container);
    await userEvent.type(box, 'See @');
    await expect.poll(() => rows(container)).toEqual(['main.ts', 'docs']);
    expect(searches.at(-1)).toBe('');
    await userEvent.type(box, 'main');
    await expect.poll(() => rows(container)).toEqual(['main.ts']);
    expect(searches.at(-1)).toBe('main');
    const row = container.querySelector('[role="option"]') as HTMLElement;
    await userEvent.click(row);
    await expect.poll(() => box.value).toBe('See [main.ts](src/main.ts) ');
    await expect
      .poll(() => container.querySelector('.cui-chip-mark[data-chip="file"]')?.textContent)
      .toBe('[main.ts](src/main.ts)');
    // The keyboard stays in the box, after what was written.
    expect(box.ownerDocument.activeElement).toBe(box);
    expect(box.selectionStart).toBe(box.value.length);
  });

  it("says t3's words when nothing matches", async () => {
    const { container } = await render(composer({ runCommand: recordingRunner().run }));
    await userEvent.type(boxIn(container), '@zzzz');
    await expect.poll(() => menuWords(container)).toBe('No matching files or folders.');
  });
});

/** A control in the box's row that `/model` opens, as `ModelPicker` registers. */
function FakePicker() {
  const opener = useContext(ComposerModelPickerContext);
  const [opened, setOpened] = useState(false);
  useEffect(() => opener?.register(() => setOpened(true)), [opener]);
  return <span data-picker={opened ? 'open' : 'closed'}>Model</span>;
}

describe("t3's own commands", () => {
  it('/model removes its word and opens the model picker in the box’s row', async () => {
    const { container } = await render(
      composer({ controls: <FakePicker />, runCommand: recordingRunner().run }),
    );
    const box = boxIn(container);
    await userEvent.type(box, '/mod');
    await expect.poll(() => rows(container)).toEqual(['/model']);
    await userEvent.keyboard('{Enter}');
    await expect
      .poll(() => container.querySelector('[data-picker]')?.getAttribute('data-picker'))
      .toBe('open');
    expect(box.value).toBe('');
  });

  it('/clear arms a fresh context the next message carries, with an undo', async () => {
    const runner = recordingRunner();
    const { container } = await render(composer({ runCommand: runner.run }));
    const box = boxIn(container);
    await userEvent.type(box, '/cle');
    await expect.poll(() => rows(container)).toEqual(['/clear']);
    await userEvent.keyboard('{Enter}');
    await expect.poll(() => container.textContent).toContain(FRESH_SESSION_TITLE);
    expect(box.value).toBe('');
    // Undone, the next message goes on in the current context.
    await userEvent.click(
      [...container.querySelectorAll('button')].find(
        (button) => button.textContent === KEEP_SESSION_WORDS,
      ) as HTMLElement,
    );
    expect(container.textContent).not.toContain(FRESH_SESSION_TITLE);
    // `/clear` typed alone arms it too, and sends nothing.
    await userEvent.fill(box, '/clear');
    await userEvent.keyboard('{Escape}{Enter}');
    await expect.poll(() => container.textContent).toContain(FRESH_SESSION_TITLE);
    expect(runner.commands).toEqual([]);
    await userEvent.fill(box, 'Start over');
    await userEvent.keyboard('{Enter}');
    await expect.poll(() => runner.commands.length).toBe(1);
    const command = runner.commands[0];
    expect(command?.type === 'send-message' ? command.input.freshContext : undefined).toBe(true);
    // Spent once the host took it.
    await expect.poll(() => container.textContent).not.toContain(FRESH_SESSION_TITLE);
  });

  it('offers /clear only once the thread has messages and the host starts fresh contexts', async () => {
    const runCommand = recordingRunner().run;
    const { container, rerender } = await render(
      composer({ projection: threadWith([]), runCommand }),
    );
    const box = boxIn(container);
    await userEvent.type(box, '/');
    const ids = () =>
      [...container.querySelectorAll('[data-composer-item-id]')].map((row) =>
        row.getAttribute('data-composer-item-id'),
      );
    await expect.poll(() => ids()).toContain('provider-slash-command:claudeAgent:clear');
    // The harness's own `/clear` shows where t3's is not offered.
    expect(ids()).not.toContain('slash:clear');
    await rerender(composer({ menus: source({ freshContext: false }), runCommand }));
    expect(container.querySelectorAll('[data-composer-item-id="slash:clear"]').length).toBe(0);
  });
});

describe('a sent message', () => {
  it('draws its skills and the files it links as chips, the text unchanged', async () => {
    const { container } = await render(
      <ConversationViewContext.Provider value={{ imagePolicy: NO_IMAGES, skills }}>
        <TurnItemView
          item={userMessage('chips', 1, 'Use $ui on [main.ts](src/main.ts) and $HOME')}
        />
      </ConversationViewContext.Provider>,
    );
    await expect
      .poll(() =>
        [...container.querySelectorAll('.cui-chip')].map((chip) => [
          chip.getAttribute('data-chip'),
          chip.textContent,
        ]),
      )
      .toEqual([
        ['skill', 'ui'],
        ['file', 'main.ts'],
      ]);
    expect(container.querySelector('.cui-chip[data-chip="file"]')?.getAttribute('title')).toBe(
      'src/main.ts',
    );
    // A `$word` no listed skill names stays text, and no file chip is a link.
    expect(container.textContent).toContain('$HOME');
    expect(container.querySelector('a')).toBeNull();
  });
});
