/**
 * The speed and mode switcher's words: its heading for what a model offers, its chip's name, and
 * what it says of each speed and of Ultracode, from the harness's own words first, else its CLI's
 * docs (with their page), and nothing of another product's docs for a harness they are not about.
 */
import { ProviderDriverKind } from '@consola/conversation';
import { describe, expect, it } from 'vite-plus/test';

import { OPUS, OPUS_HIGH } from '../testing/models.ts';
import {
  MODE_DOCS,
  MODES_TIMING,
  modesChipName,
  modesHeading,
  speedWords,
  ultracodeWords,
} from './modes.ts';
import { modelModesOf, withOption } from './models.ts';
import type { ModelModes, ModelSpeed } from './models.ts';

const CLAUDE_DRIVER = ProviderDriverKind.make('claudeAgent');
const CODEX_DRIVER = ProviderDriverKind.make('codex');
const PI_DRIVER = ProviderDriverKind.make('pi');

const opusModes = (options: ReadonlyArray<{ id: string; value: boolean }> = []): ModelModes => {
  const selection = options.reduce(
    (chosen, option) => withOption(chosen, option.id, option.value),
    OPUS_HIGH,
  );
  const modes = modelModesOf(OPUS, selection);
  if (modes === null) throw new Error('Opus offers its speed and Ultracode');
  return modes;
};

/** A service tier as Codex's catalog lists one, or as a Pi provider advertises one. */
const TIERS: ModelSpeed = {
  id: 'serviceTier',
  label: 'Service Tier',
  choices: [
    { value: 'default', label: 'Standard', bolt: null },
    { value: 'priority', label: 'Fast', bolt: 'fast', description: '1.5x speed, increased usage' },
    { value: 'ultrafast', label: 'Ultrafast', bolt: 'ultrafast' },
    { value: 'flex', label: 'Flex', bolt: null, description: 'Lower-cost asynchronous routing.' },
  ],
  current: 'default',
};
const choice = (value: string) => {
  const found = TIERS.choices.find((each) => each.value === value);
  if (found === undefined) throw new Error(`No tier ${value}`);
  return found;
};

describe('the heading', () => {
  it('names what the model offers: both, the speed alone, or Ultracode alone', () => {
    const both = opusModes();
    expect(modesHeading(both)).toBe('Speed & mode');
    expect(modesHeading({ ...both, ultracode: null })).toBe('Speed');
    expect(modesHeading({ ...both, speed: null })).toBe('Mode');
  });
});

describe('the chip’s name', () => {
  it('says the speed chosen and whether Ultracode is on', () => {
    expect(modesChipName(opusModes())).toBe('Speed and mode: Standard, Ultracode off');
    expect(
      modesChipName(
        opusModes([
          { id: 'fastMode', value: true },
          { id: 'ultracode', value: true },
        ]),
      ),
    ).toBe('Speed and mode: Fast, Ultracode on');
  });

  it('says only what the model offers', () => {
    expect(modesChipName({ speed: { ...TIERS, current: 'ultrafast' }, ultracode: null })).toBe(
      'Speed: Ultrafast',
    );
    expect(modesChipName({ ...opusModes([{ id: 'ultracode', value: true }]), speed: null })).toBe(
      'Mode: Ultracode on',
    );
  });
});

describe('Claude’s words', () => {
  it('say Standard and Fast from Claude Code’s fast mode page, and link there', () => {
    const { speed } = opusModes();
    if (speed === null) throw new Error('Opus offers a speed');
    const [standard, fast] = speed.choices.map((each) => speedWords(CLAUDE_DRIVER, speed, each));
    expect(standard).toEqual({
      name: 'Standard',
      description: 'Standard speed and pricing.',
      href: 'https://code.claude.com/docs/en/fast-mode',
    });
    expect(fast).toEqual({
      name: 'Fast',
      description: 'Up to 2.5x faster at a higher cost per token. Subscriptions use usage credits.',
      href: 'https://code.claude.com/docs/en/fast-mode',
    });
  });

  it('say Ultracode from the dynamic workflows page, at its section on Ultracode', () => {
    const toggle = opusModes().ultracode;
    if (toggle === null) throw new Error('Opus offers Ultracode');
    expect(ultracodeWords(CLAUDE_DRIVER, toggle)).toEqual({
      name: 'Ultracode',
      description: 'Claude plans a workflow for each substantive task, using more tokens and time.',
      href: 'https://code.claude.com/docs/en/workflows#let-claude-decide-with-ultracode',
    });
  });
});

describe('Codex’s words', () => {
  const speed = 'https://learn.chatgpt.com/docs/agent-configuration/speed';

  it('are its catalog’s own where it gives some, with the speed page’s section', () => {
    expect(speedWords(CODEX_DRIVER, TIERS, choice('priority'))).toEqual({
      name: 'Fast',
      description: '1.5x speed, increased usage',
      href: `${speed}#fast-mode`,
    });
  });

  it('are the speed page’s where the catalog gives none', () => {
    expect(speedWords(CODEX_DRIVER, TIERS, choice('default'))).toEqual({
      name: 'Standard',
      description: 'Default speed.',
      href: speed,
    });
    expect(speedWords(CODEX_DRIVER, TIERS, choice('ultrafast'))).toEqual({
      name: 'Ultrafast',
      description: 'The fastest available responses for latency-sensitive work.',
      href: `${speed}#ultrafast-mode`,
    });
  });

  it('link nowhere for a tier no speed page covers', () => {
    expect(speedWords(CODEX_DRIVER, TIERS, choice('flex'))).toEqual({
      name: 'Flex',
      description: 'Lower-cost asynchronous routing.',
    });
  });
});

describe('another harness’s words', () => {
  it('are its provider’s own alone: no other product’s docs or link, for the same ids', () => {
    expect(speedWords(PI_DRIVER, TIERS, choice('priority'))).toEqual({
      name: 'Fast',
      description: '1.5x speed, increased usage',
    });
    expect(speedWords(PI_DRIVER, TIERS, choice('ultrafast'))).toEqual({ name: 'Ultrafast' });
    const toggle = opusModes().ultracode;
    if (toggle === null) throw new Error('Opus offers Ultracode');
    expect(ultracodeWords(PI_DRIVER, toggle)).toEqual({ name: 'Ultracode' });
  });

  it('are never what a record’s prototype answers', () => {
    const odd = ProviderDriverKind.make('constructor');
    expect(speedWords(odd, TIERS, choice('default'))).toEqual({ name: 'Standard' });
    expect(
      speedWords(CLAUDE_DRIVER, { ...TIERS, id: 'toString' }, choice('default')).href,
    ).toBeUndefined();
  });
});

describe('the docs', () => {
  it('are every one a page of its CLI’s own docs, over https', () => {
    const hosts = new Map([
      ['claudeAgent', 'code.claude.com'],
      ['codex', 'learn.chatgpt.com'],
    ]);
    for (const [driver, docs] of Object.entries(MODE_DOCS)) {
      for (const doc of Object.values(docs)) {
        const address = new URL(doc.href);
        expect(address.protocol).toBe('https:');
        expect(address.host).toBe(hosts.get(driver));
        expect(doc.description.length).toBeGreaterThan(0);
      }
    }
  });

  it('say a change applies from the next message', () => {
    expect(MODES_TIMING).toBe('A change applies from the next message.');
  });
});
