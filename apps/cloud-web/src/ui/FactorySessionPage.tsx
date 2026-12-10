import { ArrowRight, ArrowUp, ArrowUpRight, LoaderCircle, Lock, TriangleAlert } from 'lucide-react';
import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import type { FormEvent, KeyboardEvent } from 'react';
import type { SessionOptionsAnswer } from '../domain/cloudSession';
import { messageForConnectFailure, messageForGitHubResult } from '../domain/connectionMessages';
import { afterQuietRead, isSuccess, refreshesOnShow } from '../domain/connections';
import type { ConnectionsState } from '../domain/connections';
import { hashOfConnectionPage } from '../domain/connectionsCatalogue';
import type { Factory } from '../domain/factories';
import { hashOfFactoryPage } from '../domain/factoryNav';
import { isBlankMessage } from '../domain/factorySession';
import {
  messagePlaceholder,
  NEW_SESSION_NOTE,
  PRIVATE_CHIP,
  PRIVATE_TITLE,
  SEND_WORDS,
  SENDING_WORDS,
} from '../domain/factorySessionMessages';
import {
  evaluateFactorySessionReadiness,
  parseFactorySessionFacts,
  sessionBlockerWords,
  starterPromptsOf,
} from '../domain/factorySessionReadiness';
import type { ParsedFactoryFacts, SessionBlocker } from '../domain/factorySessionReadiness';
import { MODEL_KEY_PROBLEM_WORDS, MODEL_KEY_WORDS } from '../domain/modelKeys';
import type { Harness } from '../domain/cloudSession';
import type { ModelKeys } from '../domain/modelKeys';
import { messageForRefusal } from '../domain/refusal';
import { NO_FILTERS } from '../domain/runFilters';
import type { MyWorkspace } from '../domain/workspace';
import { loadConnections, startGitHubConnect } from '../services/api';
import { cloudSessionsService } from '../services/cloudSessions';
import { factoriesService } from '../services/factories';
import { goToGitHub } from '../services/gitHubRedirect';
import { modelKeysService } from '../services/modelKeys';
import type { ModelKeyFailure } from '../services/modelKeys';
import { clearInvitedWorkspace, saveGitHubReturnIntent } from '../services/onboardingStore';
import { onPageVisibilityChange } from '../services/pageVisibility';
import { runsService } from '../services/runs';
import { Notice } from './ConnectionParts';
import { FactoryTile } from './FactoryTile';
import { useFactorySessionDraft } from './factorySessionDrafts';
import { useFactorySessionStart } from './factorySessionStarts';
import { GitHubAccountChooser } from './GitHubAccountChooser';
import { useDashboardGitHubReturn } from './gitHubReturnContext';
import { ServiceMark } from './serviceMarks';
import './FactorySession.css';

/** The tallest the box grows before it scrolls, in pixels. */
const BOX_MAX_HEIGHT = 320;

