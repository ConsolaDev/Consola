import {
  SANDBOX_LINK_GRANT_MAX_LIFETIME_SECONDS,
  SANDBOX_LINKS_PER_SESSION_MAX,
  sandboxLinkGrantClaims,
  sandboxLinkGrantUrl,
  sandboxLinkLabel,
} from '@consola/runner-protocol';
import type { HostHeaders, SandboxLinkReport } from '@consola/runner-protocol';
import type { Caller } from '../domain/caller.js';
import { isAgentRun } from '../domain/cloudSession.js';
import type { CloudSession } from '../domain/cloudSession.js';
import { hostAddressAllowed } from '../domain/hostAddress.js';
import {
  keepsSandboxLinks,
  mayOpenSandboxLink,
  mayShareSandboxLink,
  sandboxLinkOrigin,
  sandboxLinkView,
} from '../domain/sandboxLink.js';
import type { SandboxLinkScope, SandboxLinkView } from '../domain/sandboxLink.js';
import { openHostHeaders, sealHostHeaders } from './hostHeaders.js';
import type { GatewayPorts, SandboxLinkPorts, SandboxLinkReportPorts } from './ports.js';

/**
 * Sandbox links (42.49, CON-217; `domain/sandboxLink.ts`): what a runner reports of one, what a
 * person's page is told and may change, the address a person opens one at, and the route the
 * session gateway forwards a link's traffic by.
 */

/**
 * Keeps a runner's report of a link (`session.update`'s `link`): only for a session the runner
 * holds (`holds`: the session its lease holds, which its call's path names), for a person's
 * session that runs
 * (`keepsSandboxLinks`), and at most `SANDBOX_LINKS_PER_SESSION_MAX` ports a session. A port
 * reported again keeps who may open it: nothing a runner says changes that. The sandbox's headers
 * are sealed under `SESSION_SECRETS_KEY`, as a host's are. A report that is not kept is logged by
 * the session's id, never its address or headers.
 */
export async function keepSandboxLink(
  ports: SandboxLinkReportPorts,
  holds: (session: CloudSession) => boolean,
  sessionId: string,
  link: SandboxLinkReport,
): Promise<void> {
  const session = await ports.sessions.find(sessionId);
  if (!session || !holds(session)) return;
  if (!keepsSandboxLinks(session)) {
    if (session.personId === null || isAgentRun(session)) {
      ports.log.warn(
        `Session ${session.id}: a sandbox link was not kept: an agent run keeps no links.`,
        { sessionId: session.id },
      );
    }
    return;
  }
  const kept = await ports.links.keep(
    {
      workspaceId: session.workspaceId,
      sessionId: session.id,
      port: link.port,
      url: link.url,
      endsBy: link.endsBy,
      hostHeaders: sealHostHeaders(ports.sessionSecrets, link.headers),
      now: ports.clock.nowSeconds(),
    },
    SANDBOX_LINKS_PER_SESSION_MAX,
  );
  if (kept === 'full') {
    ports.log.warn(
      `Session ${session.id}: a sandbox link was not kept: the session has ${SANDBOX_LINKS_PER_SESSION_MAX} already.`,
      { sessionId: session.id },
    );
  }
}

export type SandboxLinksAnswer =
  | { kind: 'ok'; links: SandboxLinkView[] }
  | { kind: 'not_found' }
  | { kind: 'no_link_origin' };

/**
 * The links of a session the caller sees (their own, `findSeen`), each at its gateway origin, with
 * who may open it, when it ends, and whether the caller may share it. `not_found` for a session the
 * caller does not see, as if it did not exist; `no_link_origin` when the deployment serves no links
 * (no `SANDBOX_LINKS_URL`). A link whose session id cannot stand in a host's label is left out.
 */
export async function listSandboxLinks(
  ports: SandboxLinkPorts,
  caller: Caller,
  sessionId: string,
): Promise<SandboxLinksAnswer> {
  const session = await ports.sessions.findSeen(caller.workspaceId, caller.personId, sessionId);
  if (!session) return { kind: 'not_found' };
  if (ports.sandboxLinks === null) return { kind: 'no_link_origin' };
  const { template } = ports.sandboxLinks;
  const links = await ports.links.list(session.workspaceId, session.id);
  return {
    kind: 'ok',
    links: links.flatMap((link) => {
      const view = sandboxLinkView(template, session, link, caller.personId);
      return view === null ? [] : [view];
    }),
  };
}

export type SandboxLinkAnswer =
  | { kind: 'ok'; link: SandboxLinkView }
  | { kind: 'not_found' }
  | { kind: 'link_ended' }
  | { kind: 'no_link_origin' };

/**
 * Sets who may open a link of the caller's session (`mayShareSandboxLink`): the session's person
 * alone, by their own choice on the link's card. `not_found` for a session the caller does not
 * see, a link it has not, or a caller who is not its person; `link_ended` once the session has
 * ended; `no_link_origin` when the deployment serves no links.
 */
