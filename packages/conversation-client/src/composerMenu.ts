/**
 * The composer's typeahead menus (CON-262), as data a view draws: what the word under the caret
 * asks for, what each menu lists and in what order, and what a pick puts in the text. It is t3's
 * chat's own logic, out of its web app (`agent-ui`'s `composer-logic.ts`,
 * `chat/composerSlashCommandSearch.ts`, `providerSkillSearch.ts`, `chat/composerMenuHighlight.ts`,
 * and the `/`, `$` and `@` branches of `chat/useComposerMenuItems.ts` and `ChatComposer.tsx`'s
 * `onSelectComposerItem`), cut to what a Consola session offers:
 *
 * - `/` lists t3's own commands (`/model`, `/clear`; `/side` and `/btw` once a session offers side
 *   chats, `sideChat`), the harness's commands for the session's folder and its skills as
 *   `/skill:name`. The harness's commands, `/clear`, `/side` and `/btw` work only at the very start
 *   of a message; anywhere else `/` lists skills alone.
 * - `$` lists the skills a person may run, without duplicates.
 * - `@` lists the folder's files and folders, as the host's search answers them.
 *
 * t3's `#` (pull requests), and its `@` threads, machines and models, are not offered: a session's
 * host serves its one thread and folder. The ranking scores, labels and inserted text are t3's.
 */
import type { ServerProviderSkill, ServerProviderSlashCommand } from '@consola/harness-core';

import {
  getProviderSkillsForSlashMenu,
  getProviderSlashCommandsForSlashMenu,
  dedupeProviderSkillsByName,
  isProviderSkillUserInvocable,
  resolveProviderSkillSourceKind,
} from './providerSkills.ts';
import type { ProviderSkillSourceKind } from './providerSkills.ts';
import { detectComposerTrigger, serializeComposerFileLink } from './shared/composerTrigger.ts';
import type { ComposerTrigger, ComposerTriggerKind } from './shared/composerTrigger.ts';
import { formatProviderSkillDisplayName } from './shared/inlineSkills.ts';
import {
  insertRankedSearchResult,
  normalizeSearchQuery,
  scoreQueryMatch,
} from './shared/searchRanking.ts';

export {
  detectComposerTrigger,
  isClearComposerCommand,
  isCurrencyAmountQuery,
  isPathWord,
  parseSideChatCommand,
  replaceTextRange,
  serializeComposerFileLink,
} from './shared/composerTrigger.ts';
export type { ComposerTrigger, ComposerTriggerKind } from './shared/composerTrigger.ts';
export { formatProviderSkillDisplayName } from './shared/inlineSkills.ts';
export { isSlashCommand } from './shared/composerTrigger.ts';
export { isSkillReloadCommand, resolveProviderSkillSourceKind } from './providerSkills.ts';
export type { ProviderSkillSourceKind } from './providerSkills.ts';

/** t3's own `/` commands. `side` and `btw` start a side chat, where the host offers them. */
export type ComposerSlashCommand = 'model' | 'side' | 'btw' | 'clear';

/** A file or folder the host's search found, as t3's `ProjectEntry` names it. */
export interface ComposerPathEntry {
  readonly path: string;
  readonly kind: 'file' | 'directory';
}

/** One row of a menu: t3's `ComposerCommandItem`, less the kinds a session does not offer. */
export type ComposerCommandItem =
  | {
      readonly id: string;
      readonly type: 'path';
      readonly path: string;
      readonly pathKind: ComposerPathEntry['kind'];
      /** The query the search answered, so a pick of a row from an older answer is ignored. */
      readonly searchedQuery: string;
      readonly label: string;
      readonly description: string;
    }
  | {
      readonly id: string;
      readonly type: 'slash-command';
      readonly command: ComposerSlashCommand;
      readonly label: string;
      readonly description: string;
    }
  | {
      readonly id: string;
      readonly type: 'provider-slash-command';
      readonly provider: string;
      readonly command: ServerProviderSlashCommand;
      readonly label: string;
      readonly description: string;
    }
  | {
      readonly id: string;
      readonly type: 'skill';
      readonly provider: string;
      readonly skill: ServerProviderSkill;
      readonly label: string;
      readonly description: string;
    };

