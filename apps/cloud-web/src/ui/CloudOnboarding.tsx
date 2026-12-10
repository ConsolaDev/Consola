import { Popover, Tabs } from '@radix-ui/themes';
import { ArrowRight } from 'lucide-react';
import { useCallback, useEffect, useId, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { DECLINE, inviteRowWords, JOIN } from '../domain/inviteMessages';
import type { MyInvitation } from '../domain/invites';
import type { Me } from '../domain/me';
import {
  messagesForCreateRefusal,
  messagesForWorkspaceProblems,
  SLUG_HINT,
} from '../domain/messages';
import type { WorkspaceFormMessages } from '../domain/messages';
import { ACTION_WORDS } from '../domain/factoryOnboardingMessages';
import { hashOfSection } from '../domain/sections';
import type { Team } from '../domain/teams';
import { checkNewWorkspace, NEW_DRAFT, withName, withSlug } from '../domain/workspace';
import type { MyWorkspace, WorkspaceDraft, WorkspaceProblem } from '../domain/workspace';
import { iconsMatching, WORKSPACE_EMOJIS, WORKSPACE_SYMBOLS } from '../domain/workspaceIcons';
import type { WorkspaceIcon as IconId } from '../domain/workspaceIcons';
import { createWorkspace, setWorkspaceIcon } from '../services/api';
import { factoriesService } from '../services/factories';
import {
  clearActiveCloudOnboarding,
  clearGitHubReturnIntent,
  saveActiveCloudOnboarding,
  saveGitHubReturnIntent,
} from '../services/onboardingStore';
import type { OnboardingDraftSnapshot } from '../services/onboardingStore';
import { BrandMark } from './BrandMark';
import { FactoryOnboardingFlow } from './FactoryOnboarding';
import type { OnboardingResume } from './FactoryOnboarding';
import { SignOutButton } from './SignOutButton';
import { useInviteAnswers } from './useInviteAnswers';
import { WorkspaceIcon } from './WorkspaceIcon';
import './GeneralPage.css';
import './CloudOnboarding.css';

function problemsOf(draft: WorkspaceDraft): WorkspaceProblem[] {
  const checked = checkNewWorkspace(draft);
  return checked.ok ? [] : checked.problems;
}

/**
 * Full-canvas split-pane first-run onboarding for a signed-in person with 0 workspaces.
 *
 * Step 1 sets up the workspace (prioritizing any pending invitations at the top, offering an
 * optional workspace icon popover, and tucking the URL slug behind an Edit toggle that auto-opens
 * on slug errors) beside a live miniature Consola Cloud shell preview. Creating the workspace
 * flows seamlessly into Steps 2 to 5 using the shared `FactoryOnboardingFlow` (`mode:
 * 'workspace-onboarding'`), with `Skip to workspace` always one click away.
 */
export function CloudOnboarding({
  me,
  invites,
  workspace,
  initialTeams = [],
  initialResume = null,
  onWorkspaceCreated,
  onJoinedInvite,
  onFinish,
  onReload,
}: {
  me: Me;
  invites: MyInvitation[] | null;
  /** Newly created workspace while staying on the full-canvas flow, or null on Step 1. */
  workspace: MyWorkspace | null;
  /** Pre-loaded teams when resuming full-canvas onboarding after a same-tab redirect. */
  initialTeams?: Team[];
  /** Restored step/draft and GitHub callback outcome when returning from GitHub OAuth. */
  initialResume?: OnboardingResume | null;
  /** Called right after Step 1 creates the first workspace so App stays in onboarding. */
  onWorkspaceCreated: (workspace: MyWorkspace) => void;
  /** Called after accepting a pending invitation so App reloads into the joined workspace. */
  onJoinedInvite: () => Promise<void>;
  /** Finishes onboarding and enters the dashboard, optionally opening `destination`. */
  onFinish: (destination: string | null) => Promise<void>;
  /** Reloads account state (e.g. if a call discovered the session signed out). */
  onReload: () => Promise<void>;
}) {
  const flowHeadingId = useId();
  const [teams, setTeams] = useState<Team[]>(initialTeams);

  useEffect(() => {
    if (workspace === null || initialTeams.length > 0) return;
    let live = true;
    void factoriesService.loadFactories(workspace).then((read) => {
      if (live && read.kind === 'listed') setTeams(read.teams);
    });
    return () => {
      live = false;
    };
  }, [workspace, initialTeams.length]);

  async function refreshTeams(target: MyWorkspace) {
    const read = await factoriesService.loadFactories(target);
    if (read.kind === 'listed') setTeams(read.teams);
  }

  async function handleWorkspaceCreated(created: MyWorkspace) {
    const read = await factoriesService.loadFactories(created);
    const loadedTeams = read.kind === 'listed' ? read.teams : [];
    setTeams(loadedTeams);
    saveActiveCloudOnboarding({
      workspaceId: created.id,
      step: 'goal',
      originId: null,
      factoryName: '',
      nameEdited: false,
      teamId: loadedTeams.length === 1 ? (loadedTeams[0]?.id ?? null) : null,
      harness: 'claude',
      repositories: [],
    });
    onWorkspaceCreated(created);
  }

  const workspaceId = workspace?.id ?? null;
  const persistSnapshot = useCallback(
    (snapshot: OnboardingDraftSnapshot) => {
      if (workspaceId === null) return;
      saveActiveCloudOnboarding({ workspaceId, ...snapshot });
    },
    [workspaceId],
  );

  const beforeGitHubConnect = useCallback(
    (snapshot: OnboardingDraftSnapshot) => {
      if (workspaceId === null) return;
      saveActiveCloudOnboarding({ workspaceId, ...snapshot });
      saveGitHubReturnIntent({ kind: 'cloud-onboarding', workspaceId });
    },
    [workspaceId],
  );

  function exitOnboarding(destination: string | null) {
    clearActiveCloudOnboarding();
    clearGitHubReturnIntent();
    void onFinish(destination);
  }

  if (workspace === null) {
    return (
      <main className="co-canvas">
        <title>Set up your workspace · Consola Cloud</title>
        <WorkspaceStep
          me={me}
          invites={invites}
          onCreated={handleWorkspaceCreated}
          onJoinedInvite={onJoinedInvite}
          onSignedOut={onReload}
        />
      </main>
    );
  }

  return (
    <main className="co-canvas" aria-labelledby={flowHeadingId}>
      <title>{`Set up ${workspace.name} · Consola Cloud`}</title>
      <FactoryOnboardingFlow
        key={workspace.id}
        teams={teams}
        workspace={workspace}
        initialResume={initialResume}
        firstRun
        mode="workspace-onboarding"
        headingId={flowHeadingId}
        topbar={({ step, busy }) => (
          <div className="co-top">
            <span className="co-brand">
              <span className="co-brand-mark">
                <BrandMark />
              </span>
              <span className="co-brand-text">{workspace.name}</span>
            </span>
            <button
              type="button"
              className="co-quiet-btn"
              disabled={busy}
              onClick={() => exitOnboarding(hashOfSection('overview'))}
            >
              {step === 'ready' ? ACTION_WORDS.goToOverview : ACTION_WORDS.skipToWorkspace}
            </button>
          </div>
        )}
        onSnapshotChange={persistSnapshot}
        onBeforeGitHubConnect={beforeGitHubConnect}
        onMade={() => {
          clearActiveCloudOnboarding();
          clearGitHubReturnIntent();
        }}
        onStale={() => refreshTeams(workspace)}
        onClose={(destination) => exitOnboarding(destination)}
      />
    </main>
  );
}

/** Step 1: Pending invitations (if any) + Workspace name, optional icon, tucked URL slug + live shell preview. */
function WorkspaceStep({
  me,
  invites,
  onCreated,
  onJoinedInvite,
  onSignedOut,
}: {
  me: Me;
  invites: MyInvitation[] | null;
  onCreated: (workspace: MyWorkspace) => Promise<void>;
  onJoinedInvite: () => Promise<void>;
  onSignedOut: () => Promise<void>;
}) {
  const id = useId();
  const [draft, setDraft] = useState<WorkspaceDraft>(NEW_DRAFT);
  const [icon, setIcon] = useState<IconId | null>(null);
  const [slugOpen, setSlugOpen] = useState(false);
  const [tried, setTried] = useState(false);
  const [messages, setMessages] = useState<WorkspaceFormMessages>({});
  const [pending, setPending] = useState(false);
  const nameInput = useRef<HTMLInputElement>(null);
  const slugInput = useRef<HTMLInputElement>(null);
  const inviteAnswers = useInviteAnswers(onJoinedInvite);

  function change(next: WorkspaceDraft) {
    setDraft(next);
    if (tried) setMessages(messagesForWorkspaceProblems(problemsOf(next)));
  }

  function refuse(next: WorkspaceFormMessages) {
    setMessages(next);
    if (next.slug) setSlugOpen(true);
    const field = next.name ? nameInput : next.slug ? slugInput : null;
    queueMicrotask(() => field?.current?.focus());
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending) return;
    setTried(true);
    const checked = checkNewWorkspace(draft);
    if (!checked.ok) {
      refuse(messagesForWorkspaceProblems(checked.problems));
      return;
    }
    setMessages({});
    setPending(true);
    const answer = await createWorkspace(checked.workspace);
    if (answer.kind === 'signed-out') {
      await onSignedOut();
      return;
    }
    if (answer.kind !== 'created') {
      setPending(false);
      refuse(messagesForCreateRefusal(answer));
      return;
    }
    let created = answer.workspace;
    if (icon !== null) {
      const iconAnswer = await setWorkspaceIcon(icon, created);
      if (iconAnswer.kind === 'changed') created = iconAnswer.workspace;
    }
    await onCreated(created);
  }

  const wsName = draft.name.trim() || 'Your workspace';
  const slugPreview = draft.slug || 'workspace';
  const hasInvites = invites !== null && invites.length > 0;
  const described = (...ids: Array<string | false>) => ids.filter(Boolean).join(' ') || undefined;

  return (
    <>
      <section className="co-left" aria-labelledby={`${id}-title`}>
        <div className="co-top">
          <span className="co-brand">
            <span className="co-brand-mark">
              <BrandMark />
            </span>
            <span className="co-brand-text">Consola Cloud</span>
          </span>
          <span className="co-top-end">
            <span className="co-signed-in">Signed in as {me.user.email}</span>
            <SignOutButton className="co-quiet-btn" />
          </span>
        </div>

        <form
          id={`${id}-form`}
          className="co-body co-body-center"
          noValidate
          onSubmit={(event) => void submit(event)}
        >
          <div className="co-body-inner">
            {hasInvites && (
              <>
                <section className="co-invite-priority" aria-label="Pending invitations">
                  <div className="co-invite-priority-label">
                    {invites.length === 1 ? 'Pending invitation' : 'Pending invitations'}
                  </div>
                  <ul className="co-invite-list">
                    {invites.map((invite) => (
                      <li key={invite.id} className="co-invite-row">
                        <span className="co-invite-icon">
                          <WorkspaceIcon
                            icon={invite.workspace.icon}
                            name={invite.workspace.name}
                            size={22}
                          />
                        </span>
                        <span className="co-invite-text">
                          <span className="co-invite-name">{invite.workspace.name}</span>
                          <span className="co-invite-detail">
                            {inviteRowWords(invite.senderName, invite.role)}
                          </span>
                        </span>
                        <span className="co-invite-actions">
                          <button
                            type="button"
                            className="button primary"
                            disabled={inviteAnswers.pendingId !== null || pending}
                            onClick={() => void inviteAnswers.answer(invite, 'join')}
                          >
                            {JOIN}
                          </button>
                          <button
                            type="button"
                            className="co-quiet-btn"
                            disabled={inviteAnswers.pendingId !== null || pending}
                            onClick={() => void inviteAnswers.answer(invite, 'decline')}
                          >
                            {DECLINE}
                          </button>
                        </span>
                      </li>
                    ))}
                  </ul>
                  {inviteAnswers.failure && (
                    <p className="fo-error" role="alert">
                      {inviteAnswers.failure}
                    </p>
                  )}
                </section>
                <p className="co-invite-or">Or start a new workspace of your own:</p>
              </>
            )}

            <h1 id={`${id}-title`} className="fo-title">
              Set up your workspace
            </h1>
            <p className="fo-lede">
              A workspace holds your team’s factories, GitHub connection, and cloud runs. Make one
              for a company, a team, or just you.
            </p>

            <div className="field">
              <label className="label" htmlFor={`${id}-name`}>
                Workspace name
              </label>
              <div className="co-ws-name-row">
                <DraftIconPicker
                  icon={icon}
                  workspaceName={draft.name}
                  disabled={pending}
                  onPick={setIcon}
                />
                <input
                  ref={nameInput}
                  id={`${id}-name`}
                  className="fo-input"
                  type="text"
                  value={draft.name}
                  placeholder="Sprocket"
                  autoComplete="organization"
                  autoFocus
                  aria-invalid={messages.name ? true : undefined}
                  aria-describedby={described(!!messages.name && `${id}-name-error`)}
                  onChange={(event) => change(withName(draft, event.target.value))}
                />
              </div>
              {messages.name && (
                <p id={`${id}-name-error`} className="fo-error" role="alert">
                  {messages.name}
                </p>
              )}
            </div>

            {slugOpen ? (
              <div className="field co-slug-field">
                <label className="label" htmlFor={`${id}-slug`}>
                  Workspace slug
                </label>
                <input
                  ref={slugInput}
                  id={`${id}-slug`}
                  className="fo-input fo-input-compact co-mono"
                  type="text"
                  value={draft.slug}
                  placeholder="sprocket"
                  autoComplete="off"
                  autoCapitalize="none"
                  spellCheck={false}
                  aria-invalid={messages.slug ? true : undefined}
                  aria-describedby={described(
                    `${id}-slug-hint`,
                    !!messages.slug && `${id}-slug-error`,
                  )}
                  onChange={(event) => change(withSlug(draft, event.target.value))}
                />
                <p id={`${id}-slug-hint`} className="hint">
                  {SLUG_HINT}
                </p>
                {messages.slug && (
                  <p id={`${id}-slug-error`} className="fo-error" role="alert">
                    {messages.slug}
                  </p>
                )}
              </div>
            ) : (
              <div className="co-slug-line">
                <span>
                  URL: <code className="co-mono">consola.dev/{slugPreview}</code>
                </span>
                <button
                  type="button"
                  className="fo-link"
                  onClick={() => {
                    setSlugOpen(true);
                    queueMicrotask(() => slugInput.current?.focus());
                  }}
                >
                  Edit
                </button>
              </div>
            )}

            {messages.form && (
              <p className="fo-error" role="alert">
                {messages.form}
              </p>
            )}
          </div>
        </form>

        <div className="fo-actions">
          <button
            type="submit"
            form={`${id}-form`}
            className="button primary fo-next"
            disabled={pending || draft.name.trim() === ''}
          >
            {pending ? 'Creating…' : ACTION_WORDS.continue}
            {!pending && <ArrowRight size={14} aria-hidden="true" className="fo-next-arrow" />}
          </button>
          <span className="fo-actions-end co-actions-note">Creates workspace + General team</span>
        </div>
      </section>

      <aside className="fo-preview co-preview-center" aria-hidden="true">
        <div className="co-mini-shell">
          <div className="co-mini-shell-grid">
            <div className="co-mini-rail">
              <span className="co-mini-brand">
                <BrandMark />
              </span>
              <span className="co-mini-rail-pill" />
              <span className="co-mini-rail-ws">
                <WorkspaceIcon icon={icon} name={wsName} size={14} />
              </span>
            </div>
            <div className="co-mini-panel">
              <div className="co-mini-panel-head">Agents</div>
              <div className="co-mini-row" data-active="">
                Overview
              </div>
              <div className="co-mini-row">Runs</div>
              <div className="co-mini-row">Factories</div>
              <div className="co-mini-group">Factory</div>
              <div className="co-mini-row co-mini-row-muted">Next step…</div>
            </div>
            <div className="co-mini-sheet">
              <div className="co-mini-sheet-head">
                <span className="co-mini-sheet-ws">
                  <WorkspaceIcon icon={icon} name={wsName} size={18} />
                </span>
                <div className="co-mini-sheet-title">
                  <div className="co-mini-sheet-name">{wsName}</div>
                  <div className="co-mono co-mini-sheet-slug">{slugPreview}</div>
                </div>
              </div>
              <div className="co-mini-divider" />
              <p className="co-mini-sheet-copy">
                Your workspace starts with one <strong>General</strong> team. Next, pick a factory
                template so it does useful work from day one.
              </p>
            </div>
          </div>
        </div>
      </aside>
    </>
  );
}