export async function setSandboxLinkScope(
  ports: SandboxLinkPorts,
  caller: Caller,
  sessionId: string,
  port: number,
  scope: SandboxLinkScope,
): Promise<SandboxLinkAnswer> {
  const session = await ports.sessions.findSeen(caller.workspaceId, caller.personId, sessionId);
  if (!session || session.personId !== caller.personId) return { kind: 'not_found' };
  if (ports.sandboxLinks === null) return { kind: 'no_link_origin' };
  const link = await ports.links.find(session.workspaceId, session.id, port);
  if (link === null) return { kind: 'not_found' };
  if (!mayShareSandboxLink(session, caller.personId)) return { kind: 'link_ended' };
  const changed = await ports.links.setScope(session.workspaceId, session.id, port, {
    scope,
    by: caller.personId,
    at: ports.clock.nowSeconds(),
  });
  if (changed === null) return { kind: 'not_found' };
  const view = sandboxLinkView(ports.sandboxLinks.template, session, changed, caller.personId);
  return view === null ? { kind: 'not_found' } : { kind: 'ok', link: view };
}

/** A link's grant lives the protocol's cap, a minute: it carries one visit, the first. */
export const SANDBOX_LINK_GRANT_SECONDS = SANDBOX_LINK_GRANT_MAX_LIFETIME_SECONDS;

export type SandboxLinkAddressAnswer =
  | { kind: 'ok'; url: string; expiresAt: number }
  | { kind: 'not_found' }
  | { kind: 'no_link_origin' };

/**
 * Where the caller opens a link now: its gateway origin with a grant for the caller and that one
 * link (`sandboxLinkGrantClaims`), for `SANDBOX_LINK_GRANT_SECONDS`, which the gateway checks and
 * trades for a cookie of its own (asking the app again, live, whether the person may open it).
 * The caller may when the session runs, the link exists, and the caller is the session's person,
 * or the link is shared with the workspace and the caller is in it (the caller's workspace is the
 * session's: `requireCaller` read their membership for this request). `not_found` otherwise, as if
 * it did not exist; `no_link_origin` when the deployment serves no links or has no pass key.
 */
export async function sandboxLinkAddress(
  ports: SandboxLinkPorts,
  caller: Caller,
  sessionId: string,
  port: number,
): Promise<SandboxLinkAddressAnswer> {
  // An id no link's label holds has no link, and never reaches the store, whose text columns
  // would refuse some (a U+0000) rather than find nothing.
  if (sandboxLinkLabel(sessionId, port) === null) return { kind: 'not_found' };
  const session = await ports.sessions.find(sessionId);
  if (!session || session.workspaceId !== caller.workspaceId) return { kind: 'not_found' };
  const link = await ports.links.find(session.workspaceId, session.id, port);
  if (!mayOpenSandboxLink(session, link, caller.personId, true)) return { kind: 'not_found' };
  if (ports.sandboxLinks === null || ports.sandboxLinks.grants === null) {
    return { kind: 'no_link_origin' };
  }
  const origin = sandboxLinkOrigin(ports.sandboxLinks.template, session.id, port);
  if (origin === null) return { kind: 'not_found' };
  const claims = sandboxLinkGrantClaims({
    personId: caller.personId,
    sessionId: session.id,
    port,
    issuedAt: ports.clock.nowSeconds(),
    lifetimeSeconds: SANDBOX_LINK_GRANT_SECONDS,
  });
  const grant = await ports.sandboxLinks.grants.sign(claims);
  return { kind: 'ok', url: sandboxLinkGrantUrl(origin, grant), expiresAt: claims.exp };
}

export type GatewaySandboxLinkAnswer =
  | { kind: 'ok'; url: string; headers: HostHeaders }
  | { kind: 'not_found' }
  | { kind: 'unavailable' };

/**
 * Where the gateway forwards a link's traffic for `personId`: the sandbox's address for the port
 * and the headers it needs (opened from the seal). `not_found` unless the person may open the link
 * now, read live (`mayOpenSandboxLink`: the session runs, the person is still a member of its
 * workspace, and its person or the link shared with the workspace), and its address is one the
 * deployment calls (`hostAddressAllowed`; one it does not is logged by session id alone);
 * `unavailable` when its headers cannot be opened. An id no link's label holds is `not_found`
 * before the store is read, never a failure the gateway would ask again about.
 */
export async function gatewaySandboxLink(
  ports: Pick<
    GatewayPorts,
    'sessions' | 'membership' | 'links' | 'sessionSecrets' | 'addresses' | 'log'
  >,
  sessionId: string,
  port: number,
  personId: string,
): Promise<GatewaySandboxLinkAnswer> {
  if (sandboxLinkLabel(sessionId, port) === null) return { kind: 'not_found' };
  const found = await ports.links.findWithHeaders(sessionId, port);
  if (found === null) return { kind: 'not_found' };
  const [session = null] = await ports.sessions.findMany([sessionId]);
  const member =
    session !== null && (await ports.membership.roleOf(personId, session.workspaceId)) !== null;
  if (!mayOpenSandboxLink(session, found.link, personId, member)) return { kind: 'not_found' };
  if (!hostAddressAllowed(found.link.url, ports.addresses)) {
    ports.log.warn(
      `Session ${sessionId}: a sandbox link's address is not one this deployment calls (SANDBOX_HOST_SUFFIXES, LOCAL_SANDBOXES), so the gateway was given no route to it.`,
      { sessionId },
    );
    return { kind: 'not_found' };
  }
  const headers = openHostHeaders(ports.sessionSecrets, found.hostHeaders);
  if (headers === null) return { kind: 'unavailable' };
  return { kind: 'ok', url: found.link.url, headers };
}
