/**
 * The rules of signing in to a server (MCP's authorization spec, revision 2026-07-28, with RFC
 * 9728, 8414, 7591 and 8707): how the relay reads what a server says of its sign-in, and what it
 * refuses. Everything a server sends is read strictly, by the fields named here alone.
 */

/** Whether an address may be `http` on this machine's loopback (`RELAY_ALLOW_LOOPBACK`). */
export type AddressRules = { allowLoopback: boolean };

/** How a client says who it is at a token endpoint. */
export const CLIENT_AUTH_METHODS = ['none', 'client_secret_basic', 'client_secret_post'] as const;
export type ClientAuthMethod = (typeof CLIENT_AUTH_METHODS)[number];

export const isClientAuthMethod = (value: unknown): value is ClientAuthMethod =>
  CLIENT_AUTH_METHODS.some((method) => method === value);

/** Why a server cannot be signed in to. */
export const NO_SIGN_IN_REASONS = [
  /** It answered without asking for a sign-in, or names no metadata. */
  'no_sign_in',
  /** It names another address than its own as the resource a token would be for. */
  'resource_mismatch',
  /** Its authorization server's metadata names another issuer than the one asked. */
  'issuer_mismatch',
  /** Its authorization server does not say it takes PKCE with S256. */
  'no_pkce',
  /** Its metadata cannot be read, or offers no authorization code. */
  'unsupported',
  /** An address of its sign-in is not https, not public, or not where it must be. */
  'unsafe_address',
  /** It, or its authorization server, did not answer. */
  'unreachable',
] as const;
export type NoSignInReason = (typeof NO_SIGN_IN_REASONS)[number];

/** What a server's sign-in is, once its metadata was read and checked. */
export type SignInOffer = {
  /** The resource a token is for (RFC 8707), as the server names it. */
  resource: string;
  issuer: string;
  authorizationEndpoint: string;
  tokenEndpoint: string;
  registrationEndpoint: string | null;
  revocationEndpoint: string | null;
  /** The scopes to ask for, space-separated; null to ask for none by name. */
  scope: string | null;
  /** Whether the issuer takes a Client ID Metadata Document's address as a client id. */
  clientIdMetadataDocument: boolean;
  /** Whether the issuer promises `iss` in every authorization response (RFC 9207). */
  issPromised: boolean;
  /** How a client may authenticate at the token endpoint, of those Consola can. */
  authMethods: ClientAuthMethod[];
};

/** The longest address the relay reads. */
export const URL_MAX = 2048;
/** What an address may be written with: visible ASCII, no space. */
const VISIBLE = /^[\x21-\x7e]+$/;
const LOOPBACK_NAMES = new Set(['127.0.0.1', '[::1]', 'localhost']);

export const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/**
 * `value` as an address a sign-in may use, or null: https (or http on loopback, where allowed), of
 * at most `URL_MAX` visible characters, with no user, password or fragment.
 */
export function addressOf(value: unknown, rules: AddressRules): URL | null {
  if (typeof value !== 'string' || value.length > URL_MAX || !VISIBLE.test(value)) return null;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return null;
  }
  if (url.username !== '' || url.password !== '' || value.includes('#')) return null;
  if (url.protocol === 'https:') return url;
  if (url.protocol === 'http:' && rules.allowLoopback && LOOPBACK_NAMES.has(url.hostname)) {
    return url;
  }
  return null;
}

/** Whether a host is written as an address, not a name. A URL spells IPv4 one way, dotted. */
const isIpLiteral = (hostname: string): boolean =>
  hostname.startsWith('[') || /^\d{1,3}(?:\.\d{1,3}){3}$/.test(hostname);

/** A URL's path with no slash at its end: `''` for the root. */
const trimmedPath = (url: URL): string => url.pathname.replace(/\/+$/, '');

/**
 * Whether `resource`, the resource a server names as its own, covers the server's address `url`:
 * the same origin, and the address's path or a parent of it, whole segments. So a server can ask
 * for a token only for itself: never for another origin, or a sibling path. A resource with a query
 * covers only the very same address.
 */
