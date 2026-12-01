/**
 * The model picker in a real page: the chip names the model and its thinking level; the panel
 * opens above it with the search box holding the keyboard, lists only the providers given (the
 * thread's own), filters as the person searches, moves with Up and Down and picks with Enter, and
 * picks with ⌘1 to ⌘9 without the chord reaching the page; thinking levels show only for a model
 * that offers them, and a level picked changes the selection; the speed and Ultracode show in the
 * foot only for a model that offers them, a press sets them on the selection with the panel left
 * open, the chip says them, and the next message carries them; the access mode is said, or the
 * permissions switcher where the app can change it, of the modes the thread's provider offers; a
 * star calls back with the favourites; Escape gives the keyboard back to the chip, or to the
 * composer's box, the caret where it was, when `/model` opened the panel; and both appearances
 * read. An agent run's label is said, not offered.
 */
import type { ModelSelection, RuntimeMode } from '@consola/conversation';
import { useState } from 'react';
import { afterAll, beforeAll, describe, expect, it } from 'vite-plus/test';
import { page, userEvent } from 'vite-plus/test/browser';

import { ConversationComposer } from '../composer/ConversationComposer.tsx';
import { queuedMessage, recordingRunner, threadWith } from '../testing/composer.ts';
import { FIXTURE_THREAD } from '../testing/items.ts';
import { CLAUDE, CODEX, HAIKU, OPUS, OPUS_HIGH, SONNET } from '../testing/models.ts';
import { frames, render } from '../testing/render.tsx';
import type { Appearance } from '../testing/render.tsx';
import { ModelLabel } from './ModelLabel.tsx';
import {
  ModelPicker,
  NO_FAVOURITES_WORDS,
  NO_MATCH_WORDS,
  THINKING_LEVEL_HEADING,
} from './ModelPicker.tsx';
import type { ModelPickerProps } from './ModelPicker.tsx';
import type { ModelFavourite } from './models.ts';

/** What the picker told the app, in order. */
interface Told {
  readonly selections: ModelSelection[];
  readonly favourites: Array<readonly ModelFavourite[]>;
  readonly modes: RuntimeMode[];
}

/** The picker as an app holds it: the selection and favourites in state, every call recorded. */
function Held({
  told,
  first = OPUS_HIGH,
  ...props
}: Partial<ModelPickerProps> & { readonly told: Told; readonly first?: ModelSelection }) {
  const [selection, setSelection] = useState(first);
  const [favourites, setFavourites] = useState<readonly ModelFavourite[]>([]);
  return (
    <div
      className="consola-conversation"
      style={{ justifyContent: 'flex-end', alignItems: 'flex-start' }}
    >
      <ModelPicker
        favourites={favourites}
        onFavouritesChange={(next) => {
          told.favourites.push(next);
          setFavourites(next);
        }}
        onSelectionChange={(next) => {
          told.selections.push(next);
          setSelection(next);
        }}
        providers={[CLAUDE]}
        runtimeMode="approval-required"
        selection={selection}
        {...props}
      />
    </div>
  );
}

const newTold = (): Told => ({ selections: [], favourites: [], modes: [] });

/** A desktop's width, so the panel (about 540 pixels) fits beside the page's edges. */
beforeAll(async () => {
  await page.viewport(1100, 800);
});

/** Vitest's own, for the files after this one. */
afterAll(async () => {
  await page.viewport(414, 896);
});

const trigger = (container: HTMLElement) =>
  container.querySelector<HTMLButtonElement>('.cui-model-trigger') as HTMLButtonElement;
const panel = () => document.querySelector<HTMLElement>('.cui-model-popover');
const rowNames = () =>
  [...document.querySelectorAll('.cui-model-row-name')].map(
    (name) => name.firstChild?.textContent ?? '',
  );
const searchBox = () => document.querySelector<HTMLInputElement>('.cui-model-search-input');
const levels = () => [...document.querySelectorAll<HTMLElement>('.cui-model-level')];

