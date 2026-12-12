import { isHarness, OFFER_HOLD_SECONDS } from '@consola/runner-protocol';
import type { AgentRun, Harness, RunnerWork } from '@consola/runner-protocol';
import {
  and,
  asc,
  count,
  eq,
  gt,
  gte,
  inArray,
  isNotNull,
  isNull,
  lt,
  lte,
  notExists,
  or,
  sql,
} from 'drizzle-orm';
import type { SQL } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import type { PgColumn } from 'drizzle-orm/pg-core';
import type { ClaimResult, KeptGitToken, RunnerLeaseStore } from '../../application/ports.js';
import { LIVE_STATUSES } from '../../domain/cloudSession.js';
import { waitingOf } from '../../domain/runnerLease.js';
import type { RunnerLease, Waiting } from '../../domain/runnerLease.js';
import { toSession } from './cloudSessions.js';
import { copyPointOn } from './conversationRecords.js';
import type { Database, Transaction } from './database.js';
import { heldAt, isLeaseNumber, LEASE_NUMBER_MAX } from './leaseRows.js';
import { cloudSessions, poolRunners, runnerLeases } from './tables.js';

type Changes = Partial<typeof runnerLeases.$inferInsert>;

/**
 * Every column of a lease but `agent_run`, which only a claim reads: an agent run holds the
 * factory's files, which a renewal, an update, a batch or the sweep would otherwise read and parse.
 */
const leaseColumns = {
  workspaceId: runnerLeases.workspaceId,
  sessionId: runnerLeases.sessionId,
  pool: runnerLeases.pool,
  harness: runnerLeases.harness,
  number: runnerLeases.number,
  runnerId: runnerLeases.runnerId,
  expiresAt: runnerLeases.expiresAt,
  renewedAt: runnerLeases.renewedAt,
  takeover: runnerLeases.takeover,
  queuedAt: runnerLeases.queuedAt,
  offeredAt: runnerLeases.offeredAt,
  stopAsked: runnerLeases.stopAsked,
  stopToldAt: runnerLeases.stopToldAt,
  sandboxId: runnerLeases.sandboxId,
  gitInstallationId: runnerLeases.gitInstallationId,
  gitRepositoryId: runnerLeases.gitRepositoryId,
  gitTokenExpiresAt: runnerLeases.gitTokenExpiresAt,
};

/** A claim's columns: the lease's, the agent run its start was queued with, and its kept tokens. */
const claimColumns = {
  ...leaseColumns,
  agentRun: runnerLeases.agentRun,
  gitTokenSealed: runnerLeases.gitTokenSealed,
  gitTokenNumber: runnerLeases.gitTokenNumber,
  relayTokenSealed: runnerLeases.relayTokenSealed,
};

type Row = Omit<
  typeof runnerLeases.$inferSelect,
  'agentRun' | 'gitTokenSealed' | 'gitTokenNumber' | 'relayTokenSealed'
>;

/** The git token a claimed lease keeps, sealed: both columns or neither (`runner_lease_git_token_check`). */
const keptTokenOf = (
  row: Pick<
    typeof runnerLeases.$inferSelect,
    'gitTokenSealed' | 'gitTokenNumber' | 'gitTokenExpiresAt'
  >,
): KeptGitToken | null =>
  row.gitTokenSealed === null || row.gitTokenNumber === null || row.gitTokenExpiresAt === null
    ? null
    : { sealed: row.gitTokenSealed, number: row.gitTokenNumber, expiresAt: row.gitTokenExpiresAt };

const TAKEN: ClaimResult = { kind: 'taken' };
const GONE: ClaimResult = { kind: 'gone' };

/** A number a lease can move on from by one. */
const movesOn = (value: number): boolean => isLeaseNumber(value) && value < LEASE_NUMBER_MAX;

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
});

/** The agent run a start was queued with, as `queue` wrote it, or null for a person's session. */
const agentRunOf = (text: string | null): AgentRun | null =>
  text === null ? null : (JSON.parse(text) as AgentRun);

