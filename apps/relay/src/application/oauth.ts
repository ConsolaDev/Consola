import {
  addressOf,
  bearerChallenge,
  errorOf,
  isClientAuthMethod,
  isObject,
  isPassing,
  isSecretAuthMethod,
  issuerMetadataUrls,
  readClientCredentials,
  readIssuerMetadata,
  readRegistration,
  readResourceMetadata,
  readTokens,
  resourceCovers,
  resourceMetadataUrls,
  scopeFor,
  SECRET_TEXT,
  URL_MAX,
} from '../domain/oauth.js';
import type {
  AddressRules,
  ClientAuthMethod,
  ClientCredentialsOffer,
  NoClientCredentialsReason,
  NoSignInReason,
  OAuthError,
  RegisteredClient,
  SecretAuthMethod,
  SignInOffer,
  Tokens,
} from '../domain/oauth.js';
import type { HostCheck, OAuthAnswer, OAuthHttp, OAuthRequest } from './ports.js';

/*
 * The requests of a sign-in (`AGENTS.md`, "Signing in"), each asked by the API through the internal
 * door, so the API itself never connects to an address a customer typed: what a server's sign-in
 * is and whether it takes a client id and secret, a client registered there, a code, a refresh
 * token or a service account's own secret exchanged for tokens, and a token revoked. Every request goes through the guard (`OAuthHttp`). Each answers a small shape of its
 * own: never a server's body, an error's description or any text a server chose but the addresses,
 * ids, scopes and tokens named here. Nothing here logs.
 */

/** What a sign-in's requests need. */
export type OAuthPorts = {
  http: OAuthHttp;
  /** Whether a host's every address is public: the sign-in page's, which the relay never asks. */
  hostIsPublic: HostCheck;
  rules: AddressRules;
};

/** What a server's sign-in is, or why it has none Consola can use. */
export type DiscoverAnswer =
  | ({ kind: 'sign_in' } & SignInOffer)
  | { kind: 'none'; reason: NoSignInReason };

/** Whether a server takes a client id and secret, and where they are exchanged; or why not. */
export type ClientCredentialsAnswer =
  | ({ kind: 'offered' } & ClientCredentialsOffer)
  | { kind: 'none'; reason: NoClientCredentialsReason };

/** Each way a server may be connected that its metadata says something of. */
export type OptionsAnswer = {
  kind: 'options';
  signIn: DiscoverAnswer;
  clientCredentials: ClientCredentialsAnswer;
};

/** A client, as it says who it is at a token or revocation endpoint. */
export type ClientIdentity = {
  clientId: string;
  clientSecret: string | null;
  authMethod: ClientAuthMethod;
};

export type RegisterInput = {
  registrationEndpoint: string;
  redirectUri: string;
  clientName: string;
  clientUri: string;
  authMethod: ClientAuthMethod;
  scope: string | null;
};
export type ExchangeInput = ClientIdentity & {
  tokenEndpoint: string;
  code: string;
  codeVerifier: string;
  redirectUri: string;
  resource: string;
};
export type RefreshInput = ClientIdentity & {
  tokenEndpoint: string;
  refreshToken: string;
  resource: string;
};
export type ClientCredentialsInput = {
  clientId: string;
  clientSecret: string;
  authMethod: SecretAuthMethod;
  tokenEndpoint: string;
  resource: string;
  scope: string | null;
};
export type RevokeInput = ClientIdentity & {
  revocationEndpoint: string;
  token: string;
  tokenKind: 'access_token' | 'refresh_token';
};

/**
 * `refused`: the endpoint said no (a status in the 400s, an error OAuth names, or an answer that
 * is none), with the error's code alone (`OAuthError`): `other_error` for one in words OAuth does not
 * name, and `other` where there is no error, which is a page in the way that knows nothing of the
 * credentials. `unavailable`: it did not answer, or said to try later, so nothing is known.
 */
type Failed = { kind: 'refused'; code: OAuthError } | { kind: 'unavailable' };
export type RegisterAnswer = ({ kind: 'registered' } & RegisteredClient) | Failed;
export type TokensAnswer = ({ kind: 'tokens' } & Tokens) | Failed;
export type RevokeAnswer = { kind: 'revoked' } | { kind: 'not_revoked' };