async function opened(props: Partial<ModelPickerProps> & { first?: ModelSelection } = {}) {
  const told = newTold();
  const { container } = await render(<Held told={told} {...props} />);
  await userEvent.click(trigger(container));
  await expect.poll(() => panel()).not.toBeNull();
  return { told, container };
}

describe('the chip', () => {
  it('names the model, its thinking level and its provider', async () => {
    const { container } = await render(<Held told={newTold()} />);
    const chip = trigger(container);
    expect(chip.textContent).toBe('Opus 5.5High');
    expect(chip.getAttribute('aria-label')).toBe('Model: Opus 5.5, Reasoning High');
    expect(chip.querySelector('.cui-provider-mark')?.getAttribute('data-driver')).toBe(
      'claudeAgent',
    );
    expect(panel()).toBeNull();
  });

  it('names no level for a model that has none, nor for one left to its default', async () => {
    const haiku = await render(
      <Held first={{ instanceId: CLAUDE.instanceId, model: HAIKU.slug }} told={newTold()} />,
    );
    expect(trigger(haiku.container).textContent).toBe('Haiku 5.5');
    const opus = await render(
      <Held first={{ instanceId: CLAUDE.instanceId, model: OPUS.slug }} told={newTold()} />,
    );
    expect(trigger(opus.container).textContent).toBe('Opus 5.5');
  });
});

describe('the panel', () => {
  it('opens above the chip with the search box holding the keyboard', async () => {
    const { container } = await opened();
    await expect.poll(() => document.activeElement).toBe(searchBox());
    const box = panel()?.getBoundingClientRect();
    expect(box?.bottom).toBeLessThanOrEqual(trigger(container).getBoundingClientRect().top);
    expect(box?.width).toBeGreaterThan(500);
    expect(searchBox()?.placeholder).toBe('Search models…');
  });

  it('lists only the providers given: the star and the thread’s own provider in the rail', async () => {
    await opened();
    const rail = [...document.querySelectorAll('.cui-model-rail-button')].map((button) =>
      button.getAttribute('aria-label'),
    );
    expect(rail).toEqual(['Favourites', 'Claude']);
    // The older Opus is left out, as it is not the one picked.
    expect(rowNames()).toEqual([OPUS.name, SONNET.name, HAIKU.name]);
    expect(
      document.querySelector('[role="option"][data-current] .cui-model-row-name')?.textContent,
    ).toContain(OPUS.name);
    expect([...document.querySelectorAll('.cui-model-jump')].map((kbd) => kbd.textContent)).toEqual(
      ['⌘1', '⌘2', '⌘3'],
    );
  });

  it('filters as the person searches, across the providers given', async () => {
    await opened({ providers: [CLAUDE, CODEX] });
    await userEvent.type(searchBox() as HTMLInputElement, 'son');
    await expect.poll(rowNames).toEqual([SONNET.name]);
    await userEvent.clear(searchBox() as HTMLInputElement);
    await userEvent.type(searchBox() as HTMLInputElement, 'astra');
    await expect.poll(rowNames).toEqual(['GPT-6 Astra']);
    await userEvent.type(searchBox() as HTMLInputElement, ' nothing');
    await expect
      .poll(() => document.querySelector('.cui-model-empty')?.textContent)
      .toBe(NO_MATCH_WORDS);
  });

  it('moves with Up and Down from the search box, and picks with Enter', async () => {
    const { told } = await opened();
    const highlighted = () =>
      document.querySelector('[role="option"][aria-selected="true"] .cui-model-row-name')
        ?.firstChild?.textContent;
    expect(highlighted()).toBe(OPUS.name);
    await userEvent.keyboard('{ArrowDown}{ArrowDown}{ArrowDown}');
    expect(highlighted()).toBe(HAIKU.name);
    expect(searchBox()?.getAttribute('aria-activedescendant')).toMatch(/-2$/);
    await userEvent.keyboard('{ArrowUp}{Enter}');
    expect(told.selections).toEqual([
      {
        instanceId: CLAUDE.instanceId,
        model: SONNET.slug,
        options: [{ id: 'effort', value: 'high' }],
      },
    ]);
  });

  it('picks with ⌘ and a digit, which goes no further than the panel', async () => {
    const { told, container } = await opened();
    const heard: string[] = [];
    const listen = (event: KeyboardEvent) => heard.push(event.key);
    window.addEventListener('keydown', listen);
    try {
      // Sonnet offers levels: the keyboard moves to them, on the level kept.
      await userEvent.keyboard('{Meta>}2{/Meta}');
      expect(told.selections.at(-1)).toMatchObject({ model: SONNET.slug });
      await expect.poll(() => document.activeElement?.textContent).toBe('High');
      expect(document.activeElement?.getAttribute('aria-checked')).toBe('true');
      // Haiku offers none: the panel closes and the chip has the keyboard again.
      await userEvent.keyboard('{Meta>}3{/Meta}');
      expect(told.selections.at(-1)).toEqual({ instanceId: CLAUDE.instanceId, model: HAIKU.slug });
      await expect.poll(panel).toBeNull();
      await expect.poll(() => document.activeElement).toBe(trigger(container));
      expect(heard.filter((key) => key === '2' || key === '3')).toEqual([]);
    } finally {
      window.removeEventListener('keydown', listen);
    }
    // Closed, the chord is the page's again.
    await userEvent.keyboard('{Meta>}2{/Meta}');
    expect(told.selections).toHaveLength(2);
  });
});

