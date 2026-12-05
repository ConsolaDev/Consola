import { ChevronsUpDown } from 'lucide-react';
import { useState } from 'react';
import type { Crumb } from '../domain/crumbs';
import type { NamedFactory } from '../domain/dashboardPlace';
import { SWITCH_FACTORY } from '../domain/factoryMessages';
import type { MyWorkspace } from '../domain/workspace';
import { FactoryPicker, PickerAnchor, PickerTrigger } from './FactoryPicker';
import { FactoryTile } from './FactoryTile';
import { WorkspaceIcon } from './WorkspaceIcon';

/** What the picker beside the factory's crumb needs. */
type PickerProps = {
  /** The factories the picker lists; null while they are not listed, when it is not offered. */
  factories: readonly NamedFactory[] | null;
  /** The factory the panel shows, which the picker ticks. */
  current: NamedFactory | null;
  onPick: (factory: NamedFactory) => void;
  onAll: () => void;
  onNew: (name?: string) => void;
};

/** A crumb's key: the same crumb keeps its place, and its memory, as the bar learns more. */
function keyOf(crumb: Crumb): string {
  return crumb.kind === 'link' ? `link ${crumb.href}` : crumb.kind;
}

/**
 * The breadcrumb bar over every dashboard page (`crumbsOf`), on the chrome in the head row, level
 * with the panel's name and the toggle, outside the page's sheet: the workspace (its icon and
 * name, to Overview), the factory the page belongs to (its tile and name, to its definition, with
 * the picker's chevron beside it), the page, and the item on it, the last one the page on screen.
 * It makes room for the panel's toggle while the panel hides (`--crumbs-start`).
 *
 * What is still being read keeps a crumb's room (a factory while the list loads, a run's title
 * until its record arrives) and fades in where it was kept once it comes, so nothing after it
 * jumps; what was known from the start simply stands there.
 */
export function Crumbs({
  crumbs,
  workspace,
  ...picker
}: PickerProps & { crumbs: readonly Crumb[]; workspace: MyWorkspace }) {
  return (
    <nav className="crumbs" aria-label="Breadcrumb">
      <ol className="crumbs-list">
        {crumbs.map((crumb) => (
          <CrumbItem key={keyOf(crumb)} crumb={crumb} workspace={workspace} picker={picker} />
        ))}
      </ol>
    </nav>
  );
}

function CrumbItem({
  crumb,
  workspace,
  picker,
}: {
  crumb: Crumb;
  workspace: MyWorkspace;
  picker: PickerProps;
}) {
  const pending =
    (crumb.kind === 'factory' && crumb.factory === null) ||
    (crumb.kind === 'here' && crumb.label === null);
  // Whether this crumb was still being read when it was first shown: it then fades in once known.
  const [waited] = useState(pending);
  return (
    <li
      className="crumbs-item"
      data-kind={crumb.kind}
      data-role={crumb.kind === 'link' ? crumb.role : undefined}
      data-settled={(waited && !pending) || undefined}
    >
      <CrumbBody crumb={crumb} workspace={workspace} picker={picker} />
    </li>
  );
}

function CrumbBody({
  crumb,
  workspace,
  picker,
}: {
  crumb: Crumb;
  workspace: MyWorkspace;
  picker: PickerProps;
}) {
  switch (crumb.kind) {
    case 'workspace':
      return (
        <a className="crumb crumb-workspace" href={crumb.href} title={workspace.name}>
          <WorkspaceIcon icon={workspace.icon} name={workspace.name} size={16} />
          <span className="crumb-label">{workspace.name}</span>
        </a>
      );
    case 'factory': {
      if (crumb.factory === null || crumb.href === null) return <Pending />;
      const name = (
        <a className="crumb" href={crumb.href} title={crumb.factory.name}>
          <FactoryTile factory={crumb.factory} size={16} />
          <span className="crumb-label">{crumb.factory.name}</span>
        </a>
      );
      if (!picker.factories) return <div className="crumb-pair">{name}</div>;
      // The picker opens from the chevron, lined up with the factory's name: its anchor is a box
      // over the whole pair (Radix Themes' anchor takes no children).
      return (
        <FactoryPicker
          factories={picker.factories}
          current={picker.current}
          onPick={picker.onPick}
          onAll={picker.onAll}
          onNew={picker.onNew}
        >
          <div className="crumb-pair">
            <PickerAnchor className="crumb-anchor" />
            {name}
            <PickerTrigger>
              <button
                type="button"
                className="crumb-switch"
                aria-label={SWITCH_FACTORY}
                title={SWITCH_FACTORY}
              >
                <ChevronsUpDown size={12} aria-hidden="true" />
              </button>
            </PickerTrigger>
          </div>
        </FactoryPicker>
      );
    }
    case 'link':
      return (
        <a className="crumb" href={crumb.href} title={crumb.label}>
          <span className="crumb-label">{crumb.label}</span>
        </a>
      );
    case 'here':
      if (crumb.label === null) return <Pending />;
      return (
        <span className="crumb crumb-here" aria-current="page" title={crumb.label}>
          <span className="crumb-label">{crumb.label}</span>
        </span>
      );
  }
}

/** What is still being read: a quiet bar where its crumb will be, said as loading. */
function Pending() {
  return (
    <span className="crumb crumb-pending">
      <span className="crumb-pending-bar" aria-hidden="true" />
      <span className="sr-only">Loading…</span>
    </span>
  );
}