const UNAVAILABLE = { kind: 'unavailable' } as const;
const none = (reason: NoSignInReason): DiscoverAnswer => ({ kind: 'none', reason });

/** MCP's handshake, as a client with no credential sends it: what a protected server refuses. */
const HANDSHAKE = JSON.stringify({
  jsonrpc: '2.0',
  id: 1,
  method: 'initialize',
  params: {
    protocolVersion: '2025-11-25',
    capabilities: {},
    clientInfo: { name: 'consola-relay', version: '1' },
  },
});

/** Why metadata could not be read, which is a reason whichever way in was asked about. */
type Unread = 'no_sign_in' | 'unsupported' | 'unsafe_address' | 'unreachable';

/** Why a request that reached nothing did not: the guard refused its address, or no answer. */
const reasonOf = (answer: Extract<OAuthAnswer, { kind: 'unreachable' }>): Unread =>
  answer.refused === 'not_https' || answer.refused === 'private_address'
    ? 'unsafe_address'
    : answer.refused === 'too_large'
      ? 'unsupported'
      : 'unreachable';

/** A metadata document's address, asked for as JSON. */
const documentAt = (url: string): OAuthRequest => ({
  url,
  method: 'GET',
  headers: { accept: 'application/json' },
  readBody: true,
  repeatable: true,
});

/** What a server says of who signs its clients in, once its own metadata was read and checked. */
type ServerRead =
  | {
      kind: 'read';
      resource: string;
      issuers: string[];
      /** The challenge's scope, when it named one. */
      challenged: string | undefined;
      scopes: unknown[] | null;
    }
  | { kind: 'none'; reason: Exclude<NoSignInReason, 'no_pkce'> };

/**
 * One request with no credential, whose 401 names the server's protected resource metadata (RFC
 * 9728), else its well-known addresses. The resource named must cover the server's own address.
 */
async function readServer(
  ports: OAuthPorts,
  input: { url: string },
  signal: AbortSignal,
): Promise<ServerRead> {
  const { http, rules } = ports;
  const no = (reason: Exclude<NoSignInReason, 'no_pkce'>): ServerRead => ({ kind: 'none', reason });
  const server = addressOf(input.url, rules);
  if (server === null) return no('unsafe_address');

  const first = await http(
    {
      url: server.href,
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
      },
      body: HANDSHAKE,
      readBody: false,
      repeatable: true,
    },
    signal,
  );
  if (first.kind === 'unreachable') return no(reasonOf(first));
  if (first.status !== 401) return no('no_sign_in');

  const challenge = bearerChallenge(first.wwwAuthenticate);
  const named = challenge.get('resource_metadata');
  if (named !== undefined && addressOf(named, rules) === null) return no('unsafe_address');
  let metadata: ReturnType<typeof readResourceMetadata> = null;
  let failed: Unread = 'no_sign_in';
  for (const url of named === undefined ? resourceMetadataUrls(server) : [named]) {
    const answer = await http(documentAt(url), signal);
    if (answer.kind === 'unreachable') {
      failed = reasonOf(answer);
      continue;
    }
    metadata = answer.status === 200 ? readResourceMetadata(answer.json) : null;
    if (metadata !== null) break;
  }
  if (metadata === null) return no(failed);

  const resource = addressOf(metadata.resource, rules);
  if (resource === null || !resourceCovers(resource, server)) return no('resource_mismatch');
  return {
    kind: 'read',
    resource: metadata.resource,
    issuers: metadata.issuers,
    challenged: challenge.get('scope'),
    scopes: metadata.scopes,
  };
}

/** An issuer's metadata, as a document of its own, or why there is none. */
type IssuerDocument =
  | { kind: 'document'; json: Record<string, unknown> }
  | { kind: 'none'; reason: Unread };

/** One issuer's metadata (RFC 8414, or OpenID Connect's), from the first address that answers one. */
async function issuerDocument(
  ports: OAuthPorts,
  issuer: string,
  signal: AbortSignal,
): Promise<IssuerDocument> {
  const url = addressOf(issuer, ports.rules);
  if (url === null || url.search !== '') return { kind: 'none', reason: 'unsafe_address' };
  let reason: Unread = 'unsupported';
  for (const address of issuerMetadataUrls(url)) {
    const answer = await ports.http(documentAt(address), signal);
    if (answer.kind === 'unreachable') {
      reason = reasonOf(answer);
      continue;
    }
    if (answer.status !== 200) continue;
    if (!isObject(answer.json) || typeof answer.json.issuer !== 'string') continue;
    return { kind: 'document', json: answer.json };
  }
  return { kind: 'none', reason };
}

