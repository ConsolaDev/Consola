import type {
  ClientCredentialsAnswer,
  DiscoverAnswer,
  OptionsAnswer,
  RegisterAnswer,
  RelaySignIn,
  TokensAnswer,
} from '../../application/connectionPorts.js';
import {
  NO_CLIENT_CREDENTIALS_REASONS,
  isSecretAuthMethod,
} from '../../domain/mcpServiceAccount.js';
import { NO_SIGN_IN_REASONS, isClientAuthMethod, isOwnReason } from '../../domain/mcpSignIn.js';
import type {
  ClientAuthMethod,
  NoSignInReason,
  OwnNoSignInReason,
} from '../../domain/mcpSignIn.js';
import type { Log } from '../../application/ports.js';
import { boundedText, SERVERLESS_AUTHORIZATION } from './relayProbe.js';
import type { IdTokens } from './relayProbe.js';

/** Where the relay's internal door makes a sign-in's requests (`apps/relay`, "Signing in"). */
export const RELAY_SIGN_IN_PATHS = {
  discover: '/internal/oauth/discover',
  options: '/internal/oauth/options',
  register: '/internal/oauth/register',
  exchange: '/internal/oauth/exchange',
  refresh: '/internal/oauth/refresh',
  clientCredentials: '/internal/oauth/client-credentials',
  revoke: '/internal/oauth/revoke',
} as const;

/**
 * How long the app waits for one of them, in milliseconds: past the relay's own bound on a whole
 * ask (20 s), so its answer of why arrives.
 */
export const RELAY_SIGN_IN_TIMEOUT_MS = 25_000;

/** The most of an answer the app reads: a sign-in's answers are a few hundred bytes. */
const ANSWER_MAX_BYTES = 64 * 1024;

const UNAVAILABLE = { kind: 'relay_unavailable' } as const;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const hasExactly = (value: Record<string, unknown>, keys: readonly string[]): boolean => {
  const own = Object.keys(value);
  return own.length === keys.length && keys.every((key) => Object.hasOwn(value, key));
};

/** An address or an id as the relay answers one: visible ASCII, of a sane length. */
const TEXT = /^[\x21-\x7e]{1,2048}$/;
/** A token or a secret: what a header or a form can carry (RFC 6749's VSCHAR, no space for a token). */
const TOKEN = /^[\x21-\x7e]{1,8192}$/;
const SECRET = /^[\x20-\x7e]{1,8192}$/;
/** Scopes as one text. */
const SCOPE = /^[\x20-\x7e]{1,4096}$/;
/** An error's code, as the relay names it (RFC 6749 §5.2, `other_error`, or `other` for none). */
const ERROR_CODE = /^[a-z_]{1,64}$/;

const text = (value: unknown, pattern: RegExp): value is string =>
  typeof value === 'string' && pattern.test(value);
const textOrNull = (value: unknown, pattern: RegExp): value is string | null =>
  value === null || text(value, pattern);

const isNoSignInReason = (value: unknown): value is Exclude<NoSignInReason, OwnNoSignInReason> =>
  NO_SIGN_IN_REASONS.some((reason) => reason === value && !isOwnReason(reason));

/** What `/discover` answered, read strictly; null for anything else. */
export function readDiscoverAnswer(value: unknown): DiscoverAnswer | null {
  if (!isRecord(value)) return null;
  if (value.kind === 'none') {
    return hasExactly(value, ['kind', 'reason']) && isNoSignInReason(value.reason)
      ? { kind: 'none', reason: value.reason }
      : null;
  }
  const keys = [
    'kind',
    'resource',
    'issuer',
    'authorizationEndpoint',
    'tokenEndpoint',
    'registrationEndpoint',
    'revocationEndpoint',
    'scope',
    'clientIdMetadataDocument',
    'issPromised',
    'authMethods',
  ];
  if (value.kind !== 'sign_in' || !hasExactly(value, keys)) return null;
  const methods = value.authMethods;
  if (
    !text(value.resource, TEXT) ||
    !text(value.issuer, TEXT) ||
    !text(value.authorizationEndpoint, TEXT) ||
    !text(value.tokenEndpoint, TEXT) ||
    !textOrNull(value.registrationEndpoint, TEXT) ||
    !textOrNull(value.revocationEndpoint, TEXT) ||
    !textOrNull(value.scope, SCOPE) ||
    typeof value.clientIdMetadataDocument !== 'boolean' ||
    typeof value.issPromised !== 'boolean' ||
    !Array.isArray(methods) ||
    !(methods as unknown[]).every(isClientAuthMethod)
  ) {
    return null;
  }
  return {
    kind: 'sign_in',
    resource: value.resource,
    issuer: value.issuer,
    authorizationEndpoint: value.authorizationEndpoint,
    tokenEndpoint: value.tokenEndpoint,
    registrationEndpoint: value.registrationEndpoint,
    revocationEndpoint: value.revocationEndpoint,
    scope: value.scope,
    clientIdMetadataDocument: value.clientIdMetadataDocument,
    issPromised: value.issPromised,
    authMethods: [...(methods as ClientAuthMethod[])],
  };
}

