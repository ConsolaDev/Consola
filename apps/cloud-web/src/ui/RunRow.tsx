import { CircleDot, Factory, GitPullRequest, Link2, Lock } from 'lucide-react';
import { starterOf } from '../domain/runs';
import type { RunSummary } from '../domain/runs';
import { hashOfRun } from '../domain/runsRoute';
import {
  agoInWords,
  fullTime,
  isWebRequest,
  itemKindOf,
  itemLabel,
  slackSourceOf,
  WEB_SOURCE_TAG,
  WEB_SOURCE_TITLE,
} from '../domain/runWords';
import type { WorkspaceMember } from '../domain/teams';
import { RunStatusIcon, StarterMark } from './RunStatusIcon';
import { ServiceMark } from './serviceMarks';

/**
 * One run in the list, laid out as Warp lays out its runs: its status, its title, then the item
 * and the factory as chips, who started it and when. The row is a link to the run's page.
 *
 * `arrived` washes a row in once, for a run a refresh brought; `ended` draws the check of a run
 * seen ending while the list was open.
 */
export function RunRow({
  run,
  members,
  now,
  arrived,
  ended,
}: {
  run: RunSummary;
  members: WorkspaceMember[] | null;
  now: number;
  arrived: boolean;
  ended: boolean;
}) {
  const item = run.item;
  const kind = item ? itemKindOf(item) : 'other';
  const ItemIcon = kind === 'pr' ? GitPullRequest : kind === 'issue' ? CircleDot : Link2;
  // A request from Slack says how it came, with its message's first line.
  const slack = slackSourceOf(run);
  // A request from the web app is about no item: its tag says where it came from instead.
  const web = item === null && isWebRequest(run);

  return (
    <li className="runs-entry">
      <div className="runs-row" data-arrived={arrived || undefined}>
        <a className="runs-row-link" href={hashOfRun(run.id)}>
          <RunStatusIcon run={run} ended={ended} />
          <span className="runs-row-title">{run.title}</span>
          <span className="runs-row-meta">
            {item && (
              <span
                className="runs-tag"
                title={slack ? `${slack.words}: ${item.title}` : item.title}
              >
                {kind === 'slack' ? (
                  <ServiceMark service="slack" size={12} />
                ) : (
                  <ItemIcon size={12} aria-hidden="true" />
                )}
                <span className="runs-tag-text">{itemLabel(item)}</span>
              </span>
            )}
            {web && (
              <span className="runs-tag" title={WEB_SOURCE_TITLE}>
                <Lock size={12} aria-hidden="true" />
                <span className="runs-tag-text">{WEB_SOURCE_TAG}</span>
                <span className="sr-only">, {WEB_SOURCE_TITLE}</span>
              </span>
            )}
            <span className="runs-tag runs-tag-factory" title={`Factory ${run.factory.name}`}>
              <Factory size={12} aria-hidden="true" />
              <span className="runs-tag-text">{run.factory.name}</span>
            </span>
            <StarterMark starter={starterOf(run, members)} trigger={run.trigger} />
            <time
              className="runs-row-time"
              dateTime={run.createdAt}
              title={fullTime(run.createdAt)}
            >
              {agoInWords(run.createdAt, now)}
            </time>
          </span>
        </a>
      </div>
    </li>
  );
}
