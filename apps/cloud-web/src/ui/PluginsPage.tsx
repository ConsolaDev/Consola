import { LoaderCircle, Plus, TriangleAlert } from 'lucide-react';
import { useEffect, useEffectEvent, useRef, useState, useSyncExternalStore } from 'react';
import type { ReactNode, Ref } from 'react';
import { brandOfMarketplace } from '../domain/brands';
import type { McpConnection } from '../domain/mcpConnections';
import {
  ADD,
  ADD_MARKETPLACE,
  ADDING,
  addWords,
  ALL_MARKETPLACES,
  AVAILABLE_TITLE,
  AVAILABLE_UNREAD,
  CLEAR_SEARCH,
  FILTER_LABEL,
  INSTALLED_TITLE,
  LOADING_AVAILABLE,
  LOADING_PLUGINS,
  MARKETPLACES_TITLE,
  messageForPluginFailure,
  NO_PLUGINS_ASK,
  NO_PLUGINS_LISTED,
  NO_PLUGINS_MANAGE,
  noPluginMatches,
  NOTHING_LEFT,
  plural,
  PLUGINS_TITLE,
  pluginsIntro,
  removedNotice,
  SEARCH_PLUGINS,
  showAllPluginsWords,
  START_ADD,
  START_ASK,
  START_MANAGE,
  START_OTHER,
  START_TITLE,
  UNTIL_LIMIT_RESETS,
  VISIBILITY_WORDS,
} from '../domain/pluginMessages';
import {
  describe,
  ENTRIES_SHOWN,
  mayPreview,
  oneLine,
  sameRepository,
  suggestionsLeft,
} from '../domain/plugins';
import type {
  AvailablePlugin,
  GitHubStanding,
  MarketplaceView,
  PluginFailure,
  PluginsView,
  SuggestedMarketplace,
} from '../domain/plugins';
import {
  brandOfInstalled,
  brandOfListed,
  foundWords,
  marketplaceFilters,
  notInstalled,
  searchInstalled,
  searchListed,
  serversToConnect,
} from '../domain/pluginsBrowse';
import {
  hashOfAvailable,
  hashOfMarketplace,
  hashUnder,
  pluginsPageKey,
  pluginsRouteKey,
  pluginsRouteOfHash,
} from '../domain/pluginsRoute';
import type { PluginsRoute } from '../domain/pluginsRoute';
import { currentHash, onHashChange, openHash, replaceHash } from '../services/address';
import { pluginsService } from '../services/plugins';
import { AddMarketplaceDialog } from './AddMarketplaceDialog';
import { BrandTile } from './BrandTile';
import { Notice, ReadFailed } from './ConnectionParts';
import { CustomizeHeader, SearchBox } from './CustomizeHeader';
import { ItemGrid, ItemGroup, ItemRow, ItemsLoading, NothingFound } from './ItemRow';
import { MarketplacePage } from './MarketplacePage';
import {
  SyncButton,
  SyncSaid,
  SyncWords,
  useMarketplaceSync,
  useSyncPresses,
} from './MarketplaceSync';
import type { SyncPresses } from './MarketplaceSync';
import { PluginDialog, pluginDialogKey } from './PluginDialog';
import type { PluginDialogMode } from './PluginDialog';
import { PluginDrawer } from './PluginDrawer';
import type { DrawerFacts } from './PluginDrawer';
import { FailureWords, ReadAgain, StaleNote, useLimited } from './PluginParts';
import { InstalledRow, ListedRow } from './PluginRows';
import type { SectionProps } from './sections';
import { useAvailablePlugins, useConnectionsHeld, usePlugins } from './usePlugins';

/** How long the list waits to read itself again while a marketplace syncs. */
const SYNC_READ_MS = 4000;

/** Where the section is, which stays where it was while Settings is open over it. */
function usePluginsRoute(): PluginsRoute {
  const hash = useSyncExternalStore(onHashChange, currentHash);
  const last = useRef<PluginsRoute>({ kind: 'list' });
  const route = pluginsRouteOfHash(hash);
  if (route !== null && pluginsRouteKey(route) !== pluginsRouteKey(last.current)) {
    last.current = route;
  }
  return last.current;
}

