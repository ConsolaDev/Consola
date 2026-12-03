import type {
  CheckFailure,
  ClientSecretOption,
  FactoryMcpConnections,
  KeyOption,
  McpChange,
  McpConnection,
  McpConnections,
  McpDraft,
  McpFailure,
  McpGrant,
  McpProblems,
  NoClientSecretReason,
  NoSignInReason,
  OtherWays,
  RegistrationRefusal,
  SignInTo,
} from '../domain/mcpConnections';
import type { ApiOptions } from './api';
import { codeOf, UNAVAILABLE, workspaceCalls } from './workspaceCalls';

/*
 * MCP connections (CON-228), from the API: the workspace's, one added, changed, granted, checked
 * and removed, and a factory's view of them. Every call names the workspace the page shows,
 * through `workspaceCalls`, answers in domain types and never throws; anything it does not expect
 * is `unavailable`. A key or a client secret goes out in `add`, `edit` and `setCredentials` and is
 * never kept or answered. A sign-in
 * (CON-270) is asked about (`signInOptions`) and started (`startSignIn`) here; its page is the
 * service's, where the address service sends the browser, and no token ever reaches the page.
 */

type Answer = { data?: unknown; error?: unknown; response: Response };
type Failure = Exclude<McpFailure, { kind: 'name-taken' }>;
type Invalid = { kind: 'invalid'; messages: McpProblems };

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function isServiceAccount(value: unknown): boolean {
  return (
    isObject(value) &&
    typeof value.clientId === 'string' &&
    typeof value.tokenHost === 'string' &&
    (value.scope === null || typeof value.scope === 'string')
  );
}

function isConnection(value: unknown): value is McpConnection {
  return (
    isObject(value) &&
    typeof value.connectionId === 'string' &&
    typeof value.name === 'string' &&
    typeof value.health === 'string' &&
    (value.auth === 'api_key' || value.auth === 'oauth' || value.auth === 'client_credentials') &&
    (value.actsAs === null || typeof value.actsAs === 'string') &&
    (value.serviceAccount === null || isServiceAccount(value.serviceAccount)) &&
    typeof value.credentialVersion === 'number' &&
    (value.reconnectReason === null || typeof value.reconnectReason === 'string') &&
    Array.isArray(value.grants)
  );
}

const NO_SIGN_IN_REASONS: ReadonlySet<unknown> = new Set<NoSignInReason>([
  'no_sign_in',
  'resource_mismatch',
  'issuer_mismatch',
  'no_pkce',
  'unsupported',
  'unsafe_address',
  'unreachable',
  'no_client',
  'needs_public_address',
]);
const isNoSignInReason = (value: unknown): value is NoSignInReason => NO_SIGN_IN_REASONS.has(value);

const NO_CLIENT_SECRET_REASONS: ReadonlySet<unknown> = new Set<NoClientSecretReason>([
  'not_offered',
  'no_sign_in',
  'resource_mismatch',
  'issuer_mismatch',
  'unsupported',
  'unsafe_address',
  'unreachable',
]);
const isNoClientSecretReason = (value: unknown): value is NoClientSecretReason =>
  NO_CLIENT_SECRET_REASONS.has(value);

const CHECK_FAILURES: ReadonlySet<unknown> = new Set<CheckFailure>([
  'unreachable',
  'unauthorized',
  'refused',
  'not_mcp',
  'too_large',
  'credentials_refused',
  'token_unreachable',
]);
const isCheckFailure = (value: unknown): value is CheckFailure => CHECK_FAILURES.has(value);

function isClientSecretOption(value: unknown): value is ClientSecretOption {
  if (!isObject(value)) return false;
  return value.offered === true
    ? typeof value.tokenHost === 'string' && typeof value.sameSite === 'boolean'
    : value.offered === false && isNoClientSecretReason(value.reason);
}

