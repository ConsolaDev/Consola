import { EMPTY_RECORD_COPY_POINT, isHarness, OFFER_HOLD_SECONDS } from '@consola/runner-protocol';
import type { AgentRun, Harness, RecordCopyPoint, RunnerWork } from '@consola/runner-protocol';
import { and, asc, count, eq, gte, inArray, isNotNull, isNull, lt, lte, or } from 'drizzle-orm';
import type { SQL } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import type { PgColumn } from 'drizzle-orm/pg-core';
import type { RunnerLeaseStore } from '../../application/ports.js';
import { LIVE_STATUSES } from '../../domain/cloudSession.js';
import { waitingOf } from '../../domain/runnerLease.js';
import type { RunnerLease, Waiting } from '../../domain/runnerLease.js';
import type { Database, Transaction } from './database.js';
import { cloudSessions, conversationRecords, poolRunners, runnerLeases } from './tables.js';

type Row = typeof runnerLeases.$inferSelect;
type Changes = Partial<typeof runnerLeases.$inferInsert>;

/**
 * The most a lease's `number`, an `integer`, holds. A number past it names no lease, and is
 * answered so rather than sent to Postgres, which refuses it as out of range.
 */
const NUMBER_MAX = 2_147_483_647;
const isNumber = (value: number): boolean =>
  Number.isInteger(value) && value >= 0 && value <= NUMBER_MAX;
/** A number a lease can move on from by one. */
const movesOn = (value: number): boolean => isNumber(value) && value < NUMBER_MAX;

// The columns are text this adapter wrote itself, from values the domain and the protocol name.
const toLease = (row: Row): RunnerLease => ({
  workspaceId: row.workspaceId,
  sessionId: row.sessionId,
  pool: row.pool,
  harness: row.harness,
  number: row.number,
  runnerId: row.runnerId,
  expiresAt: row.expiresAt,
  renewedAt: row.renewedAt,
  takeover: row.takeover,
  queuedAt: row.queuedAt,
  offeredAt: row.offeredAt,
  stopAsked: row.stopAsked,
  stopToldAt: row.stopToldAt,
  sandboxId: row.sandboxId,
  // Both or neither (`runner_lease_git_pin_check`).
  gitPin:
    row.gitInstallationId === null || row.gitRepositoryId === null
      ? null
      : { installationId: row.gitInstallationId, repositoryId: row.gitRepositoryId },
  gitTokenExpiresAt: row.gitTokenExpiresAt,
  agentRun: row.agentRun === null ? null : (JSON.parse(row.agentRun) as AgentRun),
});

/** The harnesses a runner said it runs, as `noteRunner` wrote them: those the app still knows. */
function harnessesOf(text: string): Harness[] {
  const said: unknown = JSON.parse(text);
  return Array.isArray(said) ? said.filter(isHarness) : [];
}

/** The lease at `number`, held: a holder's change is made only there. */
const heldAt = (sessionId: string, number: number) =>
  and(
    eq(runnerLeases.sessionId, sessionId),
    eq(runnerLeases.number, number),
    isNotNull(runnerLeases.runnerId),
  );

/** Whether `lease` takes one of its workspace's slots (`takesSlot`), with its session joined. */
const takesSlot = (lease: { runnerId: PgColumn; takeover: PgColumn }) =>
  and(
    or(isNotNull(lease.runnerId), eq(lease.takeover, true)),
    inArray(cloudSessions.status, [...LIVE_STATUSES]),
  );

/** Not offered to a poll within `OFFER_HOLD_SECONDS`: `offered_at + hold <= now`. */
const notOfferedWithin = (now: number) =>
  or(isNull(runnerLeases.offeredAt), lte(runnerLeases.offeredAt, now - OFFER_HOLD_SECONDS));

/** Where the session's copy of its record stands, read on `tx`; null once it is sealed. */
async function copyPointOf(tx: Transaction, sessionId: string): Promise<RecordCopyPoint | null> {
  const [row] = await tx
    .select({
      held: conversationRecords.held,
      bytes: conversationRecords.bytes,
      events: conversationRecords.eventsHeld,
      appDocuments: conversationRecords.documentsHeld,
      sealed: conversationRecords.sealed,
    })
    .from(conversationRecords)
    .where(eq(conversationRecords.sessionId, sessionId));
  if (!row) return EMPTY_RECORD_COPY_POINT;
  if (row.sealed) return null;
  return {
    held: row.held,
    bytes: row.bytes,
    events: row.events,
    appDocuments: row.appDocuments,
  };
}

