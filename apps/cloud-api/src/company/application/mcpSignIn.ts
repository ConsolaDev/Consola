import type { Caller } from '../domain/caller.js';
import { mayManageConnections } from '../domain/connections.js';
import { mcpUrlProblem, sealBinding, signInBinding } from '../domain/mcpConnections.js';
import {
  MCP_CLIENT_NAME,
  MCP_SIGN_IN_CALLBACK_PATH,
  SIGN_IN_LIFETIME_SECONDS,
  authorizationAddress,
  chooseClient,
  issuerAnswered,
  metadataDocumentAddress,
} from '../domain/mcpSignIn.js';
import type {
  ConfiguredClient,
  McpSignInResult,
  NoSignInReason,
  OAuthSettings,
  SignInClient,
} from '../domain/mcpSignIn.js';
import type {
  BoundSealer,
  ClientIdentity,
  ConnectionStore,
  RelaySignIn,
  SignInRandom,
  SignInStateSigner,
  StoredSecret,
} from './connectionPorts.js';
import { endsAt } from './mcpCredentials.js';
import type { Clock, MembershipReader } from './ports.js';

/*
 * Signing in to an MCP server (CON-270; "Cloud · Plan: MCP connections by signing in (step 6)"):
 *
 * 1. `options`: whether a server offers a sign-in Consola can use. The relay asks it (`discover`).
 * 2. `start`: for a connection that signs in, the client is chosen (Consola's metadata document,
 *    a client registered by hand for the issuer, or one the issuer registers now), PKCE's verifier
 *    made and sealed with the pending sign-in, a state signed for this session, workspace, person,
 *    connection and pending sign-in, and the sign-in page's address answered. The browser goes.
 * 3. `finish`, the callback: the state is the app's and this session's own, the pending sign-in is
 *    taken once (so a code is spent once), `iss` names the issuer it began with, the person is still
 *    an owner or admin, the connection still signs in at the same address; then the relay
 *    exchanges the code, and the tokens are sealed and saved before the server's tools are read.
 *
 * Every request of it goes out through the relay's guard: the app never connects to a server or
 * its authorization server. No token, code, verifier or client secret is in an answer or a report
 * line, and the callback's answer is only ever the app's own page, with a result from a fixed list.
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
  /** Reads the server's tools with the new token, once a sign-in is saved: the connection's Check. */
  afterSignIn: (target: { workspaceId: string; connectionId: string }) => Promise<void>;
  report: (line: string) => void;
};

const NOT_ALLOWED = { kind: 'not-allowed' } as const;
const NOT_FOUND = { kind: 'not-found' } as const;
const NOT_CONFIGURED = { kind: 'not-configured' } as const;
const RELAY_NOT_CONFIGURED = { kind: 'relay-not-configured' } as const;
const RELAY_UNAVAILABLE = { kind: 'relay-unavailable' } as const;

export type SignInOptions =
  | { kind: 'options'; offered: true; signInHost: string }
  | { kind: 'options'; offered: false; reason: NoSignInReason }
  | { kind: 'invalid'; message: string }
  | typeof NOT_ALLOWED
  | typeof NOT_CONFIGURED
  | typeof RELAY_NOT_CONFIGURED
  | typeof RELAY_UNAVAILABLE;

export type SignInStart =
  | { kind: 'started'; url: string }
  | { kind: 'no-sign-in'; reason: NoSignInReason }
  /** The connection holds an API key: it is removed and added again to sign in. */
  | { kind: 'not-oauth' }
  /** The issuer refused to register Consola as a client. */
  | { kind: 'registration-refused' }
  | typeof NOT_ALLOWED
  | typeof NOT_FOUND
  | typeof NOT_CONFIGURED
  | typeof RELAY_NOT_CONFIGURED
  | typeof RELAY_UNAVAILABLE;

/** What the callback was given: the authorization response's parameters, as the URL held them. */
export type SignInResponse = {
  code?: string;
  state?: string;
  iss?: string;
  error?: string;
};

