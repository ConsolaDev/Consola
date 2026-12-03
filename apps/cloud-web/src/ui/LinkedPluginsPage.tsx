import { useCallback, useEffect, useEffectEvent, useRef, useState } from 'react';
import type { Ref } from 'react';
import { brandOfMarketplace } from '../domain/brands';
import {
  CLEAR_SEARCH,
  LOADING_MARKETPLACE,
  marketplaceMeta,
  marketplaceProblems,
  messageForPluginFailure,
  NO_ENTRIES,
  noPluginMatches,
  plural,
  PLUGINS_TITLE,
  PREVIEW_MANAGERS_ONLY,
  REMOVE,
  removeMarketplaceQuestion,
  removeWords,
  SEARCH_PLUGINS,
  showAllPluginsWords,
  syncedCommitWords,
} from '../domain/pluginMessages';
import {
  commitUrl,
  describe,
  ENTRIES_SHOWN,
  mayPreview,
  oneLine,
  SEARCH_FROM,
} from '../domain/plugins';
import type {
  AvailablePlugin,
  GitHubStanding,
  MarketplaceDetail,
  MarketplaceEntry,
  PluginFailure,
} from '../domain/plugins';
import { brandOfListed, searchListed } from '../domain/pluginsBrowse';
import { hashOfListed, PLUGINS_HASH_LIST } from '../domain/pluginsRoute';
import { pluginsService } from '../services/plugins';
import { BrandTile } from './BrandTile';
import { Notice, ReadFailed } from './ConnectionParts';
import { CustomizeHeader, SearchBox } from './CustomizeHeader';
import { ItemGrid, ItemGroup, ItemsLoading, NothingFound } from './ItemRow';
import {
  SyncButton,
  SyncSaid,
  SyncWords,
  useMarketplaceSync,
  useSyncPresses,
} from './MarketplaceSync';
import type { PluginDialogMode } from './PluginDialog';
import {
  AskFirst,
  BackTo,
  FailureWords,
  GitHubLink,
  Problems,
  StaleNote,
  useAskFirst,
} from './PluginParts';
import { ListedRow } from './PluginRows';
import { useReading } from './useReading';
import { useStillOpen } from './useStillOpen';

type Answer = { kind: 'loaded'; marketplace: MarketplaceDetail } | PluginFailure;

/** How long a page waits to read a marketplace again while it syncs. */
const SYNC_READ_MS = 4000;

type Shared = {
  workspace: { id: string };
  /** Every plugin the workspace's marketplaces list; null until they were read. */
  available: readonly AvailablePlugin[] | null;
  gitHub: GitHubStanding;
  titleRef: Ref<HTMLHeadingElement>;
  notice: string | null;
  onDismiss: () => void;
  /** Opens a plugin's install. */
  onInstall: (mode: PluginDialogMode) => void;
  /** Something of it changed: the workspace's lists are read again. */
  onChanged: () => void;
  /** It was removed, its page still open or left meanwhile. */
  onRemoved: (title: string, stillOpen: boolean) => void;
};

/**
 * A marketplace (`#/plugins/marketplaces/<id>`): the repository it is and where its sync stands,
 * then the plugins it lists, with a search, as its last sync stored them. An owner or admin
 * installs one, seeing first everything it would bring, syncs it now, and removes the marketplace
 * once nothing from it is installed. A member looks, but not inside the plugins of a private one.
 */
