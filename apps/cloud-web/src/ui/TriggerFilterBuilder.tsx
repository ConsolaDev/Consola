import { Filter, Plus, X } from 'lucide-react';
import { useEffect, useId, useRef, useState } from 'react';
import type { KeyboardEvent } from 'react';
import { filterCountOf, SKIP_BOTS_OPTIONS } from '../domain/factoryAutomations';
import type { SkipBotsOption, TriggerFilterDraft } from '../domain/factoryAutomations';

type FilterField = 'repos' | 'base_branches' | 'labels' | 'authors';
type FilterOperator = 'in' | 'not_in';
type FilterSlot = `${FilterField}:${FilterOperator}`;

type FieldSpec = {
  readonly id: FilterField;
  readonly label: string;
  readonly inLabel: string;
  readonly notInLabel: string;
  readonly placeholder: string;
  readonly menuHint: string;
};

const FIELD_SPECS: readonly FieldSpec[] = [
  {
    id: 'repos',
    label: 'Repository',
    inLabel: 'is',
    notInLabel: 'is not',
    placeholder: 'owner/repo',
    menuHint: 'org/repo',
  },
  {
    id: 'base_branches',
    label: 'Base branch',
    inLabel: 'is',
    notInLabel: 'is not',
    placeholder: 'main',
    menuHint: 'main, release/*',
  },
  {
    id: 'labels',
    label: 'Label',
    inLabel: 'includes any',
    notInLabel: 'excludes',
    placeholder: 'needs-review',
    menuHint: 'PR labels',
  },
  {
    id: 'authors',
    label: 'Author',
    inLabel: 'is',
    notInLabel: 'is not',
    placeholder: 'github-handle',
    menuHint: 'GitHub login',
  },
];

const FIELD_SPEC_BY_ID: ReadonlyMap<FilterField, FieldSpec> = new Map(
  FIELD_SPECS.map((spec) => [spec.id, spec]),
);

const ALL_SLOTS: readonly FilterSlot[] = [
  'repos:in',
  'repos:not_in',
  'base_branches:in',
  'base_branches:not_in',
  'labels:in',
  'labels:not_in',
  'authors:in',
  'authors:not_in',
];

function isFilterField(value: string): value is FilterField {
  return (
    value === 'repos' || value === 'base_branches' || value === 'labels' || value === 'authors'
  );
}

function isFilterOperator(value: string): value is FilterOperator {
  return value === 'in' || value === 'not_in';
}

function isSkipBotsOption(value: string): value is SkipBotsOption {
  return value === 'all' || value === 'self' || value === 'none';
}

type SlotParts = { readonly field: FilterField; readonly op: FilterOperator };

function splitSlot(slot: FilterSlot): SlotParts {
  const sep = slot.indexOf(':');
  const rawField = slot.slice(0, sep);
  const rawOp = slot.slice(sep + 1);
  return {
    field: isFilterField(rawField) ? rawField : 'repos',
    op: isFilterOperator(rawOp) ? rawOp : 'in',
  };
}

function makeSlot(field: FilterField, op: FilterOperator): FilterSlot {
  return `${field}:${op}`;
}

function valuesOfSlot(filter: TriggerFilterDraft, slot: FilterSlot): readonly string[] {
  switch (slot) {
    case 'repos:in':
      return filter.reposIn;
    case 'repos:not_in':
      return filter.reposNotIn;
    case 'base_branches:in':
      return filter.baseBranchesIn;
    case 'base_branches:not_in':
      return filter.baseBranchesNotIn;
    case 'labels:in':
      return filter.labelsIn;
    case 'labels:not_in':
      return filter.labelsNotIn;
    case 'authors:in':
      return filter.authorsIn;
    case 'authors:not_in':
      return filter.authorsNotIn;
  }
}

function withSlotValues(
  filter: TriggerFilterDraft,
  slot: FilterSlot,
  values: readonly string[],
): TriggerFilterDraft {
  switch (slot) {
    case 'repos:in':
      return { ...filter, reposIn: values };
    case 'repos:not_in':
      return { ...filter, reposNotIn: values };
    case 'base_branches:in':
      return { ...filter, baseBranchesIn: values };
    case 'base_branches:not_in':
      return { ...filter, baseBranchesNotIn: values };
    case 'labels:in':
      return { ...filter, labelsIn: values };
    case 'labels:not_in':
      return { ...filter, labelsNotIn: values };
    case 'authors:in':
      return { ...filter, authorsIn: values };
    case 'authors:not_in':
      return { ...filter, authorsNotIn: values };
  }
}