describe('thinking levels', () => {
  it('show only for a model that offers them, next to its name', async () => {
    await opened({ first: { instanceId: CLAUDE.instanceId, model: HAIKU.slug } });
    expect(document.body.textContent).not.toContain(THINKING_LEVEL_HEADING);
    expect(levels()).toEqual([]);
  });

  it('list the model’s levels with the chosen one checked, and a pick changes the selection', async () => {
    const { told, container } = await opened();
    const head = document.querySelector('.cui-model-levels-head');
    expect(head?.textContent).toBe(`${THINKING_LEVEL_HEADING}Opus 5.5`);
    expect(levels().map((level) => level.textContent)).toEqual([
      'Default',
      'Low',
      'Medium',
      'High',
      'Extra High',
    ]);
    expect(levels().map((level) => level.getAttribute('aria-checked'))).toEqual([
      'false',
      'false',
      'false',
      'true',
      'false',
    ]);
    await userEvent.click(levels()[1] as HTMLElement);
    expect(told.selections).toEqual([{ ...OPUS_HIGH, options: [{ id: 'effort', value: 'low' }] }]);
    await expect.poll(panel).toBeNull();
    expect(trigger(container).textContent).toBe('Opus 5.5Low');
  });

  it('move with Up and Down', async () => {
    await opened();
    (levels()[3] as HTMLElement).focus();
    await userEvent.keyboard('{ArrowDown}');
    expect(document.activeElement).toBe(levels()[4]);
    await userEvent.keyboard('{ArrowUp}{ArrowUp}');
    expect(document.activeElement).toBe(levels()[2]);
  });
});

const speedGroup = () => document.querySelector<HTMLElement>('.cui-model-speed');
const speeds = () => [...document.querySelectorAll<HTMLElement>('.cui-model-speed-choice')];
const ultracode = () => document.querySelector<HTMLButtonElement>('.cui-model-ultracode');
/** A segment's words: Radix draws them twice, the second copy hidden from a screen reader. */
const speedName = (segment: HTMLElement) =>
  segment.querySelector('.cui-model-speed-words')?.textContent ?? '';

/** Codex's instance with a model that has service tiers, as `CodexProvider` lists one. */
const TIERED_CODEX = {
  ...CODEX,
  models: [
    {
      slug: 'gpt-6-astra',
      name: 'GPT-6 Astra',
      capabilities: {
        optionDescriptors: [
          {
            id: 'serviceTier',
            label: 'Service Tier',
            type: 'select' as const,
            options: [
              { id: 'default', label: 'Standard', isDefault: true },
              { id: 'priority', label: 'Fast' },
              { id: 'ultrafast', label: 'Ultrafast', description: 'Even faster, more expensive' },
            ],
            currentValue: 'default',
          },
        ],
      },
    },
  ],
};

