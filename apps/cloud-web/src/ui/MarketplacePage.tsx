import { ChevronRight, LoaderCircle, RotateCw, Store } from 'lucide-react';
import { useCallback, useEffect, useId, useRef, useState } from 'react';
import type { Ref } from 'react';
import {
  elsewhereWords,
  ENTRY_INSTALL,
  ENTRY_INSTALLED,
  ENTRY_PENDING,
  ENTRY_PENDING_HINT,
  ENTRY_UNSUPPORTED,
  ENTRY_VIEW,
  entryMeta,
  LOADING_MARKETPLACE,
  marketplaceMeta,
  marketplaceProblems,
  messageForPluginFailure,
  NO_ENTRIES,
  openWords,
  PLUGINS_TITLE,
  PREVIEW_MANAGERS_ONLY,
  REFRESH,
  refreshedWords,
  REFRESHING,
  REMOVE,
  removeMarketplaceQuestion,
  removeWords,
  showMoreWords,
  UNTIL_LIMIT_RESETS,
} from '../domain/pluginMessages';
import {
  describe,
  ENTRIES_SHOWN,
  elsewhere,
  entryState,
  mayPreview,
  oneLine,
  SEARCH_FROM,
  searchEntries,
} from '../domain/plugins';
import type {
  GitHubStanding,
  MarketplaceDetail,
  MarketplaceEntry,
  PluginFailure,
} from '../domain/plugins';
import { hashOfPlugin, PLUGINS_HASH_LIST } from '../domain/pluginsRoute';
import { pluginsService } from '../services/plugins';
import { ConnectionsLoading, NoteCard, ReadFailed } from './ConnectionParts';
import { PluginDialog, pluginDialogKey } from './PluginDialog';
import type { PluginDialogMode } from './PluginDialog';
import {
  AskFirst,
  BackTo,
  FailureWords,
  NothingMatches,
  Problems,
  SearchField,
  StaleNote,
  SyncLine,
  useAskFirst,
  useLimited,
} from './PluginParts';
import { useReading } from './useReading';

type Answer = { kind: 'loaded'; marketplace: MarketplaceDetail } | PluginFailure;

/** How long a page waits to read a marketplace again while it syncs. */
const SYNC_READ_MS = 4000;

/**
 * A marketplace (`#/plugins/marketplaces/<id>`): the repository it is and where its sync stands,
 * then the plugins it lists, with a search, as its last sync stored them. An owner or admin
 * installs one, seeing first everything it would bring, syncs it now (Refresh), and removes the
 * marketplace once nothing from it is installed. A member looks, but not inside the plugins of a
 * private one.
 */
