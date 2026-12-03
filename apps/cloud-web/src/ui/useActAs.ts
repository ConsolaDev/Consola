import { useEffect, useEffectEvent, useRef, useState } from 'react';
import type { RefObject } from 'react';
import { actAsNow, methodNow, NO_SECRETS, secretProblems } from '../domain/mcpActAs';
import type { ActAs, SecretProblems, Secrets, ServiceMethod, Ways } from '../domain/mcpActAs';
import { maySend, needsTrust, offerFor, offerOf, tokenTo, waysOf } from '../domain/mcpConnections';
import type { SignInOffer, TrustedSite } from '../domain/mcpConnections';
import { serviceOf } from '../domain/mcpList';
import { mcpConnectionsService } from '../services/mcpConnections';

/** What is typed and chosen in the question of who agents act as, and what its server takes. */
export type ActAsState = {
  offer: SignInOffer;
  ways: Ways;
  actAs: ActAs | null;
  method: ServiceMethod;
  recommended: ServiceMethod | null;
  secrets: Secrets;
  /** Where a client secret would go; null where the server takes none, or it is not known. */
  token: { tokenHost: string; sameSite: boolean } | null;
  /** The person said another site may have the secret, for this server and this host. */
  trusts: boolean;
  trust: (trusts: boolean) => void;
  /** What was typed may be sent (`maySend`): no button sends it otherwise. */
  maySend: boolean;
  /** What tells an answer to what was sent from one for another server, host or way. */
  sentTo: string;
  inputs: Record<keyof Secrets, RefObject<HTMLInputElement | null>>;
  choose: (actAs: ActAs) => void;
  chooseMethod: (method: ServiceMethod) => void;
  type: (secrets: Secrets) => void;
  forget: () => void;
  /** Asks the server again, even at the same address. */
  askAgain: () => void;
  /** Lets go of what was chosen, for another server. */
  reset: () => void;
  problems: () => SecretProblems;
};

/**
 * The question of who agents act as, at `url`: the server is asked what it takes once its address
 * settles (`settleMs`), one ask at a time, and an answer counts only for the address it was asked of.
 * A null `url` asks nothing.
 */
export function useActAs({
  workspaceId,
  url,
  settleMs,
  startOn,
  onOffer,
}: {
  workspaceId: string;
  url: string | null;
  settleMs: number;
  startOn?: { actAs: ActAs | null; method: ServiceMethod | null };
  /** Told what a server answered, as it does. */
  onOffer?: (offer: SignInOffer) => void;
}): ActAsState {
  const [asked, setAsked] = useState<SignInOffer>({ kind: 'unasked' });
  const [chosen, setChosen] = useState<ActAs | null>(startOn?.actAs ?? null);
  const [chosenMethod, setChosenMethod] = useState<ServiceMethod | null>(startOn?.method ?? null);
  const [secrets, setSecrets] = useState<Secrets>(NO_SECRETS);
  // The server and the host the person trusts with a secret: their word is for that pair alone.
  const [trusted, setTrusted] = useState<TrustedSite | null>(null);
  const [again, setAgain] = useState(0);
  const apiKey = useRef<HTMLInputElement>(null);
  const clientId = useRef<HTMLInputElement>(null);
  const clientSecret = useRef<HTMLInputElement>(null);
  const scope = useRef<HTMLInputElement>(null);

  const answered = useEffectEvent((offer: SignInOffer) => {
    setAsked(offer);
    // What is shown now may be another host: a word given before is not for it.
    setTrusted(null);
    onOffer?.(offer);
  });
  const settles = useEffectEvent(() => settleMs);
  // biome-ignore lint/correctness/useExhaustiveDependencies: `again` asks the same address again.
  useEffect(() => {
    if (url === null) return;
    let current = true;
    const timer = setTimeout(() => {
      setAsked({ kind: 'asking', url });
      void mcpConnectionsService.signInOptions({ id: workspaceId }, url).then((answer) => {
        if (current) answered(offerOf(url, answer));
      });
    }, settles());
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [url, workspaceId, again]);

  // A whole address about to be asked is being asked, as far as the page shows.
  const held = offerFor(asked, url ?? '');
  const offer: SignInOffer =
    held.kind === 'unasked' && url !== null ? { kind: 'asking', url } : held;
  const ways = waysOf(offer);
  const recommended = serviceOf(url ?? undefined)?.serviceAccount.recommended ?? null;
  const method = methodNow(chosenMethod, ways, recommended);
  const token = tokenTo(offer);
  const to = token === null || url === null ? null : { url, ...token };
  const actAs = actAsNow(chosen, ways);
  return {
    offer,
    ways,
    actAs,
    method,
    recommended,
    secrets,
    token,
    trusts: needsTrust(method, to) && maySend(method, to, trusted),
    trust: (trusts) =>
      setTrusted(trusts && to !== null ? { url: to.url, tokenHost: to.tokenHost } : null),
    maySend: actAs !== 'service_account' || maySend(method, to, trusted),
    sentTo: [url, method, method === 'api_key' ? null : token?.tokenHost].join(' '),
    inputs: { apiKey, clientId, clientSecret, scope },
    choose: (actAs) => {
      setChosen(actAs);
      // Nothing typed for a service account is kept once the person is chosen.
      if (actAs === 'person') setSecrets(NO_SECRETS);
    },
    chooseMethod: setChosenMethod,
    type: (next) => {
      // Once something is typed, the way it is typed for stays, whatever the server answers later.
      setChosenMethod((last) => last ?? method);
      setSecrets(next);
    },
    forget: () => setSecrets(NO_SECRETS),
    askAgain: () => {
      setAsked({ kind: 'unasked' });
      setAgain((count) => count + 1);
    },
    reset: () => {
      setChosen(null);
      setChosenMethod(null);
      setTrusted(null);
      setSecrets(NO_SECRETS);
      setAsked({ kind: 'unasked' });
      setAgain((count) => count + 1);
    },
    problems: () => secretProblems(method, secrets),
  };
}
