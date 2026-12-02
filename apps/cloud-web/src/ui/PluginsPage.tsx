import { ChevronRight, LoaderCircle, Plus, Puzzle, Store, TriangleAlert } from 'lucide-react';
import { useEffect, useEffectEvent, useId, useRef, useState, useSyncExternalStore } from 'react';
import type { Ref } from 'react';
import {
  ADD,
  ADD_MARKETPLACE,
  ADDING,
  addWords,
  HOW_AGENTS_USE_PLUGIN_SERVERS,
  INSTALLED_TITLE,
  LOADING_MARKETPLACES,
  LOADING_PLUGINS,
  marketplaceMeta,
  MARKETPLACES_TITLE,
  messageForPluginFailure,
  NO_MARKETPLACES_ASK,
  NO_MARKETPLACES_MANAGE,
  NO_PLUGINS_ASK,
  NO_PLUGINS_MANAGE,
  pluginMeta,
  PLUGINS_TITLE,
  pluginsIntro,
  problemsWords,
  removedNotice,
  SUGGESTED_TITLE,
  UNTIL_LIMIT_RESETS,
  UPDATE_AVAILABLE,
} from '../domain/pluginMessages';
import { describe, oneLine, sortPlugins, suggestionsLeft } from '../domain/plugins';
import type {
  GitHubStanding,
  MarketplaceView,
  PluginFailure,
  PluginSummary,
  PluginsView,
  SuggestedMarketplace,
} from '../domain/plugins';
import {
  hashOfMarketplace,
  hashOfPlugin,
  PLUGINS_HASH_LIST,
  pluginsRouteKey,
  pluginsRouteOfHash,
} from '../domain/pluginsRoute';
import type { PluginsRoute } from '../domain/pluginsRoute';
import { currentHash, onHashChange, openHash, replaceHash } from '../services/address';
import { pluginsService } from '../services/plugins';
import { AddMarketplaceDialog } from './AddMarketplaceDialog';
import { ConnectionsLoading, Notice, ReadFailed, rise } from './ConnectionParts';
import { MarketplacePage } from './MarketplacePage';
import { PluginPage } from './PluginPage';
import { FailureWords, PageHead, StaleNote, SyncLine, useLimited } from './PluginParts';
import type { SectionProps } from './sections';
import { usePlugins } from './usePlugins';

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

/**
 * Customize › Plugins (CON-268): the installed plugins and the marketplaces they come from
 * (`#/plugins`), an installed plugin (`#/plugins/<installId>`) or a marketplace
 * (`#/plugins/marketplaces/<id>`), whichever the address names. The workspace's plugins are read
 * once for all three. The keyboard goes to a page's title as it opens from another, and the page
 * starts at its top.
 */
export function PluginsPage({ me, workspace }: SectionProps) {
  const route = usePluginsRoute();
  const plugins = usePlugins(workspace.id);
  const [notice, setNotice] = useState<string | null>(null);
  const page = useRef<HTMLDivElement>(null);
  const title = useRef<HTMLHeadingElement>(null);
  const view = plugins.state?.answer.kind === 'loaded' ? plugins.state.answer.plugins : null;
  const gitHub: GitHubStanding = view?.gitHub ?? 'connected';
  const key = pluginsRouteKey(route);

  // A page opened from another takes the keyboard to its title, once it has one to take.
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

  function removed(name: string) {
    setNotice(removedNotice(name));
    replaceHash(PLUGINS_HASH_LIST);
    void plugins.reload(true);
  }

  return (
    <div ref={page} className="connections mcp-page plugins-page">
      {route.kind === 'list' ? (
        <Overview
          workspace={workspace}
          plugins={plugins}
          notice={notice}
          onDismiss={() => {
            setNotice(null);
            title.current?.focus();
          }}
          titleRef={titleRef.current}
        />
      ) : route.kind === 'plugin' ? (
        <PluginPage
          key={key}
          workspace={workspace}
          personId={me.user.id}
          installId={route.installId}
          gitHub={gitHub}
          titleRef={titleRef.current}
          onChanged={() => void plugins.reload(true)}
          onRemoved={removed}
        />
      ) : (
        <MarketplacePage
          key={key}
          workspace={workspace}
          marketplaceId={route.marketplaceId}
          gitHub={gitHub}
          titleRef={titleRef.current}
          onChanged={() => void plugins.reload(true)}
          onRemoved={removed}
        />
      )}
    </div>
  );
}

