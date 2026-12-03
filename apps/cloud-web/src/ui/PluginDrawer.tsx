import { LoaderCircle, RotateCw } from 'lucide-react';
import { useCallback, useEffect, useId, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import type { Brand } from '../domain/brands';
import type { McpConnection } from '../domain/mcpConnections';
import { hashOfMcps } from '../domain/mcpsRoute';
import {
  alsoHasWords,
  BRINGS_NOTHING,
  countsWords,
  dependencyWords,
  DETAILS_TITLE,
  ENTRY_PENDING,
  ENTRY_PENDING_HINT,
  ENTRY_UNSUPPORTED,
  fromWords,
  HOW_AGENTS_USE_SERVERS,
  INSTALL,
  installedFact,
  installedGivenWords,
  INSTALLED_TITLE,
  installWaits,
  LOADING_PLUGIN,
  messageForPluginFailure,
  neededByWords,
  NEEDS_TITLE,
  NOT_GIVEN_NOW,
  NOT_RUN_TITLE,
  notRunWords,
  onlyHasWords,
  OPENS_TAB,
  placeWords,
  PREVIEW_MANAGERS_ONLY,
  problemsWords,
  READING_PLUGIN,
  REMOVE,
  removePluginQuestion,
  removeWords,
  REVIEW_AND_UPDATE,
  serverLinkLabel,
  serverLinkWords,
  sourceWords,
  uncheckedWords,
  UNREAD_HINT,
  UNREAD_TITLE,
  UNSUPPORTED_WHY,
  UPDATE,
  UPDATE_AVAILABLE,
  updateToWords,
  siteOf,
  versionWords,
  sourceProblems,
  waitingTitle,
  waitingWords,
} from '../domain/pluginMessages';
import {
  bringsNothing,
  describe,
  entryState,
  mayPreview,
  oneLine,
  placeOf,
  placeUrl,
  sourceUrl,
  waitsForSync,
} from '../domain/plugins';
import type {
  AvailablePlugin,
  GitHubStanding,
  McpPart,
  PluginDetail,
  PluginCounts,
  PluginFailure,
  PluginPreview,
  PluginSource,
  PluginsView,
  PreviewedPlugin,
} from '../domain/plugins';
import {
  brandOfInstalled,
  brandOfListed,
  givesNothing,
  mcpOfServer,
} from '../domain/pluginsBrowse';
import { connectableServers } from '../domain/pluginGiven';
import type { OpenedPlugin } from '../domain/pluginReading';
import { hashOfLinked, hashOfPlugin, hashOfSource } from '../domain/pluginsRoute';
import type { PluginsRoute } from '../domain/pluginsRoute';
import { installedGiven } from '../domain/pluginUpdate';
import { pluginsService } from '../services/plugins';
import { BrandTile } from './BrandTile';
import { DetailDrawer, DrawerSection } from './DetailDrawer';
import { FactsList } from './FactsList';
import type { Fact } from './FactsList';
import { ItemsLoading } from './ItemRow';
import { NoticeCard } from './NoticeCard';
import type { PluginDialogMode } from './PluginDialog';
import {
  AskFirst,
  FailureWords,
  GitHubLink,
  PartSections,
  PartsLoading,
  Problems,
  ReadAgain,
  StaleNote,
  useAskFirst,
  useKeyboardKept,
} from './PluginParts';
import { SyncButton, SyncSaid, SyncWords, useSourceSync } from './SourceSync';
import type { SyncPresses } from './SourceSync';
import { StateDot } from './StateDot';
import { usePluginPreview } from './useOpenedPlugin';
import { useNow } from './usePoll';
import { useReading } from './useReading';
import { useStillOpen } from './useStillOpen';

type Shared = {
  workspace: { id: string };
  gitHub: GitHubStanding;
  presses: SyncPresses;
  /** Opens an install or an update over the drawer. */
  onDialog: (mode: PluginDialogMode) => void;
  onClose: () => void;
  /** A sync answered, or a plugin was read: the page's lists are read again. */
  onChanged: () => void;
};

/** The listed plugins a drawer may be of, and where they come from; null until they were read. */
export type ListedAnswer =
  | { kind: 'loaded'; plugins: readonly AvailablePlugin[]; sources: readonly PluginSource[] }
  | PluginFailure
  | null;

/** What the drawer is drawn from. Kept as it was while a dialog is over it. */
export type DrawerFacts = {
  route: PluginsRoute;
  /** The workspace's plugins; null until they were read. */
  view: PluginsView | null;
  listed: ListedAnswer;
  /** The workspace's MCP connections, for an owner or admin; null while not read. */
  connections: readonly McpConnection[] | null;
  /** Counts the changes made here, each of which may have changed what the drawer shows. */
  changes: number;
};

/**
 * One plugin, in a drawer over the list it was opened from: an installed one, with everything it
 * brought, Update and Remove, or a listed one, with what it would bring and Install. A listed one
 * that is installed, or becomes so while its drawer is open, is the installed one.
 */
export function PluginDrawer({
  facts: { route, view, listed, connections, changes },
  personId,
  onReadListed,
  onRemoved,
  ...shared
}: Shared & {
  facts: DrawerFacts;
  personId: string;
  /** Reads the listed plugins again, as the person asked. */
  onReadListed: () => Promise<void>;
  /** A plugin was removed, whose drawer is still open or was closed meanwhile. */
  onRemoved: (title: string, stillOpen: boolean) => void;
}) {
  if (route.kind === 'list' || (route.kind === 'from' && route.name === null)) return null;
  const installed = (installId: string) => (
    <InstalledDrawer
      {...shared}
      key={installId}
      installId={installId}
      personId={personId}
      view={view}
      connections={connections}
      changes={changes}
      onRemoved={onRemoved}
    />
  );
  if (route.kind === 'plugin') return installed(route.installId);

  if (listed === null || view === null) {
    return <PlainDrawer title={LOADING_PLUGIN} onClose={shared.onClose} />;
  }
  if (listed.kind !== 'loaded') {
    return (
      <PlainDrawer title={messageForPluginFailure(listed, shared.gitHub)} onClose={shared.onClose}>
        {listed.kind !== 'source-not-found' && <ReadAgain onRetry={onReadListed} />}
      </PlainDrawer>
    );
  }
  const { sourceId, name } = route;
  const plugin = listed.plugins.find((each) => each.sourceId === sourceId && each.name === name);
  const source = listed.sources.find((each) => each.sourceId === sourceId);
  if (plugin === undefined || source === undefined) {
    return (
      <PlainDrawer
        title={messageForPluginFailure({ kind: 'plugin-not-found' }, shared.gitHub)}
        onClose={shared.onClose}
      />
    );
  }
  if (plugin.installId !== null) return installed(plugin.installId);
  return <ListedDrawer {...shared} plugin={plugin} source={source} canManage={view.canManage} />;
}

/** A drawer that only says something: the plugin is on its way, or is gone. */
function PlainDrawer({
  title,
  onClose,
  children,
}: {
  title: string;
  onClose: () => void;
  children?: ReactNode;
}) {
  return (
    <DetailDrawer tile={null} title={title} onClose={onClose}>
      {children}
    </DetailDrawer>
  );
}

// An installed plugin.

type Answer = { kind: 'loaded'; plugin: PluginDetail } | PluginFailure;

function InstalledDrawer({
  workspace,
  gitHub,
  installId,
  personId,
  view,
  connections,
  changes,
  presses,
  onDialog,
  onClose,
  onChanged,
  onRemoved,
}: Shared & {
  installId: string;
  personId: string;
  view: PluginsView | null;
  connections: readonly McpConnection[] | null;
  changes: number;
  onRemoved: (title: string, stillOpen: boolean) => void;
}) {
  const stillOpen = useStillOpen();
  const summary = view?.plugins.find((each) => each.installId === installId) ?? null;
  const read = useCallback(
    (): Promise<Answer> => pluginsService.loadPlugin({ id: workspace.id }, installId),
    [workspace.id, installId],
  );
  const { state, reload } = useReading(read);
  // Read again after every change made here, since one approved again stays at its commit, and
  // once the list has it at another commit than this does.
  const commit = summary?.commit ?? null;
  const shownCommit = state?.answer.kind === 'loaded' ? state.answer.plugin.commit : null;
  const isBehind = commit !== null && shownCommit !== null && commit !== shownCommit;
  const readAt = useRef({ changes, commit });
  useEffect(() => {
    const { current: last } = readAt;
    if (last.changes === changes && (!isBehind || last.commit === commit)) return;
    readAt.current = { changes, commit };
    void reload(true);
  }, [changes, commit, isBehind, reload]);
  const ask = useAskFirst();
  const [pending, setPending] = useState(false);
  const [failure, setFailure] = useState<PluginFailure | null>(null);

  const answer = state?.answer ?? null;
  if (answer !== null && answer.kind !== 'loaded') {
    return (
      <PlainDrawer title={messageForPluginFailure(answer, gitHub)} onClose={onClose}>
        {answer.kind !== 'plugin-not-found' && <ReadAgain onRetry={() => reload()} />}
      </PlainDrawer>
    );
  }
  const plugin = answer?.plugin ?? null;
  const said = plugin ?? summary;
  if (said === null) return <PlainDrawer title={LOADING_PLUGIN} onClose={onClose} />;
  const title = oneLine(said.title);
  const installed = plugin === null ? null : installedGiven(plugin);
  const updatable =
    plugin !== null && (plugin.updateAvailable !== null || installed?.kind === 'again');
  // One that gives agents nothing is not what to press first, nor its update what to see to.
  const isIdle =
    plugin !== null && installed?.kind === 'nothing' && connectableServers(plugin).length === 0;
  const source = view?.sources.find((each) => each.sourceId === said.sourceId) ?? null;

  async function remove() {
    setPending(true);
    setFailure(null);
    const removal = await pluginsService.remove(workspace, installId);
    if (removal.kind === 'removed' || removal.kind === 'plugin-not-found') {
      onRemoved(title, stillOpen());
      return;
    }
    setFailure(removal);
    setPending(false);
  }

  return (
    <DetailDrawer
      tile={
        <BrandTile
          brand={view === null ? null : brandOfInstalled(said, view)}
          name={said.title}
          size={44}
        />
      }
      title={title}
      line={describe(said.description)}
      state={
        said.updateAvailable === null ? (
          <StateDot tone="good">{INSTALLED_TITLE}</StateDot>
        ) : (
          <StateDot tone="news">{UPDATE_AVAILABLE}</StateDot>
        )
      }
      actions={
        plugin?.canManage === true && (
          <>
            {updatable && installed !== null && (
              <button
                type="button"
                className={isIdle ? 'item-button' : 'item-button primary'}
                aria-haspopup="dialog"
                title={
                  plugin.updateAvailable === null
                    ? undefined
                    : updateToWords(plugin.updateAvailable)
                }
                onClick={() =>
                  onDialog({
                    kind: 'update',
                    installId,
                    sourceId: plugin.sourceId,
                    name: plugin.name,
                    title: plugin.title,
                    bySync: source?.kind === 'private',
                    installed,
                  })
                }
              >
                <RotateCw size={14} aria-hidden="true" />
                {plugin.updateAvailable === null ? REVIEW_AND_UPDATE : UPDATE}
              </button>
            )}
            {!ask.asking && (
              <button
                ref={ask.button}
                type="button"
                className="item-button bare danger"
                onClick={() => {
                  setFailure(null);
                  ask.setAsking(true);
                }}
              >
                {REMOVE}
              </button>
            )}
          </>
        )
      }
      onClose={onClose}
    >
      {ask.asking && (
        <AskFirst
          question={removePluginQuestion(said.title)}
          confirm={removeWords(said.title)}
          pending={pending}
          failure={failure === null ? null : <FailureWords failure={failure} gitHub={gitHub} />}
          onKeep={() => ask.setAsking(false)}
          onConfirm={() => void remove()}
        />
      )}
      {state?.stale === true && <StaleNote onRetry={() => reload(true)} />}
      {plugin === null ? (
        <ItemsLoading label={LOADING_PLUGIN} rows={2} />
      ) : (
        <InstalledBody
          plugin={plugin}
          source={source}
          personId={personId}
          connections={connections}
          sync={
            source?.kind === 'link' && (
              <LinkSync
                workspace={workspace}
                source={source}
                presses={presses}
                gitHub={gitHub}
                canManage={plugin.canManage}
                onSynced={onChanged}
              />
            )
          }
        />
      )}
    </DetailDrawer>
  );
}

/** When a link's plugins were last checked for an update, and Sync now. */
function LinkSync({
  workspace,
  source,
  presses,
  gitHub,
  canManage,
  onSynced,
}: {
  workspace: { id: string };
  source: PluginSource;
  presses: SyncPresses;
  gitHub: GitHubStanding;
  canManage: boolean;
  onSynced: () => void;
}) {
  const sync = useSourceSync({ workspace, source, presses, onSynced });
  return (
    <div className="plugins-link-sync">
      <SyncWords source={source} sync={sync} />
      {canManage && <SyncButton source={source} sync={sync} />}
      <SyncSaid sync={sync} gitHub={gitHub} />
      <Problems title={sourceProblems(source.problems.length)} problems={source.problems} />
    </div>
  );
}

function InstalledBody({
  plugin,
  source,
  personId,
  connections,
  sync,
}: {
  plugin: PluginDetail;
  /** Where it comes from; null while that is not known. */
  source: PluginSource | null;
  personId: string;
  connections: readonly McpConnection[] | null;
  /** When what it comes from was last checked, where nothing else on the page says so. */
  sync: ReactNode;
}) {
  const installed = installedGiven(plugin);
  const given = installedGivenWords(installed, connectableServers(plugin).length);
  return (
    <>
      {given !== null &&
        (installed.kind === 'nothing' ? (
          // One that brings nothing at all says so below.
          !bringsNothing(plugin.counts) && <p className="plugins-quiet">{given}</p>
        ) : (
          <NoticeCard tone="caution" title={NOT_GIVEN_NOW}>
            <p>{given}</p>
          </NoticeCard>
        ))}
      <Held
        held={plugin}
        withheld={installed.kind !== 'given'}
        beside={(server) => (
          <ServerLink
            installId={plugin.installId}
            server={server}
            canManage={plugin.canManage}
            connections={connections}
          />
        )}
      />
      <Needs plugin={plugin} />
      <NotUsed held={plugin} />
      <Problems title={problemsWords(plugin.problemList.length)} problems={plugin.problemList} />
      <Details
        facts={[
          ['From', source === null ? oneLine(plugin.source) : fromLink(source)],
          ['Version', versionWords(plugin.version)],
          ['Author', plugin.author === undefined ? null : oneLine(plugin.author, 80)],
          ['Licence', plugin.license === undefined ? null : oneLine(plugin.license, 40)],
          ['Installed', installedFact(plugin, personId, new Date())],
          ['Website', websiteOf(plugin.homepage)],
        ]}
        source={plugin}
      >
        {sync}
      </Details>
    </>
  );
}

/** Opens a plugin's server on the MCPs page, where it is connected; nothing for one that can't be. */
function ServerLink({
  installId,
  server,
  canManage,
  connections,
}: {
  installId: string;
  server: McpPart;
  canManage: boolean;
  connections: readonly McpConnection[] | null;
}) {
  const at = mcpOfServer(installId, server, connections);
  if (at === null) return null;
  const connects = canManage && !at.connected;
  return (
    <a
      className="plugins-link plugins-server-link"
      href={hashOfMcps(at.route)}
      aria-label={serverLinkLabel(server.name, connects)}
    >
      {serverLinkWords(connects)}
    </a>
  );
}

/** The plugins it needs and those that need it. */
function Needs({ plugin }: { plugin: PluginDetail }) {
  if (plugin.dependencies.length === 0 && plugin.neededBy.length === 0) return null;
  return (
    <DrawerSection title={NEEDS_TITLE}>
      {plugin.neededBy.length > 0 && (
        <p className="plugins-quiet">{neededByWords(plugin.neededBy)}</p>
      )}
      {plugin.dependencies.length > 0 && (
        <ul className="plugins-needs">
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
      )}
    </DrawerSection>
  );
}

// A listed plugin.

function ListedDrawer({
  workspace,
  gitHub,
  plugin,
  source,
  canManage,
  onDialog,
  onClose,
  onChanged,
}: Shared & { plugin: AvailablePlugin; source: PluginSource; canManage: boolean }) {
  const id = useId();
  const { sourceId, name, title } = plugin;
  const state = entryState(plugin);
  const looks = mayPreview(source, canManage);
  const waits = waitsForSync(plugin, source);
  const bySync = source.kind === 'private';
  // What can't be read is known from the list alone; anything else is read as it opens.
  const asks = looks && !waits && plugin.place.kind !== 'unsupported';
  const { opened, again } = usePluginPreview({ workspaceId: workspace.id, sourceId, name, asks });
  const shown = standingOf({ asks, state: state.kind === 'unsupported' ? state : null, opened });
  const [first] = shown.kind === 'loaded' ? shown.held.plugins : [];
  // What was found here for the first time, the list says too: its logo, what it brings, or that it
  // can't be installed.
  const readHere =
    (opened.kind === 'loaded' && plugin.state !== 'ready') ||
    (opened.kind === 'refused' && plugin.state !== 'refused');
  const told = useRef(false);
  useEffect(() => {
    if (!readHere || told.current) return;
    told.current = true;
    onChanged();
  }, [readHere, onChanged]);
  useKeyboardKept(shown.kind, () =>
    document.querySelector<HTMLElement>('.detail-drawer[open] .detail-drawer-title'),
  );
  const brand: Brand | null = brandOfListed(plugin, source);
  const held = installWaits(shown);
  const offers = shown.kind !== 'refused' && (state.kind === 'offered' || shown.kind === 'loaded');
  return (
    <DetailDrawer
      tile={<BrandTile brand={brand} name={title} size={44} />}
      // Its own title, once it was read, where its list gives only the name it has there.
      title={oneLine(first?.title ?? title)}
      line={describe(plugin.description)}
      state={
        <span id={`${id}-standing`} className="plugins-standing" role="status">
          {asks && shown.kind === 'reading' && plugin.counts === null ? (
            <>
              <LoaderCircle className="connections-spin" size={12} aria-hidden="true" />
              {READING_PLUGIN}
            </>
          ) : (
            standingWords({ shown, counts: first?.counts ?? plugin.counts, waits })
          )}
        </span>
      }
      actions={
        asks &&
        offers &&
        canManage && (
          <button
            type="button"
            // One that gives agents nothing is not what to press first.
            className={
              first !== undefined && givesNothing(first) ? 'item-button' : 'item-button primary'
            }
            aria-haspopup="dialog"
            aria-disabled={held !== null || shown.kind !== 'loaded'}
            aria-describedby={held === null ? undefined : `${id}-standing`}
            title={held ?? undefined}
            onClick={() => {
              if (shown.kind !== 'loaded') return;
              onDialog({
                ...{ kind: 'install', sourceId, name, bySync },
                title: first?.title ?? title,
              });
            }}
          >
            {INSTALL}
          </button>
        )
      }
      onClose={onClose}
    >
      <ListedPlace plugin={plugin} source={source} read={first ?? null} />
      {waits ? (
        <NoticeCard tone="plain" title={ENTRY_PENDING}>
          <p>{ENTRY_PENDING_HINT}</p>
        </NoticeCard>
      ) : !looks ? (
        <p className="plugins-quiet">{PREVIEW_MANAGERS_ONLY}</p>
      ) : (
        <Opened plugin={plugin} shown={shown} bySync={bySync} gitHub={gitHub} onAgain={again} />
      )}
    </DetailDrawer>
  );
}

type Preview = PluginPreview;

/** What a drawer shows: what opening it came to, or what the list says before it does. */
function standingOf({
  asks,
  state,
  opened,
}: {
  asks: boolean;
  state: { message: string | null } | null;
  opened: OpenedPlugin<Preview>;
}): OpenedPlugin<Preview> {
  const isOpen = asks && opened.kind !== 'reading';
  return isOpen || state === null ? opened : { kind: 'refused', problem: state.message };
}

/** The one line under its name: what it brings, or why that is not known. */
function standingWords({
  shown,
  counts,
  waits,
}: {
  shown: OpenedPlugin<Preview>;
  counts: PluginCounts | null;
  waits: boolean;
}): string {
  if (shown.kind === 'refused') return ENTRY_UNSUPPORTED;
  if (counts !== null) return countsWords(counts);
  return waits || shown.kind === 'waiting' || shown.kind === 'unread' ? ENTRY_PENDING : '';
}

/** What opening a listed plugin came to: what it brings, or why that can't be shown yet. */
function Opened({
  plugin,
  shown,
  bySync,
  gitHub,
  onAgain,
}: {
  plugin: AvailablePlugin;
  shown: OpenedPlugin<Preview>;
  /** It is of a private source, which its sync alone reads. */
  bySync: boolean;
  gitHub: GitHubStanding;
  onAgain: () => void;
}) {
  const now = new Date(useNow(60_000));
  switch (shown.kind) {
    case 'reading':
      return <PartsLoading />;
    case 'waiting':
      return (
        <NoticeCard tone="plain" title={waitingTitle(bySync)}>
          <p>{waitingWords(shown.resumesAt, now, bySync)}</p>
        </NoticeCard>
      );
    case 'refused':
      return (
        shown.problem !== null && (
          <NoticeCard tone="plain" title={UNSUPPORTED_WHY}>
            <p>{describe(shown.problem)}</p>
          </NoticeCard>
        )
      );
    case 'unread':
      return (
        <NoticeCard tone="plain" title={UNREAD_TITLE} role="alert">
          <p>{UNREAD_HINT}</p>
          <ReadAgain onRetry={async () => onAgain()} />
        </NoticeCard>
      );
    case 'failed':
      return (
        <div className="plugins-unread">
          <p className="plugins-quiet" role="alert">
            <FailureWords failure={shown.failure} gitHub={gitHub} />
          </p>
          <ReadAgain onRetry={async () => onAgain()} />
        </div>
      );
    case 'loaded': {
      const [first] = shown.held.plugins;
      if (first === undefined) return null;
      return (
        <div className="plugins-arrives">
          <Held held={first} plain />
          <NotUsed held={first} />
          <Problems title={problemsWords(first.problems.length)} problems={first.problems} />
          <ReadFacts plugin={plugin} read={first} />
        </div>
      );
    }
  }
}

/** Where a listed plugin is and who wrote it, as its list says, over what it brings. */
function ListedPlace({
  plugin,
  source,
  read,
}: {
  plugin: AvailablePlugin;
  source: PluginSource;
  read: PreviewedPlugin | null;
}) {
  const place = placeOf(plugin, source);
  return (
    <div className="plugins-listed-facts">
      {read !== null ? (
        <p className="plugins-source">
          <GitHubLink href={sourceUrl(read.repository, read.commit, read.path)}>
            {sourceWords(read)}
          </GitHubLink>
        </p>
      ) : (
        place !== null && (
          <p className="plugins-source">
            <GitHubLink href={placeUrl(place.repository, place.path)}>
              {placeWords(place)}
            </GitHubLink>
          </p>
        )
      )}
      <FactsList
        facts={factsOf([
          ['From', fromLink(source)],
          ['Author', plugin.author === undefined ? null : oneLine(plugin.author, 80)],
          ['Category', plugin.category === undefined ? null : oneLine(plugin.category, 40)],
          ['Version', versionWords(plugin.version)],
        ])}
      />
    </div>
  );
}

/**
 * What only reading a plugin told, at the drawer's end, so nothing the list says moves as it comes.
 */
function ReadFacts({ plugin, read }: { plugin: AvailablePlugin; read: PreviewedPlugin }) {
  const { author, version, license, homepage } = read;
  const facts = factsOf([
    ['Author', plugin.author !== undefined || author === undefined ? null : oneLine(author, 80)],
    ['Version', plugin.version === undefined ? versionWords(version) : null],
    ['Licence', license === undefined ? null : oneLine(license, 40)],
    ['Website', websiteOf(homepage)],
  ]);
  const unchecked = uncheckedWords(read.uncheckedCommit);
  if (facts.length === 0 && unchecked === null) return null;
  return (
    <DrawerSection title={DETAILS_TITLE}>
      <FactsList facts={facts} />
      {unchecked !== null && <p className="plugins-quiet">{unchecked}</p>}
    </DrawerSection>
  );
}

// What both drawers show.

/** A plugin as either drawer holds it. */
type HeldPlugin = Pick<PreviewedPlugin, 'skills' | 'mcpServers' | 'counts' | 'unused'>;

/** The skills and MCP servers a plugin brings, or, in one sentence, what one that has neither is. */
function Held({
  held,
  withheld,
  plain,
  beside,
}: {
  held: HeldPlugin;
  withheld?: boolean;
  /** It is not installed, so no skill of it says whether agents are given it. */
  plain?: boolean;
  /** What stands beside a server's name. */
  beside?: (server: McpPart) => ReactNode;
}) {
  // Said only where there is one an agent could use: a program can't be connected.
  const usable = connectableServers(held).length > 0;
  if (bringsNothing(held.counts)) {
    return <p className="plugins-quiet">{onlyHasWords(held) ?? BRINGS_NOTHING}</p>;
  }
  return (
    <PartSections
      held={held}
      level={3}
      withheld={withheld}
      plain={plain}
      startIn={plain === true ? 'source' : undefined}
      beside={beside}
      notes={
        usable
          ? { mcpServers: <p className="connections-group-purpose">{HOW_AGENTS_USE_SERVERS}</p> }
          : {}
      }
    />
  );
}

/** What of it does nothing in Consola yet, then, in one line, what else it has. */
function NotUsed({ held }: { held: HeldPlugin }) {
  const notRun = notRunWords(held);
  const also = alsoHasWords(held);
  const rest = also !== null && <p className="plugins-quiet">{also}</p>;
  if (notRun.length === 0) return rest;
  return (
    <DrawerSection title={NOT_RUN_TITLE}>
      <ul className="plugins-list">
        {notRun.map((words) => (
          <li key={words}>{words}</li>
        ))}
      </ul>
      {rest}
    </DrawerSection>
  );
}

/** The facts there are, each its label and its value. */
function factsOf(facts: ReadonlyArray<readonly [label: string, value: ReactNode]>): Fact[] {
  return facts
    .filter(([, value]) => value !== null && value !== '')
    .map(([label, value]) => ({ label, value }));
}

/** Its facts, those there are, and where its files are: their folder at its commit, on GitHub. */
function Details({
  facts,
  source,
  children,
}: {
  facts: ReadonlyArray<readonly [label: string, value: ReactNode]>;
  source: {
    repository: string;
    path: string;
    commit: string;
    uncheckedCommit: string | null;
  } | null;
  children?: ReactNode;
}) {
  const unchecked = source === null ? null : uncheckedWords(source.uncheckedCommit);
  const shown = factsOf(facts);
  if (source !== null) {
    shown.push({
      label: 'Source',
      wide: true,
      value: (
        <>
          <p className="plugins-source">
            <GitHubLink href={sourceUrl(source.repository, source.commit, source.path)}>
              {sourceWords(source)}
            </GitHubLink>
          </p>
          {unchecked !== null && <p className="plugins-quiet">{unchecked}</p>}
        </>
      ),
    });
  }
  return (
    <DrawerSection title={DETAILS_TITLE}>
      <FactsList facts={shown} />
      {children}
    </DrawerSection>
  );
}

/** Where a plugin comes from, as a link to the plugins of it. */
function fromLink(source: PluginSource): ReactNode {
  const { kind, sourceId } = source;
  return (
    <a
      className="plugins-link"
      href={kind === 'link' ? hashOfLinked(sourceId) : hashOfSource(sourceId)}
    >
      {fromWords(source)}
    </a>
  );
}

/** A link to a plugin's own site, or null when it names none. */
function websiteOf(homepage: string | undefined): ReactNode {
  if (homepage === undefined || !/^https?:\/\//i.test(homepage)) return null;
  return (
    <a
      className="plugins-link"
      href={homepage}
      target="_blank"
      rel="noopener noreferrer"
      title={homepage}
    >
      {siteOf(homepage)}
      <span className="connections-sr">{OPENS_TAB}</span>
    </a>
  );
}
