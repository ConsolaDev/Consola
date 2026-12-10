import { ArrowRight, Check, LoaderCircle, Plug, Users } from 'lucide-react';
import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { messageForConnectFailure, messageForGitHubResult } from '../domain/connectionMessages';
import { afterQuietRead, isSuccess, refreshesOnShow } from '../domain/connections';
import type { ConnectionsState } from '../domain/connections';
import { hashOfConnectionPage } from '../domain/connectionsCatalogue';
import type { TemplatesAnswer } from '../domain/factories';
import { hashOfFactoryPage, hashOfFactorySettings } from '../domain/factoryNav';
import { SCRATCH } from '../domain/factoryOnboarding';
import { accountsWords } from '../domain/factoryOnboardingMessages';
import { repositoriesOf } from '../domain/factoryOnboardingView';
import { MCPS_SECTION_ID } from '../domain/mcpConnections';
import { MODEL_KEY_HARNESSES, MODEL_KEY_PROBLEM_WORDS, MODEL_KEY_WORDS } from '../domain/modelKeys';
import type { ModelKeyHarness, ModelKeys } from '../domain/modelKeys';
import { messageForRefusal } from '../domain/refusal';
import { hashOfSection } from '../domain/sections';
import { hashOfSettingsPage } from '../domain/settings';
import type { MyWorkspace } from '../domain/workspace';
import { loadConnections, startGitHubConnect } from '../services/api';
import { factoriesService } from '../services/factories';
import { goToGitHub } from '../services/gitHubRedirect';
import { modelKeysService } from '../services/modelKeys';
import type { ModelKeyFailure } from '../services/modelKeys';
import { saveGitHubReturnIntent } from '../services/onboardingStore';
import { onPageVisibilityChange } from '../services/pageVisibility';
import { Notice } from './ConnectionParts';
import { useHeldFactories } from './factoriesContext';
import { TemplateTile } from './FactoryOnboardingParts';
import { GitHubAccountChooser } from './GitHubAccountChooser';
import { useDashboardGitHubReturn } from './gitHubReturnContext';
import { ServiceMark } from './serviceMarks';

