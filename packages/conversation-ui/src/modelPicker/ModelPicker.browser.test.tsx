/**
 * The model picker in a real page: the chip names the model and its thinking level; the panel
 * opens above it with the search box holding the keyboard, lists only the providers given (the
 * thread's own), filters as the person searches, moves with Up and Down and picks with Enter, and
 * picks with ⌘1 to ⌘9 without the chord reaching the page; thinking levels show only for a model
 * that offers them, and a level picked changes the selection; Ultracode sits under the levels
 * after a divider, only for a model that offers it, a switch Tab reaches from the levels, with
 * what it does and its page, which a press sets with the picker left open, beside a level and a
 * speed; the speed is a chip in the foot, only for a model that offers one, which opens the speed
 * switcher (a segmented control of speeds, the words and page of the speed looked at, and no
 * Ultracode), where the arrows look and a press sets it on the selection and closes the switcher,
 * the keyboard back on its chip and the picker open, both chips say it, Escape gives the keyboard
 * back to its chip, and the next message carries the speed, Ultracode and the level; the access mode is said, or the permissions switcher where the
 * app can change it, of the modes the thread's provider offers; a star calls back with the
 * favourites; Escape gives the keyboard back to the chip, or to the composer's box, the caret
 * where it was, when `/model` opened the panel; and both appearances read, the Ultracode row's
 * and the switcher's too. An agent run's label is said, not offered.
 */
import { ProviderDriverKind, ProviderInstanceId } from '@consola/conversation';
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

const speedChip = () => document.querySelector<HTMLButtonElement>('.cui-speed-chip');
const switcher = () => document.querySelector<HTMLElement>('.cui-speed-popover');
const speeds = () => [...document.querySelectorAll<HTMLElement>('.cui-speed-choice')];
/** A segment's words: Radix draws them twice, the second copy hidden from a screen reader. */
const speedName = (segment: HTMLElement) =>
  segment.querySelector('.cui-speed-choice-words')?.textContent ?? '';
/** The speed whose words show, and its "Learn more" (only the shown one is visible). */
const shownOption = () => document.querySelector<HTMLElement>('.cui-speed-option[data-shown]');
const shownName = () => shownOption()?.querySelector('.cui-speed-name')?.textContent;
/** The words alone, without the "Learn more" after them. */
const shownWords = () =>
  shownOption()?.querySelector('.cui-speed-description > [aria-hidden="true"]')?.textContent;
const learnMore = () => shownOption()?.querySelector<HTMLAnchorElement>('.cui-speed-learn');
const checked = () => speeds().map((segment) => segment.getAttribute('aria-checked'));

const CLAUDE_FAST_DOCS = 'https://code.claude.com/docs/en/fast-mode';
const CLAUDE_ULTRACODE_DOCS =
  'https://code.claude.com/docs/en/workflows#let-claude-decide-with-ultracode';
const CODEX_SPEED_DOCS = 'https://learn.chatgpt.com/docs/agent-configuration/speed';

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
              { id: 'priority', label: 'Fast', description: '1.5x speed, more usage.' },
              {
                id: 'ultrafast',
                label: 'Ultrafast',
                description:
                  'The fastest available responses for latency-sensitive work, with more usage.',
              },
            ],
            currentValue: 'default',
          },
        ],
      },
    },
  ],
};

/** Pi's instance with a model whose provider advertises tiers, each with its own words. */
const TIERED_PI = {
  instanceId: ProviderInstanceId.make('pi'),
  driver: ProviderDriverKind.make('pi'),
  displayName: 'Pi',
  models: [
    {
      slug: 'relay-large',
      name: 'Relay Large',
      capabilities: {
        optionDescriptors: [
          {
            id: 'serviceTier',
            label: 'Service Tier',
            type: 'select' as const,
            options: [
              { id: 'standard', label: 'Standard', isDefault: true },
              { id: 'priority', label: 'Priority', description: 'Served ahead of the queue.' },
            ],
            currentValue: 'standard',
          },
        ],
      },
    },
  ],
};

/** Claude as the tests have it, less Ultracode: the column Ultracode's words must not widen. */
const CLAUDE_WITHOUT_ULTRACODE = {
  ...CLAUDE,
  models: CLAUDE.models.map((model) => ({
    ...model,
    capabilities: {
      ...model.capabilities,
      optionDescriptors: (model.capabilities?.optionDescriptors ?? []).filter(
        (descriptor) => descriptor.id !== 'ultracode',
      ),
    },
  })),
};