export function resourceCovers(resource: URL, url: URL): boolean {
  if (resource.origin !== url.origin) return false;
  if (resource.search !== '') return resource.href === url.href;
  const parent = trimmedPath(resource);
  return url.pathname === parent || url.pathname.startsWith(`${parent}/`);
}

/** Where a server's protected resource metadata is, with no address given (RFC 9728 §3.1). */
export function resourceMetadataUrls(server: URL): string[] {
  const wellKnown = `${server.origin}/.well-known/oauth-protected-resource`;
  const path = trimmedPath(server);
  return path === '' ? [wellKnown] : [`${wellKnown}${path}${server.search}`, wellKnown];
}

/** Where an issuer's metadata may be, in the order MCP says to ask (RFC 8414 §3.1 and §5). */
export function issuerMetadataUrls(issuer: URL): string[] {
  const { origin } = issuer;
  const path = trimmedPath(issuer);
  if (path === '') {
    return [
      `${origin}/.well-known/oauth-authorization-server`,
      `${origin}/.well-known/openid-configuration`,
    ];
  }
  return [
    `${origin}/.well-known/oauth-authorization-server${path}`,
    `${origin}/.well-known/openid-configuration${path}`,
    `${origin}${path}/.well-known/openid-configuration`,
  ];
}

const CHALLENGE_MAX = 8192;
/** A letter of a scheme's or a parameter's name (RFC 9110's token), or of a token68. */
const NAME_LETTER = /[!#$%&'*+\-.^_`|~0-9A-Za-z/]/;

/**
 * The parameters of a `WWW-Authenticate` header's Bearer challenge (RFC 9110 §11.6.1), by
 * lowercase name; empty with no such challenge. Text inside quotes is a value, never a challenge,
 * and a name given twice keeps its first value.
 */
export function bearerChallenge(header: string | null): Map<string, string> {
  const found = new Map<string, string>();
  if (header === null || header.length > CHALLENGE_MAX) return found;
  let at = 0;
  let bearer = false;
  const skip = (characters: string): void => {
    while (at < header.length && characters.includes(header.charAt(at))) at += 1;
  };
  while (at < header.length) {
    skip(' \t,');
    const start = at;
    while (at < header.length && NAME_LETTER.test(header.charAt(at))) at += 1;
    const word = header.slice(start, at);
    if (word === '') {
      // Nothing a challenge is written with: step over it.
      at += 1;
      continue;
    }
    const afterWord = at;
    skip(' \t');
    if (header.charAt(at) !== '=') {
      // A scheme's name (or a token68, which no Bearer challenge has).
      at = afterWord;
      bearer = word.toLowerCase() === 'bearer';
      continue;
    }
    at += 1;
    skip(' \t');
    let value = '';
    if (header.charAt(at) === '"') {
      at += 1;
      while (at < header.length && header.charAt(at) !== '"') {
        if (header.charAt(at) === '\\') at += 1;
        value += header.charAt(at);
        at += 1;
      }
      at += 1;
    } else {
      const from = at;
      while (at < header.length && !' \t,'.includes(header.charAt(at))) at += 1;
      value = header.slice(from, at);
    }
    const name = word.toLowerCase();
    if (bearer && !found.has(name)) found.set(name, value);
  }
  return found;
}

/** A scope's letters (RFC 6749 §3.3). */
const SCOPE_TOKEN = /^[\x21\x23-\x5b\x5d-\x7e]+$/;
const SCOPES_MAX = 100;
const SCOPE_CHARS_MAX = 4096;

/** Scopes as one space-separated text, each once; null for none, or for what is no list of them. */
export function scopeText(scopes: readonly unknown[]): string | null {
  const named = new Set<string>();
  for (const scope of scopes) {
    if (typeof scope !== 'string' || !SCOPE_TOKEN.test(scope)) return null;
    named.add(scope);
  }
  if (named.size === 0 || named.size > SCOPES_MAX) return null;
  const text = [...named].join(' ');
  return text.length > SCOPE_CHARS_MAX ? null : text;
}

const wordsOf = (text: string): string[] => text.split(' ').filter((word) => word !== '');

const listOf = (value: unknown): unknown[] | null =>
  Array.isArray(value) ? (value as unknown[]) : null;

/** The most authorization servers the relay tries, of those a server lists. */
const ISSUERS_MAX = 3;

/** A server's protected resource metadata (RFC 9728), as far as a sign-in needs it, or null. */
export function readResourceMetadata(
  value: unknown,
): { resource: string; issuers: string[]; scopes: unknown[] | null } | null {
  if (!isObject(value) || typeof value.resource !== 'string') return null;
  const listed = listOf(value.authorization_servers);
  if (listed === null) return null;
  return {
    resource: value.resource,
    issuers: listed
      .filter((each): each is string => typeof each === 'string')
      .slice(0, ISSUERS_MAX),
    scopes: listOf(value.scopes_supported),
  };
}

/**
 * The scopes to ask for (MCP, "Scope Selection Strategy"): the challenge's, else the resource
 * metadata's, else none by name; with `offline_access` beside them when the issuer lists it, so a
 * refresh token is given.
 */
export function scopeFor(
  challenged: string | undefined,
  supported: readonly unknown[] | null,
  issuerScopes: readonly unknown[] | null,
): string | null {
  const asked =
    challenged !== undefined && challenged.trim() !== ''
      ? scopeText(wordsOf(challenged))
      : scopeText(supported ?? []);
  if (asked === null) return null;
  return issuerScopes?.includes('offline_access')
    ? scopeText([...wordsOf(asked), 'offline_access'])
    : asked;
}

/** What an issuer's metadata says, checked, or why it cannot be signed in with. */
export type IssuerRead =
  | { kind: 'read'; issuer: Omit<SignInOffer, 'resource' | 'scope'>; scopes: unknown[] | null }
  | { kind: 'unreadable' }
  | { kind: 'refused'; reason: NoSignInReason };

const refused = (reason: NoSignInReason): IssuerRead => ({ kind: 'refused', reason });

/**
 * An issuer's metadata (RFC 8414, or OpenID Connect Discovery's), checked:
 *
 * - its `issuer` is the very text the metadata was asked for by (RFC 8414 §3.3), so no server
 *   speaks for another;
 * - it offers the authorization code, and says it takes PKCE with S256 (else MCP refuses it);
 * - every endpoint is an `addressOf`, and its sign-in page is at a name, not an IP address;
 * - with no promise of `iss` (RFC 9207), its sign-in page is on the issuer's own origin. Without
 *   `iss` nothing in the answer says who gave a code, so an issuer that names another's sign-in
 *   page as its own would be handed that one's codes (a mix-up).
 */
export function readIssuerMetadata(
  value: unknown,
  issuer: string,
  rules: AddressRules,
): IssuerRead {
  if (!isObject(value) || typeof value.issuer !== 'string') return { kind: 'unreadable' };
  if (value.issuer !== issuer) return refused('issuer_mismatch');
  const issuerUrl = addressOf(issuer, rules);
  if (issuerUrl === null) return refused('unsafe_address');

  const responses = listOf(value.response_types_supported);
  const grants = listOf(value.grant_types_supported);
  if (
    (responses !== null && !responses.includes('code')) ||
    (grants !== null && !grants.includes('authorization_code')) ||
    value.authorization_endpoint === undefined ||
    value.token_endpoint === undefined
  ) {
    return refused('unsupported');
  }
  if (!listOf(value.code_challenge_methods_supported)?.includes('S256')) {
    return refused('no_pkce');
  }

  const authorization = addressOf(value.authorization_endpoint, rules);
  const token = addressOf(value.token_endpoint, rules);
  if (authorization === null || token === null) return refused('unsafe_address');
  if (
    isIpLiteral(authorization.hostname) &&
    !(rules.allowLoopback && LOOPBACK_NAMES.has(authorization.hostname))
  ) {
    return refused('unsafe_address');
  }
  const issPromised = value.authorization_response_iss_parameter_supported === true;
  if (!issPromised && authorization.origin !== issuerUrl.origin) return refused('unsafe_address');

  // RFC 8414: a list left out means `client_secret_basic` alone.
  const methods = listOf(value.token_endpoint_auth_methods_supported) ?? ['client_secret_basic'];
  return {
    kind: 'read',
    issuer: {
      issuer,
      authorizationEndpoint: authorization.href,
      tokenEndpoint: token.href,
      registrationEndpoint: addressOf(value.registration_endpoint, rules)?.href ?? null,
      revocationEndpoint: addressOf(value.revocation_endpoint, rules)?.href ?? null,
      clientIdMetadataDocument: value.client_id_metadata_document_supported === true,
      issPromised,
      authMethods: CLIENT_AUTH_METHODS.filter((method) => methods.includes(method)),
    },
    scopes: listOf(value.scopes_supported),
  };
}

/** How a client with a secret says who it is at a token endpoint. */
export type SecretAuthMethod = Exclude<ClientAuthMethod, 'none'>;

export const isSecretAuthMethod = (value: unknown): value is SecretAuthMethod =>
  value === 'client_secret_basic' || value === 'client_secret_post';

/** Why a server takes no client id and secret. */
export const NO_CLIENT_CREDENTIALS_REASONS = [
  /** Its authorization server does not list client credentials. */
  'not_offered',
  'no_sign_in',
  'resource_mismatch',
  'issuer_mismatch',
  /** Its metadata cannot be read, or takes a secret in no way Consola sends one. */
  'unsupported',
  'unsafe_address',
  'unreachable',
] as const;
export type NoClientCredentialsReason = (typeof NO_CLIENT_CREDENTIALS_REASONS)[number];

/** Where a client id and secret are exchanged for a token, once the metadata was read and checked. */
export type ClientCredentialsOffer = {
  issuer: string;
  tokenEndpoint: string;
  /** Only one on the token address's own host: the secret goes to no other. */
  revocationEndpoint: string | null;
  resource: string;
  authMethod: SecretAuthMethod;
};

/**
 * What an issuer's metadata says of client credentials (RFC 6749 §4.4), checked: its `issuer` is
 * the very text asked for; it lists the grant (left out, RFC 8414 means it is not offered); its
 * token endpoint is an `addressOf` at a name, not an IP address. A client with a secret says who it
 * is in the first way the issuer lists of the two Consola can (RFC 8414: none listed is Basic): the
 * issuer's own order, since some document the one they list first alone. No sign-in page, code or
 * PKCE is asked for, as no person signs in.
 */
export function readClientCredentials(
  value: Record<string, unknown>,
  issuer: string,
  rules: AddressRules,
): { kind: 'read'; offer: Omit<ClientCredentialsOffer, 'resource'> } | NoClientCredentialsRead {
  if (value.issuer !== issuer) return { kind: 'refused', reason: 'issuer_mismatch' };
  if (listOf(value.grant_types_supported)?.includes('client_credentials') !== true) {
    return { kind: 'refused', reason: 'not_offered' };
  }
  if (addressOf(issuer, rules) === null) return { kind: 'refused', reason: 'unsafe_address' };
  const token = addressOf(value.token_endpoint, rules);
  if (token === null) return { kind: 'refused', reason: 'unsafe_address' };
  if (isIpLiteral(token.hostname) && !(rules.allowLoopback && LOOPBACK_NAMES.has(token.hostname))) {
    return { kind: 'refused', reason: 'unsafe_address' };
  }
  const methods = listOf(value.token_endpoint_auth_methods_supported) ?? ['client_secret_basic'];
  const authMethod = methods.find(isSecretAuthMethod);
  if (authMethod === undefined) return { kind: 'refused', reason: 'unsupported' };
  const revocation = addressOf(value.revocation_endpoint, rules);
  return {
    kind: 'read',
    offer: {
      issuer,
      tokenEndpoint: token.href,
      revocationEndpoint: revocation?.host === token.host ? revocation.href : null,
      authMethod,
    },
  };
}

export type NoClientCredentialsRead = { kind: 'refused'; reason: NoClientCredentialsReason };

/** Tokens as a token endpoint gave them. */
export type Tokens = {
  accessToken: string;
  refreshToken: string | null;
  /** How long the access token lives, in seconds, when the answer says. */
  expiresIn: number | null;
};

/** What an access token may be: it travels in a header, after `Bearer `. */
const ACCESS_TOKEN = /^[\x21-\x7e]{1,8000}$/;
/** What any other secret of a sign-in may be (RFC 6749's VSCHAR). */
export const SECRET_TEXT = /^[\x20-\x7e]{1,8192}$/;
const EXPIRES_MAX = 10 * 365 * 24 * 60 * 60;

/**
 * A token endpoint's success (RFC 6749 §5.1), or null for anything else: a Bearer access token a
 * header can carry, its lifetime, and a refresh token if it gave one. A refresh token that is no
 * text is no answer: keeping the rest would lose the connection later, with nothing said.
 */
export function readTokens(value: unknown): Tokens | null {
  if (!isObject(value)) return null;
  const { access_token: access, token_type: type, refresh_token: refresh } = value;
  if (typeof access !== 'string' || !ACCESS_TOKEN.test(access)) return null;
  if (typeof type !== 'string' || type.toLowerCase() !== 'bearer') return null;
  let refreshToken: string | null = null;
  if (refresh !== undefined && refresh !== null && refresh !== '') {
    if (typeof refresh !== 'string' || !SECRET_TEXT.test(refresh)) return null;
    refreshToken = refresh;
  }
  const seconds = Number(value.expires_in ?? Number.NaN);
  const expiresIn =
    Number.isFinite(seconds) && seconds >= 1 ? Math.min(Math.floor(seconds), EXPIRES_MAX) : null;
  return { accessToken: access, refreshToken, expiresIn };
}

/** The errors OAuth names (RFC 6749 §5.2, 7591 §3.2.2, 8707 §2). */
export const OAUTH_ERRORS = [
  'invalid_request',
  'invalid_client',
  'invalid_grant',
  'unauthorized_client',
  'unsupported_grant_type',
  'invalid_scope',
  'invalid_target',
  'access_denied',
  'invalid_redirect_uri',
  'invalid_client_metadata',
  'unapproved_software_statement',
] as const;
/**
 * One of them; `other_error`, an error in words OAuth does not name (`bad_refresh_token`), which is a
 * refusal all the same; or `other`, no error at all: a page in the way (HTML, a bare 403 or 404),
 * which knows nothing of what was sent.
 */
export type OAuthError = (typeof OAUTH_ERRORS)[number] | 'other_error' | 'other';

/** The error an answer names, as `OAuthError` says it: never a word of the server's own. */
export function errorOf(value: unknown): OAuthError {
  const named = isObject(value) ? value.error : undefined;
  if (typeof named !== 'string' || named.trim() === '') return 'other';
  return OAUTH_ERRORS.find((error) => error === named) ?? 'other_error';
}

/** Whether a status says to try again later, rather than no. */
export const isPassing = (status: number): boolean =>
  status === 408 || status === 425 || status === 429 || status >= 500;

/** A client as a registration endpoint made it (RFC 7591 §3.2.1). */
export type RegisteredClient = {
  clientId: string;
  clientSecret: string | null;
  authMethod: ClientAuthMethod;
  /** When its secret ends, in seconds since the epoch; null when it does not, or has none. */
  secretExpiresAt: number | null;
};

/**
 * A registration endpoint's answer, or null for one Consola cannot use. How the client
 * authenticates is the answer's word, when it says (a server may change what was asked), and a
 * client that authenticates with a secret must have been given one.
 */
export function readRegistration(value: unknown, asked: ClientAuthMethod): RegisteredClient | null {
  if (!isObject(value)) return null;
  const { client_id: clientId, client_secret: secret } = value;
  if (typeof clientId !== 'string' || clientId.length > URL_MAX || !SECRET_TEXT.test(clientId)) {
    return null;
  }
  const method: unknown = value.token_endpoint_auth_method ?? asked;
  if (!isClientAuthMethod(method)) return null;
  if (method === 'none') {
    return { clientId, clientSecret: null, authMethod: method, secretExpiresAt: null };
  }
  if (typeof secret !== 'string' || !SECRET_TEXT.test(secret)) return null;
  const until = Number(value.client_secret_expires_at ?? 0);
  return {
    clientId,
    clientSecret: secret,
    authMethod: method,
    secretExpiresAt: Number.isSafeInteger(until) && until > 0 ? until : null,
  };
}
