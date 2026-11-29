import { CONVERSATION_RECORD_ID_MAX, isStorableText } from '@consola/runner-protocol';
import type { HostHeaders } from '@consola/runner-protocol';
import { hostAddressAllowed } from '../domain/hostAddress.js';
import { maySeeAppDocument, maySocketStay } from '../domain/sessionGateway.js';
import type { SocketCheck } from '../domain/sessionGateway.js';
import { openHostHeaders } from './hostHeaders.js';
import type { KeptAppDocument } from '../domain/sessionRecord.js';
import type { GatewayPorts } from './ports.js';

export { readSocketChecks } from '../domain/sessionGateway.js';

/** Whether an id is one a sealed record's documents could be kept under. */
const isKeptId = (id: string): boolean =>
  id.length > 0 && id.length <= CONVERSATION_RECORD_ID_MAX && isStorableText(id);

/** A decoder that keeps a leading byte order mark, which a default one drops. */
const UTF8 = new TextDecoder('utf-8', { ignoreBOM: true });

/**
 * An MCP app document an ended session's record keeps beside it (42.46, CON-214), for the session
 * gateway to serve on an origin of its own (42.45, CON-213): its entry and its text, the bytes the
 * runner carried out, which the app checked against the entry as it sealed the record. The text is
 * opaque here: nothing reads the HTML.
 */
export type GatewayAppDocumentAnswer =
  | {
      kind: 'ok';
      document: Omit<KeptAppDocument, 'content'> & { readonly text: string };
    }
  | { kind: 'not_found' };

/**
 * A saved MCP app document of a session's sealed record, by the attachment id its entry names
 * (and the tool's item names), for the session gateway alone, to serve `personId`: the person the
 * app granted the document to (the grant's `sub`, which the gateway checked offline). Who may see
 * it is read again here, live, as a socket's check reads it (`maySeeAppDocument`: the person still
 * sees the session and is still a member of its workspace), so a grant outlives no removal.
 * `not_found` for a person who may not, as if it did not exist, and for a session whose record
 * keeps no document under that id (none sealed, or one left out). The gateway checks the text
 * against `sha256` again before it serves it.
 */
export async function gatewayAppDocument(
  ports: Pick<GatewayPorts, 'records' | 'sessions' | 'membership'>,
  sessionId: string,
  attachmentId: string,
  personId: string,
): Promise<GatewayAppDocumentAnswer> {
  // An id no record keeps (a U+0000, a lone surrogate, past the longest) is none, and never
  // reaches the store, whose text columns would refuse it rather than find nothing.
  if (!isKeptId(sessionId) || !isKeptId(attachmentId)) return { kind: 'not_found' };
  const [session = null] = await ports.sessions.findMany([sessionId]);
  const member =
    session !== null && (await ports.membership.roleOf(personId, session.workspaceId)) !== null;
  if (!maySeeAppDocument(session, personId, member)) return { kind: 'not_found' };
  const kept = await ports.records.appDocumentOf(sessionId, attachmentId);
  if (kept === null) return { kind: 'not_found' };
  const { content, ...entry } = kept;
  // The bytes were made from text as the record was sealed (`gatherAppDocumentTexts`), so they are
  // UTF-8 and read back as that text exactly, a leading byte order mark included (t3 keeps one,
  // and the hash covers it).
  return { kind: 'ok', document: { ...entry, text: UTF8.decode(content) } };
}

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
