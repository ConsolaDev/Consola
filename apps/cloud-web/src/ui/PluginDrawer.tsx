import { RotateCw } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import type { Brand } from '../domain/brands';
import type { McpConnection } from '../domain/mcpConnections';
import { hashOfMcps } from '../domain/mcpsRoute';
import {
  BRINGS_NOTHING,
  countsWords,
  dependencyWords,
  DETAILS_TITLE,
  ENTRY_INSTALL,
  ENTRY_PENDING,
  ENTRY_PENDING_HINT,
  ENTRY_UNSUPPORTED,
  HOW_AGENTS_USE_SERVERS,
  installedFact,
  installedGivenWords,
  INSTALLED_TITLE,
  LOADING_PLUGIN,
  messageForPluginFailure,
  neededByWords,
  NEEDS_TITLE,
  NOT_GIVEN_NOW,
  NOT_RUN_TITLE,
  notRunWords,
  OPENS_TAB,
  PREVIEW_MANAGERS_ONLY,
  problemsWords,
  REMOVE,
  removePluginQuestion,
  removeWords,
  REVIEW_AND_UPDATE,
  serverLinkLabel,
  serverLinkWords,
  sourceWords,
  uncheckedWords,
  unusedWords,
  UPDATE,
  UPDATE_AVAILABLE,
  updateToWords,
  siteOf,
  versionWords,
} from '../domain/pluginMessages';
import {
  bringsNothing,
  describe,
  entryState,
  mayPreview,
  oneLine,
  sourceUrl,
} from '../domain/plugins';
import type {
  AvailablePlugin,
  GitHubStanding,
  MarketplaceView,
  McpPart,
  PluginDetail,
  PluginFailure,
  PluginPartsHeld,
  PluginPreview,
  PluginsView,
} from '../domain/plugins';
import {
  brandOfInstalled,
  brandOfListed,
  givesNothing,
  mcpOfServer,
} from '../domain/pluginsBrowse';
import { connectableServers } from '../domain/pluginGiven';
import { hashOfMarketplace, hashOfPlugin } from '../domain/pluginsRoute';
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
  Problems,
  ReadAgain,
  StaleNote,
  useAskFirst,
} from './PluginParts';
import { StateDot } from './StateDot';
import type { AvailableAnswer } from './usePlugins';
import { useReading } from './useReading';
import { useStillOpen } from './useStillOpen';

type Shared = {
  workspace: { id: string };
  gitHub: GitHubStanding;
  /** Opens an install or an update over the drawer. */
  onDialog: (mode: PluginDialogMode) => void;
  onClose: () => void;
};

/** What the drawer is drawn from. Kept as it was while a dialog is over it. */
export type DrawerFacts = {
  route: PluginsRoute;
  /** The workspace's plugins; null until they were read. */
  view: PluginsView | null;
  /** Every plugin its marketplaces list, as they were last read; null until they were. */
  available: AvailableAnswer | null;
  /** The workspace's MCP connections, for an owner or admin; null while not read. */
  connections: readonly McpConnection[] | null;
  /** Counts the changes made here, each of which may have changed what the drawer shows. */
  changes: number;
};

/**
 * One plugin, in a drawer over the list it was opened from: an installed one, with everything it
 * brought, Update and Remove, or one a marketplace lists, with what it would bring and Install. A
 * listed one that is installed, or becomes so while its drawer is open, is the installed one.
 */
