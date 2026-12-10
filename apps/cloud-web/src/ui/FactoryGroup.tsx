import {
  ChevronsUpDown,
  FileCode,
  MessageSquarePlus,
  Plus,
  Settings2,
  Workflow,
  Zap,
} from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import { useId, useState } from 'react';
import type { Factory, FactoriesState } from '../domain/factories';
import {
  FACTORY_PAGE_LABELS,
  FACTORY_RUNS_LABEL,
  LOADING_FACTORIES,
  NEW_FACTORY,
  NO_FACTORIES,
  pickerTriggerLabel,
  sidebarLineForFactoriesState,
  UNSAVED_EDITS,
} from '../domain/factoryMessages';
import { hashOfFactoryPage } from '../domain/factoryNav';
import { isStarred } from '../domain/factoryStars';
import { hashOfFactoryRuns } from '../domain/factoryPicker';
import type { FactoryRowId, NamedFactory } from '../domain/dashboardPlace';
import { useHasUnsavedEdits } from './factoryDrafts';
import { FactoryPicker, PickerTrigger } from './FactoryPicker';
import { FactoryTile } from './FactoryTile';
import { StarButton } from './StarButton';

/** The rows under the picker, in the panel's order, each with its icon from the desktop's set. */
const ROWS: ReadonlyArray<{ id: FactoryRowId; label: string; icon: LucideIcon }> = [
  { id: 'session', label: FACTORY_PAGE_LABELS.session, icon: MessageSquarePlus },
  { id: 'runs', label: FACTORY_RUNS_LABEL, icon: Zap },
  { id: 'automations', label: FACTORY_PAGE_LABELS.automations, icon: Workflow },
  { id: 'definition', label: FACTORY_PAGE_LABELS.definition, icon: FileCode },
  { id: 'settings', label: FACTORY_PAGE_LABELS.settings, icon: Settings2 },
];

/**
 * The Agents panel's Factory group, after Entire's: its heading, with + for a new factory, then
 * the picker's trigger (the current factory's tile and name, `currentFactoryOf`, and its star,
 * where Entire puts its heart: beside the trigger, never inside it), and under it only that
 * factory's rows: New session, its Runs (the Runs list narrowed to it), Factory
 * definition and Settings. Picking another factory is the picker's (`FactoryPicker`); the
 * dashboard decides where it leads.
 *
 * What could not be listed is one quiet line under the heading, with Try again where it helps,
 * never a page's error; no factory at all is "No factories yet", with New factory beside it.
 */
