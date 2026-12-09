/**
 * Where a conversation works, as the app hands it to the composer (`checkout`), and the words the
 * checkout strip draws (`CheckoutStrip.tsx`). An app whose host makes worktrees for its
 * conversations (the desktop's machine host) offers the empty conversation a choice: the current
 * checkout, a new worktree from a base (fetched from origin first, or not), or the worktree
 * another conversation worked in last. The first message carries the choice
 * (`ConversationWorkspaceStart`, `@consola/conversation/worktrees`) and the host prepares it.
 * Once the conversation has a run, the composer draws no strip: the app says where it works
 * elsewhere (the desktop's info panel and sidebar).
 *
 * The app knows the checkout (its branches, its remote, the previous worktree) and keeps the
 * person's choice; this file decides nothing about the repository. Pure: no I/O.
 */
import type { ConversationWorkspaceStart } from '@consola/conversation/worktrees';

/** Where the first message asks the conversation to work. */
export type CheckoutChoice = 'current' | 'new-worktree' | 'previous-worktree';

/** Every choice, in the order the strip lists them. */
export const CHECKOUT_CHOICES: readonly CheckoutChoice[] = [
  'current',
  'new-worktree',
  'previous-worktree',
];

/** Where the conversation works now: the folder, its branch, and whether it is a worktree. */
export interface ComposerCheckoutWhere {
  readonly folder: string;
  readonly branch: string | null;
  readonly worktree: boolean;
}

/** The worktree another conversation worked in last, which this one may take up. */
export interface ComposerCheckoutPrevious {
  readonly folderName: string;
  readonly branch: string | null;
}

/**
 * The app has not read where the conversation may work yet (its read is under way, or failed):
 * the first message waits, said in words, rather than going to the current checkout by default.
 */
export interface ComposerCheckoutPending {
  /** Reads again: given once the read failed; null while it is under way. */
  readonly retry: (() => void) | null;
}

/** What the app hands the composer about where the conversation works (`checkout`). */
export interface ComposerCheckout {
  /**
   * Read only: the strip says where it works (`where`) and offers nothing. The app sets it for a
   * folder that is already a worktree. Once the thread has a run the composer draws no strip.
   */
  readonly locked: boolean;
  /** Where it works now; drawn while `locked`, and its branch beside the current checkout. */
  readonly where: ComposerCheckoutWhere;
  /** The choices offered. One alone is said, not offered. */
  readonly choices: readonly CheckoutChoice[];
  /** The choice the first message carries now. */
  readonly chosen: CheckoutChoice;
  /** The previous worktree, when there is one (`previous-worktree`). */
  readonly previous: ComposerCheckoutPrevious | null;
  /** The branches a new worktree may start from, local then remote, as the app lists them. */
  readonly bases: readonly string[];
  /** The base a new worktree starts from now; null when there is none to start from. */
  readonly base: string | null;
  /** Whether the base is fetched from origin first; null where there is no remote (not drawn). */
  readonly startFromOrigin: boolean | null;
  readonly choose: (choice: CheckoutChoice) => void;
  readonly chooseBase: (base: string) => void;
  readonly setStartFromOrigin: (on: boolean) => void;
  /**
   * What the first message carries for the choice (`workspaceStartFor`): null for the current
   * checkout, or where the choice cannot be made yet (a new worktree with no base).
   */
  readonly start: ConversationWorkspaceStart | null;
  /**
   * Set while the app has not read where the conversation may work: the strip says so (with Try
   * again once the read failed) and offers nothing, and the first message is refused in words
   * until the app hands in what it read. Left out once read.
   */
  readonly pending?: ComposerCheckoutPending | null | undefined;
}

/** The strip's name for a screen reader, and its menu's. */
export const CHECKOUT_LABEL = 'Where it works';
/** Each choice as the strip names it. */
export const CURRENT_CHECKOUT = 'Current checkout';
export const NEW_WORKTREE = 'New worktree';
export const PREVIOUS_WORKTREE = 'Previous worktree';
/** The base picker's words. */
export const BASE_LABEL = 'Base branch';
export const NO_BASE_WORDS = 'Choose a base';
export const SEARCH_BASES_PLACEHOLDER = 'Search branches…';
export const NO_BASE_MATCHES = 'No branch matches.';
/** The origin toggle's words, and what it does. */
export const START_FROM_ORIGIN = 'Start from origin';
export const START_FROM_ORIGIN_DESCRIPTION =
  'Fetches the base from origin first, so the worktree starts from its newest commits.';