/** The harnesses a runner said it runs, as `noteRunner` wrote them: those the app still knows. */
function harnessesOf(text: string): Harness[] {
  const said: unknown = JSON.parse(text);
  return Array.isArray(said) ? said.filter(isHarness) : [];
}

/**
 * Whether the lease runs out at `expiresAt`, as the sweep read it (`is not distinct from`: none
 * for an unheld lease). A renewal moves it, so a sweep acting on a stale read changes nothing.
 */
const expiresAtIs = (expiresAt: number | null) =>
  expiresAt === null ? isNull(runnerLeases.expiresAt) : eq(runnerLeases.expiresAt, expiresAt);

/** Whether `lease` takes one of its workspace's slots (`takesSlot`), with its session joined. */
const takesSlot = (lease: { runnerId: PgColumn; takeover: PgColumn }) =>
  and(
    or(isNotNull(lease.runnerId), eq(lease.takeover, true)),
    inArray(cloudSessions.status, [...LIVE_STATUSES]),
  );

/**
 * Whether `lease` is a start offered to a poll within `OFFER_HOLD_SECONDS` (`offered_at + hold >
 * now`), which the start's offer counts as taking a slot, so polls one after another never offer
 * a workspace's starts past its cap while the first offer waits for its claim.
 */
const offeredWithin = (
  lease: { runnerId: PgColumn; takeover: PgColumn; offeredAt: PgColumn },
  now: number,
) =>
  and(
    isNull(lease.runnerId),
    eq(lease.takeover, false),
    gt(lease.offeredAt, now - OFFER_HOLD_SECONDS),
  );

/** Not offered to a poll within `OFFER_HOLD_SECONDS`: `offered_at + hold <= now`. */
const notOfferedWithin = (now: number) =>
  or(isNull(runnerLeases.offeredAt), lte(runnerLeases.offeredAt, now - OFFER_HOLD_SECONDS));

/**
 * The advisory-lock class of a workspace's slots in a pool (the two-key form, so a key space of
 * its own), keyed by the hash of the workspace and the pool. Every claim of a start takes it
 * before it counts the slots taken, so two claims never both take a workspace's last slot.
 * The classes in use in the app: 1 and 2, an invite email's sender and workspace (accounts'
 * `invitationStore.ts`); 3, this. A new one takes the next.
 */
const WORKSPACE_SLOTS_LOCK = 3;

/** Takes the workspace's slots lock in the pool on `tx`, held until the transaction ends. */
async function lockWorkspaceSlots(tx: Transaction, workspaceId: string, pool: string) {
  const key = JSON.stringify([workspaceId, pool]);
  await tx.execute(
    sql`select pg_advisory_xact_lock(${sql.raw(String(WORKSPACE_SLOTS_LOCK))}, hashtext(${key}))`,
  );
}

