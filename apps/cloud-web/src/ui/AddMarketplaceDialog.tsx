import { X } from 'lucide-react';
import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { mcpDialogClosed, openMcpDialog } from '../domain/mcpConnections';
import {
  ADD,
  ADD_MARKETPLACE,
  ADD_MARKETPLACE_INTRO,
  ADDING_MARKETPLACE,
  CLOSE,
  REF_HINT,
  REPOSITORY_HINT,
  UNTIL_LIMIT_RESETS,
} from '../domain/pluginMessages';
import { checkMarketplace, repositoryOf } from '../domain/plugins';
import type {
  GitHubStanding,
  MarketplaceProblems,
  MarketplaceView,
  PluginFailure,
} from '../domain/plugins';
import { pluginsService } from '../services/plugins';
import { Words } from './McpConnections';
import './NewFactoryDialog.css';
import { FailureWords, useLimited } from './PluginParts';

/**
 * Add a marketplace: a GitHub repository, and the branch, tag or commit to read it at, if any. The
 * repository is read as it is added, so one that is no marketplace, or that Consola cannot reach,
 * says so here; a private one out of reach says what GitHub connection would reach it.
 */
export function AddMarketplaceDialog({
  workspace,
  gitHub,
  onAdded,
  onClose,
}: {
  workspace: { id: string };
  gitHub: GitHubStanding;
  onAdded: (marketplace: MarketplaceView) => void;
  onClose: () => void;
}) {
  const id = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  const repositoryInput = useRef<HTMLInputElement>(null);
  const refInput = useRef<HTMLInputElement>(null);
  const [repository, setRepository] = useState('');
  const [ref, setRef] = useState('');
  const [tried, setTried] = useState(false);
  const [problems, setProblems] = useState<MarketplaceProblems>({});
  const [failure, setFailure] = useState<PluginFailure | null>(null);
  const [pending, setPending] = useState(false);

  // Closed in a layout effect's cleanup, while it is still in the page, so it hands the keyboard
  // back to what opened it (as the MCP dialog does).
  useLayoutEffect(() => {
    const element = dialog.current;
    if (!element) return;
    return openMcpDialog(element);
  }, []);

  // A refusal comes back once the form is enabled again: the keyboard goes to its field.
  useEffect(() => {
    if (failure !== null) repositoryInput.current?.focus();
  }, [failure]);

  function change(next: { repository: string; ref: string }) {
    setRepository(next.repository);
    setRef(next.ref);
    // A limit for reading GitHub holds for any repository, so it stays said until it resets.
    setFailure((last) => (last?.kind === 'github-rate-limited' ? last : null));
    if (tried) setProblems(checkMarketplace(next));
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending || limited) return;
    setTried(true);
    const found = checkMarketplace({ repository, ref });
    setProblems(found);
    const name = repositoryOf(repository);
    if (name === null || found.repository !== undefined) return repositoryInput.current?.focus();
    if (found.ref !== undefined) return refInput.current?.focus();
    setPending(true);
    setFailure(null);
    const answer = await pluginsService.addMarketplace(workspace, { repository: name, ref });
    setPending(false);
    if (answer.kind === 'added') onAdded(answer.marketplace);
    else setFailure(answer);
  }

  const limited = useLimited(failure);
  const described = (...ids: Array<string | false>) => ids.filter(Boolean).join(' ');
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
          {ADD_MARKETPLACE}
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
      <p className="factory-dialog-intro">{ADD_MARKETPLACE_INTRO}</p>
      <form className="form" noValidate onSubmit={(event) => void submit(event)}>
        <div className="field">
          <label className="label" htmlFor={`${id}-repository`}>
            Repository
          </label>
          <input
            ref={repositoryInput}
            id={`${id}-repository`}
            className="input mcp-mono"
            value={repository}
            placeholder="sprocket/claude-code-marketplace"
            autoComplete="off"
            autoCapitalize="none"
            spellCheck={false}
            readOnly={pending}
            aria-invalid={problems.repository !== undefined || failure !== null ? true : undefined}
            aria-describedby={described(
              `${id}-repository-hint`,
              problems.repository !== undefined && `${id}-repository-error`,
              failure !== null && `${id}-failure`,
            )}
            onChange={(event) => change({ repository: event.target.value, ref })}
            // The dialog opens on the person's own click, so the field takes the keyboard.
            autoFocus
          />
          <p id={`${id}-repository-hint`} className="hint">
            {REPOSITORY_HINT}
          </p>
          {problems.repository !== undefined && (
            <p id={`${id}-repository-error`} className="error">
              <Words text={problems.repository} />
            </p>
          )}
        </div>
        <div className="field">
          <label className="label" htmlFor={`${id}-ref`}>
            Branch, tag or commit <span className="plugins-optional">(optional)</span>
          </label>
          <input
            ref={refInput}
            id={`${id}-ref`}
            className="input mcp-mono"
            value={ref}
            autoComplete="off"
            autoCapitalize="none"
            spellCheck={false}
            readOnly={pending}
            aria-invalid={problems.ref !== undefined ? true : undefined}
            aria-describedby={described(
              `${id}-ref-hint`,
              problems.ref !== undefined && `${id}-ref-error`,
            )}
            onChange={(event) => change({ repository, ref: event.target.value })}
          />
          <p id={`${id}-ref-hint`} className="hint">
            {REF_HINT}
          </p>
          {problems.ref !== undefined && (
            <p id={`${id}-ref-error`} className="error">
              {problems.ref}
            </p>
          )}
        </div>
        {failure !== null && (
          <p id={`${id}-failure`} className="error" role="alert">
            <FailureWords failure={failure} gitHub={gitHub} onLeave={onClose} />
          </p>
        )}
        <div className="actions">
          <button type="button" className="button" disabled={pending} onClick={onClose}>
            Cancel
          </button>
          <button
            type="submit"
            className={limited ? 'button primary plugins-held' : 'button primary'}
            aria-disabled={pending || limited}
            title={limited ? UNTIL_LIMIT_RESETS : undefined}
          >
            {pending ? ADDING_MARKETPLACE : ADD}
          </button>
        </div>
      </form>
    </dialog>
  );
}
