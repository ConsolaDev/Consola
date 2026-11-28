import {
  TICKET_LIFETIME_MS,
  TICKET_REQUEST_BURST,
  TICKET_REQUESTERS_MAX,
  TICKET_REQUESTS_PER_SECOND,
  TICKETS_MAX,
  TICKETS_PER_PERSON_MAX,
} from '../domain/limits.js';
import type { Clock } from './ports.js';
import { tokenBucket } from './tokenBucket.js';
import type { TokenBucket } from './tokenBucket.js';

/**
 * Whose a socket ticket is. A socket opens with a ticket alone, never a pass, so the gateway
 * learns who opens it when the ticket is issued: the host answers a pass the gateway checked with
 * a ticket, and the gateway notes the pass's person beside it. A socket whose ticket the gateway
 * never saw issued (one issued before a restart) is closed as the host closes one with no valid
 * ticket (4401), and t3's client asks for another, through the gateway.
 */
export type TicketOwner = {
  readonly sessionId: string;
  readonly personId: string;
  /** The `exp` of the pass the ticket was issued for, in seconds. */
  readonly passExpiresAt: number;
};

type Held = { readonly owner: TicketOwner; readonly until: number };

const principalOf = (owner: Pick<TicketOwner, 'sessionId' | 'personId'>): string =>
  JSON.stringify([owner.sessionId, owner.personId]);

/**
 * The tickets the gateway saw issued: each opens a socket once, for `lifetimeMs` at most (the
 * host's own lifetime). Each person holds at most `perPerson` for a session, their own oldest
 * dropped first, so asking in a loop pushes out only the asker's own tickets, never anyone
 * else's. Past `max` across everyone, the oldest of all is dropped: a last resort, so a crowd of
 * pass holders still cannot fill the gateway's memory. Never logged.
 */
export function ticketBook(
  clock: Clock,
  limits: { lifetimeMs?: number; perPerson?: number; max?: number } = {},
) {
  const lifetimeMs = limits.lifetimeMs ?? TICKET_LIFETIME_MS;
  const perPerson = limits.perPerson ?? TICKETS_PER_PERSON_MAX;
  const max = limits.max ?? TICKETS_MAX;
  /** Every ticket, in the order recorded. */
  const held = new Map<string, Held>();
  /** Each principal's tickets, in the order recorded. */
  const byPrincipal = new Map<string, string[]>();

  const drop = (ticket: string): void => {
    const found = held.get(ticket);
    if (found === undefined) return;
    held.delete(ticket);
    const principal = principalOf(found.owner);
    const theirs = byPrincipal.get(principal)?.filter((each) => each !== ticket) ?? [];
    if (theirs.length === 0) byPrincipal.delete(principal);
    else byPrincipal.set(principal, theirs);
  };

  return {
    record(ticket: string, owner: TicketOwner): void {
      drop(ticket);
      const principal = principalOf(owner);
      const now = clock.nowMs();
      // Their own expired ones go first, then their own oldest, until they hold one fewer.
      const theirs = (byPrincipal.get(principal) ?? []).filter((each) => {
        const found = held.get(each);
        if (found !== undefined && found.until > now) return true;
        held.delete(each);
        return false;
      });
      while (theirs.length >= perPerson) {
        const oldest = theirs.shift();
        if (oldest !== undefined) held.delete(oldest);
      }
      theirs.push(ticket);
      byPrincipal.set(principal, theirs);
      held.set(ticket, { owner, until: now + lifetimeMs });
      while (held.size > max) {
        const oldest = held.keys().next();
        if (oldest.done) break;
        drop(oldest.value);
      }
    },
    /** The ticket's owner, once, while it lasts; null for one never seen, used or expired. */
    take(ticket: string): TicketOwner | null {
      const found = held.get(ticket);
      drop(ticket);
      if (found === undefined || found.until <= clock.nowMs()) return null;
      return found.owner;
    },
    /** How many tickets are held. */
    size(): number {
      return held.size;
    },
  };
}

export type TicketBook = ReturnType<typeof ticketBook>;

/**
 * How often each person (a pass's `sub`) may ask for a socket ticket: `perSecond`, in bursts of
 * `burst`, across every session. At most `max` people are counted at once, the one counted
 * longest ago forgotten first.
 */
export function ticketRequests(
  clock: Clock,
  limits: { perSecond?: number; burst?: number; max?: number } = {},
) {
  const perSecond = limits.perSecond ?? TICKET_REQUESTS_PER_SECOND;
  const burst = limits.burst ?? TICKET_REQUEST_BURST;
  const max = limits.max ?? TICKET_REQUESTERS_MAX;
  const buckets = new Map<string, TokenBucket>();
  return {
    /** Whether `personId` may ask for one more ticket now. */
    allow(personId: string): boolean {
      let bucket = buckets.get(personId);
      if (bucket === undefined) {
        bucket = tokenBucket(clock, perSecond, burst);
        buckets.set(personId, bucket);
        while (buckets.size > max) {
          const oldest = buckets.keys().next();
          if (oldest.done) break;
          buckets.delete(oldest.value);
        }
      }
      return bucket.take();
    },
  };
}
