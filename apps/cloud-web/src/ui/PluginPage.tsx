import { Puzzle, RotateCw, TriangleAlert } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import type { Ref } from 'react';
import { MCPS_SECTION_ID } from '../domain/mcpConnections';
import {
  BRINGS_NOTHING,
  CONNECT_ELSEWHERE,
  dependencyWords,
  HOW_AGENTS_USE_SERVERS,
  installedGivenWords,
  LOADING_PLUGIN,
  messageForPluginFailure,
  neededByWords,
  NEEDS_TITLE,
  NOT_RUN_TITLE,
  notRunWords,
  OPENS_TAB,
  pluginFacts,
  PLUGINS_TITLE,
  problemsWords,
  REMOVE,
  removePluginQuestion,
  removeWords,
  SEE_IN_MCPS,
  unusedWords,
  UPDATE_AVAILABLE,
  REVIEW_AND_UPDATE,
  updateToWords,
  WEBSITE,
} from '../domain/pluginMessages';
import { bringsNothing, describe, oneLine } from '../domain/plugins';
import type { GitHubStanding, PluginDetail, PluginFailure } from '../domain/plugins';
import { hashOfMarketplace, hashOfPlugin, PLUGINS_HASH_LIST } from '../domain/pluginsRoute';
import { hashOfSection } from '../domain/sections';
import { installedGiven } from '../domain/pluginUpdate';
import { pluginsService } from '../services/plugins';
import { ConnectionsLoading, ReadFailed } from './ConnectionParts';
import { PluginDialog, pluginDialogKey } from './PluginDialog';
import type { PluginDialogMode } from './PluginDialog';
import {
  AskFirst,
  BackTo,
  FailureWords,
  PartSections,
  Problems,
  SourceLink,
  StaleNote,
  useAskFirst,
} from './PluginParts';
import { useReading } from './useReading';

type Answer = { kind: 'loaded'; plugin: PluginDetail } | PluginFailure;

/**
 * An installed plugin (`#/plugins/<installId>`): what it is and where it came from, what it needs
 * and what needs it, then everything it brought, whose texts open in place. Owners and admins
 * update it, seeing first what that changes, and remove it, which asks first.
 */
export function PluginPage({
  workspace,
  personId,
  installId,
  gitHub,
  titleRef,
  onChanged,
  onRemoved,
}: {
  workspace: { id: string };
  personId: string;
  installId: string;
  gitHub: GitHubStanding;
  titleRef: Ref<HTMLHeadingElement>;
  onChanged: () => void;
  onRemoved: (title: string) => void;
}) {
  const read = useCallback(
    (): Promise<Answer> => pluginsService.loadPlugin({ id: workspace.id }, installId),
    [workspace.id, installId],
  );
  const { state, reload } = useReading(read);
  const back = <BackTo href={PLUGINS_HASH_LIST} label={PLUGINS_TITLE} />;

  if (state === null) {
    return (
      <>
        {back}
        <ConnectionsLoading label={LOADING_PLUGIN} rows={2} />
      </>
    );
  }
  if (state.answer.kind !== 'loaded') {
    return (
      <>
        {back}
        <ReadFailed
          message={messageForPluginFailure(state.answer, gitHub)}
          onRetry={() => reload()}
        />
      </>
    );
  }
  const { plugin } = state.answer;
  return (
    <>
      {back}
      <PluginHead
        workspace={workspace}
        personId={personId}
        plugin={plugin}
        gitHub={gitHub}
        titleRef={titleRef}
        onUpdated={() => {
          void reload(true);
          onChanged();
        }}
        onRemoved={onRemoved}
      />
      {state.stale && <StaleNote onRetry={() => reload(true)} />}
      <GivenNow plugin={plugin} />
      <About plugin={plugin} />
      <PartSections
        held={plugin}
        level={2}
        withheld={installedGiven(plugin).kind !== 'given'}
        notes={{
          mcpServers: (
            <p className="connections-group-purpose">
              {HOW_AGENTS_USE_SERVERS}{' '}
              <a className="plugins-link" href={hashOfSection(MCPS_SECTION_ID)}>
                {plugin.canManage ? CONNECT_ELSEWHERE : SEE_IN_MCPS}
              </a>
            </p>
          ),
        }}
      />
      {bringsNothing(plugin.counts) && <p className="plugins-quiet">{BRINGS_NOTHING}</p>}
    </>
  );
}

