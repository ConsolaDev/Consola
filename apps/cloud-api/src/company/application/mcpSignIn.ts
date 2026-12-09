import type { Caller } from '../domain/caller.js';
import { mayManageConnections } from '../domain/connections.js';
import type { McpSettings, StoredConnection } from '../domain/mcpConnections.js';
import {
  mcpUrlProblem,
  sealBinding,
  signInBinding,
  signedInSettings,
} from '../domain/mcpConnections.js';
import {
  MCP_CLIENT_NAME,
  MCP_SIGN_IN_CALLBACK_PATH,
  SIGN_IN_LIFETIME_SECONDS,
  STARTS_PER_PERSON,
  STARTS_WINDOW_SECONDS,
  authorizationAddress,
  chooseClient,
  issuerAnswered,
  metadataDocumentAddress,
  noClientReason,
} from '../domain/mcpSignIn.js';
import type {
  ConfiguredClient,
  McpSignInResult,
  NoSignInReason,
  OAuthSettings,
  PendingSignIn,
  RegistrationRefusal,
  SignInClient,
} from '../domain/mcpSignIn.js';
import type {
  BoundSealer,
  ClientIdentity,
  CheckOutcome,
  ConnectionStore,
  Later,
  RelaySignIn,
  SameSite,
  SignInRandom,
  SignInStateSigner,
  StoredSecret,
} from './connectionPorts.js';
import { tokenHostOf } from '../domain/mcpServiceAccount.js';
import type { NoClientCredentialsReason } from '../domain/mcpServiceAccount.js';
import { wellKnownServer } from '../domain/mcpWellKnown.js';
import type { WellKnownKey } from '../domain/mcpWellKnown.js';
import { lifeOf } from './mcpCredentials.js';
import type { McpCredentials, RevokedToken } from './mcpCredentials.js';
import { createPersonLimit } from './personLimit.js';
import type { Clock, Log, MembershipReader } from './ports.js';

/*
 * Signing in to an MCP server (CON-270; "Cloud · Plan: MCP connections by signing in (step 6)"):
 *
 * 1. `options`: each way a server may be connected: whether it offers a sign-in Consola can use, at
 *    which host its page is, and whether that host and the server's are one site; whether it takes a
 *    service account's client id and secret, and where the secret goes; and what is known of its API
 *    keys. The relay asks it (`options`).
 * 2. `start`: for a connection, whatever it acts as now, at the address and the sign-in page's host
 *    the person was shown, or it is refused; the client is chosen (Consola's metadata document, a client
 *    registered by hand for the issuer, or one the issuer registers now), PKCE's verifier made and
 *    sealed with the pending sign-in, a state signed that names that pending sign-in alone, and the
 *    sign-in page's address answered. The browser goes.
 * 3. `finish`, the callback: the state is the app's, the pending sign-in it names is this person's
 *    and session's own, and is taken once (so a code is spent once), `iss` names the issuer it
 *    began with, the person is still an owner or admin, the connection is still at the same address
 *    with the credentials it had then (its `credentialVersion`: one switched meanwhile keeps what it
 *    was switched to); then the relay exchanges the code. A connection that acts with something
 *    already keeps it until the server lists its tools to the new token: one it refuses, or that could
 *    not be tried, replaces nothing. The person is asked about again, and the tokens are sealed and
 *    saved; a connection that had nothing to act with has its tools read after. Tokens the app does not
 *    keep, and those a new sign-in replaced, are revoked as far as the service answers, after the answer.
 *
 * Every request of it goes out through the relay's guard: the app never connects to a server or
 * its authorization server. No token, code, verifier or client secret is in an answer or a log
 * line, and the callback's answer is only ever the app's own page, with a result from a fixed list
 * and, once the sign-in is this person's and session's own, its connection's id.
 */