type SlashSearchItem = Extract<
  ComposerCommandItem,
  { type: 'slash-command' | 'provider-slash-command' | 'skill' }
>;

/** What each menu is called for a screen reader (t3's `LISTBOX_LABEL_BY_TRIGGER`). */
export const COMPOSER_MENU_LABELS: Record<ComposerTriggerKind, string> = {
  path: 'Files and folders',
  'pull-request': 'Pull requests',
  'slash-command': 'Commands',
  skill: 'Skills',
};

/** t3's words while a menu waits for its rows, by the menu. */
export function composerMenuLoadingText(kind: ComposerTriggerKind | null): string {
  return kind === 'skill' || kind === 'slash-command'
    ? 'Searching workspace skills...'
    : kind === 'pull-request'
      ? 'Finding pull request...'
      : 'Searching workspace files...';
}

/** t3's words for a menu with no rows, by the menu. */
export function composerMenuEmptyText(kind: ComposerTriggerKind | null): string {
  return kind === 'skill'
    ? 'No skills found. Try / to browse provider commands.'
    : kind === 'path'
      ? 'No matching files or folders.'
      : 'No matching command.';
}

/** t3's badge for where a skill comes from: its label in `/`, and with "Skill" in `$`. */
export const SKILL_SOURCE_LABELS: Record<
  ProviderSkillSourceKind,
  { readonly label: string; readonly skillLabel: string }
> = {
  app: { label: 'App', skillLabel: 'App Skill' },
  repo: { label: 'Repo', skillLabel: 'Repo Skill' },
  project: { label: 'Project', skillLabel: 'Project Skill' },
  personal: { label: 'Personal', skillLabel: 'Personal Skill' },
  system: { label: 'System', skillLabel: 'System Skill' },
  other: { label: 'Provider', skillLabel: 'Provider Skill' },
};

/** t3's `basenameOfPath`: a path entry's row names its file. */
function basenameOfPath(pathValue: string): string {
  const slashIndex = pathValue.lastIndexOf('/');
  return slashIndex === -1 ? pathValue : pathValue.slice(slashIndex + 1);
}

/** t3's `scoreProviderSkill`: by name, then display name, then descriptions, then scope. */
export function scoreProviderSkill(skill: ServerProviderSkill, query: string): number | null {
  const normalizedName = skill.name.toLowerCase();
  const normalizedLabel = formatProviderSkillDisplayName(skill).toLowerCase();
  const normalizedShortDescription = skill.shortDescription?.toLowerCase() ?? '';
  const normalizedDescription = skill.description?.toLowerCase() ?? '';
  const normalizedScope = skill.scope?.toLowerCase() ?? '';

  const scores = [
    scoreQueryMatch({
      value: normalizedName,
      query,
      exactBase: 0,
      prefixBase: 2,
      boundaryBase: 4,
      includesBase: 6,
      fuzzyBase: 100,
      boundaryMarkers: ['-', '_', '/'],
    }),
    scoreQueryMatch({
      value: normalizedLabel,
      query,
      exactBase: 1,
      prefixBase: 3,
      boundaryBase: 5,
      includesBase: 7,
      fuzzyBase: 110,
    }),
    scoreQueryMatch({
      value: normalizedShortDescription,
      query,
      exactBase: 20,
      prefixBase: 22,
      boundaryBase: 24,
      includesBase: 26,
    }),
    scoreQueryMatch({
      value: normalizedDescription,
      query,
      exactBase: 30,
      prefixBase: 32,
      boundaryBase: 34,
      includesBase: 36,
    }),
    scoreQueryMatch({
      value: normalizedScope,
      query,
      exactBase: 40,
      prefixBase: 42,
      includesBase: 44,
    }),
  ].filter((score): score is number => score !== null);

  if (scores.length === 0) {
    return null;
  }

  return Math.min(...scores);
}