/** A model that offers Ultracode alone. */
const ULTRACODE_ONLY = {
  ...CLAUDE,
  models: [
    {
      slug: 'claude-opus-5-5-workflows',
      name: 'Claude Opus 5.5 Workflows',
      capabilities: {
        optionDescriptors: [{ id: 'ultracode', label: 'Ultracode', type: 'boolean' as const }],
      },
    },
  ],
};

const ultracodeSwitch = () =>
  document.querySelector<HTMLButtonElement>('.cui-model-ultracode-switch');
const levelsColumn = () => document.querySelector<HTMLElement>('.cui-model-levels');
const workflowOn = (container: HTMLElement) =>
  trigger(container).querySelector('.cui-glyph-workflow') !== null;

describe('Ultracode', () => {
  it('sits in the Thinking Level column after a divider: a switch named Ultracode, what it does and its page', async () => {
    await opened();
    const column = levelsColumn() as HTMLElement;
    // The levels, the divider, then Ultracode, as the Claude app's Effort menu lays them out.
    expect([...column.children].map((part) => part.className)).toEqual([
      'cui-model-levels-head',
      'cui-model-levels-list',
      'cui-model-levels-rule',
      'cui-model-ultracode',
    ]);
    const toggle = page.getByRole('switch', { name: 'Ultracode' }).element();
    expect(toggle).toBe(ultracodeSwitch());
    expect(toggle.getAttribute('aria-checked')).toBe('false');
    // Not one of the levels: they stay a group of their own.
    expect(column.querySelector('[role="radiogroup"]')?.contains(toggle)).toBe(false);
    expect(levels()).toHaveLength(5);
    expect(
      document.getElementById(toggle.getAttribute('aria-describedby') ?? '')?.textContent,
    ).toBe('Plans workflows; uses more tokens.');
    const link = page.getByRole('link', { name: 'Learn more about Ultracode' }).element();
    expect(link.getAttribute('href')).toBe(CLAUDE_ULTRACODE_DOCS);
    expect(link.getAttribute('target')).toBe('_blank');
    expect(link.getAttribute('rel')).toBe('noopener noreferrer');
    expect(link.getAttribute('title')).toBe(CLAUDE_ULTRACODE_DOCS);
    expect(link.textContent).toBe('Learn more');
    // The words wrap inside the column, under the switch.
    const wordsBox = column.querySelector('.cui-model-ultracode-words') as HTMLElement;
    const words = wordsBox.getBoundingClientRect();
    expect(words.right).toBeLessThanOrEqual(column.getBoundingClientRect().right);
    expect(words.top).toBeGreaterThanOrEqual(toggle.getBoundingClientRect().bottom);
    // The words wrap to the column's own width, never widening it: as wide as the same model's
    // column without Ultracode (its heading's, which the platform's font decides). Layout sizes,
    // which the popover's opening scale does not change.
    const withUltracode = column.offsetWidth;
    await userEvent.keyboard('{Escape}');
    await expect.poll(() => panel()).toBeNull();
    const { container } = await render(
      <Held providers={[CLAUDE_WITHOUT_ULTRACODE]} told={newTold()} />,
    );
    await userEvent.click(trigger(container));
    await expect.poll(() => levelsColumn()).not.toBeNull();
    expect(ultracodeSwitch()).toBeNull();
    expect(withUltracode).toBe((levelsColumn() as HTMLElement).offsetWidth);
    // Two 16px lines with their link and the 4px under them on a Mac's system font; a wider
    // fallback font (Linux's, in CI) can take a third.
    expect(wordsBox.offsetHeight).toBeLessThanOrEqual(3 * 16 + 4);
  });

  it('shows only for a model that offers it', async () => {
    await opened({ first: { instanceId: CLAUDE.instanceId, model: SONNET.slug } });
    expect(levels()).toHaveLength(4);
    expect(ultracodeSwitch()).toBeNull();
    expect(document.querySelector('.cui-model-levels-rule')).toBeNull();
    expect(document.querySelector('[role="switch"]')).toBeNull();
  });

  it('is the column alone for a model that offers it and no levels', async () => {
    await opened({
      providers: [ULTRACODE_ONLY],
      first: { instanceId: CLAUDE.instanceId, model: 'claude-opus-5-5-workflows' },
    });
    const column = levelsColumn() as HTMLElement;
    expect(column.querySelector('[role="radiogroup"]')).toBeNull();
    expect(column.querySelector('.cui-model-levels-rule')).toBeNull();
    // Under the model's name, with no Thinking Level heading over levels it does not have.
    expect(column.textContent).not.toContain(THINKING_LEVEL_HEADING);
    expect(column.querySelector('.cui-model-levels-head')?.textContent).toBe('Opus 5.5 Workflows');
    expect(page.getByRole('switch', { name: 'Ultracode' }).element()).toBe(ultracodeSwitch());
  });

  it('turns on with a press, the level kept and the picker open, and off with Space, sent as `false`', async () => {
    const { told, container } = await opened();
    await userEvent.click(ultracodeSwitch() as HTMLButtonElement);
    expect(told.selections).toEqual([
      {
        ...OPUS_HIGH,
        options: [
          { id: 'effort', value: 'high' },
          { id: 'ultracode', value: true },
        ],
      },
    ]);
    await expect.poll(() => ultracodeSwitch()?.getAttribute('aria-checked')).toBe('true');
    expect(panel()).not.toBeNull();
    expect(document.activeElement).toBe(ultracodeSwitch());
    expect(levels().map((level) => level.getAttribute('aria-checked'))).toEqual([
      'false',
      'false',
      'false',
      'true',
      'false',
    ]);
    // The model's chip says it, with its glyph.
    expect(workflowOn(container)).toBe(true);
    expect(trigger(container).getAttribute('aria-label')).toBe(
      'Model: Opus 5.5, Reasoning High, Ultracode on',
    );
    await userEvent.keyboard(' ');
    // Off is said, not left out, so a thread that ran with it stops.
    expect(told.selections.at(-1)?.options).toEqual([
      { id: 'effort', value: 'high' },
      { id: 'ultracode', value: false },
    ]);
    await expect.poll(() => ultracodeSwitch()?.getAttribute('aria-checked')).toBe('false');
    expect(workflowOn(container)).toBe(false);
    expect(panel()).not.toBeNull();
  });

  it('turns on with a press on its name', async () => {
    const { told } = await opened();
    await userEvent.click(document.querySelector('.cui-model-ultracode-label') as HTMLElement);
    expect(told.selections.at(-1)?.options).toEqual([
      { id: 'effort', value: 'high' },
      { id: 'ultracode', value: true },
    ]);
    expect(panel()).not.toBeNull();
  });

  it('is reached by Tab from the levels, then its Learn more; the arrows stay among the levels', async () => {
    await opened();
    (levels()[3] as HTMLElement).focus();
    await userEvent.keyboard('{ArrowDown}{ArrowDown}');
    expect(document.activeElement).toBe(levels()[4]);
    await userEvent.keyboard('{Tab}');
    expect(document.activeElement).toBe(ultracodeSwitch());
    await userEvent.keyboard('{Tab}');
    expect(document.activeElement).toBe(
      page.getByRole('link', { name: 'Learn more about Ultracode' }).element(),
    );
    // Back to the levels, on the one chosen: they are one stop.
    await userEvent.keyboard('{Shift>}{Tab}{Tab}{/Shift}');
    expect(document.activeElement).toBe(levels()[3]);
  });

  it('works with a level and with Fast: each sets its own option', async () => {
    const { told, container } = await opened();
    await userEvent.click(ultracodeSwitch() as HTMLButtonElement);
    await userEvent.click(speedChip() as HTMLButtonElement);
    await expect.poll(switcher).not.toBeNull();
    await userEvent.click(speeds()[1] as HTMLElement);
    await expect.poll(switcher).toBeNull();
    expect(ultracodeSwitch()?.getAttribute('aria-checked')).toBe('true');
    // A level closes the panel; Ultracode and Fast stay as they were set.
    await userEvent.click(levels()[1] as HTMLElement);
    await expect.poll(panel).toBeNull();
    expect(told.selections.at(-1)).toEqual({
      ...OPUS_HIGH,
      options: [
        { id: 'ultracode', value: true },
        { id: 'fastMode', value: true },
        { id: 'effort', value: 'low' },
      ],
    });
    expect(trigger(container).getAttribute('aria-label')).toBe(
      'Model: Opus 5.5, Reasoning Low, Fast mode on, Ultracode on',
    );
    expect(trigger(container).querySelector('.cui-glyph-bolt')).not.toBeNull();
    expect(workflowOn(container)).toBe(true);
    // Opened again, the column shows both as they are.
    await userEvent.click(trigger(container));
    await expect.poll(panel).not.toBeNull();
    expect(ultracodeSwitch()?.getAttribute('aria-checked')).toBe('true');
    expect(levels()[1]?.getAttribute('aria-checked')).toBe('true');
  });
});

