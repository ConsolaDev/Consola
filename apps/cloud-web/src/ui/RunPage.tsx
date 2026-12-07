import { ExternalLink, List } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { RUN_NOT_FOUND } from '../domain/crumbs';
import { NO_FILTERS, withFactory } from '../domain/runFilters';
import { messageForRunAnswer, runRefreshFailedWords } from '../domain/runMessages';
import { RUN_POLL_WAITING_MS, runPollDelay, safeItemUrl } from '../domain/runs';
import type { RunAnswer, RunDetail } from '../domain/runs';
import { itemKindOf, itemLabel, itemLinkWords, lookOf, statusWords } from '../domain/runWords';
import type { WorkspaceMember } from '../domain/teams';
import type { MyWorkspace } from '../domain/workspace';
import { readRunPagePrefs, writeRunPagePrefs } from '../services/runPagePrefs';
import type { RunPagePrefs } from '../services/runPagePrefs';
import { runsService } from '../services/runs';
import { RunInfoPanel } from './RunInfoPanel';
import type { RunInfoSectionId } from './RunInfoPanel';
import { RunPane } from './RunPane';
import { noteRunMissing, noteRunRead } from './runCrumbs';
import { RunStop } from './RunStop';
import { preloadSessionChat } from './SessionConversation';
import { StatusGlyph } from './RunStatusIcon';
import { useCloudSession } from './useCloudSession';
import type { HeldSession } from './useCloudSession';
import { useNow, usePoll } from './usePoll';
import './RunPage.css';

type PageView =
  | { kind: 'loading' }
  | { kind: 'shown'; detail: RunDetail; failedAt: string | null }
  | { kind: 'refused'; answer: Exclude<RunAnswer, { kind: 'found' }> };

/**
 * One run, laid out as the desktop lays out a session: its header (its status and its controls,
 * under the breadcrumb bar, which names it and where it sits), then its main pane, its
 * conversation with the orchestrator (`RunPane`), beside the info panel. What its record says of
 * it (its factory and title) goes to the bar (`runCrumbs.ts`). While the session its conversation
 * is held in starts or runs, the header has Stop (`RunStop`).
 *
 * It reads the run again every few seconds while it works, more slowly while it waits on someone,
 * and not at all once it has ended or the tab is hidden. A refresh that fails keeps the run as it
 * was read, and says when that was.
 */
