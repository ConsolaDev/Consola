import { useCallback, useEffect, useRef, useState } from 'react';
import { hashOfFactoryPage } from '../domain/factoryNav';
import type { MyInvitation } from '../domain/invites';
import type { Me, MeState } from '../domain/me';
import { messageForSignInError } from '../domain/messages';
import { removalOf } from '../domain/removal';
import { hashOfLink } from '../domain/sandboxLinks';
import { hashOfSection, sectionIdOfHash } from '../domain/sections';
import { SETTINGS_SECTION_ID } from '../domain/settings';
import type { Team } from '../domain/teams';
import type { MyWorkspace, WorkspacesState } from '../domain/workspace';
import { currentHash, openHash, replaceAddressHash } from '../services/address';
import { loadMe, loadWorkspaces, switchWorkspace } from '../services/api';
import { factoriesService } from '../services/factories';
import { hasGitHubReturn, takeGitHubReturn } from '../services/gitHubRedirect';
import { currentInviteToken, onInviteChange } from '../services/inviteAddress';
import { loadMyInvitations } from '../services/invites';
import { currentLinkRoute, onLinkRouteChange } from '../services/linkAddress';
import {
  clearActiveCloudOnboarding,
  clearGitHubReturnIntent,
  readActiveCloudOnboarding,
  readGitHubReturnIntent,
} from '../services/onboardingStore';
import type { OnboardingDraftSnapshot } from '../services/onboardingStore';
import { onRemoved } from '../services/removal';
import { takeSignInErrorCode } from '../services/signInRedirect';
import { currentSlackLinkToken, onSlackLinkChange } from '../services/slackAddress';
import { CloudOnboarding } from './CloudOnboarding';
import { CreateWorkspaceCard } from './CreateWorkspaceCard';
import { Dashboard } from './Dashboard';
import type { DashboardGitHubArrival } from './Dashboard';
import type { OnboardingResume } from './FactoryOnboarding';
import { Footer } from './Footer';
import { InvitePage } from './InvitePage';
import { InvitesCard } from './InvitesCard';
import { ProfileCard } from './ProfileCard';
import { SandboxLinkPage } from './SandboxLinkPage';
import { SignInScreen } from './SignInScreen';
import { SignOutButton } from './SignOutButton';
import { SlackLinkPage } from './SlackLinkPage';
import { WorkspaceSwitcher } from './WorkspaceSwitcher';

/** What the page shows: who is signed in, and the workspaces they are in. */
type Page = { me: MeState; workspaces: WorkspacesState; invites: MyInvitation[] | null };

type ResolvedLoad =
  | { kind: 'page'; page: Page }
  | {
      kind: 'cloud-onboarding';
      page: Page;
      workspace: MyWorkspace;
      teams: Team[];
      resume: OnboardingResume;
    }
  | {
      kind: 'dashboard-github';
      page: Page;
      arrival: DashboardGitHubArrival | null;
    };

/**
 * Loads account state and resolves any active full-canvas onboarding or non-Settings GitHub OAuth
 * callback before `<Dashboard>` or `<SettingsDialog>` ever mount. Only consumes URL/storage side
 * effects when `isCurrent()` is still true so React StrictMode double-mounts stay idempotent.
 */