/**
 * When agents get nothing from the plugin: in amber where it was meant to give them something, as
 * plain words where it has no skill for them.
 */
function GivenNow({ plugin }: { plugin: PluginDetail }) {
  const installed = installedGiven(plugin);
  const words = installedGivenWords(installed);
  if (words === null) return null;
  if (installed.kind === 'nothing') {
    // One that brings nothing at all says so below.
    return bringsNothing(plugin.counts) ? null : <p className="plugins-quiet">{words}</p>;
  }
  return (
    <p className="plugins-moved">
      <TriangleAlert size={14} aria-hidden="true" />
      <span>{words}</span>
    </p>
  );
}

function PluginHead({
  workspace,
  personId,
  plugin,
  gitHub,
  titleRef,
  onUpdated,
  onRemoved,
}: {
  workspace: { id: string };
  personId: string;
  plugin: PluginDetail;
  gitHub: GitHubStanding;
  titleRef: Ref<HTMLHeadingElement>;
  onUpdated: () => void;
  onRemoved: (title: string) => void;
}) {
  const [dialog, setDialog] = useState<PluginDialogMode | null>(null);
  const ask = useAskFirst();
  const heading = useRef<HTMLHeadingElement | null>(null);
  const headingRef = useCallback(
    (element: HTMLHeadingElement | null) => {
      heading.current = element;
      if (typeof titleRef === 'function') titleRef(element);
      else if (titleRef) titleRef.current = element;
    },
    [titleRef],
  );
  // An update takes Update away, so the dialog, closing, has nothing to hand the keyboard back
  // to: it goes to the plugin's title rather than to the page's body.
  const dialogOpen = dialog !== null;
  const wasOpen = useRef(false);
  useEffect(() => {
    const lost = document.activeElement === null || document.activeElement === document.body;
    if (wasOpen.current && !dialogOpen && lost) heading.current?.focus();
    wasOpen.current = dialogOpen;
  }, [dialogOpen]);
  const [pending, setPending] = useState(false);
  const [failure, setFailure] = useState<PluginFailure | null>(null);
  const installed = installedGiven(plugin);
  const title = oneLine(plugin.title);
  const description = describe(plugin.description);
  const facts = pluginFacts(plugin, personId, new Date());

  async function remove() {
    setPending(true);
    setFailure(null);
    const answer = await pluginsService.remove(workspace, plugin.installId);
    if (answer.kind === 'removed' || answer.kind === 'plugin-not-found') {
      onRemoved(title);
      return;
    }
    setFailure(answer);
    setPending(false);
  }

  return (
    <header className="plugins-detail-head">
      <span className="connections-tile" aria-hidden="true">
        <Puzzle size={20} />
      </span>
      <div className="plugins-detail-text">
        <h1 ref={headingRef} tabIndex={-1} className="mcp-page-title">
          {title}
        </h1>
        {description !== '' && <p className="mcp-page-intro">{description}</p>}
        {facts !== '' && <p className="plugins-facts">{facts}</p>}
        <p className="plugins-facts">
          <span>
            From{' '}
            <a className="plugins-link" href={hashOfMarketplace(plugin.marketplaceId)}>
              {oneLine(plugin.marketplace)}
            </a>
          </span>
          {plugin.homepage !== undefined && /^https?:\/\//i.test(plugin.homepage) && (
            <span>
              <a
                className="plugins-link"
                href={plugin.homepage}
                target="_blank"
                rel="noopener noreferrer"
                title={plugin.homepage}
              >
                {WEBSITE}
                <span className="connections-sr">{OPENS_TAB}</span>
              </a>
            </span>
          )}
        </p>
        <SourceLink plugin={plugin} />
      </div>
      {plugin.canManage && (
        <div className="plugins-detail-actions">
          {(plugin.updateAvailable !== null || installed.kind === 'again') && (
            <button
              type="button"
              className="settings-button accent"
              title={plugin.updateAvailable === null ? undefined : UPDATE_AVAILABLE}
              onClick={() =>
                setDialog({
                  kind: 'update',
                  installId: plugin.installId,
                  title: plugin.title,
                  installed,
                })
              }
            >
              <RotateCw size={14} aria-hidden="true" />
              {plugin.updateAvailable === null
                ? REVIEW_AND_UPDATE
                : updateToWords(plugin.updateAvailable)}
            </button>
          )}
          {!ask.asking && (
            <button
              ref={ask.button}
              type="button"
              className="connections-ghost danger"
              onClick={() => {
                setFailure(null);
                ask.setAsking(true);
              }}
            >
              {REMOVE}
            </button>
          )}
        </div>
      )}
      {!plugin.canManage && plugin.updateAvailable !== null && (
        <span className="settings-chip plugins-update-chip">{UPDATE_AVAILABLE}</span>
      )}
      {ask.asking && (
        <AskFirst
          question={removePluginQuestion(plugin.title)}
          confirm={removeWords(plugin.title)}
          pending={pending}
          failure={failure === null ? null : <FailureWords failure={failure} gitHub={gitHub} />}
          onKeep={() => ask.setAsking(false)}
          onConfirm={() => void remove()}
        />
      )}
      {dialog !== null && (
        <PluginDialog
          key={pluginDialogKey(dialog)}
          workspace={workspace}
          mode={dialog}
          gitHub={gitHub}
          onChanged={onUpdated}
          onClose={() => setDialog(null)}
        />
      )}
    </header>
  );
}

