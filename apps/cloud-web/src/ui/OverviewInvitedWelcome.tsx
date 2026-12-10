import { ArrowRight } from 'lucide-react';
import { useId } from 'react';
import { owningTeam } from '../domain/factories';
import { sourceName, teamLabel } from '../domain/factoryMessages';
import { hashOfFactoryPage } from '../domain/factoryNav';
import type { MyWorkspace } from '../domain/workspace';
import { useHeldFactories } from './factoriesContext';
import { FactoryTile } from './FactoryTile';

/**
 * Calm, dismissable welcome strip shown on Overview right after an invited teammate joins an
 * existing workspace that already has factories. Lists the factories they can see with direct
 * `Start a session` links; retires on dismiss or once they start a session.
 */
export function OverviewInvitedWelcome({
  workspace,
  onDismiss,
}: {
  workspace: MyWorkspace;
  onDismiss: () => void;
}) {
  const headingId = useId();
  const { state } = useHeldFactories();
  if (state?.kind !== 'listed' || state.factories.length === 0) return null;

  return (
    <section className="welcome-strip" aria-labelledby={headingId}>
      <div className="welcome-head">
        <div>
          <h2 id={headingId} className="setup-hub-title">
            Welcome to {workspace.name}
          </h2>
          <p className="setup-hub-sub">Pick a factory below to start your first private session.</p>
        </div>
        <button type="button" className="setup-quiet-btn" onClick={onDismiss}>
          Dismiss
        </button>
      </div>
      <ul className="welcome-list" aria-label={`Factories in ${workspace.name}`}>
        {state.factories.map((factory) => (
          <li key={factory.id} className="welcome-row">
            <FactoryTile factory={factory} size={32} />
            <div className="welcome-row-text">
              <div className="welcome-row-title">
                <span className="welcome-row-name">{factory.name}</span>
                <span className="setup-badge">{teamLabel(owningTeam(factory, state.teams))}</span>
              </div>
              <div className="welcome-row-meta">{sourceName(factory.source.kind)}</div>
            </div>
            <a
              className="button primary setup-row-btn"
              href={hashOfFactoryPage(factory.id, 'session')}
              onClick={onDismiss}
            >
              Start a session
              <ArrowRight size={13} aria-hidden="true" />
            </a>
          </li>
        ))}
      </ul>
    </section>
  );
}