async function resolveAppLoad(isCurrent: () => boolean): Promise<ResolvedLoad | null> {
  const [me, workspaces, invites] = await Promise.all([
    loadMe(),
    loadWorkspaces(),
    loadMyInvitations(),
  ]);
  if (!isCurrent()) return null;
  const page: Page = { me, workspaces, invites };

  const onSpecialRoute =
    currentInviteToken() !== null ||
    currentSlackLinkToken() !== null ||
    currentLinkRoute() !== null;

  if (onSpecialRoute || me.kind !== 'signed-in' || me.me.workspace === null) {
    return { kind: 'page', page };
  }

  const ws = me.me.workspace;
  const activeCloud = readActiveCloudOnboarding(ws.id);
  const intent = readGitHubReturnIntent(ws.id);
  const returningFromGitHub =
    hasGitHubReturn() || sectionIdOfHash(currentHash()) === SETTINGS_SECTION_ID;

  if (activeCloud !== null || (intent?.kind === 'cloud-onboarding' && returningFromGitHub)) {
    const readFactories = await factoriesService.loadFactories(ws);
    if (!isCurrent()) return null;
    const loadedTeams = readFactories.kind === 'listed' ? readFactories.teams : [];
    const returned = returningFromGitHub ? takeGitHubReturn() : null;
    if (intent?.kind === 'cloud-onboarding') clearGitHubReturnIntent();
    if (sectionIdOfHash(currentHash()) === SETTINGS_SECTION_ID) replaceAddressHash('');
    const snapshot: OnboardingDraftSnapshot = activeCloud ?? {
      step: 'github',
      originId: null,
      factoryName: '',
      nameEdited: false,
      teamId: loadedTeams.length === 1 ? (loadedTeams[0]?.id ?? null) : null,
      harness: 'claude',
      repositories: [],
    };
    return {
      kind: 'cloud-onboarding',
      page,
      workspace: ws,
      teams: loadedTeams,
      resume: { snapshot, gitHubReturn: returned },
    };
  }

  if (intent !== null && returningFromGitHub) {
    const returned = takeGitHubReturn();
    clearGitHubReturnIntent();
    if (intent.kind === 'factory-dialog') {
      const targetHash =
        intent.behindHash !== '' && sectionIdOfHash(intent.behindHash) !== SETTINGS_SECTION_ID
          ? intent.behindHash
          : hashOfSection('overview');
      replaceAddressHash(targetHash);
      return {
        kind: 'dashboard-github',
        page,
        arrival: {
          kind: 'factory-dialog',
          workspaceId: ws.id,
          firstRun: intent.firstRun,
          resume: {
            snapshot: {
              step: intent.step,
              originId: intent.originId,
              factoryName: intent.factoryName,
              nameEdited: intent.nameEdited,
              teamId: intent.teamId,
              harness: intent.harness,
              repositories: intent.repositories,
            },
            gitHubReturn: returned,
          },
        },
      };
    }
    if (intent.kind === 'overview-hub') {
      replaceAddressHash(hashOfSection('overview'));
      return {
        kind: 'dashboard-github',
        page,
        arrival: returned ? { kind: 'overview-hub', workspaceId: ws.id, returned } : null,
      };
    }
    if (intent.kind === 'factory-session') {
      replaceAddressHash(hashOfFactoryPage(intent.factoryId, 'session'));
      return {
        kind: 'dashboard-github',
        page,
        arrival: returned
          ? {
              kind: 'factory-session',
              workspaceId: ws.id,
              factoryId: intent.factoryId,
              returned,
            }
          : null,
      };
    }
  }

  return { kind: 'page', page };
}