export type McpSignInPorts = {
  store: ConnectionStore;
  /** Null without `CONNECTION_SECRETS_KEY`: then nothing can be sealed, and nothing signs in. */
  sealer: BoundSealer | null;
  /** Null with no relay: then nothing signs in. */
  relay: RelaySignIn | null;
  states: SignInStateSigner;
  random: SignInRandom;
  /** Who is in which workspace, as `member` holds it now: the role is read again at the callback. */
  membership: MembershipReader;
  clock: Clock;
  /** The web app's origin (`PUBLIC_URL`), where the callback and the metadata document are. */
  publicUrl: string;
  /** The clients registered by hand (`MCP_OAUTH_CLIENTS`), each bound to its issuer. */
  configured: readonly ConfiguredClient[];
  /** Whether a sign-in may use `http` on loopback (`RELAY_ALLOW_LOOPBACK`, in development). */
  loopback: boolean;
  sameSite: SameSite;
  /** Revokes tokens the app does not keep, or that a new sign-in replaced. */
  credentials: Pick<McpCredentials, 'revoke' | 'revokeTokens'>;
  /** Runs what need not hold the answer up, once it is sent. */
  later: Later;
  /** Reads the server's tools with a sign-in's token that would replace what a connection holds. Saves nothing. */
  trySignIn: (
    connection: StoredConnection,
    settings: McpSettings,
    token: string,
  ) => Promise<TriedSignIn>;
  /** Reads the server's tools with the new token, once a sign-in is saved: the connection's Check. */
  afterSignIn: (target: { workspaceId: string; connectionId: string }) => Promise<void>;
  log: Log;
};

const NOT_ALLOWED = { kind: 'not-allowed' } as const;
const NOT_FOUND = { kind: 'not-found' } as const;
const NOT_CONFIGURED = { kind: 'not-configured' } as const;
const RELAY_NOT_CONFIGURED = { kind: 'relay-not-configured' } as const;
const RELAY_UNAVAILABLE = { kind: 'relay-unavailable' } as const;

/** What a server said to a sign-in's token, before it replaces anything. */
export type TriedSignIn =
  | { kind: 'works'; outcome: CheckOutcome }
  /** It takes the token no more than a stranger's, or lets its person do nothing. */
  | { kind: 'refused' }
  /** It did not answer, the relay did not, or it answered as no MCP server Consola can use. */
  | { kind: 'not-checked' };

/** Whether a server takes a service account's client id and secret, and where the secret goes. */
export type ClientCredentialsOption =
  | { offered: true; tokenHost: string; sameSite: boolean }
  | { offered: false; reason: NoClientCredentialsReason };

/** What is known of a server's API keys: the usual header where nothing is. */
export type ApiKeyOption = {
  header: string;
  scheme: 'bearer' | 'raw';
  known: { key: WellKnownKey; link: string; readOn: string } | null;
};

type OtherWays = { clientCredentials: ClientCredentialsOption; apiKey: ApiKeyOption };

export type SignInOptions =
  | ({ kind: 'options'; offered: true; signInHost: string; sameSite: boolean } & OtherWays)
  | ({ kind: 'options'; offered: false; reason: NoSignInReason } & OtherWays)
  | { kind: 'invalid'; message: string }
  | typeof NOT_ALLOWED
  | typeof NOT_CONFIGURED
  | typeof RELAY_NOT_CONFIGURED
  | typeof RELAY_UNAVAILABLE;

export type SignInStart =
  | { kind: 'started'; url: string }
  | { kind: 'no-sign-in'; reason: NoSignInReason }
  /** The connection's address is not the one the person was shown: it moved meanwhile. */
  | { kind: 'address-changed' }
  /** Someone changed what it acts with since the person was shown it. */
  | { kind: 'connection-changed' }
  /** The server now signs people in at another host than the one the person was shown. */
  | { kind: 'sign-in-moved' }
  /** The person began `STARTS_PER_PERSON` sign-ins already in the last `STARTS_WINDOW_SECONDS`. */
  | { kind: 'too-many' }
  /** The issuer refused to register Consola as a client, or to send people back to this address. */
  | { kind: 'registration-refused'; reason: RegistrationRefusal }
  | typeof NOT_ALLOWED
  | typeof NOT_FOUND
  | typeof NOT_CONFIGURED
  | typeof RELAY_NOT_CONFIGURED
  | typeof RELAY_UNAVAILABLE;