/** t3's `searchProviderSkills`: the skills a person may run, without duplicates, ranked. */
export function searchProviderSkills(
  skills: readonly ServerProviderSkill[],
  query: string,
  limit = Number.POSITIVE_INFINITY,
): ServerProviderSkill[] {
  const enabledSkills = dedupeProviderSkillsByName(skills.filter(isProviderSkillUserInvocable));
  const normalizedQuery = normalizeSearchQuery(query, { trimLeadingPattern: /^\p{Sc}+/u });

  if (!normalizedQuery) {
    return enabledSkills;
  }

  const ranked: Array<{
    item: ServerProviderSkill;
    score: number;
    tieBreaker: string;
  }> = [];

  for (const skill of enabledSkills) {
    const score = scoreProviderSkill(skill, normalizedQuery);
    if (score === null) {
      continue;
    }

    insertRankedSearchResult(
      ranked,
      {
        item: skill,
        score,
        tieBreaker: `${formatProviderSkillDisplayName(skill).toLowerCase()}\u0000${skill.name}`,
      },
      limit,
    );
  }

  return ranked.map((entry) => entry.item);
}

/** Provider commands, `/side`, `/btw` and `/clear` work only at the message start. */
export function slashCommandItemsForPromptPosition(
  items: readonly SlashSearchItem[],
  isAtPromptStart: boolean,
): SlashSearchItem[] {
  if (isAtPromptStart) {
    return [...items];
  }
  return items.filter(
    (item) =>
      item.type === 'skill' ||
      (item.type === 'slash-command' &&
        item.command !== 'side' &&
        item.command !== 'btw' &&
        item.command !== 'clear'),
  );
}

function scoreSlashCommandItem(item: SlashSearchItem, query: string): number | null {
  if (item.type === 'skill') {
    if (query === 'skill') {
      return 0;
    }
    const skillQuery = query.startsWith('skill:') ? query.slice('skill:'.length) : query;
    const skillScore = skillQuery ? scoreProviderSkill(item.skill, skillQuery) : 0;
    if (skillScore !== null) {
      return skillScore;
    }
    return 'skill'.startsWith(query) ? Number.MAX_SAFE_INTEGER : null;
  }

  const primaryValue =
    item.type === 'slash-command' ? item.command.toLowerCase() : item.command.name.toLowerCase();
  const description = item.description.toLowerCase();

  const scores = [
    scoreQueryMatch({
      value: primaryValue,
      query,
      exactBase: 0,
      prefixBase: 2,
      boundaryBase: 4,
      includesBase: 6,
      fuzzyBase: 100,
      boundaryMarkers: ['-', '_', '/'],
    }),
    scoreQueryMatch({
      value: description,
      query,
      exactBase: 20,
      prefixBase: 22,
      boundaryBase: 24,
      includesBase: 26,
    }),
  ].filter((score): score is number => score !== null);

  if (scores.length === 0) {
    return null;
  }

  return Math.min(...scores);
}

/** t3's `searchSlashCommandItems`: by name, then description; ties by t3's own, then name. */
export function searchSlashCommandItems(
  items: readonly SlashSearchItem[],
  query: string,
): SlashSearchItem[] {
  const normalizedQuery = normalizeSearchQuery(query, { trimLeadingPattern: /^\/+/ });
  if (!normalizedQuery) {
    return [...items];
  }

  const ranked: Array<{
    item: SlashSearchItem;
    score: number;
    tieBreaker: string;
  }> = [];

  for (const item of items) {
    const score = scoreSlashCommandItem(item, normalizedQuery);
    if (score === null) {
      continue;
    }

    insertRankedSearchResult(
      ranked,
      {
        item,
        score,
        tieBreaker:
          item.type === 'slash-command'
            ? `0\u0000${item.command}`
            : item.type === 'provider-slash-command'
              ? `1\u0000${item.command.name}\u0000${item.provider}`
              : `2\u0000${item.skill.name}\u0000${item.provider}`,
      },
      Number.POSITIVE_INFINITY,
    );
  }

  return ranked.map((entry) => entry.item);
}