/** The dialog open, and what the drawer under it is drawn from until it closes. */
type OpenDialog = { mode: PluginDialogMode; over: DrawerFacts };

/**
 * Customize › Plugins (CON-268): the installed plugins, the marketplaces, and every plugin they have
 * to install (`#/plugins`), or one marketplace (`#/plugins/marketplaces/<id>`),
 * with a plugin in a drawer over either (`pluginsRouteOfHash`). What both show is read once, here.
 * The keyboard goes to a page's title as it opens from the other, and the page starts at its top; a
 * drawer gives it back to the row it opened from.
 */
export function PluginsPage({ me, workspace }: SectionProps) {
  const route = usePluginsRoute();
  const plugins = usePlugins(workspace.id);
  const available = useAvailablePlugins(workspace.id);
  const [notice, setNotice] = useState<string | null>(null);
  const [dialog, setDialog] = useState<OpenDialog | null>(null);
  const page = useRef<HTMLDivElement>(null);
  const title = useRef<HTMLHeadingElement>(null);
  const view = plugins.state?.answer.kind === 'loaded' ? plugins.state.answer.plugins : null;
  const listed = available.state?.answer.kind === 'loaded' ? available.state.answer.plugins : null;
  const gitHub: GitHubStanding = view?.gitHub ?? 'connected';
  // What a plugin's servers wait for, which its row and its drawer both say.
  const servers = view?.canManage === true && view.components.mcpServers.length > 0;
  const connections = useConnectionsHeld(workspace.id, servers);
  const key = pluginsPageKey(route);

  // Every change made here: an install, an update, a removal, a sync. A plugin's drawer reads it
  // again after each.
  const [changes, setChanges] = useState(0);

  async function reload() {
    setChanges((count) => count + 1);
    await Promise.all([plugins.reload(true), available.reload(true)]);
  }

  // A sync that read more of a marketplace changed what there is to install, which is read again
  // only then: the list is long, and the page looks at the syncs every few seconds.
  const synced = view?.marketplaces
    .map(({ marketplaceId, readCount, syncState }) => `${marketplaceId} ${readCount} ${syncState}`)
    .join('\n');
  const lastSynced = useRef(synced);
  const readAvailable = useEffectEvent(() => void available.reload(true));
  useEffect(() => {
    const before = lastSynced.current;
    lastSynced.current = synced;
    if (before !== undefined && synced !== undefined && before !== synced) readAvailable();
  }, [synced]);

  // A page opened from the other takes the keyboard to its title, once it has one to take.
  const [arriving, setArriving] = useState<string | null>(null);
  const shownKey = useRef(key);
  useEffect(() => {
    if (shownKey.current === key) return;
    shownKey.current = key;
    page.current?.closest('.content')?.scrollTo({ top: 0 });
    setArriving(key);
    if (key !== 'list') setNotice(null);
  }, [key]);
  const land = useEffectEvent((heading: HTMLHeadingElement | null) => {
    title.current = heading;
    if (heading === null || arriving !== key) return;
    heading.focus({ preventScroll: true });
    setArriving(null);
  });
  // The title may come with the page, or only once what it names was read.
  useEffect(() => {
    if (arriving === key && title.current !== null) land(title.current);
  }, [arriving, key]);
  const titleRef = useRef((heading: HTMLHeadingElement | null) => {
    title.current = heading;
    if (heading !== null) queueMicrotask(() => setHeadings((count) => count + 1));
  });
  const [headings, setHeadings] = useState(0);
  // biome-ignore lint/correctness/useExhaustiveDependencies: a heading that appeared is what asks again.
  useEffect(() => {
    if (title.current !== null) land(title.current);
  }, [headings]);

  // A dialog or a drawer that closes on a row that has gone (its plugin was installed or removed)
  // has nothing to hand the keyboard back to: it goes to the drawer still open, else to the page's
  // title, rather than to the page's body.
  const over = `${route.kind === 'list' ? '' : pluginsRouteKey(route)} ${dialog === null ? '' : 'dialog'}`;
  const wasOver = useRef(over);
  useEffect(() => {
    if (wasOver.current === over) return;
    wasOver.current = over;
    const lost = document.activeElement === null || document.activeElement === document.body;
    if (!lost || dialog !== null) return;
    const drawer = document.querySelector<HTMLElement>('.detail-drawer[open] .detail-drawer-title');
    (drawer ?? title.current)?.focus({ preventScroll: true });
  }, [over, dialog]);

  // Under a dialog the drawer stays what it was: a plugin just installed becomes the installed one's
  // drawer once the dialog closes, never over it.
  const facts: DrawerFacts = {
    route,
    view,
    available: available.state?.answer ?? null,
    connections,
    changes,
  };
  const drawn = dialog === null ? facts : dialog.over;
  const openDialog = (mode: PluginDialogMode) => setDialog({ mode, over: facts });

  function removed(name: string, stillOpen: boolean) {
    setNotice(removedNotice(name));
    // A drawer closed meanwhile leaves the person where they went.
    if (stillOpen) replaceHash(hashUnder(route));
    void reload();
  }

  return (
    <div ref={page} className="connections mcp-page plugins-page">
      {route.kind === 'marketplace' ? (
        <MarketplacePage
          key={key}
          workspace={workspace}
          marketplaceId={route.marketplaceId}
          available={listed}
          gitHub={gitHub}
          titleRef={titleRef.current}
          notice={notice}
          onDismiss={() => setNotice(null)}
          onInstall={openDialog}
          onChanged={() => void reload()}
          onRemoved={(name, stillOpen) => {
            setNotice(removedNotice(name));
            if (stillOpen) openHash(hashUnder({ kind: 'list' }));
            void reload();
          }}
        />
      ) : (
        <Overview
          workspace={workspace}
          plugins={plugins}
          available={available}
          connections={connections}
          notice={notice}
          titleRef={titleRef.current}
          onDismiss={() => {
            setNotice(null);
            title.current?.focus();
          }}
          onInstall={openDialog}
          onChanged={reload}
        />
      )}
      <PluginDrawer
        key={pluginsRouteKey(drawn.route)}
        facts={drawn}
        workspace={workspace}
        personId={me.user.id}
        gitHub={gitHub}
        onReadAvailable={() => available.reload()}
        onDialog={openDialog}
        onClose={() => replaceHash(hashUnder(route))}
        onRemoved={removed}
      />
      {dialog !== null && (
        <PluginDialog
          key={pluginDialogKey(dialog.mode)}
          workspace={workspace}
          mode={dialog.mode}
          gitHub={gitHub}
          onChanged={() => void reload()}
          onClose={() => setDialog(null)}
        />
      )}
    </div>
  );
}