export function MarketplacePage({ marketplaceId, ...shared }: Shared & { marketplaceId: string }) {
  const { workspace, available, gitHub, onChanged, onRemoved } = shared;
  const stillOpen = useStillOpen();
  const read = useCallback(
    (): Promise<Answer> => pluginsService.loadMarketplace({ id: workspace.id }, marketplaceId),
    [workspace.id, marketplaceId],
  );
  const { state, reload, replace } = useReading(read);
  // While it syncs, the page reads it again now and then, quietly, so it shows when it is done.
  const syncing =
    state?.answer.kind === 'loaded' && state.answer.marketplace.syncState === 'syncing';
  // biome-ignore lint/correctness/useExhaustiveDependencies: each new answer arms the next read.
  useEffect(() => {
    if (!syncing) return;
    const timer = setTimeout(() => void reload(true), SYNC_READ_MS);
    return () => clearTimeout(timer);
  }, [syncing, state, reload]);
  // Once it is done, the workspace's lists have more to say of it.
  const wasSyncing = useRef(syncing);
  const ended = useEffectEvent(() => onChanged());
  useEffect(() => {
    if (wasSyncing.current && !syncing) ended();
    wasSyncing.current = syncing;
  }, [syncing]);
  // An install or a removal elsewhere on the page changed what the workspace's lists say.
  const isRead = state !== null;
  const followed = useEffectEvent(() => {
    if (isRead) void reload(true);
  });
  // biome-ignore lint/correctness/useExhaustiveDependencies: each new list is what asks again.
  useEffect(() => followed(), [available]);

  if (state === null || state.answer.kind !== 'loaded') {
    return (
      <>
        <BackTo href={PLUGINS_HASH_LIST} label={PLUGINS_TITLE} />
        {state === null ? (
          <ItemsLoading label={LOADING_MARKETPLACE} rows={8} />
        ) : (
          <ReadFailed
            message={
              state.answer.kind === 'loaded' ? '' : messageForPluginFailure(state.answer, gitHub)
            }
            onRetry={() => reload()}
          />
        )}
      </>
    );
  }
  return (
    <Loaded
      {...shared}
      marketplace={state.answer.marketplace}
      stale={state.stale}
      onRetry={() => reload(true)}
      onSynced={(next) => {
        replace({ kind: 'loaded', marketplace: next });
        onChanged();
      }}
      onRemoved={(title) => onRemoved(title, stillOpen())}
    />
  );
}