/** Reads an issuer's document, each issuer's asked for once however many ask. */
type Documents = (issuer: string) => Promise<IssuerDocument>;

function documentsOf(ports: OAuthPorts, signal: AbortSignal): Documents {
  const read = new Map<string, Promise<IssuerDocument>>();
  return (issuer) => {
    const held = read.get(issuer) ?? issuerDocument(ports, issuer, signal);
    read.set(issuer, held);
    return held;
  };
}

/**
 * What a server's sign-in is (MCP, "Authorization Server Discovery"): the metadata of the first
 * authorization server it lists that can be read, every address asked in MCP's order. The issuer
 * named must be the one asked, PKCE be promised, and the sign-in page's host be public
 * (`hostIsPublic`: the relay never connects to it, a person's browser does).
 */
async function signInOf(
  ports: OAuthPorts,
  server: ServerRead,
  documents: Documents,
  signal: AbortSignal,
): Promise<DiscoverAnswer> {
  if (server.kind === 'none') return none(server.reason);
  let refusal: NoSignInReason = 'unsupported';
  for (const issuer of server.issuers) {
    const document = await documents(issuer);
    if (document.kind === 'none') {
      refusal = document.reason;
      continue;
    }
    const read = readIssuerMetadata(document.json, issuer, ports.rules);
    if (read.kind !== 'read') {
      refusal = read.kind === 'refused' ? read.reason : 'unsupported';
      continue;
    }
    if (!(await ports.hostIsPublic(new URL(read.issuer.authorizationEndpoint), signal))) {
      refusal = 'unsafe_address';
      continue;
    }
    return {
      kind: 'sign_in',
      resource: server.resource,
      ...read.issuer,
      scope: scopeFor(server.challenged, server.scopes, read.scopes),
    };
  }
  return none(refusal);
}

/**
 * Whether a server takes a client id and secret: the first authorization server it lists whose
 * metadata offers client credentials, at a public token address.
 */
async function clientCredentialsOf(
  ports: OAuthPorts,
  server: ServerRead,
  documents: Documents,
  signal: AbortSignal,
): Promise<ClientCredentialsAnswer> {
  if (server.kind === 'none') return { kind: 'none', reason: server.reason };
  let reason: NoClientCredentialsReason = 'unsupported';
  for (const issuer of server.issuers) {
    const document = await documents(issuer);
    if (document.kind === 'none') {
      reason = document.reason;
      continue;
    }
    const read = readClientCredentials(document.json, issuer, ports.rules);
    if (read.kind === 'refused') {
      reason = read.reason;
      continue;
    }
    if (!(await ports.hostIsPublic(new URL(read.offer.tokenEndpoint), signal))) {
      reason = 'unsafe_address';
      continue;
    }
    return { kind: 'offered', resource: server.resource, ...read.offer };
  }
  return { kind: 'none', reason };
}

/** What a server's sign-in is, or why it has none Consola can use (`signInOf`). */
export async function discover(
  ports: OAuthPorts,
  input: { url: string },
  signal: AbortSignal,
): Promise<DiscoverAnswer> {
  const server = await readServer(ports, input, signal);
  return signInOf(ports, server, documentsOf(ports, signal), signal);
}

/** Each way a server may be connected, from one reading of its metadata. */
export async function options(
  ports: OAuthPorts,
  input: { url: string },
  signal: AbortSignal,
): Promise<OptionsAnswer> {
  const server = await readServer(ports, input, signal);
  const documents = documentsOf(ports, signal);
  return {
    kind: 'options',
    signIn: await signInOf(ports, server, documents, signal),
    clientCredentials: await clientCredentialsOf(ports, server, documents, signal),
  };
}

/** What an endpoint that failed came to: later, or no, with the error OAuth names. */
function failureOf(answer: OAuthAnswer): Failed {
  if (answer.kind === 'unreachable' || isPassing(answer.status)) return UNAVAILABLE;
  return { kind: 'refused', code: errorOf(answer.json) };
}