/**
 * What the person was shown before they left: the server's address, the sign-in page's host, and the
 * connection as it was then (its `credentialVersion`).
 */
export type SignInShown = { url: string; signInHost: string; credentialVersion: number };

/** What the callback was given: the authorization response's parameters, as the URL held them. */
export type SignInResponse = {
  code?: string;
  state?: string;
  iss?: string;
  error?: string;
};

/** Who the callback's session says is asking, or null for no session. */
export type SignInAsking = { personId: string; sessionId: string } | null;

/**
 * How a callback ended, and the connection it was for, so the page shows it there: named only once
 * the sign-in was found to be this person's and session's own, and while the connection is there.
 */
export type SignInEnd = { result: McpSignInResult; connectionId: string | null };

/** A callback that failed past the sign-in being taken: for which connection, and why (`cause`). */
export class SignInNotKept extends Error {
  constructor(
    readonly connectionId: string,
    cause: unknown,
  ) {
    super('A sign-in could not be kept.', { cause });
    this.name = 'SignInNotKept';
  }
}

/** What is known of keys at exactly this address, or the header a key usually goes in. */
function apiKeyOption(url: string): ApiKeyOption {
  const known = wellKnownServer(url);
  if (known === null) return { header: 'authorization', scheme: 'bearer', known: null };
  const { header, scheme, key, link, readOn } = known;
  return { header, scheme, known: { key, link, readOn } };
}

/** A code as an authorization response may carry it: visible ASCII, of a sane length. */
const CODE = /^[\x21-\x7e]{1,4096}$/;

