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

/**
 * The most tickets one person may hold for one session at once, their own oldest dropped first:
 * t3's client asks for one per socket it opens, and opens one at a time. So asking in a loop
 * drops only the asker's own tickets, never anyone else's.
 */
export const TICKETS_PER_PERSON_MAX = 4;

/**
 * The most tickets held at once, across everyone: a last resort past which the oldest of all is
 * dropped, far past what `TICKETS_PER_PERSON_MAX` and `TICKET_REQUESTS_PER_SECOND` let a few
 * people reach.
 */
export const TICKETS_MAX = 16_384;

/**
 * Ticket requests per person (a pass's `sub`), across their sessions: this many a second, in
 * bursts of `TICKET_REQUEST_BURST`; past them, 429. t3's client asks for one per connection it
 * opens, with growing delays between attempts.
 */
export const TICKET_REQUESTS_PER_SECOND = 1;
export const TICKET_REQUEST_BURST = 6;

/** The most people whose ticket requests are counted at once, the oldest forgotten first. */
export const TICKET_REQUESTERS_MAX = 10_000;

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
 * Lookups of sessions the gateway holds no route for, by a request with a pass it verified for
 * the session: at most this many a second across every session, in bursts of `PASS_LOOKUP_BURST`.
 * Nothing without a verified pass spends them.
 */
export const PASS_LOOKUPS_PER_SECOND = 20;
export const PASS_LOOKUP_BURST = 40;

/**
 * Lookups by a request with no pass (the descriptor, which t3's client reads first, with no
 * token), whose address's tag the gateway verified: a budget apart from the passes', so a flood
 * of them never delays a verified request's lookup.
 */
export const ADDRESS_LOOKUPS_PER_SECOND = 10;
export const ADDRESS_LOOKUP_BURST = 20;

/** The most sockets one check asks the API about, as the API takes them. */
export const SOCKET_CHECK_BATCH = 500;

/**
 * App documents asked for per person (a grant's `sub`), across sessions: this many a second, in
 * bursts of `DOCUMENT_REQUEST_BURST`; past them, 429. A conversation drawn from its record asks for
 * one per app it shows, at once, and a grant opens one document.
 */
export const DOCUMENT_REQUESTS_PER_SECOND = 2;
export const DOCUMENT_REQUEST_BURST = 16;

/**
 * The most app documents the gateway reads from the API at once, across everyone: each can be a
 * few megabytes held while it is checked; past it, 503, and the frame is opened again.
 */
export const DOCUMENT_READS_MAX = 16;

/**
 * How many requests each person may make through sandbox links (42.49, CON-217), across them all,
 * a second, in bursts of `LINK_REQUEST_BURST`; past them, 429. A dev server's page loads its
 * scripts, styles and images at once, so the bounds are a page's, not a chat's.
 */
export const LINK_REQUESTS_PER_SECOND = 50;
export const LINK_REQUEST_BURST = 200;

/** The most a request through a link may send, in bytes: a form's upload to a dev server. */
export const LINK_BODY_MAX_BYTES = 8 * 1024 * 1024;

/**
 * How long the API's word on a link for a person is kept: an open link's route for 10 seconds, so
 * a page's many requests ask the API once, and a person removed (or a link narrowed, or a session
 * ended) is shut out within that; a refusal for 5, so a page that retries asks nothing more.
 */
export const LINK_ROUTE_FRESH_MS = 10_000;
export const LINK_REFUSED_FOR_MS = 5000;

/** The most of those answers held at once, the oldest dropped first. */
export const LINK_ROUTES_MAX = 10_000;

/**
 * The most first-visit grants the gateway remembers as used at once: a grant opens its link once,
 * and is remembered until it would have expired anyway (a minute at most). Past this many live
 * ones, a new visit is refused (429) rather than a used grant forgotten early, which would let it
 * be replayed.
 */
export const LINK_USED_GRANTS_MAX = 4096;
