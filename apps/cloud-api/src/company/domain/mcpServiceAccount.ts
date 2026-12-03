/**
 * A service account at an MCP server: a client id and a client secret, exchanged for a short-lived
 * access token (OAuth's client credentials, RFC 6749 §4.4). No person signs in, and nobody's leaving
 * ends it. The token address is the one the server's own metadata names, which the relay reads and
 * checks; a person never types it. Its host is shown before the secret is sent there, and kept with
 * the connection: the secret goes to that address alone, whatever the metadata says later.
 *
 * Plain rules, no I/O.
 */

/** How a client with a secret says who it is at a token address. */
export const SECRET_AUTH_METHODS = ['client_secret_basic', 'client_secret_post'] as const;
export type SecretAuthMethod = (typeof SECRET_AUTH_METHODS)[number];

export const isSecretAuthMethod = (value: unknown): value is SecretAuthMethod =>
  SECRET_AUTH_METHODS.some((method) => method === value);

/** Why a server takes no client id and secret Consola can use. */
export const NO_CLIENT_CREDENTIALS_REASONS = [
  /** Its authorization server does not list client credentials. */
  'not_offered',
  /** It asks for no sign-in, or names no authorization server. */
  'no_sign_in',
  /** Its metadata names another server than itself. */
  'resource_mismatch',
  /** Its authorization server's metadata names another issuer. */
  'issuer_mismatch',
  /** Its metadata cannot be read, or takes a client secret in no way Consola sends one. */
  'unsupported',
  /** An address is not https, or not public. */
  'unsafe_address',
  /** It, or its authorization server, did not answer. */
  'unreachable',
] as const;
export type NoClientCredentialsReason = (typeof NO_CLIENT_CREDENTIALS_REASONS)[number];

/** Where a server's client credentials are exchanged, as the relay read and checked it. */
export type ClientCredentialsOffer = {
  issuer: string;
  tokenEndpoint: string;
  /**
   * Only one on the token address's own host. Kept, and never asked: a service account's token is
   * left to run out, since another connection may hold the same one.
   */
  revocationEndpoint: string | null;
  /** The resource a token is for (RFC 8707), as the server names it. */
  resource: string;
  authMethod: SecretAuthMethod;
};

/**
 * A connection's service account as it keeps it in its settings: no secret. Its client secret and
 * its token are `connection_secret` rows, sealed for the connection (`sealBinding`). What is here
 * was read when the credentials were saved, and is never read again from the server.
 */
export type ServiceAccountSettings = ClientCredentialsOffer & {
  clientId: string;
  /** The scopes to ask for, as the person typed them; null to ask for none by name. */
  scope: string | null;
};

/**
 * Why the credentials just sent could not be used, so that nothing was changed: the server's own
 * answer to a list of its tools, or the token address's.
 */
export const CHECK_FAILURES = [
  /** The server did not answer. */
  'unreachable',
  /** The server answered 401: it does not take the key, or the token. */
  'unauthorized',
  /** The server said no another way. */
  'refused',
  /** The address answered, but not as an MCP server. */
  'not_mcp',
  /** The server lists more tools than Consola keeps. */
  'too_large',
  /** The token address refused the client id, the secret or the scopes. */
  'credentials_refused',
  /** The token address did not answer, or as no token address does (a page, a 403 or a 404). */
  'token_unreachable',
] as const;
export type CheckFailure = (typeof CHECK_FAILURES)[number];

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const textOrNull = (value: unknown): value is string | null =>
  value === null || typeof value === 'string';

/** A connection's stored service account, read strictly; null for anything else. */
export function readServiceAccount(value: unknown): ServiceAccountSettings | null {
  if (
    !isRecord(value) ||
    typeof value.clientId !== 'string' ||
    typeof value.issuer !== 'string' ||
    typeof value.tokenEndpoint !== 'string' ||
    !URL.canParse(value.tokenEndpoint) ||
    !textOrNull(value.revocationEndpoint) ||
    typeof value.resource !== 'string' ||
    !textOrNull(value.scope) ||
    !isSecretAuthMethod(value.authMethod)
  ) {
    return null;
  }
  return {
    clientId: value.clientId,
    issuer: value.issuer,
    tokenEndpoint: value.tokenEndpoint,
    revocationEndpoint: value.revocationEndpoint,
    resource: value.resource,
    scope: value.scope,
    authMethod: value.authMethod,
  };
}

/** The host a client's secret is sent to, as a person is shown it. */
export const tokenHostOf = (offer: Pick<ClientCredentialsOffer, 'tokenEndpoint'>): string =>
  new URL(offer.tokenEndpoint).host;

const CLIENT_ID_MAX = 512;
const CLIENT_SECRET_MAX = 4096;
const SCOPE_MAX = 1000;
/** What a client id and secret are written with: visible ASCII, no space (one is pasted by mistake). */
const VISIBLE = /^[\x21-\x7e]+$/;
/** Scopes as one text (RFC 6749 §3.3): words separated by one space. */
const SCOPE = /^[\x21\x23-\x5b\x5d-\x7e]+(?: [\x21\x23-\x5b\x5d-\x7e]+)*$/;

/** A service account's credentials as a person typed them. An empty `scope` asks for none by name. */
export type ServiceAccountDraft = { clientId: string; clientSecret: string; scope: string };

export type ServiceAccountProblem = {
  field: 'clientId' | 'clientSecret' | 'scope';
  message: string;
};

/** What is wrong with a service account's credentials, one entry per field at most. */
export function serviceAccountProblems(draft: ServiceAccountDraft): ServiceAccountProblem[] {
  const problems: ServiceAccountProblem[] = [];
  const text = (
    field: 'clientId' | 'clientSecret',
    name: string,
    value: string,
    max: number,
  ): void => {
    if (value === '') problems.push({ field, message: `Enter the ${name}.` });
    else if (!VISIBLE.test(value)) {
      problems.push({
        field,
        message: `A ${name} holds letters, digits and symbols only: remove the space or character you pasted with it.`,
      });
    } else if (value.length > max) {
      problems.push({ field, message: `Use a ${name} of at most ${max} characters.` });
    }
  };
  text('clientId', 'client ID', draft.clientId, CLIENT_ID_MAX);
  text('clientSecret', 'client secret', draft.clientSecret, CLIENT_SECRET_MAX);
  if (draft.scope !== '' && (draft.scope.length > SCOPE_MAX || !SCOPE.test(draft.scope))) {
    problems.push({
      field: 'scope',
      message: `Write scopes separated by one space, at most ${SCOPE_MAX} characters.`,
    });
  }
  return problems;
}
