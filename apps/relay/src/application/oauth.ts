import {
  addressOf,
  bearerChallenge,
  errorOf,
  isClientAuthMethod,
  isObject,
  isPassing,
  issuerMetadataUrls,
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
  NoSignInReason,
  OAuthError,
  RegisteredClient,
  SignInOffer,
  Tokens,
} from '../domain/oauth.js';
import type { HostCheck, OAuthAnswer, OAuthHttp, OAuthRequest } from './ports.js';

/*
 * The requests of a sign-in (`AGENTS.md`, "Signing in"), each asked by the API through the internal
 * door, so the API itself never connects to an address a customer typed: what a server's sign-in
 * is, a client registered there, a code and a refresh token exchanged for tokens, and a token
 * revoked. Every request goes through the guard (`OAuthHttp`). Each answers a small shape of its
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
export type RevokeInput = ClientIdentity & {
  revocationEndpoint: string;
  token: string;
  tokenKind: 'access_token' | 'refresh_token';
};

/**
 * `refused`: the endpoint said no (a status in the 400s, an error OAuth names, or an answer that
 * is none), with the error's code alone. `unavailable`: it did not answer, or said to try later,
 * so nothing is known.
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

/** Why a request that reached nothing did not: the guard refused its address, or no answer. */
const reasonOf = (answer: Extract<OAuthAnswer, { kind: 'unreachable' }>): NoSignInReason =>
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

/**
 * What a server's sign-in is (MCP, "Authorization Server Discovery"): one request with no
 * credential, whose 401 names the server's protected resource metadata (RFC 9728), else its
 * well-known addresses; then the metadata of the first authorization server it lists that can be
 * read (RFC 8414, or OpenID Connect's), every address asked in MCP's order. The resource named must
 * cover the server's own address, the issuer be the one asked, PKCE be promised, and the sign-in
 * page's host be public (`hostIsPublic`: the relay never connects to it, a person's browser does).
 */
export async function discover(
  ports: OAuthPorts,
  input: { url: string },
  signal: AbortSignal,
): Promise<DiscoverAnswer> {
  const { http, rules } = ports;
  const server = addressOf(input.url, rules);
  if (server === null) return none('unsafe_address');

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
  if (first.kind === 'unreachable') return none(reasonOf(first));
  if (first.status !== 401) return none('no_sign_in');

  const challenge = bearerChallenge(first.wwwAuthenticate);
  const named = challenge.get('resource_metadata');
  if (named !== undefined && addressOf(named, rules) === null) return none('unsafe_address');
  let metadata: ReturnType<typeof readResourceMetadata> = null;
  let failed: NoSignInReason = 'no_sign_in';
  for (const url of named === undefined ? resourceMetadataUrls(server) : [named]) {
    const answer = await http(documentAt(url), signal);
    if (answer.kind === 'unreachable') {
      failed = reasonOf(answer);
      continue;
    }
    metadata = answer.status === 200 ? readResourceMetadata(answer.json) : null;
    if (metadata !== null) break;
  }
  if (metadata === null) return none(failed);

  const resource = addressOf(metadata.resource, rules);
  if (resource === null || !resourceCovers(resource, server)) return none('resource_mismatch');

  let refusal: NoSignInReason = 'unsupported';
  for (const issuer of metadata.issuers) {
    const found = await issuerOf(ports, issuer, signal);
    if (found.kind === 'none') {
      refusal = found.reason;
      continue;
    }
    return {
      kind: 'sign_in',
      resource: metadata.resource,
      ...found.issuer,
      scope: scopeFor(challenge.get('scope'), metadata.scopes, found.scopes),
    };
  }
  return none(refusal);
}

type IssuerFound =
  | { kind: 'found'; issuer: Omit<SignInOffer, 'resource' | 'scope'>; scopes: unknown[] | null }
  | { kind: 'none'; reason: NoSignInReason };

/** One issuer's metadata, from the first of its addresses that answers a document of its own. */
async function issuerOf(
  ports: OAuthPorts,
  issuer: string,
  signal: AbortSignal,
): Promise<IssuerFound> {
  const url = addressOf(issuer, ports.rules);
  if (url === null || url.search !== '') return { kind: 'none', reason: 'unsafe_address' };
  let reason: NoSignInReason = 'unsupported';
  for (const address of issuerMetadataUrls(url)) {
    const answer = await ports.http(documentAt(address), signal);
    if (answer.kind === 'unreachable') {
      reason = reasonOf(answer);
      continue;
    }
    if (answer.status !== 200) continue;
    const read = readIssuerMetadata(answer.json, issuer, ports.rules);
    if (read.kind === 'unreadable') continue;
    if (read.kind === 'refused') return { kind: 'none', reason: read.reason };
    const { authorizationEndpoint } = read.issuer;
    if (!(await ports.hostIsPublic(new URL(authorizationEndpoint), signal))) {
      return { kind: 'none', reason: 'unsafe_address' };
    }
    return { kind: 'found', issuer: read.issuer, scopes: read.scopes };
  }
  return { kind: 'none', reason };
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
  if (answer.kind !== 'answered' || !isSuccess(answer.status)) return failureOf(answer);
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
