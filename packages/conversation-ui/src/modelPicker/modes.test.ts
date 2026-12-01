/**
 * The words of the speed switcher and the Ultracode row: the switcher's heading and its chip's
 * name, and what each says of each speed and of Ultracode, from the harness's own words first,
 * else its CLI's docs (with their page), and nothing of another product's docs for a harness they
 * are not about.
 */
import { ProviderDriverKind } from '@consola/conversation';
import { describe, expect, it } from 'vite-plus/test';

import { OPUS, OPUS_HIGH } from '../testing/models.ts';
import {
  MODE_DOCS,
  MODES_TIMING,
  SPEED_LABEL,
  speedChipName,
  speedWords,
  ultracodeWords,
} from './modes.ts';
import { modelModesOf, withOption } from './models.ts';
import type { ModelModes, ModelSpeed, SpeedChoice } from './models.ts';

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

/**
 * A service tier as Codex's harness lists one (`@consola/harness-codex`'s `CodexProvider`, its
 * Fast and Ultrafast in the words it gives them), or as a Pi provider advertises one.
 */
const TIERS: ModelSpeed = {
  id: 'serviceTier',
  label: 'Service Tier',
  choices: [
    { value: 'default', label: 'Standard', bolt: null },
    { value: 'priority', label: 'Fast', bolt: 'fast', description: '1.5x speed, more usage.' },
    {
      value: 'ultrafast',
      label: 'Ultrafast',
      bolt: 'ultrafast',
      description: 'The fastest available responses for latency-sensitive work, with more usage.',
    },
    { value: 'flex', label: 'Flex', bolt: null, description: 'Lower-cost asynchronous routing.' },
  ],
  current: 'default',
};
/** Ultrafast as a harness that gives it no words lists it. */
const BARE_ULTRAFAST: SpeedChoice = { value: 'ultrafast', label: 'Ultrafast', bolt: 'ultrafast' };
const choice = (value: string) => {
  const found = TIERS.choices.find((each) => each.value === value);
  if (found === undefined) throw new Error(`No tier ${value}`);
  return found;
};

describe('the speed switcher’s chip', () => {
  /** Opus's speed, with the options given set on its selection. */
  const opusSpeed = (options: ReadonlyArray<{ id: string; value: boolean }> = []): ModelSpeed => {
    const { speed } = opusModes(options);
    if (speed === null) throw new Error('Opus offers a speed');
    return speed;
  };

  it('is named by the heading and the speed chosen, and never by Ultracode', () => {
    expect(SPEED_LABEL).toBe('Speed');
    expect(speedChipName(opusSpeed())).toBe('Speed: Standard');
    expect(
      speedChipName(
        opusSpeed([
          { id: 'fastMode', value: true },
          { id: 'ultracode', value: true },
        ]),
      ),
    ).toBe('Speed: Fast');
  });

  it('names a service tier’s choice, or says none is chosen', () => {
    expect(speedChipName({ ...TIERS, current: 'ultrafast' })).toBe('Speed: Ultrafast');
    expect(speedChipName({ ...TIERS, current: undefined })).toBe('Speed: none chosen');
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
      description: 'Plans workflows; uses more tokens.',
      href: 'https://code.claude.com/docs/en/workflows#let-claude-decide-with-ultracode',
    });
  });
});

describe('Codex’s words', () => {
  const speed = 'https://learn.chatgpt.com/docs/agent-configuration/speed';

  it('are its harness’s own where it gives some, with the speed page’s section', () => {
    // Fast and Ultrafast say what they use in one word: "more usage".
    expect(speedWords(CODEX_DRIVER, TIERS, choice('priority'))).toEqual({
      name: 'Fast',
      description: '1.5x speed, more usage.',
      href: `${speed}#fast-mode`,
    });
    expect(speedWords(CODEX_DRIVER, TIERS, choice('ultrafast'))).toEqual({
      name: 'Ultrafast',
      description: 'The fastest available responses for latency-sensitive work, with more usage.',
      href: `${speed}#ultrafast-mode`,
    });
  });

  it('are the speed page’s where the harness gives none', () => {
    expect(speedWords(CODEX_DRIVER, TIERS, choice('default'))).toEqual({
      name: 'Standard',
      description: 'Default speed.',
      href: speed,
    });
    expect(speedWords(CODEX_DRIVER, TIERS, BARE_ULTRAFAST)).toEqual({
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
      description: '1.5x speed, more usage.',
    });
    expect(speedWords(PI_DRIVER, TIERS, BARE_ULTRAFAST)).toEqual({ name: 'Ultrafast' });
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
