import { LoaderCircle, X } from 'lucide-react';
import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { mcpDialogClosed, openMcpDialog } from '../domain/mcpConnections';
import {
  ADD_FROM_GITHUB,
  CANCEL,
  CLOSE,
  FIND_PLUGINS,
  FINDING_PLUGINS,
  LINK_HINT,
  LINK_LABEL,
  UNTIL_LIMIT_RESETS,
} from '../domain/pluginMessages';
import { linkOf, linkProblem } from '../domain/plugins';
import type { GitHubStanding, PluginFailure, PluginSourceDetail } from '../domain/plugins';
import { pluginsService } from '../services/plugins';
import { Words } from './McpConnections';
import './NewFactoryDialog.css';
import { FailureWords, useLimited } from './PluginParts';
import { useStillOpen } from './useStillOpen';

/**
 * Add from GitHub: the address of a repository, or of a plugin's folder in one. It is looked up as
 * it is sent, so one that leads to no plugin, or that Consola can't reach, says so here, and a
 * private one out of reach says what GitHub connection would reach it. What it found is the page's
 * to show (`onFound`): nothing is installed from here.
 */
export function AddFromGitHubDialog({
  workspace,
  gitHub,
  onFound,
  onClose,
}: {
  workspace: { id: string };
  gitHub: GitHubStanding;
  /** `stillOpen` is false for one that was closed while it looked: the person is then elsewhere. */
  onFound: (found: PluginSourceDetail, stillOpen: boolean) => void;
  onClose: () => void;
}) {
  const id = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const [link, setLink] = useState('');
  const [problem, setProblem] = useState<string | null>(null);
  const [failure, setFailure] = useState<PluginFailure | null>(null);
  const [pending, setPending] = useState(false);
  const limited = useLimited(failure);
  const stillOpen = useStillOpen();

  // Closed in a layout effect's cleanup, while it is still in the page, so it hands the keyboard
  // back to what opened it (as the MCP dialog does).
  useLayoutEffect(() => {
    const element = dialog.current;
    if (!element) return;
    // The dialog opens on the person's own click, so the field takes the keyboard.
    return openMcpDialog(element, input.current);
  }, []);

  // A refusal comes back once the form is enabled again: the keyboard goes to its field.
  useEffect(() => {
    if (failure !== null) input.current?.focus();
  }, [failure]);

  function change(next: string) {
    setLink(next);
    // A limit for reading GitHub holds for any address, so it stays said until it resets.
    setFailure((last) => (last?.kind === 'github-rate-limited' ? last : null));
    setProblem(null);
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending || limited) return;
    const found = linkProblem(link);
    setProblem(found);
    if (found !== null) {
      input.current?.focus();
      return;
    }
    setPending(true);
    setFailure(null);
    const answer = await pluginsService.lookUpLink(workspace, linkOf(link));
    setPending(false);
    if (answer.kind === 'found') onFound(answer.found, stillOpen());
    else setFailure(answer);
  }

  const said = problem !== null || failure !== null;
  return (
    <dialog
      ref={dialog}
      className="factory-dialog"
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
          {ADD_FROM_GITHUB}
        </h2>
        <button
          type="button"
          className="factory-dialog-close"
          aria-label={CLOSE}
          disabled={pending}
          onClick={onClose}
        >
          <X size={16} aria-hidden="true" />
        </button>
      </div>
      <form className="form" noValidate onSubmit={(event) => void submit(event)}>
        <div className="field">
          <label className="label" htmlFor={`${id}-link`}>
            {LINK_LABEL}
          </label>
          <input
            ref={input}
            id={`${id}-link`}
            className="input mcp-mono"
            value={link}
            placeholder="github.com/sprocket/agent-plugins"
            inputMode="url"
            autoComplete="off"
            autoCapitalize="none"
            spellCheck={false}
            readOnly={pending}
            aria-invalid={said || undefined}
            aria-describedby={[`${id}-hint`, said && `${id}-said`].filter(Boolean).join(' ')}
            onChange={(event) => change(event.target.value)}
          />
          <p id={`${id}-hint`} className="hint">
            {LINK_HINT}
          </p>
          {said && (
            <p id={`${id}-said`} className="error" role="alert">
              {failure !== null ? (
                <FailureWords failure={failure} gitHub={gitHub} onLeave={onClose} />
              ) : (
                <Words text={problem ?? ''} />
              )}
            </p>
          )}
        </div>
        <div className="actions">
          <button type="button" className="button" disabled={pending} onClick={onClose}>
            {CANCEL}
          </button>
          <button
            type="submit"
            className={limited ? 'button primary plugins-held' : 'button primary'}
            aria-disabled={pending || limited}
            title={limited ? UNTIL_LIMIT_RESETS : undefined}
          >
            {pending && <LoaderCircle className="connections-spin" size={16} aria-hidden="true" />}
            {pending ? FINDING_PLUGINS : FIND_PLUGINS}
          </button>
        </div>
      </form>
    </dialog>
  );
}
