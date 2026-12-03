import { LoaderCircle, TriangleAlert, X } from 'lucide-react';
import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { mcpDialogClosed, openMcpDialog } from '../domain/mcpConnections';
import {
  ALREADY_INSTALLED,
  alsoHasWords,
  alsoInstalled,
  CANCEL,
  CLOSE,
  countsWords,
  DONE,
  ENTRY_UNSUPPORTED,
  HOW_AGENTS_USE_SERVERS,
  INSTALL,
  installedNotice,
  INSTALLING,
  installTitle,
  missingWords,
  NOT_GIVEN_TITLE,
  NOT_INSTALLED_TITLE,
  NOT_RUN_TITLE,
  NOTHING_TO_UPDATE,
  notRunWords,
  OPEN_IT,
  PINNED,
  previewFacts,
  previewMovedWords,
  READ_ANEW,
  problemsWords,
  READING_PLUGIN,
  TRUST_INSTALL_TITLE,
  TRUST_UPDATE_TITLE,
  trustWords,
  uncheckedWords,
  UNREAD_HINT,
  UNREAD_TITLE,
  UNTIL_LIMIT_RESETS,
  UPDATE,
  updatedNotice,
  updateTitle,
  UPDATING,
  waitingTitle,
  waitingWords,
} from '../domain/pluginMessages';
import {
  approvalOf,
  describe,
  movesBetween,
  oneLine,
  PLUGIN_PARTS,
  previewOffers,
  skillsNotGiven,
  updateOffers,
} from '../domain/plugins';
import type {
  GitHubStanding,
  MissingPlugin,
  PluginFailure,
  PluginPreview,
  PluginUpdatePreview,
  PreviewedPlugin,
} from '../domain/plugins';
import { givesNothing } from '../domain/pluginsBrowse';
import { agentsGet, connectableServers } from '../domain/pluginGiven';
import type { OpenedPlugin } from '../domain/pluginReading';
import { hashOfPlugin } from '../domain/pluginsRoute';
import { standingOf as standingFor } from '../domain/pluginUpdate';
import type { InstalledGiven, UpdateStanding } from '../domain/pluginUpdate';
import { pluginsService } from '../services/plugins';
import { TryAgain } from './ConnectionParts';
import './NewFactoryDialog.css';
import { NoticeCard } from './NoticeCard';
import { Changes, Given } from './PluginGiven';
import type { GivenOpen } from './PluginGiven';
import {
  FailureWords,
  PartSections,
  PartsLoading,
  Problems,
  SourceLink,
  useKeyboardKept,
  useLimited,
} from './PluginParts';
import { DrawnCheck } from './SourceSync';
import { useOpenedPlugin } from './useOpenedPlugin';
import { useNow } from './usePoll';

/** What the dialog is for: a listed plugin to look at and install, or an installed one to update. */
export type PluginDialogMode =
  | { kind: 'install'; sourceId: string; name: string; title: string; bySync: boolean }
  | {
      kind: 'update';
      installId: string;
      /** Where it comes from and its name there, by which its new version is read. */
      sourceId: string;
      name: string;
      title: string;
      /** A private source's, which its sync alone reads. */
      bySync: boolean;
      /** What it gives agents as it is installed. */
      installed: InstalledGiven;
    };

/** The key the dialog is mounted under, so each open starts afresh. */
export function pluginDialogKey(mode: PluginDialogMode): string {
  return mode.kind === 'install'
    ? `install ${mode.sourceId} ${mode.name}`
    : `update ${mode.installId}`;
}

type Shown =
  | { kind: 'install'; preview: PluginPreview }
  /** With how it stands against what was approved, decided once for all the dialog shows. */
  | { kind: 'update'; preview: PluginUpdatePreview; standing: UpdateStanding };
type Answer = { kind: 'loaded'; held: Shown } | PluginFailure;

/** What was done: what to say, where to open it, and what did not come. */
type Done = { notice: string; installId: string | null; missing: MissingPlugin[] };