function keyFailureWords(failure: ModelKeyFailure): string {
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
 * Live-derived Setup Hub shown on Overview while the workspace has 0 runs (unless dismissed).
 * Auto-retires automatically as soon as the workspace has at least one run.
 *
 * Rows:
 * 1. Create your first factory (shows inline template quick-launch rows when 0 factories exist)
 * 2. Connect GitHub (new-tab connect with auto-refresh on tab return for owners/admins)
 * 3. Add a model key (inline sealed harness + key input for owners/admins)
 * 4. Start your first session (lights up primary CTA once >= 1 factory and a model key exist)
 */
export function OverviewSetupHub({
  workspace,
  onDismiss,
}: {
  workspace: MyWorkspace;
  onDismiss: () => void;
}) {
  const headingId = useId();
  const { state: factoriesState, create } = useHeldFactories();
  const { pending: pendingReturn, clear: clearPendingReturn } = useDashboardGitHubReturn();
  const gitHubReturn =
    pendingReturn?.kind === 'overview-hub' && pendingReturn.workspaceId === workspace.id
      ? pendingReturn.returned
      : null;
  const factories = factoriesState?.kind === 'listed' ? factoriesState.factories : [];
  const firstFactory = factories[0] ?? null;

  const [connections, setConnections] = useState<ConnectionsState | null>(null);
  const [modelKeys, setModelKeys] = useState<ModelKeys | null>(null);
  const [templates, setTemplates] = useState<TemplatesAnswer | null>(null);
  const [inlineKeyOpen, setInlineKeyOpen] = useState(false);

  const connectionsAsked = useRef(0);
  const connectionsReadAt = useRef<number | null>(null);

  const readConnections = useCallback(
    async (quiet: boolean) => {
      const asked = ++connectionsAsked.current;
      connectionsReadAt.current = Date.now();
      const read = await loadConnections({ id: workspace.id });
      if (asked !== connectionsAsked.current) return;
      setConnections((shown) => (quiet ? afterQuietRead(shown, read) : read));
    },
    [workspace.id],
  );

  const readKeys = useCallback(async () => {
    const read = await modelKeysService.load({ id: workspace.id });
    if (read.kind === 'loaded') setModelKeys(read.keys);
  }, [workspace.id]);

  useEffect(() => {
    let live = true;
    const asked = ++connectionsAsked.current;
    connectionsReadAt.current = Date.now();
    void loadConnections({ id: workspace.id }).then((read) => {
      if (live && asked === connectionsAsked.current) setConnections(read);
    });
    void modelKeysService.load({ id: workspace.id }).then((read) => {
      if (live && read.kind === 'loaded') setModelKeys(read.keys);
    });
    return () => {
      live = false;
    };
  }, [workspace.id]);

  // Only fetch templates when 0 factories exist so we can show inline quick-launch rows.
  const needsTemplates = factoriesState?.kind === 'listed' && factories.length === 0;
  useEffect(() => {
    if (!needsTemplates) return;
    let live = true;
    void factoriesService.loadTemplates({ id: workspace.id }).then((answer) => {
      if (live) setTemplates(answer);
    });
    return () => {
      live = false;
    };
  }, [needsTemplates, workspace.id]);

  useEffect(
    () =>
      onPageVisibilityChange((visible) => {
        if (!visible) return;
        if (refreshesOnShow(connectionsReadAt.current, Date.now())) void readConnections(true);
        void readKeys();
      }),
    [readConnections, readKeys],
  );

  const loadedConnections = connections?.kind === 'loaded' ? connections.connections : null;
  const installations = loadedConnections?.github.installations ?? [];
  const githubConnected = installations.length > 0;
  const repoCount = loadedConnections ? repositoriesOf(loadedConnections).repositories.length : 0;
  const canManageConnections = loadedConnections?.canManage ?? workspace.canManage;
  const githubConfigured = loadedConnections?.github.configured ?? true;

  const setKey = modelKeys?.keys.find((entry) => entry.state === 'set') ?? null;
  const hasKey = setKey !== null;
  const canManageKeys = modelKeys?.canManage ?? workspace.canManage;
  const keysConfigured = modelKeys?.configured ?? true;

  const step1Done = firstFactory !== null;
  const step2Done = githubConnected;
  const step3Done = hasKey;
  const step4Done = false;
  const completedCount = [step1Done, step2Done, step3Done, step4Done].filter(Boolean).length;

  const listedTemplates = templates?.kind === 'listed' ? templates.templates : [];
  const templateChoices = [
    ...listedTemplates.map((template) => ({
      id: template.id,
      name: template.name,
      summary: template.summary,
    })),
    { id: SCRATCH.id, name: SCRATCH.name, summary: SCRATCH.summary },
  ];

  return (
    <section className="setup-hub" aria-labelledby={headingId}>
      <div className="setup-hub-head">
        <div>
          <h2 id={headingId} className="setup-hub-title">
            Get {workspace.name} ready
          </h2>
          <p className="setup-hub-sub">
            Complete these steps to run your first cloud agent session. You can dismiss this
            anytime.
          </p>
        </div>
        <div className="setup-hub-progress">
          <div className="setup-meter" aria-hidden="true">
            {[
              { id: 'factory', done: step1Done },
              { id: 'github', done: step2Done },
              { id: 'key', done: step3Done },
              { id: 'session', done: step4Done },
            ].map((segment) => (
              <span key={segment.id} className={segment.done ? 'done' : undefined} />
            ))}
          </div>
          <span className="setup-hub-count">
            <span className="sr-only">Setup progress: </span>
            {completedCount}/4
          </span>
          <button type="button" className="setup-quiet-btn" onClick={onDismiss}>
            Dismiss
          </button>
        </div>
      </div>

      {/* Row 1: Create your first factory */}
      <div className="setup-row" data-done={step1Done || undefined}>
        <span className={`setup-check ${step1Done ? 'done' : 'active'}`} aria-hidden="true">
          {step1Done ? <Check size={12} /> : '1'}
        </span>
        <div className="setup-row-main">
          <div className="setup-row-title">
            {firstFactory ? `Factory created: ${firstFactory.name}` : 'Create your first factory'}
          </div>
          <p className="setup-row-desc">
            {firstFactory
              ? 'Defined as plain files you can edit anytime.'
              : 'Pick a template to jump straight in, or start from scratch.'}
          </p>
        </div>
        <div className="setup-row-action">
          {firstFactory && (
            <button type="button" className="setup-quiet-btn" onClick={() => create()}>
              Add another
            </button>
          )}
        </div>
        {!firstFactory && factoriesState?.kind === 'listed' && (
          <div className="setup-inline-templates">
            {templateChoices.map((choice) => (
              <button
                key={choice.id}
                type="button"
                className="setup-tpl-row"
                onClick={() => create({ templateId: choice.id })}
              >
                <TemplateTile id={choice.id} size={24} />
                <span className="setup-tpl-text">
                  <span className="setup-tpl-name">{choice.name}</span>
                  <span className="setup-tpl-summary">{choice.summary}</span>
                </span>
                <span className="setup-tpl-use">
                  Use
                  <ArrowRight size={12} aria-hidden="true" />
                </span>
              </button>
            ))}
          </div>
        )}
      </div>

      {/* Row 2: Connect GitHub */}
      <div className="setup-row" data-done={step2Done || undefined}>
        <span
          className={`setup-check ${step2Done ? 'done' : step1Done ? 'active' : ''}`}
          aria-hidden="true"
        >
          {step2Done ? <Check size={12} /> : '2'}
        </span>
        <div className="setup-row-main">
          <div className="setup-row-title">
            {step2Done
              ? `GitHub ${accountsWords(installations.map((each) => each.account.login)).toLowerCase()}`
              : 'Connect GitHub'}
          </div>
          <p className="setup-row-desc">
            {step2Done
              ? `${repoCount} ${repoCount === 1 ? 'repository' : 'repositories'} available for sandboxes.`
              : !githubConfigured
                ? 'GitHub isn’t set up on this server.'
                : canManageConnections
                  ? 'Install the GitHub App so runs can read your code and open pull requests.'
                  : 'Ask a workspace owner or admin to connect GitHub.'}
          </p>
        </div>
        <div className="setup-row-action">
          {step2Done ? (
            <a className="setup-quiet-btn" href={hashOfConnectionPage('github')}>
              Configure
            </a>
          ) : !githubConfigured ? (
            <span className="setup-badge">Not set up</span>
          ) : canManageConnections ? (
            <HubConnectGitHub workspaceId={workspace.id} />
          ) : (
            <span className="setup-badge">Ask an owner or admin</span>
          )}
        </div>
        {gitHubReturn?.kind === 'ended' && !isSuccess(gitHubReturn.result) && (
          <div className="setup-inline-github">
            <Notice
              good={false}
              message={messageForGitHubResult(gitHubReturn.result)}
              onDismiss={clearPendingReturn}
            />
          </div>
        )}
        {!step2Done && gitHubReturn?.kind === 'choose' && (
          <div className="setup-inline-github">
            <GitHubAccountChooser
              workspaceId={workspace.id}
              choice={gitHubReturn.choice}
              onBeforeInstallElsewhere={() =>
                saveGitHubReturnIntent({ kind: 'overview-hub', workspaceId: workspace.id })
              }
              onConnected={() => {
                clearPendingReturn();
                void readConnections(false);
              }}
              onDismiss={clearPendingReturn}
            />
          </div>
        )}
      </div>

      {/* Row 3: Add a model key */}
      <div className="setup-row" data-done={step3Done || undefined}>
        <span
          className={`setup-check ${step3Done ? 'done' : step1Done && step2Done ? 'active' : ''}`}
          aria-hidden="true"
        >
          {step3Done ? <Check size={12} /> : '3'}
        </span>
        <div className="setup-row-main">
          <div className="setup-row-title">
            {setKey ? `${MODEL_KEY_WORDS[setKey.harness].label} API key set` : 'Add a model key'}
          </div>
          <p className="setup-row-desc">
            {setKey
              ? 'Sealed for this workspace. Sandboxes run on your key.'
              : !keysConfigured
                ? 'Model keys are off on this server.'
                : canManageKeys
                  ? 'Add an Anthropic (Claude Code) or OpenAI (Codex) key so sandboxes can run.'
                  : 'Ask a workspace owner or admin to add a model key in Settings.'}
          </p>
          {!step3Done && canManageKeys && keysConfigured && inlineKeyOpen && (
            <HubInlineKey
              workspaceId={workspace.id}
              onSaved={async () => {
                setInlineKeyOpen(false);
                await readKeys();
              }}
            />
          )}
        </div>
        <div className="setup-row-action">
          {step3Done ? (
            <a className="setup-quiet-btn" href={hashOfSettingsPage('model-keys')}>
              Manage
            </a>
          ) : !keysConfigured ? (
            <span className="setup-badge">Not set up</span>
          ) : canManageKeys ? (
            <button
              type="button"
              className="button setup-row-btn"
              aria-expanded={inlineKeyOpen}
              onClick={() => setInlineKeyOpen((open) => !open)}
            >
              {inlineKeyOpen ? 'Close' : 'Add key'}
            </button>
          ) : (
            <span className="setup-badge">Ask an owner or admin</span>
          )}
        </div>
      </div>

      {/* Row 4: Start your first session */}
      <div className="setup-row" data-done={step4Done || undefined}>
        <span
          className={`setup-check ${step1Done && step3Done ? 'active' : ''}`}
          aria-hidden="true"
        >
          4
        </span>
        <div className="setup-row-main">
          <div className="setup-row-title">Start your first session</div>
          <p className="setup-row-desc">
            {firstFactory && step3Done
              ? `Send a first prompt to ${firstFactory.name} and watch the sandbox run live.`
              : 'Ready once you have a factory and a model key.'}
          </p>
        </div>
        <div className="setup-row-action">
          {firstFactory ? (
            <a
              className={`button setup-row-btn${step3Done ? ' primary' : ''}`}
              href={hashOfFactoryPage(firstFactory.id, 'session')}
            >
              Start session
              <ArrowRight size={13} aria-hidden="true" />
            </a>
          ) : (
            <button type="button" className="button setup-row-btn" disabled>
              Start session
              <ArrowRight size={13} aria-hidden="true" />
            </button>
          )}
        </div>
      </div>

      <div className="setup-hub-foot">
        <span className="setup-hub-foot-label">Optional:</span>
        <a className="setup-foot-link" href={hashOfSettingsPage('members')}>
          <Users size={13} aria-hidden="true" />
          Invite teammates
        </a>
        <a
          className="setup-foot-link"
          href={
            firstFactory
              ? hashOfFactorySettings(firstFactory.id, 'slack')
              : hashOfConnectionPage('slack')
          }
        >
          <ServiceMark service="slack" size={13} />
          Connect Slack
        </a>
        <a className="setup-foot-link" href={hashOfSection(MCPS_SECTION_ID)}>
          <Plug size={13} aria-hidden="true" />
          Add MCP servers
        </a>
      </div>
    </section>
  );
}

/** Same-tab GitHub connect button inside Setup Hub Row 2, saving return intent first. */
function HubConnectGitHub({ workspaceId }: { workspaceId: string }) {
  const [connecting, setConnecting] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);

  async function connect() {
    if (connecting) return;
    setConnecting(true);
    setFailure(null);
    const answer = await startGitHubConnect({ id: workspaceId });
    if (answer.kind === 'started') {
      saveGitHubReturnIntent({ kind: 'overview-hub', workspaceId });
      goToGitHub(answer.url);
      return;
    }
    setFailure(
      answer.kind === 'signed-out' ? messageForRefusal(answer) : messageForConnectFailure(answer),
    );
    setConnecting(false);
  }

  return (
    <div className="setup-gh-actions">
      <button
        type="button"
        className="button setup-row-btn"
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
        <p className="error setup-inline-error" role="alert">
          {failure}
        </p>
      )}
    </div>
  );
}