/** Said when a first message would need a choice the strip cannot make yet. */
export const CHOOSE_A_BASE_WORDS = 'Choose a base branch for the new worktree first.';
export const NO_PREVIOUS_WORKTREE_WORDS = 'There is no previous worktree to work in.';
/** Said, on the strip and for a first message, while the app reads where it may work. */
export const CHECKOUT_NOT_READY_WORDS =
  'Still reading where this conversation may work. Send it again in a moment.';
/** Said, on the strip and for a first message, once that read failed. */
export const CHECKOUT_READ_FAILED_WORDS = 'Could not read where this conversation may work.';
/** The strip's way to read again once the read failed. */
export const READ_AGAIN_WORDS = 'Try again';

/** How many branches the base picker lists at once; a search finds the rest. */
export const BASES_SHOWN = 100;

/** What the base picker says under its list of the branches it does not show. */
export function moreBasesWords(more: number): string {
  return more === 1 ? 'Type to find 1 more branch.' : `Type to find ${more} more branches.`;
}

/** The last part of a path, `/` or `\` between its parts. */
export function folderNameOf(path: string): string {
  const parts = path.split(/[\\/]/).filter((part) => part.length > 0);
  return parts.at(-1) ?? path;
}

/** A choice's name: the previous worktree's names its branch when it has one. */
export function choiceWords(
  choice: CheckoutChoice,
  previous: ComposerCheckoutPrevious | null,
): string {
  switch (choice) {
    case 'current':
      return CURRENT_CHECKOUT;
    case 'new-worktree':
      return NEW_WORKTREE;
    case 'previous-worktree':
      return previous?.branch == null
        ? PREVIOUS_WORKTREE
        : `${PREVIOUS_WORKTREE} (${previous.branch})`;
  }
}

/** What the strip and a refused first message say while the app has not read the checkout. */
export function checkoutPendingWords(pending: ComposerCheckoutPending): string {
  return pending.retry === null ? CHECKOUT_NOT_READY_WORDS : CHECKOUT_READ_FAILED_WORDS;
}

/** What the strip says beside a choice: the branch it works on, or the worktree's folder. */
export function choiceDetail(
  choice: CheckoutChoice,
  checkout: Pick<ComposerCheckout, 'where' | 'previous'>,
): string | null {
  if (choice === 'current') return checkout.where.branch;
  if (choice === 'previous-worktree') return checkout.previous?.folderName ?? null;
  return null;
}

/** The base picker's chip: where a new worktree starts from. */
export function fromBaseWords(base: string | null): string {
  return base === null ? NO_BASE_WORDS : `From ${base}`;
}

/**
 * The choices the strip offers, in its order, each once: the previous worktree only when there
 * is one. Never none: the current checkout stands in when the app offers nothing else.
 */
export function offeredChoices(
  checkout: Pick<ComposerCheckout, 'choices' | 'previous'>,
): readonly CheckoutChoice[] {
  const offered = CHECKOUT_CHOICES.filter(
    (choice) =>
      checkout.choices.includes(choice) &&
      (choice !== 'previous-worktree' || checkout.previous !== null),
  );
  return offered.length === 0 ? ['current'] : offered;
}

/** The choice the strip shows: the app's, when it is offered, else the first offered. */
export function shownChoice(
  checkout: Pick<ComposerCheckout, 'choices' | 'previous' | 'chosen'>,
): CheckoutChoice {
  const offered = offeredChoices(checkout);
  return offered.includes(checkout.chosen) ? checkout.chosen : (offered[0] ?? 'current');
}

/** What a read-only strip says: a worktree by its folder's name, else the current checkout. */
export interface LockedWords {
  readonly label: string;
  readonly branch: string | null;
  /** The whole of it, for a screen reader. */
  readonly spoken: string;
}