/** Why nothing is offered, or null when Install or Update is. */
function nothingOffered(shown: Shown): string | null {
  if (shown.kind === 'update') {
    return updateOffers(shown.preview, shown.standing) ? null : NOTHING_TO_UPDATE;
  }
  return shown.preview.installId === null ? null : ALREADY_INSTALLED;
}

function offers(shown: Shown): boolean {
  if (!shown.preview.canManage) return false;
  return shown.kind === 'update'
    ? updateOffers(shown.preview, shown.standing)
    : previewOffers(shown.preview) === 'install';
}

/** Whether agents get something of it: of any plugin it brings, or of what an update replaces. */
function gives(shown: Shown, mode: PluginDialogMode): boolean {
  const gave = mode.kind === 'update' && mode.installed.kind !== 'nothing';
  return gave || shown.preview.plugins.some((plugin) => !givesNothing(plugin));
}

/**
 * Everything a plugin, or an update of one, would bring, before anything is changed: the plugin and
 * each plugin it needs as a block of its own, with its repository, the commit it would stay at, every
 * file agents would get of it, all readable here, the skills and MCP servers agents don't get, and in
 * one line what else it has that Consola doesn't use. An update lists first what it changes of what agents get. Install and Update send
 * back exactly that: each plugin's commit, and the digest of what agents get of it. When it is not
 * what would be installed any more, the dialog reads it again, from GitHub when it has to, and says
 * what moved. Nothing was changed, and nothing can be sent until the new one shows.
 *
 * A member sees the same and no Install. It is a native modal dialog, drawn as New factory's.
 */
