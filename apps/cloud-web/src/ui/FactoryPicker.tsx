import { Popover } from '@radix-ui/themes';
import { Check, LayoutList, Plus, Search } from 'lucide-react';
import { useEffect, useId, useRef, useState } from 'react';
import type { KeyboardEvent, ReactNode } from 'react';
import type { NamedFactory } from '../domain/dashboardPlace';
import {
  ALL_FACTORIES,
  NEW_FACTORY,
  newFactoryNamed,
  noFactoryMatches,
  PICKER_PLACEHOLDER,
  PICKER_SEARCH_LABEL,
  SWITCH_FACTORY,
} from '../domain/factoryMessages';
import { factoriesNamed, newFactoryNameOf } from '../domain/factoryPicker';
import { FactoryTile } from './FactoryTile';
import { Highlighted } from './Highlighted';

/** One row of the picker: a factory, a new one by the name typed, or one of its foot's two. */
type Item =
  | { kind: 'factory'; factory: NamedFactory }
  | { kind: 'create'; name: string }
  | { kind: 'all' }
  | { kind: 'new' };

/**
 * Where the keyboard starts as the list changes: on the current factory while nothing is typed
 * (the factories come first, in the list's order), else on the first match.
 */
function startOf(
  factories: readonly NamedFactory[],
  query: string,
  currentId: string | null,
): number {
  if (query.trim() !== '') return 0;
  return Math.max(
    factories.findIndex((factory) => factory.id === currentId),
    0,
  );
}

/**
 * The factory picker, after Entire's: a popover with a search field that takes the keyboard
 * ("Switch to…") over the factories, each its tile and its whole name, the current one ticked,
 * filtered as the person types (`factoriesNamed`, the part that matched marked); at its foot All
 * factories (the Factories page) and New factory. Typing a name no factory has offers a new one by
 * that name, which opens New factory with it filled in.
 *
 * It is a combobox over one listbox: the keyboard stays in the field while the arrows, Home and
 * End move through the rows (`aria-activedescendant`) and Enter takes one. Escape closes it and
 * hands the keyboard back to what opened it, as a click outside closes it. The trigger is the
 * caller's, inside `children` (`PickerTrigger`): the panel's, or the chevron beside the factory in
 * the breadcrumb bar, which lines the picker up with the factory's name (`PickerAnchor`).
 */
export function FactoryPicker({
  factories,
  current,
  onPick,
  onAll,
  onNew,
  align = 'start',
  children,
}: {
  factories: readonly NamedFactory[];
  /** The factory the panel shows, ticked; null when none is. */
  current: NamedFactory | null;
  onPick: (factory: NamedFactory) => void;
  onAll: () => void;
  /** New factory, its name filled in when one was typed. */
  onNew: (name?: string) => void;
  align?: 'start' | 'center' | 'end';
  /** What holds the trigger (`PickerTrigger`), and the anchor, when there is one. */
  children: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      {children}
      {open && (
        <PickerContent
          factories={factories}
          current={current}
          align={align}
          onClose={() => setOpen(false)}
          onPick={onPick}
          onAll={onAll}
          onNew={onNew}
        />
      )}
    </Popover.Root>
  );
}

/** What opens the picker: a button, inside `FactoryPicker`. */
export const PickerTrigger = Popover.Trigger;

/**
 * What the picker lines up with, when it is not its trigger alone: a box of its own, laid over
 * what it stands for (Radix Themes' anchor renders no children).
 */
export const PickerAnchor = Popover.Anchor;

