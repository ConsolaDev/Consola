/**
 * The model picker an app puts in the composer's bottom row (`ConversationComposer`'s
 * `controls`): a small chip naming the model the next message runs on (its provider's mark, its
 * short name and its thinking level), which opens a panel above it, as t3's chat has it:
 *
 * - **A rail** on the left: Favourites (a star), then one button per provider instance offered.
 *   A session keeps its harness, so an app offers the thread's own instance alone: the rail then
 *   holds the star and that provider's mark.
 * - **The models**: a search box and the list, each row the provider's mark, the model's name, a
 *   check on the one picked, a star to keep it among the favourites, and ⌘1 to ⌘9 on the first
 *   nine. Up and Down move through the list from the search box, Enter picks, and ⌘1 to ⌘9 (or
 *   Ctrl) pick while the panel is open, a chord the panel keeps to itself, so an app's own use of
 *   it does not fire too.
 * - **Thinking Level**, beside them, for a model that offers levels: its levels, a check on the
 *   one chosen. Picking a model that has levels moves the keyboard to them; picking a level, or a
 *   model with none, closes the panel and gives the keyboard back to the chip, as Escape does;
 *   to the composer's box instead, the caret where it was, when its `/model` opened the panel.
 * - **Ultracode**, under the levels after a divider, for a model that offers it, as the Claude
 *   app's Effort menu has it: its name and a switch, then a muted line of what it does and "Learn
 *   more" on its CLI's page (`modes.ts`). It is independent of the level: a press sets it on the
 *   selection and the panel stays open. Tab reaches it from the levels (one stop, whose arrows move
 *   between them alone). A model with Ultracode and no levels has a column of it alone.
 * - **The speed**, in the panel's foot on the left, for a model that offers one: a chip naming
 *   it, which opens the speed switcher (`SpeedControl`), drawn as the access mode's on the right
 *   is: "Standard" or "Fast" (a service tier's choices, for a harness that has tiers), with what
 *   each does. A press sets the option on the selection and closes the switcher, the keyboard
 *   back on its chip and this panel open. The picker's chip says the speed and Ultracode after
 *   the level: a bolt while a fast speed is on, a workflow glyph while Ultracode is, and in its
 *   name for a screen reader.
 * - **The access mode**, in the panel's foot on the right, as t3's has it: what the thread may do
 *   unasked (`PermissionsControl`). Only when the app says it can change it
 *   (`onRuntimeModeChange`) is it a chip that opens the permissions switcher; otherwise it is
 *   said, not offered.
 *
 * It does no I/O and keeps nothing: what the person picks goes to the app
 * (`onSelectionChange`, a whole `ModelSelection` on the provider offered, the thinking level,
 * speed and Ultracode as its options), which hands it to the composer as `modelSelection`; the
 * favourites are the app's to keep (`favourites`, `onFavouritesChange`).
 */
import type { ModelSelection, ProviderDriverKind, RuntimeMode } from '@consola/conversation';
import { Popover, Switch } from '@radix-ui/themes';
import { useContext, useEffect, useId, useMemo, useRef, useState } from 'react';
import type { KeyboardEvent, RefObject } from 'react';

import { ComposerModelPickerContext } from '../composer/menus.tsx';
import {
  BoltGlyph,
  CheckGlyph,
  ChevronGlyph,
  ExternalGlyph,
  ProviderMark,
  SearchGlyph,
  StarGlyph,
  WorkflowGlyph,
} from './marks.tsx';
import {
  currentLevel,
  currentSpeed,
  isFavourite,
  JUMP_KEYS,
  jumpIndexOf,
  listedModels,
  matchesSearch,
  modelModesOf,
  modesWords,
  rowKey,
  rowOf,
  shortNameOf,
  thinkingLevelsOf,
  toggledFavourite,
  withModel,
  withOption,
} from './models.ts';
import type {
  ModelFavourite,
  ModelPickerProvider,
  ModelRow,
  ModelToggle,
  ThinkingLevel,
  ThinkingLevels,
} from './models.ts';
import { ultracodeWords } from './modes.ts';
import { PermissionsControl } from './PermissionsControl.tsx';
import { runtimeModesOffered } from './permissions.ts';
import { SpeedControl } from './SpeedControl.tsx';

