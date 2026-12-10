import { useState } from 'react';
import { regionName } from '../domain/workspace';
import { clearInvitedWorkspace, isInvitedWelcomePending } from '../services/onboardingStore';
import { CopySlug } from './CopySlug';
import { useHeldFactories } from './factoriesContext';
import { OverviewInvitedWelcome } from './OverviewInvitedWelcome';
import { OverviewRuns } from './OverviewRuns';
import type { SectionProps } from './sections';
import { WorkspaceIcon } from './WorkspaceIcon';
import './OverviewPage.css';

/**
 * The dashboard's first page, laid out as the desktop app lays a workspace out: the workspace
 * under its icon and name, over a quiet row of its facts (its slug, which copies itself); then
 * (for a teammate who just accepted an invite to a workspace with factories) a calm welcome strip;
 * then its runs (or the live-derived Setup Hub while the workspace has 0 runs).
 */
export function OverviewPage({ workspace }: SectionProps) {
  const { state: factoriesState } = useHeldFactories();
  const [invitedPending, setInvitedPending] = useState(() => isInvitedWelcomePending(workspace.id));
  const showInvitedWelcome =
    invitedPending && factoriesState?.kind === 'listed' && factoriesState.factories.length > 0;

  function dismissInvitedWelcome() {
    clearInvitedWorkspace(workspace.id);
    setInvitedPending(false);
  }

  return (
    <>
      <header className="overview-head">
        <span className="overview-tile">
          <WorkspaceIcon icon={workspace.icon} name={workspace.name} size={26} />
        </span>
        <div className="overview-head-text">
          <h1 className="overview-name">{workspace.name}</h1>
          <div className="overview-facts">
            <CopySlug slug={workspace.slug} />
            <span>{regionName(workspace.region)} region</span>
          </div>
        </div>
      </header>

      {showInvitedWelcome && (
        <OverviewInvitedWelcome workspace={workspace} onDismiss={dismissInvitedWelcome} />
      )}

      <OverviewRuns workspace={workspace} hideSetupHub={showInvitedWelcome} />
    </>
  );
}
