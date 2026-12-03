/**
 * Signing in to an MCP server (CON-270, "Cloud · Plan: MCP connections by signing in (step 6)"):
 * an owner or admin connects a server with their own account at its service, by OAuth, as MCP's
 * authorization spec (revision 2026-07-28) says, with RFC 9728, 8414, 7591, 8707 and 9207 and the
 * Client ID Metadata Document draft. The relay reads and checks the server's metadata and makes
 * every request; the app keeps the state, PKCE's verifier and the tokens, sealed, and never
 * connects to the server or its authorization server itself.
 *
 * Plain rules, no I/O.
 */

import type { Sealed } from './slack.js';

/** How a client says who it is at a token endpoint. */
export const CLIENT_AUTH_METHODS = ['none', 'client_secret_basic', 'client_secret_post'] as const;
export type ClientAuthMethod = (typeof CLIENT_AUTH_METHODS)[number];

export const isClientAuthMethod = (value: unknown): value is ClientAuthMethod =>
  CLIENT_AUTH_METHODS.some((method) => method === value);

/**
 * How a sign-in's client came to be, in the order one is chosen (`chooseClient`): Consola's
 * Client ID Metadata Document, a client registered by hand for the issuer (`MCP_OAUTH_CLIENTS`),
 * or one the issuer registered for this sign-in.
 */
export type SignInClientKind = 'metadata_document' | 'configured' | 'registered';
export type SignInClient = {
  kind: SignInClientKind;
  clientId: string;
  authMethod: ClientAuthMethod;
};

/**
 * Why a server cannot be signed in to: the relay's reasons, and the app's own (`OWN_REASONS`):
 * `no_client`, no client Consola can be, and `needs_public_address`, a service that takes only apps
 * it can look up at a public https address, which this deployment's `PUBLIC_URL` is not.
 */
export const NO_SIGN_IN_REASONS = [
  'no_sign_in',
  'resource_mismatch',
  'issuer_mismatch',
  'no_pkce',
  'unsupported',
  'unsafe_address',
  'unreachable',
  'no_client',
  'needs_public_address',
] as const;
export type NoSignInReason = (typeof NO_SIGN_IN_REASONS)[number];

/** The reasons that are the app's own, which the relay never answers. */
export type OwnNoSignInReason = 'no_client' | 'needs_public_address';
export const isOwnReason = (reason: NoSignInReason): reason is OwnNoSignInReason =>
  reason === 'no_client' || reason === 'needs_public_address';

/** What a service's refusal to register Consola is about: where it would send people back, or not. */
export const REGISTRATION_REFUSALS = ['redirect', 'other'] as const;
export type RegistrationRefusal = (typeof REGISTRATION_REFUSALS)[number];

/** What a server's sign-in is, as the relay read and checked it (its `discover`). */
export type SignInOffer = {
  /** The resource a token is for (RFC 8707), as the server names it: the address, or a parent. */
  resource: string;
  issuer: string;
  authorizationEndpoint: string;
  tokenEndpoint: string;
  registrationEndpoint: string | null;
  revocationEndpoint: string | null;
  /** The scopes to ask for, space-separated, or null to ask for none by name. */
  scope: string | null;
  clientIdMetadataDocument: boolean;
  issPromised: boolean;
  authMethods: ClientAuthMethod[];
};

/**
 * A connection's sign-in as it keeps it in its settings: no secret, only where its tokens come
 * from and are for. Its tokens and, for a registered client, its secret are `connection_secret`
 * rows, sealed for the connection (`sealBinding`).
 */
export type OAuthSettings = {
  issuer: string;
  authorizationEndpoint: string;
  tokenEndpoint: string;
  revocationEndpoint: string | null;
  resource: string;
  scope: string | null;
  issPromised: boolean;
  client: SignInClient;
};

/**
 * A client registered by hand at one issuer (`MCP_OAUTH_CLIENTS`): bound to that issuer, so its
 * secret goes to that issuer's token endpoint and no other's.
 */
export type ConfiguredClient = {
  issuer: string;
  clientId: string;
  clientSecret: string | null;
  authMethod: ClientAuthMethod;
};

/** The client a sign-in uses, or how it gets one, or null when it can have none. */
export type ClientChoice =
  | { kind: 'metadata_document'; clientId: string }
  | { kind: 'configured'; client: ConfiguredClient }
  | { kind: 'register'; registrationEndpoint: string; authMethod: ClientAuthMethod }
  | null;

