/**
 * The runner's leases on the shared pool's sessions, as pure decisions: when to renew one, how
 * long to wait before a call that failed is made again, and the book of what it holds. Handed the
 * time, never reading it. The design is "Cloud · Design: Shared runner pools",
 * https://linear.app/consola/document/cloud-design-shared-runner-pools-fb3d4614cc38.
 */
import type { LeaseCall } from '@consola/runner-protocol';

/**
 * When to renew a lease (`leaseExpiresAt`, whole seconds since the epoch, as the protocol says
 * times) at `nowMs`: once a third of what is left of it has passed (30 s of 90), so two more
 * renewals can fail before it runs out. Never below 0: a lease at or past its expiry is renewed at
 * once.
 */
export function renewAfterMs(leaseExpiresAt: number, nowMs: number): number {
  return Math.max(0, Math.round((leaseExpiresAt * 1000 - nowMs) / 3));
}

/** The first wait before a call the cell did not answer is made again. */
export const CELL_RETRY_FIRST_MS = 1000;
/** The longest wait before a call the cell did not answer is made again. */
export const CELL_RETRY_MAX_MS = 30_000;

/**
 * How long to wait after the `failures`th call in a row the cell did not answer (a long poll, an
 * update, a release): `firstMs` after the first, doubling after each, up to `maxMs`, and jittered
 * between half of that and the whole of it (`random`, from 0 to 1), so runners the cell dropped at
 * once do not call it again at once.
 */
export function retryDelayMs(
  failures: number,
  random: number,
  firstMs: number = CELL_RETRY_FIRST_MS,
  maxMs: number = CELL_RETRY_MAX_MS,
): number {
  const doublings = Math.min(Math.max(failures, 1) - 1, 30);
  const step = Math.min(maxMs, firstMs * 2 ** doublings);
  return Math.round(step * (0.5 + 0.5 * random));
}

/**
 * Where a held session's end stands: not said yet (`none`), said and not yet taken (`said`),
 * taken by the cell (`applied`), or the lease lost (`lost`: another runner took the session over,
 * or the lease was let go), after which nothing more is sent about the session.
 */
export type EndState = 'none' | 'said' | 'applied' | 'lost';

/** A lease the runner holds, as the book lists it. */
export type Held = {
  sessionId: string;
  lease: number;
  /** When it runs out, in whole seconds since the epoch, as its claim or last renewal said. */
  leaseExpiresAt: number;
  /** Whether its session names a repository (and so holds a git token). */
  repository: boolean;
};

type Entry = {
  readonly lease: number;
  leaseExpiresAt: number;
  readonly repository: boolean;
  end: EndState;
};

/**
 * The leases the runner holds, by session: each one's number, when it runs out, whether its
 * session has a repository, and where its end stands. Every call the runner makes about a session
 * carries `leaseOf`'s answer, so once a lease is lost (`lose`, by whichever call heard it, for the
 * lease that call carried) no call names the session again. An entry stays until its keeper
 * releases or abandons it (`drop`).
 */
export class LeaseBook {
  readonly runnerId: string;
  private readonly entries = new Map<string, Entry>();

  constructor(runnerId: string) {
    this.runnerId = runnerId;
  }

  /** Holds the lease a claim answered for `sessionId`. */
  hold(
    sessionId: string,
    held: { lease: number; leaseExpiresAt: number; repository: boolean },
  ): void {
    this.entries.set(sessionId, { ...held, end: 'none' });
  }

  /** A renewal's answer: the lease now runs out at `leaseExpiresAt`. Nothing for a lost lease. */
  renewed(sessionId: string, leaseExpiresAt: number): void {
    const entry = this.entries.get(sessionId);
    if (entry !== undefined && entry.end !== 'lost') entry.leaseExpiresAt = leaseExpiresAt;
  }

  /** The session's end is on its way to the cell. */
  endSaid(sessionId: string): void {
    const entry = this.entries.get(sessionId);
    if (entry !== undefined && entry.end === 'none') entry.end = 'said';
  }

  /** The cell took the session's end. */
  endApplied(sessionId: string): void {
    const entry = this.entries.get(sessionId);
    if (entry !== undefined && entry.end !== 'lost') entry.end = 'applied';
  }

  /**
   * The cell answered `lost` to a call about the session made with lease `lease`: that lease is no
   * longer this runner's. Keyed by the number, since a runner that lost a session can claim it
   * again as a takeover: a late `lost` for the lease it held before leaves the one it holds now.
   */
  lose(sessionId: string, lease: number): void {
    const entry = this.entries.get(sessionId);
    if (entry !== undefined && entry.lease === lease) entry.end = 'lost';
  }

  /** Forgets the session: released, or abandoned once lost. */
  drop(sessionId: string): void {
    this.entries.delete(sessionId);
  }

  /** What a call about the session carries: null when the lease is not held, or lost. */
  leaseOf(sessionId: string): LeaseCall | null {
    const entry = this.entries.get(sessionId);
    if (entry === undefined || entry.end === 'lost') return null;
    return { runnerId: this.runnerId, lease: entry.lease };
  }

  /** Where the session's end stands, or null when the book does not hold it. */
  endStateOf(sessionId: string): EndState | null {
    return this.entries.get(sessionId)?.end ?? null;
  }

  /** When the session's lease runs out (whole seconds), or null when the book does not hold it. */
  expiryOf(sessionId: string): number | null {
    return this.entries.get(sessionId)?.leaseExpiresAt ?? null;
  }

  /** Every lease held and not lost. */
  held(): readonly Held[] {
    const rows: Held[] = [];
    for (const [sessionId, entry] of this.entries) {
      if (entry.end === 'lost') continue;
      rows.push({
        sessionId,
        lease: entry.lease,
        leaseExpiresAt: entry.leaseExpiresAt,
        repository: entry.repository,
      });
    }
    return rows;
  }

  /**
   * How many held sessions take a slot: those whose end the cell has not taken. A session that
   * ended and whose record is still copied out takes none, as the cell counts it.
   */
  busy(): number {
    let busy = 0;
    for (const entry of this.entries.values()) {
      if (entry.end === 'none' || entry.end === 'said') busy += 1;
    }
    return busy;
  }

  /** How many sessions the book holds, a lost one not yet abandoned included. */
  size(): number {
    return this.entries.size;
  }
}
