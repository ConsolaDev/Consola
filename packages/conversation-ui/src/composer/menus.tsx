/**
 * The composer's `/`, `$` and `@` menus (CON-262), as t3's chat had them: the word under the
 * caret opens one (`conversation-client`'s `composer-menu`, t3's own rules, scores, labels and
 * words), and the menu lists what it asks for above the text.
 *
 * - **Opening and closing** (t3's `useComposerTriggerState`): typing opens the menu of the word at
 *   the caret, moving the caret only closes it, and Escape dismisses it until that word changes.
 * - **Keys** (t3's `composerCommandKeyHandler`): ↑ and ↓ move round the rows, Enter or Tab picks
 *   the highlighted row, else the first, and Escape closes; a click picks too, and the pointer
 *   highlights the row it moves over. The highlighted row scrolls into view.
 * - **What a pick does** (`composerPick`): a command, a skill or a file replaces the word with
 *   `/name `, `$name ` or a Markdown link to the file; `/model` removes the word and opens the
 *   model picker the app put in the box's row (`ComposerModelPickerContext`); `/clear` removes it
 *   and arms a fresh context for the next message; `/side` and `/btw` (where the app starts side
 *   chats, `sideChat`) write `/side ` for the message to follow, and do nothing while side chats
 *   say why not.
 * - **What it reads** is the app's (`ComposerMenusSource`): the session folder's commands and
 *   skills (`conversation-client`'s composer catalog, which it asks to look again as the person
 *   types in a menu) and the folder's files, searched as the `@` word changes (the client waits
 *   120 ms; a newer word aborts the older search).
 */