/**
 * The client a sign-in uses, in the plan's order (it puts the metadata document before a client
 * registered by hand, where MCP's spec says the hand-registered one first): Consola's Client ID
 * Metadata Document, where the issuer takes one and this deployment can serve one (an https
 * `PUBLIC_URL` an issuer can reach: `metadataDocument`); then a client registered by hand for
 * this very issuer, compared as text (never another issuer's: its secret is that issuer's);
 * then registering one, as a public client where the issuer takes one, else with a secret.
 */
export function chooseClient(
  offer: SignInOffer,
  options: { metadataDocument: string | null; configured: readonly ConfiguredClient[] },
): ClientChoice {
  if (offer.clientIdMetadataDocument && options.metadataDocument !== null) {
    return { kind: 'metadata_document', clientId: options.metadataDocument };
  }
  const configured = options.configured.find((client) => client.issuer === offer.issuer);
  if (configured !== undefined) return { kind: 'configured', client: configured };
  if (offer.registrationEndpoint === null) return null;
  const authMethod = (['none', 'client_secret_basic', 'client_secret_post'] as const).find(
    (method) => offer.authMethods.includes(method),
  );
  return authMethod === undefined
    ? null
    : { kind: 'register', registrationEndpoint: offer.registrationEndpoint, authMethod };
}

/** Why a sign-in can have no client (`chooseClient` answered null). */
export function noClientReason(
  offer: SignInOffer,
  options: { metadataDocument: string | null },
): OwnNoSignInReason {
  return offer.clientIdMetadataDocument && options.metadataDocument === null
    ? 'needs_public_address'
    : 'no_client';
}

const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]']);
const IPV4 = /^\d{1,3}(?:\.\d{1,3}){3}$/;

/**
 * Whether `value` is an address a person may be sent to, or the app's own callback be: https at a
 * host name, with no user, password or fragment; `http` only on loopback, and only with
 * `loopback` (`RELAY_ALLOW_LOOPBACK`, in development). Never an IP address but loopback's.
 */
export function isSafeAddress(value: string, policy: { loopback: boolean }): boolean {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return false;
  }
  if (url.username !== '' || url.password !== '' || value.includes('#')) return false;
  const loopback = LOOPBACK_HOSTS.has(url.hostname);
  if (loopback) return policy.loopback && (url.protocol === 'https:' || url.protocol === 'http:');
  if (url.protocol !== 'https:') return false;
  return !(url.hostname.startsWith('[') || IPV4.test(url.hostname));
}

/** What an authorization request carries (RFC 6749 §4.1.1, 7636, 8707). */
export type AuthorizationRequest = {
  clientId: string;
  redirectUri: string;
  state: string;
  codeChallenge: string;
  resource: string;
  scope: string | null;
};

/**
 * The sign-in page's address with the request's parameters, or null when the page is not one a
 * person may be sent to (`isSafeAddress`). The page's own query stays, but every parameter of the
 * request is the app's: a page that names its own `redirect_uri` or `state` has them replaced.
 */
export function authorizationAddress(
  endpoint: string,
  request: AuthorizationRequest,
  policy: { loopback: boolean },
): string | null {
  if (!isSafeAddress(endpoint, policy)) return null;
  const url = new URL(endpoint);
  const set = (name: string, value: string) => url.searchParams.set(name, value);
  set('response_type', 'code');
  set('client_id', request.clientId);
  set('redirect_uri', request.redirectUri);
  set('state', request.state);
  set('code_challenge', request.codeChallenge);
  set('code_challenge_method', 'S256');
  set('resource', request.resource);
  if (request.scope === null) url.searchParams.delete('scope');
  else set('scope', request.scope);
  return url.href;
}

/**
 * Whether an authorization response's `iss` (RFC 9207) says the issuer the sign-in was started
 * with, as MCP's table says: a present `iss` is compared as text, with no normalisation; an absent
 * one passes only from an issuer that does not promise it. (An issuer that does not promise it
 * also has its sign-in page on its own origin, which the relay checks: the plan's stricter rule.)
 */
export function issuerAnswered(
  recorded: string,
  promised: boolean,
  iss: string | undefined,
): boolean {
  return iss === undefined ? !promised : iss === recorded;
}

