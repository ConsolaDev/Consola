/**
 * Where the conversation works, in a quiet row under the message box (`checkout`, `checkout.ts`).
 * An empty conversation whose app offers a choice gets one: the current checkout, a new worktree,
 * or the worktree another conversation worked in last.
 *
 * - **The choice** is a chip naming it (a folder, or a folder with a branch in it), which opens a
 *   menu of the choices above it, each with what it works on beside it (Radix Themes'
 *   `DropdownMenu`, its radio items). One choice alone is said, not offered.
 * - **A new worktree** adds the base it starts from, a chip ("From main") that opens a panel above
 *   it: a search box that keeps the keyboard and the branches the app lists, local then remote.
 *   Up and Down move, Enter picks, as the model picker's list does. Where there is a remote, a
 *   switch beside it says whether the base is fetched from origin first.
 * - **Not read yet** (`pending`): the app still reads where the conversation may work, or its
 *   read failed, which the strip says, with Try again then; the first message waits for it.
 * - **Read only** (`locked`, for a folder that is a worktree already): where it works, a worktree
 *   by its folder's name, and its branch, said whole for a screen reader, with nothing to press.
 * - **Gone** once the thread has a run: the composer draws no strip then, whatever the app hands
 *   in, since the app says where the conversation works elsewhere.
 *
 * It takes the keyboard on no occasion of its own: not as it mounts, and not as the choice
 * changes. A menu or panel the person opened hands the keyboard back to its chip as it closes.
 * It does no I/O: the app hands in what the checkout offers and is told what the person chose.
 */
import { DropdownMenu, Popover, Switch, Text } from '@radix-ui/themes';
import { useEffect, useId, useRef, useState } from 'react';
import type { KeyboardEvent } from 'react';

import { CheckGlyph, ChevronUpGlyph, SearchGlyph } from '../modelPicker/marks.tsx';
import {
  BASE_LABEL,
  CHECKOUT_LABEL,
  checkoutPendingWords,
  choiceDetail,
  choiceWords,
  fromBaseWords,
  lockedWords,
  matchingBases,
  moreBasesWords,
  NO_BASE_MATCHES,
  NO_BASE_WORDS,
  offeredChoices,
  READ_AGAIN_WORDS,
  SEARCH_BASES_PLACEHOLDER,
  shownChoice,
  START_FROM_ORIGIN,
  START_FROM_ORIGIN_DESCRIPTION,
} from './checkout.ts';
import type {
  CheckoutChoice,
  ComposerCheckout,
  ComposerCheckoutPending,
  ComposerCheckoutWhere,
} from './checkout.ts';
import { BranchIcon, FolderIcon, WorktreeIcon } from './icons.tsx';

export function CheckoutStrip({ checkout }: { readonly checkout: ComposerCheckout }) {
  if (checkout.locked) return <LockedCheckout where={checkout.where} />;
  if (checkout.pending != null) return <PendingCheckout pending={checkout.pending} />;
  const choices = offeredChoices(checkout);
  const chosen = shownChoice(checkout);
  return (
    <section aria-label={CHECKOUT_LABEL} className="cui-checkout" data-checkout={chosen}>
      {choices.length > 1 ? (
        <ChoiceMenu checkout={checkout} choices={choices} chosen={chosen} />
      ) : (
        <span className="cui-checkout-said">
          <ChoiceIcon choice={chosen} />
          <span className="cui-checkout-text">{choiceWords(chosen, null)}</span>
        </span>
      )}
      {chosen === 'current' && checkout.where.branch !== null ? (
        <BranchName branch={checkout.where.branch} />
      ) : null}
      {chosen === 'previous-worktree' && checkout.previous !== null ? (
        <>
          <span className="cui-checkout-detail">{checkout.previous.folderName}</span>
          {checkout.previous.branch === null ? null : (
            <BranchName branch={checkout.previous.branch} />
          )}
        </>
      ) : null}
      {chosen === 'new-worktree' ? (
        <>
          <BasePicker checkout={checkout} />
          {checkout.startFromOrigin === null ? null : (
            <OriginSwitch on={checkout.startFromOrigin} change={checkout.setStartFromOrigin} />
          )}
        </>
      ) : null}
    </section>
  );
}

function ChoiceIcon({ choice }: { readonly choice: CheckoutChoice }) {
  return choice === 'current' ? <FolderIcon /> : <WorktreeIcon />;
}

function BranchName({ branch }: { readonly branch: string }) {
  return (
    <span className="cui-checkout-branch">
      <BranchIcon />
      <span className="cui-checkout-text">{branch}</span>
    </span>
  );
}

