import { useState } from 'react';
import {
  plural,
  PRIVATE_SOURCE,
  PRIVATE_SOURCES_TITLE,
  REMOVE,
  removeSourceQuestion,
  removeWords,
  sourceInUse,
  sourceProblems,
} from '../domain/pluginMessages';
import { oneLine } from '../domain/plugins';
import type { PluginFailure, PluginSource, PluginsView } from '../domain/plugins';
import { pluginsService } from '../services/plugins';
import { BrandTile } from './BrandTile';
import { ItemGrid, ItemGroup, ItemRow } from './ItemRow';
import { AskFirst, FailureWords, Problems, useAskFirst } from './PluginParts';
import { SyncButton, SyncSaid, SyncWords, useSourceSync } from './SourceSync';
import type { SyncPresses } from './SourceSync';

type Props = {
  workspace: { id: string };
  view: PluginsView;
  presses: SyncPresses;
  /** A sync answered: the page's lists are read again. */
  onChanged: () => Promise<void>;
  /** One was removed: what to say of it. */
  onRemoved: (repository: string) => void;
};

/** The workspace's private repositories whose plugins join Available, each with its sync. */
export function PrivateSources({ view, ...shared }: Props) {
  const sources = view.sources.filter(({ kind }) => kind === 'private');
  if (sources.length === 0) return null;
  return (
    <ItemGroup title={PRIVATE_SOURCES_TITLE}>
      <ItemGrid columns={1} dense>
        {sources.map((source) => (
          <PrivateSourceRow key={source.sourceId} {...shared} view={view} source={source} />
        ))}
      </ItemGrid>
    </ItemGroup>
  );
}

function PrivateSourceRow({
  workspace,
  view,
  source,
  presses,
  onChanged,
  onRemoved,
}: Props & { source: PluginSource }) {
  const { canManage, gitHub } = view;
  const sync = useSourceSync({ workspace, source, presses, onSynced: () => void onChanged() });
  const ask = useAskFirst();
  const [pending, setPending] = useState(false);
  const [failure, setFailure] = useState<PluginFailure | null>(null);
  // The plugins installed from it, which keep it: said at once, before the server is asked.
  const installed = view.plugins.filter(({ sourceId }) => sourceId === source.sourceId);

  function start() {
    setFailure(installed.length > 0 ? { kind: 'source-in-use', plugins: installed } : null);
    if (installed.length === 0) ask.setAsking(true);
  }

  async function remove() {
    setPending(true);
    setFailure(null);
    const answer = await pluginsService.removeSource(workspace, source.sourceId);
    if (answer.kind === 'removed' || answer.kind === 'source-not-found') {
      onRemoved(source.repository);
      return;
    }
    setFailure(answer);
    setPending(false);
  }

  const said =
    failure === null ? null : failure.kind === 'source-in-use' ? (
      sourceInUse(failure.plugins)
    ) : (
      <FailureWords failure={failure} gitHub={gitHub} />
    );
  const { readCount, pluginCount } = source;
  return (
    <>
      <ItemRow
        tile={<BrandTile brand={null} name={source.title} size={24} />}
        name={oneLine(source.repository)}
        beside={<span className="plugins-model plugins-private">{PRIVATE_SOURCE}</span>}
        state={
          <>
            <span className="plugins-sync-line">
              {/* One read in part says how many there are itself. */}
              {(readCount === null || readCount >= pluginCount) && (
                <>
                  {plural(pluginCount, 'plugin')}
                  {' · '}
                </>
              )}
              <SyncWords source={source} sync={sync} />
            </span>
            <SyncSaid sync={sync} gitHub={gitHub} />
            {!ask.asking && said !== null && (
              <p className="sync-said" role="alert">
                {said}
              </p>
            )}
          </>
        }
        aside={
          canManage ? (
            <>
              <SyncButton source={source} sync={sync} />
              {!ask.asking && (
                <button
                  ref={ask.button}
                  type="button"
                  className="item-button bare danger"
                  aria-label={removeWords(source.repository)}
                  onClick={start}
                >
                  {REMOVE}
                </button>
              )}
            </>
          ) : undefined
        }
        asideStays
      />
      {(ask.asking || source.problems.length > 0) && (
        <li className="plugins-under-row">
          {ask.asking && (
            <AskFirst
              question={removeSourceQuestion(source.repository)}
              confirm={removeWords(source.repository)}
              pending={pending}
              failure={said}
              onKeep={() => {
                setFailure(null);
                ask.setAsking(false);
              }}
              onConfirm={() => void remove()}
            />
          )}
          <Problems title={sourceProblems(source.problems.length)} problems={source.problems} />
        </li>
      )}
    </>
  );
}
