import { useEffect, useRef, useState } from 'react';
import type { MeState } from '../domain/me';
import {
  hashOfLink,
  LINK_NO_WORKSPACE_WORDS,
  LINK_OPENING_WORDS,
  linkPageView,
} from '../domain/sandboxLinks';
import type { LinkAddressAnswer, LinkRoute } from '../domain/sandboxLinks';
import { pageOrigin } from '../services/address';
import { goToLink } from '../services/linkAddress';
import { sandboxLinksService } from '../services/sandboxLinks';
import { SignInScreen } from './SignInScreen';

/**
 * The page that opens a sandbox link (`#/links/<session id>/<port>`, 42.49, CON-217): the card's
 * Open in a new tab, and where the session gateway sends a visitor with no cookie of its own. It
 * asks the API for the link's address as the person (in the workspace the person has open), then
 * goes there in its place; it shows nothing of the link before the API answers, and goes nowhere
 * the API did not give. Signed out, it signs in back to itself.
 */
export function SandboxLinkPage({
  route,
  me,
  signInError,
  onReload,
}: {
  route: LinkRoute;
  me: MeState | null;
  signInError: string | null;
  /** Reads who is signed in again, for Try again when the service did not answer that. */
  onReload: () => Promise<void>;
}) {
  const [answer, setAnswer] = useState<LinkAddressAnswer | null>(null);
  const [attempt, setAttempt] = useState(0);
  const latest = useRef(0);
  const workspaceId = me?.kind === 'signed-in' ? (me.me.workspace?.id ?? null) : null;

  // biome-ignore lint/correctness/useExhaustiveDependencies: a new `attempt` is what asks again.
  useEffect(() => {
    if (workspaceId === null) return;
    const asked = ++latest.current;
    setAnswer(null);
    void sandboxLinksService
      .linkAddress({ id: workspaceId }, route.sessionId, route.port, pageOrigin())
      .then((answered) => {
        if (asked === latest.current) setAnswer(answered);
      });
    return () => {
      latest.current++;
    };
  }, [workspaceId, route.sessionId, route.port, attempt]);

  const view = linkPageView({
    signedIn: me === null ? 'loading' : me.kind,
    workspaceId,
    answer,
  });

  // Goes there once, in this page's place.
  const opening = view.kind === 'opening' ? view.url : null;
  useEffect(() => {
    if (opening !== null) goToLink(opening);
  }, [opening]);

  if (view.kind === 'signed-out') {
    return (
      <SignInScreen
        error={signInError}
        title="Open a sandbox link"
        hint="Sign in to open the link to a server in a Consola session."
        returnTo={`/${hashOfLink(route)}`}
      />
    );
  }
  return (
    <section className="card" aria-live="polite">
      {view.kind === 'loading' || view.kind === 'opening' ? (
        <p role="status">{LINK_OPENING_WORDS}</p>
      ) : view.kind === 'no-workspace' ? (
        <p role="status">{LINK_NO_WORKSPACE_WORDS}</p>
      ) : (
        <>
          <p role="alert">{view.words}</p>
          {view.retry && (
            <button
              type="button"
              className="button"
              onClick={() => {
                if (me?.kind === 'unavailable') void onReload();
                else setAttempt((last) => last + 1);
              }}
            >
              Try again
            </button>
          )}
        </>
      )}
    </section>
  );
}
