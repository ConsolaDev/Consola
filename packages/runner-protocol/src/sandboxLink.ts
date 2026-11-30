import { fieldProblem, isId, isRecord, isWholeNumber, read, refused } from './read.js';
import type { ReadResult } from './read.js';

/**
 * A sandbox link (42.49, CON-217): a way into a server something in a cloud session's sandbox runs
 * on a port of its own (a dev server, a preview), which the agent asks for with Consola's
 * `consola_sandbox_link` tool and the conversation shows as a card. The sandbox stays locked: a
 * browser reaches the port only through the session gateway, on an origin of the link's own
 * (`<session id>-<port>` under the gateway's links host name), with the sandbox's credential added
 * there and never handed to the browser. Who may open a link is the cloud app's to say, live: the
 * session's person, or anyone in its workspace once that person shared it, and nobody once the
 * session has ended.
 *
 * This module holds what the host, the runner, the cloud app and the gateway agree on: which ports
 * may be linked, how many, the host's line asking for one (`sandbox-link`, in `hostLine.ts`), the
 * runner's report of one (`SandboxLinkReport`, in `messages.ts`), a link's address, and the grant
 * a person's first visit carries.
 */

/** The most ports one session may have linked: each costs the runner a call to its provider. */
export const SANDBOX_LINKS_PER_SESSION_MAX = 8;

/** A port a link may name: a whole number from 1 to 65535. */
export function isLinkPort(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= 65_535;
}

/**
 * The ports a sandbox provider's own services hold inside a session's sandbox, which no link ever
 * reaches: a link to one would hand its service, and so the whole sandbox, to whoever opens it.
 * Today E2B's in-sandbox daemon (envd, 49983), which runs commands and reads and writes files for
 * its SDK. The host refuses them to the agent in words, since it runs in the sandbox and knows no
 * provider; the runner refuses them too, beside the ports its provider names
 * (`@consola/sandbox`'s `Sandboxes.reservedPorts`, which its tests hold within this list).
 */
export const SANDBOX_PROVIDER_PORTS: readonly number[] = Object.freeze([49_983]);

/** The audience every link's grant names. A pass and an app document's grant name others. */
export const SANDBOX_LINK_GRANT_AUDIENCE = 'consola-sandbox-link';

/** The JWS `typ` header of a link's grant, so no other signed value is taken for one. */
export const SANDBOX_LINK_GRANT_TYPE = 'consola-sandbox-link+jwt';

/**
 * The longest a link's grant may live. It carries a person's first visit to the link, which the
 * gateway answers with a cookie of its own and the same address without the grant: a visit after
 * that asks for another.
 */
export const SANDBOX_LINK_GRANT_MAX_LIFETIME_SECONDS = 60;

/**
 * The query parameter of a link's address that carries its grant. Named so that a server in the
 * sandbox is unlikely to use it: the gateway takes it out before anything reaches the sandbox.
 */
export const SANDBOX_LINK_GRANT_PARAM = 'consola_link_grant';

/** The claims of a link's grant, by their JWT names. Times are whole seconds since the epoch. */
export type SandboxLinkGrantClaims = {
  /** Always `SANDBOX_LINK_GRANT_AUDIENCE`. */
  aud: typeof SANDBOX_LINK_GRANT_AUDIENCE;
  /** The person's global id, whose right to open the link the gateway has the app check again. */
  sub: string;
  /** The running session whose sandbox serves the port. */
  sid: string;
  /** The port the link reaches. */
  port: number;
  iat: number;
  /** At most `SANDBOX_LINK_GRANT_MAX_LIFETIME_SECONDS` after `iat`. */
  exp: number;
};

const CLAIMS = ['aud', 'sub', 'sid', 'port', 'iat', 'exp'] as const;

/** What the app grants, in its own words. */
export type SandboxLinkGrant = {
  personId: string;
  sessionId: string;
  port: number;
  /** Whole seconds since the epoch. */
  issuedAt: number;
  lifetimeSeconds: number;
};

