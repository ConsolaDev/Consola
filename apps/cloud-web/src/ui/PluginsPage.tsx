import { LoaderCircle, Plus, TriangleAlert } from 'lucide-react';
import { useEffect, useEffectEvent, useRef, useState, useSyncExternalStore } from 'react';
import type { ReactNode, Ref } from 'react';
import type { McpConnection } from '../domain/mcpConnections';
import {
  ADD_FROM_GITHUB,
  ALL_SOURCES,
  AVAILABLE_TITLE,
  AVAILABLE_UNREAD,
  CLEAR_SEARCH,
  connectedSourceNotice,
  FILTER_LABEL,
  FIRST_LIST,
  INSTALLED_TITLE,
  isFirstSync,
  listProblems,
  listsUpdatedTitle,
  listsUpdatedWords,
  LOADING_AVAILABLE,
  LOADING_PLUGINS,
  messageForPluginFailure,
  NO_PLUGINS_ASK,
  NO_PLUGINS_LISTED,
  NO_PLUGINS_MANAGE,
  noPluginMatches,
  NOTHING_LEFT,
  partWords,
  PLUGINS_TITLE,
  pluginsIntro,
  removedNotice,
  SEARCH_PLUGINS,
  showAllPluginsWords,
  sourceProblems,
  syncFailed,
  SYNCING,
  syncWords,
  UP_TO_DATE,
} from '../domain/pluginMessages';
import { ENTRIES_SHOWN, mayPreview, oneLine } from '../domain/plugins';
import type {
  AvailablePlugin,
  GitHubStanding,
  PluginSource,
  PluginSourceDetail,
  PluginsView,
} from '../domain/plugins';
import {
  brandOfInstalled,
  brandOfListed,
  foundWords,
  notInstalled,
  oldestSync,
  searchInstalled,
  searchListed,
  serversToConnect,
  sourceFilters,
  sourceName,
  sourcesShown,
} from '../domain/pluginsBrowse';
import {
  hashOfAvailable,
  hashOfLinked,
  hashUnder,
  PLUGINS_HASH_LIST,
  pluginsPageKey,
  pluginsRouteKey,
  pluginsRouteOfHash,
} from '../domain/pluginsRoute';
import type { PluginsRoute } from '../domain/pluginsRoute';
import { currentHash, onHashChange, openHash, replaceHash } from '../services/address';
import { AddFromGitHubDialog } from './AddFromGitHubDialog';
import { Notice, ReadFailed } from './ConnectionParts';
import { CustomizeHeader, SearchBox } from './CustomizeHeader';
import { ItemGrid, ItemGroup, ItemsLoading, NothingFound } from './ItemRow';
import { LinkedPluginsPage } from './LinkedPluginsPage';
import { PluginDialog, pluginDialogKey } from './PluginDialog';
import type { PluginDialogMode } from './PluginDialog';
import { PluginDrawer } from './PluginDrawer';
import type { DrawerFacts, ListedAnswer } from './PluginDrawer';
import { Problems, ReadAgain, StaleNote } from './PluginParts';
import { InstalledRow, ListedRow } from './PluginRows';
import { PrivateSources } from './PrivateSources';
import type { SectionProps } from './sections';
import {
  isPart,
  isSynced,
  SyncButton,
  SyncSaid,
  SyncWords,
  useSourceSync,
  useSyncAll,
  useSyncPresses,
} from './SourceSync';
import type { SyncPresses } from './SourceSync';
import { useAvailablePlugins, useConnectionsHeld, useLinkedSource, usePlugins } from './usePlugins';
import type { AvailableAnswer, LinkedAnswer } from './usePlugins';
import { useNow } from './usePoll';

/** How long the list waits to read itself again while a source syncs. */
const SYNC_READ_MS = 4000;

const THE_LIST: PluginsRoute = { kind: 'list', sourceId: null };