export function RunPage({
  workspace,
  runId,
  members,
  listHash,
}: {
  workspace: MyWorkspace;
  runId: string;
  members: WorkspaceMember[] | null;
  listHash: string;
}) {
  const [view, setView] = useState<PageView>({ kind: 'loading' });
  const shownView = useRef(view);
  shownView.current = view;
  const [prefs, setPrefs] = useState<RunPagePrefs>(readRunPagePrefs);
  // Why the last Stop did not stop the run, until the next one.
  const [stopFailed, setStopFailed] = useState<string | null>(null);
  const detail = view.kind === 'shown' ? view.detail : null;
  const live = detail ? runPollDelay(detail) !== null : false;
  const now = useNow(live ? 1000 : 30_000);
  const latestVersion = useLatestVersion(workspace.id, detail?.run.factory.id ?? null);
  // The chat's code loads while the run and its session are read, so the conversation draws as
  // soon as it is there, with no loading line of the chat's own between.
  useEffect(preloadSessionChat, []);

  const readNow = usePoll(`${workspace.id} ${runId}`, async (current) => {
    const answer = await runsService.loadRun(workspace, runId);
    if (!current()) return null;
    if (answer.kind === 'found') {
      setView({ kind: 'shown', detail: answer.detail, failedAt: null });
      noteRunRead(workspace.id, answer.detail.run);
      return runPollDelay(answer.detail);
    }
    const previous = shownView.current;
    if (answer.kind !== 'not-found' && previous.kind === 'shown') {
      // The run stays as it was read, saying when; the next read may work.
      setView({ ...previous, failedAt: previous.failedAt ?? new Date().toISOString() });
      return RUN_POLL_WAITING_MS;
    }
    setView({ kind: 'refused', answer });
    noteRunMissing(workspace.id, runId);
    return null;
  });

  const change = (next: RunPagePrefs) => {
    setPrefs(next);
    writeRunPagePrefs(next);
  };
  const isOpen = (id: RunInfoSectionId) => !prefs.folded.includes(id);
  const toggleSection = (id: RunInfoSectionId) =>
    change({
      ...prefs,
      folded: isOpen(id) ? [...prefs.folded, id] : prefs.folded.filter((folded) => folded !== id),
    });

  const run = detail?.run ?? null;
  const itemUrl = run?.item ? safeItemUrl(run.item.url) : null;
  const look = run ? lookOf(run) : null;

  return (
    <WithHeldSession workspace={workspace} sessionId={detail?.conversation.sessionId ?? null}>
      {(held) => (
        <div className="run-page">
          <header className="run-header">
            {/* The breadcrumb bar above says where the run is and names it; its title is the
                page's one heading all the same. */}
            <h1 className="sr-only">
              {run ? run.title : view.kind === 'refused' ? RUN_NOT_FOUND : 'Loading the run…'}
            </h1>
            {run && look && (
              <span className="run-state" data-look={look}>
                <span className="run-status" data-look={look}>
                  <StatusGlyph look={look} size={14} />
                </span>
                {statusWords(run)}
              </span>
            )}
            <div className="run-controls">
              {held && (
                <RunStop
                  workspace={workspace}
                  held={held}
                  onStopped={readNow}
                  onFailed={setStopFailed}
                />
              )}
              {run?.item && itemUrl && (
                <a
                  className="run-control"
                  href={itemUrl}
                  target="_blank"
                  rel="noreferrer noopener"
                  title={
                    itemKindOf(run.item) === 'slack'
                      ? 'Open in Slack'
                      : `Open ${itemLabel(run.item)} on its site`
                  }
                >
                  <ExternalLink size={14} aria-hidden="true" />
                  <span className="sr-only">{itemLinkWords(run.item)} (opens in a new tab)</span>
                </a>
              )}
              {detail && (
                <>
                  <span className="run-controls-rule" aria-hidden="true" />
                  <button
                    type="button"
                    className="run-control"
                    aria-pressed={prefs.infoPanel}
                    aria-label={prefs.infoPanel ? 'Hide info panel' : 'Show info panel'}
                    title={prefs.infoPanel ? 'Hide info panel' : 'Show info panel'}
                    onClick={() => change({ ...prefs, infoPanel: !prefs.infoPanel })}
                  >
                    <List size={14} aria-hidden="true" />
                  </button>
                </>
              )}
            </div>
          </header>

          {stopFailed && (
            <p className="error run-stop-failed" role="alert">
              {stopFailed}
            </p>
          )}

          {view.kind === 'loading' && (
            <div
              className="run-loading"
              data-info={prefs.infoPanel || undefined}
              data-waiting=""
              role="status"
              aria-busy="true"
            >
              <span className="sr-only">Loading the run…</span>
              <span className="run-loading-bar" />
              <span className="run-loading-bar run-loading-short" />
            </div>
          )}

          {view.kind === 'refused' && (
            <div className="run-notice" role="alert">
              <p>{messageForRunAnswer(view.answer)}</p>
              <div className="run-notice-actions">
                {view.answer.kind === 'unavailable' && (
                  <button type="button" className="button" onClick={readNow}>
                    Try again
                  </button>
                )}
                <a className="button" href={listHash}>
                  Back to runs
                </a>
              </div>
            </div>
          )}

          {view.kind === 'shown' && held && (
            <div className="run-body" data-info={prefs.infoPanel || undefined}>
              <section className="run-pane" aria-label="Conversation">
                {view.failedAt && (
                  <p className="run-stale" role="status">
                    {runRefreshFailedWords(view.failedAt)}
                  </p>
                )}
                <RunPane detail={view.detail} held={held} members={members} now={now} />
              </section>
              {prefs.infoPanel && (
                <div className="run-info">
                  <RunInfoPanel
                    detail={view.detail}
                    held={held}
                    members={members}
                    latestVersion={latestVersion}
                    now={now}
                    isOpen={isOpen}
                    onToggle={toggleSection}
                  />
                </div>
              )}
            </div>
          )}
        </div>
      )}
    </WithHeldSession>
  );
}

/**
 * The cloud session a run's conversation is held in (`RunDetail.conversation`), read for the
 * whole page while it shows the run: its header stops it, its pane draws it, and its info panel
 * says how it ran, where it works and the agents it dispatched. None while the run is not read
 * yet.
 */
function WithHeldSession({
  workspace,
  sessionId,
  children,
}: {
  workspace: MyWorkspace;
  sessionId: string | null;
  children: (held: HeldSession | null) => ReactNode;
}) {
  if (sessionId === null) return children(null);
  return (
    <ReadSession key={sessionId} workspace={workspace} sessionId={sessionId}>
      {children}
    </ReadSession>
  );
}

function ReadSession({
  workspace,
  sessionId,
  children,
}: {
  workspace: MyWorkspace;
  sessionId: string;
  children: (held: HeldSession) => ReactNode;
}) {
  const held = useCloudSession(workspace, sessionId);
  return children(held);
}

/**
 * The latest version of a run's factory, to say when the run used an older one; null until it
 * is known. The API names it among the list's facets, read once for the factory.
 */
function useLatestVersion(workspaceId: string, factoryId: string | null): number | null {
  const [latest, setLatest] = useState<{ factoryId: string; version: number } | null>(null);
  useEffect(() => {
    if (factoryId === null) return;
    let live = true;
    void runsService
      .loadRuns({ id: workspaceId }, withFactory(NO_FILTERS, factoryId), { limit: 1 })
      .then((answer) => {
        if (!live || answer.kind !== 'listed') return;
        const factory = answer.list.facets.factories.find((listed) => listed.id === factoryId);
        if (factory) setLatest({ factoryId, version: factory.latestVersion });
      });
    return () => {
      live = false;
    };
  }, [workspaceId, factoryId]);
  return latest?.factoryId === factoryId ? latest.version : null;
}