function Overview({
  workspace,
  plugins,
  available,
  connections,
  notice,
  titleRef,
  onDismiss,
  onInstall,
  onChanged,
}: {
  workspace: { id: string; name: string };
  plugins: ReturnType<typeof usePlugins>;
  available: ReturnType<typeof useAvailablePlugins>;
  connections: readonly McpConnection[] | null;
  notice: string | null;
  titleRef: Ref<HTMLHeadingElement>;
  onDismiss: () => void;
  onInstall: (mode: PluginDialogMode) => void;
  onChanged: () => Promise<void>;
}) {
  const [query, setQuery] = useState('');
  const [adding, setAdding] = useState(false);
  const presses = useSyncPresses();
  const { state, reload } = plugins;
  const view = state?.answer.kind === 'loaded' ? state.answer.plugins : null;
  const listed = available.state?.answer.kind === 'loaded' ? available.state.answer.plugins : null;
  // While a marketplace syncs, the page reads where it is again now and then, quietly.
  const syncing = view?.marketplaces.some(({ syncState }) => syncState === 'syncing') === true;
  // biome-ignore lint/correctness/useExhaustiveDependencies: each new answer arms the next read.
  useEffect(() => {
    if (!syncing) return;
    const timer = setTimeout(() => void reload(true), SYNC_READ_MS);
    return () => clearTimeout(timer);
  }, [syncing, state, reload]);

  const installed = view === null ? [] : searchInstalled(view.plugins, listed ?? [], query);
  const kept = listed === null ? null : searchListed(notInstalled(listed), query);
  const started = view !== null && (view.marketplaces.length > 0 || view.plugins.length > 0);

  /** What a marketplace just added lists joins the plugins below. */
  function added() {
    setAdding(false);
    void onChanged();
  }

  return (
    <>
      <CustomizeHeader
        title={PLUGINS_TITLE}
        titleRef={titleRef}
        line={pluginsIntro(workspace.name)}
      >
        {started && (
          <>
            <SearchBox
              label={SEARCH_PLUGINS}
              value={query}
              onChange={setQuery}
              found={kept === null ? null : foundWords(query, installed.length, kept.length)}
            />
            {view.canManage && (
              <button
                type="button"
                className="item-button plugins-add"
                aria-haspopup="dialog"
                onClick={() => setAdding(true)}
              >
                <Plus size={14} aria-hidden="true" />
                {ADD_MARKETPLACE}
              </button>
            )}
          </>
        )}
      </CustomizeHeader>
      {notice !== null && <Notice good message={notice} onDismiss={onDismiss} />}
      {state === null ? (
        <ItemsLoading label={LOADING_PLUGINS} rows={8} />
      ) : state.answer.kind !== 'loaded' || view === null ? (
        <ReadFailed
          message={
            state.answer.kind === 'loaded' ? '' : messageForPluginFailure(state.answer, 'connected')
          }
          onRetry={() => reload()}
        />
      ) : !started ? (
        <Start
          workspace={workspace}
          view={view}
          onAdd={() => setAdding(true)}
          onAdded={added}
          onStale={onChanged}
        />
      ) : (
        <>
          {state.stale && <StaleNote onRetry={onChanged} />}
          <Lists
            view={view}
            query={query}
            installed={installed}
            kept={kept}
            connections={connections}
            available={available}
            marketplaces={
              <Marketplaces
                workspace={workspace}
                view={view}
                presses={presses}
                onAdded={added}
                onChanged={onChanged}
              />
            }
            sync={({ marketplace, silent }) => (
              <ChosenSync
                key={marketplace.marketplaceId}
                workspace={workspace}
                marketplace={marketplace}
                presses={presses}
                gitHub={view.gitHub}
                canManage={view.canManage}
                silent={silent}
                onChanged={onChanged}
              />
            )}
            onClear={() => setQuery('')}
            onInstall={onInstall}
          />
        </>
      )}
      {adding && (
        <AddMarketplaceDialog
          workspace={workspace}
          gitHub={view?.gitHub ?? 'connected'}
          onAdded={added}
          onClose={() => setAdding(false)}
        />
      )}
    </>
  );
}

