import { and, eq, isNotNull } from 'drizzle-orm';
import { runnerLeases } from './tables.js';

/*
 * What the runner leases' store and the records' store both read of a lease's row
 * (`runner_lease`): the bounds of its number, and what holding it at a number is. Here so that
 * neither store imports the other, which already imports the first (`copyPointOn`).
 */

/**
 * The most a lease's `number`, an `integer`, holds. A number past it names no lease, and is
 * answered so rather than sent to Postgres, which refuses it as out of range.
 */
export const LEASE_NUMBER_MAX = 2_147_483_647;

/** Whether `value` is a number a lease can have. */
export const isLeaseNumber = (value: number): boolean =>
  Number.isInteger(value) && value >= 0 && value <= LEASE_NUMBER_MAX;

/**
 * The session's lease at `number`, held: a holder's change, and a record's write under a lease,
 * is made only there. Every claim and every offer for takeover moves the number on, so at a held
 * number the holder is fixed.
 */
export const heldAt = (sessionId: string, number: number) =>
  and(
    eq(runnerLeases.sessionId, sessionId),
    eq(runnerLeases.number, number),
    isNotNull(runnerLeases.runnerId),
  );
