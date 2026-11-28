import type { HostHeaders } from '@consola/runner-protocol';
import { hostAddressAllowed } from '../domain/hostAddress.js';
import { maySocketStay } from '../domain/sessionGateway.js';
import type { SocketCheck } from '../domain/sessionGateway.js';
import { openHostHeaders } from './hostHeaders.js';
import type { GatewayPorts } from './ports.js';

export { readSocketChecks } from '../domain/sessionGateway.js';

/**
 * Where the gateway forwards a session's traffic: its host's address and the headers its sandbox
 * needs (a locked sandbox's credential, opened from the seal). `not_found` for a session that
 * does not run, has no address yet, or whose address the deployment does not call; `unavailable`
 * when its headers cannot be opened (sealed under a key the app no longer has), which its runner
 * reports again after its next `hello`.
 */
export type GatewayRouteAnswer =
  | { kind: 'ok'; hostUrl: string; headers: HostHeaders }
  | { kind: 'not_found' }
  | { kind: 'unavailable' };

/**
 * The route to a running session's host, for the session gateway. It says nothing of who may use
 * it: the gateway checks each request's pass for the session itself, and the pass was signed for
 * a person who saw the session at most five minutes before (`issuePass`). The address is held to
 * what the app itself would call (`hostAddressAllowed`), so a runner cannot point the gateway at
 * an address the deployment does not reach; one it does not is reported by session id alone.
 */
export async function gatewayRoute(
  ports: GatewayPorts,
  sessionId: string,
): Promise<GatewayRouteAnswer> {
  const found = await ports.sessions.findWithHost(sessionId);
  if (found === null) return { kind: 'not_found' };
  const { session, hostHeaders } = found;
  if (session.status !== 'running' || session.hostUrl === null) return { kind: 'not_found' };
  if (!hostAddressAllowed(session.hostUrl, ports.addresses)) {
    ports.report(
      `Session ${session.id}: its host's address is not one this deployment calls (SANDBOX_HOST_SUFFIXES, LOCAL_SANDBOXES), so the gateway was given no route to it.`,
    );
    return { kind: 'not_found' };
  }
  const headers = openHostHeaders(ports.sessionSecrets, hostHeaders);
  if (headers === null) return { kind: 'unavailable' };
  return { kind: 'ok', hostUrl: session.hostUrl, headers };
}

/** A socket, and whether it may stay open. */
export type SocketVerdict = SocketCheck & { keep: boolean };

/**
 * Whether each socket the gateway holds may stay open (`maySocketStay`), in the order asked: its
 * session runs, its person still sees it and is still a member of its workspace, read live from
 * `member` through the `MembershipReader`. The sessions are read in one query, and each person's
 * membership of a workspace once. Throws when the database does not answer: the gateway then keeps
 * what it holds, and asks again.
 */
export async function checkGatewaySockets(
  ports: Pick<GatewayPorts, 'sessions' | 'membership'>,
  checks: readonly SocketCheck[],
): Promise<SocketVerdict[]> {
  const ids = [...new Set(checks.map((check) => check.sessionId))];
  const sessions = new Map(
    (await ports.sessions.findMany(ids)).map((session) => [session.id, session]),
  );
  const memberships = new Map<string, Promise<boolean>>();
  const isMember = (personId: string, workspaceId: string): Promise<boolean> => {
    const key = JSON.stringify([personId, workspaceId]);
    let member = memberships.get(key);
    if (member === undefined) {
      member = ports.membership.roleOf(personId, workspaceId).then((role) => role !== null);
      memberships.set(key, member);
    }
    return member;
  };
  return Promise.all(
    checks.map(async (check) => {
      const session = sessions.get(check.sessionId) ?? null;
      const member = session !== null && (await isMember(check.personId, session.workspaceId));
      return { ...check, keep: maySocketStay(session, check, member) };
    }),
  );
}