function Overview({
  workspace,
  plugins,
  notice,
  onDismiss,
  titleRef,
}: {
  workspace: { id: string; name: string };
  plugins: ReturnType<typeof usePlugins>;
  notice: string | null;
  onDismiss: () => void;
  titleRef: Ref<HTMLHeadingElement>;
}) {
  const { state, reload } = plugins;
  // While a marketplace syncs, the list reads itself again now and then, quietly.
  const syncing =
    state?.answer.kind === 'loaded' &&
    state.answer.plugins.marketplaces.some((marketplace) => marketplace.syncState === 'syncing');
  // biome-ignore lint/correctness/useExhaustiveDependencies: each new answer arms the next read.
  useEffect(() => {
    if (!syncing) return;
    const timer = setTimeout(() => void reload(true), SYNC_READ_MS);
    return () => clearTimeout(timer);
  }, [syncing, state, reload]);
  return (
    <>
      <PageHead title={PLUGINS_TITLE} intro={pluginsIntro(workspace.name)} titleRef={titleRef} />
      {notice !== null && <Notice good message={notice} onDismiss={onDismiss} />}
      {state === null ? (
        <>
          <ConnectionsLoading label={LOADING_PLUGINS} rows={2} />
          <ConnectionsLoading label={LOADING_MARKETPLACES} rows={1} />
        </>
      ) : state.answer.kind !== 'loaded' ? (
        <ReadFailed
          message={messageForPluginFailure(state.answer, 'connected')}
          onRetry={() => reload()}
        />
      ) : (
        <>
          {state.stale && <StaleNote onRetry={() => reload(true)} />}
          <Installed view={state.answer.plugins} />
          <Marketplaces
            workspace={workspace}
            view={state.answer.plugins}
            onChanged={() => reload(true)}
          />
        </>
      )}
    </>
  );
}

function Installed({ view }: { view: PluginsView }) {
  const id = useId();
  const servers = view.components.mcpServers.length > 0;
  return (
    <section className="connections-group" aria-labelledby={id}>
      <h2 id={id} className="connections-group-label">
        {INSTALLED_TITLE}
      </h2>
      <ul className="connections-list">
        {view.plugins.length === 0 ? (
          <li className="connections-service connections-note">
            <p className="connections-description strong">
              {view.canManage ? NO_PLUGINS_MANAGE : NO_PLUGINS_ASK}
            </p>
          </li>
        ) : (
          sortPlugins(view.plugins).map((plugin, index) => (
            <li key={plugin.installId} className="connections-rise" style={rise(index)}>
              <InstalledRow plugin={plugin} />
            </li>
          ))
        )}
      </ul>
      {servers && <p className="connections-hint mcp-note">{HOW_AGENTS_USE_PLUGIN_SERVERS}</p>}
    </section>
  );
}

function InstalledRow({ plugin }: { plugin: PluginSummary }) {
  const description = describe(plugin.description);
  return (
    <a className="connections-entry" href={hashOfPlugin(plugin.installId)}>
      <span className="connections-tile" aria-hidden="true">
        <Puzzle size={17} />
      </span>
      <div className="connections-text">
        <span className="plugins-row-name">
          <span className="connections-name">{oneLine(plugin.title)}</span>
          {plugin.updateAvailable !== null && (
            <span className="settings-chip plugins-update-chip">{UPDATE_AVAILABLE}</span>
          )}
        </span>
        {description !== '' && (
          <span className="connections-meta plugins-clamp">{description}</span>
        )}
        <span className="connections-meta">{pluginMeta(plugin)}</span>
        {plugin.problems > 0 && (
          <span className="connections-warning">
            <TriangleAlert size={14} aria-hidden="true" />
            {problemsWords(plugin.problems)}
          </span>
        )}
      </div>
      <span className="connections-entry-go">
        <ChevronRight size={16} aria-hidden="true" />
      </span>
    </a>
  );
}