/** The app still reads where the conversation may work, or its read failed: Try again then. */
function PendingCheckout({ pending }: { readonly pending: ComposerCheckoutPending }) {
  return (
    <section aria-label={CHECKOUT_LABEL} className="cui-checkout" data-pending="">
      <span className="cui-checkout-said">
        <FolderIcon />
        <span className="cui-checkout-text">{checkoutPendingWords(pending)}</span>
      </span>
      {pending.retry === null ? null : (
        <button className="cui-checkout-chip" onClick={pending.retry} type="button">
          {READ_AGAIN_WORDS}
        </button>
      )}
    </section>
  );
}

/** Where a conversation with a run works, said and not offered. */
function LockedCheckout({ where }: { readonly where: ComposerCheckoutWhere }) {
  const words = lockedWords(where);
  return (
    <section aria-label={CHECKOUT_LABEL} className="cui-checkout" data-locked="">
      <span aria-hidden="true" className="cui-checkout-said" title={where.folder}>
        {where.worktree ? <WorktreeIcon /> : <FolderIcon />}
        <span className="cui-checkout-text">{words.label}</span>
      </span>
      {words.branch === null ? null : (
        <span aria-hidden="true" className="cui-checkout-branch">
          <BranchIcon />
          <span className="cui-checkout-text">{words.branch}</span>
        </span>
      )}
      <span className="cui-visually-hidden">{words.spoken}</span>
    </section>
  );
}

/** The chip naming the choice, and its menu above it. */
function ChoiceMenu({
  checkout,
  choices,
  chosen,
}: {
  readonly checkout: ComposerCheckout;
  readonly choices: readonly CheckoutChoice[];
  readonly chosen: CheckoutChoice;
}) {
  return (
    <DropdownMenu.Root>
      <DropdownMenu.Trigger>
        <button
          aria-label={`${CHECKOUT_LABEL}: ${choiceWords(chosen, checkout.previous)}`}
          className="cui-checkout-chip"
          type="button"
        >
          <ChoiceIcon choice={chosen} />
          <span className="cui-checkout-text">{choiceWords(chosen, null)}</span>
          <ChevronUpGlyph />
        </button>
      </DropdownMenu.Trigger>
      <DropdownMenu.Content align="start" side="top" size="1">
        <DropdownMenu.Label>{CHECKOUT_LABEL}</DropdownMenu.Label>
        <DropdownMenu.RadioGroup
          onValueChange={(value) => {
            const choice = choices.find((each) => each === value);
            if (choice !== undefined && choice !== chosen) checkout.choose(choice);
          }}
          value={chosen}
        >
          {choices.map((choice) => {
            const detail = choiceDetail(choice, checkout);
            return (
              <DropdownMenu.RadioItem
                key={choice}
                textValue={choiceWords(choice, null)}
                value={choice}
              >
                {/* The menu is drawn in a portal, outside the composer's styles. */}
                <Text>{choiceWords(choice, null)}</Text>
                {detail === null ? null : (
                  <Text color="gray" ml="2" truncate>
                    {detail}
                  </Text>
                )}
              </DropdownMenu.RadioItem>
            );
          })}
        </DropdownMenu.RadioGroup>
      </DropdownMenu.Content>
    </DropdownMenu.Root>
  );
}

/** The base a new worktree starts from: a chip, and the panel of branches above it. */
function BasePicker({ checkout }: { readonly checkout: ComposerCheckout }) {
  const [panelOpen, setPanelOpen] = useState(false);
  return (
    <Popover.Root onOpenChange={setPanelOpen} open={panelOpen}>
      <Popover.Trigger>
        <button
          aria-label={`${BASE_LABEL}: ${checkout.base ?? NO_BASE_WORDS}`}
          className="cui-checkout-chip"
          data-base=""
          type="button"
        >
          <BranchIcon />
          <span className="cui-checkout-text">{fromBaseWords(checkout.base)}</span>
          <ChevronUpGlyph />
        </button>
      </Popover.Trigger>
      {panelOpen ? (
        <BasePanel
          base={checkout.base}
          bases={checkout.bases}
          choose={(base) => {
            if (base !== checkout.base) checkout.chooseBase(base);
            setPanelOpen(false);
          }}
        />
      ) : null}
    </Popover.Root>
  );
}

