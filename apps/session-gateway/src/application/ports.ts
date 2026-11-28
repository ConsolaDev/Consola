// What the gateway's use cases need from the world outside, each implemented by an adapter.

import type { HostHeaders } from '@consola/runner-protocol';
import type { PassClaims } from '../domain/pass.js';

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
 * Where the gateway says what it did: ids, statuses and reasons, never a pass, a ticket, a
 * sandbox's headers or the gateway's secret.
 */
export type Log = (line: string) => void;