function Marketplaces({
  workspace,
  view,
  onChanged,
}: {
  workspace: { id: string };
  view: PluginsView;
  onChanged: () => Promise<void>;
}) {
  const id = useId();
  const [adding, setAdding] = useState(false);
  const heading = useRef<HTMLHeadingElement>(null);
  const suggestions = view.canManage ? suggestionsLeft(view) : [];

  /** A marketplace just added opens, so its plugins are there to choose from. */
  function added(marketplace: MarketplaceView) {
    setAdding(false);
    void onChanged();
    openHash(hashOfMarketplace(marketplace.marketplaceId));
  }

  return (
    <>
      <section className="connections-group" aria-labelledby={id}>
        <h2 ref={heading} id={id} tabIndex={-1} className="connections-group-label">
          {MARKETPLACES_TITLE}
        </h2>
        <ul className="connections-list">
          {view.marketplaces.length === 0 && (
            <li className="connections-service connections-note">
              <p className="connections-description strong">
                {view.canManage ? NO_MARKETPLACES_MANAGE : NO_MARKETPLACES_ASK}
              </p>
            </li>
          )}
          {view.marketplaces.map((marketplace, index) => (
            <li
              key={marketplace.marketplaceId}
              className="connections-rise"
              style={rise(view.plugins.length + index)}
            >
              <MarketplaceRow marketplace={marketplace} />
            </li>
          ))}
          {view.canManage && (
            <li>
              <button
                type="button"
                className="connections-add flush"
                aria-haspopup="dialog"
                onClick={() => setAdding(true)}
              >
                <span className="connections-add-icon" aria-hidden="true">
                  <Plus size={16} />
                </span>
                {ADD_MARKETPLACE}
              </button>
            </li>
          )}
        </ul>
      </section>
      {suggestions.length > 0 && (
        <Suggestions
          workspace={workspace}
          suggestions={suggestions}
          gitHub={view.gitHub}
          onAdded={added}
          onStale={onChanged}
        />
      )}
      {adding && (
        <AddMarketplaceDialog
          workspace={workspace}
          gitHub={view.gitHub}
          onAdded={added}
          onClose={() => setAdding(false)}
        />
      )}
    </>
  );
}

function MarketplaceRow({ marketplace }: { marketplace: MarketplaceView }) {
  const description = describe(marketplace.description);
  return (
    <a className="connections-entry" href={hashOfMarketplace(marketplace.marketplaceId)}>
      <span className="connections-tile" aria-hidden="true">
        <Store size={17} />
      </span>
      <div className="connections-text">
        <span className="connections-name">{oneLine(marketplace.title)}</span>
        {description !== '' && (
          <span className="connections-meta plugins-clamp">{description}</span>
        )}
        <span className="connections-meta">{marketplaceMeta(marketplace)}</span>
        <SyncLine marketplace={marketplace} className="connections-meta plugins-sync" />
      </div>
      <span className="connections-entry-go">
        <ChevronRight size={16} aria-hidden="true" />
      </span>
    </a>
  );
}

/** Marketplaces to add with one press. */
function Suggestions({
  workspace,
  suggestions,
  gitHub,
  onAdded,
  onStale,
}: {
  workspace: { id: string };
  suggestions: readonly SuggestedMarketplace[];
  gitHub: GitHubStanding;
  onAdded: (marketplace: MarketplaceView) => void;
  onStale: () => Promise<void>;
}) {
  const id = useId();
  return (
    <section className="connections-group" aria-labelledby={id}>
      <h2 id={id} className="connections-group-label">
        {SUGGESTED_TITLE}
      </h2>
      <ul className="connections-list">
        {suggestions.map((suggestion) => (
          <SuggestionRow
            key={suggestion.repository}
            workspace={workspace}
            suggestion={suggestion}
            gitHub={gitHub}
            onAdded={onAdded}
            onStale={onStale}
          />
        ))}
      </ul>
    </section>
  );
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
  onAdded: (marketplace: MarketplaceView) => void;
  onStale: () => Promise<void>;
}) {
  const [pending, setPending] = useState(false);
  const [failure, setFailure] = useState<PluginFailure | null>(null);
  const title = oneLine(suggestion.title);

  const limited = useLimited(failure);

  async function add() {
    if (pending || limited) return;
    setPending(true);
    setFailure(null);
    const { repository } = suggestion;
    const answer = await pluginsService.addMarketplace(workspace, { repository, ref: '' });
    setPending(false);
    if (answer.kind === 'added') {
      onAdded(answer.marketplace);
      return;
    }
    setFailure(answer);
    if (answer.kind === 'marketplace-exists') await onStale();
  }

  return (
    <li className="connections-service mcp-row">
      <span className="connections-tile plugins-tile" aria-hidden="true">
        <Store size={17} />
      </span>
      <div className="connections-text">
        <span className="connections-name">{title}</span>
        <span className="connections-meta plugins-clamp">{describe(suggestion.description)}</span>
        <span className="connections-meta">{oneLine(suggestion.repository)}</span>
      </div>
      <div className="mcp-aside">
        <button
          type="button"
          className="settings-button connections-connect"
          aria-disabled={pending || limited}
          aria-label={addWords(suggestion.title)}
          title={limited ? UNTIL_LIMIT_RESETS : undefined}
          onClick={() => void add()}
        >
          {pending && <LoaderCircle className="connections-spin" size={14} aria-hidden="true" />}
          {pending ? ADDING : ADD}
        </button>
      </div>
      {failure !== null && (
        <p className="connections-error plugins-row-error" role="alert">
          <FailureWords failure={failure} gitHub={gitHub} />
        </p>
      )}
    </li>
  );
}