/**
 * What a session offers the menus beyond the harness's lists: t3's `useComposerMenuItems` inputs a
 * Consola session has. `sideChat` lists `/side` and `/btw` where the app starts side chats
 * (CON-262): absent, neither is listed, as t3 lists neither where side chats are not available.
 */
export interface ComposerMenuInput {
  readonly trigger: ComposerTrigger | null;
  /** The whole text, for whether the harness's `/compact` may be offered. */
  readonly text: string;
  /** The thread's harness (its driver kind), which each row's id names as t3's does. */
  readonly provider: string;
  readonly slashCommands: readonly ServerProviderSlashCommand[];
  readonly skills: readonly ServerProviderSkill[];
  /** t3's `showSkillsInSlashMenu`, on by default: skills listed in `/` as `/skill:name`. */
  readonly showSkillsInSlashMenu?: boolean;
  /** A scan of the folder's commands and skills is under way, and they may still arrive. */
  readonly scanning: boolean;
  /** The host's answer to the `@` menu's search, and the query it answered. */
  readonly paths: {
    readonly entries: readonly ComposerPathEntry[];
    readonly searchedQuery: string;
    readonly pending: boolean;
  };
  /** `/clear` may be offered: the thread has messages, no request waits, the host has it. */
  readonly freshSession: boolean;
  /** The message carries attachments, which keep the harness's `/compact` out, as in t3. */
  readonly hasAttachments: boolean;
  /** `/side` and `/btw`, once a session offers side chats: why not, or null when it may. */
  readonly sideChat?: { readonly disabledReason: string | null };
}

/** What a menu shows: its rows, whether it waits for more, and its words with none. */
export interface ComposerMenu {
  readonly items: readonly ComposerCommandItem[];
  readonly isLoading: boolean;
  readonly emptyState: string;
}

/** t3's `/compact` rule: the command alone at the start of a message with nothing attached. */
function compactSlashCommandAvailable(input: ComposerMenuInput): boolean {
  const trigger = input.trigger;
  return (
    trigger?.kind === 'slash-command' &&
    input.text.slice(0, trigger.rangeStart).trim() === '' &&
    input.text.slice(trigger.rangeEnd).trim() === '' &&
    !input.hasAttachments
  );
}