/** Inline sealed key entry inside Setup Hub Row 3: clears immediately on submit, never stored. */
function HubInlineKey({
  workspaceId,
  onSaved,
}: {
  workspaceId: string;
  onSaved: () => Promise<void>;
}) {
  const inputId = useId();
  const [harness, setHarness] = useState<ModelKeyHarness>('claude');
  const [value, setValue] = useState('');
  const [pending, setPending] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);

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
      setProblem(keyFailureWords(answer));
    }
    setPending(false);
    inputRef.current?.focus();
  }

  return (
    <div className="setup-inline-key">
      <div className="setup-inline-key-tabs">
        {MODEL_KEY_HARNESSES.map((each) => (
          <button
            key={each}
            type="button"
            aria-pressed={harness === each}
            className="setup-harness-pill"
            data-active={harness === each || undefined}
            onClick={() => {
              setHarness(each);
              setProblem(null);
              inputRef.current?.focus();
            }}
          >
            {MODEL_KEY_WORDS[each].label}
          </button>
        ))}
      </div>
      <div className="setup-inline-key-row">
        <label className="sr-only" htmlFor={inputId}>
          API key for {MODEL_KEY_WORDS[harness].label}
        </label>
        <input
          ref={inputRef}
          id={inputId}
          type="password"
          className="input setup-inline-key-input"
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
          className="button primary setup-row-btn"
          disabled={pending || value.trim() === ''}
          onClick={() => void save()}
        >
          {pending ? 'Saving…' : 'Save'}
        </button>
      </div>
      {problem && (
        <p className="error setup-inline-error" role="alert">
          {problem}
        </p>
      )}
    </div>
  );
}