/** Who the callback's session says is asking, or null for no session. */
export type SignInAsking = { personId: string; sessionId: string } | null;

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

  /** The client a hand-registered sign-in uses, as the configuration holds it now. */
  const configuredClient = (oauth: OAuthSettings): ConfiguredClient | undefined =>
    ports.configured.find(
      (client) => client.issuer === oauth.issuer && client.clientId === oauth.client.clientId,
    );

  return {
    /**
     * Whether the server at `url` offers a sign-in Consola can use, and at which host its page
     * is: an owner's or admin's question, since it has the relay connect to an address they type.
     */
    async options(caller: Caller, url: string): Promise<SignInOptions> {
      if (!mayManageConnections(caller.role)) return NOT_ALLOWED;
      const ready = configured();
      if (ready.kind !== 'ready') return ready;
      const problem = mcpUrlProblem(url, policy);
      if (problem !== null) return { kind: 'invalid', message: problem };
      const found = await ready.relay.discover(url);
      if (found.kind === 'relay_unavailable') return RELAY_UNAVAILABLE;
      if (found.kind === 'none') return { kind: 'options', offered: false, reason: found.reason };
      if (chooseClient(found, { metadataDocument, configured: ports.configured }) === null) {
        return { kind: 'options', offered: false, reason: 'no_client' };
      }
      return {
        kind: 'options',
        offered: true,
        signInHost: new URL(found.authorizationEndpoint).host,
      };
    },

    /**
     * Begins a sign-in to a connection that signs in, as the caller, and answers the address of
     * the sign-in page, where the browser goes. A connection signed in already signs in again
     * (Reconnect), as whoever asks now: its tokens are replaced once the new sign-in finishes.
     */
    async start(caller: Caller, connectionId: string): Promise<SignInStart> {
      if (!mayManageConnections(caller.role)) return NOT_ALLOWED;
      const ready = configured();
      if (ready.kind !== 'ready') return ready;
      const { relay, sealer } = ready;
      const { workspaceId, personId, sessionId } = caller;
      const connection = await store.findMcp(workspaceId, connectionId);
      if (connection === null) return NOT_FOUND;
      if (connection.settings.auth !== 'oauth') return { kind: 'not-oauth' };

      const offer = await relay.discover(connection.settings.url);
      if (offer.kind === 'relay_unavailable') return RELAY_UNAVAILABLE;
      if (offer.kind === 'none') return { kind: 'no-sign-in', reason: offer.reason };
      const choice = chooseClient(offer, { metadataDocument, configured: ports.configured });
      if (choice === null) return { kind: 'no-sign-in', reason: 'no_client' };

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
        if (registered.kind === 'refused') return { kind: 'registration-refused' };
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
      const state = ports.states.sign({
        workspaceId,
        connectionId,
        personId,
        sessionId,
        signInId,
        expiresAt,
      });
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
      await store.insertSignIn(
        {
          workspaceId,
          signInId,
          connectionId,
          personId,
          sessionId,
          url: connection.settings.url,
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
        },
        nowIso(now),
      );
      return { kind: 'started', url };
    },

    /**
     * The callback: finishes the sign-in the response's state names, checked in this order, each
     * before anything trusts the response (see the file's note). It answers how it ended, from a
     * fixed list, and nothing else: the route sends the browser to the app's own page with it.
     */
    async finish(asking: SignInAsking, response: SignInResponse): Promise<McpSignInResult> {
      const ready = configured();
      if (ready.kind !== 'ready') return 'not_configured';
      const { relay, sealer } = ready;
      const state = response.state === undefined ? null : ports.states.read(response.state);
      if (state === null) return 'bad_state';
      const now = ports.clock.nowSeconds();
      if (state.expiresAt < now) return 'expired';
      if (asking === null) return 'signed_out';
      // Another session's state, another person's above all: a link someone else made cannot
      // finish a sign-in through this person, and their pending sign-in is left as it was.
      if (asking.sessionId !== state.sessionId || asking.personId !== state.personId) {
        return 'bad_state';
      }
      const { workspaceId, connectionId, personId } = state;
      // Taken once: a response replayed, or its code sent again, finds nothing.
      const pending = await store.takeSignIn(workspaceId, state.signInId);
      if (
        pending === null ||
        pending.connectionId !== connectionId ||
        pending.personId !== personId ||
        pending.sessionId !== state.sessionId
      ) {
        return 'bad_state';
      }
      if (Date.parse(pending.expiresAt) / 1000 < now) return 'expired';
      const oauth = pending.settings;
      // MCP's table (RFC 9207): before anything of the response is used, its error included.
      if (!issuerAnswered(oauth.issuer, oauth.issPromised, response.iss)) return 'issuer_mismatch';
      if (response.error !== undefined) {
        return response.error === 'access_denied' ? 'denied' : 'refused';
      }
      const role = await ports.membership.roleOf(personId, workspaceId);
      if (role === null || !mayManageConnections(role)) return 'not_allowed';
      const connection = await store.findMcp(workspaceId, connectionId);
      if (
        connection === null ||
        connection.settings.auth !== 'oauth' ||
        connection.settings.url !== pending.url
      ) {
        return 'connection_changed';
      }
      if (response.code === undefined || !CODE.test(response.code)) return 'refused';

      const verifier = sealer.open(
        pending.verifier,
        signInBinding(workspaceId, connectionId, pending.signInId, 'verifier'),
      );
      if (verifier === null) return 'unavailable';
      let client: ClientIdentity;
      let registeredSecret: string | null = null;
      if (oauth.client.kind === 'configured') {
        const held = configuredClient(oauth);
        if (held === undefined) return 'not_configured';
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
        if (pending.clientSecret !== null && registeredSecret === null) return 'unavailable';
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
      if (answer.kind === 'refused') return 'refused';
      if (answer.kind !== 'tokens') return 'unavailable';
      const seal = (
        secret: string,
        purpose: 'access_token' | 'refresh_token' | 'client_secret',
      ): StoredSecret => ({
        sealed: sealer.seal(secret, sealBinding(workspaceId, connectionId, purpose)),
        keyId: sealer.keyId,
      });
      const saved = await store.saveSignIn(workspaceId, connectionId, {
        settings: { ...connection.settings, oauth },
        tokens: {
          access: seal(answer.accessToken, 'access_token'),
          accessExpiresAt: endsAt(now, answer.expiresIn),
          refresh: answer.refreshToken === null ? null : seal(answer.refreshToken, 'refresh_token'),
          grantedBy: personId,
        },
        clientSecret: registeredSecret === null ? null : seal(registeredSecret, 'client_secret'),
      });
      if (saved === 'not_found') return 'connection_changed';
      try {
        await ports.afterSignIn({ workspaceId, connectionId });
      } catch {
        ports.report(
          `Reading the tools of MCP connection ${connectionId} (workspace ${workspaceId}) after its sign-in failed.`,
        );
      }
      return 'connected';
    },
  };
}

/** Signing in to MCP servers, as `createMcpSignIn` makes it. */
export type McpSignIn = ReturnType<typeof createMcpSignIn>;