/** Draws a marketplace's sync beside the plugins it is chosen for; `silent` while a row says it too. */
type DrawSync = (chosen: { marketplace: MarketplaceView; silent: boolean }) => ReactNode;

/**
 * The installed plugins, the marketplaces, then every plugin there is to install. A search keeps of
 * the two lists of plugins what it matches, and leaves the marketplaces out.
 */
function Lists({
  view,
  query,
  installed,
  kept,
  connections,
  available,
  marketplaces,
  sync,
  onClear,
  onInstall,
}: {
  view: PluginsView;
  query: string;
  installed: PluginsView['plugins'];
  /** The plugins there are to install that the search keeps; null until they were read. */
  kept: readonly AvailablePlugin[] | null;
  connections: readonly McpConnection[] | null;
  available: ReturnType<typeof useAvailablePlugins>;
  marketplaces: ReactNode;
  sync: DrawSync;
  onClear: () => void;
  onInstall: (mode: PluginDialogMode) => void;
}) {
  const searching = query.trim() !== '';
  const answer = available.state?.answer ?? null;
  if (searching && kept !== null && installed.length + kept.length === 0) {
    return <NothingFound words={noPluginMatches(query)} clear={CLEAR_SEARCH} onClear={onClear} />;
  }
  return (
    <>
      {(!searching || installed.length > 0) && (
        <ItemGroup
          title={INSTALLED_TITLE}
          count={installed.length === 0 ? undefined : installed.length}
        >
          {installed.length === 0 ? (
            <p className="plugins-quiet">{view.canManage ? NO_PLUGINS_MANAGE : NO_PLUGINS_ASK}</p>
          ) : (
            <ItemGrid>
              {installed.map((plugin) => (
                <InstalledRow
                  key={plugin.installId}
                  plugin={plugin}
                  brand={brandOfInstalled(plugin, view)}
                  servers={
                    view.canManage
                      ? serversToConnect(plugin.installId, view.components.mcpServers, connections)
                      : []
                  }
                  query={query}
                />
              ))}
            </ItemGrid>
          )}
        </ItemGroup>
      )}
      {!searching && marketplaces}
      {answer === null ? (
        <ItemGroup title={AVAILABLE_TITLE}>
          <ItemsLoading label={LOADING_AVAILABLE} rows={8} />
        </ItemGroup>
      ) : answer.kind !== 'loaded' || kept === null ? (
        <ItemGroup title={AVAILABLE_TITLE}>
          <div className="plugins-unread">
            <p className="plugins-quiet">{AVAILABLE_UNREAD}</p>
            <ReadAgain onRetry={() => available.reload()} />
          </div>
        </ItemGroup>
      ) : (
        (!searching || kept.length > 0) && (
          <Available
            view={view}
            query={query}
            kept={kept}
            none={answer.plugins.length === 0 ? NO_PLUGINS_LISTED : NOTHING_LEFT}
            sync={sync}
            onInstall={onInstall}
          />
        )
      )}
    </>
  );
}