/** The popover itself, mounted only while open, so each opening starts with nothing typed. */
function PickerContent({
  factories,
  current,
  align,
  onClose,
  onPick,
  onAll,
  onNew,
}: {
  factories: readonly NamedFactory[];
  current: NamedFactory | null;
  align: 'start' | 'center' | 'end';
  onClose: () => void;
  onPick: (factory: NamedFactory) => void;
  onAll: () => void;
  onNew: (name?: string) => void;
}) {
  const listId = useId();
  const input = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState('');
  const matching = factoriesNamed(factories, query);
  const named = matching.length === 0 ? newFactoryNameOf(query) : null;
  const found: Item[] = [
    ...matching.map((factory): Item => ({ kind: 'factory', factory })),
    ...(named === null ? [] : [{ kind: 'create', name: named } as const]),
  ];
  const items: Item[] = [...found, { kind: 'all' }, { kind: 'new' }];
  const [active, setActive] = useState(() => startOf(factories, '', current?.id ?? null));
  // What the person does takes the keyboard elsewhere (a page, New factory's dialog): the
  // popover then hands it back to its trigger only when it closes with nothing chosen.
  const handedOn = useRef(false);

  const optionId = (index: number) => `${listId}-${index}`;
  const shown = Math.min(active, items.length - 1);

  // The current factory is in view as the picker opens, however far down the list it is.
  const opened = useRef(shown);
  useEffect(() => {
    document.getElementById(`${listId}-${opened.current}`)?.scrollIntoView({ block: 'nearest' });
  }, [listId]);

  function take(item: Item | undefined) {
    if (!item) return;
    handedOn.current = item.kind === 'create' || item.kind === 'new';
    onClose();
    switch (item.kind) {
      case 'factory':
        onPick(item.factory);
        return;
      case 'create':
        onNew(item.name);
        return;
      case 'all':
        onAll();
        return;
      case 'new':
        onNew();
    }
  }

  function moveTo(index: number) {
    setActive(index);
    document.getElementById(optionId(index))?.scrollIntoView({ block: 'nearest' });
  }

  /** Where a key moves the keyboard's row, wrapping at either end; undefined for any other key. */
  function moveOf(key: string): number | undefined {
    const last = items.length - 1;
    switch (key) {
      case 'ArrowDown':
        return shown >= last ? 0 : shown + 1;
      case 'ArrowUp':
        return shown <= 0 ? last : shown - 1;
      case 'Home':
        return 0;
      case 'End':
        return last;
      default:
        return undefined;
    }
  }

  function onKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (event.nativeEvent.isComposing) return;
    const to = moveOf(event.key);
    if (to !== undefined) {
      event.preventDefault();
      moveTo(to);
    } else if (event.key === 'Enter') {
      event.preventDefault();
      take(items[shown]);
    } else if (event.key === 'Escape' || event.key === 'Tab') {
      // Closed here, and taken, so nothing behind the popover (the narrow panel) closes too; the
      // keyboard goes back to the trigger.
      event.preventDefault();
      onClose();
    }
  }

  const option = (item: Item, index: number) => {
    const props = {
      id: optionId(index),
      role: 'option',
      'aria-selected': index === shown,
      'data-active': index === shown || undefined,
      onMouseMove: () => {
        if (index !== shown) setActive(index);
      },
      // The field keeps the keyboard through a click.
      onMouseDown: (event: { preventDefault: () => void }) => event.preventDefault(),
      onClick: () => take(item),
    } as const;
    switch (item.kind) {
      case 'factory': {
        const isCurrent = item.factory.id === current?.id;
        return (
          <div key={item.factory.id} {...props} className="picker-option" title={item.factory.name}>
            <FactoryTile factory={item.factory} size={18} />
            <span className="picker-option-name">
              <Highlighted text={item.factory.name} query={query} />
            </span>
            {isCurrent && (
              <>
                <Check className="picker-option-check" size={14} aria-hidden="true" />
                <span className="sr-only">, current</span>
              </>
            )}
          </div>
        );
      }
      case 'create':
        return (
          <div key="create" {...props} className="picker-option" title={newFactoryNamed(item.name)}>
            <span className="picker-option-icon" aria-hidden="true">
              <Plus size={14} />
            </span>
            <span className="picker-option-name">{newFactoryNamed(item.name)}</span>
          </div>
        );
      case 'all':
        return (
          <div key="all" {...props} className="picker-option picker-option-quiet">
            <span className="picker-option-icon" aria-hidden="true">
              <LayoutList size={14} />
            </span>
            <span className="picker-option-name">{ALL_FACTORIES}</span>
          </div>
        );
      case 'new':
        return (
          <div key="new" {...props} className="picker-option picker-option-quiet">
            <span className="picker-option-icon" aria-hidden="true">
              <Plus size={14} />
            </span>
            <span className="picker-option-name">{NEW_FACTORY}</span>
          </div>
        );
    }
  };

  return (
    <Popover.Content
      className="factory-picker"
      size="1"
      align={align}
      sideOffset={4}
      aria-label={SWITCH_FACTORY}
      onOpenAutoFocus={(event) => {
        event.preventDefault();
        input.current?.focus();
      }}
      onCloseAutoFocus={(event) => {
        if (handedOn.current) event.preventDefault();
      }}
    >
      <div className="picker-search">
        <Search size={14} aria-hidden="true" />
        <input
          ref={input}
          className="picker-search-input"
          type="text"
          role="combobox"
          aria-label={PICKER_SEARCH_LABEL}
          aria-expanded="true"
          aria-controls={listId}
          aria-autocomplete="list"
          aria-activedescendant={optionId(shown)}
          placeholder={PICKER_PLACEHOLDER}
          autoComplete="off"
          spellCheck={false}
          value={query}
          onChange={(event) => {
            const next = event.target.value;
            setQuery(next);
            setActive(startOf(factories, next, current?.id ?? null));
          }}
          onKeyDown={onKeyDown}
        />
      </div>
      {matching.length === 0 && query.trim() !== '' && (
        <p className="picker-empty" role="status">
          {noFactoryMatches(query)}
        </p>
      )}
      <div id={listId} role="listbox" aria-label="Factories" className="picker-list">
        {found.length > 0 && <div className="picker-found">{found.map(option)}</div>}
        <div className="picker-foot">
          {option({ kind: 'all' }, found.length)}
          {option({ kind: 'new' }, found.length + 1)}
        </div>
      </div>
    </Popover.Content>
  );
}