/** The open panel: mounted only while open, so each opening starts with its search empty. */
function BasePanel({
  bases,
  base,
  choose,
}: {
  readonly bases: readonly string[];
  readonly base: string | null;
  readonly choose: (base: string) => void;
}) {
  const ids = useId();
  const listId = `${ids}-bases`;
  const search = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const [query, setQuery] = useState('');
  const [highlightName, setHighlightName] = useState<string | null>(null);
  const { shown, more } = matchingBases(bases, query);
  const keyed = highlightName === null ? -1 : shown.indexOf(highlightName);
  const onBase = query.trim() === '' && base !== null ? shown.indexOf(base) : -1;
  const highlight = keyed !== -1 ? keyed : onBase !== -1 ? onBase : shown.length > 0 ? 0 : -1;
  const highlighted = shown[highlight];

  // The highlighted branch stays in view as the keys move it.
  useEffect(() => {
    if (highlight < 0) return;
    list.current
      ?.querySelector<HTMLElement>(`[data-row-index="${highlight}"]`)
      ?.scrollIntoView({ block: 'nearest' });
  }, [highlight]);

  const onSearchKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.nativeEvent.isComposing) return;
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      if (shown.length === 0) return;
      const step = event.key === 'ArrowDown' ? 1 : -1;
      const next = Math.min(shown.length - 1, Math.max(0, highlight + step));
      setHighlightName(shown[next] ?? null);
      return;
    }
    if (event.key === 'Enter') {
      event.preventDefault();
      if (highlighted !== undefined) choose(highlighted);
    }
  };

  return (
    <Popover.Content
      align="start"
      aria-label={BASE_LABEL}
      className="consola-conversation cui-checkout-popover"
      onOpenAutoFocus={(event) => {
        event.preventDefault();
        search.current?.focus();
      }}
      side="top"
      sideOffset={6}
    >
      <div className="cui-model-search">
        <SearchGlyph />
        <input
          aria-activedescendant={highlight < 0 ? undefined : `${listId}-${highlight}`}
          aria-autocomplete="list"
          aria-controls={listId}
          aria-expanded="true"
          aria-label="Search branches"
          autoComplete="off"
          className="cui-model-search-input"
          onChange={(event) => {
            setQuery(event.currentTarget.value);
            setHighlightName(null);
          }}
          onKeyDown={onSearchKeyDown}
          placeholder={SEARCH_BASES_PLACEHOLDER}
          ref={search}
          role="combobox"
          spellCheck={false}
          type="text"
          value={query}
        />
      </div>
      <div
        aria-label="Branches"
        className="cui-checkout-bases"
        id={listId}
        ref={list}
        role="listbox"
      >
        {shown.map((name, index) => (
          // biome-ignore lint/a11y/useKeyWithClickEvents lint/a11y/useFocusableInteractive: the search box keeps the keyboard and points at its rows with aria-activedescendant; a row only answers the pointer
          <div
            aria-selected={index === highlight}
            className="cui-checkout-base"
            data-current={name === base ? '' : undefined}
            data-row-index={index}
            id={`${listId}-${index}`}
            key={name}
            onClick={() => choose(name)}
            onMouseDown={(event) => event.preventDefault()}
            onPointerMove={() => {
              if (index !== highlight) setHighlightName(name);
            }}
            role="option"
          >
            <BranchIcon />
            <span className="cui-checkout-base-name">{name}</span>
            {name === base ? <CheckGlyph /> : null}
          </div>
        ))}
      </div>
      {shown.length === 0 ? <p className="cui-checkout-bases-note">{NO_BASE_MATCHES}</p> : null}
      {more > 0 ? <p className="cui-checkout-bases-note">{moreBasesWords(more)}</p> : null}
    </Popover.Content>
  );
}

/** Whether the base is fetched from origin first: a small switch, the whole row its label. */
function OriginSwitch({
  on,
  change,
}: {
  readonly on: boolean;
  readonly change: (on: boolean) => void;
}) {
  const ids = useId();
  const switchId = `${ids}-origin`;
  const wordsId = `${ids}-origin-words`;
  return (
    <span className="cui-checkout-origin" title={START_FROM_ORIGIN_DESCRIPTION}>
      <Switch
        aria-describedby={wordsId}
        checked={on}
        id={switchId}
        onCheckedChange={change}
        size="1"
      />
      <label className="cui-checkout-text" htmlFor={switchId}>
        {START_FROM_ORIGIN}
      </label>
      <span className="cui-visually-hidden" id={wordsId}>
        {START_FROM_ORIGIN_DESCRIPTION}
      </span>
    </span>
  );
}
