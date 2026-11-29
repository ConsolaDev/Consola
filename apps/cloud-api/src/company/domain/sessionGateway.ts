import { isSeenBy } from './cloudSession.js';
import type { CloudSession } from './cloudSession.js';

/**
 * The session gateway (`apps/session-gateway`): a small service of its own, deployed apart from
 * the app, through which the browser reaches a running session's host. Each session is reached
 * at an address of its own, `SESSION_GATEWAY_URL` with the session's id and its address tag as
 * the first label of its host (`https://<session id>-<tag>.sessions.<domain>`), so the browser
 * never sees the sandbox's. The tag is the app's signature of the id, which the gateway checks
 * offline before anything else, so an address nobody was given costs no one anything: not a
 * lookup, not the API's time.
 * The gateway checks the pass itself, asks the app where the host is and what its sandbox needs
 * (`gatewayRoute`), forwards the bytes, and asks every few seconds whether the sockets it holds
 * may stay open (`maySocketStay`). These are the rules the app keeps about it.
 */

/** What stands for a session's id in the gateway's address (`SESSION_GATEWAY_URL`). */
export const SESSION_PLACEHOLDER = '{session}';

/**
 * A session's address tag, as the gateway checks it: the first 80 bits, in lowercase hex, of the
 * HMAC-SHA256 of the session's id under a key both derive from `GATEWAY_SECRET` (HKDF-SHA256, no
 * salt, `GATEWAY_ADDRESS_INFO`, 32 bytes). Only the app and the gateway can make one.
 */
export const ADDRESS_TAG_LENGTH = 20;
export const GATEWAY_ADDRESS_INFO = 'consola session gateway address v1';
const ADDRESS_TAG = /^[0-9a-f]{20}$/;

/**
 * A session id that can stand in a host's first label with its tag, as the browser sends it:
 * lowercase letters, digits and inner dashes, 42 at most, so the label (the id, a dash and the
 * tag) is 63 at most. Every session the app starts has a UUID, which is one; an id that is not one
 * (a browser lowercases a host) has no gateway address.
 */
const SESSION_LABEL = /^[a-z0-9](?:[a-z0-9-]{0,40}[a-z0-9])?$/;

/**
 * The address the browser reaches `sessionId`'s host at through the gateway: `template` with the
 * id and its tag in place of `SESSION_PLACEHOLDER`. Null for an id that cannot be a host's label.
 */
export function gatewayAddressOf(template: string, sessionId: string, tag: string): string | null {
  if (!SESSION_LABEL.test(sessionId) || !ADDRESS_TAG.test(tag)) return null;
  return template.replace(SESSION_PLACEHOLDER, `${sessionId}-${tag}`);
}

/**
 * Where an address the app hands a browser leads (a pass's `via`): `gateway`, the session's
 * gateway address, which the gateway checks every request's pass against; `host`, the address its
 * runner reported, when the deployment has no gateway. The browser takes the address as it is
 * told, so a page that hears `gateway` refuses an address that does not name the session.
 */
export const HOST_VIAS = ['gateway', 'host'] as const;
export type HostVia = (typeof HOST_VIAS)[number];

/**
 * The most sockets one check may ask about: a gateway asks about every socket it holds in one
 * call, every few seconds, and holds more in more calls.
 */
export const GATEWAY_SOCKET_CHECKS_MAX = 500;

/** A socket the gateway holds open: the session it reaches, for the person whose pass opened it. */
export type SocketCheck = { sessionId: string; personId: string };

/** The longest id a check names: ids are UUIDs, and the protocol's ids are short. */
const ID_MAX = 256;

const isId = (value: unknown): value is string =>
  typeof value === 'string' && value !== '' && value.length <= ID_MAX;

/**
 * A check's body: exactly `{ sockets }`, a list of at most `GATEWAY_SOCKET_CHECKS_MAX` sockets,
 * each exactly `{ sessionId, personId }`, two ids. Never throws.
 */
export function readSocketChecks(
  body: unknown,
): { ok: true; value: SocketCheck[] } | { ok: false } {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) return { ok: false };
  const record = body as Record<string, unknown>;
  const keys = Object.keys(record);
  if (keys.length !== 1 || keys[0] !== 'sockets') return { ok: false };
  const { sockets } = record;
  if (!Array.isArray(sockets) || sockets.length > GATEWAY_SOCKET_CHECKS_MAX) return { ok: false };
  const checks: SocketCheck[] = [];
  for (const socket of sockets as unknown[]) {
    if (typeof socket !== 'object' || socket === null || Array.isArray(socket)) {
      return { ok: false };
    }
    const fields = socket as Record<string, unknown>;
    const names = Object.keys(fields);
    if (names.length !== 2 || !names.includes('sessionId') || !names.includes('personId')) {
      return { ok: false };
    }
    const { sessionId, personId } = fields;
    if (!isId(sessionId) || !isId(personId)) return { ok: false };
    checks.push({ sessionId, personId });
  }
  return { ok: true, value: checks };
}

/**
 * Whether a socket may stay open: its session still runs, its person still sees it (their own, or
 * one of the workspace's agent runs, `isSeenBy`) and is still a member of its workspace. Anything
 * else is closed: the session ended, or the person was removed or can no longer see it.
 */
export function maySocketStay(
  session: CloudSession | null,
  check: SocketCheck,
  isMember: boolean,
): boolean {
  if (session === null || session.status !== 'running' || !isMember) return false;
  return isSeenBy(session, { workspaceId: session.workspaceId, personId: check.personId });
}

/**
 * Whether the gateway may serve `personId` a saved app document of `session`'s record (42.45,
 * CON-213): the person still sees the session (their own, or one of the workspace's agent runs,
 * `isSeenBy`) and is still a member of its workspace, as a socket's check reads them, live. The
 * session need not run: its documents are kept once its record is sealed, after it ended.
 */
export function maySeeAppDocument(
  session: CloudSession | null,
  personId: string,
  isMember: boolean,
): boolean {
  if (session === null || !isMember) return false;
  return isSeenBy(session, { workspaceId: session.workspaceId, personId });
}
