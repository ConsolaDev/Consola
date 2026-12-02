import type {
  FactoryMcpConnections,
  McpChange,
  McpConnection,
  McpConnections,
  McpDraft,
  McpFailure,
  McpGrant,
  McpProblems,
  NoSignInReason,
  RegistrationRefusal,
  SignInTo,
} from '../domain/mcpConnections';
import type { ApiOptions } from './api';
import { codeOf, UNAVAILABLE, workspaceCalls } from './workspaceCalls';

/*
 * MCP connections (CON-228), from the API: the workspace's, one added, changed, granted, checked
 * and removed, and a factory's view of them. Every call names the workspace the page shows,
 * through `workspaceCalls`, answers in domain types and never throws; anything it does not expect
 * is `unavailable`. A key goes out in `add` and `edit` and is never kept or answered. A sign-in
 * (CON-270) is asked about (`signInOptions`) and started (`startSignIn`) here; its page is the
 * service's, where the address service sends the browser, and no token ever reaches the page.
 */

type Answer = { data?: unknown; error?: unknown; response: Response };
type Failure = Exclude<McpFailure, { kind: 'name-taken' }>;
type Invalid = { kind: 'invalid'; messages: McpProblems };

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function isConnection(value: unknown): value is McpConnection {
  return (
    isObject(value) &&
    typeof value.connectionId === 'string' &&
    typeof value.name === 'string' &&
    typeof value.health === 'string' &&
    (value.auth === 'api_key' || value.auth === 'oauth') &&
    (value.actsAs === null || typeof value.actsAs === 'string') &&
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

/** Whether a server offers a sign-in, as `signInOptions` answers. */
export type SignInOptionsAnswer =
  | { kind: 'offered'; signInHost: string; sameSite: boolean }
  | { kind: 'not-offered'; reason: NoSignInReason }
  | { kind: 'invalid'; message: string }
  | Failure;

/** A sign-in started (the service's page to go to), or why not. */
export type SignInStartAnswer =
  | { kind: 'started'; url: string }
  | { kind: 'no-sign-in'; reason: NoSignInReason }
  | { kind: 'not-oauth' }
  | { kind: 'registration-refused'; reason: RegistrationRefusal }
  /** The connection's address, or the sign-in page's host, is not the one the person was shown. */
  | { kind: 'address-changed' }
  | { kind: 'sign-in-moved' }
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

const FIELDS: ReadonlySet<unknown> = new Set(['name', 'displayName', 'url', 'header', 'apiKey']);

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
    { kind: 'added'; connection: McpConnection } | Invalid | { kind: 'name-taken' } | Failure
  >;
  /** Sends only what is given: a key left empty, or a field left out, stays as it is. */
  edit(
    workspace: { id: string },
    connectionId: string,
    change: McpChange,
  ): Promise<{ kind: 'edited'; connection: McpConnection } | Invalid | Failure>;
  setGrants(
    workspace: { id: string },
    connectionId: string,
    grants: Granted,
  ): Promise<{ kind: 'granted'; connection: McpConnection } | Failure>;
  check(
    workspace: { id: string },
    connectionId: string,
  ): Promise<{ kind: 'checked'; connection: McpConnection } | Failure>;
  remove(workspace: { id: string }, connectionId: string): Promise<{ kind: 'removed' } | Failure>;
  loadForFactory(
    workspace: { id: string },
    factoryId: string,
  ): Promise<{ kind: 'found'; view: FactoryMcpConnections } | Failure>;
  /** Whether the server at `url` offers a sign-in Consola can use: the relay asks it. */
  signInOptions(workspace: { id: string }, url: string): Promise<SignInOptionsAnswer>;
  /**
   * Starts a sign-in to a connection that signs in, as the person: where the browser goes. `shown`
   * is what they were told before they said yes, and the API refuses one that no longer holds.
   */
  startSignIn(
    workspace: { id: string },
    connectionId: string,
    shown: Pick<SignInTo, 'url' | 'signInHost'>,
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
        const header = draft.header.trim();
        // A connection that signs in sends no key and no header: it has none.
        const reach =
          auth === 'oauth'
            ? { auth, apiKey: '' }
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
        return sharedAnswer(answer) ?? UNAVAILABLE;
      } catch {
        return UNAVAILABLE;
      }
    },

    async edit(workspace, connectionId, change) {
      try {
        const body: McpChange = {};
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
          if (
            data.offered === true &&
            typeof data.signInHost === 'string' &&
            typeof data.sameSite === 'boolean'
          ) {
            return { kind: 'offered', signInHost: data.signInHost, sameSite: data.sameSite };
          }
          if (data.offered === false && isNoSignInReason(data.reason)) {
            return { kind: 'not-offered', reason: data.reason };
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

    async startSignIn(workspace, connectionId, { url, signInHost }) {
      try {
        const answer = await onWorkspace(workspace.id, (api) =>
          api.POST('/api/mcp-connections/{connectionId}/sign-in', {
            params: { path: { connectionId } },
            body: { url, signInHost },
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
          if (code === 'sign_in_moved') return { kind: 'sign-in-moved' };
          if (code === 'not_oauth') return { kind: 'not-oauth' };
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