describe('the speed and Ultracode', () => {
  it('show in the foot, left of the access mode, for a model that offers them', async () => {
    await opened();
    const foot = document.querySelector('.cui-model-foot') as HTMLElement;
    const group = speedGroup() as HTMLElement;
    expect(foot.contains(group)).toBe(true);
    expect(group.getAttribute('role')).toBe('radiogroup');
    expect(group.getAttribute('aria-label')).toBe('Fast Mode');
    expect(speeds().map(speedName)).toEqual(['Standard', 'Fast']);
    expect(speeds().map((segment) => segment.getAttribute('role'))).toEqual(['radio', 'radio']);
    expect(speeds().map((segment) => segment.getAttribute('aria-checked'))).toEqual([
      'true',
      'false',
    ]);
    // A bolt on Fast alone.
    expect(speeds().map((segment) => segment.querySelector('.cui-glyph-bolt') !== null)).toEqual([
      false,
      true,
    ]);
    // Named once: the copy that holds its width is hidden from a screen reader.
    expect(page.getByRole('button', { name: 'Ultracode', exact: true }).element()).toBe(
      ultracode(),
    );
    expect(ultracode()?.getAttribute('aria-pressed')).toBe('false');
    const access = document.querySelector('.cui-model-access') as HTMLElement;
    expect(group.getBoundingClientRect().right).toBeLessThan(access.getBoundingClientRect().left);
    expect(ultracode()?.getBoundingClientRect().right).toBeLessThan(
      access.getBoundingClientRect().left,
    );
  });

  it('do not show for a model that offers neither', async () => {
    await opened({ first: { instanceId: CLAUDE.instanceId, model: SONNET.slug } });
    expect(speedGroup()).toBeNull();
    expect(ultracode()).toBeNull();
    // The access mode stays in the foot.
    expect(document.querySelector('.cui-model-foot .cui-model-access')).not.toBeNull();
  });

  it('go when a model without them is picked, and come with one that has them', async () => {
    await opened();
    await userEvent.click(document.querySelectorAll('.cui-model-row')[1] as HTMLElement);
    await expect.poll(speedGroup).toBeNull();
    expect(ultracode()).toBeNull();
  });

  it('leave the keyboard where it is as the panel opens', async () => {
    await opened();
    await expect.poll(() => document.activeElement).toBe(searchBox());
  });

  it('set Fast on the selection with a press, leave the panel open, and the chip says it', async () => {
    const { told, container } = await opened();
    await userEvent.click(speeds()[1] as HTMLElement);
    expect(told.selections).toEqual([
      { ...OPUS_HIGH, options: [...(OPUS_HIGH.options ?? []), { id: 'fastMode', value: true }] },
    ]);
    expect(panel()).not.toBeNull();
    await expect
      .poll(() => speeds().map((segment) => segment.getAttribute('aria-checked')))
      .toEqual(['false', 'true']);
    const chip = trigger(container);
    expect(chip.querySelector('.cui-glyph-bolt')).not.toBeNull();
    expect(chip.getAttribute('aria-label')).toBe('Model: Opus 5.5, Reasoning High, Fast mode on');
    // Back to Standard: off is said, not left out, so a thread that ran fast stops.
    await userEvent.click(speeds()[0] as HTMLElement);
    expect(told.selections.at(-1)?.options).toEqual([
      { id: 'effort', value: 'high' },
      { id: 'fastMode', value: false },
    ]);
    await expect.poll(() => chip.querySelector('.cui-glyph-bolt')).toBeNull();
    expect(chip.getAttribute('aria-label')).toBe('Model: Opus 5.5, Reasoning High');
  });

  it('turn Ultracode on and off with a press, a toggle the chip says while on', async () => {
    const { told, container } = await opened();
    await userEvent.click(ultracode() as HTMLButtonElement);
    expect(told.selections.at(-1)?.options).toEqual([
      { id: 'effort', value: 'high' },
      { id: 'ultracode', value: true },
    ]);
    await expect.poll(() => ultracode()?.getAttribute('aria-pressed')).toBe('true');
    expect(panel()).not.toBeNull();
    // The press keeps the keyboard on the toggle.
    expect(document.activeElement).toBe(ultracode());
    const chip = trigger(container);
    expect(chip.querySelector('.cui-glyph-workflow')).not.toBeNull();
    expect(chip.getAttribute('aria-label')).toBe('Model: Opus 5.5, Reasoning High, Ultracode on');
    await userEvent.click(ultracode() as HTMLButtonElement);
    expect(told.selections.at(-1)?.options).toEqual([
      { id: 'effort', value: 'high' },
      { id: 'ultracode', value: false },
    ]);
    await expect.poll(() => ultracode()?.getAttribute('aria-pressed')).toBe('false');
    expect(chip.querySelector('.cui-glyph-workflow')).toBeNull();
  });

  it('keep their width as Ultracode turns on, so nothing beside it moves', async () => {
    await opened();
    // Its layout width: the panel scales in as it opens, which a bounding box would include.
    const before = ultracode()?.offsetWidth;
    await userEvent.click(ultracode() as HTMLButtonElement);
    await expect.poll(() => ultracode()?.getAttribute('aria-pressed')).toBe('true');
    expect(ultracode()?.offsetWidth).toBe(before);
  });

  it('move between speeds with the arrows, which change nothing until a press', async () => {
    const { told } = await opened();
    (speeds()[0] as HTMLElement).focus();
    await userEvent.keyboard('{ArrowRight}');
    await expect.poll(() => document.activeElement).toBe(speeds()[1]);
    expect(told.selections).toEqual([]);
    await userEvent.keyboard('{Enter}');
    expect(told.selections.at(-1)?.options).toContainEqual({ id: 'fastMode', value: true });
    expect(panel()).not.toBeNull();
  });

  it('show a thread that runs fast with Ultracode as it runs', async () => {
    const running = {
      ...OPUS_HIGH,
      options: [
        ...(OPUS_HIGH.options ?? []),
        { id: 'fastMode', value: true },
        { id: 'ultracode', value: true },
      ],
    };
    const { container } = await opened({ first: running });
    expect(speeds().map((segment) => segment.getAttribute('aria-checked'))).toEqual([
      'false',
      'true',
    ]);
    expect(ultracode()?.getAttribute('aria-pressed')).toBe('true');
    expect(trigger(container).getAttribute('aria-label')).toBe(
      'Model: Opus 5.5, Reasoning High, Fast mode on, Ultracode on',
    );
  });

  it('are a service tier’s choices for a harness that has tiers, each with its own words', async () => {
    const { told, container } = await opened({
      providers: [TIERED_CODEX],
      first: { instanceId: CODEX.instanceId, model: 'gpt-6-astra' },
    });
    expect(speedGroup()?.getAttribute('aria-label')).toBe('Service Tier');
    expect(speeds().map(speedName)).toEqual(['Standard', 'Fast', 'Ultrafast']);
    expect(speeds().map((segment) => segment.getAttribute('title'))).toEqual([
      null,
      null,
      'Even faster, more expensive',
    ]);
    expect(ultracode()).toBeNull();
    await userEvent.click(speeds()[2] as HTMLElement);
    expect(told.selections.at(-1)?.options).toEqual([{ id: 'serviceTier', value: 'ultrafast' }]);
    await expect
      .poll(() => trigger(container).querySelector('.cui-glyph-bolt-ultra'))
      .not.toBeNull();
    expect(trigger(container).getAttribute('aria-label')).toMatch(/^Model: .+, Ultrafast mode on$/);
  });

  it('wrap above the access mode in a narrow panel, every one still in it', async () => {
    await page.viewport(414, 800);
    try {
      await opened({ onRuntimeModeChange: async () => {} });
      const foot = (
        document.querySelector('.cui-model-foot') as HTMLElement
      ).getBoundingClientRect();
      for (const control of [
        speedGroup(),
        ultracode(),
        document.querySelector('.cui-model-access'),
      ]) {
        const box = (control as HTMLElement).getBoundingClientRect();
        expect(box.left).toBeGreaterThanOrEqual(foot.left);
        expect(box.right).toBeLessThanOrEqual(foot.right);
      }
    } finally {
      await page.viewport(1100, 800);
    }
  });
});