/** t3's `useComposerMenuItems`, for the `/`, `$` and `@` menus. */
export function composerMenu(input: ComposerMenuInput): ComposerMenu {
  const { trigger, provider } = input;
  const kind = trigger?.kind ?? null;
  const items = ((): ComposerCommandItem[] => {
    if (trigger === null) return [];
    if (trigger.kind === 'path') {
      return input.paths.entries.map((entry) => ({
        id: `path:${entry.kind}:${entry.path}`,
        type: 'path' as const,
        path: entry.path,
        pathKind: entry.kind,
        searchedQuery: input.paths.searchedQuery,
        label: basenameOfPath(entry.path).normalize('NFC'),
        description: entry.path.slice(0, Math.max(0, entry.path.lastIndexOf('/'))).normalize('NFC'),
      }));
    }
    if (trigger.kind === 'slash-command') {
      const sideChat = input.sideChat;
      const builtInSlashCommandItems: Array<
        Extract<ComposerCommandItem, { type: 'slash-command' }>
      > = [
        {
          id: 'slash:model',
          type: 'slash-command',
          command: 'model',
          label: '/model',
          description: 'Switch response model for this thread',
        },
        ...(sideChat === undefined
          ? []
          : ([
              {
                id: 'slash:side',
                type: 'slash-command',
                command: 'side',
                label: '/side',
                description: sideChat.disabledReason ?? 'Ask a side question in a new side chat',
              },
              {
                id: 'slash:btw',
                type: 'slash-command',
                command: 'btw',
                label: '/btw',
                description: sideChat.disabledReason ?? 'Same as /side',
              },
            ] as const)),
        ...(input.freshSession
          ? ([
              {
                id: 'slash:clear',
                type: 'slash-command',
                command: 'clear',
                label: '/clear',
                description: 'Start a fresh session; earlier messages stay visible',
              },
            ] as const)
          : []),
      ];
      const slashMenuSkills = getProviderSkillsForSlashMenu(
        input.skills,
        input.showSkillsInSlashMenu ?? true,
      );
      const providerSlashCommandItems = getProviderSlashCommandsForSlashMenu(
        input.slashCommands,
        slashMenuSkills,
      ).map((command) => ({
        id: `provider-slash-command:${provider}:${command.name}`,
        type: 'provider-slash-command' as const,
        provider,
        command,
        label: `/${command.name}`,
        description: command.description ?? command.input?.hint ?? 'Run provider command',
      }));
      const query = trigger.query.trim().toLowerCase();
      const skillItems = slashMenuSkills.map((skill) => ({
        id: `skill:${provider}:${skill.name}`,
        type: 'skill' as const,
        provider,
        skill,
        label: `/skill:${skill.name}`,
        description:
          skill.shortDescription ??
          skill.description ??
          (skill.scope ? `${skill.scope} skill` : ''),
      }));
      // t3's `/clear` replaces the provider's, which would clear a session t3 still treats as live.
      const compactAvailable = compactSlashCommandAvailable(input);
      const visibleProviderSlashCommandItems = providerSlashCommandItems.filter(
        (item) =>
          (item.command.name !== 'compact' || compactAvailable) &&
          (item.command.name !== 'clear' || !input.freshSession),
      );
      const slashCommandItems = slashCommandItemsForPromptPosition(
        [...builtInSlashCommandItems, ...visibleProviderSlashCommandItems, ...skillItems],
        trigger.rangeStart === 0,
      );
      return searchSlashCommandItems(slashCommandItems, query);
    }
    if (trigger.kind === 'skill') {
      return searchProviderSkills(input.skills, trigger.query).map((skill) => ({
        id: `skill:${provider}:${skill.name}`,
        type: 'skill' as const,
        provider,
        skill,
        label: formatProviderSkillDisplayName(skill),
        description:
          skill.shortDescription ??
          skill.description ??
          (skill.scope ? `${skill.scope} skill` : 'Run provider skill'),
      }));
    }
    return [];
  })();
  const isLoading =
    (kind === 'path' && input.paths.pending) ||
    ((kind === 'skill' || kind === 'slash-command') && input.scanning);
  return { items, isLoading, emptyState: composerMenuEmptyText(kind) };
}

/** t3's `resolveComposerMenuActiveItemId`: the highlighted row while it is listed, else the first. */
export function resolveComposerMenuActiveItemId(input: {
  readonly items: ReadonlyArray<{ readonly id: string }>;
  readonly highlightedItemId: string | null;
  readonly currentSearchKey: string | null;
  readonly highlightedSearchKey: string | null;
}): string | null {
  if (input.items.length === 0) {
    return null;
  }

  if (
    input.currentSearchKey === input.highlightedSearchKey &&
    input.highlightedItemId &&
    input.items.some((item) => item.id === input.highlightedItemId)
  ) {
    return input.highlightedItemId;
  }

  return input.items[0]?.id ?? null;
}

/** t3's `nudgeComposerMenuHighlight`: ↑ and ↓ move round the rows. */
export function nudgedComposerMenuItemId(
  items: ReadonlyArray<{ readonly id: string }>,
  highlightedItemId: string | null,
  key: 'ArrowDown' | 'ArrowUp',
): string | null {
  if (items.length === 0) return null;
  const highlightedIndex = items.findIndex((item) => item.id === highlightedItemId);
  const normalizedIndex = highlightedIndex >= 0 ? highlightedIndex : key === 'ArrowDown' ? -1 : 0;
  const offset = key === 'ArrowDown' ? 1 : -1;
  const nextIndex = (normalizedIndex + offset + items.length) % items.length;
  return items[nextIndex]?.id ?? null;
}