function Available({
  view,
  query,
  kept,
  none,
  sync,
  onInstall,
}: {
  view: PluginsView;
  query: string;
  kept: readonly AvailablePlugin[];
  /** Said when there is none. */
  none: string;
  sync: DrawSync;
  onInstall: (mode: PluginDialogMode) => void;
}) {
  const [from, setFrom] = useState<string | null>(null);
  // All of them was asked for of one search and one marketplace: another starts short again.
  const [allOf, setAllOf] = useState<string | null>(null);
  const filters = marketplaceFilters(view.marketplaces, kept);
  const chosen = filters.some((filter) => filter.marketplaceId === from) ? from : null;
  const rows = chosen === null ? kept : kept.filter((each) => each.marketplaceId === chosen);
  const asked = `${chosen ?? ''} ${query}`;
  const shown = allOf === asked ? rows : rows.slice(0, ENTRIES_SHOWN);
  const marketplaces = new Map(view.marketplaces.map((each) => [each.marketplaceId, each]));
  const titles = new Set<string>();
  const twice = new Set<string>();
  for (const { title } of kept) (titles.has(title) ? twice : titles).add(title);
  const only = chosen === null ? undefined : marketplaces.get(chosen);
  return (
    <ItemGroup
      title={AVAILABLE_TITLE}
      count={rows.length === 0 ? undefined : rows.length}
      aside={
        filters.length > 0 && (
          <fieldset className="plugins-filters">
            <legend className="sr-only">{FILTER_LABEL}</legend>
            {[{ marketplaceId: null, title: ALL_MARKETPLACES }, ...filters].map(
              ({ marketplaceId, title }) => (
                <button
                  key={marketplaceId ?? ''}
                  type="button"
                  className="plugins-filter"
                  aria-pressed={chosen === marketplaceId}
                  onClick={() => setFrom(marketplaceId)}
                >
                  {title}
                </button>
              ),
            )}
          </fieldset>
        )
      }
    >
      {only !== undefined && sync({ marketplace: only, silent: query.trim() === '' })}
      {rows.length === 0 ? (
        <p className="plugins-quiet">{none}</p>
      ) : (
        <ItemGrid>
          {shown.map((plugin) => {
            const marketplace = marketplaces.get(plugin.marketplaceId) ?? null;
            const { marketplaceId, name, title } = plugin;
            const may =
              view.canManage &&
              marketplace !== null &&
              mayPreview({ canManage: view.canManage, visibility: marketplace.visibility });
            return (
              <ListedRow
                key={`${marketplaceId} ${name}`}
                plugin={plugin}
                brand={brandOfListed(plugin, marketplace)}
                from={
                  twice.has(title) && marketplace !== null
                    ? oneLine(marketplace.title, 40)
                    : undefined
                }
                query={query}
                href={hashOfAvailable(marketplaceId, name)}
                onInstall={
                  may ? () => onInstall({ kind: 'install', marketplaceId, name, title }) : undefined
                }
              />
            );
          })}
        </ItemGrid>
      )}
      {shown.length < rows.length && (
        <button type="button" className="item-button plugins-more" onClick={() => setAllOf(asked)}>
          {showAllPluginsWords(rows.length)}
        </button>
      )}
    </ItemGroup>
  );
}

