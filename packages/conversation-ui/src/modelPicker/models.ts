/**
 * What the model picker reads and makes, with no view: the models it offers, a model's short name,
 * thinking levels, speed and Ultracode, the selection a pick makes, a search and the person's
 * favourites (the access mode's words are `permissions.ts`'). The picker (`ModelPicker.tsx`) draws
 * over these, and an app may call them too (to say which model runs, or to check what it keeps).
 */
import type {
  ModelSelection,
  ProviderDriverKind,
  ProviderInstanceId,
  ProviderOptionSelection,
  RuntimeMode,
} from '@consola/conversation';
import { resolveModelShortName } from '@consola/conversation-client/provider-clients';
import type { ModelCapabilities, ProviderOptionDescriptor } from '@consola/harness-core';
import {
  getProviderOptionCurrentValue,
  getProviderOptionDescriptors,
} from '@consola/harness-core/shared/model';

/**
 * A model as the picker reads it: the host's `ServerProviderModel` (its provider list, from the
 * config the session's host serves) is one.
 */
export interface ModelPickerModel {
  readonly slug: string;
  readonly name: string;
  readonly shortName?: string | undefined;
  /** An older model: listed only while it is the one picked. */
  readonly isLegacy?: boolean | undefined;
  /** What can be chosen besides the model, its thinking level among them. */
  readonly capabilities?: ModelCapabilities | null | undefined;
}

/**
 * A provider instance and its models, as the picker offers them: the host's `ServerProvider` is
 * one. A session keeps its harness, so an app hands in the thread's own instance alone.
 */
export interface ModelPickerProvider {
  readonly instanceId: ProviderInstanceId;
  readonly driver: ProviderDriverKind;
  readonly displayName?: string | undefined;
  readonly models: readonly ModelPickerModel[];
  /** The access modes its harness offers; none listed offers every mode, as t3 reads it. */
  readonly supportedRuntimeModes?: readonly RuntimeMode[] | undefined;
}

/** A model the person starred, by its harness's driver and slug, so it holds in every session. */
export interface ModelFavourite {
  readonly driver: string;
  readonly model: string;
}

/** One model listed: the provider it runs on, and itself. */
export interface ModelRow {
  readonly provider: ModelPickerProvider;
  readonly model: ModelPickerModel;
}

/** One thinking level of a model, as its option's choice says it. */
export interface ThinkingLevel {
  readonly value: string | boolean;
  readonly label: string;
  readonly description?: string;
  readonly isDefault: boolean;
}

/** A model's thinking levels: the option that holds them, and the one chosen. */
export interface ThinkingLevels {
  /** The option's id, which the selection names (`effort`, `reasoningEffort`…). */
  readonly id: string;
  readonly label: string;
  readonly levels: readonly ThinkingLevel[];
  /** The level the selection says, else the model's own default; undefined when neither does. */
  readonly current: string | boolean | undefined;
}

/**
 * The ids an option holds a model's reasoning under, as `conversation-client`'s
 * `REASONING_EFFORT_OPTION_IDS` lists them (a test holds them equal), and `thinking`; an agent may
 * also mark its own with `role: 'reasoning'`.
 */
export const REASONING_OPTION_IDS: ReadonlySet<string> = new Set([
  'reasoningEffort',
  'effort',
  'reasoning',
  'variant',
  'reasoning_effort',
  'thinking_level',
  'thought_level',
  'thinking',
]);

/** How many models a shortcut picks (⌘1 to ⌘9). */
export const JUMP_KEYS = 9;

/** The model `selection` names among `providers`, with its provider, or null. */
export function rowOf(
  providers: readonly ModelPickerProvider[],
  selection: Pick<ModelSelection, 'instanceId' | 'model'>,
): ModelRow | null {
  const provider = providers.find((each) => each.instanceId === selection.instanceId);
  const model = provider?.models.find((each) => each.slug === selection.model);
  return provider && model ? { provider, model } : null;
}

/** The key a row is known by in a list: its instance and slug. */
export const rowKey = (row: ModelRow): string =>
  `${row.provider.instanceId}\u0000${row.model.slug}`;

/** A model's name in a few words ("Opus 5.5"), as its harness names its families; else its name. */
export function shortNameOf(model: ModelPickerModel, driver: ProviderDriverKind): string {
  return resolveModelShortName(model, driver) ?? model.name;
}

