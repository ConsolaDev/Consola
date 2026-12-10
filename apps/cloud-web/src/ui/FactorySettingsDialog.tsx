import { X } from 'lucide-react';
import { useEffect, useId, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import type { FactoriesState, Factory } from '../domain/factories';
import { owningTeam } from '../domain/factories';
import { FACTORY_GONE, messageForFactoriesState, teamLabel } from '../domain/factoryMessages';
import { factorySettingsSectionOf, hashOfFactorySettings } from '../domain/factoryNav';
import type { FactorySettingsSectionId } from '../domain/factoryNav';
import { chooseSection } from '../domain/sections';
import type { Team } from '../domain/teams';
import type { MyWorkspace } from '../domain/workspace';
import { onHashChange, replaceHash } from '../services/address';
import { hasSlackResult } from '../services/slackAddress';
import {
  FACTORY_SETTINGS_GROUP_LABELS,
  FACTORY_SETTINGS_GROUPS,
  FACTORY_SETTINGS_PAGES,
} from './factorySettingsPages';
import { FactoryTile } from './FactoryTile';
import './SettingsDialog.css';
import './FactoryView.css';
import './FactorySettingsDialog.css';

/**
 * A factory's Settings in a modal dialog over the dashboard (`#/factories/<id>/settings[/<section>]`),
 * laid out as workspace `SettingsDialog` is: the factory's identity and grouped list of
 * subsections on the left, and only the active subsection beside it. Subsections are links and
 * the address picks the active one, so reload, shared links, and back/forward land where they
 * point. Escape and the close button call `onClose`, returning to the page behind.
 */
export function FactorySettingsDialog({
  factoryId,
  section,
  state,
  workspace,
  onChanged,
  onClose,
}: {
  factoryId: string;
  section?: FactorySettingsSectionId;
  state: FactoriesState | null;
  workspace: MyWorkspace;
  onChanged: () => Promise<void>;
  onClose: () => void;
}) {
  // Slack's OAuth callback returns to `#/factories/<id>/settings` with `?slack=<result>`. When
  // no subsection is named and a Slack result is present, open straight onto Slack so
  // `FactorySlackSection` reads and clears `?slack=`, then update the hash in place.
  const [forwardToSlack, setForwardToSlack] = useState(
    () => section === undefined && hasSlackResult(),
  );
  const activeSection = forwardToSlack ? 'slack' : factorySettingsSectionOf(section);
  const page = chooseSection(FACTORY_SETTINGS_PAGES, activeSection);
  const { View } = page;
  const dialog = useRef<HTMLDialogElement>(null);

  useEffect(() => {
    if (forwardToSlack && section !== 'slack') {
      replaceHash(hashOfFactorySettings(factoryId, 'slack'));
    }
  }, [forwardToSlack, section, factoryId]);

  useEffect(() => onHashChange(() => setForwardToSlack(false)), []);

  // A modal dialog, so the dashboard behind it is inert, and the keyboard starts on the active
  // subsection's nav item, matching `SettingsDialog`.
  useEffect(() => {
    const element = dialog.current;
    if (!element) return;
    if (!element.open) element.showModal();
    element.querySelector<HTMLElement>('.settings-nav-item[aria-current="page"]')?.focus();
    return () => element.close();
  }, []);

  const listed = state?.kind === 'listed' ? state : null;
  const factory = listed?.factories.find((entry) => entry.id === factoryId) ?? null;

  return (
    <dialog
      ref={dialog}
      className="settings-dialog"
      aria-label={factory ? `${factory.name} settings` : 'Factory settings'}
      onCancel={(event) => {
        // Escape: the address closes it, not the browser.
        event.preventDefault();
        onClose();
      }}
    >
      <nav className="settings-nav" aria-label="Factory settings pages">
        {factory && listed ? (
          <FactoryNavHeader factory={factory} teams={listed.teams} />
        ) : (
          <div className="settings-nav-header">Factory settings</div>
        )}
        {FACTORY_SETTINGS_GROUPS.map((group) => (
          <NavGroup key={group} label={FACTORY_SETTINGS_GROUP_LABELS[group]}>
            {FACTORY_SETTINGS_PAGES.filter((entry) => entry.group === group).map(
              ({ id, label, icon: Icon }) => (
                <li key={id}>
                  <a
                    className="settings-nav-item"
                    href={hashOfFactorySettings(factoryId, id)}
                    aria-current={id === page.id ? 'page' : undefined}
                  >
                    <Icon size={16} aria-hidden="true" />
                    <span>{label}</span>
                  </a>
                </li>
              ),
            )}
          </NavGroup>
        ))}
      </nav>

      <div className="settings-body">
        {state === null ? (
          <p className="factory-quiet" role="status">
            Loading the factory…
          </p>
        ) : state.kind !== 'listed' ? (
          <div className="factory-notice">
            <p role="alert">{messageForFactoriesState(state)}</p>
            {state.kind === 'unavailable' && (
              <button type="button" className="button" onClick={() => void onChanged()}>
                Try again
              </button>
            )}
          </div>
        ) : factory === null ? (
          <div className="factory-notice">
            <p role="alert">{FACTORY_GONE}</p>
          </div>
        ) : (
          <View
            key={page.id}
            factory={factory}
            teams={state.teams}
            workspace={workspace}
            onChanged={onChanged}
          />
        )}
      </div>

      <button
        type="button"
        className="settings-close"
        aria-label="Close factory settings"
        onClick={onClose}
      >
        <X size={16} aria-hidden="true" />
      </button>
    </dialog>
  );
}

/** The factory's tile, name and quiet alias/team subtitle at the top of the settings nav. */
function FactoryNavHeader({ factory, teams }: { factory: Factory; teams: Team[] }) {
  const team = teamLabel(owningTeam(factory, teams));
  const subtitle = factory.alias !== '' ? `${factory.alias} · ${team}` : team;
  return (
    <div className="settings-nav-header factory-settings-header">
      <FactoryTile factory={factory} size={24} />
      <div className="factory-settings-identity">
        <span className="factory-settings-name" title={factory.name}>
          {factory.name}
        </span>
        <span className="factory-settings-subtitle" title={subtitle}>
          {subtitle}
        </span>
      </div>
    </div>
  );
}

function NavGroup({ label, children }: { label: string; children: ReactNode }) {
  const headingId = useId();
  return (
    <div className="settings-nav-group">
      <div id={headingId} className="settings-nav-group-label">
        {label}
      </div>
      <ul aria-labelledby={headingId}>{children}</ul>
    </div>
  );
}
