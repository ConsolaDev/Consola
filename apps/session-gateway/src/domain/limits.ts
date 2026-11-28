import { PASS_MAX_LIFETIME_SECONDS } from '@consola/runner-protocol';

/**
 * The gateway's bounds, each with why. Every one keeps a client, or a session's host, from filling
 * the gateway's memory or the API's time.
 */

/**
 * The most of a request's body the gateway relays, in bytes. The host's HTTP calls take bodies
 * of a few hundred bytes (a ticket's request, a follow-up of at most 64 KiB); the socket carries
 * the conversation.
 */
export const REQUEST_BODY_MAX_BYTES = 1024 * 1024;

/**
 * The largest WebSocket frame either side may send, in bytes; past it the socket closes with 1009
 * before the frame is read. t3's RPC splits large messages into frame parts, and a message the
 * person sends (a pasted file, an image) stays far under it.
 */
export const SOCKET_FRAME_MAX_BYTES = 16 * 1024 * 1024;

/**
 * The most a relayed socket may hold unsent toward its slower side, in bytes: past it, that
 * side is not keeping up, and the socket is closed (1013, try again later) rather than kept in
 * memory.
 */
export const SOCKET_BUFFER_MAX_BYTES = 64 * 1024 * 1024;

/** How often the gateway asks the API whether the sockets it holds may stay open. */
export const SOCKET_CHECK_EVERY_MS = 5000;

/**
 * How long a pair (a session and a person) the API refused stays refused, from the refusal: the
 * longest a pass the person already holds may live, and the clock's skew. Until then a pass for
 * them is refused at once, so a person removed cannot reopen what was just closed.
 */
export const REVOKED_FOR_MS = (PASS_MAX_LIFETIME_SECONDS + 60) * 1000;

/** How long a socket ticket the gateway saw issued opens a socket: the host's own lifetime. */
export const TICKET_LIFETIME_MS = 30_000;

/** The most tickets held at once, the oldest dropped first. */
export const TICKETS_MAX = 1024;

/**
 * How long a session's route is taken as it was, before the next new request asks the API again.
 * A sockets' check that refuses a session's pair drops it at once; while the API does not answer,
 * the route the gateway holds keeps being used, so an API deploy never stops a running session.
 */
export const ROUTE_FRESH_MS = 5 * 60_000;

/**
 * How long an id the API does not know as a running session is taken as unknown: a session the
 * browser has a pass for already runs, so a miss is a session that ended, or an id nobody has.
 */
export const UNKNOWN_FOR_MS = 10_000;

/** The most routes, known or unknown, held at once, the oldest dropped first. */
export const ROUTES_MAX = 10_000;

/**
 * Lookups of sessions the gateway holds no route for, which anyone can cause by naming an address:
 * at most this many a second across every session, in bursts of `LOOKUP_BURST`.
 */
export const LOOKUPS_PER_SECOND = 20;
export const LOOKUP_BURST = 40;

/** The most sockets one check asks the API about, as the API takes them. */
export const SOCKET_CHECK_BATCH = 500;