/** Opens the picker, then its speed switcher. */
async function switcherOpened(props: Partial<ModelPickerProps> & { first?: ModelSelection } = {}) {
  const opening = await opened(props);
  await userEvent.click(speedChip() as HTMLButtonElement);
  await expect.poll(switcher).not.toBeNull();
  await frames();
  return opening;
}

/**
 * Presses an arrow and waits for the keyboard to land on `segment`: Radix's roving focus moves it
 * a task after the key, so each key waits for its move (`PermissionsControl.browser.test.tsx`).
 */
async function arrowTo(
  key: '{ArrowLeft}' | '{ArrowRight}',
  segment: () => HTMLElement | undefined,
) {
  await userEvent.keyboard(key);
  await expect.poll(() => document.activeElement).toBe(segment());
}

describe('the speed switcher', () => {
  it('is a chip in the foot, naming the speed', async () => {
    await opened({ onRuntimeModeChange: async () => {} });
    const foot = document.querySelector('.cui-model-foot') as HTMLElement;
    const chip = speedChip() as HTMLButtonElement;
    expect(foot.contains(chip)).toBe(true);
    expect(chip.textContent).toBe('Standard');
    expect(chip.getAttribute('aria-label')).toBe('Speed: Standard');
    // Standard's ring and the chevron; no bolt, and no workflow glyph: Ultracode is not its own.
    expect(chip.querySelector('.cui-glyph-steady')).not.toBeNull();
    expect(chip.querySelector('.cui-glyph-chevron')).not.toBeNull();
    expect(chip.querySelector('.cui-glyph-bolt')).toBeNull();
    expect(chip.querySelector('.cui-glyph-workflow')).toBeNull();
    // No inline control is left in the foot.
    expect(foot.querySelector('[role="radiogroup"], [role="switch"]')).toBeNull();
    expect(switcher()).toBeNull();
  });

  it('opens a panel above the chip: the heading, the speeds, the words and when a change applies', async () => {
    await switcherOpened();
    const panel = switcher() as HTMLElement;
    // A portal of its own, carrying the root class, as the permissions switcher's does.
    expect(panel.classList.contains('consola-conversation')).toBe(true);
    expect(panel.getBoundingClientRect().bottom).toBeLessThanOrEqual(
      (speedChip() as HTMLElement).getBoundingClientRect().top,
    );
    const heading = panel.querySelector('.cui-speed-heading') as HTMLElement;
    expect(heading.textContent).toBe('Speed');
    expect(panel.getAttribute('aria-labelledby')).toBe(heading.id);
    // The heading names the speeds too.
    const group = panel.querySelector('[role="radiogroup"]') as HTMLElement;
    expect(group.getAttribute('aria-labelledby')).toBe(heading.id);
    expect(speeds().map(speedName)).toEqual(['Standard', 'Fast']);
    expect(speeds().map((segment) => segment.getAttribute('aria-label'))).toEqual([
      'Standard',
      'Fast',
    ]);
    expect(checked()).toEqual(['true', 'false']);
    expect(speeds().map((segment) => segment.querySelector('.cui-glyph-bolt') !== null)).toEqual([
      false,
      true,
    ]);
    // Each speed is described for a screen reader by what it does.
    expect(
      document.getElementById(speeds()[1]?.getAttribute('aria-describedby') ?? '')?.textContent,
    ).toBe('Up to 2.5x faster at a higher cost per token. Subscriptions use usage credits.');
    // No Ultracode: it is under the thinking levels.
    expect(panel.querySelector('[role="switch"]')).toBeNull();
    expect(panel.textContent).not.toContain('Ultracode');
    // The chosen speed's words, and the page that says more.
    expect(shownName()).toBe('Standard');
    expect(shownWords()).toBe('Standard speed and pricing.');
    expect(learnMore()?.getAttribute('href')).toBe(CLAUDE_FAST_DOCS);
    expect(panel.textContent).toContain('A change applies from the next message.');
  });

  it('lands the keyboard on the chosen speed; the arrows show a speed’s words without changing it; Enter sets it and closes the switcher, the keyboard on its chip', async () => {
    const { told, container } = await switcherOpened();
    await expect.poll(() => document.activeElement).toBe(speeds()[0]);
    const before = (switcher() as HTMLElement).offsetHeight;
    await arrowTo('{ArrowRight}', () => speeds()[1]);
    expect(shownName()).toBe('Fast');
    expect(shownWords()).toBe(
      'Up to 2.5x faster at a higher cost per token. Subscriptions use usage credits.',
    );
    expect(told.selections).toEqual([]);
    expect(checked()).toEqual(['true', 'false']);
    // The words change in place: the panel keeps its height.
    expect((switcher() as HTMLElement).offsetHeight).toBe(before);
    await userEvent.keyboard('{Enter}');
    expect(told.selections).toEqual([
      { ...OPUS_HIGH, options: [...(OPUS_HIGH.options ?? []), { id: 'fastMode', value: true }] },
    ]);
    // The switcher closes, the keyboard back on its chip, and the picker stays open.
    await expect.poll(switcher).toBeNull();
    await expect.poll(() => document.activeElement).toBe(speedChip());
    expect(panel()).not.toBeNull();
    // Both chips say it.
    expect(speedChip()?.getAttribute('aria-label')).toBe('Speed: Fast');
    expect(speedChip()?.querySelector('.cui-glyph-bolt')).not.toBeNull();
    expect(trigger(container).getAttribute('aria-label')).toBe(
      'Model: Opus 5.5, Reasoning High, Fast mode on',
    );
  });

  it('sets a speed with a press, which closes the switcher, the keyboard on its chip and the picker open; Standard back as `false`', async () => {
    const { told } = await switcherOpened();
    await userEvent.click(speeds()[1] as HTMLElement);
    expect(told.selections.at(-1)?.options).toEqual([
      { id: 'effort', value: 'high' },
      { id: 'fastMode', value: true },
    ]);
    await expect.poll(switcher).toBeNull();
    await expect.poll(() => document.activeElement).toBe(speedChip());
    expect(panel()).not.toBeNull();
    // Opened again, it is on the speed set.
    await userEvent.click(speedChip() as HTMLButtonElement);
    await expect.poll(switcher).not.toBeNull();
    expect(checked()).toEqual(['false', 'true']);
    await userEvent.click(speeds()[0] as HTMLElement);
    // Off is said, not left out, so a thread that ran fast stops.
    expect(told.selections.at(-1)?.options).toEqual([
      { id: 'effort', value: 'high' },
      { id: 'fastMode', value: false },
    ]);
    await expect.poll(() => speedChip()?.textContent).toBe('Standard');
  });

  it('shows a thread that runs fast as it runs, and says nothing of its Ultracode, which the model’s chip says', async () => {
    const running = {
      ...OPUS_HIGH,
      options: [
        ...(OPUS_HIGH.options ?? []),
        { id: 'fastMode', value: true },
        { id: 'ultracode', value: true },
      ],
    };
    const { container } = await switcherOpened({ first: running });
    expect(checked()).toEqual(['false', 'true']);
    expect(shownName()).toBe('Fast');
    expect(switcher()?.querySelector('[role="switch"]')).toBeNull();
    const chip = speedChip() as HTMLButtonElement;
    expect(chip.textContent).toBe('Fast');
    expect(chip.getAttribute('aria-label')).toBe('Speed: Fast');
    expect(chip.querySelector('.cui-glyph-bolt')).not.toBeNull();
    expect(chip.querySelector('.cui-glyph-workflow')).toBeNull();
    expect(workflowOn(container)).toBe(true);
    expect(trigger(container).getAttribute('aria-label')).toBe(
      'Model: Opus 5.5, Reasoning High, Fast mode on, Ultracode on',
    );
  });

  it('closes on Escape, the keyboard back on its chip, the picker still open and nothing changed', async () => {
    const { told } = await switcherOpened();
    await arrowTo('{ArrowRight}', () => speeds()[1]);
    await userEvent.keyboard('{Escape}');
    await expect.poll(switcher).toBeNull();
    await expect.poll(() => document.activeElement).toBe(speedChip());
    expect(panel()).not.toBeNull();
    expect(told.selections).toEqual([]);
  });

  it('leaves the picker where it is as a speed changes the width of its chip', async () => {
    // At its row's end, before Send, as a composer lays it out (the chip grows leftwards), with room
    // to its right, as a wide window has: the panel never meets the page's edge, which would hold it.
    const { container } = await render(
      <div style={{ display: 'flex', justifyContent: 'flex-end', padding: '520px 560px 0 0' }}>
        <Held told={newTold()} />
      </div>,
    );
    await userEvent.click(trigger(container));
    await expect.poll(() => panel()).not.toBeNull();
    await userEvent.click(speedChip() as HTMLButtonElement);
    await expect.poll(switcher).not.toBeNull();
    await frames();
    const before = (panel() as HTMLElement).getBoundingClientRect();
    await userEvent.click(speeds()[1] as HTMLElement);
    await expect.poll(switcher).toBeNull();
    // Fast draws a bolt on the model's chip, which sits at its row's end and so grows leftwards.
    await expect.poll(() => trigger(document.body).querySelector('.cui-glyph-bolt')).not.toBeNull();
    const fast = (panel() as HTMLElement).getBoundingClientRect();
    expect([fast.left, fast.right, fast.bottom]).toEqual([
      before.left,
      before.right,
      before.bottom,
    ]);
    await userEvent.click(speedChip() as HTMLButtonElement);
    await expect.poll(switcher).not.toBeNull();
    await userEvent.click(speeds()[0] as HTMLElement);
    await expect.poll(switcher).toBeNull();
    await expect.poll(() => trigger(document.body).querySelector('.cui-glyph-bolt')).toBeNull();
    const standard = (panel() as HTMLElement).getBoundingClientRect();
    expect([standard.left, standard.right, standard.bottom]).toEqual([
      before.left,
      before.right,
      before.bottom,
    ]);
  });

  it('closes on a press of the chosen speed, the keyboard on its chip and nothing changed', async () => {
    const { told } = await switcherOpened();
    await userEvent.click(speeds()[0] as HTMLElement);
    await expect.poll(switcher).toBeNull();
    await expect.poll(() => document.activeElement).toBe(speedChip());
    expect(panel()).not.toBeNull();
    expect(told.selections).toEqual([]);
  });

  it('closes on a press outside it, the picker still open', async () => {
    await switcherOpened();
    await userEvent.click(searchBox() as HTMLInputElement);
    await expect.poll(switcher).toBeNull();
    expect(panel()).not.toBeNull();
  });

  it('opens Learn more apart from the page, at the shown option’s page, its address its title', async () => {
    await switcherOpened();
    const link = learnMore() as HTMLAnchorElement;
    expect(link.getAttribute('target')).toBe('_blank');
    expect(link.getAttribute('rel')).toBe('noopener noreferrer');
    expect(link.getAttribute('title')).toBe(CLAUDE_FAST_DOCS);
    expect(page.getByRole('link', { name: 'Learn more about Standard' }).element()).toBe(link);
    // Only the shown option's link is there to press: the others are hidden.
    expect(
      [...document.querySelectorAll<HTMLElement>('.cui-speed-learn')].filter(
        (each) => getComputedStyle(each).visibility === 'visible',
      ),
    ).toEqual([link]);
  });

  it('keeps a speed’s words for its Learn more: the keyboard from a speed, the pointer from another', async () => {
    await switcherOpened();
    // The keyboard: to Fast, then Tab to its link, which is Fast's.
    await arrowTo('{ArrowRight}', () => speeds()[1]);
    await userEvent.keyboard('{Tab}');
    await expect.poll(() => document.activeElement).toBe(learnMore());
    expect(shownName()).toBe('Fast');
    expect(page.getByRole('link', { name: 'Learn more about Fast' }).element()).toBe(learnMore());
    // The pointer: over Standard, then down to the link, which stays Standard's.
    await userEvent.hover(speeds()[0] as HTMLElement);
    await expect.poll(shownName).toBe('Standard');
    await userEvent.hover(learnMore() as HTMLAnchorElement);
    expect(shownName()).toBe('Standard');
    expect(page.getByRole('link', { name: 'Learn more about Standard' }).element()).toBe(
      learnMore(),
    );
  });

  it('is a service tier’s choices for a harness that has tiers, with their words and pages', async () => {
    const { told, container } = await switcherOpened({
      providers: [TIERED_CODEX],
      first: { instanceId: CODEX.instanceId, model: 'gpt-6-astra' },
    });
    expect(switcher()?.querySelector('.cui-speed-heading')?.textContent).toBe('Speed');
    expect(speedChip()?.getAttribute('aria-label')).toBe('Speed: Standard');
    expect(speeds().map(speedName)).toEqual(['Standard', 'Fast', 'Ultrafast']);
    expect(speeds()[2]?.querySelector('.cui-glyph-bolt-ultra')).not.toBeNull();
    expect(shownWords()).toBe('Default speed.');
    expect(learnMore()?.getAttribute('href')).toBe(CODEX_SPEED_DOCS);
    await arrowTo('{ArrowRight}', () => speeds()[1]);
    expect(shownWords()).toBe('1.5x speed, more usage.');
    expect(learnMore()?.getAttribute('href')).toBe(`${CODEX_SPEED_DOCS}#fast-mode`);
    // The harness's own words come first.
    await arrowTo('{ArrowRight}', () => speeds()[2]);
    expect(shownWords()).toBe(
      'The fastest available responses for latency-sensitive work, with more usage.',
    );
    expect(learnMore()?.getAttribute('href')).toBe(`${CODEX_SPEED_DOCS}#ultrafast-mode`);
    await userEvent.keyboard('{Enter}');
    expect(told.selections.at(-1)?.options).toEqual([{ id: 'serviceTier', value: 'ultrafast' }]);
    await expect.poll(() => speedChip()?.textContent).toBe('Ultrafast');
    expect(trigger(container).querySelector('.cui-glyph-bolt-ultra')).not.toBeNull();
  });

  it('says a Pi provider’s tiers in its own words, with no page', async () => {
    await switcherOpened({
      providers: [TIERED_PI],
      first: { instanceId: TIERED_PI.instanceId, model: 'relay-large' },
    });
    expect(speeds().map(speedName)).toEqual(['Standard', 'Priority']);
    await arrowTo('{ArrowRight}', () => speeds()[1]);
    expect(shownWords()).toBe('Served ahead of the queue.');
    expect(document.querySelector('.cui-speed-learn')).toBeNull();
  });

  it('has no chip for a model that offers Ultracode and no speed: Ultracode is under the levels', async () => {
    await opened({
      providers: [ULTRACODE_ONLY],
      first: { instanceId: CLAUDE.instanceId, model: 'claude-opus-5-5-workflows' },
    });
    expect(speedChip()).toBeNull();
    // With no speed there is no foot.
    expect(document.querySelector('.cui-model-foot')).toBeNull();
    expect(levelsColumn()?.contains(ultracodeSwitch())).toBe(true);
  });

  it('has no chip for a model that offers neither, and goes when one is picked', async () => {
    await opened({ first: { instanceId: CLAUDE.instanceId, model: SONNET.slug } });
    expect(speedChip()).toBeNull();
    // With no speed there is no foot.
    expect(document.querySelector('.cui-model-foot')).toBeNull();
    await userEvent.click(document.querySelectorAll('.cui-model-row')[0] as HTMLElement);
    await expect.poll(speedChip).not.toBeNull();
    await userEvent.click(document.querySelectorAll('.cui-model-row')[1] as HTMLElement);
    await expect.poll(speedChip).toBeNull();
  });

  it('leaves the keyboard where it is as the picker opens', async () => {
    await opened();
    await expect.poll(() => document.activeElement).toBe(searchBox());
    expect(switcher()).toBeNull();
  });

  it('keeps its chip inside the foot in a narrow panel', async () => {
    await page.viewport(414, 800);
    try {
      await opened({ onRuntimeModeChange: async () => {} });
      const foot = (
        document.querySelector('.cui-model-foot') as HTMLElement
      ).getBoundingClientRect();
      const box = (speedChip() as HTMLElement).getBoundingClientRect();
      expect(box.left).toBeGreaterThanOrEqual(foot.left);
      expect(box.right).toBeLessThanOrEqual(foot.right);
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
    await userEvent.click(ultracodeSwitch() as HTMLButtonElement);
    await userEvent.click(speedChip() as HTMLButtonElement);
    await expect.poll(switcher).not.toBeNull();
    await userEvent.click(speeds()[1] as HTMLElement);
    await expect.poll(switcher).toBeNull();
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
        { id: 'ultracode', value: true },
        { id: 'fastMode', value: true },
      ],
    });
  });
});