export function MarketplacePage({
  workspace,
  marketplaceId,
  gitHub,
  titleRef,
  onChanged,
  onRemoved,
}: {
  workspace: { id: string };
  marketplaceId: string;
  gitHub: GitHubStanding;
  titleRef: Ref<HTMLHeadingElement>;
  onChanged: () => void;
  onRemoved: (title: string) => void;
}) {
  const read = useCallback(
    (): Promise<Answer> => pluginsService.loadMarketplace({ id: workspace.id }, marketplaceId),
    [workspace.id, marketplaceId],
  );
  const { state, reload, replace } = useReading(read);
  const back = <BackTo href={PLUGINS_HASH_LIST} label={PLUGINS_TITLE} />;
  // While it syncs, the page reads it again now and then, quietly, so it shows when it is done.
  const syncing =
    state?.answer.kind === 'loaded' && state.answer.marketplace.syncState === 'syncing';
  // biome-ignore lint/correctness/useExhaustiveDependencies: each new answer arms the next read.
  useEffect(() => {
    if (!syncing) return;
    const timer = setTimeout(() => void reload(true), SYNC_READ_MS);
    return () => clearTimeout(timer);
  }, [syncing, state, reload]);

  if (state === null) {
    return (
      <>
        {back}
        <ConnectionsLoading label={LOADING_MARKETPLACE} rows={4} />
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
  const { marketplace } = state.answer;
  return (
    <>
      {back}
      <MarketplaceHead
        workspace={workspace}
        marketplace={marketplace}
        gitHub={gitHub}
        titleRef={titleRef}
        onRefreshed={(next) => {
          replace({ kind: 'loaded', marketplace: next });
          onChanged();
        }}
        onRemoved={onRemoved}
      />
      {state.stale && <StaleNote onRetry={() => reload(true)} />}
      <Problems
        title={marketplaceProblems(marketplace.problems.length)}
        problems={marketplace.problems}
      />
      <Entries
        workspace={workspace}
        marketplace={marketplace}
        gitHub={gitHub}
        onChanged={() => {
          void reload(true);
          onChanged();
        }}
      />
    </>
  );
}

function MarketplaceHead({
  workspace,
  marketplace,
  gitHub,
  titleRef,
  onRefreshed,
  onRemoved,
}: {
  workspace: { id: string };
  marketplace: MarketplaceDetail;
  gitHub: GitHubStanding;
  titleRef: Ref<HTMLHeadingElement>;
  onRefreshed: (marketplace: MarketplaceDetail) => void;
  onRemoved: (title: string) => void;
}) {
  const ask = useAskFirst();
  const [pending, setPending] = useState<'refresh' | 'remove' | null>(null);
  const [said, setSaid] = useState<string | null>(null);
  const [failure, setFailure] = useState<PluginFailure | null>(null);
  const title = oneLine(marketplace.title);
  const description = describe(marketplace.description);
  // A limit for reading GitHub holds Refresh until it resets.
  const limited = useLimited(failure);
  // The plugins installed from it, which keep it: said at once, before the server is asked.
  const held = marketplace.entries.filter((entry) => entry.installId !== null);

  async function refresh() {
    if (pending !== null || limited) return;
    setPending('refresh');
    setSaid(null);
    setFailure(null);
    const answer = await pluginsService.refreshMarketplace(workspace, marketplace.marketplaceId);
    setPending(null);
    if (answer.kind === 'refreshed') {
      setSaid(refreshedWords(marketplace, answer.marketplace));
      onRefreshed(answer.marketplace);
    } else {
      setFailure(answer);
    }
  }

  async function remove() {
    setPending('remove');
    setFailure(null);
    const answer = await pluginsService.removeMarketplace(workspace, marketplace.marketplaceId);
    if (answer.kind === 'removed' || answer.kind === 'marketplace-not-found') {
      onRemoved(title);
      return;
    }
    setFailure(answer);
    setPending(null);
  }

  return (
    <header className="plugins-detail-head">
      <span className="connections-tile" aria-hidden="true">
        <Store size={20} />
      </span>
      <div className="plugins-detail-text">
        <h1 ref={titleRef} tabIndex={-1} className="mcp-page-title">
          {title}
        </h1>
        {description !== '' && <p className="mcp-page-intro">{description}</p>}
        <p className="plugins-facts">{marketplaceMeta(marketplace)}</p>
        <p className="plugins-facts">
          <SyncLine marketplace={marketplace} linkCommit />
        </p>
      </div>
      {marketplace.canManage && (
        <div className="plugins-detail-actions">
          <button
            type="button"
            className={limited ? 'connections-ghost plugins-held' : 'connections-ghost'}
            aria-disabled={pending !== null || limited}
            title={limited ? UNTIL_LIMIT_RESETS : undefined}
            onClick={() => void refresh()}
          >
            {pending === 'refresh' ? (
              <LoaderCircle className="connections-spin" size={14} aria-hidden="true" />
            ) : (
              <RotateCw size={14} aria-hidden="true" />
            )}
            {pending === 'refresh' ? REFRESHING : REFRESH}
          </button>
          {!ask.asking && (
            <button
              ref={ask.button}
              type="button"
              className="connections-ghost danger"
              onClick={() => {
                setSaid(null);
                setFailure(null);
                if (held.length > 0) setFailure(inUse(held));
                else ask.setAsking(true);
              }}
            >
              {REMOVE}
            </button>
          )}
        </div>
      )}
      {ask.asking ? (
        <AskFirst
          question={removeMarketplaceQuestion(marketplace.title)}
          confirm={removeWords(marketplace.title)}
          pending={pending === 'remove'}
          failure={failure === null ? null : <FailureWords failure={failure} gitHub={gitHub} />}
          onKeep={() => {
            setFailure(null);
            ask.setAsking(false);
          }}
          onConfirm={() => void remove()}
        />
      ) : (
        (said !== null || failure !== null) && (
          <p
            className={failure === null ? 'plugins-said' : 'connections-error plugins-said'}
            role={failure === null ? 'status' : 'alert'}
          >
            {failure === null ? said : <FailureWords failure={failure} gitHub={gitHub} />}
          </p>
        )
      )}
    </header>
  );
}

/** The same refusal the server gives while plugins of it are installed. */
function inUse(held: readonly MarketplaceEntry[]): PluginFailure {
  return {
    kind: 'marketplace-in-use',
    plugins: held.map(({ installId, title }) => ({ installId: installId ?? '', title })),
  };
}

function Entries({
  workspace,
  marketplace,
  gitHub,
  onChanged,
}: {
  workspace: { id: string };
  marketplace: MarketplaceDetail;
  gitHub: GitHubStanding;
  onChanged: () => void;
}) {
  const id = useId();
  const [query, setQuery] = useState('');
  const [limit, setLimit] = useState(ENTRIES_SHOWN);
  const [dialog, setDialog] = useState<PluginDialogMode | null>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const kept = searchEntries(marketplace.entries, query);
  const drawn = kept.slice(0, limit);
  const preview = mayPreview(marketplace);

  // An installed entry's Install became a link, so the dialog, closing, had nothing to hand the
  // keyboard back to: it goes to the list's heading rather than to the page's body.
  const dialogOpen = dialog !== null;
  const wasOpen = useRef(false);
  useEffect(() => {
    const lost = document.activeElement === null || document.activeElement === document.body;
    if (wasOpen.current && !dialogOpen && lost) heading.current?.focus();
    wasOpen.current = dialogOpen;
  }, [dialogOpen]);

  if (marketplace.entries.length === 0) return <NoteCard text={NO_ENTRIES} />;
  return (
    <section className="connections-group" aria-labelledby={id}>
      <div className="connections-group-head">
        <h2 ref={heading} id={id} tabIndex={-1} className="connections-group-label">
          {PLUGINS_TITLE} <span className="plugins-count">{marketplace.entries.length}</span>
        </h2>
      </div>
      {marketplace.entries.length >= SEARCH_FROM && (
        <SearchField
          many="plugins"
          value={query}
          onChange={(next) => {
            setQuery(next);
            setLimit(ENTRIES_SHOWN);
          }}
        />
      )}
      {!preview && <p className="connections-hint mcp-note">{PREVIEW_MANAGERS_ONLY}</p>}
      {kept.length === 0 ? (
        <NothingMatches query={query} />
      ) : (
        <ul className="connections-list">
          {drawn.map((entry) => (
            <EntryRow
              key={entry.name}
              entry={entry}
              elsewhereIn={elsewhere(entry, marketplace)}
              canManage={marketplace.canManage}
              canPreview={preview}
              onOpen={() =>
                setDialog({
                  kind: 'install',
                  marketplaceId: marketplace.marketplaceId,
                  name: entry.name,
                  title: entry.title,
                })
              }
            />
          ))}
        </ul>
      )}
      {kept.length > drawn.length && (
        <button
          type="button"
          className="settings-button plugins-more"
          onClick={() => setLimit(limit + ENTRIES_SHOWN)}
        >
          {showMoreWords(kept.length - drawn.length)}
        </button>
      )}
      {dialog !== null && (
        <PluginDialog
          key={pluginDialogKey(dialog)}
          workspace={workspace}
          mode={dialog}
          gitHub={gitHub}
          onChanged={onChanged}
          onClose={() => setDialog(null)}
        />
      )}
    </section>
  );
}

/** A plugin the marketplace lists: installed and where, to install or look at, or why it can't be. */
function EntryRow({
  entry,
  elsewhereIn,
  canManage,
  canPreview,
  onOpen,
}: {
  entry: MarketplaceEntry;
  /** The other repository its files are in, if they are. */
  elsewhereIn: string | null;
  canManage: boolean;
  canPreview: boolean;
  onOpen: () => void;
}) {
  const state = entryState(entry);
  const title = oneLine(entry.title);
  const description = describe(entry.description);
  const meta = entryMeta(entry);
  return (
    <li className="plugins-entry">
      <div className="plugins-row-text">
        <span className="plugins-row-name">
          <span className="connections-name">{title}</span>
          {meta !== '' && <span className="plugins-model">{meta}</span>}
        </span>
        {description !== '' && <span className="plugins-row-description">{description}</span>}
        {elsewhereIn !== null && (
          <span className="plugins-row-description">{elsewhereWords(elsewhereIn)}</span>
        )}
        {state.kind === 'unsupported' && state.message !== null && (
          <span className="plugins-row-description">{describe(state.message)}</span>
        )}
      </div>
      {state.kind === 'installed' ? (
        <a className="plugins-entry-go" href={hashOfPlugin(state.installId)}>
          {ENTRY_INSTALLED}
          <ChevronRight size={14} aria-hidden="true" />
          <span className="connections-sr">{openWords(entry.title)}</span>
        </a>
      ) : state.kind === 'unsupported' ? (
        <span className="settings-chip">{ENTRY_UNSUPPORTED}</span>
      ) : state.kind === 'pending' ? (
        <span className="settings-chip" title={ENTRY_PENDING_HINT}>
          {ENTRY_PENDING}
          <span className="connections-sr">. {ENTRY_PENDING_HINT}</span>
        </span>
      ) : (
        canPreview && (
          <button
            type="button"
            className="settings-button plugins-entry-button"
            aria-haspopup="dialog"
            aria-label={`${canManage ? ENTRY_INSTALL : ENTRY_VIEW} ${title}`}
            onClick={onOpen}
          >
            {canManage ? ENTRY_INSTALL : ENTRY_VIEW}
          </button>
        )
      )}
    </li>
  );
}