/** The picker and the composer as an app wires them: the picked selection is the next message's. */
function Composed({ runner }: { readonly runner: ReturnType<typeof recordingRunner> }) {
  const [selection, setSelection] = useState(OPUS_HIGH);
  return (
    <ConversationComposer
      controls={
        <ModelPicker
          onSelectionChange={setSelection}
          providers={[CLAUDE]}
          runtimeMode="approval-required"
          selection={selection}
        />
      }
      modelSelection={selection}
      projection={threadWith([])}
      runCommand={runner.run}
      threadId={FIXTURE_THREAD}
    />
  );
}

describe('the next message', () => {
  it('carries the speed and Ultracode the person set, with the level', async () => {
    const runner = recordingRunner();
    const { container } = await render(<Composed runner={runner} />);
    await userEvent.click(trigger(container));
    await expect.poll(panel).not.toBeNull();
    await userEvent.click(speeds()[1] as HTMLElement);
    await userEvent.click(ultracode() as HTMLButtonElement);
    await userEvent.keyboard('{Escape}');
    await expect.poll(panel).toBeNull();
    const box = container.querySelector('textarea') as HTMLTextAreaElement;
    await userEvent.fill(box, 'Make it quick');
    await userEvent.keyboard('{Enter}');
    await expect.poll(() => runner.commands.length).toBe(1);
    const command = runner.commands[0];
    if (command?.type !== 'send-message') throw new Error(`Not a message: ${command?.type}`);
    expect(command.input.modelSelection).toEqual({
      instanceId: CLAUDE.instanceId,
      model: OPUS.slug,
      options: [
        { id: 'effort', value: 'high' },
        { id: 'fastMode', value: true },
        { id: 'ultracode', value: true },
      ],
    });
  });
});