function Loaded({
  workspace,
  available,
  gitHub,
  marketplace,
  stale,
  titleRef,
  notice,
  onDismiss,
  onInstall,
  onRemoved,
  onRetry,
  onSynced,
}: Omit<Shared, 'onChanged' | 'onRemoved'> & {
  marketplace: MarketplaceDetail;
  onRemoved: (title: string) => void;
  stale: boolean;
  onRetry: () => Promise<void>;
  onSynced: (marketplace: MarketplaceDetail) => void;
}) {
  const [query, setQuery] = useState('');
  const [allOf, setAllOf] = useState<string | null>(null);
  const presses = useSyncPresses();
  const sync = useMarketplaceSync({ workspace, marketplace, presses, onSynced });
  const removal = useRemoval({ workspace, marketplace, onRemoved });
  const title = oneLine(marketplace.title);
  const description = describe(marketplace.description);
  const entries = listedOf(marketplace, available);
  const kept = searchListed(entries, query);
  const shown = allOf === query ? kept : kept.slice(0, ENTRIES_SHOWN);
  const preview = mayPreview(marketplace);
  const commit = marketplace.syncState === 'ok' ? marketplace.syncedCommit : null;
  const { marketplaceId } = marketplace;

  return (
    <>
      <CustomizeHeader
        back={{ href: PLUGINS_HASH_LIST, label: PLUGINS_TITLE }}
        tile={
          <BrandTile brand={brandOfMarketplace(marketplace)} name={marketplace.title} size={44} />
        }
        title={title}
        titleRef={titleRef}
        line={
          <>
            {description !== '' && <p>{description}</p>}
            <p className="plugins-facts">{marketplaceMeta(marketplace)}</p>
            <p className="plugins-facts">
              <span>
                <SyncWords marketplace={marketplace} sync={sync} />
              </span>
              {commit !== null && (
                <span>
                  <GitHubLink href={commitUrl(marketplace.repository, commit)}>
                    {syncedCommitWords(commit)}
                  </GitHubLink>
                </span>
              )}
            </p>
            <SyncSaid sync={sync} gitHub={gitHub} />
          </>
        }
        actions={
          marketplace.canManage && (
            <>
              <SyncButton marketplace={marketplace} sync={sync} />
              {!removal.ask.asking && (
                <button
                  ref={removal.ask.button}
                  type="button"
                  className="item-button bare danger"
                  onClick={removal.start}
                >
                  {REMOVE}
                </button>
              )}
            </>
          )
        }
      >
        {entries.length >= SEARCH_FROM && (
          <SearchBox
            label={SEARCH_PLUGINS}
            value={query}
            onChange={setQuery}
            found={query.trim() === '' ? null : `${plural(kept.length, 'plugin')}.`}
          />
        )}
      </CustomizeHeader>
      {removal.ask.asking ? (
        <AskFirst
          question={removeMarketplaceQuestion(marketplace.title)}
          confirm={removeWords(marketplace.title)}
          pending={removal.pending}
          failure={
            removal.failure === null ? null : (
              <FailureWords failure={removal.failure} gitHub={gitHub} />
            )
          }
          onKeep={removal.keep}
          onConfirm={() => void removal.remove()}
        />
      ) : (
        removal.failure !== null && (
          <p className="sync-said" data-failed="" role="alert">
            <FailureWords failure={removal.failure} gitHub={gitHub} />
          </p>
        )
      )}
      {notice !== null && <Notice good message={notice} onDismiss={onDismiss} />}
      {stale && <StaleNote onRetry={onRetry} />}
      <Problems
        title={marketplaceProblems(marketplace.problems.length)}
        problems={marketplace.problems}
      />
      {entries.length === 0 ? (
        <p className="plugins-quiet">{NO_ENTRIES}</p>
      ) : kept.length === 0 ? (
        <NothingFound
          words={noPluginMatches(query)}
          clear={CLEAR_SEARCH}
          onClear={() => setQuery('')}
        />
      ) : (
        <ItemGroup title={PLUGINS_TITLE} count={kept.length}>
          {!preview && <p className="plugins-quiet">{PREVIEW_MANAGERS_ONLY}</p>}
          <ItemGrid>
            {shown.map((plugin) => (
              <ListedRow
                key={plugin.name}
                plugin={plugin}
                brand={brandOfListed(plugin, marketplace)}
                query={query}
                href={hashOfListed(marketplaceId, plugin.name)}
                onInstall={
                  marketplace.canManage
                    ? () =>
                        onInstall({
                          kind: 'install',
                          marketplaceId,
                          name: plugin.name,
                          title: plugin.title,
                        })
                    : undefined
                }
              />
            ))}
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

/** Its entries, each with what is known of what is inside it once that was read. */
function listedOf(
  marketplace: MarketplaceDetail,
  available: readonly AvailablePlugin[] | null,
): AvailablePlugin[] {
  const { marketplaceId } = marketplace;
  const held = new Map(
    (available ?? [])
      .filter((each) => each.marketplaceId === marketplaceId)
      .map((each) => [each.name, each]),
  );
  return marketplace.entries.map((entry) => {
    const known = held.get(entry.name);
    return {
      ...entry,
      marketplaceId,
      counts: known?.counts ?? null,
      serverHosts: known?.serverHosts ?? [],
    };
  });
}

/** Removing the marketplace, which is asked first, and refused while a plugin of it is installed. */
function useRemoval({
  workspace,
  marketplace,
  onRemoved,
}: {
  workspace: { id: string };
  marketplace: MarketplaceDetail;
  onRemoved: (title: string) => void;
}) {
  const ask = useAskFirst();
  const [pending, setPending] = useState(false);
  const [failure, setFailure] = useState<PluginFailure | null>(null);
  // The plugins installed from it, which keep it: said at once, before the server is asked.
  const held = marketplace.entries.filter((entry) => entry.installId !== null);

  return {
    ask,
    pending,
    failure,
    start() {
      setFailure(null);
      if (held.length > 0) setFailure(inUse(held));
      else ask.setAsking(true);
    },
    keep() {
      setFailure(null);
      ask.setAsking(false);
    },
    async remove() {
      setPending(true);
      setFailure(null);
      const answer = await pluginsService.removeMarketplace(workspace, marketplace.marketplaceId);
      if (answer.kind === 'removed' || answer.kind === 'marketplace-not-found') {
        onRemoved(oneLine(marketplace.title));
        return;
      }
      setFailure(answer);
      setPending(false);
    },
  };
}

/** The same refusal the server gives while plugins of it are installed. */
function inUse(held: readonly MarketplaceEntry[]): PluginFailure {
  return {
    kind: 'marketplace-in-use',
    plugins: held.map(({ installId, title }) => ({ installId: installId ?? '', title })),
  };
}