function modelKeyFailureWords(failure: ModelKeyFailure): string {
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
 * Loads the readiness inputs for a factory's New session page: its latest files, the workspace's
 * model keys, GitHub connections, live session options, and whether the factory has any runs yet.
 * Quietly refreshes connections, keys, and session options when the browser tab returns to view.
 */
function useSessionReadiness(workspaceId: string, factoryId: string) {
  const [parsed, setParsed] = useState<ParsedFactoryFacts | null>(null);
  const [modelKeys, setModelKeys] = useState<ModelKeys | null>(null);
  const [connections, setConnections] = useState<ConnectionsState | null>(null);
  const [sessionOptions, setSessionOptions] = useState<SessionOptionsAnswer | null>(null);
  const [hasRuns, setHasRuns] = useState<boolean | null>(null);

  const connectionsAsked = useRef(0);
  const connectionsReadAt = useRef<number | null>(null);

  const readKeys = useCallback(async () => {
    const answer = await modelKeysService.load({ id: workspaceId });
    if (answer.kind === 'loaded') setModelKeys(answer.keys);
  }, [workspaceId]);

  const readConnections = useCallback(
    async (quiet: boolean) => {
      const asked = ++connectionsAsked.current;
      connectionsReadAt.current = Date.now();
      const answer = await loadConnections({ id: workspaceId });
      if (asked !== connectionsAsked.current) return;
      setConnections((shown) => (quiet ? afterQuietRead(shown, answer) : answer));
    },
    [workspaceId],
  );

  const readOptions = useCallback(async () => {
    const answer = await cloudSessionsService.loadSessionOptions({ id: workspaceId });
    setSessionOptions((shown) =>
      answer.kind === 'unavailable' && shown?.kind === 'loaded' ? shown : answer,
    );
  }, [workspaceId]);

  useEffect(() => {
    let live = true;
    const asked = ++connectionsAsked.current;
    connectionsReadAt.current = Date.now();
    void factoriesService.loadFactory({ id: workspaceId }, factoryId).then((answer) => {
      if (live && answer.kind === 'found') {
        setParsed(parseFactorySessionFacts(answer.version.files));
      }
    });
    void modelKeysService.load({ id: workspaceId }).then((answer) => {
      if (live && answer.kind === 'loaded') setModelKeys(answer.keys);
    });
    void loadConnections({ id: workspaceId }).then((answer) => {
      if (live && asked === connectionsAsked.current) setConnections(answer);
    });
    void cloudSessionsService.loadSessionOptions({ id: workspaceId }).then((answer) => {
      if (live) {
        setSessionOptions((shown) =>
          answer.kind === 'unavailable' && shown?.kind === 'loaded' ? shown : answer,
        );
      }
    });
    void runsService
      .loadRuns({ id: workspaceId }, { ...NO_FILTERS, factoryId }, { limit: 1 })
      .then((answer) => {
        if (live && answer.kind === 'listed') {
          setHasRuns(answer.list.runs.length > 0);
        }
      });
    return () => {
      live = false;
    };
  }, [workspaceId, factoryId]);

  useEffect(
    () =>
      onPageVisibilityChange((visible) => {
        if (!visible) return;
        if (refreshesOnShow(connectionsReadAt.current, Date.now())) void readConnections(true);
        void readKeys();
        void readOptions();
      }),
    [readConnections, readKeys, readOptions],
  );

  const refreshAfterFix = useCallback(async () => {
    await Promise.all([readKeys(), readConnections(false), readOptions()]);
  }, [readKeys, readConnections, readOptions]);

  return { parsed, modelKeys, connections, sessionOptions, hasRuns, refreshAfterFix };
}

/**
 * A factory's New session page (`#/factories/<id>/session`): its tile and name, an attached
 * amber readiness strip when a requirement blocks starting a run (with inline fix controls), the
 * composer box, a monospace facts line showing repository, harness key, and runner status, and
 * clickable starter prompt chips when the factory has 0 runs (filling the box without sending).
 */
export function FactorySessionPage({
  factory,
  workspace,
}: {
  factory: Factory;
  workspace: MyWorkspace;
}) {
  const id = useId();
  const box = useRef<HTMLTextAreaElement>(null);
  const [text, setText] = useFactorySessionDraft(workspace.id, factory.id);
  const { state, send: sendStart, clearProblem } = useFactorySessionStart(workspace.id, factory);
  const { sending, problem } = state;
  const { parsed, modelKeys, connections, sessionOptions, hasRuns, refreshAfterFix } =
    useSessionReadiness(workspace.id, factory.id);
  const { pending: pendingReturn, clear: clearPendingReturn } = useDashboardGitHubReturn();
  const gitHubReturn =
    pendingReturn?.kind === 'factory-session' &&
    pendingReturn.workspaceId === workspace.id &&
    pendingReturn.factoryId === factory.id
      ? pendingReturn.returned
      : null;

  const readiness = evaluateFactorySessionReadiness({
    parsed,
    modelKeys,
    connections,
    sessionOptions,
  });
  const choosingGitHub = gitHubReturn?.kind === 'choose';
  const gitHubReturnNotice =
    gitHubReturn?.kind === 'ended' && !isSuccess(gitHubReturn.result) ? gitHubReturn.result : null;
  const blocked = readiness.blocker !== null;
  const showAmberStrip =
    readiness.blocker !== null &&
    !(choosingGitHub && readiness.blocker.kind === 'github-not-connected');
  const blank = isBlankMessage(text);
  const placeholder = messagePlaceholder(factory.name);
  const prompts = hasRuns === false ? starterPromptsOf(parsed) : [];

  // The keyboard starts in the box, the caret after what was held: the person came here to write.
  useEffect(() => {
    const element = box.current;
    if (!element) return;
    element.focus();
    element.setSelectionRange(element.value.length, element.value.length);
  }, []);

  // The box grows with its text, up to `BOX_MAX_HEIGHT`, then scrolls.
  // biome-ignore lint/correctness/useExhaustiveDependencies: the text is what changes its height.
  useLayoutEffect(() => {
    const element = box.current;
    if (!element) return;
    element.style.height = 'auto';
    element.style.height = `${Math.min(element.scrollHeight, BOX_MAX_HEIGHT)}px`;
  }, [text]);

  async function send() {
    // The store sends one start at a time for the factory, however many presses reach it.
    if (blank || sending || blocked) return;
    const outcome = await sendStart(text);
    if (outcome === 'opened' || outcome === 'started') {
      clearInvitedWorkspace(workspace.id);
      return;
    }
    // The keyboard goes back to the box, with the text kept, to fix it or send it again.
    if (outcome === 'refused') box.current?.focus();
  }

  function onKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (event.key !== 'Enter' || event.shiftKey || event.nativeEvent.isComposing) return;
    // 229 is what a browser reports while an input method composes, before `isComposing` says so.
    if (event.keyCode === 229) return;
    event.preventDefault();
    void send();
  }

  function pickStarterPrompt(prompt: string) {
    setText(prompt);
    clearProblem();
    queueMicrotask(() => {
      const element = box.current;
      if (!element) return;
      element.focus();
      element.setSelectionRange(prompt.length, prompt.length);
    });
  }

  return (
    <div className="factory-session">
      <header className="factory-session-identity">
        <FactoryTile factory={factory} size={40} />
        <div className="factory-session-identity-text">
          <h1 className="factory-session-name">{factory.name}</h1>
          {parsed?.summary && <p className="factory-session-summary">{parsed.summary}</p>}
        </div>
      </header>

      <div className="factory-session-stack">
        {gitHubReturnNotice !== null && (
          <div className="factory-session-github-return">
            <Notice
              good={false}
              message={messageForGitHubResult(gitHubReturnNotice)}
              onDismiss={clearPendingReturn}
            />
          </div>
        )}

        {choosingGitHub && gitHubReturn?.kind === 'choose' && (
          <div className="factory-session-github-return">
            <GitHubAccountChooser
              workspaceId={workspace.id}
              choice={gitHubReturn.choice}
              onBeforeInstallElsewhere={() =>
                saveGitHubReturnIntent({
                  kind: 'factory-session',
                  workspaceId: workspace.id,
                  factoryId: factory.id,
                })
              }
              onConnected={() => {
                clearPendingReturn();
                void refreshAfterFix();
              }}
              onDismiss={clearPendingReturn}
            />
          </div>
        )}

        {showAmberStrip && readiness.blocker !== null && (
          <ReadinessFixStrip
            blocker={readiness.blocker}
            factory={factory}
            workspace={workspace}
            onFixed={refreshAfterFix}
          />
        )}

        <form
          className="factory-session-composer"
          noValidate
          onSubmit={(event: FormEvent<HTMLFormElement>) => {
            event.preventDefault();
            void send();
          }}
        >
          <div
            className="factory-session-box"
            data-sending={sending || undefined}
            data-attached={showAmberStrip || undefined}
          >
            <label className="sr-only" htmlFor={`${id}-message`}>
              {placeholder}
            </label>
            <textarea
              ref={box}
              id={`${id}-message`}
              className="factory-session-input"
              rows={3}
              value={text}
              placeholder={placeholder}
              aria-invalid={problem ? true : undefined}
              aria-describedby={problem ? `${id}-problem` : undefined}
              readOnly={sending}
              onChange={(event) => {
                setText(event.target.value);
                clearProblem();
              }}
              onKeyDown={onKeyDown}
            />
            <div className="factory-session-foot">
              <span className="factory-session-private" title={PRIVATE_TITLE}>
                <Lock size={12} aria-hidden="true" />
                {PRIVATE_CHIP}
              </span>
              <span className="factory-session-note">{NEW_SESSION_NOTE}</span>
              <button
                type="submit"
                className="factory-session-send"
                aria-label={SEND_WORDS}
                title={sending ? SENDING_WORDS : SEND_WORDS}
                disabled={blank || sending || blocked}
              >
                <ArrowUp size={16} aria-hidden="true" />
              </button>
            </div>
          </div>
          <span className="sr-only" role="status">
            {sending ? SENDING_WORDS : ''}
          </span>
          {problem && (
            <p id={`${id}-problem`} className="error factory-session-problem" role="alert">
              {problem}
            </p>
          )}
        </form>

        <ul className="factory-session-facts" aria-label="Session readiness">
          {readiness.facts.map((fact) => (
            <li
              key={fact.id}
              className="factory-session-fact"
              data-blocked={fact.blocked ? '' : undefined}
            >
              {fact.text}
            </li>
          ))}
        </ul>
      </div>

      {prompts.length > 0 && (
        <section className="factory-session-starters" aria-labelledby={`${id}-starters-label`}>
          <span id={`${id}-starters-label`} className="factory-session-starters-label">
            Try asking {factory.name}
          </span>
          <div className="factory-session-starter-list">
            {prompts.map((prompt) => (
              <button
                key={prompt}
                type="button"
                className="factory-session-starter"
                onClick={() => pickStarterPrompt(prompt)}
              >
                <span>{prompt}</span>
                <ArrowRight
                  size={13}
                  aria-hidden="true"
                  className="factory-session-starter-arrow"
                />
              </button>
            ))}
          </div>
        </section>
      )}
    </div>
  );
}