describe('the access mode', () => {
  it('is said, not offered, where the app cannot change it', async () => {
    await opened();
    const access = document.querySelector('.cui-model-access');
    expect(access?.tagName).toBe('SPAN');
    expect(access?.textContent).toContain('Supervised');
    expect(document.querySelector('.cui-model-foot button.cui-model-access')).toBeNull();
  });

  it('is the permissions switcher where the app can change it, of every mode the provider offers', async () => {
    const told = newTold();
    await opened({
      runtimeMode: 'approval-required',
      onRuntimeModeChange: async (mode) => {
        told.modes.push(mode);
      },
    });
    const access = document.querySelector<HTMLButtonElement>('button.cui-model-access');
    expect(access?.getAttribute('aria-label')).toBe('Permissions: Supervised');
    await userEvent.click(access as HTMLButtonElement);
    const segments = () => [...document.querySelectorAll<HTMLElement>('.cui-permissions-mode')];
    // Claude's provider lists no modes, so it offers them all, as t3 reads it.
    await expect
      .poll(() => segments().map((segment) => segment.getAttribute('aria-label')))
      .toEqual(['Supervised', 'Auto-accept edits', 'Auto', 'Full access']);
    await userEvent.click(segments()[3] as HTMLElement);
    expect(told.modes).toEqual(['full-access']);
    // The switcher closes once the change is taken; the model picker stays open.
    await expect.poll(() => document.querySelector('.cui-permissions-popover')).toBeNull();
    expect(panel()).not.toBeNull();
  });

  it("offers only the modes the thread's provider lists", async () => {
    await opened({
      providers: [{ ...CLAUDE, supportedRuntimeModes: ['approval-required', 'full-access'] }],
      onRuntimeModeChange: async () => {},
    });
    await userEvent.click(document.querySelector('button.cui-model-access') as HTMLElement);
    await expect
      .poll(() =>
        [...document.querySelectorAll('.cui-permissions-mode')].map((segment) =>
          segment.getAttribute('aria-label'),
        ),
      )
      .toEqual(['Supervised', 'Full access']);
  });

  it('is left out where the app names none', async () => {
    await opened({ runtimeMode: undefined });
    expect(document.querySelector('.cui-model-access')).toBeNull();
    // Opus offers a speed and Ultracode, which keep the foot.
    expect(document.querySelector('.cui-model-foot .cui-model-modes')).not.toBeNull();
  });

  it('leaves no foot where the app names none and the model offers no speed or Ultracode', async () => {
    await opened({
      runtimeMode: undefined,
      first: { instanceId: CLAUDE.instanceId, model: SONNET.slug },
    });
    expect(document.querySelector('.cui-model-foot')).toBeNull();
  });
});

