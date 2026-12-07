import { isLinkPort, SANDBOX_LINK_PLACEHOLDER, sandboxLinkLabel } from '@consola/runner-protocol';
import { isAgentRun } from './cloudSession.js';
import type { CloudSession } from './cloudSession.js';

/**
 * Sandbox links (42.49, CON-217): a way into a server something in a person's cloud session runs
 * on a port of its sandbox (a dev server, a preview). The agent asks for one with Consola's
 * `consola_sandbox_link` tool, its runner exposes the port and reports the provider's address and
 * headers (`@consola/runner-protocol`'s `SandboxLinkReport`), and the browser reaches it only
 * through the session gateway, on an origin of the link's own (`SANDBOX_LINKS_URL`, with
 * `<session id>-<port>` as its first label), never at the sandbox's address. These are the rules
 * the app keeps about who may open one, and who may share it.
 */

/**
 * Who may open a link: the session's person (`person`, as every link starts), or anyone in its
 * workspace (`workspace`), once that person chose to share it. Never the agent's to choose.
 */
export const SANDBOX_LINK_SCOPES = ['person', 'workspace'] as const;
export type SandboxLinkScope = (typeof SANDBOX_LINK_SCOPES)[number];

export const isSandboxLinkScope = (value: unknown): value is SandboxLinkScope =>
  typeof value === 'string' && (SANDBOX_LINK_SCOPES as readonly string[]).includes(value);

/**
 * One link as the app keeps it: the sandbox's address for the port (`url`, as its runner reported
 * it), when the sandbox ends at the latest (`endsBy`, whole seconds since the epoch), who may open
 * it and who last changed that. Its sandbox's headers are kept sealed beside it and never ride
 * with it. Times are whole seconds since the epoch.
 */
export type SandboxLink = {
  workspaceId: string;
  sessionId: string;
  port: number;
  url: string;
  endsBy: number;
  scope: SandboxLinkScope;
  createdAt: number;
  scopeChangedAt: number | null;
  /** The person who last changed the scope, by their id alone. */
  scopeChangedBy: string | null;
};

/** A port as a path names it: decimal digits with no leading zero, a port from 1 to 65535. */
const PORT_PARAM = /^[1-9][0-9]{0,4}$/;

/** The port a path's `{port}` names, or null for any other text. */
export function readLinkPort(param: string): number | null {
  if (!PORT_PARAM.test(param)) return null;
  const port = Number(param);
  return isLinkPort(port) ? port : null;
}

/**
 * The origin the gateway serves a link at: `template` (`SANDBOX_LINKS_URL`) with the link's label
 * (`sandboxLinkLabel`: `<session id>-<port>`) in place of `{link}`. Null for a session id that
 * cannot stand in a host's label: such a link has no address.
 */
export function sandboxLinkOrigin(
  template: string,
  sessionId: string,
  port: number,
): string | null {
  const label = sandboxLinkLabel(sessionId, port);
  return label === null ? null : template.replace(SANDBOX_LINK_PLACEHOLDER, label);
}

/**
 * Whether a runner's report of a link is kept: a person's own session on a repository that runs.
 * An agent run's sandbox keeps none: one no person owns has nobody to own its links, and a
 * person's session with a factory is an agent run too, whose host offers no link tool. Whether
 * the runner it came from holds the session is the caller's to check first (its lease).
 */
export const keepsSandboxLinks = (session: CloudSession): boolean =>
  session.status === 'running' && session.personId !== null && !isAgentRun(session);

/**
 * Whether `personId` may open a link of `session` now: the session runs and is a person's, the
 * person is still a member of its workspace (`isMember`, read live), and is the session's person,
 * or the link is shared with the workspace. Once the session ends, nobody may: a link never
 * outlives its sandbox.
 */
export function mayOpenSandboxLink(
  session: CloudSession | null,
  link: Pick<SandboxLink, 'sessionId' | 'scope'> | null,
  personId: string,
  isMember: boolean,
): boolean {
  if (session === null || link === null || link.sessionId !== session.id) return false;
  if (!isMember || !keepsSandboxLinks(session)) return false;
  return personId === session.personId || link.scope === 'workspace';
}

/**
 * Whether `personId` may change who opens a link of `session`: the session's person alone, while
 * it runs. The agent never may: no tool, line or report carries a scope.
 */
export const mayShareSandboxLink = (session: CloudSession, personId: string): boolean =>
  keepsSandboxLinks(session) && session.personId === personId;

/** A link as a page sees it (`SandboxLink` in the contract). */
export type SandboxLinkView = {
  port: number;
  /** The link's origin at the gateway, never the sandbox's address. */
  url: string;
  scope: SandboxLinkScope;
  endsBy: number;
  /** `open` while its session runs; `ended` with it. */
  state: 'open' | 'ended';
  /** Whether the viewer may change its scope (`mayShareSandboxLink`). */
  canShare: boolean;
};

/**
 * A link as `viewerId` sees it, at its gateway origin under `template`; null for a link with no
 * address (`sandboxLinkOrigin`).
 */
export function sandboxLinkView(
  template: string,
  session: CloudSession,
  link: SandboxLink,
  viewerId: string,
): SandboxLinkView | null {
  const url = sandboxLinkOrigin(template, link.sessionId, link.port);
  if (url === null) return null;
  return {
    port: link.port,
    url,
    scope: link.scope,
    endsBy: link.endsBy,
    state: session.status === 'running' ? 'open' : 'ended',
    canShare: mayShareSandboxLink(session, viewerId),
  };
}