/** The picker drawn, its panel closed. */
const renderHeld = (props: Partial<ModelPickerProps>, told: Told = newTold()) =>
  render(<Held {...props} told={told} />);

describe('the access mode', () => {
  it('is named beside the chip while the panel is closed, and is not in the panel', async () => {
    const { container } = await render(
      <Held onRuntimeModeChange={async () => {}} runtimeMode="auto" told={newTold()} />,
    );
    const access = container.querySelector<HTMLElement>('button.cui-model-access');
    expect(panel()).toBeNull();
    expect(access?.textContent).toBe('Auto');
    await userEvent.click(trigger(container));
    await expect.poll(panel).not.toBeNull();
    expect(panel()?.querySelector('.cui-model-access')).toBeNull();
  });

  it('is said, not offered, where the app cannot change it', async () => {
    await opened();
    const access = document.querySelector('.cui-model-access');
    expect(access?.tagName).toBe('SPAN');
    expect(access?.textContent).toContain('Supervised');
    expect(document.querySelector('button.cui-model-access')).toBeNull();
  });

  it('is the permissions switcher where the app can change it, of every mode the provider offers', async () => {
    const told = newTold();
    await renderHeld({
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
    // The switcher closes once the change is taken.
    await expect.poll(() => document.querySelector('.cui-permissions-popover')).toBeNull();
  });

  it("offers only the modes the thread's provider lists", async () => {
    await renderHeld({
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
    // Opus offers a speed, whose chip keeps the foot.
    expect(document.querySelector('.cui-model-foot .cui-speed-chip')).not.toBeNull();
  });

  it('leaves no foot where the app names none and the model offers no speed', async () => {
    await opened({
      runtimeMode: undefined,
      first: { instanceId: CLAUDE.instanceId, model: SONNET.slug },
    });
    expect(document.querySelector('.cui-model-foot')).toBeNull();
  });

  it('leaves no foot where the app names none and the model offers Ultracode alone', async () => {
    await opened({
      runtimeMode: undefined,
      providers: [ULTRACODE_ONLY],
      first: { instanceId: CLAUDE.instanceId, model: 'claude-opus-5-5-workflows' },
    });
    expect(document.querySelector('.cui-model-foot')).toBeNull();
    expect(ultracodeSwitch()).not.toBeNull();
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

  it("draws Ultracode in the Thinking Level column in both appearances, from the page's theme", async () => {
    const ultracodeIn = async (appearance: Appearance) => {
      const first = {
        ...OPUS_HIGH,
        options: [...(OPUS_HIGH.options ?? []), { id: 'ultracode', value: true }],
      };
      const { container } = await render(<Held first={first} told={newTold()} />, { appearance });
      await userEvent.click(trigger(container));
      await expect.poll(panel).not.toBeNull();
      await frames();
      const colorOf = (selector: string, property: 'color' | 'borderTopColor' = 'color') =>
        getComputedStyle(document.querySelector(selector) as HTMLElement)[property];
      const drawn = {
        label: colorOf('.cui-model-ultracode-label'),
        words: colorOf('.cui-model-ultracode-words'),
        link: colorOf('.cui-model-ultracode-learn'),
        rule: colorOf('.cui-model-levels-rule', 'borderTopColor'),
        background: getComputedStyle(panel() as HTMLElement).backgroundColor,
      };
      await userEvent.keyboard('{Escape}');
      await expect.poll(panel).toBeNull();
      return drawn;
    };
    const light = await ultracodeIn('light');
    const dark = await ultracodeIn('dark');
    expect(luminance(light.background)).toBeGreaterThan(0.8);
    expect(luminance(dark.background)).toBeLessThan(0.1);
    expect(luminance(light.label)).toBeLessThan(0.2);
    expect(luminance(dark.label)).toBeGreaterThan(0.6);
    // The words are muted: between the label and the page, and still readable.
    expect(luminance(light.words)).toBeGreaterThan(luminance(light.label));
    expect(luminance(light.words)).toBeLessThan(0.3);
    expect(luminance(dark.words)).toBeLessThan(luminance(dark.label));
    expect(luminance(dark.words)).toBeGreaterThan(0.2);
    // The link is the accent's text, readable on each page.
    expect(luminance(light.link)).toBeLessThan(0.3);
    expect(luminance(dark.link)).toBeGreaterThan(0.2);
    // The divider is drawn in both.
    expect(light.rule).not.toBe('rgba(0, 0, 0, 0)');
    expect(dark.rule).not.toBe('rgba(0, 0, 0, 0)');
  });

  it("draws the speed switcher in both appearances, from the page's theme", async () => {
    const switcherIn = async (appearance: Appearance) => {
      const { container } = await render(<Held told={newTold()} />, { appearance });
      await userEvent.click(trigger(container));
      await expect.poll(panel).not.toBeNull();
      await userEvent.click(speedChip() as HTMLButtonElement);
      await expect.poll(switcher).not.toBeNull();
      await frames();
      const drawn = {
        name: getComputedStyle(shownOption()?.querySelector('.cui-speed-name') as HTMLElement)
          .color,
        link: getComputedStyle(learnMore() as HTMLElement).color,
        background: getComputedStyle(switcher() as HTMLElement).backgroundColor,
        filled: getComputedStyle(
          (switcher() as HTMLElement).querySelector('.rt-SegmentedControlIndicator') as HTMLElement,
          '::before',
        ).backgroundColor,
      };
      await userEvent.keyboard('{Escape}');
      await expect.poll(switcher).toBeNull();
      await userEvent.keyboard('{Escape}');
      await expect.poll(panel).toBeNull();
      return drawn;
    };
    const light = await switcherIn('light');
    const dark = await switcherIn('dark');
    expect(luminance(light.name)).toBeLessThan(0.2);
    expect(luminance(light.background)).toBeGreaterThan(0.8);
    expect(luminance(dark.name)).toBeGreaterThan(0.6);
    expect(luminance(dark.background)).toBeLessThan(0.1);
    // The link is the accent's text, readable on each page.
    expect(luminance(light.link)).toBeLessThan(0.3);
    expect(luminance(dark.link)).toBeGreaterThan(0.2);
    // The chosen speed is filled in both.
    expect(light.filled).not.toBe('rgba(0, 0, 0, 0)');
    expect(dark.filled).not.toBe('rgba(0, 0, 0, 0)');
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