const isSuccess = (status: number): boolean => status >= 200 && status < 300;

/**
 * Registers Consola as a client (RFC 7591), the last resort of three. `application_type` says
 * `native` for a redirect to this machine (development) and `web` otherwise, as MCP asks.
 */
export async function register(
  ports: OAuthPorts,
  input: RegisterInput,
  signal: AbortSignal,
): Promise<RegisterAnswer> {
  const endpoint = addressOf(input.registrationEndpoint, ports.rules);
  if (endpoint === null) return UNAVAILABLE;
  const answer = await ports.http(
    {
      url: endpoint.href,
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json' },
      body: JSON.stringify({
        client_name: input.clientName,
        client_uri: input.clientUri,
        redirect_uris: [input.redirectUri],
        grant_types: ['authorization_code', 'refresh_token'],
        response_types: ['code'],
        token_endpoint_auth_method: input.authMethod,
        application_type: input.redirectUri.startsWith('http://') ? 'native' : 'web',
        ...(input.scope === null ? {} : { scope: input.scope }),
      }),
      readBody: true,
    },
    signal,
  );
  if (answer.kind !== 'answered' || !isSuccess(answer.status)) return failureOf(answer);
  const client = readRegistration(answer.json, input.authMethod);
  return client === null
    ? { kind: 'refused', code: errorOf(answer.json) }
    : { kind: 'registered', ...client };
}

/** `application/x-www-form-urlencoded`, one value: what Basic's id and secret are written in. */
const formEncoded = (text: string): string =>
  new URLSearchParams([['', text]]).toString().slice('='.length);

/**
 * A form with the client's identity added, as its method says (RFC 6749 §2.3.1). The form always
 * names the client, in Basic too: servers on MCP's Python SDK (FastMCP's among them) look the client
 * up by the form's `client_id` and answer "Missing client_id" without it, then hold it to be Basic's.
 * Naming oneself is no second way to authenticate: the secret goes one way alone.
 */
function formRequest(
  url: URL,
  client: ClientIdentity,
  fields: Record<string, string>,
): OAuthRequest {
  const form = new URLSearchParams(fields);
  form.set('client_id', client.clientId);
  const headers: Record<string, string> = {
    'content-type': 'application/x-www-form-urlencoded',
    accept: 'application/json',
  };
  if (client.authMethod === 'client_secret_basic' && client.clientSecret !== null) {
    const pair = `${formEncoded(client.clientId)}:${formEncoded(client.clientSecret)}`;
    headers.authorization = `Basic ${btoa(pair)}`;
  } else if (client.authMethod === 'client_secret_post' && client.clientSecret !== null) {
    form.set('client_secret', client.clientSecret);
  }
  return { url: url.href, method: 'POST', headers, body: form.toString(), readBody: true };
}

async function tokensFrom(
  ports: OAuthPorts,
  tokenEndpoint: string,
  client: ClientIdentity,
  fields: Record<string, string>,
  signal: AbortSignal,
): Promise<TokensAnswer> {
  const endpoint = addressOf(tokenEndpoint, ports.rules);
  if (endpoint === null) return UNAVAILABLE;
  const answer = await ports.http(formRequest(endpoint, client, fields), signal);
  if (answer.kind !== 'answered' || !isSuccess(answer.status)) {
    const failure = failureOf(answer);
    // A token endpoint's 401 is OAuth's `invalid_client` (RFC 6749 §5.2), whether it says so or not.
    const unnamed = failure.kind === 'refused' && failure.code === 'other';
    return unnamed && answer.kind === 'answered' && answer.status === 401
      ? { kind: 'refused', code: 'invalid_client' }
      : failure;
  }
  const tokens = readTokens(answer.json);
  return tokens === null
    ? { kind: 'refused', code: errorOf(answer.json) }
    : { kind: 'tokens', ...tokens };
}

/** Exchanges a code for tokens, with PKCE's verifier and the resource the token is for. */
export const exchange = (
  ports: OAuthPorts,
  input: ExchangeInput,
  signal: AbortSignal,
): Promise<TokensAnswer> =>
  tokensFrom(
    ports,
    input.tokenEndpoint,
    input,
    {
      grant_type: 'authorization_code',
      code: input.code,
      redirect_uri: input.redirectUri,
      code_verifier: input.codeVerifier,
      resource: input.resource,
    },
    signal,
  );