export function PluginDialog({
  workspace,
  mode,
  gitHub,
  onChanged,
  onClose,
}: {
  workspace: { id: string };
  mode: PluginDialogMode;
  gitHub: GitHubStanding;
  /** Something was installed or updated, or found to be: the page's lists are read again. */
  onChanged: () => void;
  onClose: () => void;
}) {
  const id = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  const body = useRef<HTMLDivElement>(null);
  const done = useRef<HTMLButtonElement>(null);
  async function read(): Promise<Answer> {
    const at = { id: workspace.id };
    if (mode.kind === 'update') {
      const answer = await pluginsService.previewUpdate(at, mode.installId);
      if (answer.kind !== 'loaded') return answer;
      const { preview } = answer;
      const standing = standingFor(preview, mode.installed);
      return { kind: 'loaded', held: { kind: 'update', preview, standing } };
    }
    const answer = await pluginsService.preview(at, mode.sourceId, mode.name);
    if (answer.kind !== 'loaded') return answer;
    return { kind: 'loaded', held: { kind: 'install', preview: answer.preview } };
  }
  const { opened, again, replace } = useOpenedPlugin({
    id: pluginDialogKey(mode),
    asks: true,
    // An update is stored as its sync found it, so it is read from GitHub only if it is not.
    readsFirst: mode.kind === 'install',
    at: { workspaceId: workspace.id, sourceId: mode.sourceId, name: mode.name },
    load: read,
  });
  useKeyboardKept(opened.kind, () =>
    dialog.current?.querySelector<HTMLElement>('.factory-dialog-close'),
  );
  const [pending, setPending] = useState(false);
  const [failure, setFailure] = useState<PluginFailure | null>(null);
  /** What the person saw when they last pressed, if that is not what would be installed any more. */
  const [seen, setSeen] = useState<Shown | null>(null);
  const [finished, setFinished] = useState<Done | null>(null);

  // Closed in a layout effect's cleanup, while it is still in the page, so it hands the keyboard
  // back to what opened it (as the MCP dialog does).
  useLayoutEffect(() => {
    const element = dialog.current;
    if (!element) return;
    return openMcpDialog(element);
  }, []);

  // Finished, Install is gone: the keyboard goes to Done.
  useEffect(() => {
    if (finished !== null) done.current?.focus();
  }, [finished]);

  const shown = opened.kind === 'loaded' ? opened.held : null;
  // A limit for reading GitHub holds Try again, Install and Update until it resets.
  const readLimited = useLimited(opened.kind === 'failed' ? opened.failure : null);
  const approveLimited = useLimited(failure);
  const updating = mode.kind === 'update';
  const moved =
    seen === null || shown === null
      ? null
      : previewMovedWords(movesBetween(seen.preview, shown.preview));
  const name = shown?.preview.title ?? mode.title;
  const title = updating ? updateTitle(name) : installTitle(name);

  async function approve(asked: Shown) {
    if (pending || approveLimited) return;
    setPending(true);
    setFailure(null);
    setSeen(null);
    const approval = approvalOf(asked.preview);
    const result =
      mode.kind === 'update'
        ? await pluginsService.update(workspace, mode.installId, approval)
        : await pluginsService.install(workspace, mode.sourceId, mode.name, approval);
    if (result.kind === 'installed') {
      setFinished({
        notice: installedNotice(result.answer),
        installId: result.answer.installed[0]?.installId ?? null,
        missing: result.answer.missing,
      });
      onChanged();
    } else if (result.kind === 'updated') {
      setFinished({
        notice: updatedNotice(result.answer),
        installId: null,
        missing: result.answer.missing,
      });
      onChanged();
    } else if (result.kind === 'plugin-moved' || result.kind === 'plugin-not-read') {
      const now = result.kind === 'plugin-not-read' ? result : await read();
      if (now.kind === 'loaded') {
        setSeen(asked);
        replace(now.held);
        body.current?.scrollTo({ top: 0 });
      } else if (now.kind === 'plugin-not-read') {
        // What was shown is not what would be installed: it goes, and Install with it, until the new
        // one is read.
        setSeen(asked);
        again();
      } else {
        setFailure(now);
      }
    } else {
      setFailure(result);
      if (result.kind === 'already-installed') onChanged();
    }
    setPending(false);
  }

  return (
    <dialog
      ref={dialog}
      className={updating ? 'factory-dialog plugins-dialog wide' : 'factory-dialog plugins-dialog'}
      aria-labelledby={`${id}-title`}
      onCancel={(event) => {
        event.preventDefault();
        event.stopPropagation();
        if (!pending) onClose();
      }}
      onClose={(event) => {
        if (mcpDialogClosed(event.currentTarget)) onClose();
      }}
    >
      <div className="factory-dialog-head">
        <h2 id={`${id}-title`} className="factory-dialog-title">
          {title}
        </h2>
        <button
          type="button"
          className="factory-dialog-close"
          aria-label={CLOSE}
          aria-disabled={pending}
          onClick={() => {
            if (!pending) onClose();
          }}
        >
          <X size={16} aria-hidden="true" />
        </button>
      </div>

      {finished !== null ? (
        <div className="plugins-dialog-body">
          <p className="plugins-done" role="status">
            <DrawnCheck size={18} />
            {finished.notice}
          </p>
          <NotInstalled missing={finished.missing} />
        </div>
      ) : shown !== null ? (
        <div ref={body} className="plugins-dialog-body">
          {moved !== null && <Moved words={moved} />}
          <Previewed shown={shown} gives={gives(shown, mode)} />
        </div>
      ) : opened.kind === 'failed' ? (
        <div className="plugins-dialog-body">
          <p className="connections-error" role="alert">
            <FailureWords failure={opened.failure} gitHub={gitHub} onLeave={onClose} />
          </p>
          {!readLimited && <TryAgain pending={false} onPress={again} />}
        </div>
      ) : (
        <div
          className={
            opened.kind === 'reading' ? 'plugins-dialog-body connections' : 'plugins-dialog-body'
          }
        >
          {seen !== null && <Moved words={READ_ANEW} />}
          <NotShownYet opened={opened} bySync={mode.bySync} onAgain={again} />
        </div>
      )}

      <div className="plugins-dialog-foot">
        {failure !== null && (
          <p className="connections-error" role="alert">
            <FailureWords failure={failure} gitHub={gitHub} onLeave={onClose} />
          </p>
        )}
        <div className="actions">
          {finished !== null ? (
            <>
              {finished.installId !== null && (
                <a
                  className="button plugins-button-link"
                  href={hashOfPlugin(finished.installId)}
                  onClick={onClose}
                >
                  {OPEN_IT}
                </a>
              )}
              <button ref={done} type="button" className="button primary" onClick={onClose}>
                {DONE}
              </button>
            </>
          ) : (
            <>
              <button
                type="button"
                className="button"
                aria-disabled={pending}
                onClick={() => {
                  if (!pending) onClose();
                }}
              >
                {shown !== null && offers(shown) ? CANCEL : CLOSE}
              </button>
              {shown !== null && offers(shown) && (
                <button
                  type="button"
                  className={[
                    'button',
                    // One that gives agents nothing is not what to press first.
                    gives(shown, mode) ? 'primary' : '',
                    approveLimited ? 'plugins-held' : '',
                  ]
                    .filter(Boolean)
                    .join(' ')}
                  aria-disabled={pending || approveLimited}
                  title={approveLimited ? UNTIL_LIMIT_RESETS : undefined}
                  onClick={() => void approve(shown)}
                >
                  {pending && (
                    <LoaderCircle className="connections-spin" size={16} aria-hidden="true" />
                  )}
                  {updating ? (pending ? UPDATING : UPDATE) : pending ? INSTALLING : INSTALL}
                </button>
              )}
            </>
          )}
        </div>
      </div>
    </dialog>
  );
}

