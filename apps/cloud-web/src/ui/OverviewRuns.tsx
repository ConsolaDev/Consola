import { ChevronRight } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import {
  countMove,
  countText,
  firstRunAction,
  firstRunOf,
  firstRunWords,
  hashOfPhase,
  NO_RUNS_YET_TITLE,
  OVERVIEW_TILES,
  overviewPollDelay,
  RECENT_RUNS,
  runChanges,
  tileIsLit,
  tileWords,
} from '../domain/overview';
import type { OverviewTile } from '../domain/overview';
import { NO_FILTERS } from '../domain/runFilters';
import { messageForRunsAnswer, refreshFailedWords } from '../domain/runMessages';
import { LIST_POLL_QUIET_MS } from '../domain/runs';
import type { PhaseCounts, RunList, RunsAnswer } from '../domain/runs';
import { hashOfRunsList } from '../domain/runsRoute';
import type { WorkspaceMember } from '../domain/teams';
import type { MyWorkspace } from '../domain/workspace';
import { isSetupHubDismissed, setSetupHubDismissed } from '../services/onboardingStore';
import { runsService } from '../services/runs';
import { useDashboardGitHubReturn } from './gitHubReturnContext';
import { OverviewSetupHub } from './OverviewSetupHub';
import { RunRow } from './RunRow';
import { StatusGlyph } from './RunStatusIcon';
import { useNow, usePoll } from './usePoll';
import './RunsList.css';
import './RunsSection.css';

/** The runs as last read, and what changed in them while the page was open. */
type Shown = {
  list: RunList;
  /** When a refresh last failed, while what was read stays; null after one that worked. */
  failedAt: string | null;
  /** Runs a refresh brought, which slide in once. */
  arrived: ReadonlySet<string>;
  /** Runs seen ending while the page was open, whose check draws itself once. */
  ended: ReadonlySet<string>;
};

type View =
  | { kind: 'loading' }
  | { kind: 'shown'; shown: Shown }
  | { kind: 'refused'; answer: Exclude<RunsAnswer, { kind: 'listed' }> };

/** What is shown once `list` is read: the rows before it give what arrived and what ended. */
function shownAfter(previous: View, list: RunList): Shown {
  if (previous.kind !== 'shown') {
    return { list, failedAt: null, arrived: new Set(), ended: new Set() };
  }
  const before = previous.shown;
  const { arrived, ended } = runChanges(before.list.runs, list.runs);
  return {
    list,
    failedAt: null,
    arrived: arrived.length ? new Set([...before.arrived, ...arrived]) : before.arrived,
    ended: ended.length ? new Set([...before.ended, ...ended]) : before.ended,
  };
}

/**
 * The Overview's runs: a tile for each phase worth a glance, each leading to the Runs list
 * narrowed to it, then the newest runs, drawn with the Runs list's own rows. One read of the runs
 * API gives both (its counts and its first page), read again as the Runs list is: often while
 * anything counted can change, now and then once nothing can, never while the tab is hidden.
 */