/** Exchanges a refresh token for new tokens, for the same resource. Asked once: never repeated. */
export const refresh = (
  ports: OAuthPorts,
  input: RefreshInput,
  signal: AbortSignal,
): Promise<TokensAnswer> =>
  tokensFrom(
    ports,
    input.tokenEndpoint,
    input,
    { grant_type: 'refresh_token', refresh_token: input.refreshToken, resource: input.resource },
    signal,
  );

/**
 * Exchanges a service account's client id and secret for an access token (RFC 6749 §4.4), for the
 * resource as MCP says, and the scopes a person asked for by name, if any. A refresh token that
 * comes with it is not kept (RFC 6749 §4.4.3 says there should be none): the next token is asked
 * for the same way.
 */
export async function clientCredentials(
  ports: OAuthPorts,
  input: ClientCredentialsInput,
  signal: AbortSignal,
): Promise<TokensAnswer> {
  const answer = await tokensFrom(
    ports,
    input.tokenEndpoint,
    input,
    {
      grant_type: 'client_credentials',
      resource: input.resource,
      ...(input.scope === null ? {} : { scope: input.scope }),
    },
    signal,
  );
  return answer.kind === 'tokens' ? { ...answer, refreshToken: null } : answer;
}

/** Revokes a token (RFC 7009): a 200 says it is gone, whether or not it was there. */
export async function revoke(
  ports: OAuthPorts,
  input: RevokeInput,
  signal: AbortSignal,
): Promise<RevokeAnswer> {
  const endpoint = addressOf(input.revocationEndpoint, ports.rules);
  if (endpoint === null) return { kind: 'not_revoked' };
  const answer = await ports.http(
    formRequest(endpoint, input, { token: input.token, token_type_hint: input.tokenKind }),
    signal,
  );
  return answer.kind === 'answered' && isSuccess(answer.status)
    ? { kind: 'revoked' }
    : { kind: 'not_revoked' };
}

/*
 * What the API sends each sign-in route of the internal door, read strictly: exactly the fields
 * named, each a text of the letters and length it may have, or the request is no request.
 */

/** A text an address may be: visible ASCII, at most `URL_MAX`. Its rules are `addressOf`'s. */
const ADDRESS_TEXT = /^[\x21-\x7e]{1,2048}$/;
/** PKCE's verifier (RFC 7636 §4.1): 43 to 128 unreserved letters. */
const VERIFIER = /^[A-Za-z0-9._~-]{43,128}$/;
/** A client's name, as a person reads it on the sign-in page. */
const CLIENT_NAME = /^[\x20-\x7e]{1,100}$/;
/** Scopes as one text: visible ASCII and spaces (RFC 6749 §3.3). */
const SCOPE = /^[\x20-\x7e]{1,4096}$/;

const hasExactly = (value: Record<string, unknown>, keys: readonly string[]): boolean => {
  const own = Object.keys(value);
  return own.length === keys.length && keys.every((key) => Object.hasOwn(value, key));
};

const textOf = (value: unknown, pattern: RegExp): string | null =>
  typeof value === 'string' && pattern.test(value) ? value : null;

/** A client's identity, as each token route takes it; null when a field is not one. */
function identityOf(value: Record<string, unknown>): ClientIdentity | null {
  const clientId = textOf(value.clientId, SECRET_TEXT);
  const { clientSecret, authMethod } = value;
  if (clientId === null || clientId.length > URL_MAX || !isClientAuthMethod(authMethod)) {
    return null;
  }
  if (clientSecret === null) return { clientId, clientSecret: null, authMethod };
  const secret = textOf(clientSecret, SECRET_TEXT);
  return secret === null ? null : { clientId, clientSecret: secret, authMethod };
}

const IDENTITY = ['clientId', 'clientSecret', 'authMethod'] as const;

/** `{ url }`: the server's address. */
export function readDiscoverInput(value: unknown): { url: string } | null {
  if (!isObject(value) || !hasExactly(value, ['url'])) return null;
  const url = textOf(value.url, ADDRESS_TEXT);
  return url === null ? null : { url };
}