/** How many of the workspace's leases in the pool take a slot (`takesSlot`), read on `on`. */
async function liveSlotsOn(on: Database, workspaceId: string, pool: string): Promise<number> {
  const [row] = await on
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

  const liveSlots = (workspaceId: string, pool: string): Promise<number> =>
    liveSlotsOn(db, workspaceId, pool);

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

      // The oldest start whose workspace has a slot free: neither taken nor held for a claim by
      // another start's offer. The claim checks the cap again, under the workspace's lock.
      const slot = alias(runnerLeases, 'slot');
      const slotsTaken = db
        .select({ slots: count() })
        .from(slot)
        .innerJoin(cloudSessions, eq(cloudSessions.id, slot.sessionId))
        .where(
          and(
            eq(slot.workspaceId, runnerLeases.workspaceId),
            eq(slot.pool, runnerLeases.pool),
            or(
              takesSlot(slot),
              and(offeredWithin(slot, now), inArray(cloudSessions.status, [...LIVE_STATUSES])),
            ),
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

    async claim(sessionId, runnerId, offered, now, settings) {
      return db.transaction(async (tx) => {
        const claimed = (
          lease: Row &
            Pick<
              typeof runnerLeases.$inferSelect,
              'agentRun' | 'gitTokenSealed' | 'gitTokenNumber' | 'relayTokenSealed'
            >,
        ) =>
          copyPointOn(tx, sessionId).then((copy) => ({
            kind: 'claimed' as const,
            lease: toLease(lease),
            copy,
            agentRun: agentRunOf(lease.agentRun),
            gitToken: keptTokenOf(lease),
            relayTokenSealed: lease.relayTokenSealed,
          }));
        // A claim made again by the runner that made it (its answer lost on the wire) is answered
        // the lease as it stands; any other at a number the lease left is another runner's, or
        // too late.
        const judged = async (): Promise<ClaimResult> => {
          const [current] = await tx
            .select(claimColumns)
            .from(runnerLeases)
            .where(eq(runnerLeases.sessionId, sessionId));
          if (!current) return GONE;
          if (current.number === offered + 1 && current.runnerId === runnerId) {
            return claimed(current);
          }
          return TAKEN;
        };

        const [waiting] = await tx
          .select({
            workspaceId: runnerLeases.workspaceId,
            pool: runnerLeases.pool,
            number: runnerLeases.number,
            runnerId: runnerLeases.runnerId,
            takeover: runnerLeases.takeover,
          })
          .from(runnerLeases)
          .where(eq(runnerLeases.sessionId, sessionId));
        if (!waiting) return GONE;
        if (!movesOn(offered) || waiting.number !== offered || waiting.runnerId !== null) {
          return judged();
        }
        // A start takes a slot: under its workspace's lock, so no other claim takes the last one
        // meanwhile, and only while one is free, else it keeps its place in line. A takeover's
        // session holds its slot already.
        if (!waiting.takeover) {
          await lockWorkspaceSlots(tx, waiting.workspaceId, waiting.pool);
          const taken = await liveSlotsOn(tx, waiting.workspaceId, waiting.pool);
          // At the cap, judged on the lease as it now stands, never answered `taken` outright: on
          // Postgres a claim made again can read the lease unheld before its own first claim
          // commits, wait on the lock that claim holds, and count that claim's slot here. It is
          // the same runner's at `offered + 1`, and gets the same lease. (PGlite runs one
          // transaction at a time, so its test lays the two claims over each other by hand.)
          if (taken >= settings.maxSessionsPerWorkspace) return judged();
        }
        // The number moves on with every claim and every offer for takeover, so the compare-and-set
        // on it alone also holds what was judged above (workspace, pool and `takeover`). A start's
        // claim counts as its first renewal (the claim's half-term rule for its credentials reads
        // it); a takeover's keeps the old holder's last one, so a takeover claimed and never renewed
        // (its credentials never came, say) never starts the takeover window over.
        const holding: Partial<typeof runnerLeases.$inferInsert> = {
          number: offered + 1,
          runnerId,
          expiresAt: now + settings.leaseSeconds,
        };
        if (!waiting.takeover) holding.renewedAt = now;
        const [lease] = await tx
          .update(runnerLeases)
          .set(holding)
          .where(
            and(
              eq(runnerLeases.sessionId, sessionId),
              eq(runnerLeases.number, offered),
              isNull(runnerLeases.runnerId),
            ),
          )
          .returning(claimColumns);
        return lease ? claimed(lease) : judged();
      });
    },

    async renew(sessionId, runnerId, number, now, leaseSeconds) {
      if (!isLeaseNumber(number)) return null;
      const [lease] = await db
        .update(runnerLeases)
        .set({ expiresAt: now + leaseSeconds, renewedAt: now })
        .where(and(heldAt(sessionId, number), eq(runnerLeases.runnerId, runnerId)))
        .returning(leaseColumns);
      return lease ? toLease(lease) : null;
    },

    async heldBy(sessionId, runnerId, number) {
      if (!isLeaseNumber(number)) return null;
      const [lease] = await db
        .select(leaseColumns)
        .from(runnerLeases)
        .where(and(heldAt(sessionId, number), eq(runnerLeases.runnerId, runnerId)));
      return lease ? toLease(lease) : null;
    },

    async setSandbox(sessionId, number, sandboxId) {
      if (!isLeaseNumber(number)) return false;
      const set = await db
        .update(runnerLeases)
        .set({ sandboxId })
        .where(heldAt(sessionId, number))
        .returning({ sessionId: runnerLeases.sessionId });
      return set.length === 1;
    },

    async pinGit(sessionId, number, pin, token) {
      if (!isLeaseNumber(number)) return false;
      const pinned = await db
        .update(runnerLeases)
        .set({
          gitInstallationId: pin.installationId,
          gitRepositoryId: pin.repositoryId,
          gitTokenExpiresAt: token.expiresAt,
          // The token handed out now replaces the one kept before, or leaves none kept.
          gitTokenSealed: token.sealed,
          gitTokenNumber: token.sealed === null ? null : number,
        })
        .where(heldAt(sessionId, number))
        .returning({ sessionId: runnerLeases.sessionId });
      return pinned.length === 1;
    },

    async keepRelayToken(sessionId, number, sealed, gitPin) {
      if (!isLeaseNumber(number)) return false;
      const changes: Changes = { relayTokenSealed: sealed };
      if (gitPin !== undefined && gitPin !== null) {
        changes.gitInstallationId = gitPin.installationId;
        changes.gitRepositoryId = gitPin.repositoryId;
      }
      const kept = await db
        .update(runnerLeases)
        .set(changes)
        .where(heldAt(sessionId, number))
        .returning({ sessionId: runnerLeases.sessionId });
      return kept.length === 1;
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
      if (!isLeaseNumber(number)) return false;
      const released = await db
        .delete(runnerLeases)
        .where(and(heldAt(sessionId, number), eq(runnerLeases.runnerId, runnerId)))
        .returning({ sessionId: runnerLeases.sessionId });
      return released.length === 1;
    },

    async offerTakeover(sessionId, number, expiresAt) {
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
        .where(and(heldAt(sessionId, number), expiresAtIs(expiresAt)))
        .returning({ sessionId: runnerLeases.sessionId });
      return offered.length === 1;
    },

    async remove(sessionId, number, expiresAt) {
      if (!isLeaseNumber(number)) return false;
      const removed = await db
        .delete(runnerLeases)
        .where(
          and(
            eq(runnerLeases.sessionId, sessionId),
            eq(runnerLeases.number, number),
            expiresAtIs(expiresAt),
          ),
        )
        .returning({ sessionId: runnerLeases.sessionId });
      return removed.length === 1;
    },

    async ofPool(pool) {
      const rows = await db
        .select(leaseColumns)
        .from(runnerLeases)
        .where(eq(runnerLeases.pool, pool))
        .orderBy(asc(runnerLeases.queuedAt), asc(runnerLeases.sessionId));
      return rows.map(toLease);
    },

    async unleasedLive() {
      const leaseOf = db
        .select({ sessionId: runnerLeases.sessionId })
        .from(runnerLeases)
        .where(eq(runnerLeases.sessionId, cloudSessions.id));
      const rows = await db
        .select()
        .from(cloudSessions)
        .where(and(inArray(cloudSessions.status, [...LIVE_STATUSES]), notExists(leaseOf)))
        .orderBy(asc(cloudSessions.createdAt), asc(cloudSessions.id));
      return rows.map(toSession);
    },

    liveSlots,

    async waiting(sessionIds, now, settings) {
      const waiting = new Map<string, Waiting>();
      if (sessionIds.length === 0) return waiting;
      const rows = await db
        .select(leaseColumns)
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