/** The models a provider's tab lists: every one but older models, unless one is picked. */
export function listedModels(
  provider: ModelPickerProvider,
  selection: Pick<ModelSelection, 'instanceId' | 'model'>,
): ModelRow[] {
  return provider.models
    .filter(
      (model) =>
        model.isLegacy !== true ||
        (selection.instanceId === provider.instanceId && selection.model === model.slug),
    )
    .map((model) => ({ provider, model }));
}

/** Whether `row` holds every word of `query` in its name, short name or slug, ignoring case. */
export function matchesSearch(row: ModelRow, query: string): boolean {
  const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length === 0) return true;
  const text = [row.model.name, row.model.slug, shortNameOf(row.model, row.provider.driver)]
    .join(' ')
    .toLowerCase();
  return words.every((word) => text.includes(word));
}

/** Whether the person starred `row`'s model. */
export function isFavourite(favourites: readonly ModelFavourite[], row: ModelRow): boolean {
  return favourites.some(
    (each) => each.driver === row.provider.driver && each.model === row.model.slug,
  );
}

/** The favourites with `row`'s model starred, or unstarred when it was. */
export function toggledFavourite(
  favourites: readonly ModelFavourite[],
  row: ModelRow,
): ModelFavourite[] {
  return isFavourite(favourites, row)
    ? favourites.filter(
        (each) => !(each.driver === row.provider.driver && each.model === row.model.slug),
      )
    : [...favourites, { driver: row.provider.driver, model: row.model.slug }];
}

/** How many favourites an app keeps: the newest, past this. */
export const FAVOURITES_KEPT = 50;

/**
 * Favourites as an app reads them back from its storage: only well-formed entries, each once, at
 * most `FAVOURITES_KEPT`; anything else is none.
 */
export function modelFavouritesOf(value: unknown): ModelFavourite[] {
  if (!Array.isArray(value)) return [];
  const kept: ModelFavourite[] = [];
  for (const entry of value as unknown[]) {
    if (typeof entry !== 'object' || entry === null) continue;
    const { driver, model } = entry as Record<string, unknown>;
    if (typeof driver !== 'string' || typeof model !== 'string') continue;
    if (driver.length === 0 || model.length === 0) continue;
    if (kept.some((each) => each.driver === driver && each.model === model)) continue;
    kept.push({ driver, model });
  }
  return kept.slice(-FAVOURITES_KEPT);
}

const isReasoning = (descriptor: ProviderOptionDescriptor): boolean =>
  (descriptor.type === 'select' && descriptor.role === 'reasoning') ||
  REASONING_OPTION_IDS.has(descriptor.id);

/**
 * The thinking levels `model` offers, with the one `selection` chose (its options, when it names
 * this model), else the model's default; null for a model that offers none.
 */
export function thinkingLevelsOf(
  model: ModelPickerModel,
  selection: Pick<ModelSelection, 'model' | 'options'> | null,
): ThinkingLevels | null {
  const caps = model.capabilities;
  if (caps === null || caps === undefined) return null;
  const descriptor = getProviderOptionDescriptors({
    caps,
    selections: selection?.model === model.slug ? selection.options : undefined,
  }).find(isReasoning);
  if (descriptor === undefined) return null;
  if (descriptor.type === 'boolean') {
    return {
      id: descriptor.id,
      label: descriptor.label,
      levels: [
        { value: true, label: 'On', isDefault: false },
        { value: false, label: 'Off', isDefault: false },
      ],
      current: descriptor.currentValue ?? false,
    };
  }
  const levels = descriptor.options
    .filter((option) => descriptor.promptInjectedValues?.includes(option.id) !== true)
    .map(
      (option): ThinkingLevel => ({
        value: option.id,
        label: option.label,
        isDefault: option.isDefault === true,
        ...(option.description === undefined ? {} : { description: option.description }),
      }),
    );
  if (levels.length === 0) return null;
  return {
    id: descriptor.id,
    label: descriptor.label,
    levels,
    current: getProviderOptionCurrentValue(descriptor),
  };
}

/** The level of `levels` that is chosen, or undefined. */
export const currentLevel = (levels: ThinkingLevels): ThinkingLevel | undefined =>
  levels.levels.find((level) => level.value === levels.current);