export function createMcpSignIn(ports: McpSignInPorts) {
  const { store } = ports;
  const policy = { loopback: ports.loopback };
  const origin = new URL(ports.publicUrl).origin;
  const redirectUri = `${origin}${MCP_SIGN_IN_CALLBACK_PATH}`;
  const metadataDocument = metadataDocumentAddress(ports.publicUrl);
  const nowIso = (seconds = ports.clock.nowSeconds()) => new Date(seconds * 1000).toISOString();

  /** What `start` and `finish` both need, or why they cannot. */
  const configured = () =>
    ports.relay === null
      ? RELAY_NOT_CONFIGURED
      : ports.sealer === null
        ? NOT_CONFIGURED
        : ({ kind: 'ready', relay: ports.relay, sealer: ports.sealer } as const);

  /** Whether the person may begin one more sign-in, which is then counted. */
  const mayStart = createPersonLimit(ports.clock, {
    most: STARTS_PER_PERSON,
    seconds: STARTS_WINDOW_SECONDS,
  });

  /** The client a hand-registered sign-in uses, as the configuration holds it now. */
  const configuredClient = (oauth: OAuthSettings): ConfiguredClient | undefined =>
    ports.configured.find(
      (client) => client.issuer === oauth.issuer && client.clientId === oauth.client.clientId,
    );

  /** A refusal at the service, for the log: ids and the OAuth error's code, as the relay names it. */
  const refusedLine = (connectionId: string, workspaceId: string, at: string, code: string) =>
    `A sign-in to MCP connection ${connectionId} (workspace ${workspaceId}) was refused by its service as ${at} (${code}).`;

  /** How a callback ended, and the connection it was for, when that may be said. */
  const ended = (result: McpSignInResult, connectionId: string | null = null): SignInEnd => ({
    result,
    connectionId,
  });

  /** Whether a connection holds something to act with: a key, a sign-in, or a client secret. */
  async function holdsAnything(workspaceId: string, connectionId: string): Promise<boolean> {
    const held = (await store.signInNow(workspaceId, connectionId))?.secrets;
    return [held?.key, held?.access, held?.clientSecret].some((each) => (each ?? null) !== null);
  }

  /** The callback of a sign-in just taken: from here it is this person's and session's own. */
  async function finishTaken(
    { relay, sealer }: { relay: RelaySignIn; sealer: BoundSealer },
    pending: PendingSignIn,
    response: SignInResponse,
    now: number,
  ): Promise<SignInEnd> {
    const { workspaceId, connectionId, personId } = pending;
    const end = (result: McpSignInResult) => ended(result, connectionId);
    if (Date.parse(pending.expiresAt) / 1000 < now) return end('expired');
    const oauth = pending.settings;
    // MCP's table (RFC 9207): before anything of the response is used, its error included.
    if (!issuerAnswered(oauth.issuer, oauth.issPromised, response.iss)) {
      return end('issuer_mismatch');
    }
    if (response.error !== undefined) {
      return end(response.error === 'access_denied' ? 'denied' : 'refused');
    }
    const mayManage = async () => {
      const role = await ports.membership.roleOf(personId, workspaceId);
      return role !== null && mayManageConnections(role);
    };
    if (!(await mayManage())) return end('not_allowed');
    const connection = await store.findMcp(workspaceId, connectionId);
    if (connection === null) return ended('connection_changed');
    if (
      connection.settings.url !== pending.url ||
      connection.credentialVersion !== pending.credentialVersion
    ) {
      return end('connection_changed');
    }
    if (response.code === undefined || !CODE.test(response.code)) return end('refused');

    const verifier = sealer.open(
      pending.verifier,
      signInBinding(workspaceId, connectionId, pending.signInId, 'verifier'),
    );
    if (verifier === null) return end('unavailable');
    let client: ClientIdentity;
    let registeredSecret: string | null = null;
    if (oauth.client.kind === 'configured') {
      const held = configuredClient(oauth);
      if (held === undefined) return end('not_configured');
      client = {
        clientId: held.clientId,
        clientSecret: held.clientSecret,
        authMethod: held.authMethod,
      };
    } else {
      registeredSecret =
        pending.clientSecret === null
          ? null
          : sealer.open(
              pending.clientSecret,
              signInBinding(workspaceId, connectionId, pending.signInId, 'client_secret'),
            );
      if (pending.clientSecret !== null && registeredSecret === null) return end('unavailable');
      client = {
        clientId: oauth.client.clientId,
        clientSecret: registeredSecret,
        authMethod: oauth.client.authMethod,
      };
    }

    const answer = await relay.exchange({
      ...client,
      tokenEndpoint: oauth.tokenEndpoint,
      code: response.code,
      codeVerifier: verifier,
      redirectUri,
      resource: oauth.resource,
    });
    if (answer.kind === 'refused') {
      ports.log.warn(
        refusedLine(connectionId, workspaceId, 'its code was exchanged', answer.code),
        {
          workspaceId,
          connectionId,
        },
      );
      return end('refused');
    }
    if (answer.kind !== 'tokens') return end('unavailable');
    const { accessToken, refreshToken } = answer;
    const given: RevokedToken[] = [
      ...(refreshToken === null
        ? []
        : [{ token: refreshToken, tokenKind: 'refresh_token' as const }]),
      { token: accessToken, tokenKind: 'access_token' },
    ];
    /**
     * Gives up what the service just gave: the app keeps none of it, but for a token the connection
     * still holds, which a service may hand out again.
     */
    const unkept = () =>
      ports.later(async () => {
        const now = await store.signInNow(workspaceId, connectionId).catch(() => null);
        const { access = null, refresh = null } = now?.secrets ?? {};
        const opened = (secret: StoredSecret | null, purpose: 'access_token' | 'refresh_token') =>
          secret && sealer.open(secret.sealed, sealBinding(workspaceId, connectionId, purpose));
        const held = new Set([opened(refresh, 'refresh_token'), opened(access, 'access_token')]);
        const gone = given.filter(({ token }) => !held.has(token));
        await ports.credentials.revokeTokens(oauth, client, gone);
      });
    const seal = (
      secret: string,
      purpose: 'access_token' | 'refresh_token' | 'client_secret',
    ): StoredSecret => ({
      sealed: sealer.seal(secret, sealBinding(workspaceId, connectionId, purpose)),
      keyId: sealer.keyId,
    });
    const settings = signedInSettings(connection.settings.url, oauth);
    let saved: Awaited<ReturnType<ConnectionStore['saveSignIn']>>;
    /** What its server said, where it was asked before the sign-in replaced anything. */
    let outcome: CheckOutcome | null = null;
    try {
      // What it holds may be shown once and never again (a key, a client secret), so it stays until
      // the new sign-in is seen to work.
      if (await holdsAnything(workspaceId, connectionId)) {
        const tried = await ports.trySignIn(connection, settings, accessToken);
        if (tried.kind !== 'works') {
          unkept();
          ports.log.warn(
            `A sign-in to MCP connection ${connectionId} (workspace ${workspaceId}) replaced nothing: ${
              tried.kind === 'refused' ? 'its server refused it' : 'its server could not be asked'
            }.`,
            { workspaceId, connectionId },
          );
          return end(tried.kind === 'refused' ? 'server_refused' : 'server_unchecked');
        }
        outcome = tried.outcome;
      }
      // Asked again: the service took its time, and someone out by now connects nothing.
      if (!(await mayManage())) {
        unkept();
        return end('not_allowed');
      }
      saved = await store.saveSignIn(workspaceId, connectionId, {
        version: pending.credentialVersion,
        settings,
        outcome,
        tokens: {
          access: { ...seal(accessToken, 'access_token'), ...lifeOf(now, answer.expiresIn) },
          refresh: refreshToken === null ? null : seal(refreshToken, 'refresh_token'),
          grantedBy: personId,
        },
        clientSecret: registeredSecret === null ? null : seal(registeredSecret, 'client_secret'),
      });
    } catch (error) {
      unkept();
      throw error;
    }
    if (saved.kind === 'not_found') {
      unkept();
      return end('connection_changed');
    }
    const { replaced } = saved;
    if (replaced !== null) {
      const kept = refreshToken === null ? [accessToken] : [accessToken, refreshToken];
      ports.later(() => ports.credentials.revoke(replaced, kept));
    }
    // Someone taken out of the workspace as their tokens were saved: whichever came first, they
    // are gone (`forgetSignInsOf` locks the connection as the save does).
    if ((await ports.membership.roleOf(personId, workspaceId)) === null) {
      const forgotten = await store.forgetPerson(workspaceId, personId);
      ports.later(async () => {
        for (const signIn of forgotten) await ports.credentials.revoke(signIn);
      });
      return end('not_allowed');
    }
    if (outcome !== null) return end('connected');
    try {
      await ports.afterSignIn({ workspaceId, connectionId });
    } catch (error) {
      ports.log.error(
        `Reading the tools of MCP connection ${connectionId} (workspace ${workspaceId}) after its sign-in failed.`,
        { workspaceId, connectionId, err: error },
      );
    }
    return end('connected');
  }

  return {
    /**
     * Each way the server at `url` may be connected: a sign-in (whether Consola can use one, at
     * which host its page is, and whether the two are one site), a service account's client id and
     * secret (whether it takes them, and the host the secret goes to), and an API key (which can
     * always be tried). An owner's or admin's question, since it has the relay connect to an address
     * they type.
     */
    async options(caller: Caller, url: string): Promise<SignInOptions> {
      if (!mayManageConnections(caller.role)) return NOT_ALLOWED;
      const ready = configured();
      if (ready.kind !== 'ready') return ready;
      const problem = mcpUrlProblem(url, policy);
      if (problem !== null) return { kind: 'invalid', message: problem };
      const ways = await ready.relay.options(url);
      if (ways.kind === 'relay_unavailable') return RELAY_UNAVAILABLE;
      const { signIn: found, clientCredentials: service } = ways;
      const sameSite = (address: URL) => ports.sameSite(address.hostname, new URL(url).hostname);
      const others: OtherWays = {
        clientCredentials:
          service.kind === 'none'
            ? { offered: false, reason: service.reason }
            : {
                offered: true,
                tokenHost: tokenHostOf(service),
                sameSite: sameSite(new URL(service.tokenEndpoint)),
              },
        apiKey: apiKeyOption(url),
      };
      if (found.kind === 'none') {
        return { kind: 'options', offered: false, reason: found.reason, ...others };
      }
      if (chooseClient(found, { metadataDocument, configured: ports.configured }) === null) {
        const reason = noClientReason(found, { metadataDocument });
        return { kind: 'options', offered: false, reason, ...others };
      }
      const signIn = new URL(found.authorizationEndpoint);
      return {
        kind: 'options',
        offered: true,
        signInHost: signIn.host,
        sameSite: sameSite(signIn),
        ...others,
      };
    },

    /**
     * Begins a sign-in to a connection, as the caller, and answers the address of the sign-in page,
     * where the browser goes. Whatever the connection acts as now (a key, a service account, or a
     * sign-in: Reconnect) works until the new sign-in finishes and its server takes it, which
     * replaces it, as whoever asks now; unless it was given other credentials meanwhile, which then
     * stay.
     * `shown` is what the person was told before they said yes: whose account (`signInHost`) the
     * server at which address (`url`) will use, and the connection as it was then. Any of them
     * different now is refused, so neither a server nor an edit can send them somewhere else in
     * between, and nobody replaces a change they did not see. A sign-in the person began to it
     * before is replaced.
     */
    async start(caller: Caller, connectionId: string, shown: SignInShown): Promise<SignInStart> {
      if (!mayManageConnections(caller.role)) return NOT_ALLOWED;
      const ready = configured();
      if (ready.kind !== 'ready') return ready;
      const { relay, sealer } = ready;
      const { workspaceId, personId, sessionId } = caller;
      const connection = await store.findMcp(workspaceId, connectionId);
      if (connection === null) return NOT_FOUND;
      if (connection.settings.url !== shown.url) return { kind: 'address-changed' };
      if (connection.credentialVersion !== shown.credentialVersion) {
        return { kind: 'connection-changed' };
      }
      if (!mayStart(personId)) return { kind: 'too-many' };

      const offer = await relay.discover(connection.settings.url);
      if (offer.kind === 'relay_unavailable') return RELAY_UNAVAILABLE;
      if (offer.kind === 'none') return { kind: 'no-sign-in', reason: offer.reason };
      const choice = chooseClient(offer, { metadataDocument, configured: ports.configured });
      if (choice === null) {
        return { kind: 'no-sign-in', reason: noClientReason(offer, { metadataDocument }) };
      }
      if (new URL(offer.authorizationEndpoint).host !== shown.signInHost) {
        return { kind: 'sign-in-moved' };
      }

      let client: SignInClient;
      let clientSecret: string | null = null;
      if (choice.kind === 'metadata_document') {
        client = { kind: 'metadata_document', clientId: choice.clientId, authMethod: 'none' };
      } else if (choice.kind === 'configured') {
        // Its secret stays in the configuration, bound to its issuer: it is never kept here.
        client = {
          kind: 'configured',
          clientId: choice.client.clientId,
          authMethod: choice.client.authMethod,
        };
      } else {
        const registered = await relay.register({
          registrationEndpoint: choice.registrationEndpoint,
          redirectUri,
          clientName: MCP_CLIENT_NAME,
          clientUri: origin,
          authMethod: choice.authMethod,
          scope: offer.scope,
        });
        if (registered.kind === 'refused') {
          ports.log.warn(
            refusedLine(connectionId, workspaceId, 'Consola registered there', registered.code),
            { workspaceId, connectionId },
          );
          return {
            kind: 'registration-refused',
            reason: registered.code === 'invalid_redirect_uri' ? 'redirect' : 'other',
          };
        }
        if (registered.kind !== 'registered') return RELAY_UNAVAILABLE;
        client = {
          kind: 'registered',
          clientId: registered.clientId,
          authMethod: registered.authMethod,
        };
        clientSecret = registered.clientSecret;
      }

      const settings: OAuthSettings = {
        issuer: offer.issuer,
        authorizationEndpoint: offer.authorizationEndpoint,
        tokenEndpoint: offer.tokenEndpoint,
        revocationEndpoint: offer.revocationEndpoint,
        resource: offer.resource,
        scope: offer.scope,
        issPromised: offer.issPromised,
        client,
      };
      const signInId = ports.random.signInId();
      const { verifier, challenge } = ports.random.pkce();
      const now = ports.clock.nowSeconds();
      const expiresAt = now + SIGN_IN_LIFETIME_SECONDS;
      const state = ports.states.sign({ signInId, expiresAt });
      const url = authorizationAddress(
        settings.authorizationEndpoint,
        {
          clientId: client.clientId,
          redirectUri,
          state,
          codeChallenge: challenge,
          resource: settings.resource,
          scope: settings.scope,
        },
        policy,
      );
      if (url === null) return { kind: 'no-sign-in', reason: 'unsafe_address' };
      const kept = await store.insertSignIn({
        workspaceId,
        signInId,
        connectionId,
        personId,
        sessionId,
        url: connection.settings.url,
        credentialVersion: connection.credentialVersion,
        settings,
        verifier: sealer.seal(
          verifier,
          signInBinding(workspaceId, connectionId, signInId, 'verifier'),
        ),
        clientSecret:
          clientSecret === null
            ? null
            : sealer.seal(
                clientSecret,
                signInBinding(workspaceId, connectionId, signInId, 'client_secret'),
              ),
        createdAt: nowIso(now),
        expiresAt: nowIso(expiresAt),
      });
      return kept === 'not_found' ? NOT_FOUND : { kind: 'started', url };
    },

    /**
     * The callback: finishes the sign-in the response's state names, checked in this order, each
     * before anything trusts the response (see the file's note). It answers how it ended, from a
     * fixed list, with the connection it was for, and nothing else: the route sends the browser to
     * the app's own page with both. A failure past the sign-in being taken is a `SignInNotKept`.
     */
    async finish(asking: SignInAsking, response: SignInResponse): Promise<SignInEnd> {
      const ready = configured();
      if (ready.kind !== 'ready') return ended('not_configured');
      const state = response.state === undefined ? null : ports.states.read(response.state);
      if (state === null) return ended('bad_state');
      const now = ports.clock.nowSeconds();
      const late = state.expiresAt < now;
      if (asking === null) return ended(late ? 'expired' : 'signed_out');
      // Taken once, and only by the person and session that began it: a response replayed, or its
      // code sent again, finds nothing, and a link someone else made finishes nothing here and
      // leaves their pending sign-in as it was. One too late is taken too, to say where it was for.
      const pending = await store.takeSignIn(state.signInId, asking);
      if (late) return ended('expired', pending?.connectionId ?? null);
      if (pending === null) return ended('bad_state');
      try {
        return await finishTaken(ready, pending, response, now);
      } catch (error) {
        throw new SignInNotKept(pending.connectionId, error);
      }
    },
  };
}

/** Signing in to MCP servers, as `createMcpSignIn` makes it. */
export type McpSignIn = ReturnType<typeof createMcpSignIn>;