/**
 * Attached amber readiness strip above the composer when a blocking prerequisite stands.
 * Lets workspace owners/admins fix a missing model key inline or launch GitHub connect in a new
 * tab; tells members plainly who to ask.
 */
function ReadinessFixStrip({
  blocker,
  factory,
  workspace,
  onFixed,
}: {
  blocker: SessionBlocker;
  factory: Factory;
  workspace: MyWorkspace;
  onFixed: () => Promise<void>;
}) {
  const [keyPanelOpen, setKeyPanelOpen] = useState(false);
  const [checking, setChecking] = useState(false);

  const words = sessionBlockerWords(blocker, factory.name);

  return (
    <div className="factory-session-strip" role="status">
      <div className="factory-session-strip-row">
        <span className="factory-session-strip-message">
          <TriangleAlert size={14} aria-hidden="true" className="factory-session-strip-icon" />
          <span>{words}</span>
        </span>
        <div className="factory-session-strip-actions">
          {blocker.kind === 'missing-model-key' && blocker.canManage && blocker.configured && (
            <button
              type="button"
              className="button factory-session-strip-btn"
              aria-expanded={keyPanelOpen}
              onClick={() => setKeyPanelOpen((open) => !open)}
            >
              {keyPanelOpen ? 'Close' : `Add ${MODEL_KEY_WORDS[blocker.harness].label} key`}
            </button>
          )}
          {blocker.kind === 'github-not-connected' && blocker.canManage && blocker.configured && (
            <ConnectGitHubAction workspaceId={workspace.id} factoryId={factory.id} />
          )}
          {blocker.kind === 'repository-not-covered' && blocker.canManage && (
            <>
              {blocker.settingsUrl ? (
                <a
                  className="button factory-session-strip-btn"
                  href={blocker.settingsUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                >
                  Choose repositories
                  <ArrowUpRight size={13} aria-hidden="true" />
                </a>
              ) : (
                <a
                  className="button factory-session-strip-btn"
                  href={hashOfConnectionPage('github')}
                >
                  Open GitHub settings
                </a>
              )}
              <a
                className="factory-session-strip-link"
                href={hashOfFactoryPage(factory.id, 'definition')}
              >
                Edit factory.yml
              </a>
            </>
          )}
          {blocker.kind === 'no-orchestrator' && (
            <a
              className="button factory-session-strip-btn"
              href={hashOfFactoryPage(factory.id, 'definition')}
            >
              Open factory definition
            </a>
          )}
          {(blocker.kind === 'no-runner' || blocker.kind === 'harness-not-offered') && (
            <button
              type="button"
              className="button factory-session-strip-btn"
              disabled={checking}
              onClick={() => {
                setChecking(true);
                void onFixed().then(() => setChecking(false));
              }}
            >
              {checking ? 'Checking…' : 'Check again'}
            </button>
          )}
        </div>
      </div>

      {blocker.kind === 'missing-model-key' &&
        blocker.canManage &&
        blocker.configured &&
        keyPanelOpen && (
          <InlineKeyFix
            workspaceId={workspace.id}
            harness={blocker.harness}
            onSaved={async () => {
              setKeyPanelOpen(false);
              await onFixed();
            }}
          />
        )}
    </div>
  );
}

/** Sealed inline key entry inside the amber strip: clears immediately on submit, never stored. */
function InlineKeyFix({
  workspaceId,
  harness,
  onSaved,
}: {
  workspaceId: string;
  harness: Harness;
  onSaved: () => Promise<void>;
}) {
  const inputId = useId();
  const inputRef = useRef<HTMLInputElement>(null);
  const [value, setValue] = useState('');
  const [pending, setPending] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  useEffect(() => {
    inputRef.current?.focus();
  }, []);

  async function save() {
    if (pending || value.trim() === '') return;
    setPending(true);
    setProblem(null);
    const sent = value;
    setValue('');
    const answer = await modelKeysService.set({ id: workspaceId }, harness, sent);
    if (answer.kind === 'saved') {
      await onSaved();
    } else if (answer.kind === 'invalid') {
      setProblem(MODEL_KEY_PROBLEM_WORDS[answer.problem]);
    } else {
      setProblem(modelKeyFailureWords(answer));
    }
    setPending(false);
    inputRef.current?.focus();
  }

  return (
    <div className="factory-session-inline-key">
      <div className="factory-session-inline-key-row">
        <label className="sr-only" htmlFor={inputId}>
          API key for {MODEL_KEY_WORDS[harness].label}
        </label>
        <input
          ref={inputRef}
          id={inputId}
          type="password"
          className="input factory-session-inline-key-input"
          placeholder={harness === 'claude' ? 'sk-ant-…' : 'sk-…'}
          autoComplete="off"
          data-1p-ignore
          data-lpignore="true"
          data-bwignore
          spellCheck={false}
          value={value}
          readOnly={pending}
          aria-invalid={problem !== null || undefined}
          onChange={(event) => {
            setValue(event.target.value);
            setProblem(null);
          }}
          onKeyDown={(event) => {
            if (event.key !== 'Enter' || event.nativeEvent.isComposing) return;
            event.preventDefault();
            void save();
          }}
        />
        <button
          type="button"
          className="button primary factory-session-strip-btn"
          disabled={pending || value.trim() === ''}
          onClick={() => void save()}
        >
          {pending ? 'Saving…' : 'Save key'}
        </button>
      </div>
      <p className="factory-session-inline-key-hint">
        {MODEL_KEY_WORDS[harness].words}. Kept sealed for this workspace, never shown again.
      </p>
      {problem && (
        <p className="error factory-session-problem" role="alert">
          {problem}
        </p>
      )}
    </div>
  );
}

/** Same-tab GitHub connect button inside the readiness strip, saving return intent first. */
function ConnectGitHubAction({
  workspaceId,
  factoryId,
}: {
  workspaceId: string;
  factoryId: string;
}) {
  const [connecting, setConnecting] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);

  async function connect() {
    if (connecting) return;
    setConnecting(true);
    setFailure(null);
    const answer = await startGitHubConnect({ id: workspaceId });
    if (answer.kind === 'started') {
      saveGitHubReturnIntent({ kind: 'factory-session', workspaceId, factoryId });
      goToGitHub(answer.url);
      return;
    }
    setFailure(
      answer.kind === 'signed-out' ? messageForRefusal(answer) : messageForConnectFailure(answer),
    );
    setConnecting(false);
  }

  return (
    <>
      <button
        type="button"
        className="button factory-session-strip-btn"
        disabled={connecting}
        aria-busy={connecting || undefined}
        onClick={() => void connect()}
      >
        {connecting ? (
          <LoaderCircle className="connections-spin" size={13} aria-hidden="true" />
        ) : (
          <ServiceMark service="github" size={13} />
        )}
        {connecting ? 'Opening GitHub…' : 'Connect GitHub'}
      </button>
      {failure && (
        <p className="error factory-session-problem" role="alert">
          {failure}
        </p>
      )}
    </>
  );
}