/** Where a server's client id and secret are exchanged, read strictly; null for anything else. */
function readClientCredentialsAnswer(value: unknown): ClientCredentialsAnswer | null {
  if (!isRecord(value)) return null;
  if (value.kind === 'none') {
    const reason = NO_CLIENT_CREDENTIALS_REASONS.find((each) => each === value.reason);
    return hasExactly(value, ['kind', 'reason']) && reason !== undefined
      ? { kind: 'none', reason }
      : null;
  }
  const keys = ['kind', 'issuer', 'tokenEndpoint', 'revocationEndpoint', 'resource', 'authMethod'];
  if (
    value.kind !== 'offered' ||
    !hasExactly(value, keys) ||
    !text(value.issuer, TEXT) ||
    !text(value.tokenEndpoint, TEXT) ||
    !URL.canParse(value.tokenEndpoint) ||
    !textOrNull(value.revocationEndpoint, TEXT) ||
    !text(value.resource, TEXT) ||
    !isSecretAuthMethod(value.authMethod)
  ) {
    return null;
  }
  return {
    kind: 'offered',
    issuer: value.issuer,
    tokenEndpoint: value.tokenEndpoint,
    revocationEndpoint: value.revocationEndpoint,
    resource: value.resource,
    authMethod: value.authMethod,
  };
}

/** What `/options` answered, read strictly; null for anything else. */
export function readOptionsAnswer(value: unknown): OptionsAnswer | null {
  if (!isRecord(value) || value.kind !== 'options') return null;
  if (!hasExactly(value, ['kind', 'signIn', 'clientCredentials'])) return null;
  const signIn = readDiscoverAnswer(value.signIn);
  const clientCredentials = readClientCredentialsAnswer(value.clientCredentials);
  if (signIn === null || signIn.kind === 'relay_unavailable' || clientCredentials === null) {
    return null;
  }
  return { kind: 'options', signIn, clientCredentials };
}

/** A refusal (by an OAuth error's code) or `unavailable`, read strictly; null for anything else. */
function readFailure(value: Record<string, unknown>) {
  if (value.kind === 'unavailable' && hasExactly(value, ['kind'])) {
    return { kind: 'unavailable' } as const;
  }
  if (
    value.kind === 'refused' &&
    hasExactly(value, ['kind', 'code']) &&
    text(value.code, ERROR_CODE)
  ) {
    return { kind: 'refused', code: value.code } as const;
  }
  return null;
}

/** What `/register` answered, read strictly; null for anything else. */
export function readRegisterAnswer(value: unknown): RegisterAnswer | null {
  if (!isRecord(value)) return null;
  if (value.kind !== 'registered') return readFailure(value);
  const keys = ['kind', 'clientId', 'clientSecret', 'authMethod', 'secretExpiresAt'];
  if (
    !hasExactly(value, keys) ||
    !text(value.clientId, TEXT) ||
    !textOrNull(value.clientSecret, SECRET) ||
    !isClientAuthMethod(value.authMethod) ||
    (value.secretExpiresAt !== null && typeof value.secretExpiresAt !== 'number') ||
    (value.authMethod !== 'none' && value.clientSecret === null)
  ) {
    return null;
  }
  return {
    kind: 'registered',
    clientId: value.clientId,
    clientSecret: value.authMethod === 'none' ? null : value.clientSecret,
    authMethod: value.authMethod,
  };
}