export function OverviewRuns({
  workspace,
  hideSetupHub = false,
}: {
  workspace: MyWorkspace;
  /** Suppresses the owner setup hub when the invited teammate welcome strip is already greeting them. */
  hideSetupHub?: boolean;
}) {
  const [view, setView] = useState<View>({ kind: 'loading' });
  const [setupDismissed, setSetupDismissed] = useState(() => isSetupHubDismissed(workspace.id));
  const { pending: pendingReturn } = useDashboardGitHubReturn();
  const hasOverviewReturn =
    pendingReturn?.kind === 'overview-hub' && pendingReturn.workspaceId === workspace.id;
  const members = useMembers(workspace.id);
  const now = useNow(30_000);
  // Whether a read has shown the runs: from then on a failed read keeps them, saying when.
  const shownOnce = useRef(false);

  const readNow = usePoll(workspace.id, async (current) => {
    const answer = await runsService.loadRuns(workspace, NO_FILTERS, { limit: RECENT_RUNS });
    if (!current()) return null;
    if (answer.kind === 'listed') {
      shownOnce.current = true;
      setView((previous) => ({ kind: 'shown', shown: shownAfter(previous, answer.list) }));
      return overviewPollDelay(answer.list);
    }
    if (shownOnce.current) {
      // What was read stays, saying when; the next read may work.
      setView((previous) =>
        previous.kind === 'shown'
          ? {
              kind: 'shown',
              shown: {
                ...previous.shown,
                failedAt: previous.shown.failedAt ?? new Date().toISOString(),
              },
            }
          : previous,
      );
      return LIST_POLL_QUIET_MS;
    }
    setView({ kind: 'refused', answer });
    return null;
  });

  if (view.kind === 'refused') {
    return (
      <div className="overview-runs">
        <div className="overview-notice" role="alert">
          <p>{messageForRunsAnswer(view.answer)}</p>
          {view.answer.kind === 'unavailable' && (
            <button type="button" className="button" onClick={readNow}>
              Try again
            </button>
          )}
        </div>
      </div>
    );
  }

  const shown = view.kind === 'shown' ? view.shown : null;
  if (shown && shown.list.runs.length === 0) {
    if ((!hideSetupHub && !setupDismissed) || hasOverviewReturn) {
      return (
        <div className="overview-runs">
          <OverviewSetupHub
            workspace={workspace}
            onDismiss={() => {
              setSetupHubDismissed(workspace.id, true);
              setSetupDismissed(true);
            }}
          />
        </div>
      );
    }
    return (
      <div className="overview-runs">
        <FirstRun
          list={shown.list}
          onShowSetup={
            !hideSetupHub
              ? () => {
                  setSetupHubDismissed(workspace.id, false);
                  setSetupDismissed(false);
                }
              : undefined
          }
        />
      </div>
    );
  }
  const runs = shown?.list.runs.slice(0, RECENT_RUNS) ?? null;

  return (
    <div className="overview-runs">
      <Tiles counts={shown?.list.counts ?? null} />

      <section className="overview-recent" aria-labelledby="overview-recent-label">
        <div className="overview-recent-head">
          <h2 id="overview-recent-label" className="group-label">
            Recent runs
          </h2>
          <a className="overview-all" href={hashOfRunsList(NO_FILTERS)}>
            All runs
            <ChevronRight size={14} aria-hidden="true" />
          </a>
        </div>
        {shown?.failedAt && (
          <p className="overview-stale" role="status">
            {refreshFailedWords(shown.failedAt)}
          </p>
        )}
        {runs === null ? (
          <SkeletonRows />
        ) : (
          <ul className="runs-list overview-recent-list" aria-label="Recent runs">
            {runs.map((run) => (
              <RunRow
                key={run.id}
                run={run}
                members={members}
                now={now}
                arrived={shown?.arrived.has(run.id) ?? false}
                ended={shown?.ended.has(run.id) ?? false}
              />
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}

/**
 * A tile per phase worth a glance, each a link to the Runs list narrowed to it. Before the first
 * answer the tiles stand with their names and a still bar where the number goes, so nothing moves
 * when it comes.
 */
function Tiles({ counts }: { counts: PhaseCounts | null }) {
  return (
    <ul className="overview-stats" aria-label="Runs by where they stand" aria-busy={!counts}>
      {OVERVIEW_TILES.map((tile) => (
        <li key={tile.phase}>
          <Tile tile={tile} count={counts ? counts[tile.phase] : null} />
        </li>
      ))}
    </ul>
  );
}

function Tile({ tile, count }: { tile: OverviewTile; count: number | null }) {
  return (
    <a
      className="overview-stat"
      href={hashOfPhase(tile.phase)}
      title={tile.hint}
      aria-label={count === null ? undefined : `${tileWords(tile, count)}. Show them in Runs`}
      data-look={tile.look}
      data-lit={(count !== null && tileIsLit(tile, count)) || undefined}
    >
      <span className="overview-stat-name">
        <span className="overview-stat-glyph">
          <StatusGlyph look={tile.look} size={14} />
        </span>
        {tile.label}
        <ChevronRight className="overview-stat-go" size={14} aria-hidden="true" />
      </span>
      <span className="overview-stat-figure">
        {count === null ? (
          <span className="overview-stat-count" data-pending aria-hidden="true">
            <span className="overview-stat-bone" />
          </span>
        ) : (
          <Count value={count} />
        )}
        <span className="overview-stat-span">{tile.span}</span>
      </span>
    </a>
  );
}

/**
 * A tile's number. When a read moves it, the new number rolls in from the side it came from (up
 * as it grows, down as it shrinks), once; the first number shown simply stands.
 */
function Count({ value }: { value: number }) {
  const [seen, setSeen] = useState<{ value: number; move: 'up' | 'down' | null }>({
    value,
    move: null,
  });
  if (seen.value !== value) setSeen({ value, move: countMove(seen.value, value) });
  return (
    <span key={value} className="overview-stat-count" data-move={seen.move ?? undefined}>
      {countText(value)}
    </span>
  );
}

/**
 * A workspace with no runs yet: a run's own glyph for one still to start, over where the first
 * one comes from. The one factory the person sees is named, straight to its New session;
 * otherwise the factories, to pick one or make the first.
 */
function FirstRun({ list, onShowSetup }: { list: RunList; onShowSetup?: () => void }) {
  const first = firstRunOf(list.facets.factories);
  return (
    <section className="overview-first" aria-labelledby="overview-first-label">
      <span className="overview-first-glyph" aria-hidden="true">
        <StatusGlyph look="queued" size={20} />
      </span>
      <div className="overview-first-text">
        <h2 id="overview-first-label" className="overview-first-title">
          {NO_RUNS_YET_TITLE}
        </h2>
        <p className="overview-first-words">{firstRunWords(first)}</p>
      </div>
      <div className="overview-first-actions">
        {onShowSetup && (
          <button type="button" className="setup-quiet-btn" onClick={onShowSetup}>
            Show setup guide
          </button>
        )}
        <a className="button overview-first-go" href={first.hash}>
          {firstRunAction(first)}
        </a>
      </div>
    </section>
  );
}

/** The rows' shape while the first answer is on the way: still, in the rows' own places. */
function SkeletonRows() {
  const widths = [62, 48, 71, 40, 56, 66];
  return (
    <div className="runs-skeleton overview-recent-list" aria-busy="true" role="status">
      <span className="sr-only">Loading runs…</span>
      {widths.map((width) => (
        <div key={width} className="runs-skeleton-row" aria-hidden="true">
          <span className="runs-skeleton-dot" />
          <span className="runs-skeleton-bar" style={{ width: `${width}%` }} />
          <span className="runs-skeleton-bar runs-skeleton-meta" />
        </div>
      ))}
    </div>
  );
}

/**
 * The workspace's members, to name who started each run, as the Runs section reads them: null
 * while they are not known, and then a run names nobody.
 */
function useMembers(workspaceId: string): WorkspaceMember[] | null {
  const [members, setMembers] = useState<WorkspaceMember[] | null>(null);
  useEffect(() => {
    let live = true;
    void runsService.loadMembers({ id: workspaceId }).then((answer) => {
      if (live && answer.kind === 'listed') setMembers(answer.members);
    });
    return () => {
      live = false;
    };
  }, [workspaceId]);
  return members;
}
