import { linkAddressOf } from '../domain/sandboxLinks';
import type {
  LinkAddressAnswer,
  LinksAnswer,
  SandboxLink,
  SandboxLinkScope,
  ScopeAnswer,
} from '../domain/sandboxLinks';
import type { ApiOptions } from './api';
import { codeOf, UNAVAILABLE, workspaceCalls } from './workspaceCalls';

/*
 * A cloud session's sandbox links (42.49, CON-217), from the API, reached through
 * `workspaceCalls.ts` as the session itself is: the workspace the page shows named with every
 * call. The API decides everything: who sees a session's links (its person), who may change who
 * opens one (its person, while it runs) and who may open one now (its person, or anyone in its
 * workspace once shared).
 *
 * Every call answers in domain types and never throws. Only a 401 means signed out; anything the
 * calls do not expect, a proxy's error page or an API that does not answer included, is
 * `unavailable`. An answer is read defensively, as the contract's types check nothing that
 * arrives.
 */

const NOT_FOUND = { kind: 'not-found' } as const;
const NO_LINK_ORIGIN = { kind: 'no-link-origin' } as const;

const SCOPES: readonly SandboxLinkScope[] = ['person', 'workspace'];

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isWebAddress(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  try {
    const { protocol } = new URL(value);
    return protocol === 'https:' || protocol === 'http:';
  } catch {
    return false;
  }
}

const isPort = (value: unknown): value is number =>
  typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= 65_535;

/** One link of an answer, read strictly, or null. */
export function sandboxLinkOf(value: unknown): SandboxLink | null {
  if (!isObject(value)) return null;
  const { port, url, scope, endsBy, state, canShare } = value;
  if (!isPort(port) || !isWebAddress(url)) return null;
  if (typeof scope !== 'string' || !(SCOPES as readonly string[]).includes(scope)) return null;
  if (typeof endsBy !== 'number' || !Number.isInteger(endsBy) || endsBy <= 0) return null;
  if (state !== 'open' && state !== 'ended') return null;
  if (typeof canShare !== 'boolean') return null;
  return { port, url, scope: scope as SandboxLinkScope, endsBy, state, canShare };
}

/** A list's links, each read strictly; a list with any link it cannot read is none. */
function linksOf(body: unknown): SandboxLink[] | null {
  if (!isObject(body) || !Array.isArray(body.links)) return null;
  const links: SandboxLink[] = [];
  for (const each of body.links as unknown[]) {
    const link = sandboxLinkOf(each);
    if (link === null) return null;
    links.push(link);
  }
  return links;
}

/** The API's own `not_found`: a 404 without it is a proxy's, with no API behind it. */
const isNotFound = (status: number, error: unknown): boolean =>
  status === 404 && codeOf(error) === 'not_found';

/** The API's `no_link_origin`: a deployment that serves no links. */
const isNoLinkOrigin = (status: number, error: unknown): boolean =>
  status === 503 && codeOf(error) === 'no_link_origin';

type Workspace = { id: string };

export type SandboxLinksService = {
  /** The session's links, each at its gateway origin, with who may open it and when it ends. */
  loadLinks(workspace: Workspace, sessionId: string): Promise<LinksAnswer>;
  /** Sets who may open one of the session's links: the session's person's own choice. */
  setScope(
    workspace: Workspace,
    sessionId: string,
    port: number,
    scope: SandboxLinkScope,
  ): Promise<ScopeAnswer>;
  /**
   * Where this person opens one of the session's links now: the gateway's links origin with a
   * grant of a minute for them and that one link, read strictly (`linkAddressOf`: never an address
   * on `pageOrigin`'s host), or why not.
   */
  linkAddress(
    workspace: Workspace,
    sessionId: string,
    port: number,
    pageOrigin: string,
  ): Promise<LinkAddressAnswer>;
};

/**
 * The sandbox links service. The page uses `sandboxLinksService`; a test builds its own with the
 * API's `fetch` stood in for.
 */
export function createSandboxLinksService(options: ApiOptions = {}): SandboxLinksService {
  const onWorkspace = workspaceCalls(options);
  return {
    async loadLinks(workspace, sessionId) {
      try {
        const answer = await onWorkspace(workspace.id, (api) =>
          api.GET('/api/cloud-sessions/{sessionId}/links', { params: { path: { sessionId } } }),
        );
        if ('kind' in answer) return answer;
        const { data, error, response } = answer;
        const links = response.status === 200 ? linksOf(data) : null;
        if (links) return { kind: 'listed', links };
        if (isNotFound(response.status, error)) return NOT_FOUND;
        if (isNoLinkOrigin(response.status, error)) return NO_LINK_ORIGIN;
        return UNAVAILABLE;
      } catch {
        return UNAVAILABLE;
      }
    },

    async setScope(workspace, sessionId, port, scope) {
      try {
        const answer = await onWorkspace(workspace.id, (api) =>
          api.PUT('/api/cloud-sessions/{sessionId}/links/{port}/scope', {
            params: { path: { sessionId, port: String(port) } },
            body: { scope },
          }),
        );
        if ('kind' in answer) return answer;
        const { data, error, response } = answer;
        const link = response.status === 200 ? sandboxLinkOf(data) : null;
        if (link && link.port === port) return { kind: 'changed', link };
        if (response.status === 409 && codeOf(error) === 'link_ended') return { kind: 'ended' };
        if (isNotFound(response.status, error)) return NOT_FOUND;
        if (isNoLinkOrigin(response.status, error)) return NO_LINK_ORIGIN;
        return UNAVAILABLE;
      } catch {
        return UNAVAILABLE;
      }
    },

    async linkAddress(workspace, sessionId, port, pageOrigin) {
      try {
        const answer = await onWorkspace(workspace.id, (api) =>
          api.POST('/api/cloud-sessions/{sessionId}/links/{port}/address', {
            params: { path: { sessionId, port: String(port) } },
          }),
        );
        if ('kind' in answer) return answer;
        const { data, error, response } = answer;
        if (response.status === 200) {
          const url = isObject(data) ? linkAddressOf(data.url, pageOrigin) : null;
          return url === null ? UNAVAILABLE : { kind: 'address', url };
        }
        if (isNotFound(response.status, error)) return NOT_FOUND;
        if (isNoLinkOrigin(response.status, error)) return NO_LINK_ORIGIN;
        return UNAVAILABLE;
      } catch {
        return UNAVAILABLE;
      }
    },
  };
}

/** The page's sandbox links service. */
export const sandboxLinksService = createSandboxLinksService();
