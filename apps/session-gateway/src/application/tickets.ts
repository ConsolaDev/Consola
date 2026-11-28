import { TICKET_LIFETIME_MS, TICKETS_MAX } from '../domain/limits.js';
import type { Clock } from './ports.js';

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

/**
 * The tickets the gateway saw issued: each opens a socket once, for `lifetimeMs` at most (the
 * host's own lifetime). At most `max` are held, the oldest dropped first, so a client holding a
 * pass cannot fill the gateway's memory with tickets it never uses. Never logged.
 */
export function ticketBook(clock: Clock, limits: { lifetimeMs?: number; max?: number } = {}) {
  const lifetimeMs = limits.lifetimeMs ?? TICKET_LIFETIME_MS;
  const max = limits.max ?? TICKETS_MAX;
  const held = new Map<string, { readonly owner: TicketOwner; readonly until: number }>();
  return {
    record(ticket: string, owner: TicketOwner): void {
      held.delete(ticket);
      held.set(ticket, { owner, until: clock.nowMs() + lifetimeMs });
      while (held.size > max) {
        const oldest = held.keys().next();
        if (oldest.done) break;
        held.delete(oldest.value);
      }
    },
    /** The ticket's owner, once, while it lasts; null for one never seen, used or expired. */
    take(ticket: string): TicketOwner | null {
      const found = held.get(ticket);
      held.delete(ticket);
      if (found === undefined || found.until <= clock.nowMs()) return null;
      return found.owner;
    },
  };
}

export type TicketBook = ReturnType<typeof ticketBook>;