/** That what would be installed is not what the person saw. */
function Moved({ words }: { words: string }) {
  return (
    <p className="plugins-moved" role="alert">
      <TriangleAlert size={14} aria-hidden="true" />
      <span>{words}</span>
    </p>
  );
}

/** The body while it is read from GitHub, and why it can't be read or installed. */
function NotShownYet({
  opened,
  bySync,
  onAgain,
}: {
  opened: OpenedPlugin;
  bySync: boolean;
  onAgain: () => void;
}) {
  const now = new Date(useNow(60_000));
  switch (opened.kind) {
    case 'reading':
      return (
        <>
          <p className="plugins-standing" role="status">
            <LoaderCircle className="connections-spin" size={12} aria-hidden="true" />
            {READING_PLUGIN}
          </p>
          <PartsLoading />
        </>
      );
    case 'waiting':
      return (
        <NoticeCard tone="plain" title={waitingTitle(bySync)} role="status">
          <p>{waitingWords(opened.resumesAt, now, bySync)}</p>
        </NoticeCard>
      );
    case 'unread':
      return (
        <NoticeCard tone="plain" title={UNREAD_TITLE} role="alert">
          <p>{UNREAD_HINT}</p>
          <TryAgain pending={false} onPress={onAgain} />
        </NoticeCard>
      );
    case 'refused':
      return (
        <NoticeCard tone="plain" title={ENTRY_UNSUPPORTED} role="status">
          {opened.problem !== null && <p>{describe(opened.problem)}</p>}
        </NoticeCard>
      );
    case 'loaded':
    case 'failed':
      return null;
  }
}

/** How the files of the plugin asked for start: as new where nothing can be compared. */
function givenOpen(shown: Shown): GivenOpen {
  if (shown.kind === 'install') return 'listed';
  return shown.standing.kind === 'new' ? 'new' : 'folded';
}

/** The plugins a preview brings, the plugin asked for first, and what to know before going on. */
function Previewed({ shown, gives }: { shown: Shown; gives: boolean }) {
  const { plugins, missing, listRepository } = shown.preview;
  const [first, ...others] = plugins;
  const nothing = nothingOffered(shown);
  if (first === undefined) return null;
  const updating = shown.kind === 'update';
  const unchecked = uncheckedWords(first.uncheckedCommit);
  return (
    <>
      {nothing !== null && <p className="plugins-said">{nothing}</p>}
      <BlockFacts plugin={first} />
      <NoticeCard
        // One that gives agents nothing asks for no more care than any other facts.
        tone={gives ? 'caution' : 'plain'}
        title={updating ? TRUST_UPDATE_TITLE : TRUST_INSTALL_TITLE}
      >
        <p>
          {trustWords(listRepository, updating, agentsGet(plugins))}{' '}
          {unchecked !== null && `${unchecked} `}
          {PINNED}
        </p>
      </NoticeCard>
      {shown.kind === 'update' && (
        <Changes preview={shown.preview} standing={shown.standing} gives={gives} />
      )}
      <PluginBlock plugin={first} main startsOpen={givenOpen(shown)} />
      {others.length > 0 && (
        <section className="plugins-others">
          <h3 className="plugins-subhead">{alsoInstalled(others.length)}</h3>
          {others.map((plugin) => (
            <PluginBlock
              key={`${plugin.name} ${plugin.carried.digest}`}
              plugin={plugin}
              startsOpen="folded"
            />
          ))}
        </section>
      )}
      <NotInstalled missing={missing} />
    </>
  );
}