/** The claims to sign for a link's grant. It throws on one `readSandboxLinkGrantClaims` refuses. */
export function sandboxLinkGrantClaims(grant: SandboxLinkGrant): SandboxLinkGrantClaims {
  const claims = {
    aud: SANDBOX_LINK_GRANT_AUDIENCE,
    sub: grant.personId,
    sid: grant.sessionId,
    port: grant.port,
    iat: grant.issuedAt,
    exp: grant.issuedAt + grant.lifetimeSeconds,
  };
  const checked = readSandboxLinkGrantClaims(claims);
  if (!checked.ok) throw new TypeError(`No link grant can be signed for this: ${checked.reason}.`);
  return checked.value;
}

/**
 * Reads the claims of a link's grant whose signature the gateway has checked: the shape, the
 * audience, a port, whole second times, `exp` after `iat`, and a lifetime within
 * `SANDBOX_LINK_GRANT_MAX_LIFETIME_SECONDS`. The time against now, the session and the port are
 * the gateway's to check against the address the grant was sent to.
 */
export function readSandboxLinkGrantClaims(payload: unknown): ReadResult<SandboxLinkGrantClaims> {
  if (!isRecord(payload)) return refused("the grant's claims are not an object");
  const fields = fieldProblem(payload, CLAIMS, 'the grant');
  if (fields !== null) return refused(fields);
  const { aud, sub, sid, port, iat, exp } = payload;
  if (aud !== SANDBOX_LINK_GRANT_AUDIENCE) {
    return refused('the grant is not meant for a sandbox link (`aud`)');
  }
  if (!isId(sub)) return refused("`sub` is not a person's id");
  if (!isId(sid)) return refused("`sid` is not a session's id");
  if (!isLinkPort(port)) return refused('`port` is not a port from 1 to 65535');
  if (!isWholeNumber(iat) || iat < 0) return refused('`iat` is not a time in whole seconds');
  if (!isWholeNumber(exp) || exp < 0) return refused('`exp` is not a time in whole seconds');
  if (exp <= iat) return refused('the grant expires before it was signed');
  if (exp - iat > SANDBOX_LINK_GRANT_MAX_LIFETIME_SECONDS) {
    return refused('the grant lives longer than a grant may');
  }
  return read({ aud, sub, sid, port, iat, exp });
}

/** What stands for a link's label in the gateway's links address (`SANDBOX_LINKS_URL`). */
export const SANDBOX_LINK_PLACEHOLDER = '{link}';

/**
 * A session id that can stand in a host's first label before a dash and a port: lowercase letters,
 * digits and inner dashes, 42 at most, so the label stays a host's (63). Every session the cloud
 * app starts has a UUID, which is one.
 */
const SESSION_ID_LABEL = /^[a-z0-9](?:[a-z0-9-]{0,40}[a-z0-9])?$/;

/** A link's label as a browser sends it: the session's id, a dash, and the port, in decimal. */
const LINK_LABEL = /^([a-z0-9](?:[a-z0-9-]{0,40}[a-z0-9])?)-([1-9][0-9]{0,4})$/;

/**
 * The first label of a link's host: `<session id>-<port>`, or null for a session id that cannot
 * stand in a host's label or a port no link names. Each link is an origin of its own, so its cookies
 * and storage are its own, never another port's or another session's.
 */
export function sandboxLinkLabel(sessionId: string, port: number): string | null {
  if (!SESSION_ID_LABEL.test(sessionId) || !isLinkPort(port)) return null;
  return `${sessionId}-${port}`;
}

/**
 * The session and port a link's label names (`sandboxLinkLabel`'s, split at its last dash), or null
 * for any other label. The port is written with no leading zero, so one link has one label.
 */
export function sandboxLinkOfLabel(label: string): { sessionId: string; port: number } | null {
  const found = LINK_LABEL.exec(label);
  if (found === null) return null;
  const [, sessionId = '', digits = ''] = found;
  const port = Number(digits);
  return isLinkPort(port) ? { sessionId, port } : null;
}

/**
 * Where a person's first visit to a link goes: the link's origin (the gateway's), its root, and the
 * grant. The gateway answers it with its own cookie and the address without the grant.
 */
export function sandboxLinkGrantUrl(origin: string, grant: string): string {
  const url = new URL(`${origin}/`);
  url.searchParams.set(SANDBOX_LINK_GRANT_PARAM, grant);
  return url.href;
}
