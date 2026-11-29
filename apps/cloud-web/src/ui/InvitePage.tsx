import { useEffect, useState } from 'react';
import {
  closedWords,
  DECLINE,
  inviteDetail,
  inviteTitle,
  joinLabel,
  NOT_FOUND_WORDS,
  otherAccountWords,
  SIGN_IN_WITH_ANOTHER_ACCOUNT,
  SIGN_IN_WITH_GOOGLE,
} from '../domain/inviteMessages';
import { hashOfInvite, invitePageView } from '../domain/invites';
import type { InvitationPreview } from '../domain/invites';
import type { MeState } from '../domain/me';
import { messageForRefusal } from '../domain/refusal';
import { signInWithAnotherAccount, signInWithGoogle } from '../services/authClient';
import { leaveInvite } from '../services/inviteAddress';
import { acceptInvitation, declineInvitation, previewInvitation } from '../services/invites';
import { Footer } from './Footer';
import './InvitePage.css';
import { SignOutButton } from './SignOutButton';
import { WorkspaceIcon } from './WorkspaceIcon';

/**
 * What a person sees when they open an invite link (`#/invite/<token>`), signed out or in. The
 * API says whether the invite still stands and whether it is for the person signed in; what the
 * page shows is `invitePageView`'s. Join accepts, then leaves for the dashboard and has the app
 * load again, so it opens on the joined workspace (the server made it the session's active one).
 */
export function InvitePage({
  token,
  me,
  signInError,
  onJoined,
}: {
  token: string;
  me: MeState | null;
  signInError: string | null;
  /** Loads who is signed in and their workspaces again, after joining. */
  onJoined: () => Promise<void>;
}) {
  const [preview, setPreview] = useState<InvitationPreview | 'not-found' | 'unavailable' | null>(
    null,
  );
  const [attempt, setAttempt] = useState(0);
  const [pending, setPending] = useState<'join' | 'decline' | 'switch' | null>(null);
  const [failure, setFailure] = useState<string | null>(null);

  // biome-ignore lint/correctness/useExhaustiveDependencies: a new `attempt` reads it again.
  useEffect(() => {
    let current = true;
    void previewInvitation(token).then((answer) => {
      if (current) setPreview(answer);
    });
    return () => {
      current = false;
    };
  }, [token, attempt]);

  const view = invitePageView({ me, preview });
  const returnTo = `/${hashOfInvite(token)}`;

  /** What an answer that did not join or decline leaves the page showing. */
  function settle(answer: { kind: string; state?: string; invitedEmail?: string }) {
    if (answer.kind === 'closed' || answer.kind === 'not-found') {
      // Read it again: it says how the invite stands now.
      setAttempt((last) => last + 1);
    } else if (answer.kind === 'for-another-email' && typeof preview === 'object' && preview) {
      setPreview({ ...preview, forYou: false });
    } else if (answer.kind === 'signed-out') {
      void onJoined();
    } else {
      setFailure(messageForRefusal({ kind: 'unavailable' }));
    }
  }

  async function join() {
    setPending('join');
    setFailure(null);
    const answer = await acceptInvitation({ token });
    if (answer.kind === 'joined') {
      // Load the joined workspace first, with the invite still up, so the dashboard never
      // shows the create form for a new account in between.
      await onJoined();
      leaveInvite();
      return;
    }
    settle(answer);
    setPending(null);
  }

  async function decline() {
    setPending('decline');
    setFailure(null);
    const answer = await declineInvitation({ token });
    if (answer.kind === 'declined') {
      if (typeof preview === 'object' && preview !== null) {
        setPreview({ ...preview, state: 'declined' });
      }
    } else {
      settle(answer);
    }
    setPending(null);
  }

  async function signInAs(call: () => Promise<string | null>, kind: 'join' | 'switch') {
    setPending(kind);
    setFailure(null);
    const result = await call();
    // On success the browser is on its way to Google, so the button may stay disabled.
    if (result !== null) {
      setFailure(result);
      setPending(null);
    }
  }

  const shown = failure ?? (view.kind === 'sign-in' ? signInError : null);

  return (
    <div className="page">
      <main className="main">
        <section className="card" aria-labelledby="invite-title">
          {(view.kind === 'sign-in' || view.kind === 'join' || view.kind === 'other-account') && (
            <>
              <span className="invite-icon">
                <WorkspaceIcon
                  icon={view.preview.workspace.icon}
                  name={view.preview.workspace.name}
                  size={40}
                />
              </span>
              <h1 id="invite-title" className="heading invite-title">
                {inviteTitle(view.preview.senderName, view.preview.workspace.name)}
              </h1>
              <p className="invite-detail">
                {inviteDetail(view.preview.role, view.preview.invitedEmail)}
              </p>
            </>
          )}
          {view.kind === 'loading' && (
            <>
              <h1 id="invite-title" className="heading">
                Reading the invite…
              </h1>
              <p className="muted" role="status">
                One moment.
              </p>
            </>
          )}
          {view.kind === 'unavailable' && (
            <>
              <h1 id="invite-title" className="heading">
                Invite
              </h1>
              <p role="alert">{messageForRefusal({ kind: 'unavailable' })}</p>
              <div className="actions">
                <button
                  type="button"
                  className="button primary"
                  onClick={() => {
                    setPreview(null);
                    setAttempt((last) => last + 1);
                    void onJoined();
                  }}
                >
                  Try again
                </button>
              </div>
            </>
          )}
          {view.kind === 'not-found' && (
            <>
              <h1 id="invite-title" className="heading">
                Invite
              </h1>
              <p role="alert">{NOT_FOUND_WORDS}</p>
              <Leave />
            </>
          )}
          {view.kind === 'closed' && (
            <>
              <h1 id="invite-title" className="heading">
                Invite to {view.workspaceName}
              </h1>
              <p role="status">{closedWords(view.state, view.senderName, view.workspaceName)}</p>
              <Leave />
            </>
          )}
          {view.kind === 'sign-in' && (
            <div className="actions invite-actions">
              <button
                type="button"
                className="button primary"
                disabled={pending !== null}
                onClick={() => void signInAs(() => signInWithGoogle(returnTo), 'join')}
              >
                {SIGN_IN_WITH_GOOGLE}
              </button>
            </div>
          )}
          {view.kind === 'join' && (
            <div className="actions invite-actions">
              <button
                type="button"
                className="button"
                disabled={pending !== null}
                onClick={() => void decline()}
              >
                {DECLINE}
              </button>
              <button
                type="button"
                className="button primary"
                disabled={pending !== null}
                onClick={() => void join()}
              >
                {pending === 'join' ? 'Joining…' : joinLabel(view.preview.workspace.name)}
              </button>
            </div>
          )}
          {view.kind === 'other-account' && (
            <>
              <p role="status">{otherAccountWords(view.preview.invitedEmail, view.signedInAs)}</p>
              <div className="actions invite-actions">
                <SignOutButton className="button" />
                <button
                  type="button"
                  className="button primary"
                  disabled={pending !== null}
                  onClick={() => void signInAs(() => signInWithAnotherAccount(returnTo), 'switch')}
                >
                  {SIGN_IN_WITH_ANOTHER_ACCOUNT}
                </button>
              </div>
            </>
          )}
          {shown && (
            <p className="error" role="alert">
              {shown}
            </p>
          )}
        </section>
      </main>
      <Footer />
    </div>
  );
}

/** Leaves the invite for the dashboard. */
function Leave() {
  return (
    <div className="actions">
      <button type="button" className="button primary" onClick={() => leaveInvite()}>
        Open Consola Cloud
      </button>
    </div>
  );
}