describe('favourites', () => {
  it('are starred from a row, kept by the app, and listed under the star', async () => {
    const { told } = await opened();
    await userEvent.click(document.querySelector('.cui-model-rail-button') as HTMLElement);
    await expect
      .poll(() => document.querySelector('.cui-model-empty')?.textContent)
      .toBe(NO_FAVOURITES_WORDS);
    await userEvent.click(document.querySelectorAll('.cui-model-rail-button')[1] as HTMLElement);
    const stars = () => [...document.querySelectorAll<HTMLElement>('.cui-model-star')];
    await userEvent.click(stars()[1] as HTMLElement);
    expect(told.favourites).toEqual([[{ driver: 'claudeAgent', model: SONNET.slug }]]);
    expect(stars()[1]?.getAttribute('aria-pressed')).toBe('true');
    // The star picked nothing.
    expect(told.selections).toEqual([]);
    await userEvent.click(document.querySelector('.cui-model-rail-button') as HTMLElement);
    await expect.poll(rowNames).toEqual([SONNET.name]);
    await userEvent.click(stars()[0] as HTMLElement);
    expect(told.favourites.at(-1)).toEqual([]);
  });

  it('have no star where the app keeps none', async () => {
    await opened({ onFavouritesChange: undefined });
    expect(document.querySelector('.cui-model-star')).toBeNull();
  });
});

describe('the keyboard', () => {
  it('goes back to the chip on Escape', async () => {
    const { told, container } = await opened();
    await userEvent.keyboard('{ArrowDown}');
    await userEvent.keyboard('{Escape}');
    await expect.poll(panel).toBeNull();
    await expect.poll(() => document.activeElement).toBe(trigger(container));
    expect(told.selections).toEqual([]);
  });
});

/** The picker in a composer's row, as an app puts it there, which `/model` opens (CON-262). */
async function inComposer() {
  const told = newTold();
  const thread = {
    ...threadWith([]),
    messages: [queuedMessage('run-earlier', 1, 'Earlier').message],
  };
  const { container } = await render(
    <ConversationComposer
      controls={<Held told={told} first={{ instanceId: CLAUDE.instanceId, model: HAIKU.slug }} />}
      menus={{
        provider: 'claudeAgent',
        catalog: { slashCommands: [], skills: [], scanning: false },
      }}
      projection={thread}
      runCommand={recordingRunner().run}
      threadId={FIXTURE_THREAD}
    />,
  );
  const box = container.querySelector('textarea') as HTMLTextAreaElement;
  const before = 'Fix the parser ';
  await userEvent.type(box, `${before}/mod`);
  await expect
    .poll(() => document.querySelector('[role="option"] .cui-menu-label')?.textContent)
    .toBe('/model');
  await userEvent.keyboard('{Enter}');
  await expect.poll(panel).not.toBeNull();
  await expect.poll(() => document.activeElement).toBe(searchBox());
  return { told, container, box, before };
}