/** The app's runner leases and pool runners, on one Drizzle database. */
export function createRunnerLeaseStore(db: Database): RunnerLeaseStore {
  /**
   * Makes `changes` to the first lease `where` finds, by `order`, in one statement: the lease is
   * chosen `for update skip locked`, so two copies of the app never offer one lease (or tell one
   * stop) at once, and neither waits on a lease the other is marking.
   */
  async function markFirst(
    where: SQL | undefined,
    order: PgColumn,
    changes: Changes,
  ): Promise<{ sessionId: string; number: number } | null> {
    const first = db
      .select({ sessionId: runnerLeases.sessionId })
      .from(runnerLeases)
      .where(where)
      .orderBy(asc(order), asc(runnerLeases.sessionId))
      .limit(1)
      .for('update', { skipLocked: true });
    const [marked] = await db
      .update(runnerLeases)
      .set(changes)
      .where(eq(runnerLeases.sessionId, first))
      .returning({ sessionId: runnerLeases.sessionId, number: runnerLeases.number });
    return marked ?? null;
  }

  async function liveSlots(workspaceId: string, pool: string): Promise<number> {
    const [row] = await db
      .select({ slots: count() })
      .from(runnerLeases)
      .innerJoin(cloudSessions, eq(cloudSessions.id, runnerLeases.sessionId))
      .where(
        and(
          eq(runnerLeases.workspaceId, workspaceId),
          eq(runnerLeases.pool, pool),
          takesSlot(runnerLeases),
        ),
      );
    return row?.slots ?? 0;
  }

  return {
    async queue(start) {
      await db.insert(runnerLeases).values({
        workspaceId: start.workspaceId,
        sessionId: start.sessionId,
        pool: start.pool,
        harness: start.harness,
        queuedAt: start.queuedAt,
        agentRun: start.agentRun === null ? null : JSON.stringify(start.agentRun),
      });
    },

    async noteRunner({ runnerId, pool, harnesses, slots, takeovers, at }) {
      const said = { pool, harnesses: JSON.stringify(harnesses), slots, takeovers, askedAt: at };
      await db
        .insert(poolRunners)
        .values({ runnerId, ...said })
        .onConflictDoUpdate({ target: poolRunners.runnerId, set: said });
    },

    async onlineRunners(pool, since) {
      const rows = await db
        .select({
          runnerId: poolRunners.runnerId,
          harnesses: poolRunners.harnesses,
          takeovers: poolRunners.takeovers,
        })
        .from(poolRunners)
        .where(and(eq(poolRunners.pool, pool), gte(poolRunners.askedAt, since)))
        .orderBy(asc(poolRunners.runnerId));
      return rows.map((row) => ({
        runnerId: row.runnerId,
        harnesses: harnessesOf(row.harnesses),
        takeovers: row.takeovers,
      }));
    },

    async nextWork(query, pool, now, settings): Promise<RunnerWork | null> {
      // A stop of a lease this runner holds that it was not told yet, whatever room it has: once.
      const stop = await markFirst(
        and(
          eq(runnerLeases.runnerId, query.runnerId),
          eq(runnerLeases.stopAsked, true),
          isNull(runnerLeases.stopToldAt),
        ),
        runnerLeases.queuedAt,
        { stopToldAt: now },
      );
      if (stop) return { kind: 'stop', sessionId: stop.sessionId, lease: stop.number };
      if (query.slots <= 0 || query.harnesses.length === 0) return null;
      const runnable = and(
        eq(runnerLeases.pool, pool),
        isNull(runnerLeases.runnerId),
        inArray(runnerLeases.harness, query.harnesses),
        notOfferedWithin(now),
      );

      // A session whose runner went away, longest unrenewed first: its slot is held already.
      if (query.takeovers) {
        const takeover = await markFirst(
          and(runnable, eq(runnerLeases.takeover, true), eq(runnerLeases.stopAsked, false)),
          runnerLeases.renewedAt,
          { offeredAt: now },
        );
        if (takeover) {
          return {
            kind: 'start',
            sessionId: takeover.sessionId,
            lease: takeover.number,
            takeover: true,
          };
        }
      }

      // The oldest start whose workspace has a slot free.
      const slot = alias(runnerLeases, 'slot');
      const slotsTaken = db
        .select({ slots: count() })
        .from(slot)
        .innerJoin(cloudSessions, eq(cloudSessions.id, slot.sessionId))
        .where(
          and(
            eq(slot.workspaceId, runnerLeases.workspaceId),
            eq(slot.pool, runnerLeases.pool),
            takesSlot(slot),
          ),
        );
      const start = await markFirst(
        and(
          runnable,
          eq(runnerLeases.takeover, false),
          lt(slotsTaken, settings.maxSessionsPerWorkspace),
        ),
        runnerLeases.queuedAt,
        { offeredAt: now },
      );
      if (!start) return null;
      return { kind: 'start', sessionId: start.sessionId, lease: start.number, takeover: false };
    },

    async claim(sessionId, runnerId, offered, now, leaseSeconds) {
      return db.transaction(async (tx) => {
        let [lease] = movesOn(offered)
          ? await tx
              .update(runnerLeases)
              .set({
                number: offered + 1,
                runnerId,
                expiresAt: now + leaseSeconds,
                renewedAt: now,
              })
              .where(
                and(
                  eq(runnerLeases.sessionId, sessionId),
                  eq(runnerLeases.number, offered),
                  isNull(runnerLeases.runnerId),
                ),
              )
              .returning()
          : [];
        if (!lease) {
          // A claim made again by the runner that made it (its answer lost on the wire) is
          // answered the lease as it stands; any other is another runner's, or too late.
          const [current] = await tx
            .select()
            .from(runnerLeases)
            .where(eq(runnerLeases.sessionId, sessionId));
          if (!current) return { kind: 'gone' };
          if (current.number !== offered + 1 || current.runnerId !== runnerId) {
            return { kind: 'taken' };
          }
          lease = current;
        }
        return { kind: 'claimed', lease: toLease(lease), copy: await copyPointOf(tx, sessionId) };
      });
    },

    async renew(sessionId, runnerId, number, now, leaseSeconds) {
      if (!isNumber(number)) return null;
      const [lease] = await db
        .update(runnerLeases)
        .set({ expiresAt: now + leaseSeconds, renewedAt: now })
        .where(and(heldAt(sessionId, number), eq(runnerLeases.runnerId, runnerId)))
        .returning();
      return lease ? toLease(lease) : null;
    },

    async heldBy(sessionId, runnerId, number) {
      if (!isNumber(number)) return null;
      const [lease] = await db
        .select()
        .from(runnerLeases)
        .where(and(heldAt(sessionId, number), eq(runnerLeases.runnerId, runnerId)));
      return lease ? toLease(lease) : null;
    },

    async setSandbox(sessionId, number, sandboxId) {
      if (!isNumber(number)) return false;
      const set = await db
        .update(runnerLeases)
        .set({ sandboxId })
        .where(heldAt(sessionId, number))
        .returning({ sessionId: runnerLeases.sessionId });
      return set.length === 1;
    },

    async pinGit(sessionId, number, pin, tokenExpiresAt) {
      if (!isNumber(number)) return false;
      const pinned = await db
        .update(runnerLeases)
        .set({
          gitInstallationId: pin.installationId,
          gitRepositoryId: pin.repositoryId,
          gitTokenExpiresAt: tokenExpiresAt,
        })
        .where(heldAt(sessionId, number))
        .returning({ sessionId: runnerLeases.sessionId });
      return pinned.length === 1;
    },

    async askStop(sessionId) {
      return db.transaction(async (tx) => {
        // Held while it is judged, so a claim cannot make a start held between the two.
        const [lease] = await tx
          .select({ runnerId: runnerLeases.runnerId, takeover: runnerLeases.takeover })
          .from(runnerLeases)
          .where(eq(runnerLeases.sessionId, sessionId))
          .for('update');
        if (!lease) return 'none';
        if (lease.runnerId !== null || lease.takeover) {
          await tx
            .update(runnerLeases)
            .set({ stopAsked: true })
            .where(eq(runnerLeases.sessionId, sessionId));
          return 'asked';
        }
        await tx.delete(runnerLeases).where(eq(runnerLeases.sessionId, sessionId));
        return 'removed';
      });
    },

    async release(sessionId, runnerId, number) {
      if (!isNumber(number)) return false;
      const released = await db
        .delete(runnerLeases)
        .where(and(heldAt(sessionId, number), eq(runnerLeases.runnerId, runnerId)))
        .returning({ sessionId: runnerLeases.sessionId });
      return released.length === 1;
    },

    async offerTakeover(sessionId, number) {
      if (!movesOn(number)) return false;
      // `renewed_at` stays: the sweep measures the takeover window from the last renewal.
      const offered = await db
        .update(runnerLeases)
        .set({
          number: number + 1,
          runnerId: null,
          expiresAt: null,
          takeover: true,
          offeredAt: null,
        })
        .where(heldAt(sessionId, number))
        .returning({ sessionId: runnerLeases.sessionId });
      return offered.length === 1;
    },

    async remove(sessionId, number) {
      if (!isNumber(number)) return false;
      const removed = await db
        .delete(runnerLeases)
        .where(and(eq(runnerLeases.sessionId, sessionId), eq(runnerLeases.number, number)))
        .returning({ sessionId: runnerLeases.sessionId });
      return removed.length === 1;
    },

    async ofPool(pool) {
      const rows = await db
        .select()
        .from(runnerLeases)
        .where(eq(runnerLeases.pool, pool))
        .orderBy(asc(runnerLeases.queuedAt), asc(runnerLeases.sessionId));
      return rows.map(toLease);
    },

    liveSlots,

    async waiting(sessionIds, now, settings) {
      const waiting = new Map<string, Waiting>();
      if (sessionIds.length === 0) return waiting;
      const rows = await db
        .select()
        .from(runnerLeases)
        .where(inArray(runnerLeases.sessionId, [...sessionIds]));
      // Each workspace's slots are counted once, in its own pool.
      const slots = new Map<string, number>();
      for (const row of rows) {
        const key = JSON.stringify([row.workspaceId, row.pool]);
        let taken = slots.get(key);
        if (taken === undefined) {
          taken = await liveSlots(row.workspaceId, row.pool);
          slots.set(key, taken);
        }
        waiting.set(row.sessionId, waitingOf(toLease(row), taken, now, settings));
      }
      return waiting;
    },

    async forgetRunners(askedBefore) {
      const forgotten = await db
        .delete(poolRunners)
        .where(lt(poolRunners.askedAt, askedBefore))
        .returning({ runnerId: poolRunners.runnerId });
      return forgotten.length;
    },
  };
}
