import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { messageForRefusal } from '../domain/refusal';
import {
  enteredAt,
  MODEL_KEY_HARNESSES,
  MODEL_KEY_PROBLEM_WORDS,
  MODEL_KEY_STATE_WORDS,
  MODEL_KEY_WORDS,
} from '../domain/modelKeys';
import type { ModelKeyHarness, ModelKeys, ModelKeyView } from '../domain/modelKeys';
import { modelKeysService } from '../services/modelKeys';
import type { ModelKeyFailure } from '../services/modelKeys';
import { ConnectionsLoading, ReadFailed } from './ConnectionParts';
import './ConnectionsPage.css';
import './ModelKeysPage.css';
import './SettingsDialog.css';
import type { SectionProps } from './sections';

type Loaded = { kind: 'loaded'; keys: ModelKeys } | ModelKeyFailure;

/** What a refused change says. */
function failureWords(failure: ModelKeyFailure): string {
  switch (failure.kind) {
    case 'not-allowed':
      return 'Only an owner or admin of the workspace can change model keys.';
    case 'not-configured':
      return 'Model keys are off on this server.';
    case 'switched':
    case 'signed-out':
    case 'unavailable':
      return messageForRefusal(failure);
  }
}

/**
 * Settings › Model keys (`#/settings/model-keys`): the API key each harness's sessions run on in
 * this workspace, as its state alone. An owner or admin (the server's `canManage`) enters or
 * removes one; a member only sees the states. A key is typed into a field, goes out once in the
 * request that saves it, and is cleared at once: the page never shows it again, and holds it in
 * no store, address or storage.
 */
export function ModelKeysPage({ workspace }: SectionProps) {
  // Keyed by the workspace, so a switch drops what was read and any key typed for the other one.
  return <ModelKeysView key={workspace.id} workspaceId={workspace.id} />;
}

function ModelKeysView({ workspaceId }: { workspaceId: string }) {
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const latest = useRef(0);

  const load = useCallback(async () => {
    const asked = ++latest.current;
    const answer = await modelKeysService.load({ id: workspaceId });
    if (asked === latest.current) setLoaded(answer);
  }, [workspaceId]);

  useEffect(() => {
    void load();
  }, [load]);

  return (
    <section className="settings-section model-keys">
      <h2 className="settings-section-title">Model keys</h2>
      <p className="settings-option-description">
        The API key each agent’s sessions run on in this workspace. It is used only for this
        workspace’s sessions and kept sealed, and Consola never shows it again. The agent in a
        session can read it, because its CLI needs it inside the sandbox.
      </p>

      {loaded === null && <ConnectionsLoading label="Loading the model keys…" rows={2} />}
      {loaded !== null && loaded.kind !== 'loaded' && (
        <ReadFailed message={failureWords(loaded)} onRetry={load} />
      )}
      {loaded?.kind === 'loaded' && (
        <>
          {!loaded.keys.configured && (
            <p className="settings-option-description" role="status">
              Model keys are off on this server, so none can be saved.
            </p>
          )}
          {MODEL_KEY_HARNESSES.map((harness) => {
            const view = loaded.keys.keys.find((key) => key.harness === harness);
            return (
              <HarnessKey
                key={harness}
                workspaceId={workspaceId}
                harness={harness}
                view={view}
                canChange={loaded.keys.canManage && loaded.keys.configured}
                onChanged={load}
              />
            );
          })}
        </>
      )}
    </section>
  );
}

function HarnessKey({
  workspaceId,
  harness,
  view,
  canChange,
  onChanged,
}: {
  workspaceId: string;
  harness: ModelKeyHarness;
  view: ModelKeyView | undefined;
  canChange: boolean;
  onChanged: () => Promise<void>;
}) {
  const id = useId();
  const words = MODEL_KEY_WORDS[harness];
  const state = view?.state ?? 'not_set';
  const field = useRef<HTMLInputElement>(null);
  const [key, setKey] = useState('');
  const [pending, setPending] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  async function save() {
    setPending(true);
    setProblem(null);
    // The key leaves the field as the request does, whatever the answer.
    const sent = key;
    setKey('');
    const answer = await modelKeysService.set({ id: workspaceId }, harness, sent);
    if (answer.kind === 'saved') await onChanged();
    else if (answer.kind === 'invalid') setProblem(MODEL_KEY_PROBLEM_WORDS[answer.problem]);
    else setProblem(failureWords(answer));
    setPending(false);
    field.current?.focus();
  }

  async function remove() {
    setPending(true);
    setProblem(null);
    const answer = await modelKeysService.remove({ id: workspaceId }, harness);
    if (answer.kind === 'removed') await onChanged();
    else setProblem(failureWords(answer));
    setPending(false);
    field.current?.focus();
  }

  return (
    <div className="settings-option">
      <div className="settings-option-info">
        <p className="settings-option-label" id={`${id}-label`}>
          {words.words}
        </p>
        <p className="settings-option-description" id={`${id}-state`} aria-live="polite">
          {MODEL_KEY_STATE_WORDS[state](words.label, enteredAt(view?.setAt ?? null))}
        </p>
      </div>

      {canChange && (
        <form
          className="model-key-form"
          onSubmit={(event) => {
            event.preventDefault();
            if (!pending) void save();
          }}
        >
          <div className="field">
            <label className="label" htmlFor={`${id}-key`}>
              {state === 'not_set' ? 'API key' : 'New API key'} for {words.label}
            </label>
            <input
              ref={field}
              id={`${id}-key`}
              className="input model-key-input"
              type="password"
              name={`model-key-${harness}`}
              autoComplete="off"
              data-1p-ignore
              data-lpignore="true"
              data-bwignore
              spellCheck={false}
              value={key}
              // Read-only, never disabled: a disabled field drops the keyboard.
              readOnly={pending}
              aria-invalid={problem !== null}
              aria-describedby={problem === null ? `${id}-state` : `${id}-state ${id}-problem`}
              onChange={(event) => setKey(event.target.value)}
            />
            {problem !== null && (
              <p id={`${id}-problem`} className="error" role="alert">
                {problem}
              </p>
            )}
          </div>
          <div className="model-key-actions">
            <button
              type="submit"
              className="settings-button accent"
              aria-disabled={pending || key.trim() === ''}
              onClick={(event) => {
                if (pending || key.trim() === '') event.preventDefault();
              }}
            >
              Save
            </button>
            {state !== 'not_set' && (
              <button
                type="button"
                className="settings-button danger"
                aria-disabled={pending}
                onClick={() => {
                  if (!pending) void remove();
                }}
              >
                Remove
              </button>
            )}
          </div>
        </form>
      )}
    </div>
  );
}