/** Where the service sends a person back after signing in: the app's own callback. */
export const MCP_SIGN_IN_CALLBACK_PATH = '/api/mcp-connections/oauth/callback';
/** Where Consola's Client ID Metadata Document is served: its address is the client's id. */
export const MCP_CLIENT_METADATA_PATH = '/api/mcp-connections/oauth/client-metadata.json';
/** The name a service shows on its sign-in page, for a client Consola registers or describes. */
export const MCP_CLIENT_NAME = 'Consola';

/**
 * Consola's Client ID Metadata Document's address at `publicUrl`, or null when no issuer could
 * fetch it: only an https origin on a host name that is not this machine's.
 */
export function metadataDocumentAddress(publicUrl: string): string | null {
  const url = new URL(publicUrl);
  if (url.protocol !== 'https:' || LOOPBACK_HOSTS.has(url.hostname)) return null;
  return `${url.origin}${MCP_CLIENT_METADATA_PATH}`;
}

/**
 * Consola's Client ID Metadata Document (draft-ietf-oauth-client-id-metadata-document): its
 * `client_id` is its own address, and its one redirect the app's callback. A public client: it
 * proves itself with PKCE, and holds no secret.
 */
export function clientMetadataDocument(publicUrl: string): {
  client_id: string;
  client_name: string;
  client_uri: string;
  redirect_uris: string[];
  grant_types: string[];
  response_types: string[];
  token_endpoint_auth_method: 'none';
} {
  const { origin } = new URL(publicUrl);
  return {
    client_id: `${origin}${MCP_CLIENT_METADATA_PATH}`,
    client_name: MCP_CLIENT_NAME,
    client_uri: origin,
    redirect_uris: [`${origin}${MCP_SIGN_IN_CALLBACK_PATH}`],
    grant_types: ['authorization_code', 'refresh_token'],
    response_types: ['code'],
    token_endpoint_auth_method: 'none',
  };
}

/** How long a sign-in may take, from its start to its callback. */
export const SIGN_IN_LIFETIME_SECONDS = 600;

/**
 * What a sign-in's state carries to the service and back, signed: which pending sign-in it is, and
 * until when. Nothing else: the session it began in, the person, the workspace and the connection
 * are read from the pending sign-in's own row, so a service learns none of them.
 */
export type SignInState = { signInId: string; expiresAt: number };

/** A sign-in begun and not finished: kept until its callback takes it, once, or it expires. */
export type PendingSignIn = {
  workspaceId: string;
  signInId: string;
  connectionId: string;
  personId: string;
  sessionId: string;
  /** The connection's address when the sign-in began: one that changed since finishes nothing. */
  url: string;
  /** The connection's `credentialVersion` then: one replaced since finishes nothing either. */
  credentialVersion: number;
  /** The sign-in the connection takes on once it finishes. */
  settings: OAuthSettings;
  /** PKCE's verifier, sealed for this sign-in (`signInBinding`). */
  verifier: Sealed;
  /** A registered client's secret, sealed for this sign-in, or null. */
  clientSecret: Sealed | null;
  createdAt: string;
  expiresAt: string;
};

/** How a sign-in's callback ended, as the page is told (`?mcp=<result>`). */
export const MCP_SIGN_IN_RESULTS = [
  'connected',
  /** The person said no at the service. */
  'denied',
  /** The service refused the code, or answered no tokens. */
  'refused',
  /** No state, one the app did not sign, another session's or person's, or one used already. */
  'bad_state',
  'expired',
  'signed_out',
  /** The person is no longer an owner or admin of the workspace. */
  'not_allowed',
  /** `iss` did not name the issuer the sign-in began with (mix-up). */
  'issuer_mismatch',
  /** The connection is gone, or its address or what it acts with was changed since. */
  'connection_changed',
  /** The person signed in, and the connection's server refused them: it keeps what it acted with. */
  'server_refused',
  /** The person signed in, and the server's tools could not be read: it keeps what it acted with. */
  'server_unchecked',
  /** The relay did not answer, or the service said to try later. */
  'unavailable',
  /** The service said yes, and the app could not keep it: its own database failed. */
  'not_saved',
  /** No relay, no `CONNECTION_SECRETS_KEY`: nothing can be signed in to here. */
  'not_configured',
] as const;
export type McpSignInResult = (typeof MCP_SIGN_IN_RESULTS)[number];

/**
 * How many sign-ins one person may begin in `STARTS_WINDOW_SECONDS`: each has the relay ask a
 * server and its service, and may register a client there. As many credentials may they try in it,
 * counted apart.
 */