/** What `/exchange` or `/refresh` answered, read strictly; null for anything else. */
export function readTokensAnswer(value: unknown): TokensAnswer | null {
  if (!isRecord(value)) return null;
  if (value.kind !== 'tokens') return readFailure(value);
  const { expiresIn } = value;
  if (
    !hasExactly(value, ['kind', 'accessToken', 'refreshToken', 'expiresIn']) ||
    !text(value.accessToken, TOKEN) ||
    !textOrNull(value.refreshToken, SECRET) ||
    (expiresIn !== null &&
      (typeof expiresIn !== 'number' || !Number.isSafeInteger(expiresIn) || expiresIn < 1))
  ) {
    return null;
  }
  return {
    kind: 'tokens',
    accessToken: value.accessToken,
    refreshToken: value.refreshToken,
    expiresIn,
  };
}

/**
 * The relay's internal door's sign-in routes over `fetch`: `POST <internalUrl>/internal/oauth/
 * <route>` with `Authorization: Bearer <RELAY_SECRET>` and the request's fields as JSON, answered
 * 200 with a small answer, read strictly. It calls `RELAY_INTERNAL_URL` alone: the app never
 * connects to a server or its authorization server itself. A redirect is never followed, an
 * answer is read up to 64 KiB, and a call gives up after `timeoutMs`. Every failure is
 * `relay_unavailable`, and `log` hears which route and why at `warn`, in one line that quotes
 * nothing the relay sent: no address, token, code, verifier or secret, sent or answered. A call
 * that throws is logged by its error's kind alone, since its words could quote what it was sent.
 *
 * With `idTokens` (`RELAY_INTERNAL_ID_TOKEN=google`), every call also carries the API's Google ID
 * token in `X-Serverless-Authorization`, as the probe's do (`createRelayProbe`); with no token to
 * send, the call is not made: `relay_unavailable`, and `log` hears why.
 */
export function createRelaySignIn(options: {
  internalUrl: string;
  secret: string;
  idTokens?: IdTokens | undefined;
  timeoutMs?: number;
  log: Log;
}): RelaySignIn {
  const timeoutMs = options.timeoutMs ?? RELAY_SIGN_IN_TIMEOUT_MS;
  const { idTokens } = options;

  async function ask<T>(
    route: keyof typeof RELAY_SIGN_IN_PATHS,
    body: unknown,
    read: (value: unknown) => T | null,
  ): Promise<T | typeof UNAVAILABLE> {
    const unavailable = (why: string, fields?: { kind: string }) => {
      options.log.warn(`The relay's internal door ${why} for a sign-in's ${route}.`, fields);
      return UNAVAILABLE;
    };
    const signed: Record<string, string> = {};
    if (idTokens) {
      const got = await idTokens.idToken();
      if (!got.ok) {
        return unavailable(`was not called: the API has no Google ID token for it (${got.why})`);
      }
      signed[SERVERLESS_AUTHORIZATION] = `Bearer ${got.token}`;
    }
    let response: Response;
    try {
      response = await fetch(new URL(RELAY_SIGN_IN_PATHS[route], options.internalUrl), {
        method: 'POST',
        headers: {
          authorization: `Bearer ${options.secret}`,
          ...signed,
          'content-type': 'application/json',
          accept: 'application/json',
        },
        body: JSON.stringify(body),
        redirect: 'error',
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (error) {
      return unavailable('could not be reached in time, or answered with a redirect,', {
        kind: error instanceof Error ? error.name : 'error',
      });
    }
    if (response.status !== 200) {
      await response.body?.cancel().catch(() => undefined);
      return unavailable(`answered ${response.status}`);
    }
    const answer = await boundedText(response, ANSWER_MAX_BYTES);
    if (answer === null) return unavailable('answered more than the app reads, or broke off,');
    let value: unknown;
    try {
      value = JSON.parse(answer);
    } catch {
      return unavailable('answered what is no JSON');
    }
    return read(value) ?? unavailable('answered what is no answer of its');
  }

  return {
    discover: (url) => ask('discover', { url }, readDiscoverAnswer),
    options: (url) => ask('options', { url }, readOptionsAnswer),
    register: (input) => ask('register', input, readRegisterAnswer),
    exchange: (input) => ask('exchange', input, readTokensAnswer),
    refresh: (input) => ask('refresh', input, readTokensAnswer),
    clientCredentials: (input) => ask('clientCredentials', input, readTokensAnswer),
    async revoke(input) {
      const answer = await ask('revoke', input, (value) =>
        isRecord(value) &&
        hasExactly(value, ['kind']) &&
        (value.kind === 'revoked' || value.kind === 'not_revoked')
          ? value.kind
          : null,
      );
      return answer === 'revoked';
    },
  };
}