import type {
  ComposerCommandItem,
  ComposerPathEntry,
  ComposerTrigger,
} from '@consola/conversation-client/composer-menu';
import {
  COMPOSER_MENU_LABELS,
  composerMenu,
  composerPick,
  composerMenuLoadingText,
  composerSuggestionOptionId,
  detectComposerTrigger,
  formatProviderSkillDisplayName,
  nudgedComposerMenuItemId,
  resolveComposerMenuActiveItemId,
  SKILL_SOURCE_LABELS,
  skillSourceKind,
} from '@consola/conversation-client/composer-menu';
import type { AttachmentToUpload } from '@consola/conversation-client/operations';
import type { ComposerCatalog } from '@consola/conversation-client/state/composer-catalog';
import { createContext, useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import type { KeyboardEvent, ReactNode } from 'react';

/** What the app hands the composer's menus: what `/` and `$` list, and the `@` menu's search. */
export interface ComposerMenusSource {
  /** The thread's harness (its driver kind), which each row's id names, as t3's does. */
  readonly provider: string;
  /** The session folder's commands and skills (`conversation-client`'s composer catalog). */
  readonly catalog: ComposerCatalog;
  /** Asks the catalog to look again (a scan when the folder's is missing or stale). */
  readonly checkCatalog?: (() => void) | undefined;
  /** Asks the catalog to scan the folder again, after `/reload-skills` or `/reload-plugins`. */
  readonly reloadCatalog?: (() => void) | undefined;
  /** The folder's files and folders matching `query` (`searchComposerPaths`); none without it. */
  readonly searchPaths?:
    | ((query: string, signal: AbortSignal) => Promise<readonly ComposerPathEntry[]>)
    | undefined;
  /** The host starts a fresh context in the same thread (its `freshContext`): `/clear` is offered. */
  readonly freshContext?: boolean | undefined;
  /**
   * `/side` and `/btw` (CON-262): the app's way to start a side chat, or why it cannot now. Left
   * out, neither is listed, as t3 lists neither where side chats are not available.
   */
  readonly sideChat?: ComposerSideChats | undefined;
}

/** What a side chat starts with: the text after `/side`, what it carries, and its title's seed. */
export interface ComposerSideChatMessage {
  readonly text: string;
  readonly attachments: readonly AttachmentToUpload[];
  readonly titleSeed: string;
}

/** What became of a start: started, or why not (null where another start was under way). */
export type ComposerSideChatOutcome =
  | { readonly started: true }
  | { readonly started: false; readonly reason: string | null };

/** How the composer starts side chats (`conversation-client`'s `startSideChat`, run by the app). */
export interface ComposerSideChats {
  /** Why no side chat may start now (t3's `sideChatDisabledReason`), or null when one may. */
  readonly disabledReason: string | null;
  /** Starts one with `message`, or an empty one without (a bare `/side`), and opens it. */
  readonly start: (
    message: ComposerSideChatMessage | undefined,
  ) => Promise<ComposerSideChatOutcome>;
}

/**
 * Where `/model` opens the model picker: a picker drawn in the composer's row registers its way to
 * open (`ModelPicker` does), and the composer calls it.
 */
export interface ComposerModelPickerOpener {
  /**
   * The picker registers what opens it. `/model` calls that with `returnFocus`, which gives the
   * keyboard back to the composer's box, the caret where it was: no chip was pressed, so the
   * picker calls it as it closes rather than focusing its own chip.
   */
  readonly register: (opensPicker: (returnFocus: () => void) => void) => () => void;
}

export const ComposerModelPickerContext = createContext<ComposerModelPickerOpener | null>(null);

const isSameTrigger = (a: ComposerTrigger | null, b: ComposerTrigger | null) =>
  a !== null && b !== null && a.kind === b.kind && a.rangeStart === b.rangeStart;

/** t3's `useComposerTriggerState`: edits open, caret moves only close, Escape dismisses a word. */
function useTriggerState() {
  const [trigger, setActiveTrigger] = useState<ComposerTrigger | null>(null);
  const active = useRef<ComposerTrigger | null>(null);
  const dismissed = useRef<ComposerTrigger | null>(null);
  const activate = (next: ComposerTrigger | null) => {
    active.current = next;
    setActiveTrigger(next);
  };
  return {
    trigger,
    active,
    /** After a text edit, with the trigger at the caret. */
    edited(candidate: ComposerTrigger | null) {
      if (isSameTrigger(dismissed.current, candidate)) {
        activate(null);
        return;
      }
      dismissed.current = null;
      activate(candidate);
    },
    /** After the caret moved without an edit, with the trigger at the caret. */
    followCaret(candidate: ComposerTrigger | null) {
      if (!isSameTrigger(dismissed.current, candidate)) dismissed.current = null;
      activate(isSameTrigger(active.current, candidate) ? candidate : null);
    },
    dismiss(candidate: ComposerTrigger | null) {
      dismissed.current = candidate;
      activate(null);
    },
  };
}

interface PathSearch {
  readonly query: string | null;
  readonly entries: readonly ComposerPathEntry[];
  readonly searchedQuery: string;
  readonly pending: boolean;
}

const NO_PATHS: PathSearch = { query: null, entries: [], searchedQuery: '', pending: false };

/** The `@` menu's search: the app's, for the word's query, the older one aborted. */
function usePathSearch(source: ComposerMenusSource | undefined, query: string | null): PathSearch {
  const [search, setSearch] = useState<PathSearch>(NO_PATHS);
  const searchPaths = source?.searchPaths;
  useEffect(() => {
    if (query === null || searchPaths === undefined) {
      setSearch(NO_PATHS);
      return undefined;
    }
    const asked = query.trim();
    setSearch((current) => ({ ...current, query: asked, pending: true }));
    const aborted = new AbortController();
    searchPaths(asked, aborted.signal).then(
      (entries) => {
        if (aborted.signal.aborted) return;
        setSearch({ query: asked, entries, searchedQuery: asked, pending: false });
      },
      () => {
        if (aborted.signal.aborted) return;
        setSearch({ query: asked, entries: [], searchedQuery: asked, pending: false });
      },
    );
    return () => aborted.abort();
  }, [query, searchPaths]);
  return search;
}

/** What the composer tells the menus of itself, each render. */
export interface ComposerMenusInput {
  readonly source: ComposerMenusSource | undefined;
  readonly text: string;
  readonly hasAttachments: boolean;
  /** `/clear` may be offered: the thread has messages and no request waits. */
  readonly freshSession: boolean;
  /** The text box, whose caret the menus read. */
  readonly box: { readonly current: HTMLTextAreaElement | null };
  /** Replaces a range of the text and puts the caret after `replacement`. */
  readonly replace: (rangeStart: number, rangeEnd: number, replacement: string) => void;
  /** t3's own commands: `/model` and `/clear`. */
  readonly onCommand: (command: 'model' | 'clear') => void;
}

/** The menus' state and handlers, which the composer wires into its text box. */
export function useComposerMenus(input: ComposerMenusInput) {
  const { source, text } = input;
  const triggers = useTriggerState();
  const trigger = source === undefined ? null : triggers.trigger;
  const listId = useId();
  const [highlighted, setHighlighted] = useState<{ id: string | null; key: string | null }>({
    id: null,
    key: null,
  });
  const paths = usePathSearch(source, trigger?.kind === 'path' ? trigger.query : null);
  const menu = composerMenu({
    trigger: trigger?.kind === 'pull-request' ? null : trigger,
    text,
    provider: source?.provider ?? '',
    slashCommands: source?.catalog.slashCommands ?? [],
    skills: source?.catalog.skills ?? [],
    scanning: source?.catalog.scanning ?? false,
    paths: {
      entries: paths.entries,
      searchedQuery: paths.searchedQuery,
      pending: paths.pending || (paths.query ?? null) !== (trigger?.query.trim() ?? null),
    },
    freshSession: input.freshSession && source?.freshContext === true,
    hasAttachments: input.hasAttachments,
    ...(source?.sideChat === undefined
      ? {}
      : { sideChat: { disabledReason: source.sideChat.disabledReason } }),
  });
  const shown = trigger !== null && trigger.kind !== 'pull-request';
  const searchKey = shown ? `${trigger.kind}:${trigger.query.trim().toLowerCase()}` : null;
  const activeId = shown
    ? resolveComposerMenuActiveItemId({
        items: menu.items,
        highlightedItemId: highlighted.id,
        currentSearchKey: searchKey,
        highlightedSearchKey: highlighted.key,
      })
    : null;
  const activeItem = menu.items.find((item) => item.id === activeId) ?? null;

  // t3's composer looks at the folder's commands and skills again as the person types in a menu.
  const checkCatalog = source?.checkCatalog;
  const catalogKind = trigger?.kind === 'slash-command' || trigger?.kind === 'skill';
  const catalogQuery = catalogKind ? trigger.query : null;
  useEffect(() => {
    if (catalogQuery !== null) checkCatalog?.();
  }, [catalogQuery, checkCatalog]);

  const triggerAt = (value: string, caret: number) => detectComposerTrigger(value, caret);

  const pick = (item: ComposerCommandItem) => {
    const box = input.box.current;
    const at = triggers.active.current;
    if (box === null || at === null) return;
    const value = box.value;
    // The word under the caret now: a pick from a menu of another word does nothing.
    const now = triggerAt(value, box.selectionStart);
    if (!isSameTrigger(now, at) || now === null) return;
    const picked = composerPick(item, now, value, {
      sideChatDisabledReason: source?.sideChat?.disabledReason ?? null,
    });
    if (picked === null) return;
    setHighlighted({ id: null, key: null });
    if (picked.kind === 'command') {
      input.replace(picked.rangeStart, picked.rangeEnd, '');
      triggers.edited(null);
      input.onCommand(picked.command);
      return;
    }
    input.replace(picked.rangeStart, picked.rangeEnd, picked.text);
    const after = `${value.slice(0, picked.rangeStart)}${picked.text}`;
    triggers.edited(triggerAt(after, after.length));
  };

  return {
    shown,
    trigger,
    menu,
    listId,
    activeItem,
    optionId: activeItem === null ? undefined : composerSuggestionOptionId(listId, activeItem.id),
    /** After the person typed: the menu of the word at the caret opens. */
    edited(value: string, caret: number) {
      if (source === undefined) return;
      triggers.edited(triggerAt(value, caret));
    },
    /** After the caret moved: a menu stays open only on its own word. */
    caretMoved(value: string, caret: number) {
      if (source === undefined) return;
      triggers.followCaret(triggerAt(value, caret));
    },
    /** The menu's keys; true when the key was the menu's. */
    onKeyDown(event: KeyboardEvent<HTMLTextAreaElement>): boolean {
      if (!shown) return false;
      if (event.nativeEvent.isComposing || event.keyCode === 229) return false;
      if (event.key === 'Escape') {
        triggers.dismiss(trigger);
        return true;
      }
      const items = menu.items;
      const modified = event.metaKey || event.ctrlKey;
      if (event.key === 'Enter' && modified && !event.shiftKey && !event.altKey) {
        // It would send the half-typed word into the running turn: it picks, or waits for what may
        // match. With nothing to pick, the word is the person's own (`$HOME`), and it sends like Enter.
        const choice = activeItem ?? items[0];
        if (choice !== undefined) pick(choice);
        return choice !== undefined || menu.isLoading;
      }
      if (event.shiftKey || event.altKey || modified) return false;
      if ((event.key === 'ArrowDown' || event.key === 'ArrowUp') && items.length > 0) {
        setHighlighted({
          id: nudgedComposerMenuItemId(items, activeId, event.key),
          key: searchKey,
        });
        return true;
      }
      const selected = activeItem ?? items[0];
      if ((event.key === 'Enter' || event.key === 'Tab') && selected !== undefined) {
        pick(selected);
        return true;
      }
      return false;
    },
    highlight(id: string) {
      setHighlighted({ id, key: searchKey });
    },
    pick,
  };
}

/** A file or a folder, by its kind. */
function PathIcon({ kind }: { readonly kind: ComposerPathEntry['kind'] }) {
  return (
    <svg
      aria-hidden="true"
      className="cui-menu-icon"
      focusable="false"
      height="14"
      viewBox="0 0 16 16"
      width="14"
    >
      {kind === 'directory' ? (
        <path
          d="M2 4.5h4l1.5 1.5H14v6.5H2z"
          fill="none"
          stroke="currentColor"
          strokeLinejoin="round"
        />
      ) : (
        <path
          d="M4 2h5l3 3v9H4z M9 2v3h3"
          fill="none"
          stroke="currentColor"
          strokeLinejoin="round"
        />
      )}
    </svg>
  );
}

/** The menu above the text: its rows, or what it waits for, or t3's words with none. */
export function ComposerMenu({
  menus,
}: {
  readonly menus: ReturnType<typeof useComposerMenus>;
}): ReactNode {
  const list = useRef<HTMLDivElement>(null);
  const activeId = menus.activeItem?.id ?? null;
  // The highlighted row scrolls into view, as t3's does.
  useLayoutEffect(() => {
    if (activeId === null || list.current === null) return;
    const row = list.current.querySelector<HTMLElement>(
      `[data-composer-item-id="${CSS.escape(activeId)}"]`,
    );
    row?.scrollIntoView({ block: 'nearest' });
  }, [activeId]);
  if (!menus.shown || menus.trigger === null) return null;
  const kind = menus.trigger.kind;
  const { items, isLoading, emptyState } = menus.menu;
  return (
    <div className="cui-composer-menu" data-composer-menu={kind} ref={list}>
      {items.length > 0 ? (
        <div
          aria-label={COMPOSER_MENU_LABELS[kind]}
          className="cui-menu-list"
          id={menus.listId}
          role="listbox"
        >
          {items.map((item) => {
            const active = item.id === activeId;
            const sourceKind = item.type === 'skill' ? skillSourceKind(item.skill) : null;
            return (
              // A row takes no keyboard: the text box keeps it, names the row it highlights
              // (`aria-activedescendant`) and picks it with Enter or Tab, as t3's does.
              // biome-ignore lint/a11y/useKeyWithClickEvents: the text box holds the keyboard for its rows
              <div
                aria-selected={active}
                className="cui-menu-row"
                data-active={active ? '' : undefined}
                data-composer-item-id={item.id}
                id={composerSuggestionOptionId(menus.listId, item.id)}
                key={item.id}
                onClick={() => menus.pick(item)}
                onMouseDown={(event) => event.preventDefault()}
                onMouseMove={() => {
                  if (!active) menus.highlight(item.id);
                }}
                role="option"
                tabIndex={-1}
              >
                {item.type === 'path' ? <PathIcon kind={item.pathKind} /> : null}
                <span className="cui-menu-label">
                  {kind === 'slash-command' && item.type === 'skill' ? (
                    <>
                      <span className="cui-menu-prefix">/skill:</span>
                      {formatProviderSkillDisplayName(item.skill)}
                    </>
                  ) : (
                    item.label
                  )}
                </span>
                <span className="cui-menu-description" title={item.description}>
                  {item.description}
                </span>
                {sourceKind === null ? null : (
                  <span className="cui-menu-badge">
                    {kind === 'skill'
                      ? SKILL_SOURCE_LABELS[sourceKind].skillLabel
                      : SKILL_SOURCE_LABELS[sourceKind].label}
                  </span>
                )}
              </div>
            );
          })}
        </div>
      ) : (
        <p className="cui-menu-empty" role="status">
          {isLoading ? composerMenuLoadingText(kind) : emptyState}
        </p>
      )}
    </div>
  );
}