function isKeyOption(value: unknown): value is KeyOption {
  return (
    isObject(value) &&
    typeof value.header === 'string' &&
    (value.scheme === 'bearer' || value.scheme === 'raw') &&
    (value.known === null ||
      (isObject(value.known) &&
        typeof value.known.key === 'string' &&
        typeof value.known.link === 'string'))
  );
}

/** The ways a server may be connected, as `signInOptions` answers. */
export type SignInOptionsAnswer =
  | ({ kind: 'offered'; signInHost: string; sameSite: boolean } & OtherWays)
  | ({ kind: 'not-offered'; reason: NoSignInReason } & OtherWays)
  | { kind: 'invalid'; message: string }
  | Failure;

/** A sign-in started (the service's page to go to), or why not. */
export type SignInStartAnswer =
  | { kind: 'started'; url: string }
  | { kind: 'no-sign-in'; reason: NoSignInReason }
  | { kind: 'registration-refused'; reason: RegistrationRefusal }
  /** The connection's address, or the sign-in page's host, is not the one the person was shown. */
  | { kind: 'address-changed' }
  | { kind: 'sign-in-moved' }
  /** Someone changed who it acts as since the person was shown it. */
  | { kind: 'connection-changed' }
  | { kind: 'too-many' }
  | Failure;

function isConnections(value: unknown): value is McpConnections {
  return (
    isObject(value) &&
    typeof value.canManage === 'boolean' &&
    typeof value.relayConfigured === 'boolean' &&
    Array.isArray(value.connections) &&
    value.connections.every(isConnection)
  );
}

function isFactoryView(value: unknown): value is FactoryMcpConnections {
  return (
    isObject(value) &&
    typeof value.canManage === 'boolean' &&
    Array.isArray(value.connections) &&
    value.connections.every(isConnection) &&
    Array.isArray(value.agents)
  );
}

/** Why the server takes no client ID and secret, or would have its secret sent somewhere else. */
export type NoClientSecret =
  | { kind: 'no-client-secret'; reason: NoClientSecretReason }
  /** The token address is on another host than the person was shown: nothing was sent there. */
  | { kind: 'token-host-moved' }
  /** It is on another site than the server, which the person has to accept first. */
  | { kind: 'other-site' };

function clientSecretAnswer(error: unknown): NoClientSecret | null {
  const code = codeOf(error);
  if (code === 'token_host_moved') return { kind: 'token-host-moved' };
  if (code === 'other_site') return { kind: 'other-site' };
  if (code === 'no_client_credentials' && isObject(error) && isNoClientSecretReason(error.reason)) {
    return { kind: 'no-client-secret', reason: error.reason };
  }
  return null;
}

/** The person's word that another site may have the secret: sent only once given. */
const YES_TO_OTHER_SITE = { acceptsOtherSite: true } as const;

/**
 * A connection as the person was shown it, which a change sends back: the API refuses one that meets
 * another's change (`connection-changed`).
 */
export type ShownConnection = Pick<McpConnection, 'url' | 'credentialVersion'>;

/** What a connection is given to act with from now on, and the connection as the person saw it. */
export type NewCredentials = ShownConnection &
  (
    | { auth: 'api_key'; apiKey: string; header: string; scheme: McpDraft['scheme'] }
    | {
        auth: 'client_credentials';
        tokenHost: string;
        clientId: string;
        clientSecret: string;
        scope: string;
        acceptsOtherSite: boolean;
      }
  );

export type CredentialsAnswer =
  | { kind: 'changed'; connection: McpConnection }
  /** The new credentials were tried and did not work: nothing changed. */
  | { kind: 'check-failed'; reason: CheckFailure }
  | { kind: 'address-changed' }
  | { kind: 'connection-changed' }
  | { kind: 'too-many' }
  | NoClientSecret
  | Invalid
  | Failure;

const FIELDS: ReadonlySet<unknown> = new Set([
  'name',
  'displayName',
  'url',
  'header',
  'apiKey',
  'clientId',
  'clientSecret',
  'scope',
]);