/**
 * The ids of the options drawn apart from the thinking levels, as t3's `splitSpeed` reads them: a
 * service tier (Codex's) and a fast toggle (Claude's Fast mode), the speed, in the picker's foot;
 * and Ultracode (Claude's), under the levels, as the Claude app's Effort menu has it. Any harness
 * that declares one gets the control.
 */
export const SERVICE_TIER_OPTION_ID = 'serviceTier';
export const FAST_MODE_OPTION_ID = 'fastMode';
export const ULTRACODE_OPTION_ID = 'ultracode';

/** The words of a fast toggle's two speeds, as t3's foot names them. */
export const STANDARD_SPEED_WORD = 'Standard';
export const FAST_SPEED_WORD = 'Fast';

/** How a speed is drawn: a bolt for Fast, a bolt and its echo for Ultrafast, none otherwise. */
export type SpeedBolt = 'fast' | 'ultrafast' | null;

/** One speed a model can run at: a service tier's choice, or one side of a fast toggle. */
export interface SpeedChoice {
  /** What the selection names: the choice's id, or the toggle's value. */
  readonly value: string | boolean;
  readonly label: string;
  /** The choice's own words, where its harness gives some (Codex's Ultrafast: what it costs). */
  readonly description?: string;
  readonly bolt: SpeedBolt;
}

/** A model's speed: the option that holds it, its choices, and the one chosen. */
export interface ModelSpeed {
  /** The option's id, which the selection names (`serviceTier` or `fastMode`). */
  readonly id: string;
  readonly label: string;
  readonly description?: string;
  readonly choices: readonly SpeedChoice[];
  /** The speed the selection says, else the model's default; undefined when neither does. */
  readonly current: string | boolean | undefined;
}

/** A two-state option drawn as a toggle (Ultracode). */
export interface ModelToggle {
  readonly id: string;
  readonly label: string;
  readonly description?: string;
  readonly on: boolean;
}

/** What the model picker offers besides a model's level: a speed (its foot) and Ultracode. */
export interface ModelModes {
  readonly speed: ModelSpeed | null;
  readonly ultracode: ModelToggle | null;
}

type SelectDescriptor = Extract<ProviderOptionDescriptor, { type: 'select' }>;
type BooleanDescriptor = Extract<ProviderOptionDescriptor, { type: 'boolean' }>;

const isSelect =
  (id: string) =>
  (descriptor: ProviderOptionDescriptor): descriptor is SelectDescriptor =>
    descriptor.id === id && descriptor.type === 'select';
const isBoolean =
  (id: string) =>
  (descriptor: ProviderOptionDescriptor): descriptor is BooleanDescriptor =>
    descriptor.id === id && descriptor.type === 'boolean';

/** t3 draws a bolt on a tier its harness labels Fast, and an echoed one on Ultrafast. */
const boltOf = (label: string): SpeedBolt =>
  label === 'Fast' ? 'fast' : label === 'Ultrafast' ? 'ultrafast' : null;

const withDescription = <T extends object>(value: T, description: string | undefined) =>
  description === undefined ? value : { ...value, description };

function tierSpeed(tier: SelectDescriptor): ModelSpeed | null {
  const choices = tier.options
    .filter((option) => tier.promptInjectedValues?.includes(option.id) !== true)
    .map(
      (option): SpeedChoice =>
        withDescription(
          { value: option.id, label: option.label, bolt: boltOf(option.label) },
          option.description,
        ),
    );
  if (choices.length < 2) return null;
  return withDescription(
    { id: tier.id, label: tier.label, choices, current: getProviderOptionCurrentValue(tier) },
    tier.description,
  );
}

function toggleSpeed(fast: BooleanDescriptor): ModelSpeed {
  return withDescription(
    {
      id: fast.id,
      label: fast.label,
      choices: [
        { value: false, label: STANDARD_SPEED_WORD, bolt: null },
        { value: true, label: FAST_SPEED_WORD, bolt: 'fast' },
      ],
      current: fast.currentValue === true,
    },
    fast.description,
  );
}

/**
 * The speed and Ultracode `model` offers, as t3's picker reads them, with what `selection` chose
 * (its options, when it names this model), else the model's defaults; null for a model that
 * offers neither. A service tier is the speed where a model has both it and a fast toggle, as in
 * t3's.
 */
