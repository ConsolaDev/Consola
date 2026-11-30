import { useCallback, useEffect, useRef, useState } from 'react';
import type { MyInvitation } from '../domain/invites';
import type { Me, MeState } from '../domain/me';
import { messageForSignInError } from '../domain/messages';
import { removalOf } from '../domain/removal';
import type { MyWorkspace, WorkspacesState } from '../domain/workspace';
import { loadMe, loadWorkspaces, switchWorkspace } from '../services/api';
import { loadMyInvitations } from '../services/invites';
import { onRemoved } from '../services/removal';
import { takeSignInErrorCode } from '../services/signInRedirect';
import { currentInviteToken, onInviteChange } from '../services/inviteAddress';
import { currentSlackLinkToken, onSlackLinkChange } from '../services/slackAddress';
import { currentLinkRoute, onLinkRouteChange } from '../services/linkAddress';
import { hashOfLink } from '../domain/sandboxLinks';
import { InvitesCard } from './InvitesCard';
import { CreateWorkspaceCard } from './CreateWorkspaceCard';
import { Dashboard } from './Dashboard';
import { Footer } from './Footer';
import { ProfileCard } from './ProfileCard';
import { SignInScreen } from './SignInScreen';
import { SignOutButton } from './SignOutButton';
import { InvitePage } from './InvitePage';
import { SlackLinkPage } from './SlackLinkPage';
import { SandboxLinkPage } from './SandboxLinkPage';
import { WorkspaceSwitcher } from './WorkspaceSwitcher';

/** What the page shows: who is signed in, and the workspaces they are in. */
type Page = { me: MeState; workspaces: WorkspacesState; invites: MyInvitation[] | null };

export function App() {
  const [error] = useState(() => messageForSignInError(takeSignInErrorCode()));
  const [page, setPage] = useState<Page | null>(null);
  const [creating, setCreating] = useState(false);
  // An invite's link (`#/invite/<token>`) is its own page, whoever is signed in.
  const [invite, setInvite] = useState(() => currentInviteToken());
  // A one-time link from Slack (`#/slack/link/<token>`) is its own page, whoever is signed in.
  const [slackLink, setSlackLink] = useState(() => currentSlackLinkToken());
  // The page that opens a sandbox link (`#/links/<session id>/<port>`) is its own page too.
  const [linkRoute, setLinkRoute] = useState(() => currentLinkRoute());
  // Each load is numbered, so only the latest one's answer is shown.
  const latest = useRef(0);

  const load = useCallback(async () => {
    const asked = ++latest.current;
    const [me, workspaces, invites] = await Promise.all([
      loadMe(),
      loadWorkspaces(),
      loadMyInvitations(),
    ]);
    if (asked === latest.current) setPage({ me, workspaces, invites });
  }, []);

  /** Loads again and leaves the create page: what a new, joined or switched-to workspace needs. */
  const afterCreate = useCallback(async () => {
    await load();
    setCreating(false);
  }, [load]);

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
    void load();
    return () => {
      latest.current++;
    };
  }, [load]);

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