/** The heading of the column of a model's thinking levels. */
export const THINKING_LEVEL_HEADING = 'Thinking Level';
/** The search box's placeholder. */
export const SEARCH_MODELS_PLACEHOLDER = 'Search models…';
/** What the Favourites tab says before any model is starred. */
export const NO_FAVOURITES_WORDS = 'No favourites yet. Star a model to keep it here.';
/** What the list says when the search matches nothing. */
export const NO_MATCH_WORDS = 'No model matches.';

export interface ModelPickerProps {
  /**
   * The provider instances whose models may be picked: the thread's own alone, since a session
   * keeps its harness (the host refuses a model of another).
   */
  readonly providers: readonly ModelPickerProvider[];
  /** What the next message runs on: the thread's selection until the person picks another. */
  readonly selection: ModelSelection;
  /** The person's pick: a model of a provider offered, its thinking level as its options. */
  readonly onSelectionChange: (selection: ModelSelection) => void;
  /** The models the person starred, as the app keeps them. Left out, there is no star. */
  readonly favourites?: readonly ModelFavourite[] | undefined;
  readonly onFavouritesChange?: ((favourites: readonly ModelFavourite[]) => void) | undefined;
  /** The thread's access mode, said in the panel's foot; left out, the foot says none. */
  readonly runtimeMode?: RuntimeMode | undefined;
  /**
   * Changes the access mode, where the host lets a running thread change it (the desktop's
   * machine host): the foot is then the permissions switcher, of the modes the thread's provider
   * offers (its `supportedRuntimeModes`). It settles once the host took the change and fails with
   * what refused it. Left out, the mode is said, not offered.
   */
  readonly onRuntimeModeChange?: ((mode: RuntimeMode) => Promise<unknown>) | undefined;
  /** How the shortcut's key is written beside a model: `⌘` (the default) or `Ctrl+`. */
  readonly shortcutModifier?: string | undefined;
}

type Tab = 'favourites' | ModelPickerProvider['instanceId'];

const providerName = (provider: ModelPickerProvider): string =>
  provider.displayName ?? String(provider.driver);

/** Moves the keyboard to a levels column's checked level, else to its first. */
const focusLevelsIn = (column: HTMLElement | null): void => {
  const radio =
    column?.querySelector<HTMLElement>('[role="radio"][aria-checked="true"]') ??
    column?.querySelector<HTMLElement>('[role="radio"]');
  radio?.focus();
};

/** A level the chip names: none for a choice that sends no level (`default`: the CLI picks). */
const shownLevel = (levels: ThinkingLevels | null): ThinkingLevel | undefined => {
  const level = levels === null ? undefined : currentLevel(levels);
  return level?.value === 'default' ? undefined : level;
};

export function ModelPicker({
  providers,
  selection,
  onSelectionChange,
  favourites,
  onFavouritesChange,
  runtimeMode,
  onRuntimeModeChange,
  shortcutModifier = '⌘',
}: ModelPickerProps) {
  const [panelOpen, setPanelOpen] = useState(false);
  // The composer's `/model` opens the panel (CON-262), when the picker is in its row. No chip was
  // pressed then, so the panel gives the keyboard back to the composer's box as it closes
  // (`returnFocusRef`), where Radix would focus the chip. Opened from the chip, it is the chip's.
  const composer = useContext(ComposerModelPickerContext);
  const returnFocusRef = useRef<(() => void) | null>(null);
  useEffect(
    () =>
      composer?.register((giveBack) => {
        returnFocusRef.current = giveBack;
        setPanelOpen(true);
      }),
    [composer],
  );
  const current = rowOf(providers, selection);
  const provider =
    current?.provider ?? providers.find((each) => each.instanceId === selection.instanceId);
  const levels = current === null ? null : thinkingLevelsOf(current.model, selection);
  const level = shownLevel(levels);
  const modes = current === null ? null : modelModesOf(current.model, selection);
  const speed = modes?.speed ?? null;
  const bolt = speed === null ? null : (currentSpeed(speed)?.bolt ?? null);
  const name =
    current === null ? selection.model : shortNameOf(current.model, current.provider.driver);
  const chipName = [
    `Model: ${name}`,
    ...(level === undefined ? [] : [`${levels?.label ?? THINKING_LEVEL_HEADING} ${level.label}`]),
    ...modesWords(modes),
  ].join(', ');

  return (
    <Popover.Root
      onOpenChange={(opening) => {
        // Only the chip opens it through here: the panel is then the chip's to close.
        if (opening) returnFocusRef.current = null;
        setPanelOpen(opening);
      }}
      open={panelOpen}
    >
      <Popover.Trigger>
        <button aria-label={chipName} className="cui-model-trigger" type="button">
          {provider === undefined ? null : (
            <ProviderMark driver={provider.driver} name={providerName(provider)} />
          )}
          <span className="cui-model-trigger-name">{name}</span>
          {level === undefined ? null : (
            <span className="cui-model-trigger-level">{level.label}</span>
          )}
          {bolt === null ? null : <BoltGlyph ultra={bolt === 'ultrafast'} />}
          {modes?.ultracode?.on === true ? <WorkflowGlyph /> : null}
          <ChevronGlyph />
        </button>
      </Popover.Trigger>
      {panelOpen ? (
        <ModelPickerPanel
          close={() => setPanelOpen(false)}
          favourites={favourites}
          onFavouritesChange={onFavouritesChange}
          onRuntimeModeChange={onRuntimeModeChange}
          onSelectionChange={onSelectionChange}
          providers={providers}
          returnFocusRef={returnFocusRef}
          runtimeMode={runtimeMode}
          selection={selection}
          shortcutModifier={shortcutModifier}
        />
      ) : null}
    </Popover.Root>
  );
}