export const STARTS_PER_PERSON = 10;
export const STARTS_WINDOW_SECONDS = 600;

/**
 * How long before its end an access token is refreshed, in seconds: past the relay's minute of
 * keeping an answer (`RELAY_ANSWER_SECONDS`), so the relay never holds one that ends meanwhile.
 */
export const REFRESH_BEFORE_SECONDS = 120;

/**
 * How long a token is used, at the least, before another is asked for, in seconds: one of a few
 * seconds would otherwise have its token address asked at every ask.
 */
export const REFRESH_APART_SECONDS = 5;

/**
 * How long one refresh may hold a connection's lease, in seconds: past the longest its ask may
 * take (the app waits 25 s for the relay) and its saving after, so only a refresh whose process
 * died leaves one to be taken over.
 */
export const REFRESH_LEASE_SECONDS = 60;

/** How often a refresh looks again at a lease another process holds, in milliseconds. */
export const REFRESH_LOOK_MS = 500;

/** How long a refresh that failed to reach the service is remembered, so a queue does not repeat it. */
export const REFRESH_FAILED_SECONDS = 5;

/**
 * How long an ask waits for a refresh, in milliseconds. The relay gives up on a resolve after 5 s,
 * so a run's ask stops before it, and gets the token the refresh saves at its next ask; a person's
 * Check waits as long as the relay may take to ask the service.
 */
export const RUN_WAITS_MS = 4000;
export const CHECK_WAITS_MS = 25_000;

/**
 * How long a token got because the one before was refused says, refused in turn, that its
 * credentials are no good: past the time a run's session takes to open with it.
 */
export const REFUSED_AGAIN_SECONDS = 120;

/** How long to wait before each try at saving a refresh, in milliseconds: the first at once. */
export const REFRESH_SAVES_MS = [0, 500, 2000, 5000] as const;

/** When an access token came and when it ends (ISO 8601), each null when that is not known. */
export type TokenLife = { issuedAt: string | null; expiresAt: string | null };

/**
 * Whether an access token may still be used as it is. It is refreshed `REFRESH_BEFORE_SECONDS`
 * before its end, or past half of its life when that is shorter: one that lives a minute is always
 * within two minutes of its end. Either way no sooner than `REFRESH_APART_SECONDS` after it came.
 */
export function tokenFresh({ issuedAt, expiresAt }: TokenLife, nowSeconds: number): boolean {
  if (expiresAt === null) return true;
  const ends = Date.parse(expiresAt) / 1000;
  if (!Number.isFinite(ends)) return false;
  const issued = issuedAt === null ? Number.NaN : Date.parse(issuedAt) / 1000;
  if (!Number.isFinite(issued)) return ends - nowSeconds > REFRESH_BEFORE_SECONDS;
  if (nowSeconds - issued < REFRESH_APART_SECONDS) return true;
  return ends - nowSeconds > Math.min(REFRESH_BEFORE_SECONDS, (ends - issued) / 2);
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const textOrNull = (value: unknown): value is string | null =>
  value === null || typeof value === 'string';

/** A connection's or a pending sign-in's stored sign-in, read strictly; null for anything else. */
export function readOAuthSettings(value: unknown): OAuthSettings | null {
  if (!isRecord(value) || !isRecord(value.client)) return null;
  const { client } = value;
  if (
    typeof value.issuer !== 'string' ||
    typeof value.authorizationEndpoint !== 'string' ||
    typeof value.tokenEndpoint !== 'string' ||
    !textOrNull(value.revocationEndpoint) ||
    typeof value.resource !== 'string' ||
    !textOrNull(value.scope) ||
    typeof value.issPromised !== 'boolean' ||
    (client.kind !== 'metadata_document' &&
      client.kind !== 'configured' &&
      client.kind !== 'registered') ||
    typeof client.clientId !== 'string' ||
    !isClientAuthMethod(client.authMethod)
  ) {
    return null;
  }
  return {
    issuer: value.issuer,
    authorizationEndpoint: value.authorizationEndpoint,
    tokenEndpoint: value.tokenEndpoint,
    revocationEndpoint: value.revocationEndpoint,
    resource: value.resource,
    scope: value.scope,
    issPromised: value.issPromised,
    client: { kind: client.kind, clientId: client.clientId, authMethod: client.authMethod },
  };
}