export function modelModesOf(
  model: ModelPickerModel,
  selection: Pick<ModelSelection, 'model' | 'options'> | null,
): ModelModes | null {
  const caps = model.capabilities;
  if (caps === null || caps === undefined) return null;
  const descriptors = getProviderOptionDescriptors({
    caps,
    selections: selection?.model === model.slug ? selection.options : undefined,
  });
  const tier = descriptors.find(isSelect(SERVICE_TIER_OPTION_ID));
  const fast = descriptors.find(isBoolean(FAST_MODE_OPTION_ID));
  const ultracode = descriptors.find(isBoolean(ULTRACODE_OPTION_ID));
  const speed =
    (tier === undefined ? null : tierSpeed(tier)) ??
    (fast === undefined ? null : toggleSpeed(fast));
  const toggle =
    ultracode === undefined
      ? null
      : withDescription(
          { id: ultracode.id, label: ultracode.label, on: ultracode.currentValue === true },
          ultracode.description,
        );
  return speed === null && toggle === null ? null : { speed, ultracode: toggle };
}

/** The speed of `speed` that is chosen, or undefined. */
export const currentSpeed = (speed: ModelSpeed): SpeedChoice | undefined =>
  speed.choices.find((choice) => choice.value === speed.current);

/**
 * What the chip says of `modes` after the model and its level, for a screen reader: a fast speed
 * on ("Fast mode on", as t3 says it) and Ultracode on. Its glyphs say the same for the eye.
 */
export function modesWords(modes: ModelModes | null): string[] {
  if (modes === null) return [];
  const words: string[] = [];
  const speed = modes.speed === null ? undefined : currentSpeed(modes.speed);
  if (speed?.bolt === 'fast') words.push('Fast mode on');
  if (speed?.bolt === 'ultrafast') words.push('Ultrafast mode on');
  if (modes.ultracode?.on === true) words.push(`${modes.ultracode.label} on`);
  return words;
}

/** The options of `options` that `model` offers, each with a value it takes. */
function optionsFor(
  model: ModelPickerModel | undefined,
  options: readonly ProviderOptionSelection[] | undefined,
): ProviderOptionSelection[] {
  const descriptors = model?.capabilities?.optionDescriptors ?? [];
  return (options ?? []).filter((option) => {
    const descriptor = descriptors.find((each) => each.id === option.id);
    if (descriptor === undefined) return false;
    return descriptor.type === 'select'
      ? descriptor.options.some((choice) => choice.id === option.value)
      : typeof option.value === 'boolean';
  });
}

/**
 * The selection a pick of `slug` on `provider` makes from `from`: the same selection for the model
 * it names already, else the new model, keeping each of `from`'s options (its thinking level) that
 * the new model offers with the same value, so the level stays where the person left it when it
 * can.
 */
export function withModel(
  provider: ModelPickerProvider,
  from: ModelSelection,
  slug: string,
): ModelSelection {
  if (from.instanceId === provider.instanceId && from.model === slug) return from;
  const options = optionsFor(
    provider.models.find((model) => model.slug === slug),
    from.options,
  );
  return options.length > 0
    ? { instanceId: provider.instanceId, model: slug, options }
    : { instanceId: provider.instanceId, model: slug };
}

/** `from` with its option `id` (a thinking level) set to `value`. */
export function withOption(
  from: ModelSelection,
  id: string,
  value: string | boolean,
): ModelSelection {
  return {
    ...from,
    options: [...(from.options ?? []).filter((option) => option.id !== id), { id, value }],
  };
}

/** The index a model shortcut picks (⌘1 or Ctrl+1 is 0), or null for any other key. */
export function jumpIndexOf(event: {
  readonly key: string;
  readonly code?: string;
  readonly metaKey: boolean;
  readonly ctrlKey: boolean;
  readonly altKey: boolean;
  readonly shiftKey: boolean;
}): number | null {
  if (!(event.metaKey || event.ctrlKey) || event.altKey || event.shiftKey) return null;
  const digit = /^Digit[1-9]$/.test(event.code ?? '') ? (event.code ?? '').slice(5) : event.key;
  return /^[1-9]$/.test(digit) ? Number(digit) - 1 : null;
}