export function PluginDrawer({
  facts: { route, view, available, connections, changes },
  personId,
  onReadAvailable,
  onRemoved,
  ...shared
}: Shared & {
  facts: DrawerFacts;
  personId: string;
  /** Reads the plugins the marketplaces list again, as the person asked. */
  onReadAvailable: () => Promise<void>;
  /** A plugin was removed, whose drawer is still open or was closed meanwhile. */
  onRemoved: (title: string, stillOpen: boolean) => void;
}) {
  if (route.kind === 'list' || (route.kind === 'marketplace' && route.name === null)) return null;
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

  if (available === null || view === null) {
    return <PlainDrawer title={LOADING_PLUGIN} onClose={shared.onClose} />;
  }
  if (available.kind !== 'loaded') {
    return (
      <PlainDrawer
        title={messageForPluginFailure(available, shared.gitHub)}
        onClose={shared.onClose}
      >
        <ReadAgain onRetry={onReadAvailable} />
      </PlainDrawer>
    );
  }
  const plugin = available.plugins.find(
    (each) => each.marketplaceId === route.marketplaceId && each.name === route.name,
  );
  const marketplace = view.marketplaces.find((each) => each.marketplaceId === route.marketplaceId);
  if (plugin === undefined || marketplace === undefined) {
    return (
      <PlainDrawer
        title={messageForPluginFailure({ kind: 'plugin-not-found' }, shared.gitHub)}
        onClose={shared.onClose}
      />
    );
  }
  if (plugin.installId !== null) return installed(plugin.installId);
  return (
    <ListedDrawer
      {...shared}
      plugin={plugin}
      marketplace={marketplace}
      canManage={view.canManage}
    />
  );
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
  onDialog,
  onClose,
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
                className="item-button primary"
                aria-haspopup="dialog"
                title={
                  plugin.updateAvailable === null
                    ? undefined
                    : updateToWords(plugin.updateAvailable)
                }
                onClick={() =>
                  onDialog({ kind: 'update', installId, title: plugin.title, installed })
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
        <InstalledBody plugin={plugin} personId={personId} connections={connections} />
      )}
    </DetailDrawer>
  );
}

