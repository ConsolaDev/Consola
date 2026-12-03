import { LoaderCircle, TriangleAlert, X } from 'lucide-react';
import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { mcpDialogClosed, openMcpDialog } from '../domain/mcpConnections';
import {
  ALREADY_INSTALLED,
  alsoHasWords,
  alsoInstalled,
  CANCEL,
  CLOSE,
  countsWords,
  DONE,
  HOW_AGENTS_USE_SERVERS,
  INSTALL,
  installedNotice,
  INSTALLING,
  installTitle,
  LOADING_PLUGIN,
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
  problemsWords,
  TRUST_INSTALL_TITLE,
  TRUST_UPDATE_TITLE,
  trustWords,
  uncheckedWords,
  UNTIL_LIMIT_RESETS,
  UPDATE,
  updatedNotice,
  updateTitle,
  UPDATING,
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
import { hashOfPlugin } from '../domain/pluginsRoute';
import { standingOf } from '../domain/pluginUpdate';
import type { InstalledGiven, UpdateStanding } from '../domain/pluginUpdate';
import { pluginsService } from '../services/plugins';
import { ConnectionsLoading, TryAgain } from './ConnectionParts';
import { DrawnCheck } from './MarketplaceSync';
import './NewFactoryDialog.css';
import { NoticeCard } from './NoticeCard';
import { Changes, Given } from './PluginGiven';
import type { GivenOpen } from './PluginGiven';
import { FailureWords, PartSections, Problems, SourceLink, useLimited } from './PluginParts';
import { useReading } from './useReading';

/** What the dialog is for: a marketplace's plugin to look at and install, or one to update. */
export type PluginDialogMode =
  | { kind: 'install'; marketplaceId: string; name: string; title: string }
  | {
      kind: 'update';
      installId: string;
      title: string;
      /** What it gives agents as it is installed. */
      installed: InstalledGiven;
    };

/** The key the dialog is mounted under, so each open starts afresh. */
export function pluginDialogKey(mode: PluginDialogMode): string {
  return mode.kind === 'install'
    ? `install ${mode.marketplaceId} ${mode.name}`
    : `update ${mode.installId}`;
}

type Shown =
  | { kind: 'install'; preview: PluginPreview }
  /** With how it stands against what was approved, decided once for all the dialog shows. */
  | { kind: 'update'; preview: PluginUpdatePreview; standing: UpdateStanding };
type Answer = ({ kind: 'loaded' } & { shown: Shown }) | PluginFailure;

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

/** Whether any plugin of an install would give agents something. */
function gives(shown: Shown): boolean {
  return shown.preview.plugins.some((plugin) => !givesNothing(plugin));
}

/**
 * Everything a plugin, or an update of one, would bring, before anything is changed: the plugin and
 * each plugin it needs as a block of its own, with its repository, the commit it would stay at, every
 * file agents would get of it, all readable here, the skills and MCP servers agents don't get, and in
 * one line what else it has that Consola doesn't use. An update lists first what it changes of what agents get. Install and Update send
 * back exactly that: each plugin's commit, and the digest of what agents get of it. When it is not
 * what would be installed any more, the dialog reads it again and says what moved, and nothing was
 * changed.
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
  const read = useCallback(async (): Promise<Answer> => {
    const at = { id: workspace.id };
    if (mode.kind === 'update') {
      const answer = await pluginsService.previewUpdate(at, mode.installId);
      return answer.kind === 'loaded'
        ? {
            kind: 'loaded',
            shown: {
              kind: 'update',
              preview: answer.preview,
              standing: standingOf(answer.preview, mode.installed),
            },
          }
        : answer;
    }
    const answer = await pluginsService.preview(at, mode.marketplaceId, mode.name);
    return answer.kind === 'loaded'
      ? { kind: 'loaded', shown: { kind: 'install', preview: answer.preview } }
      : answer;
  }, [workspace.id, mode]);
  const preview = useReading(read);
  const [pending, setPending] = useState(false);
  const [retrying, setRetrying] = useState(false);
  const [failure, setFailure] = useState<PluginFailure | null>(null);
  const [moved, setMoved] = useState<string | null>(null);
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

  const answer = preview.state?.answer ?? null;
  const shown = answer?.kind === 'loaded' ? answer.shown : null;
  // A limit for reading GitHub holds Try again, Install and Update until it resets.
  const readLimited = useLimited(answer !== null && answer.kind !== 'loaded' ? answer : null);
  const approveLimited = useLimited(failure);
  const updating = mode.kind === 'update';
  const title = updating ? updateTitle(mode.title) : installTitle(mode.title);

  async function approve(seen: Shown) {
    if (pending || approveLimited) return;
    setPending(true);
    setFailure(null);
    setMoved(null);
    const approval = approvalOf(seen.preview);
    const result =
      mode.kind === 'update'
        ? await pluginsService.update(workspace, mode.installId, approval)
        : await pluginsService.install(workspace, mode.marketplaceId, mode.name, approval);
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
    } else if (result.kind === 'plugin-moved') {
      const now = await read();
      if (now.kind === 'loaded') {
        preview.replace(now);
        setMoved(previewMovedWords(movesBetween(seen.preview, now.shown.preview)));
        body.current?.scrollTo({ top: 0 });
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
          {moved !== null && (
            <p className="plugins-moved" role="alert">
              <TriangleAlert size={14} aria-hidden="true" />
              <span>{moved}</span>
            </p>
          )}
          <Previewed shown={shown} />
        </div>
      ) : answer === null || answer.kind === 'loaded' ? (
        <div className="plugins-dialog-body connections">
          <ConnectionsLoading label={LOADING_PLUGIN} rows={1} />
        </div>
      ) : (
        <div className="plugins-dialog-body">
          <p className="connections-error" role="alert">
            <FailureWords failure={answer} gitHub={gitHub} onLeave={onClose} />
          </p>
          {!readLimited && (
            <TryAgain
              pending={retrying}
              onPress={() => {
                setRetrying(true);
                void preview.reload().then(() => setRetrying(false));
              }}
            />
          )}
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
                    updating || gives(shown) ? 'primary' : '',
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

/** How the files of the plugin asked for start: as new where nothing can be compared. */
function givenOpen(shown: Shown): GivenOpen {
  if (shown.kind === 'install') return 'listed';
  return shown.standing.kind === 'new' ? 'new' : 'folded';
}

/** The plugins a preview brings, the plugin asked for first, and what to know before going on. */
function Previewed({ shown }: { shown: Shown }) {
  const { plugins, missing, marketplaceRepository } = shown.preview;
  const [first, ...others] = plugins;
  const nothing = nothingOffered(shown);
  if (first === undefined) return null;
  const updating = shown.kind === 'update';
  const unchecked = uncheckedWords(first.uncheckedCommit);
  return (
    <>
      {nothing !== null && <p className="plugins-said">{nothing}</p>}
      <BlockFacts plugin={first} />
      <NoticeCard tone="caution" title={updating ? TRUST_UPDATE_TITLE : TRUST_INSTALL_TITLE}>
        <p>
          {trustWords(marketplaceRepository, updating, agentsGet(plugins))}{' '}
          {unchecked !== null && `${unchecked} `}
          {PINNED}
        </p>
      </NoticeCard>
      {shown.kind === 'update' && <Changes preview={shown.preview} standing={shown.standing} />}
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
