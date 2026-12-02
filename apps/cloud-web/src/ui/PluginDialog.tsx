import { LoaderCircle, TriangleAlert, X } from 'lucide-react';
import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { mcpDialogClosed, openMcpDialog } from '../domain/mcpConnections';
import {
  ALREADY_INSTALLED,
  alsoInstalled,
  BRINGS_TITLE,
  CHANGE_WORDS,
  CLOUD_SERVERS_LATER,
  changedPart,
  countsWords,
  installedNotice,
  installTitle,
  missingWords,
  movesWords,
  NO_CHANGES,
  NOT_INSTALLED_TITLE,
  NOT_RUN_TITLE,
  NOTHING_TO_UPDATE,
  notRunWords,
  PINNED,
  previewFacts,
  previewMovedWords,
  problemsWords,
  trustUpdateWords,
  trustWords,
  UNTIL_LIMIT_RESETS,
  unusedWords,
  updatedNotice,
  updateTitle,
} from '../domain/pluginMessages';
import {
  approvalOf,
  describe,
  movesBetween,
  oneLine,
  previewOffers,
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
import { hashOfPlugin } from '../domain/pluginsRoute';
import { pluginsService } from '../services/plugins';
import { ConnectionsLoading, TryAgain } from './ConnectionParts';
import './NewFactoryDialog.css';
import { Words } from './McpConnections';
import { FailureWords, PartSections, Problems, SourceLink, useLimited } from './PluginParts';
import { useReading } from './useReading';

/** What the dialog is for: a marketplace's plugin to look at and install, or one to update. */
export type PluginDialogMode =
  | { kind: 'install'; marketplaceId: string; name: string; title: string }
  | { kind: 'update'; installId: string; title: string };

/** The key the dialog is mounted under, so each open starts afresh. */
export function pluginDialogKey(mode: PluginDialogMode): string {
  return mode.kind === 'install'
    ? `install ${mode.marketplaceId} ${mode.name}`
    : `update ${mode.installId}`;
}

type Shown =
  | { kind: 'install'; preview: PluginPreview }
  | { kind: 'update'; preview: PluginUpdatePreview };
type Answer = ({ kind: 'loaded' } & { shown: Shown }) | PluginFailure;

/** What was done: what to say, where to open it, and what did not come. */
type Done = { notice: string; installId: string | null; missing: MissingPlugin[] };

/** Why nothing is offered, or null when Install or Update is. */
function nothingOffered(shown: Shown): string | null {
  if (shown.kind === 'update') return updateOffers(shown.preview) ? null : NOTHING_TO_UPDATE;
  return shown.preview.installId === null ? null : ALREADY_INSTALLED;
}

function offers(shown: Shown): boolean {
  if (!shown.preview.canManage) return false;
  return shown.kind === 'update'
    ? updateOffers(shown.preview)
    : previewOffers(shown.preview) === 'install';
}

/**
 * Everything a plugin, or an update of one, would bring, before anything is changed: the plugin and
 * each plugin it needs as a block of its own, with its repository, the commit it would stay at, what
 * it holds, whose texts can all be read here, and what of it does nothing in Consola yet. Install and
 * Update send back exactly that list of commits. When it is not what would be installed any more,
 * the dialog reads it again and says what moved, and nothing was changed.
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
        ? { kind: 'loaded', shown: { kind: 'update', preview: answer.preview } }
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
      className="factory-dialog plugins-dialog"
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
          aria-label="Close"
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
          <p role="status">{finished.notice}</p>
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
          <ConnectionsLoading label="Reading the plugin from GitHub…" rows={2} />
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
                <a className="button plugins-button-link" href={hashOfPlugin(finished.installId)}>
                  Open it
                </a>
              )}
              <button ref={done} type="button" className="button primary" onClick={onClose}>
                Done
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
                {shown !== null && offers(shown) ? 'Cancel' : 'Close'}
              </button>
              {shown !== null && offers(shown) && (
                <button
                  type="button"
                  className={approveLimited ? 'button primary plugins-held' : 'button primary'}
                  aria-disabled={pending || approveLimited}
                  title={approveLimited ? UNTIL_LIMIT_RESETS : undefined}
                  onClick={() => void approve(shown)}
                >
                  {pending && (
                    <LoaderCircle className="connections-spin" size={16} aria-hidden="true" />
                  )}
                  {updating
                    ? pending
                      ? 'Updating…'
                      : 'Update'
                    : pending
                      ? 'Installing…'
                      : 'Install'}
                </button>
              )}
            </>
          )}
        </div>
      </div>
    </dialog>
  );
}

/** The plugins a preview brings, the plugin asked for first, and what to know before going on. */
function Previewed({ shown }: { shown: Shown }) {
  const { plugins, missing } = shown.preview;
  const [first, ...others] = plugins;
  const nothing = nothingOffered(shown);
  if (first === undefined) return null;
  return (
    <>
      {nothing !== null && <p className="plugins-said">{nothing}</p>}
      <p className="plugins-trust">
        {shown.kind === 'update' ? trustUpdateWords(plugins) : trustWords(plugins)} {PINNED}
      </p>
      {shown.kind === 'update' && <Changes preview={shown.preview} />}
      <PluginBlock plugin={first} main />
      {others.length > 0 && (
        <section className="plugins-others">
          <h3 className="plugins-subhead">{alsoInstalled(others.length)}</h3>
          {others.map((plugin) => (
            <PluginBlock key={plugin.name} plugin={plugin} />
          ))}
        </section>
      )}
      <NotInstalled missing={missing} />
    </>
  );
}

/** What an update adds, removes and changes in the plugin. */
function Changes({ preview }: { preview: PluginUpdatePreview }) {
  const { changes } = preview;
  const kinds = (['added', 'removed', 'changed'] as const).filter(
    (kind) => changes[kind].length > 0,
  );
  return (
    <section className="plugins-changes">
      <h3 className="plugins-subhead">{movesWords(preview.from, preview.to)}</h3>
      {kinds.length === 0 && <p className="plugins-quiet">{NO_CHANGES}</p>}
      {kinds.map((kind) => (
        <div key={kind} className="plugins-change" data-kind={kind}>
          <span className="plugins-change-kind">{CHANGE_WORDS[kind]}</span>
          <ul>
            {changes[kind].map((part, at) => (
              // biome-ignore lint/suspicious/noArrayIndexKey: two hooks may read alike; the list is read once.
              <li key={at}>
                <Words text={changedPart(part)} />
              </li>
            ))}
          </ul>
        </div>
      ))}
    </section>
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

/**
 * One plugin of a preview: its name, where its files are and the commit they would stay at, what
 * it brings, and what of that does nothing yet. The plugin asked for shows its parts at once; one
 * it needs folds them.
 */
function PluginBlock({ plugin, main = false }: { plugin: PreviewedPlugin; main?: boolean }) {
  const facts = previewFacts(plugin);
  const description = describe(plugin.description);
  const notRun = notRunWords(plugin);
  const parts: ReactNode = (
    <PartSections
      held={plugin}
      level={3}
      startIn="source"
      notes={{ mcpServers: <p className="connections-group-purpose">{CLOUD_SERVERS_LATER}</p> }}
    />
  );
  return (
    <article className="plugins-block" data-main={main || undefined}>
      <div className="plugins-block-head">
        {!main && <h4 className="plugins-block-title">{oneLine(plugin.title)}</h4>}
        {description !== '' && <p className="plugins-block-about">{description}</p>}
        {facts !== '' && <p className="plugins-facts">{facts}</p>}
        <SourceLink plugin={plugin} />
        <p className="plugins-counts">{countsWords(plugin.counts)}</p>
      </div>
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
      {plugin.unused.length > 0 && <p className="plugins-quiet">{unusedWords(plugin.unused)}</p>}
      <Problems title={problemsWords(plugin.problems.length)} problems={plugin.problems} />
      {main ? (
        parts
      ) : (
        <details className="plugins-fold">
          <summary>{BRINGS_TITLE}</summary>
          {parts}
        </details>
      )}
    </article>
  );
}