/** What it needs, what needs it, what of it does nothing yet, and what could not be read. */
function About({ plugin }: { plugin: PluginDetail }) {
  const notRun = notRunWords(plugin);
  const nothing =
    plugin.dependencies.length === 0 &&
    plugin.neededBy.length === 0 &&
    notRun.length === 0 &&
    plugin.unused.length === 0 &&
    plugin.problemList.length === 0;
  if (nothing) return null;
  return (
    <div className="plugins-about">
      {plugin.neededBy.length > 0 && (
        <p className="plugins-quiet">{neededByWords(plugin.neededBy)}</p>
      )}
      {plugin.dependencies.length > 0 && (
        <div className="plugins-needs">
          <span className="plugins-not-run-title">{NEEDS_TITLE}</span>
          <ul>
            {plugin.dependencies.map((dependency) => (
              <li key={`${dependency.marketplace ?? ''} ${dependency.name}`}>
                {dependency.installId === null ? (
                  <span className="plugins-mono">{oneLine(dependency.name)}</span>
                ) : (
                  <a className="plugins-link" href={hashOfPlugin(dependency.installId)}>
                    {oneLine(dependency.name)}
                  </a>
                )}
                <span className="plugins-quiet">{dependencyWords(dependency)}</span>
              </li>
            ))}
          </ul>
        </div>
      )}
      {notRun.length > 0 && (
        <div className="plugins-not-run">
          <span className="plugins-not-run-title">{NOT_RUN_TITLE}</span>
          <ul>
            {notRun.map((words) => (
              <li key={words}>{words}</li>
            ))}
          </ul>
        </div>
      )}
      {plugin.unused.length > 0 && <p className="plugins-quiet">{unusedWords(plugin.unused)}</p>}
      <Problems title={problemsWords(plugin.problemList.length)} problems={plugin.problemList} />
    </div>
  );
}