function populatedSlots(filter: TriggerFilterDraft): FilterSlot[] {
  return ALL_SLOTS.filter((slot) => valuesOfSlot(filter, slot).length > 0);
}

function mergeUnique(base: readonly string[], extra: readonly string[]): string[] {
  const next = [...base];
  for (const item of extra) {
    if (!next.includes(item)) next.push(item);
  }
  return next;
}

/**
 * Linear-style condition builder for one GitHub pull request trigger rule.
 * Renders only active filter rows (`Field` · `operator` · `tags` · `remove`) alongside a compact
 * `+ Add filter` menu and an inline bot-author selector, keeping zero- and low-filter rules calm.
 */
export function TriggerFilterBuilder({
  filter,
  repositories,
  onChange,
}: {
  filter: TriggerFilterDraft;
  repositories: readonly string[];
  onChange: (updater: (current: TriggerFilterDraft) => TriggerFilterDraft) => void;
}) {
  const botsId = useId();
  const [openSlots, setOpenSlots] = useState<readonly FilterSlot[]>(() => populatedSlots(filter));
  const [menuOpen, setMenuOpen] = useState(false);
  const [pendingFocus, setPendingFocus] = useState<FilterSlot | null>(null);
  const menuAnchorRef = useRef<HTMLDivElement>(null);
  const inputRefs = useRef<Map<FilterSlot, HTMLInputElement>>(new Map());

  // Always include any slot that holds values in `filter` even if updated externally.
  const displayedSlots: FilterSlot[] = [...openSlots];
  for (const slot of populatedSlots(filter)) {
    if (!displayedSlots.includes(slot)) displayedSlots.push(slot);
  }

  useEffect(() => {
    if (!menuOpen) return;
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target;
      if (target instanceof Node && menuAnchorRef.current?.contains(target)) return;
      setMenuOpen(false);
    };
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key === 'Escape') setMenuOpen(false);
    };
    document.addEventListener('pointerdown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [menuOpen]);

  useEffect(() => {
    if (pendingFocus === null) return;
    const input = inputRefs.current.get(pendingFocus);
    if (input) input.focus();
  }, [pendingFocus]);

  const activeCount = filterCountOf(filter);
  const displayedSet = new Set<FilterSlot>(displayedSlots);

  const addableFields = FIELD_SPECS.flatMap((spec) => {
    const inSlot = makeSlot(spec.id, 'in');
    const outSlot = makeSlot(spec.id, 'not_in');
    const hasIn = displayedSet.has(inSlot);
    const hasOut = displayedSet.has(outSlot);
    if (hasIn && hasOut) return [];
    const targetSlot = hasIn ? outSlot : inSlot;
    const hint = hasIn ? spec.notInLabel : hasOut ? spec.inLabel : spec.menuHint;
    return [{ spec, targetSlot, hint }];
  });

  const handleAddSlot = (slot: FilterSlot) => {
    setOpenSlots((current) => (current.includes(slot) ? current : [...current, slot]));
    setMenuOpen(false);
    setPendingFocus(slot);
  };

  const handleRemoveSlot = (slot: FilterSlot) => {
    setOpenSlots((current) => current.filter((item) => item !== slot));
    if (pendingFocus === slot) setPendingFocus(null);
    onChange((current) => withSlotValues(current, slot, []));
  };

  const handleChangeOperator = (slot: FilterSlot, nextOp: FilterOperator) => {
    const { field, op } = splitSlot(slot);
    if (op === nextOp) return;
    const targetSlot = makeSlot(field, nextOp);
    setOpenSlots((current) => {
      const hasTarget = current.includes(targetSlot);
      if (hasTarget) return current.filter((item) => item !== slot);
      return current.map((item) => (item === slot ? targetSlot : item));
    });
    onChange((current) => {
      const moved = valuesOfSlot(current, slot);
      const existing = valuesOfSlot(current, targetSlot);
      const cleared = withSlotValues(current, slot, []);
      return withSlotValues(cleared, targetSlot, mergeUnique(existing, moved));
    });
    setPendingFocus(targetSlot);
  };

  const handleChangeField = (slot: FilterSlot, nextField: FilterField) => {
    const { field, op } = splitSlot(slot);
    if (field === nextField) return;
    const preferred = makeSlot(nextField, op);
    const fallback = makeSlot(nextField, op === 'in' ? 'not_in' : 'in');
    const targetSlot = displayedSet.has(preferred) ? fallback : preferred;
    if (displayedSet.has(targetSlot)) return;

    setOpenSlots((current) => current.map((item) => (item === slot ? targetSlot : item)));
    onChange((current) => withSlotValues(current, slot, []));
    setPendingFocus(targetSlot);
  };

  const suggestionsForField = (field: FilterField): readonly string[] => {
    if (field === 'repos') return repositories;
    if (field === 'base_branches') return ['main'];
    return [];
  };

  const registerInput = (slot: FilterSlot, node: HTMLInputElement | null) => {
    if (node) inputRefs.current.set(slot, node);
    else inputRefs.current.delete(slot);
  };

  return (
    <div className="auto-filters">
      <div className="auto-filters-head">
        <span className="auto-filters-title">
          <Filter size={13} aria-hidden="true" />
          <span>Filters</span>
          {activeCount > 0 && <span className="auto-filters-count">{activeCount}</span>}
        </span>

        <label className="auto-bots-inline" htmlFor={botsId}>
          <span>Bots</span>
          <select
            id={botsId}
            className="auto-cond-select auto-bots-select"
            data-custom={filter.skipBots !== 'all' || undefined}
            value={filter.skipBots}
            onChange={(event) => {
              const next = event.target.value;
              if (!isSkipBotsOption(next)) return;
              onChange((current) => ({ ...current, skipBots: next }));
            }}
          >
            {SKIP_BOTS_OPTIONS.map((option) => (
              <option key={option.value} value={option.value}>
                {option.value === 'all' ? `${option.label} (default)` : option.label}
              </option>
            ))}
          </select>
        </label>
      </div>

      {displayedSlots.length > 0 ? (
        <ul className="auto-cond-list" aria-label="Active trigger filters">
          {displayedSlots.map((slot) => {
            const { field, op } = splitSlot(slot);
            const spec = FIELD_SPEC_BY_ID.get(field) ?? FIELD_SPECS[0];
            if (!spec) return null;
            const values = valuesOfSlot(filter, slot);
            const suggestions = suggestionsForField(field);
            return (
              <li key={slot} className="auto-cond-item">
                <ConditionRow
                  slot={slot}
                  spec={spec}
                  op={op}
                  values={values}
                  displayedSet={displayedSet}
                  suggestions={suggestions}
                  registerInput={(node) => registerInput(slot, node)}
                  onChangeField={(nextField) => handleChangeField(slot, nextField)}
                  onChangeOperator={(nextOp) => handleChangeOperator(slot, nextOp)}
                  onChangeValues={(nextValues) =>
                    onChange((current) => withSlotValues(current, slot, nextValues))
                  }
                  onRemove={() => handleRemoveSlot(slot)}
                />
              </li>
            );
          })}
        </ul>
      ) : (
        <p className="auto-cond-empty">
          Matches every pull request event above. Add a filter to narrow by repo, branch, label, or
          author.
        </p>
      )}

      {addableFields.length > 0 && (
        <div className="auto-cond-foot">
          <div className="auto-cond-anchor" ref={menuAnchorRef}>
            <button
              type="button"
              className="auto-cond-add"
              aria-expanded={menuOpen}
              onClick={() => setMenuOpen((open) => !open)}
            >
              <Plus size={13} aria-hidden="true" />
              <span>Add filter</span>
            </button>
            {menuOpen && (
              <div className="auto-cond-menu">
                {addableFields.map(({ spec, targetSlot, hint }) => (
                  <button
                    key={targetSlot}
                    type="button"
                    className="auto-cond-menu-item"
                    onClick={() => handleAddSlot(targetSlot)}
                  >
                    <span>{spec.label}</span>
                    <span className="auto-cond-menu-hint">{hint}</span>
                  </button>
                ))}
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

function ConditionRow({
  slot,
  spec,
  op,
  values,
  displayedSet,
  suggestions,
  registerInput,
  onChangeField,
  onChangeOperator,
  onChangeValues,
  onRemove,
}: {
  slot: FilterSlot;
  spec: FieldSpec;
  op: FilterOperator;
  values: readonly string[];
  displayedSet: ReadonlySet<FilterSlot>;
  suggestions: readonly string[];
  registerInput: (node: HTMLInputElement | null) => void;
  onChangeField: (field: FilterField) => void;
  onChangeOperator: (op: FilterOperator) => void;
  onChangeValues: (values: string[]) => void;
  onRemove: () => void;
}) {
  const [text, setText] = useState('');
  const tone = op === 'not_in' ? 'exclude' : 'include';

  const add = (raw: string) => {
    const parts = raw
      .split(',')
      .map((item) => item.trim())
      .filter((item) => item !== '');
    if (parts.length === 0) return;
    const next = mergeUnique(values, parts);
    if (next.length !== values.length) onChangeValues(next);
  };

  const commit = () => {
    if (text.trim() === '') return;
    add(text);
    setText('');
  };

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'Enter' || event.key === ',') {
      if (text.trim() !== '') {
        event.preventDefault();
        commit();
      } else if (event.key === 'Enter') {
        event.preventDefault();
      }
      return;
    }
    if (event.key === 'Backspace' && text === '' && values.length > 0) {
      event.preventDefault();
      onChangeValues(values.slice(0, -1));
    }
  };

  const remainingSuggestions = suggestions.filter((item) => !values.includes(item));

  return (
    <div className="auto-cond-row" data-slot={slot}>
      <div className="auto-cond-main">
        <select
          className="auto-cond-select auto-cond-field"
          aria-label="Filter field"
          value={spec.id}
          onChange={(event) => {
            if (isFilterField(event.target.value)) onChangeField(event.target.value);
          }}
        >
          {FIELD_SPECS.map((option) => {
            const bothTaken =
              option.id !== spec.id &&
              displayedSet.has(makeSlot(option.id, 'in')) &&
              displayedSet.has(makeSlot(option.id, 'not_in'));
            return (
              <option key={option.id} value={option.id} disabled={bothTaken}>
                {option.label}
              </option>
            );
          })}
        </select>

        <select
          className="auto-cond-select auto-cond-op"
          aria-label={`${spec.label} condition`}
          data-tone={tone}
          value={op}
          onChange={(event) => {
            if (isFilterOperator(event.target.value)) onChangeOperator(event.target.value);
          }}
        >
          <option value="in">{spec.inLabel}</option>
          <option value="not_in">{spec.notInLabel}</option>
        </select>

        <div className="auto-tags-box auto-cond-tags" data-tone={tone}>
          {values.map((value) => (
            <span key={value} className="auto-tag" data-tone={tone}>
              <span className="auto-tag-text">{value}</span>
              <button
                type="button"
                className="auto-tag-remove"
                aria-label={`Remove ${value}`}
                onClick={() => onChangeValues(values.filter((item) => item !== value))}
              >
                <X size={11} aria-hidden="true" />
              </button>
            </span>
          ))}
          <input
            ref={registerInput}
            type="text"
            className="auto-tags-input"
            aria-label={`${spec.label} values`}
            value={text}
            placeholder={values.length === 0 ? spec.placeholder : 'Add another…'}
            onChange={(event) => setText(event.target.value)}
            onKeyDown={onKeyDown}
            onBlur={commit}
          />
        </div>

        <button
          type="button"
          className="auto-cond-remove"
          aria-label={`Remove ${spec.label.toLowerCase()} filter`}
          title="Remove filter"
          onClick={onRemove}
        >
          <X size={14} aria-hidden="true" />
        </button>
      </div>

      {remainingSuggestions.length > 0 && (
        <div className="auto-cond-suggestions">
          <span className="auto-cond-suggest-label">
            {spec.id === 'repos' ? 'Factory repos:' : 'Quick add:'}
          </span>
          {remainingSuggestions.map((item) => (
            <button key={item} type="button" className="auto-tag-suggest" onClick={() => add(item)}>
              <Plus size={10} aria-hidden="true" />
              <span>{item}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