/** t3's `composerSuggestionOptionId`: a row's element id within its list. */
export function composerSuggestionOptionId(listId: string, itemId: string): string {
  // JSON escapes lone UTF-16 surrogates before URI encoding without losing identity.
  return `${listId}-${encodeURIComponent(JSON.stringify(itemId))}`;
}

/**
 * A replacement ending in a space swallows one space already after the range, so inserting
 * `@file ` before existing text does not leave a double space.
 */
export function extendReplacementRangeForTrailingSpace(
  text: string,
  rangeEnd: number,
  replacement: string,
): number {
  if (!replacement.endsWith(' ')) {
    return rangeEnd;
  }
  return text[rangeEnd] === ' ' ? rangeEnd + 1 : rangeEnd;
}

/** t3's `pastedPathQueryLength`: how much of a paste after `@` the file search reads. */
export function pastedPathQueryLength(
  lineBefore: string,
  pasted: string,
  pathQueryActive = true,
): number {
  if (!pathQueryActive) return 0;
  if (detectComposerTrigger(lineBefore, lineBefore.length)?.kind !== 'path') return 0;
  return /^\S*/.exec(pasted)?.[0].length ?? 0;
}

/**
 * What picking a row does (`ChatComposer.tsx`'s `onSelectComposerItem`): the text that replaces
 * the trigger's word, and the range it replaces, or one of t3's own commands, which removes the
 * word and acts (`/model` opens the model picker, `/clear` arms a fresh context). Null for a row
 * that does nothing here: a path row from an older search, or `/side` while side chats say why not.
 */
export type ComposerPick =
  | {
      readonly kind: 'replace';
      readonly rangeStart: number;
      readonly rangeEnd: number;
      readonly text: string;
    }
  | {
      readonly kind: 'command';
      readonly command: 'model' | 'clear';
      readonly rangeStart: number;
      readonly rangeEnd: number;
    };

export function composerPick(
  item: ComposerCommandItem,
  trigger: ComposerTrigger,
  text: string,
  options: { readonly sideChatDisabledReason?: string | null; readonly pathQuery?: string } = {},
): ComposerPick | null {
  const replaceWith = (replacement: string): ComposerPick => ({
    kind: 'replace',
    rangeStart: trigger.rangeStart,
    rangeEnd: extendReplacementRangeForTrailingSpace(text, trigger.rangeEnd, replacement),
    text: replacement,
  });
  switch (item.type) {
    case 'path':
      // A row from a search of another query than the one under the caret now is not picked.
      if (trigger.kind !== 'path' || item.searchedQuery !== trigger.query.trim()) return null;
      return replaceWith(`${serializeComposerFileLink(item.path)} `);
    case 'slash-command':
      if (item.command === 'model' || item.command === 'clear') {
        return {
          kind: 'command',
          command: item.command,
          rangeStart: trigger.rangeStart,
          rangeEnd: trigger.rangeEnd,
        };
      }
      if (options.sideChatDisabledReason) return null;
      return {
        kind: 'replace',
        rangeStart: trigger.rangeStart,
        rangeEnd: trigger.rangeEnd,
        text: `/${item.command} `,
      };
    case 'provider-slash-command':
      return replaceWith(`/${item.command.name} `);
    case 'skill':
      return replaceWith(`$${item.skill.name} `);
  }
}

/** Which kind each skill row's badge names (`SKILL_SOURCE_LABELS`). */
export function skillSourceKind(skill: Pick<ServerProviderSkill, 'path' | 'scope'>) {
  return resolveProviderSkillSourceKind(skill);
}