/** The open panel: mounted only while open, so each opening starts from the picked model. */
function ModelPickerPanel({
  providers,
  selection,
  onSelectionChange,
  favourites,
  onFavouritesChange,
  runtimeMode,
  onRuntimeModeChange,
  shortcutModifier,
  close,
  returnFocusRef,
}: Omit<ModelPickerProps, 'shortcutModifier'> & {
  readonly shortcutModifier: string;
  readonly close: () => void;
  /** Where the keyboard goes as the panel closes, when `/model` opened it; else the chip. */
  readonly returnFocusRef: RefObject<(() => void) | null>;
}) {
  const ids = useId();
  const listId = `${ids}-models`;
  const search = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const levelsColumn = useRef<HTMLDivElement>(null);
  // The model just picked whose levels take the keyboard once they are drawn (its `rowKey`).
  const levelsWantedFor = useRef<string | null>(null);
  const starred = favourites ?? [];
  const current = rowOf(providers, selection);
  const [tab, setTab] = useState<Tab>(
    current?.provider.instanceId ?? providers[0]?.instanceId ?? 'favourites',
  );
  const [query, setQuery] = useState('');
  const [highlightKey, setHighlightKey] = useState<string | null>(null);
  const searching = query.trim().length > 0;

  const rows = useMemo((): ModelRow[] => {
    if (searching) {
      return providers
        .flatMap((each) => listedModels(each, selection))
        .filter((row) => matchesSearch(row, query));
    }
    if (tab === 'favourites') {
      return providers
        .flatMap((each) => each.models.map((model) => ({ provider: each, model })))
        .filter((row) => isFavourite(starred, row));
    }
    const shown = providers.find((each) => each.instanceId === tab);
    return shown === undefined ? [] : listedModels(shown, selection);
  }, [providers, selection, searching, query, tab, starred]);

  const currentKey = current === null ? null : rowKey(current);
  const keyed = rows.findIndex((row) => rowKey(row) === highlightKey);
  const onCurrent = searching ? -1 : rows.findIndex((row) => rowKey(row) === currentKey);
  const highlight = keyed !== -1 ? keyed : onCurrent !== -1 ? onCurrent : rows.length > 0 ? 0 : -1;
  const highlighted = rows[highlight];

  // The highlighted row stays in view as the keys move it.
  useEffect(() => {
    if (highlight < 0) return;
    list.current
      ?.querySelector<HTMLElement>(`[data-row-index="${highlight}"]`)
      ?.scrollIntoView({ block: 'nearest' });
  }, [highlight]);

  // A model just picked that has levels hands the keyboard to them once they are drawn: in the
  // render where the app hands that model back as the selection, and not before, so a render in
  // between (the pointer moving the highlight) never sends it to the levels of the model the
  // panel showed before the pick.
  useEffect(() => {
    if (currentKey === null || levelsWantedFor.current !== currentKey) return;
    levelsWantedFor.current = null;
    focusLevelsIn(levelsColumn.current);
  }, [currentKey]);

  const pick = (row: ModelRow) => {
    const next = withModel(row.provider, selection, row.model.slug);
    if (thinkingLevelsOf(row.model, next) === null) {
      if (next !== selection) onSelectionChange(next);
      close();
      return;
    }
    if (next === selection) {
      focusLevelsIn(levelsColumn.current);
      return;
    }
    levelsWantedFor.current = rowKey(row);
    onSelectionChange(next);
  };

  const pickLevel = (levels: ThinkingLevels, value: string | boolean) => {
    if (levels.current !== value) onSelectionChange(withOption(selection, levels.id, value));
    close();
  };

  const showTab = (next: Tab) => {
    setTab(next);
    setQuery('');
    setHighlightKey(null);
    search.current?.focus();
  };

  // ⌘1 to ⌘9 pick, wherever the keyboard is in the panel, and go no further: the app's own
  // chord on them (the desktop's workspaces) does not fire while the panel is open.
  const onPanelKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.nativeEvent.isComposing) return;
    const index = jumpIndexOf(event);
    if (index === null) return;
    event.preventDefault();
    event.stopPropagation();
    const row = rows[index];
    if (row !== undefined && !event.repeat) pick(row);
  };

  const onSearchKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.nativeEvent.isComposing) return;
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      if (rows.length === 0) return;
      const step = event.key === 'ArrowDown' ? 1 : -1;
      const next = Math.min(rows.length - 1, Math.max(0, highlight + step));
      const row = rows[next];
      if (row !== undefined) setHighlightKey(rowKey(row));
      return;
    }
    if (event.key === 'Enter') {
      event.preventDefault();
      if (highlighted !== undefined) pick(highlighted);
    }
  };

  const shownLevels = current === null ? null : thinkingLevelsOf(current.model, selection);
  const shownModes = current === null ? null : modelModesOf(current.model, selection);
  const shownSpeed = shownModes?.speed ?? null;
  const shownUltracode = shownModes?.ultracode ?? null;
  // The thread's mode is its own provider's: the one the selection runs on.
  const threadProvider =
    current?.provider ?? providers.find((each) => each.instanceId === selection.instanceId);

  return (
    <Popover.Content
      // Held by the chip's right edge, which its row's end holds still: the chip grows and shrinks
      // leftwards as a pick changes what it says (a level, Fast's bolt, Ultracode's glyph).
      align="end"
      aria-label="Model for the next message"
      className="consola-conversation cui-model-popover"
      onKeyDown={onPanelKeyDown}
      onCloseAutoFocus={(event) => {
        const giveBack = returnFocusRef.current;
        returnFocusRef.current = null;
        if (giveBack === null) return;
        event.preventDefault();
        giveBack();
      }}
      // A press or focus outside the panel is the person going there: the keyboard stays.
      onInteractOutside={() => {
        returnFocusRef.current = null;
      }}
      onOpenAutoFocus={(event) => {
        event.preventDefault();
        search.current?.focus();
      }}
      side="top"
      sideOffset={6}
    >
      <div className="cui-model-body">
        {/* biome-ignore lint/a11y/useSemanticElements: a fieldset is for form controls; these are the panel's tabs. */}
        <div aria-label="Providers" className="cui-model-rail" role="group">
          <button
            aria-label="Favourites"
            aria-pressed={!searching && tab === 'favourites'}
            className="cui-model-rail-button"
            onClick={() => showTab('favourites')}
            title="Favourites"
            type="button"
          >
            <StarGlyph filled />
          </button>
          <hr className="cui-model-rail-rule" />
          {providers.map((each) => (
            <button
              aria-label={providerName(each)}
              aria-pressed={!searching && tab === each.instanceId}
              className="cui-model-rail-button"
              key={each.instanceId}
              onClick={() => showTab(each.instanceId)}
              title={providerName(each)}
              type="button"
            >
              <ProviderMark driver={each.driver} name={providerName(each)} />
            </button>
          ))}
        </div>
        <div className="cui-model-main">
          <div className="cui-model-search">
            <SearchGlyph />
            <input
              aria-activedescendant={highlight < 0 ? undefined : `${listId}-${highlight}`}
              aria-autocomplete="list"
              aria-controls={listId}
              aria-expanded="true"
              aria-label="Search models"
              autoComplete="off"
              className="cui-model-search-input"
              onChange={(event) => {
                setQuery(event.currentTarget.value);
                setHighlightKey(null);
              }}
              onKeyDown={onSearchKeyDown}
              placeholder={SEARCH_MODELS_PLACEHOLDER}
              ref={search}
              role="combobox"
              spellCheck={false}
              type="text"
              value={query}
            />
          </div>
          <div aria-label="Models" className="cui-model-list" id={listId} ref={list} role="listbox">
            {rows.map((row, index) => {
              const key = rowKey(row);
              const isCurrent = key === currentKey;
              const fav = isFavourite(starred, row);
              return (
                // biome-ignore lint/a11y/useKeyWithClickEvents lint/a11y/useFocusableInteractive: the search box keeps the keyboard and points at its rows with aria-activedescendant; a row only answers the pointer
                <div
                  aria-selected={index === highlight}
                  className="cui-model-row"
                  data-current={isCurrent ? '' : undefined}
                  data-row-index={index}
                  id={`${listId}-${index}`}
                  key={key}
                  onClick={() => pick(row)}
                  onMouseDown={(event) => event.preventDefault()}
                  onPointerMove={() => {
                    if (index !== highlight) setHighlightKey(key);
                  }}
                  role="option"
                >
                  <ProviderMark driver={row.provider.driver} name={providerName(row.provider)} />
                  <span className="cui-model-row-name">
                    {row.model.name}
                    <span className="cui-visually-hidden">
                      {`, ${providerName(row.provider)}${isCurrent ? ', picked' : ''}`}
                    </span>
                  </span>
                  {isCurrent ? <CheckGlyph /> : null}
                  {onFavouritesChange === undefined ? null : (
                    <button
                      aria-label={fav ? 'Remove from favourites' : 'Add to favourites'}
                      aria-pressed={fav}
                      className="cui-model-star"
                      data-on={fav ? '' : undefined}
                      onClick={(event) => {
                        event.stopPropagation();
                        onFavouritesChange(toggledFavourite(starred, row));
                      }}
                      tabIndex={-1}
                      title={fav ? 'Remove from favourites' : 'Add to favourites'}
                      type="button"
                    >
                      <StarGlyph filled={fav} />
                    </button>
                  )}
                  {index < JUMP_KEYS ? (
                    <kbd className="cui-model-jump">{`${shortcutModifier}${index + 1}`}</kbd>
                  ) : null}
                </div>
              );
            })}
            {rows.length === 0 ? (
              <p className="cui-model-empty">
                {searching
                  ? NO_MATCH_WORDS
                  : tab === 'favourites'
                    ? NO_FAVOURITES_WORDS
                    : 'This provider lists no models.'}
              </p>
            ) : null}
          </div>
        </div>
        {current === null || (shownLevels === null && shownUltracode === null) ? null : (
          <LevelsColumn
            column={levelsColumn}
            driver={current.provider.driver}
            levels={shownLevels}
            modelName={shortNameOf(current.model, current.provider.driver)}
            onPick={(value) => {
              if (shownLevels !== null) pickLevel(shownLevels, value);
            }}
            onUltracodeChange={(on) => {
              if (shownUltracode !== null) {
                onSelectionChange(withOption(selection, shownUltracode.id, on));
              }
            }}
            ultracode={shownUltracode}
          />
        )}
      </div>
      {runtimeMode === undefined && shownSpeed === null ? null : (
        <div className="cui-model-foot">
          {shownSpeed === null || current === null ? null : (
            <SpeedControl
              driver={current.provider.driver}
              onChange={(id, value) => onSelectionChange(withOption(selection, id, value))}
              speed={shownSpeed}
            />
          )}
          {runtimeMode === undefined ? null : (
            <PermissionsControl
              onRuntimeModeChange={onRuntimeModeChange}
              runtimeMode={runtimeMode}
              runtimeModes={runtimeModesOffered(threadProvider?.supportedRuntimeModes)}
            />
          )}
        </div>
      )}
    </Popover.Content>
  );
}