/** Where the section is, which stays where it was while Settings is open over it. */
function usePluginsRoute(): PluginsRoute {
  const hash = useSyncExternalStore(onHashChange, currentHash);
  const last = useRef<PluginsRoute>(THE_LIST);
  const route = pluginsRouteOfHash(hash);
  if (route !== null && pluginsRouteKey(route) !== pluginsRouteKey(last.current)) {
    last.current = route;
  }
  return last.current;
}

/** The dialog open, and what the drawer under it is drawn from until it closes. */
type OpenDialog = { mode: PluginDialogMode; over: DrawerFacts };

/**
 * Customize › Plugins (CON-268): the installed plugins and every plugin there is to install
 * (`#/plugins`), or what a GitHub link leads to (`#/plugins/from/<sourceId>`), with a plugin in a
 * drawer over either (`pluginsRouteOfHash`). What both show is read once, here.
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
  const linked = useLinkedSource(workspace.id, route.kind === 'from' ? route.sourceId : null);
  // Which source's plugins Available shows, kept while a drawer or a link's page is open.
  const [chosen, setChosen] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const presses = useSyncPresses();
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
    await Promise.all([
      plugins.reload(true),
      available.reload(true),
      ...(route.kind === 'from' ? [linked.reload(true)] : []),
    ]);
  }

  // An address that names a source chooses its plugins, in place; a link's are on a page of its own,
  // and so is one of its plugins.
  const namedSource = route.kind === 'available' || route.kind === 'list' ? route.sourceId : null;
  const isLink = view?.sources.some(
    ({ sourceId, kind }) => sourceId === namedSource && kind === 'link',
  );
  useEffect(() => {
    if (namedSource === null || isLink === undefined) return;
    if (isLink) {
      replaceHash(hashOfLinked(namedSource, route.kind === 'available' ? route.name : null));
    } else if (route.kind === 'list') {
      setChosen(namedSource);
      replaceHash(PLUGINS_HASH_LIST);
    }
  }, [route, namedSource, isLink]);

  // A sync that read more of a source changed what there is to install, which is read again only
  // then: the list is long, and the page looks at the syncs every few seconds.
  const synced = view?.sources
    .map(({ sourceId, readCount, syncState, syncedAt }) =>
      [sourceId, readCount, syncState, syncedAt].join(' '),
    )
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

  /** What a link leads to: one plugin opens, and several are shown to pick from. */
  function found({ source, plugins: those }: PluginSourceDetail, stillOpen: boolean) {
    void reload();
    // Closed meanwhile: the person stays where they are, and a private source joins the lists.
    if (!stillOpen) return;
    setAdding(false);
    const { kind, sourceId } = source;
    const [only, ...others] = those;
    const one = others.length === 0 ? only : undefined;
    if (kind === 'link') {
      openHash(hashOfLinked(sourceId, one?.name ?? null));
      return;
    }
    setChosen(sourceId);
    if (kind === 'private') setNotice(connectedSourceNotice(source.repository));
    openHash(
      kind === 'list' && one !== undefined
        ? hashOfAvailable(sourceId, one.name)
        : PLUGINS_HASH_LIST,
    );
  }

  // Under a dialog the drawer stays what it was: a plugin just installed becomes the installed one's
  // drawer once the dialog closes, never over it.
  const facts: DrawerFacts = {
    route,
    view,
    listed: listedAnswer(
      route,
      view,
      available.state?.answer ?? null,
      linked.state?.answer ?? null,
    ),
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
      {route.kind === 'from' ? (
        <LinkedPluginsPage
          key={key}
          linked={linked}
          gitHub={gitHub}
          titleRef={titleRef.current}
          notice={notice}
          onDismiss={() => setNotice(null)}
          onInstall={openDialog}
          onPaste={view?.canManage === true ? () => setAdding(true) : undefined}
        />
      ) : (
        <Overview
          workspace={workspace}
          plugins={plugins}
          available={available}
          connections={connections}
          presses={presses}
          chosen={chosen}
          notice={notice}
          titleRef={titleRef.current}
          onChoose={setChosen}
          onAdd={() => setAdding(true)}
          onDismiss={() => {
            setNotice(null);
            title.current?.focus();
          }}
          onInstall={openDialog}
          onChanged={reload}
          onRemovedSource={(repository) => {
            setNotice(removedNotice(repository));
            title.current?.focus({ preventScroll: true });
            void reload();
          }}
        />
      )}
      <PluginDrawer
        key={pluginsRouteKey(drawn.route)}
        facts={drawn}
        workspace={workspace}
        presses={presses}
        personId={me.user.id}
        gitHub={gitHub}
        onReadListed={() => (route.kind === 'from' ? linked.reload() : available.reload())}
        onDialog={openDialog}
        onClose={() => replaceHash(hashUnder(route))}
        onChanged={() => void reload()}
        onRemoved={removed}
      />
      {adding && (
        <AddFromGitHubDialog
          workspace={workspace}
          gitHub={gitHub}
          onFound={found}
          onClose={() => setAdding(false)}
        />
      )}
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

/** The plugins a drawer may be of: a link's over its page, and every listed one over Plugins. */
function listedAnswer(
  route: PluginsRoute,
  view: PluginsView | null,
  available: AvailableAnswer | null,
  linked: LinkedAnswer | null,
): ListedAnswer {
  if (route.kind === 'from') {
    return linked?.kind === 'loaded'
      ? { kind: 'loaded', plugins: linked.detail.plugins, sources: [linked.detail.source] }
      : linked;
  }
  if (view === null || available === null) return null;
  return available.kind === 'loaded'
    ? { kind: 'loaded', plugins: available.plugins, sources: view.sources }
    : available;
}

function Overview({
  workspace,
  plugins,
  available,
  connections,
  presses,
  chosen,
  notice,
  titleRef,
  onChoose,
  onAdd,
  onDismiss,
  onInstall,
  onChanged,
  onRemovedSource,
}: {
  workspace: { id: string; name: string };
  plugins: ReturnType<typeof usePlugins>;
  available: ReturnType<typeof useAvailablePlugins>;
  connections: readonly McpConnection[] | null;
  presses: SyncPresses;
  chosen: string | null;
  notice: string | null;
  titleRef: Ref<HTMLHeadingElement>;
  onChoose: (sourceId: string | null) => void;
  onAdd: () => void;
  onDismiss: () => void;
  onInstall: (mode: PluginDialogMode) => void;
  onChanged: () => Promise<void>;
  onRemovedSource: (repository: string) => void;
}) {
  const [query, setQuery] = useState('');
  const { state, reload } = plugins;
  const view = state?.answer.kind === 'loaded' ? state.answer.plugins : null;
  const listed = available.state?.answer.kind === 'loaded' ? available.state.answer.plugins : null;
  // While a source syncs, the page reads where it is again now and then, quietly.
  const syncing = view?.sources.some(({ syncState }) => syncState === 'syncing') === true;
  // biome-ignore lint/correctness/useExhaustiveDependencies: each new answer arms the next read.
  useEffect(() => {
    if (!syncing) return;
    const timer = setTimeout(() => void reload(true), SYNC_READ_MS);
    return () => clearTimeout(timer);
  }, [syncing, state, reload]);

  const installed = view === null ? [] : searchInstalled(view.plugins, listed ?? [], query);
  const kept = listed === null ? null : searchListed(notInstalled(listed), query);

  return (
    <>
      <CustomizeHeader
        title={PLUGINS_TITLE}
        titleRef={titleRef}
        line={pluginsIntro(workspace.name)}
      >
        {view !== null && (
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
                onClick={onAdd}
              >
                <Plus size={14} aria-hidden="true" />
                {ADD_FROM_GITHUB}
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
            chosen={chosen}
            syncs={(sources) => (
              <ListSyncs
                workspace={workspace}
                view={view}
                sources={sources}
                presses={presses}
                onChanged={onChanged}
              />
            )}
            onChoose={onChoose}
            onClear={() => setQuery('')}
            onInstall={onInstall}
          />
          {query.trim() === '' && (
            <PrivateSources
              workspace={workspace}
              view={view}
              presses={presses}
              onChanged={onChanged}
              onRemoved={onRemovedSource}
            />
          )}
        </>
      )}
    </>
  );
}

/** Draws how the sources shown stand with GitHub, over their plugins. */
type DrawSyncs = (sources: readonly PluginSource[]) => ReactNode;

/** The installed plugins, then every plugin there is to install: of both, what a search keeps. */
function Lists({
  view,
  query,
  installed,
  kept,
  connections,
  available,
  chosen,
  syncs,
  onChoose,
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
  chosen: string | null;
  syncs: DrawSyncs;
  onChoose: (sourceId: string | null) => void;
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
            isEmpty={answer.plugins.length === 0}
            chosen={chosen}
            syncs={syncs}
            onChoose={onChoose}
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
  isEmpty,
  chosen: asked,
  syncs,
  onChoose,
  onInstall,
}: {
  view: PluginsView;
  query: string;
  kept: readonly AvailablePlugin[];
  /** No plugin is listed at all. */
  isEmpty: boolean;
  chosen: string | null;
  syncs: DrawSyncs;
  onChoose: (sourceId: string | null) => void;
  onInstall: (mode: PluginDialogMode) => void;
}) {
  // All of them was asked for of one search and one source: another starts short again.
  const [allOf, setAllOf] = useState<string | null>(null);
  const filters = sourceFilters(view.sources, kept);
  const chosen = filters.some(({ sourceId }) => sourceId === asked) ? asked : null;
  const rows = chosen === null ? kept : kept.filter((each) => each.sourceId === chosen);
  const of = `${chosen ?? ''} ${query}`;
  const shown = allOf === of ? rows : rows.slice(0, ENTRIES_SHOWN);
  const sources = new Map(view.sources.map((each) => [each.sourceId, each]));
  const titles = new Set<string>();
  const twice = new Set<string>();
  for (const { title } of kept) (titles.has(title) ? twice : titles).add(title);
  const syncsOf = sourcesShown(view.sources, chosen);
  return (
    <ItemGroup
      title={AVAILABLE_TITLE}
      count={rows.length === 0 ? undefined : rows.length}
      aside={
        filters.length > 0 && (
          <fieldset className="plugins-filters">
            <legend className="sr-only">{FILTER_LABEL}</legend>
            {[{ sourceId: null, title: ALL_SOURCES }, ...filters].map(({ sourceId, title }) => (
              <button
                key={sourceId ?? ''}
                type="button"
                className="plugins-filter"
                aria-pressed={chosen === sourceId}
                onClick={() => onChoose(sourceId)}
              >
                {title}
              </button>
            ))}
          </fieldset>
        )
      }
    >
      {syncs(syncsOf)}
      {rows.length > 0 ? (
        <ItemGrid>
          {shown.map((plugin) => {
            const { sourceId, name, title } = plugin;
            const source = sources.get(sourceId) ?? null;
            const may = source !== null && view.canManage && mayPreview(source, view.canManage);
            const bySync = source?.kind === 'private';
            return (
              <ListedRow
                key={`${sourceId} ${name}`}
                plugin={plugin}
                source={source}
                brand={brandOfListed(plugin, source)}
                from={twice.has(title) && source !== null ? sourceName(source, 40) : undefined}
                query={query}
                href={hashOfAvailable(sourceId, name)}
                onInstall={
                  may
                    ? () => onInstall({ kind: 'install', sourceId, name, title, bySync })
                    : undefined
                }
              />
            );
          })}
        </ItemGrid>
      ) : syncsOf.some(isFirstSync) ? (
        <ItemsLoading rows={8} />
      ) : (
        <p className="plugins-quiet">{isEmpty ? NO_PLUGINS_LISTED : NOTHING_LEFT}</p>
      )}
      {shown.length < rows.length && (
        <button type="button" className="item-button plugins-more" onClick={() => setAllOf(of)}>
          {showAllPluginsWords(rows.length)}
        </button>
      )}
    </ItemGroup>
  );
}

type SyncsProps = {
  workspace: { id: string };
  view: PluginsView;
  sources: readonly PluginSource[];
  presses: SyncPresses;
  onChanged: () => Promise<void>;
};

/** When the plugins shown were last read from GitHub: a source's own sync, or all the lists'. */
function ListSyncs({ sources, ...shared }: SyncsProps) {
  const [first, ...others] = sources;
  if (first === undefined) return null;
  return others.length === 0 ? (
    <ChosenSync key={first.sourceId} {...shared} source={first} />
  ) : (
    <ListsUpdated {...shared} sources={sources} />
  );
}

/** One source's sync, with Sync now; a private one's row tells a screen reader how it goes. */
function ChosenSync({
  workspace,
  view: { gitHub, canManage },
  source,
  presses,
  onChanged,
}: Omit<SyncsProps, 'sources'> & { source: PluginSource }) {
  const sync = useSourceSync({ workspace, source, presses, onSynced: () => void onChanged() });
  const silent = source.kind === 'private';
  return (
    <div className="plugins-chosen">
      <SyncWords source={source} sync={sync} />
      {canManage && <SyncButton source={source} sync={sync} silent={silent} />}
      <SyncSaid sync={sync} gitHub={gitHub} silent={silent} />
      {/* A private source's are on its row. */}
      {source.kind === 'list' && (
        <Problems title={sourceProblems(source.problems.length)} problems={source.problems} />
      )}
    </div>
  );
}

/**
 * When the lists were last read, all of them, and any that could not be, with Sync now for them and
 * the private sources whose plugins are shown too.
 */
function ListsUpdated({ workspace, view, sources, presses, onChanged }: SyncsProps) {
  const { gitHub, canManage } = view;
  const now = new Date(useNow(60_000));
  const synced = view.sources.filter(isSynced);
  const sync = useSyncAll({ workspace, sources: synced, presses, onSynced: onChanged });
  const read = sources.filter(({ syncedAt }) => syncedAt !== null);
  const oldest = oldestSync(read);
  const isFirst = sources.some(isFirstSync);
  const failing = sources.filter(
    (each) =>
      !isFirstSync(each) &&
      each.syncState !== 'syncing' &&
      !presses.of(each.sourceId).asking &&
      (syncFailed(each) || each.syncedAt === null),
  );
  return (
    <div className="plugins-chosen">
      {isFirst ? (
        <span className="sync-words" role="status">
          <LoaderCircle className="connections-spin" size={12} aria-hidden="true" />
          {FIRST_LIST}
        </span>
      ) : sync.current || sync.running ? (
        <span className="sync-words">{sync.running ? SYNCING : UP_TO_DATE}</span>
      ) : (
        oldest !== null && (
          <span className="sync-words" title={listsUpdatedTitle(oldest, now)}>
            {listsUpdatedWords(oldest, now)}
          </span>
        )
      )}
      {canManage && <SyncButton source={synced} sync={sync} />}
      <SyncSaid sync={sync} gitHub={gitHub} />
      {failing.map((source) => {
        const part = isPart(presses.of(source.sourceId), source);
        const failed = syncFailed(source) && !part;
        return (
          <p
            key={source.sourceId}
            className="plugins-failing sync-words"
            data-failed={failed || undefined}
          >
            {failed && <TriangleAlert size={13} aria-hidden="true" />}
            <span>
              {oneLine(source.title)}: {part ? partWords(source, now) : syncWords(source, now)}
            </span>
          </p>
        );
      })}
      {sources.map((source) => (
        <Problems key={source.sourceId} title={listProblems(source)} problems={source.problems} />
      ))}
    </div>
  );
}