function invalidOf(error: unknown): Invalid | null {
  if (!isObject(error) || error.error !== 'invalid_connection') return null;
  const messages: McpProblems = {};
  const problems: unknown = error.problems;
  if (Array.isArray(problems)) {
    for (const problem of problems) {
      if (isObject(problem) && FIELDS.has(problem.field) && typeof problem.message === 'string') {
        messages[problem.field as keyof McpProblems] ??= problem.message;
      }
    }
  }
  if (Object.keys(messages).length === 0) {
    const first: unknown = Array.isArray(problems)
      ? (problems as unknown[]).find((p) => isObject(p) && typeof p.message === 'string')
      : undefined;
    messages.form =
      isObject(first) && typeof first.message === 'string'
        ? first.message
        : 'Consola Cloud refused this connection. Check its address, header and key, then try again.';
  }
  return { kind: 'invalid', messages };
}

/** The answers any route shares, or null for one a call reads itself. */
function sharedAnswer(answer: Answer): Failure | null {
  const { status } = answer.response;
  const code = codeOf(answer.error);
  if (status === 403 && code === 'not_allowed') return { kind: 'not-allowed' };
  if (status === 404 && (code === 'connection_not_found' || code === 'factory_not_found')) {
    return { kind: 'not-found' };
  }
  if (status === 503) {
    if (code === 'connections_not_configured') return { kind: 'not-configured' };
    if (code === 'relay_not_configured') return { kind: 'relay-not-configured' };
    if (code === 'relay_unavailable') return { kind: 'relay-unavailable' };
  }
  return null;
}

type Granted = Array<{ factoryId: string; access: McpGrant['access'] }>;

export type McpConnectionsService = {
  load(workspace: {
    id: string;
  }): Promise<{ kind: 'loaded'; connections: McpConnections } | Failure>;
  add(
    workspace: { id: string },
    draft: McpDraft,
  ): Promise<
    | { kind: 'added'; connection: McpConnection }
    | Invalid
    | { kind: 'name-taken' }
    | { kind: 'too-many' }
    | NoClientSecret
    | Failure
  >;
  /**
   * Sends only what is given: a key left empty, or a field left out, stays as it is. `shown` is the
   * connection the form was opened on, always sent: the API refuses an edit of another.
   */
  edit(
    workspace: { id: string },
    connectionId: string,
    change: McpChange,
    shown: ShownConnection,
  ): Promise<
    | { kind: 'edited'; connection: McpConnection }
    | Invalid
    /** Someone changed it, or its address is not the one the form was opened with: nothing saved. */
    | { kind: 'connection-changed' }
    | { kind: 'address-changed' }
    | Failure
  >;
  /**
   * Changes who a connection acts as, to a key or a service account. They are tried first, and one
   * that does not work changes nothing; `saveAnyway` keeps it all the same.
   */
  setCredentials(
    workspace: { id: string },
    connectionId: string,
    credentials: NewCredentials,
    saveAnyway?: boolean,
  ): Promise<CredentialsAnswer>;
  setGrants(
    workspace: { id: string },
    connectionId: string,
    grants: Granted,
  ): Promise<{ kind: 'granted'; connection: McpConnection } | Failure>;
  check(
    workspace: { id: string },
    connectionId: string,
  ): Promise<
    | { kind: 'checked'; connection: McpConnection }
    /** The address a service account's token comes from did not answer: nothing was asked or changed. */
    | { kind: 'token-unreachable' }
    | Failure
  >;
  remove(workspace: { id: string }, connectionId: string): Promise<{ kind: 'removed' } | Failure>;
  loadForFactory(
    workspace: { id: string },
    factoryId: string,
  ): Promise<{ kind: 'found'; view: FactoryMcpConnections } | Failure>;
  /** The ways the server at `url` may be connected: the relay asks it. */
  signInOptions(workspace: { id: string }, url: string): Promise<SignInOptionsAnswer>;
  /**
   * Starts a sign-in to a connection, as the person: where the browser goes. What it acts with now
   * works until the sign-in finishes. `shown`
   * is what they were told before they said yes, and the API refuses one that no longer holds.
   */
  startSignIn(
    workspace: { id: string },
    connectionId: string,
    shown: Pick<SignInTo, 'url' | 'signInHost'> & Pick<McpConnection, 'credentialVersion'>,
  ): Promise<SignInStartAnswer>;
};