/** The marketplaces added, each with its sync, then those Consola suggests. */
function Marketplaces({
  workspace,
  view,
  presses,
  onAdded,
  onChanged,
}: {
  workspace: { id: string };
  view: PluginsView;
  presses: SyncPresses;
  onAdded: () => void;
  onChanged: () => Promise<void>;
}) {
  const suggestions = view.canManage ? suggestionsLeft(view) : [];
  if (view.marketplaces.length + suggestions.length === 0) return null;
  return (
    <ItemGroup title={MARKETPLACES_TITLE}>
      <ItemGrid columns={1} dense>
        {view.marketplaces.map((marketplace) => (
          <MarketplaceRow
            key={marketplace.marketplaceId}
            workspace={workspace}
            marketplace={marketplace}
            presses={presses}
            gitHub={view.gitHub}
            canManage={view.canManage}
            onChanged={onChanged}
          />
        ))}
        {suggestions.map((suggestion) => (
          <SuggestionRow
            key={suggestion.repository}
            workspace={workspace}
            suggestion={suggestion}
            gitHub={view.gitHub}
            onAdded={onAdded}
            onStale={onChanged}
          />
        ))}
      </ItemGrid>
    </ItemGroup>
  );
}

type MarketplaceProps = {
  workspace: { id: string };
  marketplace: MarketplaceView;
  presses: SyncPresses;
  gitHub: GitHubStanding;
  canManage: boolean;
  onChanged: () => Promise<void>;
};

/** The sync of the one marketplace whose plugins are shown, over them. */
function ChosenSync({
  workspace,
  marketplace,
  presses,
  gitHub,
  canManage,
  silent,
  onChanged,
}: MarketplaceProps & { silent: boolean }) {
  const onSynced = () => void onChanged();
  const sync = useMarketplaceSync({ workspace, marketplace, presses, onSynced });
  return (
    <div className="plugins-chosen">
      <SyncWords marketplace={marketplace} sync={sync} />
      {canManage && <SyncButton marketplace={marketplace} sync={sync} silent={silent} />}
      <SyncSaid sync={sync} gitHub={gitHub} silent={silent} />
    </div>
  );
}

function MarketplaceRow({
  workspace,
  marketplace,
  presses,
  gitHub,
  canManage,
  onChanged,
}: MarketplaceProps) {
  const onSynced = () => void onChanged();
  const sync = useMarketplaceSync({ workspace, marketplace, presses, onSynced });
  return (
    <ItemRow
      tile={
        <BrandTile brand={brandOfMarketplace(marketplace)} name={marketplace.title} size={24} />
      }
      name={oneLine(marketplace.title)}
      href={hashOfMarketplace(marketplace.marketplaceId)}
      beside={
        <span className="plugins-model plugins-repository">
          {marketplace.visibility === 'private' && `${VISIBILITY_WORDS.private} · `}
          {oneLine(marketplace.repository)}
        </span>
      }
      state={
        <>
          <span className="plugins-sync-line">
            {/* One read in part says how many there are itself. */}
            {marketplace.readCount >= marketplace.pluginCount && (
              <>
                {plural(marketplace.pluginCount, 'plugin')}
                {' · '}
              </>
            )}
            <SyncWords marketplace={marketplace} sync={sync} />
          </span>
          <SyncSaid sync={sync} gitHub={gitHub} />
        </>
      }
      aside={canManage ? <SyncButton marketplace={marketplace} sync={sync} /> : undefined}
      asideStays
    />
  );
}

/** Adds one of the marketplaces Consola suggests. */
function useAddSuggested({
  workspace,
  suggestion,
  onAdded,
  onStale,
}: {
  workspace: { id: string };
  suggestion: SuggestedMarketplace | null;
  onAdded: () => void;
  onStale: () => Promise<void>;
}) {
  const [pending, setPending] = useState(false);
  const [failure, setFailure] = useState<PluginFailure | null>(null);
  const limited = useLimited(failure);

  async function add() {
    if (pending || limited || suggestion === null) return;
    setPending(true);
    setFailure(null);
    const { repository } = suggestion;
    const answer = await pluginsService.addMarketplace(workspace, { repository, ref: '' });
    setPending(false);
    if (answer.kind === 'added') {
      onAdded();
      return;
    }
    setFailure(answer);
    if (answer.kind === 'marketplace-exists') await onStale();
  }

  return { pending, limited, failure, add };
}