export function App() {
  const [error] = useState(() => messageForSignInError(takeSignInErrorCode()));
  const [page, setPage] = useState<Page | null>(null);
  const [creating, setCreating] = useState(false);
  // Holds the newly created first workspace while the person finishes full-canvas first-run
  // onboarding, so App never flashes an empty dashboard between Step 1 and Step 2 (or when
  // returning from same-tab GitHub OAuth into Step 3).
  const [onboardingWorkspace, setOnboardingWorkspace] = useState<MyWorkspace | null>(null);
  const [onboardingTeams, setOnboardingTeams] = useState<Team[]>([]);
  const [onboardingResume, setOnboardingResume] = useState<OnboardingResume | null>(null);
  const [dashboardGitHubReturn, setDashboardGitHubReturn] = useState<DashboardGitHubArrival | null>(
    null,
  );
  // An invite's link (`#/invite/<token>`) is its own page, whoever is signed in.
  const [invite, setInvite] = useState(() => currentInviteToken());
  // A one-time link from Slack (`#/slack/link/<token>`) is its own page, whoever is signed in.
  const [slackLink, setSlackLink] = useState(() => currentSlackLinkToken());
  // The page that opens a sandbox link (`#/links/<session id>/<port>`) is its own page too.
  const [linkRoute, setLinkRoute] = useState(() => currentLinkRoute());
  // Each load is numbered, so only the latest one's answer is shown.
  const latest = useRef(0);

  const applyResolved = useCallback((resolved: ResolvedLoad) => {
    if (resolved.kind === 'cloud-onboarding') {
      setOnboardingWorkspace(resolved.workspace);
      setOnboardingTeams(resolved.teams);
      setOnboardingResume(resolved.resume);
      setDashboardGitHubReturn(null);
    } else if (resolved.kind === 'dashboard-github') {
      setDashboardGitHubReturn(resolved.arrival);
    }
    setPage(resolved.page);
  }, []);

  const load = useCallback(async () => {
    const asked = ++latest.current;
    const resolved = await resolveAppLoad(() => asked === latest.current);
    if (resolved !== null) applyResolved(resolved);
  }, [applyResolved]);

  /** Loads again and leaves the create page: what a new, joined or switched-to workspace needs. */
  const afterCreate = useCallback(async () => {
    setDashboardGitHubReturn(null);
    await load();
    setCreating(false);
  }, [load]);

  /** Exits full-canvas first-run onboarding into the dashboard, opening `destination` if named. */
  const finishOnboarding = useCallback(
    async (destination: string | null) => {
      clearActiveCloudOnboarding();
      clearGitHubReturnIntent();
      openHash(destination ?? hashOfSection('overview'));
      setOnboardingWorkspace(null);
      setOnboardingTeams([]);
      setOnboardingResume(null);
      await load();
      setCreating(false);
    },
    [load],
  );

  // A workspace that answers "not a member" is one the person was removed from: say so, and
  // move to another workspace they are in, or to the create page.
  const pageRef = useRef(page);
  pageRef.current = page;
  // Several calls can be refused at once; one removal is handled at a time.
  const removing = useRef(false);
  const [removedNotice, setRemovedNotice] = useState<string | null>(null);
  useEffect(
    () =>
      onRemoved((removedId) => {
        const current = pageRef.current;
        if (current?.me.kind !== 'signed-in') return;
        const removal = removalOf({
          removedId,
          active: current.me.me.workspace,
          workspaces: current.workspaces.kind === 'listed' ? current.workspaces.workspaces : null,
        });
        if (removal === null || removing.current) return;
        removing.current = true;
        setRemovedNotice(removal.notice);
        void (async () => {
          if (removal.moveTo !== null) await switchWorkspace(removal.moveTo);
          // The workspace list no longer holds the removed one: read it all again.
          await load();
          removing.current = false;
        })();
      }),
    [load],
  );

  useEffect(() => {
    const asked = ++latest.current;
    void resolveAppLoad(() => asked === latest.current).then((resolved) => {
      if (resolved !== null) applyResolved(resolved);
    });
    return () => {
      latest.current++;
    };
  }, [applyResolved]);

  useEffect(() => onSlackLinkChange(setSlackLink), []);
  useEffect(() => onInviteChange(setInvite), []);
  useEffect(() => onLinkRouteChange(setLinkRoute), []);

  const notice = removedNotice && (
    <p className="removed-notice" role="status">
      {removedNotice}
      <button type="button" className="link-button" onClick={() => setRemovedNotice(null)}>
        Dismiss
      </button>
    </p>
  );

  // An invite's page stays narrow and signs in back to itself.
  if (invite !== null) {
    return (
      <>
        {notice}
        <InvitePage
          key={invite}
          token={invite}
          me={page?.me ?? null}
          signInError={error}
          onJoined={afterCreate}
        />
      </>
    );
  }

  // A one-time link from Slack stays narrow, as sign-in does, and signs in back to itself.
  if (slackLink !== null && !creating) {
    return (
      <div className="page">
        {notice}
        <main className="main">
          <SlackLinkPage
            key={slackLink}
            token={slackLink}
            me={page?.me ?? null}
            workspaces={page?.workspaces.kind === 'listed' ? page.workspaces.workspaces : null}
            signInError={error}
            onSwitched={afterCreate}
            onCreate={() => setCreating(true)}
            invites={page?.invites ?? null}
          />
        </main>
        <Footer />
      </div>
    );
  }

  // A sandbox link's page stays narrow, signs in back to itself, then goes to the link.
  if (linkRoute !== null) {
    return (
      <div className="page">
        {notice}
        <main className="main">
          <SandboxLinkPage
            key={hashOfLink(linkRoute)}
            route={linkRoute}
            me={page?.me ?? null}
            signInError={error}
            onReload={load}
          />
        </main>
        <Footer />
      </div>
    );
  }

  // Full-canvas first-run onboarding: when a signed-in person has 0 workspaces (or just created
  // their first workspace in this onboarding flow) and isn't on an invite/Slack/sandbox link.
  const signedIn = page?.me.kind === 'signed-in' ? page.me.me : null;
  const listedWorkspaces = page?.workspaces.kind === 'listed' ? page.workspaces.workspaces : null;
  const hasAnyWorkspace =
    signedIn !== null && (signedIn.workspace !== null || (listedWorkspaces?.length ?? 0) > 0);
  if (signedIn && (onboardingWorkspace !== null || (!hasAnyWorkspace && !creating))) {
    return (
      <>
        {notice}
        <CloudOnboarding
          me={signedIn}
          invites={page?.invites ?? null}
          workspace={onboardingWorkspace}
          initialTeams={onboardingTeams}
          initialResume={onboardingResume}
          onWorkspaceCreated={(created) => setOnboardingWorkspace(created)}
          onJoinedInvite={async () => {
            clearActiveCloudOnboarding();
            clearGitHubReturnIntent();
            setOnboardingWorkspace(null);
            setOnboardingTeams([]);
            setOnboardingResume(null);
            await afterCreate();
          }}
          onFinish={finishOnboarding}
          onReload={load}
        />
      </>
    );
  }

  // The dashboard has the whole window; sign-in, the create form and the notices stay narrow.
  if (page?.me.kind === 'signed-in' && page.me.me.workspace && !creating) {
    return (
      <>
        {notice}
        <Dashboard
          me={page.me.me}
          workspace={page.me.me.workspace}
          workspaces={page.workspaces.kind === 'listed' ? page.workspaces.workspaces : null}
          onSwitched={afterCreate}
          onCreate={() => setCreating(true)}
          invites={page.invites}
          initialGitHubReturn={dashboardGitHubReturn}
          onClearGitHubReturn={() => setDashboardGitHubReturn(null)}
        />
      </>
    );
  }

  return (
    <div className="page">
      {notice}
      <main className="main">
        {page &&
          (page.me.kind === 'signed-in' ? (
            <SignedIn
              me={page.me.me}
              workspaces={page.workspaces.kind === 'listed' ? page.workspaces.workspaces : null}
              onCreate={() => setCreating(true)}
              onCancel={() => setCreating(false)}
              onCreated={afterCreate}
              onSwitched={afterCreate}
              invites={page.invites}
            />
          ) : page.me.kind === 'signed-out' ? (
            <SignInScreen error={error} />
          ) : (
            <section className="card">
              <p>
                Consola Cloud’s service isn’t answering. Start it with <code>pnpm dev:cloud</code>{' '}
                and reload.
              </p>
            </section>
          ))}
      </main>
      <Footer />
    </div>
  );
}