export function FactoryGroup({
  workspaceId,
  state,
  current,
  open,
  onPick,
  onAll,
  onNew,
  onRetry,
  onStar,
}: {
  workspaceId: string;
  state: FactoriesState | null;
  /** The factory the group shows; null while none is listed. */
  current: Factory | null;
  /** The row of `current` that is the page on screen, or null for none. */
  open: FactoryRowId | null;
  onPick: (factory: NamedFactory) => void;
  onAll: () => void;
  onNew: (name?: string) => void;
  onRetry: () => void;
  /** Stars the factory for the person, or takes their star off it. */
  onStar: (factory: NamedFactory, starred: boolean) => void;
}) {
  const headingId = useId();
  const listed = state?.kind === 'listed' ? state : null;

  return (
    <section className="sidebar-group factory-group" aria-labelledby={headingId}>
      <div className="sidebar-group-header">
        <h2 id={headingId} className="sidebar-group-title">
          Factory
        </h2>
        <button
          type="button"
          className="sidebar-group-button"
          aria-label={NEW_FACTORY}
          title={listed ? NEW_FACTORY : `${NEW_FACTORY}, once factories load`}
          disabled={!listed}
          onClick={() => onNew()}
        >
          <Plus size={14} aria-hidden="true" />
        </button>
      </div>

      {state === null && (
        <p className="sidebar-note" role="status">
          {LOADING_FACTORIES}
        </p>
      )}

      {state && state.kind !== 'listed' && (
        <p className="sidebar-note" role="alert">
          {sidebarLineForFactoriesState(state)}{' '}
          {state.kind === 'unavailable' && (
            <button type="button" className="sidebar-note-action" onClick={onRetry}>
              Try again
            </button>
          )}
        </p>
      )}

      {listed && current === null && (
        <p className="sidebar-note">
          {NO_FACTORIES}.{' '}
          <button type="button" className="sidebar-note-action" onClick={() => onNew()}>
            {NEW_FACTORY}
          </button>
        </p>
      )}

      {listed && current && (
        <>
          <div className="factory-trigger-row">
            <FactoryPicker
              factories={listed.factories}
              current={current}
              onPick={onPick}
              onAll={onAll}
              onNew={onNew}
            >
              <PickerTrigger>
                <button
                  type="button"
                  className="factory-trigger"
                  aria-label={pickerTriggerLabel(current.name)}
                  title={current.name}
                >
                  <TriggerFace factory={current} />
                  {/* The star's room, so a name never runs under it. */}
                  <span className="factory-trigger-star-room" aria-hidden="true" />
                  <ChevronsUpDown
                    className="factory-trigger-chevron"
                    size={14}
                    aria-hidden="true"
                  />
                </button>
              </PickerTrigger>
            </FactoryPicker>
            <StarButton
              factory={current}
              starred={isStarred(current)}
              onStar={onStar}
              className="factory-trigger-star"
            />
          </div>
          <ul className="nav-list factory-rows" aria-label={current.name}>
            {ROWS.map((row) => (
              <FactoryRow
                key={row.id}
                workspaceId={workspaceId}
                factory={current}
                row={row}
                open={open === row.id}
              />
            ))}
          </ul>
        </>
      )}
    </section>
  );
}

/**
 * The trigger's tile and name. When the factory changes under it, the new one fades in where the
 * old one was, quickly; the first one shown simply stands there.
 */
function TriggerFace({ factory }: { factory: Factory }) {
  const [shown, setShown] = useState({ id: factory.id, swapped: false });
  // Another factory came: it is the one shown now, and it came by a swap.
  if (shown.id !== factory.id) setShown({ id: factory.id, swapped: true });
  const swapped = shown.swapped || shown.id !== factory.id;
  return (
    <span key={factory.id} className="factory-trigger-face" data-swapped={swapped || undefined}>
      <FactoryTile factory={factory} size={18} />
      <span className="factory-trigger-name">{factory.name}</span>
    </span>
  );
}

/**
 * One row under the picker. Unsaved edits left on the factory's definition (`factoryDrafts`) put
 * a dot on its Factory definition row, so the person finds their way back to them.
 */
function FactoryRow({
  workspaceId,
  factory,
  row,
  open,
}: {
  workspaceId: string;
  factory: Factory;
  row: (typeof ROWS)[number];
  open: boolean;
}) {
  const unsaved = useHasUnsavedEdits(workspaceId, factory.id);
  const Icon = row.icon;
  return (
    <li>
      <a
        className="nav-row"
        href={
          row.id === 'runs' ? hashOfFactoryRuns(factory.id) : hashOfFactoryPage(factory.id, row.id)
        }
        aria-current={open ? 'page' : undefined}
      >
        <Icon size={14} aria-hidden="true" />
        <span className="nav-row-label">{row.label}</span>
        {unsaved && row.id === 'definition' && <UnsavedMark />}
      </a>
    </li>
  );
}

/** A row's dot for unsaved edits, said to a screen reader after the row's name. */
function UnsavedMark() {
  return (
    <>
      <span className="nav-unsaved" aria-hidden="true" title={UNSAVED_EDITS} />
      <span className="sr-only">, {UNSAVED_EDITS.toLowerCase()}</span>
    </>
  );
}
