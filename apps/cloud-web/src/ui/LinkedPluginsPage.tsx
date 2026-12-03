import { useState } from 'react';
import type { Ref } from 'react';
import {
  ADD_FROM_GITHUB,
  CLEAR_SEARCH,
  LINK_GONE,
  LINKED_LINE,
  linkedTitle,
  LOADING_LINKED,
  messageForPluginFailure,
  NO_ENTRIES,
  noPluginMatches,
  plural,
  PLUGINS_TITLE,
  SEARCH_PLUGINS,
  showAllPluginsWords,
  sourceProblems,
} from '../domain/pluginMessages';
import { ENTRIES_SHOWN, SEARCH_FROM } from '../domain/plugins';
import type { GitHubStanding, PluginSourceDetail } from '../domain/plugins';
import { brandOfListed, searchListed } from '../domain/pluginsBrowse';
import { hashOfLinked, PLUGINS_HASH_LIST } from '../domain/pluginsRoute';
import { Notice, ReadFailed } from './ConnectionParts';
import { CustomizeHeader, SearchBox } from './CustomizeHeader';
import { ItemGrid, ItemGroup, ItemsLoading, NothingFound } from './ItemRow';
import type { PluginDialogMode } from './PluginDialog';
import { BackTo, Problems, StaleNote } from './PluginParts';
import { ListedRow } from './PluginRows';
import type { useLinkedSource } from './usePlugins';

type Shared = {
  gitHub: GitHubStanding;
  titleRef: Ref<HTMLHeadingElement>;
  notice: string | null;
  onDismiss: () => void;
  /** Opens a plugin's install. */
  onInstall: (mode: PluginDialogMode) => void;
};

/**
 * What a GitHub link leads to (`#/plugins/from/<sourceId>`): the plugins of a repository, or of one
 * folder of it, to pick from. Each is installed on its own, since each install shows everything
 * agents get. Nothing of it is kept but what is installed, so after a while the link is pasted again.
 */
export function LinkedPluginsPage({
  linked,
  onPaste,
  ...shared
}: Shared & {
  linked: ReturnType<typeof useLinkedSource>;
  /** Opens Add from GitHub; undefined for who may not. */
  onPaste?: () => void;
}) {
  const { state, reload } = linked;
  const answer = state?.answer ?? null;
  if (state !== null && answer?.kind === 'loaded') {
    return (
      <Loaded {...shared} detail={answer.detail} stale={state.stale} onRetry={() => reload(true)} />
    );
  }
  return (
    <>
      <BackTo href={PLUGINS_HASH_LIST} label={PLUGINS_TITLE} />
      {answer === null ? (
        <ItemsLoading label={LOADING_LINKED} rows={6} />
      ) : answer.kind === 'source-not-found' ? (
        <div className="item-nothing">
          <p>{LINK_GONE}</p>
          {onPaste !== undefined && (
            <button type="button" className="item-button" aria-haspopup="dialog" onClick={onPaste}>
              {ADD_FROM_GITHUB}
            </button>
          )}
        </div>
      ) : (
        <ReadFailed
          message={answer.kind === 'loaded' ? '' : messageForPluginFailure(answer, shared.gitHub)}
          onRetry={() => reload()}
        />
      )}
    </>
  );
}

function Loaded({
  detail: { canManage, source, plugins },
  stale,
  titleRef,
  notice,
  onDismiss,
  onInstall,
  onRetry,
}: Shared & {
  detail: PluginSourceDetail;
  stale: boolean;
  onRetry: () => Promise<void>;
}) {
  const [query, setQuery] = useState('');
  const [allOf, setAllOf] = useState<string | null>(null);
  const { sourceId } = source;
  const kept = searchListed(plugins, query);
  const shown = allOf === query ? kept : kept.slice(0, ENTRIES_SHOWN);
  return (
    <>
      <CustomizeHeader
        back={{ href: PLUGINS_HASH_LIST, label: PLUGINS_TITLE }}
        title={linkedTitle(source)}
        titleRef={titleRef}
        line={LINKED_LINE}
      >
        {plugins.length >= SEARCH_FROM && (
          <SearchBox
            label={SEARCH_PLUGINS}
            value={query}
            onChange={setQuery}
            found={query.trim() === '' ? null : `${plural(kept.length, 'plugin')}.`}
          />
        )}
      </CustomizeHeader>
      {notice !== null && <Notice good message={notice} onDismiss={onDismiss} />}
      {stale && <StaleNote onRetry={onRetry} />}
      <Problems title={sourceProblems(source.problems.length)} problems={source.problems} />
      {plugins.length === 0 ? (
        <p className="plugins-quiet">{NO_ENTRIES}</p>
      ) : kept.length === 0 ? (
        <NothingFound
          words={noPluginMatches(query)}
          clear={CLEAR_SEARCH}
          onClear={() => setQuery('')}
        />
      ) : (
        <ItemGroup title={PLUGINS_TITLE} count={kept.length}>
          <ItemGrid>
            {shown.map((plugin) => {
              const { name, title } = plugin;
              return (
                <ListedRow
                  key={name}
                  plugin={plugin}
                  source={source}
                  brand={brandOfListed(plugin, source)}
                  query={query}
                  href={hashOfLinked(sourceId, name)}
                  onInstall={
                    canManage
                      ? () => onInstall({ kind: 'install', sourceId, name, title, bySync: false })
                      : undefined
                  }
                />
              );
            })}
          </ItemGrid>
          {shown.length < kept.length && (
            <button
              type="button"
              className="item-button plugins-more"
              onClick={() => setAllOf(query)}
            >
              {showAllPluginsWords(kept.length)}
            </button>
          )}
        </ItemGroup>
      )}
    </>
  );
}
