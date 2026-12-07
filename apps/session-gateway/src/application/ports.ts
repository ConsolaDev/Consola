// What the gateway's use cases need from the world outside, each implemented by an adapter.

import type { ConversationRecordAppDocument, HostHeaders } from '@consola/runner-protocol';
import type { AppDocumentGrantClaims } from '../domain/appDocuments.js';
import type { PassClaims } from '../domain/pass.js';
import type { LinkCookieClaims, SandboxLinkGrantClaims } from '../domain/sandboxLinks.js';

/** Where a running session's host is, and what its sandbox needs on every request. */
export type HostRoute = { readonly hostUrl: string; readonly headers: HostHeaders };

/**
 * The API's answer for a session's route: where its host is; `unknown`, no running session has
 * that id; or `unavailable`, the API did not answer (a deploy, say), so nothing is known.
 */
export type RouteAnswer =
  | { readonly kind: 'route'; readonly route: HostRoute }
  | { readonly kind: 'unknown' }
  | { readonly kind: 'unavailable' };

/**
 * An MCP app document an ended session's record keeps beside it (42.46, CON-214), as the API
 * answered it and the gateway checked it against its entry: the entry (with the policy the tool
 * declared, which the document is served with) and the document's HTML, untrusted, which only an
 * origin of its own may serve (42.45, CON-213).
 */
export type SavedAppDocument = {
  readonly entry: ConversationRecordAppDocument;
  readonly html: string;
};

/**
 * The API's answer for a saved app document: the document, checked; `unknown`, the session's
 * record keeps none under that id; `unavailable`, the API did not answer; or `refused`, it answered
 * with what is not the document its entry names (`reason` says why), which is never served.
 */
export type AppDocumentAnswer =
  | { readonly kind: 'document'; readonly document: SavedAppDocument }
  | { readonly kind: 'unknown' }
  | { readonly kind: 'unavailable' }
  | { readonly kind: 'refused'; readonly reason: string };

/** The saved app documents of ended sessions, from the API, with the gateway's own secret. */
export interface AppDocuments {
  /**
   * The document `attachmentId` names in `sessionId`'s record, for `personId` (a grant's `sub`):
   * `unknown` too while that person no longer sees the session, which the API reads live. Never
   * throws.
   */
  appDocument(
    sessionId: string,
    attachmentId: string,
    personId: string,
  ): Promise<AppDocumentAnswer>;
}

/**
 * Checks an app document's grant's signature with the API's public key, offline, and reads it
 * (`readGrant`): its claims, or null for anything the API did not sign as a grant, a pass
 * included. Never throws.
 */
export interface GrantVerifier {
  verify(token: string): Promise<AppDocumentGrantClaims | null>;
}

/** Where a sandbox link's port is, and what its sandbox needs on every request (42.49, CON-217). */
export type LinkRoute = { readonly url: string; readonly headers: HostHeaders };

/**
 * The API's answer for a link, for one person: where it is; `refused`, no running session has
 * that link or the person may not open it (the API says which to nobody); or `unavailable`, the
 * API did not answer.
 */
export type LinkAnswer =
  | { readonly kind: 'link'; readonly route: LinkRoute }
  | { readonly kind: 'refused' }
  | { readonly kind: 'unavailable' };

/** Sandbox links, from the API, with the gateway's own secret. */
export interface SandboxLinks {
  /**
   * Where `port` of `sessionId`'s sandbox is, for `personId`, read live: only while the session
   * runs and the person may open the link. Never throws.
   */
  route(sessionId: string, port: number, personId: string): Promise<LinkAnswer>;
}

/**
 * Checks a link's grant's signature with the API's public key, offline, and reads it
 * (`readLinkGrant`): its claims, or null for anything the API did not sign as a link's grant.
 * Never throws.
 */
export interface LinkGrantVerifier {
  verify(token: string): Promise<SandboxLinkGrantClaims | null>;
}

/**
 * The gateway's own cookie on a link's origin: made for claims, and read back only when the
 * gateway made it (its MAC checked in constant time). Never throws.
 */
export interface LinkCookies {
  make(claims: LinkCookieClaims): Promise<string>;
  read(value: string): Promise<LinkCookieClaims | null>;
}

/** A socket the gateway holds: the session it reaches, for the person whose pass opened it. */
export type SocketCheck = { readonly sessionId: string; readonly personId: string };

/** Whether that socket may stay open. */
export type SocketVerdict = SocketCheck & { readonly keep: boolean };

/** The API, asked with the gateway's own secret (`GATEWAY_SECRET`). */
export interface SessionApi {
  /** Where `sessionId`'s host is. Never throws: a failure is `unavailable`. */
  route(sessionId: string): Promise<RouteAnswer>;
  /** Whether each socket may stay open, in the order asked. Rejects when the API does not answer. */
  checkSockets(checks: readonly SocketCheck[]): Promise<readonly SocketVerdict[]>;
}

/**
 * Checks a pass's signature with the API's public key, offline, and reads it (`readPass`): its
 * claims, or null for anything the API did not sign as a pass. Never throws.
 */
export interface PassVerifier {
  verify(token: string): Promise<PassClaims | null>;
}

/**
 * Sends a request to a session's host and gives its answer as it arrives (a redirect is an
 * answer, never followed). Rejects when the host cannot be reached, or does not start answering in
 * time.
 */
export interface Upstream {
  send(request: Request): Promise<Response>;
}

/**
 * Checks a session address's tag (`<id>-<tag>`): the API's signature of the session's id, offline.
 * An address nobody was given fails it, and costs nothing more. Never throws.
 */
export interface AddressTags {
  verify(sessionId: string, tag: string): Promise<boolean>;
}

export interface Clock {
  /** The time now, in milliseconds since the epoch. */
  nowMs(): number;
}

/**
 * Runs something later, for what the core watches over time: a sandbox link's answer still being
 * relayed, which is ended once its person may no longer open the link (42.49, CON-217). The
 * composition's runs on the runtime's timers; a test's runs when the test says.
 */
export interface Timers {
  /** Runs `run` once, `ms` from now; the answer cancels it. */
  after(ms: number, run: () => void): () => void;
}

/** What a line says beside its message: ids, kinds and counts, and a failure's cause as `err`. */
export type LogFields = Readonly<Record<string, unknown>>;

/**
 * Where the gateway says what happened. A line names ids and kinds, and a failure's cause as
 * `err`; never a pass, a ticket, a grant, a cookie, a sandbox's headers, a URL or the gateway's
 * secret. The composition's logger scrubs what a cause quotes.
 */
export type Log = {
  debug(message: string, fields?: LogFields): void;
  info(message: string, fields?: LogFields): void;
  warn(message: string, fields?: LogFields): void;
  error(message: string, fields?: LogFields): void;
  child(fields: LogFields): Log;
};