function SuggestionRow({
  workspace,
  suggestion,
  gitHub,
  onAdded,
  onStale,
}: {
  workspace: { id: string };
  suggestion: SuggestedMarketplace;
  gitHub: GitHubStanding;
  onAdded: () => void;
  onStale: () => Promise<void>;
}) {
  const { pending, limited, failure, add } = useAddSuggested({
    workspace,
    suggestion,
    onAdded,
    onStale,
  });
  return (
    <ItemRow
      tile={<BrandTile brand={brandOfMarketplace(suggestion)} name={suggestion.title} size={24} />}
      name={oneLine(suggestion.title)}
      beside={
        <span className="plugins-model plugins-repository">{oneLine(suggestion.repository)}</span>
      }
      state={
        <>
          <span className="plugins-sync-line">{describe(suggestion.description)}</span>
          {failure !== null && (
            <p className="sync-said" data-failed="" role="alert">
              <FailureWords failure={failure} gitHub={gitHub} />
            </p>
          )}
        </>
      }
      aside={
        <button
          type="button"
          className="item-button"
          aria-disabled={pending || limited}
          aria-label={addWords(suggestion.title)}
          title={limited ? UNTIL_LIMIT_RESETS : undefined}
          onClick={() => void add()}
        >
          {pending && <LoaderCircle className="connections-spin" size={14} aria-hidden="true" />}
          {pending ? ADDING : ADD}
        </button>
      }
      asideStays
    />
  );
}

/** Before any marketplace is added: what to do first, with Consola's own offered. */
function Start({
  workspace,
  view,
  onAdd,
  onAdded,
  onStale,
}: {
  workspace: { id: string };
  view: PluginsView;
  onAdd: () => void;
  onAdded: () => void;
  onStale: () => Promise<void>;
}) {
  const own = view.suggested.find((each) => brandOfMarketplace(each)?.id === 'consola');
  const others = suggestionsLeft(view).filter(
    (each) => own === undefined || !sameRepository(each.repository, own.repository),
  );
  const { pending, limited, failure, add } = useAddSuggested({
    workspace,
    suggestion: own ?? null,
    onAdded,
    onStale,
  });
  return (
    <>
      <div className="plugins-start">
        <BrandTile
          brand={own === undefined ? null : brandOfMarketplace(own)}
          name={own?.title ?? PLUGINS_TITLE}
          size={44}
        />
        <h2 className="plugins-start-title">{START_TITLE}</h2>
        <p>{view.canManage ? START_MANAGE : START_ASK}</p>
        {view.canManage && (
          <div className="plugins-start-actions">
            {own !== undefined && (
              <button
                type="button"
                className="item-button primary"
                aria-disabled={pending || limited}
                title={limited ? UNTIL_LIMIT_RESETS : undefined}
                onClick={() => void add()}
              >
                {pending && (
                  <LoaderCircle className="connections-spin" size={14} aria-hidden="true" />
                )}
                {pending ? ADDING : START_ADD}
              </button>
            )}
            <button type="button" className="item-button" aria-haspopup="dialog" onClick={onAdd}>
              {own === undefined ? ADD_MARKETPLACE : START_OTHER}
            </button>
          </div>
        )}
        {failure !== null && (
          <p className="plugins-unseen" role="alert">
            <TriangleAlert size={14} aria-hidden="true" />
            <span>
              <FailureWords failure={failure} gitHub={view.gitHub} />
            </span>
          </p>
        )}
      </div>
      {view.canManage && others.length > 0 && (
        <ItemGroup title={MARKETPLACES_TITLE}>
          <ItemGrid columns={1} dense>
            {others.map((suggestion) => (
              <SuggestionRow
                key={suggestion.repository}
                workspace={workspace}
                suggestion={suggestion}
                gitHub={view.gitHub}
                onAdded={onAdded}
                onStale={onStale}
              />
            ))}
          </ItemGrid>
        </ItemGroup>
      )}
    </>
  );
}