/** What is needed and would not come, and why. */
function NotInstalled({ missing }: { missing: readonly MissingPlugin[] }) {
  if (missing.length === 0) return null;
  return (
    <section className="plugins-missing">
      <h3 className="plugins-subhead">{NOT_INSTALLED_TITLE}</h3>
      <ul>
        {missing.map((each) => (
          <li key={`${each.neededBy} ${each.name}`}>{missingWords(each)}</li>
        ))}
      </ul>
    </section>
  );
}

/** What a previewed plugin is, what it brings and where its files are, at which commit. */
function BlockFacts({ plugin }: { plugin: PreviewedPlugin }) {
  const description = describe(plugin.description);
  const facts = [countsWords(plugin.counts), previewFacts(plugin)].filter((fact) => fact !== '');
  return (
    <div className="plugins-block-facts">
      {description !== '' && <p className="plugins-block-about">{description}</p>}
      <p className="plugins-facts">{facts.join(' · ')}</p>
      {/* Whether its commit was checked is said apart: in the notice, or under it. */}
      <SourceLink plugin={{ ...plugin, uncheckedCommit: null }} />
    </div>
  );
}

/**
 * One plugin of a preview: its name, where its files are and the commit they would stay at, every
 * file agents would get of it, the MCP servers it names for them, what does nothing yet, in one line
 * what else it has that Consola doesn't use, then the skills and MCP servers agents don't get.
 */
function PluginBlock({
  plugin,
  main = false,
  startsOpen,
}: {
  plugin: PreviewedPlugin;
  main?: boolean;
  startsOpen: GivenOpen;
}) {
  const notRun = notRunWords(plugin);
  // A server that can be connected is for agents, so it is never among what they don't get.
  const servers = connectableServers(plugin);
  const named = { skills: [], mcpServers: servers };
  const rest = {
    skills: skillsNotGiven(plugin),
    mcpServers: plugin.mcpServers.filter((server) => !servers.includes(server)),
  };
  const restHolds = PLUGIN_PARTS.some((part) => rest[part].length > 0);
  const also = alsoHasWords(plugin);
  return (
    <article className="plugins-block" data-main={main || undefined}>
      {/* The plugin asked for says its facts over the notice. */}
      {!main && (
        <div className="plugins-block-head">
          <h4 className="plugins-block-title">{oneLine(plugin.title)}</h4>
          <BlockFacts plugin={plugin} />
          {plugin.uncheckedCommit !== null && (
            <p className="plugins-unchecked">{uncheckedWords(plugin.uncheckedCommit)}</p>
          )}
        </div>
      )}
      <Problems title={problemsWords(plugin.problems.length)} problems={plugin.problems} />
      <Given
        key={plugin.carried.digest}
        plugin={plugin}
        level={main ? 3 : 4}
        startsOpen={startsOpen}
      />
      <PartSections
        held={named}
        level={3}
        notes={{
          mcpServers: <p className="connections-group-purpose">{HOW_AGENTS_USE_SERVERS}</p>,
        }}
      />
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
      {also !== null && <p className="plugins-quiet">{also}</p>}
      {restHolds && (
        <details className="plugins-fold">
          <summary>{NOT_GIVEN_TITLE}</summary>
          <div className="plugins-rest">
            <PartSections held={rest} level={3} startIn="source" withheld />
          </div>
        </details>
      )}
    </article>
  );
}
