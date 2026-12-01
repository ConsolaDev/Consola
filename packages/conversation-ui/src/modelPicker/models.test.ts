/**
 * What the model picker reads and makes, with no view: a model's thinking levels, its speed and
 * Ultracode, and the selection a pick makes (the level and modes kept where the new model offers
 * them), the list a tab shows, a search, favourites as an app reads them back, and the shortcut's
 * key.
 */
import { REASONING_EFFORT_OPTION_IDS } from '@consola/conversation-client/state/thread-execution';
import { describe, expect, it } from 'vite-plus/test';

import {
  CLAUDE,
  CLAUDE_INSTANCE,
  CODEX,
  HAIKU,
  OLD_OPUS,
  OPUS,
  OPUS_HIGH,
  SONNET,
} from '../testing/models.ts';
import type { ModelPickerModel } from './models.ts';
import {
  currentLevel,
  currentSpeed,
  FAVOURITES_KEPT,
  isFavourite,
  jumpIndexOf,
  listedModels,
  matchesSearch,
  modelFavouritesOf,
  modelModesOf,
  modesWords,
  REASONING_OPTION_IDS,
  rowOf,
  shortNameOf,
  thinkingLevelsOf,
  toggledFavourite,
  withModel,
  withOption,
} from './models.ts';

describe('a model’s thinking levels', () => {
  it('are its reasoning option’s choices, with the one the selection names', () => {
    const levels = thinkingLevelsOf(OPUS, OPUS_HIGH);
    expect(levels?.id).toBe('effort');
    expect(levels?.levels.map((level) => level.label)).toEqual([
      'Default',
      'Low',
      'Medium',
      'High',
      'Extra High',
    ]);
    expect(levels?.current).toBe('high');
    expect(levels && currentLevel(levels)?.label).toBe('High');
  });

  it('fall back to the model’s default when the selection names another model or no level', () => {
    expect(thinkingLevelsOf(SONNET, OPUS_HIGH)?.current).toBe('default');
    expect(thinkingLevelsOf(OPUS, { model: OPUS.slug })?.current).toBe('default');
  });

  it('are none for a model that offers none', () => {
    expect(thinkingLevelsOf(HAIKU, OPUS_HIGH)).toBeNull();
    expect(
      thinkingLevelsOf(
        {
          slug: 'fast',
          name: 'Fast',
          capabilities: {
            optionDescriptors: [{ id: 'fastMode', label: 'Fast', type: 'boolean' }],
          },
        },
        null,
      ),
    ).toBeNull();
  });

  it('are read under the ids conversation-client knows as reasoning, and thinking', () => {
    expect([...REASONING_OPTION_IDS].sort()).toEqual(
      [...REASONING_EFFORT_OPTION_IDS, 'thinking'].sort(),
    );
    const marked = thinkingLevelsOf(
      {
        slug: 'agent',
        name: 'An agent',
        capabilities: {
          optionDescriptors: [
            {
              id: 'thought',
              label: 'Thought',
              type: 'select',
              role: 'reasoning',
              options: [
                { id: 'little', label: 'Little' },
                { id: 'lots', label: 'Lots', isDefault: true },
              ],
            },
          ],
        },
      },
      null,
    );
    expect(marked?.current).toBe('lots');
  });
});

