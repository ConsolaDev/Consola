/**
 * What the speed and mode switcher reads, with no view: its heading, the words for each speed and
 * for Ultracode (a name, a sentence of what it does, and the page that says more), what its chip
 * is named, and when a change applies. `ModesControl.tsx` draws over these, as
 * `PermissionsControl.tsx` draws over `permissions.ts`.
 *
 * - **A harness's own words come first**: a speed's description where its harness gives one (each
 *   of Codex's tiers, from Codex's catalog, and Pi's, from the provider that advertises them).
 * - **Else its CLI's docs say it** (`MODE_DOCS`), each sentence taken from the page it links to,
 *   and the page is where "Learn more" goes. They are keyed by the harness's driver and the
 *   option, since a page describes its own product: the same option id on another harness (Pi's
 *   `serviceTier`) gets no words and no link of these, never another product's.
 * - **Never a guess**: an option no harness describes and no docs cover shows its name alone.
 */
import type { ProviderDriverKind } from '@consola/conversation';

import type { ModelModes, ModelSpeed, ModelToggle, SpeedChoice } from './models.ts';

/** When a change reaches the agent: the options go with the next message's model selection. */
export const MODES_TIMING = 'A change applies from the next message.';

/** The words above the speed's segments, where Ultracode is offered beside them. */
export const SPEED_LABEL = 'Speed';

/** What the switcher's heading says of what the model offers. */
export function modesHeading(modes: ModelModes): string {
  if (modes.speed !== null && modes.ultracode !== null) return 'Speed & mode';
  return modes.speed === null ? 'Mode' : SPEED_LABEL;
}

/** A speed or Ultracode as the switcher says it: its name, what it does, and where to read more. */
export interface ModeWords {
  readonly name: string;
  readonly description?: string;
  /** The CLI's own page on it; none where no official page says it. */
  readonly href?: string;
}

/** A sentence from a CLI's docs and the page it is from. */
interface ModeDoc {
  readonly description: string;
  readonly href: string;
}

/** Claude Code's fast mode page: what it is, what it costs and how it is billed. */
const CLAUDE_FAST_MODE_DOCS = 'https://code.claude.com/docs/en/fast-mode';
/** Claude Code's dynamic workflows page, at its section on Ultracode. */
const CLAUDE_ULTRACODE_DOCS =
  'https://code.claude.com/docs/en/workflows#let-claude-decide-with-ultracode';
/**
 * Codex's speeds, "Fast and Ultrafast modes". `developers.openai.com/codex/speed` answers with a
 * permanent redirect here.
 */
const CODEX_SPEED_DOCS = 'https://learn.chatgpt.com/docs/agent-configuration/speed';

/** The key a speed choice is found by: its option's id and its value. */
const choiceKey = (optionId: string, value: string | boolean): string =>
  `${optionId}=${String(value)}`;

/**
 * What each CLI's docs say of the speeds and Ultracode its harness offers, by the harness's driver,
 * then the option's id (a toggle) or `id=value` (a speed). Every sentence is the page's own words,
 * cut short, checked on 2026-12-01:
 *
 * - Claude's Fast mode (`fastMode`): "Fast mode is a high-speed configuration for supported
 *   models, making the model up to 2.5x faster at a higher cost per token", and "For Claude Code
 *   users on subscription plans … fast mode is available via usage credits only"; Standard, "You
 *   continue working at standard speed and pricing".
 * - Claude's Ultracode (`ultracode`): "With it on, Claude plans a workflow for each substantive
 *   task", and "each request uses more tokens and takes longer".
 * - Codex's tiers (`serviceTier`), in the words Codex's own picker shows on its page: Standard,
 *   "Default speed"; Fast, "1.5x speed, more usage"; Ultrafast, "The fastest available responses
 *   for latency-sensitive work." Codex names its Fast tier `priority`, or `fast` in its older
 *   catalogs. Its Flex tier is on no speed page, so it has none.
 */
export const MODE_DOCS = {
  claudeAgent: {
    [choiceKey('fastMode', false)]: {
      description: 'Standard speed and pricing.',
      href: CLAUDE_FAST_MODE_DOCS,
    },
    [choiceKey('fastMode', true)]: {
      description: 'Up to 2.5x faster at a higher cost per token. Subscriptions use usage credits.',
      href: CLAUDE_FAST_MODE_DOCS,
    },
    ultracode: {
      description: 'Claude plans a workflow for each substantive task, using more tokens and time.',
      href: CLAUDE_ULTRACODE_DOCS,
    },
  },
  codex: {
    [choiceKey('serviceTier', 'default')]: {
      description: 'Default speed.',
      href: CODEX_SPEED_DOCS,
    },
    [choiceKey('serviceTier', 'priority')]: {
      description: '1.5x speed, more usage.',
      href: `${CODEX_SPEED_DOCS}#fast-mode`,
    },
    [choiceKey('serviceTier', 'fast')]: {
      description: '1.5x speed, more usage.',
      href: `${CODEX_SPEED_DOCS}#fast-mode`,
    },
    [choiceKey('serviceTier', 'ultrafast')]: {
      description: 'The fastest available responses for latency-sensitive work.',
      href: `${CODEX_SPEED_DOCS}#ultrafast-mode`,
    },
  },
} satisfies Readonly<Record<string, Readonly<Record<string, ModeDoc>>>>;

/** A record's own entry: never one its prototype answers (`constructor`, `toString`). */
const ownEntry = <T>(record: Readonly<Record<string, T>>, key: string): T | undefined =>
  Object.hasOwn(record, key) ? record[key] : undefined;

const docOf = (driver: ProviderDriverKind, key: string): ModeDoc | undefined => {
  const docs = ownEntry(MODE_DOCS, driver);
  return docs === undefined ? undefined : ownEntry(docs, key);
};

const wordsOf = (name: string, own: string | undefined, doc: ModeDoc | undefined): ModeWords => {
  const description = own ?? doc?.description;
  if (description === undefined) return doc === undefined ? { name } : { name, href: doc.href };
  return doc === undefined ? { name, description } : { name, description, href: doc.href };
};

/** What the switcher says of one of `speed`'s choices, on `driver`'s harness. */
export function speedWords(
  driver: ProviderDriverKind,
  speed: ModelSpeed,
  choice: SpeedChoice,
): ModeWords {
  return wordsOf(
    choice.label,
    choice.description,
    docOf(driver, choiceKey(speed.id, choice.value)),
  );
}

/** What the switcher says of Ultracode, on `driver`'s harness. */
export function ultracodeWords(driver: ProviderDriverKind, toggle: ModelToggle): ModeWords {
  return wordsOf(toggle.label, toggle.description, docOf(driver, toggle.id));
}

/**
 * The chip's name for a screen reader: the heading's words, then the speed chosen and whether
 * Ultracode is on ("Speed and mode: Fast, Ultracode on").
 */
export function modesChipName(modes: ModelModes): string {
  const speed = modes.speed?.choices.find((choice) => choice.value === modes.speed?.current);
  const parts = [
    ...(modes.speed === null ? [] : [speed?.label ?? 'none chosen']),
    ...(modes.ultracode === null
      ? []
      : [`${modes.ultracode.label} ${modes.ultracode.on ? 'on' : 'off'}`]),
  ];
  return `${modesHeading(modes).replace(' & ', ' and ')}: ${parts.join(', ')}`;
}