/** The MCP connections service. The page uses `mcpConnectionsService`; a test builds its own. */
export function createMcpConnectionsService(options: ApiOptions = {}): McpConnectionsService {
  const onWorkspace = workspaceCalls(options);

  return {
    async load(workspace) {
      try {
        const answer = await onWorkspace(workspace.id, (api) => api.GET('/api/mcp-connections'));
        if ('kind' in answer) return answer;
        if (answer.response.status === 200 && isConnections(answer.data)) {
          return { kind: 'loaded', connections: answer.data };
        }
        return UNAVAILABLE;
      } catch {
        return UNAVAILABLE;
      }
    },

    async add(workspace, draft) {
      try {
        const { name, displayName, url, scheme, auth, apiKey, owner, grants } = draft;
        const { clientId, clientSecret, scope, tokenHost, acceptsOtherSite } = draft;
        const header = draft.header.trim();
        // Each way sends its own secret and no other: what was typed for another stays here.
        const reach =
          auth === 'oauth'
            ? { auth, apiKey: '' }
            : auth === 'client_credentials'
              ? {
                  auth,
                  apiKey: '',
                  clientId,
                  clientSecret,
                  scope: scope.trim(),
                  tokenHost,
                  // Sent only as the person's word, once given.
                  ...(acceptsOtherSite ? YES_TO_OTHER_SITE : {}),
                }
              : { auth, ...(header === '' ? {} : { header }), scheme, apiKey };
        const answer = await onWorkspace(workspace.id, (api) =>
          api.POST('/api/mcp-connections', {
            body: { name, displayName: displayName.trim(), url, ...reach, owner, grants },
          }),
        );
        if ('kind' in answer) return answer;
        const { data, error, response } = answer;
        if (response.status === 201 && isConnection(data)) {
          return { kind: 'added', connection: data };
        }
        if (response.status === 400) return invalidOf(error) ?? UNAVAILABLE;
        if (response.status === 409 && codeOf(error) === 'name_taken') {
          return { kind: 'name-taken' };
        }
        if (response.status === 429 && codeOf(error) === 'too_many_tries') {
          return { kind: 'too-many' };
        }
        return (
          (response.status === 409 ? clientSecretAnswer(error) : null) ??
          sharedAnswer(answer) ??
          UNAVAILABLE
        );
      } catch {
        return UNAVAILABLE;
      }
    },

    async edit(workspace, connectionId, change, { url: shownUrl, credentialVersion }) {
      try {
        const body: McpChange & { shownUrl: string; credentialVersion: number } = {
          shownUrl,
          credentialVersion,
        };
        if (change.displayName !== undefined) body.displayName = change.displayName.trim();
        if (change.url !== undefined) body.url = change.url;
        if (change.header !== undefined && change.header.trim() !== '') {
          body.header = change.header.trim();
        }
        if (change.scheme !== undefined) body.scheme = change.scheme;
        if (change.apiKey !== undefined && change.apiKey !== '') body.apiKey = change.apiKey;
        const answer = await onWorkspace(workspace.id, (api) =>
          api.PATCH('/api/mcp-connections/{connectionId}', {
            params: { path: { connectionId } },
            body,
          }),
        );
        if ('kind' in answer) return answer;
        const { data, error, response } = answer;
        if (response.status === 200 && isConnection(data)) {
          return { kind: 'edited', connection: data };
        }
        if (response.status === 400) return invalidOf(error) ?? UNAVAILABLE;
        if (response.status === 409) {
          const code = codeOf(error);
          if (code === 'connection_changed') return { kind: 'connection-changed' };
          if (code === 'address_changed') return { kind: 'address-changed' };
        }
        return sharedAnswer(answer) ?? UNAVAILABLE;
      } catch {
        return UNAVAILABLE;
      }
    },

    async setCredentials(workspace, connectionId, credentials, saveAnyway = false) {
      try {
        const { url, credentialVersion } = credentials;
        const body =
          credentials.auth === 'api_key'
            ? {
                auth: credentials.auth,
                credentialVersion,
                url,
                apiKey: credentials.apiKey,
                ...(credentials.header.trim() === '' ? {} : { header: credentials.header.trim() }),
                scheme: credentials.scheme,
                saveAnyway,
              }
            : {
                auth: credentials.auth,
                credentialVersion,
                url,
                tokenHost: credentials.tokenHost,
                clientId: credentials.clientId,
                clientSecret: credentials.clientSecret,
                scope: credentials.scope.trim(),
                ...(credentials.acceptsOtherSite ? YES_TO_OTHER_SITE : {}),
                saveAnyway,
              };
        const answer = await onWorkspace(workspace.id, (api) =>
          api.PUT('/api/mcp-connections/{connectionId}/credentials', {
            params: { path: { connectionId } },
            body,
          }),
        );
        if ('kind' in answer) return answer;
        const { data, error, response } = answer;
        if (response.status === 200 && isConnection(data)) {
          return { kind: 'changed', connection: data };
        }
        if (response.status === 400) return invalidOf(error) ?? UNAVAILABLE;
        if (response.status === 429 && codeOf(error) === 'too_many_tries') {
          return { kind: 'too-many' };
        }
        if (response.status === 409) {
          const refusal: unknown = error;
          const code = codeOf(refusal);
          if (code === 'check_failed' && isObject(refusal) && isCheckFailure(refusal.reason)) {
            return { kind: 'check-failed', reason: refusal.reason };
          }
          if (code === 'address_changed') return { kind: 'address-changed' };
          if (code === 'connection_changed') return { kind: 'connection-changed' };
          const other = clientSecretAnswer(refusal);
          if (other !== null) return other;
        }
        return sharedAnswer(answer) ?? UNAVAILABLE;
      } catch {
        return UNAVAILABLE;
      }
    },

    async setGrants(workspace, connectionId, grants) {
      try {
        const answer = await onWorkspace(workspace.id, (api) =>
          api.PUT('/api/mcp-connections/{connectionId}/grants', {
            params: { path: { connectionId } },
            body: { grants },
          }),
        );
        if ('kind' in answer) return answer;
        if (answer.response.status === 200 && isConnection(answer.data)) {
          return { kind: 'granted', connection: answer.data };
        }
        return sharedAnswer(answer) ?? UNAVAILABLE;
      } catch {
        return UNAVAILABLE;
      }
    },

    async check(workspace, connectionId) {
      try {
        const answer = await onWorkspace(workspace.id, (api) =>
          api.POST('/api/mcp-connections/{connectionId}/check', {
            params: { path: { connectionId } },
          }),
        );
        if ('kind' in answer) return answer;
        if (answer.response.status === 200 && isConnection(answer.data)) {
          return { kind: 'checked', connection: answer.data };
        }
        const refusal: unknown = answer.error;
        if (
          answer.response.status === 409 &&
          codeOf(refusal) === 'check_failed' &&
          isObject(refusal) &&
          refusal.reason === 'token_unreachable'
        ) {
          return { kind: 'token-unreachable' };
        }
        return sharedAnswer(answer) ?? UNAVAILABLE;
      } catch {
        return UNAVAILABLE;
      }
    },

    async remove(workspace, connectionId) {
      try {
        const answer = await onWorkspace(workspace.id, (api) =>
          api.DELETE('/api/mcp-connections/{connectionId}', {
            params: { path: { connectionId } },
          }),
        );
        if ('kind' in answer) return answer;
        if (answer.response.status === 204) return { kind: 'removed' };
        return sharedAnswer(answer) ?? UNAVAILABLE;
      } catch {
        return UNAVAILABLE;
      }
    },

    async loadForFactory(workspace, factoryId) {
      try {
        const answer = await onWorkspace(workspace.id, (api) =>
          api.GET('/api/factories/{factoryId}/mcp-connections', {
            params: { path: { factoryId } },
          }),
        );
        if ('kind' in answer) return answer;
        if (answer.response.status === 200 && isFactoryView(answer.data)) {
          return { kind: 'found', view: answer.data };
        }
        return sharedAnswer(answer) ?? UNAVAILABLE;
      } catch {
        return UNAVAILABLE;
      }
    },

    async signInOptions(workspace, url) {
      try {
        const answer = await onWorkspace(workspace.id, (api) =>
          api.POST('/api/mcp-connections/sign-in-options', { body: { url } }),
        );
        if ('kind' in answer) return answer;
        const { data, error, response } = answer;
        if (response.status === 200 && isObject(data)) {
          if (!isClientSecretOption(data.clientCredentials) || !isKeyOption(data.apiKey)) {
            return UNAVAILABLE;
          }
          const ways = { clientSecret: data.clientCredentials, apiKey: data.apiKey };
          if (
            data.offered === true &&
            typeof data.signInHost === 'string' &&
            typeof data.sameSite === 'boolean'
          ) {
            return {
              kind: 'offered',
              signInHost: data.signInHost,
              sameSite: data.sameSite,
              ...ways,
            };
          }
          if (data.offered === false && isNoSignInReason(data.reason)) {
            return { kind: 'not-offered', reason: data.reason, ...ways };
          }
          return UNAVAILABLE;
        }
        if (
          response.status === 400 &&
          isObject(error) &&
          error.error === 'invalid_address' &&
          typeof error.message === 'string'
        ) {
          return { kind: 'invalid', message: error.message };
        }
        return sharedAnswer(answer) ?? UNAVAILABLE;
      } catch {
        return UNAVAILABLE;
      }
    },

    async startSignIn(workspace, connectionId, { url, signInHost, credentialVersion }) {
      try {
        const answer = await onWorkspace(workspace.id, (api) =>
          api.POST('/api/mcp-connections/{connectionId}/sign-in', {
            params: { path: { connectionId } },
            body: { url, signInHost, credentialVersion },
          }),
        );
        if ('kind' in answer) return answer;
        const { data, error, response } = answer;
        if (response.status === 200 && isObject(data) && typeof data.url === 'string') {
          return { kind: 'started', url: data.url };
        }
        if (response.status === 409) {
          const code = codeOf(error);
          const refusal: unknown = error;
          if (code === 'address_changed') return { kind: 'address-changed' };
          if (code === 'connection_changed') return { kind: 'connection-changed' };
          if (code === 'sign_in_moved') return { kind: 'sign-in-moved' };
          if (code === 'registration_refused' && isObject(refusal)) {
            const reason = refusal.reason === 'redirect' ? 'redirect' : 'other';
            return { kind: 'registration-refused', reason };
          }
          if (code === 'no_sign_in' && isObject(refusal) && isNoSignInReason(refusal.reason)) {
            return { kind: 'no-sign-in', reason: refusal.reason };
          }
        }
        if (response.status === 429 && codeOf(error) === 'too_many_sign_ins') {
          return { kind: 'too-many' };
        }
        return sharedAnswer(answer) ?? UNAVAILABLE;
      } catch {
        return UNAVAILABLE;
      }
    },
  };
}

export const mcpConnectionsService = createMcpConnectionsService();