/** Codex's model with service tiers, as `CodexProvider` lists one. */
const TIERED: ModelPickerModel = {
  slug: 'gpt-6-astra',
  name: 'GPT-6 Astra',
  capabilities: {
    optionDescriptors: [
      {
        id: 'serviceTier',
        label: 'Service Tier',
        type: 'select',
        options: [
          { id: 'default', label: 'Standard', isDefault: true },
          { id: 'priority', label: 'Fast' },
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
};

describe('a model’s speed and Ultracode', () => {
  it('are Claude’s Fast mode as Standard or Fast, and its Ultracode, off by default', () => {
    const modes = modelModesOf(OPUS, OPUS_HIGH);
    expect(modes?.speed).toEqual({
      id: 'fastMode',
      label: 'Fast Mode',
      choices: [
        { value: false, label: 'Standard', bolt: null },
        { value: true, label: 'Fast', bolt: 'fast' },
      ],
      current: false,
    });
    expect(modes?.ultracode).toEqual({ id: 'ultracode', label: 'Ultracode', on: false });
    expect(modesWords(modes ?? null)).toEqual([]);
  });

  it('follow what the selection chose', () => {
    const chosen = withOption(withOption(OPUS_HIGH, 'fastMode', true), 'ultracode', true);
    const modes = modelModesOf(OPUS, chosen);
    expect(modes?.speed && currentSpeed(modes.speed)?.label).toBe('Fast');
    expect(modes?.ultracode?.on).toBe(true);
    expect(modesWords(modes ?? null)).toEqual(['Fast mode on', 'Ultracode on']);
  });

  it('read Ultracode on from a thread that kept it as a level, as Claude’s older catalog had it', () => {
    const legacy = { model: OPUS.slug, options: [{ id: 'effort', value: 'ultracode' }] };
    expect(modelModesOf(OPUS, legacy)?.ultracode?.on).toBe(true);
  });

  it('are a service tier’s choices, with a bolt on Fast and Ultrafast and their words', () => {
    const speed = modelModesOf(TIERED, null)?.speed;
    expect(speed?.id).toBe('serviceTier');
    expect(speed?.current).toBe('default');
    expect(speed?.choices).toEqual([
      { value: 'default', label: 'Standard', bolt: null },
      { value: 'priority', label: 'Fast', bolt: 'fast' },
      {
        value: 'ultrafast',
        label: 'Ultrafast',
        bolt: 'ultrafast',
        description: 'The fastest available responses for latency-sensitive work, with more usage.',
      },
    ]);
    expect(
      modesWords(
        modelModesOf(TIERED, {
          model: TIERED.slug,
          options: [{ id: 'serviceTier', value: 'ultrafast' }],
        }),
      ),
    ).toEqual(['Ultrafast mode on']);
  });

  it('are none for a model that offers neither, nor for the selection of another model', () => {
    expect(modelModesOf(SONNET, OPUS_HIGH)).toBeNull();
    expect(modelModesOf(HAIKU, OPUS_HIGH)).toBeNull();
    const fast = withOption(OPUS_HIGH, 'fastMode', true);
    expect(modelModesOf(OPUS, { ...fast, model: SONNET.slug })?.speed?.current).toBe(false);
  });
});

describe('a pick', () => {
  it('of another model keeps the thinking level where the new model offers it', () => {
    expect(withModel(CLAUDE, OPUS_HIGH, SONNET.slug)).toEqual({
      instanceId: CLAUDE_INSTANCE,
      model: SONNET.slug,
      options: [{ id: 'effort', value: 'high' }],
    });
  });

  it('drops a level the new model does not offer, or any option of a model with none', () => {
    const extra = withOption(OPUS_HIGH, 'effort', 'xhigh');
    expect(withModel(CLAUDE, extra, SONNET.slug)).toEqual({
      instanceId: CLAUDE_INSTANCE,
      model: SONNET.slug,
    });
    expect(withModel(CLAUDE, OPUS_HIGH, HAIKU.slug)).toEqual({
      instanceId: CLAUDE_INSTANCE,
      model: HAIKU.slug,
    });
  });

  it('of another model keeps Fast mode where the new model offers it, and drops it where not', () => {
    const fast = withOption(OPUS_HIGH, 'fastMode', true);
    const opusFive = { ...OPUS, slug: 'claude-opus-5' };
    const both = { ...CLAUDE, models: [...CLAUDE.models, opusFive] };
    expect(withModel(both, fast, opusFive.slug).options).toEqual(fast.options);
    expect(withModel(CLAUDE, fast, SONNET.slug).options).toEqual([{ id: 'effort', value: 'high' }]);
  });

  it('of the model already picked changes nothing', () => {
    expect(withModel(CLAUDE, OPUS_HIGH, OPUS.slug)).toBe(OPUS_HIGH);
  });

  it('of a level sets that option alone', () => {
    expect(withOption(OPUS_HIGH, 'effort', 'low')).toEqual({
      ...OPUS_HIGH,
      options: [{ id: 'effort', value: 'low' }],
    });
  });
});

describe('the list', () => {
  it('leaves older models out, but for the one picked', () => {
    const slugs = (selection: typeof OPUS_HIGH) =>
      listedModels(CLAUDE, selection).map((row) => row.model.slug);
    expect(slugs(OPUS_HIGH)).toEqual([OPUS.slug, SONNET.slug, HAIKU.slug]);
    expect(slugs({ instanceId: CLAUDE_INSTANCE, model: OLD_OPUS.slug })).toContain(OLD_OPUS.slug);
  });

  it('finds a model by every word searched, in its name, short name or slug', () => {
    const row = { provider: CLAUDE, model: OPUS };
    expect(matchesSearch(row, 'opus')).toBe(true);
    expect(matchesSearch(row, 'OPUS 5.5')).toBe(true);
    expect(matchesSearch(row, 'claude-opus')).toBe(true);
    expect(matchesSearch(row, 'opus sonnet')).toBe(false);
    expect(matchesSearch(row, '   ')).toBe(true);
  });

  it('names a model in a few words, as its harness names its families', () => {
    expect(shortNameOf(OPUS, CLAUDE.driver)).toBe('Opus 5.5');
    expect(shortNameOf(CODEX.models[0] ?? OPUS, CODEX.driver)).toBe('6 Astra');
  });

  it('finds the row a selection names, on its own instance only', () => {
    expect(rowOf([CLAUDE, CODEX], OPUS_HIGH)?.model).toBe(OPUS);
    expect(rowOf([CODEX], OPUS_HIGH)).toBeNull();
  });
});

describe('the favourites', () => {
  const opus = { provider: CLAUDE, model: OPUS };

  it('star a model by its harness and slug, and unstar it', () => {
    const starred = toggledFavourite([], opus);
    expect(starred).toEqual([{ driver: 'claudeAgent', model: OPUS.slug }]);
    expect(isFavourite(starred, opus)).toBe(true);
    expect(toggledFavourite(starred, opus)).toEqual([]);
  });

  it('read back from an app’s storage only as well-formed entries, each once', () => {
    expect(modelFavouritesOf('nope')).toEqual([]);
    expect(
      modelFavouritesOf([
        { driver: 'claudeAgent', model: OPUS.slug },
        { driver: 'claudeAgent', model: OPUS.slug },
        { driver: 'codex' },
        { driver: '', model: 'x' },
        null,
        'claude-opus-5-5',
        { driver: 'codex', model: 'gpt-6-astra', extra: true },
      ]),
    ).toEqual([
      { driver: 'claudeAgent', model: OPUS.slug },
      { driver: 'codex', model: 'gpt-6-astra' },
    ]);
    const many = Array.from({ length: FAVOURITES_KEPT + 5 }, (_, index) => ({
      driver: 'claudeAgent',
      model: `model-${index}`,
    }));
    const kept = modelFavouritesOf(many);
    expect(kept).toHaveLength(FAVOURITES_KEPT);
    expect(kept.at(-1)?.model).toBe(`model-${FAVOURITES_KEPT + 4}`);
  });
});

describe('the shortcut', () => {
  const key = (key: string, more: Partial<Parameters<typeof jumpIndexOf>[0]> = {}) => ({
    key,
    metaKey: true,
    ctrlKey: false,
    altKey: false,
    shiftKey: false,
    ...more,
  });

  it('is ⌘ or Ctrl with a digit from 1 to 9', () => {
    expect(jumpIndexOf(key('1'))).toBe(0);
    expect(jumpIndexOf(key('9', { metaKey: false, ctrlKey: true }))).toBe(8);
    expect(jumpIndexOf(key('!', { code: 'Digit1' }))).toBe(0);
  });

  it('is nothing else', () => {
    expect(jumpIndexOf(key('0'))).toBeNull();
    expect(jumpIndexOf(key('1', { metaKey: false }))).toBeNull();
    expect(jumpIndexOf(key('1', { shiftKey: true }))).toBeNull();
    expect(jumpIndexOf(key('1', { altKey: true }))).toBeNull();
    expect(jumpIndexOf(key('a'))).toBeNull();
  });
});