/**
 * A model's thinking levels, one radio each, Up and Down moving between them; then, after a
 * divider, Ultracode where the model offers it (`UltracodeRow`), which Tab reaches from the levels.
 * A model with Ultracode and no levels has the column for it alone, under the model's name.
 */
function LevelsColumn({
  levels,
  ultracode,
  driver,
  modelName,
  onPick,
  onUltracodeChange,
  column,
}: {
  readonly levels: ThinkingLevels | null;
  readonly ultracode: ModelToggle | null;
  /** The harness the model runs on, whose docs say what Ultracode does. */
  readonly driver: ProviderDriverKind;
  readonly modelName: string;
  readonly onPick: (value: string | boolean) => void;
  readonly onUltracodeChange: (on: boolean) => void;
  readonly column: RefObject<HTMLDivElement | null>;
}) {
  const headingId = useId();
  const chosen = levels?.levels.some((level) => level.value === levels.current) ?? false;
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
    const radios = [...event.currentTarget.querySelectorAll<HTMLElement>('[role="radio"]')];
    const at = event.target instanceof HTMLElement ? radios.indexOf(event.target) : -1;
    const next =
      radios[Math.min(radios.length - 1, Math.max(0, at + (event.key === 'ArrowDown' ? 1 : -1)))];
    if (next === undefined) return;
    event.preventDefault();
    next.focus();
  };
  return (
    <div className="cui-model-levels">
      <div className="cui-model-levels-head">
        {levels === null ? null : <span id={headingId}>{THINKING_LEVEL_HEADING}</span>}
        <span className="cui-model-levels-model">{modelName}</span>
      </div>
      {levels === null ? null : (
        <div
          aria-labelledby={headingId}
          className="cui-model-levels-list"
          onKeyDown={onKeyDown}
          ref={column}
          role="radiogroup"
        >
          {levels.levels.map((level, index) => {
            const checked = level.value === levels.current;
            return (
              // biome-ignore lint/a11y/useSemanticElements: a level is picked as it is pressed, and the panel closes; a native radio would pick as the arrows move.
              <button
                aria-checked={checked}
                className="cui-model-level"
                key={String(level.value)}
                onClick={() => onPick(level.value)}
                role="radio"
                tabIndex={checked || (!chosen && index === 0) ? 0 : -1}
                title={level.description}
                type="button"
              >
                <span className="cui-model-level-name">{level.label}</span>
                {checked ? <CheckGlyph /> : null}
              </button>
            );
          })}
        </div>
      )}
      {levels === null || ultracode === null ? null : <hr className="cui-model-levels-rule" />}
      {ultracode === null ? null : (
        <UltracodeRow driver={driver} onChange={onUltracodeChange} toggle={ultracode} />
      )}
    </div>
  );
}