function InstalledBody({
  plugin,
  personId,
  connections,
}: {
  plugin: PluginDetail;
  personId: string;
  connections: readonly McpConnection[] | null;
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
        servers={HOW_AGENTS_USE_SERVERS}
        beside={(server) => (
          <ServerLink
            installId={plugin.installId}
            server={server}
            canManage={plugin.canManage}
            connections={connections}
          />
        )}
        isNothing={bringsNothing(plugin.counts)}
      />
      <Needs plugin={plugin} />
      <NotUsed held={plugin} unused={plugin.unused} />
      <Problems title={problemsWords(plugin.problemList.length)} problems={plugin.problemList} />
      <Details
        facts={[
          ['From', marketplaceLink(plugin.marketplaceId, plugin.marketplace)],
          ['Version', versionWords(plugin.version)],
          ['Author', plugin.author === undefined ? null : oneLine(plugin.author, 80)],
          ['Licence', plugin.license === undefined ? null : oneLine(plugin.license, 40)],
          ['Installed', installedFact(plugin, personId, new Date())],
          ['Website', websiteOf(plugin.homepage)],
        ]}
        source={plugin}
      />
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

// A plugin a marketplace lists.

type Preview = { kind: 'loaded'; preview: PluginPreview } | PluginFailure;

function ListedDrawer({
  workspace,
  gitHub,
  plugin,
  marketplace,
  canManage,
  onDialog,
  onClose,
}: Shared & { plugin: AvailablePlugin; marketplace: MarketplaceView; canManage: boolean }) {
  const { marketplaceId, name, title, commit } = plugin;
  const state = entryState(plugin);
  const looks = state.kind === 'offered' && mayPreview({ ...marketplace, canManage });
  // biome-ignore lint/correctness/useExhaustiveDependencies: another commit is another answer.
  const read = useCallback(
    async (): Promise<Preview> =>
      looks
        ? pluginsService.preview({ id: workspace.id }, marketplaceId, name)
        : { kind: 'plugin-not-synced' },
    [workspace.id, marketplaceId, name, commit, looks],
  );
  const { state: reading, reload } = useReading(read);
  const answer = reading?.answer ?? null;
  const preview = answer?.kind === 'loaded' ? answer.preview : null;
  const [first] = preview?.plugins ?? [];
  const brand: Brand | null = brandOfListed(plugin, marketplace);
  return (
    <DetailDrawer
      tile={<BrandTile brand={brand} name={title} size={44} />}
      title={oneLine(title)}
      line={describe(plugin.description)}
      state={
        plugin.counts !== null && (
          <span className="plugins-model">{countsWords(plugin.counts)}</span>
        )
      }
      actions={
        looks &&
        canManage && (
          <button
            type="button"
            // One that gives agents nothing is not what to press first.
            className={
              first !== undefined && givesNothing(first) ? 'item-button' : 'item-button primary'
            }
            aria-haspopup="dialog"
            onClick={() => onDialog({ kind: 'install', marketplaceId, name, title })}
          >
            {ENTRY_INSTALL}
          </button>
        )
      }
      onClose={onClose}
    >
      {state.kind === 'unsupported' && (
        <NoticeCard tone="plain" title={ENTRY_UNSUPPORTED}>
          {state.message !== null && <p>{describe(state.message)}</p>}
        </NoticeCard>
      )}
      {state.kind === 'pending' && (
        <NoticeCard tone="plain" title={ENTRY_PENDING}>
          <p>{ENTRY_PENDING_HINT}</p>
        </NoticeCard>
      )}
      {state.kind === 'offered' && !looks && (
        <p className="plugins-quiet">{PREVIEW_MANAGERS_ONLY}</p>
      )}
      {looks &&
        (answer === null ? (
          <ItemsLoading label={LOADING_PLUGIN} rows={2} />
        ) : first === undefined ? (
          <div className="plugins-unread">
            <p className="plugins-quiet" role="alert">
              {answer.kind === 'loaded' ? null : <FailureWords failure={answer} gitHub={gitHub} />}
            </p>
            <ReadAgain onRetry={() => reload()} />
          </div>
        ) : (
          <>
            <Held
              held={first}
              plain
              servers={HOW_AGENTS_USE_SERVERS}
              isNothing={bringsNothing(first.counts)}
            />
            <NotUsed held={first} unused={first.unused} />
            <Problems title={problemsWords(first.problems.length)} problems={first.problems} />
          </>
        ))}
      <Details
        facts={[
          ['From', marketplaceLink(marketplaceId, marketplace.title)],
          ['Version', versionWords(plugin.version)],
          ['Author', plugin.author === undefined ? null : oneLine(plugin.author, 80)],
          ['Licence', first?.license === undefined ? null : oneLine(first.license, 40)],
          ['Category', plugin.category === undefined ? null : oneLine(plugin.category, 40)],
          ['Website', websiteOf(first?.homepage)],
        ]}
        source={first ?? null}
      />
    </DetailDrawer>
  );
}

// What both drawers show.

/** Everything a plugin brings, in a section for each kind. */
function Held({
  held,
  withheld,
  plain,
  servers,
  beside,
  isNothing,
}: {
  held: PluginPartsHeld;
  withheld?: boolean;
  /** It is not installed, so no skill of it says whether agents are given it. */
  plain?: boolean;
  /** What it takes for an agent to use one of its servers. */
  servers: ReactNode;
  /** What stands beside a server's name. */
  beside?: (server: McpPart) => ReactNode;
  isNothing: boolean;
}) {
  if (isNothing) return <p className="plugins-quiet">{BRINGS_NOTHING}</p>;
  return (
    <PartSections
      held={held}
      level={3}
      withheld={withheld}
      plain={plain}
      startIn={plain === true ? 'source' : undefined}
      beside={beside}
      notes={{ mcpServers: <p className="connections-group-purpose">{servers}</p> }}
    />
  );
}

/** What of it does nothing in Consola yet. */
function NotUsed({ held, unused }: { held: PluginPartsHeld; unused: readonly string[] }) {
  const notRun = notRunWords(held);
  if (notRun.length === 0 && unused.length === 0) return null;
  return (
    <DrawerSection title={NOT_RUN_TITLE}>
      {notRun.length > 0 && (
        <ul className="plugins-list">
          {notRun.map((words) => (
            <li key={words}>{words}</li>
          ))}
        </ul>
      )}
      {unused.length > 0 && <p className="plugins-quiet">{unusedWords(unused)}</p>}
    </DrawerSection>
  );
}

/** Its facts, those there are, and where its files are: their folder at its commit, on GitHub. */
function Details({
  facts,
  source,
}: {
  facts: ReadonlyArray<readonly [label: string, value: ReactNode]>;
  source: {
    repository: string;
    path: string;
    commit: string;
    uncheckedCommit: string | null;
  } | null;
}) {
  const unchecked = source === null ? null : uncheckedWords(source.uncheckedCommit);
  const shown: Fact[] = facts
    .filter(([, value]) => value !== null && value !== '')
    .map(([label, value]) => ({ label, value }));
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
          {unchecked !== null && <p className="plugins-unchecked">{unchecked}</p>}
        </>
      ),
    });
  }
  return (
    <DrawerSection title={DETAILS_TITLE}>
      <FactsList facts={shown} />
    </DrawerSection>
  );
}

function marketplaceLink(id: string, title: string): ReactNode {
  return (
    <a className="plugins-link" href={hashOfMarketplace(id)}>
      {oneLine(title)}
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