/**
 * The narrow page for someone signed in with no dashboard showing: one with no workspace open
 * sees their profile and the create form, and one with a workspace who chose "Create
 * workspace…" sees the form alone, with Cancel back to the dashboard. `workspaces` is null when
 * they could not be listed.
 */
function SignedIn({
  me,
  workspaces,
  onCreate,
  onCancel,
  onCreated,
  onSwitched,
  invites,
}: {
  me: Me;
  workspaces: MyWorkspace[] | null;
  onCreate: () => void;
  onCancel: () => void;
  onCreated: () => Promise<void>;
  onSwitched: () => Promise<void>;
  invites: MyInvitation[] | null;
}) {
  const hasWorkspaces = me.workspace !== null || (workspaces?.length ?? 0) > 0;

  return (
    <>
      <header className="topbar">
        <span className="brand-name">Consola Cloud</span>
        {hasWorkspaces && (
          <>
            <span className="crumb" aria-hidden="true">
              /
            </span>
            <WorkspaceSwitcher
              active={me.workspace}
              workspaces={workspaces}
              onSwitched={onSwitched}
              onCreate={onCreate}
              invites={invites}
            />
          </>
        )}
        <SignOutButton className="link-button" />
      </header>
      {!me.workspace && <ProfileCard me={me} hasWorkspaces={hasWorkspaces} />}
      <InvitesCard invites={invites} reload={onSwitched} />
      <CreateWorkspaceCard
        first={!hasWorkspaces}
        onCreated={onCreated}
        onCancel={me.workspace ? onCancel : undefined}
      />
    </>
  );
}