/**
 * Ultracode, as the Claude app's Effort menu has it: its name on the left and a switch on the
 * right, the whole row pressing it, then a muted line of what it does (`ultracodeWords`: the
 * harness's own words, else its CLI's docs) and "Learn more" on the page they are from, which
 * opens apart. A press sets it and leaves the panel open; nothing waits on a host.
 */
function UltracodeRow({
  toggle,
  driver,
  onChange,
}: {
  readonly toggle: ModelToggle;
  readonly driver: ProviderDriverKind;
  readonly onChange: (on: boolean) => void;
}) {
  const ids = useId();
  const switchId = `${ids}-switch`;
  const wordsId = `${ids}-words`;
  const words = ultracodeWords(driver, toggle);
  return (
    <div className="cui-model-ultracode">
      <div className="cui-model-ultracode-row">
        <label className="cui-model-ultracode-label" htmlFor={switchId}>
          <WorkflowGlyph />
          {toggle.label}
        </label>
        <Switch
          aria-describedby={words.description === undefined ? undefined : wordsId}
          checked={toggle.on}
          className="cui-model-ultracode-switch"
          id={switchId}
          onCheckedChange={onChange}
          size="1"
        />
      </div>
      {words.description === undefined && words.href === undefined ? null : (
        <p className="cui-model-ultracode-words">
          {words.description === undefined ? null : <span id={wordsId}>{words.description}</span>}
          {words.description === undefined || words.href === undefined ? null : ' '}
          {words.href === undefined ? null : (
            // biome-ignore lint/a11y/noAmbiguousAnchorText: its name is its words and the option's ("Learn more about Ultracode"), from a template the rule cannot read.
            <a
              aria-label={`Learn more about ${words.name}`}
              className="cui-model-ultracode-learn"
              href={words.href}
              rel="noopener noreferrer"
              target="_blank"
              title={words.href}
            >
              Learn more
              <ExternalGlyph />
            </a>
          )}
        </p>
      )}
    </div>
  );
}