export function lockedWords(where: ComposerCheckoutWhere): LockedWords {
  const name = folderNameOf(where.folder);
  const label = where.worktree ? name : CURRENT_CHECKOUT;
  const place = where.worktree
    ? `Works in the worktree ${name}`
    : `Works in the current checkout, ${name}`;
  return {
    label,
    branch: where.branch,
    spoken: where.branch === null ? place : `${place}, on ${where.branch}`,
  };
}

/** The branches a base search shows, and how many more it matched. */
export interface BaseMatches {
  readonly shown: readonly string[];
  readonly more: number;
}

/**
 * The branches whose names hold `query` (any case, each word of it), in the app's order, at most
 * `limit` of them, and how many more matched.
 */
export function matchingBases(
  bases: readonly string[],
  query: string,
  limit = BASES_SHOWN,
): BaseMatches {
  const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const matched = bases.filter((base) => {
    const name = base.toLowerCase();
    return words.every((word) => name.includes(word));
  });
  return { shown: matched.slice(0, limit), more: Math.max(0, matched.length - limit) };
}

/**
 * What a first message carries for a choice: nothing for the current checkout; a new worktree
 * from `base` (fetched from origin first when `startFromOrigin`); the previous worktree by its
 * path. Null where the choice cannot be made: a new worktree with no base, a previous worktree
 * with no path.
 */
export function workspaceStartFor(input: {
  readonly chosen: CheckoutChoice;
  readonly base: string | null;
  readonly startFromOrigin: boolean | null;
  readonly previousPath: string | null;
}): ConversationWorkspaceStart | null {
  switch (input.chosen) {
    case 'current':
      return null;
    case 'new-worktree':
      return input.base === null || input.base.trim() === ''
        ? null
        : {
            type: 'worktree',
            baseRef: input.base,
            startFromOrigin: input.startFromOrigin === true,
          };
    case 'previous-worktree':
      return input.previousPath === null || input.previousPath.trim() === ''
        ? null
        : { type: 'existing_worktree', worktreePath: input.previousPath };
  }
}

/**
 * The strip the composer draws: the app's checkout while the thread's first message is still to be
 * sent, and none once the thread has a run, whatever the app hands in.
 */
export function shownCheckout(
  checkout: ComposerCheckout | null,
  firstMessage: boolean,
): ComposerCheckout | null {
  return firstMessage ? checkout : null;
}

/**
 * What the thread's first message carries, `undefined` for nothing: only the first message, only
 * while the strip offers a choice, and only a choice that asks for a worktree.
 */
export function firstMessageWorkspace(
  checkout: ComposerCheckout | null,
  firstMessage: boolean,
): ConversationWorkspaceStart | undefined {
  if (checkout === null || checkout.locked || !firstMessage || checkout.pending != null) {
    return undefined;
  }
  return checkout.start ?? undefined;
}

/**
 * Why a first message cannot be sent with the strip's choice, or null: the app has not read where
 * it may work yet (`pending`), or a choice asks for a worktree the app could not describe (`start`
 * null). Either would otherwise be sent as the current checkout without a word.
 */
export function checkoutProblem(
  checkout: ComposerCheckout | null,
  firstMessage: boolean,
): string | null {
  if (checkout === null || checkout.locked || !firstMessage) return null;
  if (checkout.pending != null) return checkoutPendingWords(checkout.pending);
  if (checkout.start !== null) return null;
  const chosen = shownChoice(checkout);
  if (chosen === 'new-worktree') return CHOOSE_A_BASE_WORDS;
  if (chosen === 'previous-worktree') return NO_PREVIOUS_WORKTREE_WORDS;
  return null;
}

/** Whether two first messages ask for the same place (both nothing, or the same worktree). */
export function sameWorkspace(
  left: ConversationWorkspaceStart | undefined,
  right: ConversationWorkspaceStart | undefined,
): boolean {
  if (left === undefined || right === undefined) return left === right;
  if (left.type === 'worktree' && right.type === 'worktree') {
    return left.baseRef === right.baseRef && left.startFromOrigin === right.startFromOrigin;
  }
  if (left.type === 'existing_worktree' && right.type === 'existing_worktree') {
    return left.worktreePath === right.worktreePath;
  }
  return false;
}