describe('the picker /model opened', () => {
  it('gives the keyboard back to the box on Escape, the caret where it was', async () => {
    const { told, box, before } = await inComposer();
    await userEvent.keyboard('{Escape}');
    await expect.poll(panel).toBeNull();
    await expect.poll(() => document.activeElement).toBe(box);
    expect(box.value).toBe(before);
    expect([box.selectionStart, box.selectionEnd]).toEqual([before.length, before.length]);
    expect(told.selections).toEqual([]);
    // The person goes on typing where they were.
    await userEvent.keyboard('now');
    expect(box.value).toBe(`${before}now`);
  });

  it('gives it back once a model is picked', async () => {
    const { told, box, before } = await inComposer();
    await userEvent.keyboard('sonnet');
    await expect.poll(rowNames).toEqual(['Claude Sonnet 5.5']);
    await userEvent.keyboard('{Enter}');
    // Sonnet has thinking levels: the keyboard goes to them, and a level closes the panel.
    await expect.poll(() => document.activeElement?.getAttribute('role')).toBe('radio');
    await userEvent.keyboard('{Enter}');
    await expect.poll(panel).toBeNull();
    await expect.poll(() => document.activeElement).toBe(box);
    expect([box.selectionStart, box.selectionEnd]).toEqual([before.length, before.length]);
    expect(told.selections.at(-1)?.model).toBe(SONNET.slug);
  });

  it('leaves the chip its own: opened from the chip after, Escape goes back to the chip', async () => {
    const { container, box } = await inComposer();
    await userEvent.keyboard('{Escape}');
    await expect.poll(() => document.activeElement).toBe(box);
    await userEvent.click(trigger(container));
    await expect.poll(panel).not.toBeNull();
    await userEvent.keyboard('{Escape}');
    await expect.poll(panel).toBeNull();
    await expect.poll(() => document.activeElement).toBe(trigger(container));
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
  const { container } = await render(<Held told={newTold()} />, { appearance });
  await userEvent.click(trigger(container));
  await expect.poll(panel).not.toBeNull();
  await frames();
  const drawn = {
    chip: getComputedStyle(trigger(container)).color,
    text: getComputedStyle(document.querySelector('.cui-model-row') as HTMLElement).color,
    background: getComputedStyle(panel() as HTMLElement).backgroundColor,
  };
  await userEvent.keyboard('{Escape}');
  await expect.poll(panel).toBeNull();
  return drawn;
}

describe('light and dark', () => {
  it("reads in both appearances, from the page's theme", async () => {
    const light = await drawnIn('light');
    const dark = await drawnIn('dark');
    expect(luminance(light.chip)).toBeLessThan(0.2);
    expect(luminance(light.text)).toBeLessThan(0.2);
    expect(luminance(light.background)).toBeGreaterThan(0.8);
    expect(luminance(dark.chip)).toBeGreaterThan(0.6);
    expect(luminance(dark.text)).toBeGreaterThan(0.6);
    expect(luminance(dark.background)).toBeLessThan(0.1);
  });
});

describe("an agent run's label", () => {
  it('says the model and where it is set, and offers nothing', async () => {
    const { container } = await render(
      <ModelLabel
        description="Set by the factory."
        note="set in agents/orchestrator/agent.md"
        providers={[CLAUDE]}
        selection={OPUS_HIGH}
      />,
    );
    const label = container.querySelector('.cui-model-label') as HTMLElement;
    expect(label.textContent).toBe(
      'Opus 5.5· set in agents/orchestrator/agent.md. Set by the factory.',
    );
    expect(label.querySelector('.cui-provider-mark')).not.toBeNull();
    expect(container.querySelector('button')).toBeNull();
  });

  it('names the slug of a model its provider does not list', async () => {
    const { container } = await render(
      <ModelLabel providers={[]} selection={{ instanceId: CLAUDE.instanceId, model: 'mystery' }} />,
    );
    expect(container.textContent).toBe('mystery');
  });
});