export function readRegisterInput(value: unknown): RegisterInput | null {
  const keys = [
    'registrationEndpoint',
    'redirectUri',
    'clientName',
    'clientUri',
    'authMethod',
    'scope',
  ];
  if (!isObject(value) || !hasExactly(value, keys)) return null;
  const registrationEndpoint = textOf(value.registrationEndpoint, ADDRESS_TEXT);
  const redirectUri = textOf(value.redirectUri, ADDRESS_TEXT);
  const clientName = textOf(value.clientName, CLIENT_NAME);
  const clientUri = textOf(value.clientUri, ADDRESS_TEXT);
  const { authMethod } = value;
  const scope = value.scope === null ? null : textOf(value.scope, SCOPE);
  if (
    registrationEndpoint === null ||
    redirectUri === null ||
    clientName === null ||
    clientUri === null ||
    !isClientAuthMethod(authMethod) ||
    (value.scope !== null && scope === null)
  ) {
    return null;
  }
  return { registrationEndpoint, redirectUri, clientName, clientUri, authMethod, scope };
}

export function readExchangeInput(value: unknown): ExchangeInput | null {
  const keys = [...IDENTITY, 'tokenEndpoint', 'code', 'codeVerifier', 'redirectUri', 'resource'];
  if (!isObject(value) || !hasExactly(value, keys)) return null;
  const identity = identityOf(value);
  const tokenEndpoint = textOf(value.tokenEndpoint, ADDRESS_TEXT);
  const code = textOf(value.code, SECRET_TEXT);
  const codeVerifier = textOf(value.codeVerifier, VERIFIER);
  const redirectUri = textOf(value.redirectUri, ADDRESS_TEXT);
  const resource = textOf(value.resource, ADDRESS_TEXT);
  if (
    identity === null ||
    tokenEndpoint === null ||
    code === null ||
    codeVerifier === null ||
    redirectUri === null ||
    resource === null
  ) {
    return null;
  }
  return { ...identity, tokenEndpoint, code, codeVerifier, redirectUri, resource };
}

export function readRefreshInput(value: unknown): RefreshInput | null {
  const keys = [...IDENTITY, 'tokenEndpoint', 'refreshToken', 'resource'];
  if (!isObject(value) || !hasExactly(value, keys)) return null;
  const identity = identityOf(value);
  const tokenEndpoint = textOf(value.tokenEndpoint, ADDRESS_TEXT);
  const refreshToken = textOf(value.refreshToken, SECRET_TEXT);
  const resource = textOf(value.resource, ADDRESS_TEXT);
  if (identity === null || tokenEndpoint === null || refreshToken === null || resource === null) {
    return null;
  }
  return { ...identity, tokenEndpoint, refreshToken, resource };
}

export function readClientCredentialsInput(value: unknown): ClientCredentialsInput | null {
  const keys = [...IDENTITY, 'tokenEndpoint', 'resource', 'scope'];
  if (!isObject(value) || !hasExactly(value, keys)) return null;
  const identity = identityOf(value);
  const tokenEndpoint = textOf(value.tokenEndpoint, ADDRESS_TEXT);
  const resource = textOf(value.resource, ADDRESS_TEXT);
  const scope = value.scope === null ? null : textOf(value.scope, SCOPE);
  if (
    identity === null ||
    identity.clientSecret === null ||
    !isSecretAuthMethod(identity.authMethod) ||
    tokenEndpoint === null ||
    resource === null ||
    (value.scope !== null && scope === null)
  ) {
    return null;
  }
  const { clientId, clientSecret, authMethod } = identity;
  return { clientId, clientSecret, authMethod, tokenEndpoint, resource, scope };
}

export function readRevokeInput(value: unknown): RevokeInput | null {
  const keys = [...IDENTITY, 'revocationEndpoint', 'token', 'tokenKind'];
  if (!isObject(value) || !hasExactly(value, keys)) return null;
  const identity = identityOf(value);
  const revocationEndpoint = textOf(value.revocationEndpoint, ADDRESS_TEXT);
  const token = textOf(value.token, SECRET_TEXT);
  const { tokenKind } = value;
  if (
    identity === null ||
    revocationEndpoint === null ||
    token === null ||
    (tokenKind !== 'access_token' && tokenKind !== 'refresh_token')
  ) {
    return null;
  }
  return { ...identity, revocationEndpoint, token, tokenKind };
}