type IconTab = 'emoji' | 'icons';

/** Optional workspace icon popover beside the workspace name input on Step 1. */
function DraftIconPicker({
  icon,
  workspaceName,
  disabled,
  onPick,
}: {
  icon: IconId | null;
  workspaceName: string;
  disabled: boolean;
  onPick: (icon: IconId | null) => void;
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [tab, setTab] = useState<IconTab>('emoji');

  return (
    <Popover.Root
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (next) setQuery('');
      }}
    >
      <Popover.Trigger>
        <button
          type="button"
          className="co-icon-trigger"
          aria-label="Choose workspace icon"
          title="Optional workspace icon"
          disabled={disabled}
        >
          <WorkspaceIcon
            key={icon ?? 'none'}
            icon={icon}
            name={workspaceName || 'Workspace'}
            size={22}
          />
        </button>
      </Popover.Trigger>
      <Popover.Content className="icon-picker" align="start" aria-label="Workspace icon">
        <input
          className="icon-picker-search"
          type="search"
          aria-label="Search workspace icons"
          placeholder="Search icons…"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
        />
        <Tabs.Root
          value={tab}
          onValueChange={(value) => {
            if (value === 'emoji' || value === 'icons') setTab(value);
          }}
        >
          <Tabs.List size="2" aria-label="Icon style">
            <Tabs.Trigger value="emoji">Emojis</Tabs.Trigger>
            <Tabs.Trigger value="icons">Icons</Tabs.Trigger>
          </Tabs.List>
          {(['emoji', 'icons'] as const).map((each) => {
            const choices = iconsMatching<readonly [IconId, string, ...string[]]>(
              each === 'emoji' ? WORKSPACE_EMOJIS : WORKSPACE_SYMBOLS,
              query,
            );
            return (
              <Tabs.Content key={each} value={each}>
                {choices.length > 0 ? (
                  <div className="icon-picker-grid">
                    {choices.map(([choiceId, label]) => (
                      <button
                        type="button"
                        key={choiceId}
                        className="icon-picker-choice"
                        aria-label={label}
                        title={label}
                        aria-pressed={icon === choiceId}
                        onClick={() => {
                          onPick(choiceId);
                          setOpen(false);
                        }}
                      >
                        <WorkspaceIcon icon={choiceId} size={20} />
                      </button>
                    ))}
                  </div>
                ) : (
                  <p className="icon-picker-empty">No icons match “{query.trim()}”.</p>
                )}
              </Tabs.Content>
            );
          })}
        </Tabs.Root>
        <button
          type="button"
          className="icon-picker-reset"
          disabled={icon === null}
          onClick={() => {
            onPick(null);
            setOpen(false);
          }}
        >
          Reset to default
        </button>
      </Popover.Content>
    </Popover.Root>
  );
}
