import { regionName } from '../domain/workspace';
import { CopySlug } from './CopySlug';
import { OverviewRuns } from './OverviewRuns';
import type { SectionProps } from './sections';
import { WorkspaceIcon } from './WorkspaceIcon';
import './OverviewPage.css';

/**
 * The dashboard's first page, laid out as the desktop app lays a workspace out: the workspace
 * under its icon and name, over a quiet row of its facts (its slug, which copies itself); then its
 * runs, a tile for each phase worth a glance and the newest runs, as the Runs list draws them.
 */
export function OverviewPage({ workspace }: SectionProps) {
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

      <OverviewRuns workspace={workspace} />
    </>
  );
}
