import { isHarness } from '@consola/runner-protocol';
import { and, desc, eq, ilike, inArray, isNull, ne, or, sql } from 'drizzle-orm';
import type { SQL } from 'drizzle-orm';
import type { RunFilter, RunFound, RunStore } from '../../application/ports.js';
import { NO_RUNS, WEB_TRIGGER_DETAIL } from '../../domain/run.js';
import type { CheckedRun, Phase, PhaseCounts, RunSummary } from '../../domain/run.js';
import type { Database } from './database.js';
import { FOREIGN_KEY_VIOLATION, failedWith } from './sqlState.js';
import { cloudSessions, factories, runs } from './tables.js';

type Transaction = Parameters<Parameters<Database['transaction']>[0]>[0];
type Executor = Database | Transaction;

/** What a summary reads of a run's row and its factory's. */
const SUMMARY = {
  id: runs.runId,
  title: runs.title,
  status: runs.status,
  phase: runs.phase,
  factoryId: runs.factoryId,
  factoryName: factories.name,
  factoryVersion: runs.factoryVersion,
  teamId: factories.teamId,
  trigger: runs.trigger,
  triggerDetail: runs.triggerDetail,
  startedBy: runs.startedBy,
  item: runs.item,
  runner: runs.runner,
  summary: runs.summary,
  error: runs.error,
  costUsd: runs.costUsd,
  createdAt: runs.createdAt,
  startedAt: runs.startedAt,
  finishedAt: runs.finishedAt,
  updatedAt: runs.updatedAt,
};

type SummaryRow = {
  [Key in keyof typeof SUMMARY]: (typeof SUMMARY)[Key]['_']['notNull'] extends true
    ? (typeof SUMMARY)[Key]['_']['data']
    : (typeof SUMMARY)[Key]['_']['data'] | null;
};

const iso = (time: Date | null) => (time === null ? null : time.toISOString());

/** A summary of a row. */
function summaryOf(row: SummaryRow): RunSummary {
  return {
    id: row.id,
    title: row.title,
    status: row.status,
    phase: row.phase,
    factory: { id: row.factoryId, name: row.factoryName, version: row.factoryVersion },
    teamId: row.teamId,
    trigger: row.trigger,
    triggerDetail: row.triggerDetail,
    startedBy: row.startedBy,
    item: row.item,
    runner: row.runner,
    summary: row.summary,
    error: row.error,
    costUsd: row.costUsd,
    createdAt: row.createdAt.toISOString(),
    startedAt: iso(row.startedAt),
    finishedAt: iso(row.finishedAt),
    updatedAt: row.updatedAt.toISOString(),
  };
}

const ofFactory = and(
  eq(factories.workspaceId, runs.workspaceId),
  eq(factories.factoryId, runs.factoryId),
);

/** The session holding a run's conversation, in the run's own workspace. */
const ofConversation = and(
  eq(cloudSessions.workspaceId, runs.workspaceId),
  eq(cloudSessions.id, runs.conversationSessionId),
);

/**
 * The runs `viewerId` may see, beyond seeing their factory (`mayViewRun`): any run but a private
 * one (a request from the web app), and a private one only when they started it. Every read of a
 * person's goes through it: the list, its counts, and a run.
 */
const viewableBy = (viewerId: string) =>
  or(
    isNull(runs.triggerDetail),
    ne(runs.triggerDetail, WEB_TRIGGER_DETAIL),
    eq(runs.startedBy, viewerId),
  );

/** `text` inside a LIKE pattern, its own `%`, `_` and `\` matched as themselves. */
const likeText = (text: string) => text.replaceAll(/[\\%_]/g, (c) => `\\${c}`);

/** The workspace's runs the filter keeps, of every phase. */
function kept(workspaceId: string, filter: RunFilter): SQL | undefined {
  const { q } = filter;
  return and(
    eq(runs.workspaceId, workspaceId),
    inArray(runs.factoryId, [...filter.factoryIds]),
    viewableBy(filter.viewerId),
    filter.startedBy !== null ? eq(runs.startedBy, filter.startedBy) : undefined,
    q !== null ? ilike(runs.title, `%${likeText(q)}%`) : undefined,
  );
}

const at = (time: string | null) => (time === null ? null : new Date(time));

/** The row a checked run is stored as. */
function rowOf(workspaceId: string, run: CheckedRun) {
  return {
    workspaceId,
    runId: run.id,
    factoryId: run.factoryId,
    factoryVersion: run.factoryVersion,
    agent: run.agent,
    title: run.title,
    status: run.status,
    phase: run.phase,
    trigger: run.trigger,
    triggerDetail: run.triggerDetail,
    startedBy: run.startedBy,
    item: run.item,
    runner: run.runner,
    requestText: run.request.text,
    conversationSessionId: run.conversation,
    summary: run.summary,
    error: run.error,
    costUsd: run.costUsd,
    createdAt: new Date(run.createdAt),
    startedAt: at(run.startedAt),
    finishedAt: at(run.finishedAt),
    updatedAt: new Date(run.updatedAt),
  };
}

/** Recording, once the run's own row is held: `false` when the record held is newer. */
async function recordHeld(tx: Executor, workspaceId: string, run: CheckedRun) {
  const row = rowOf(workspaceId, run);
  const { workspaceId: _w, runId: _r, ...changes } = row;
  // The compare-and-set: a record older than the one held changes nothing.
  const written = await tx
    .insert(runs)
    .values(row)
    .onConflictDoUpdate({
      target: [runs.workspaceId, runs.runId],
      set: changes,
      setWhere: sql`${runs.updatedAt} <= excluded.updated_at`,
    })
    .returning({ id: runs.runId });
  return written.length > 0;
}

/** The workspace's runs on the app's database. */
export function createRunStore(db: Database): RunStore {
  return {
    async record(workspaceId, run) {
      try {
        return await db.transaction(async (tx) => {
          const [stored] = await tx
            .select({ factoryId: runs.factoryId })
            .from(runs)
            .where(and(eq(runs.workspaceId, workspaceId), eq(runs.runId, run.id)))
            .for('update');
          if (stored && stored.factoryId !== run.factoryId) return 'identity-changed' as const;
          if (!(await recordHeld(tx, workspaceId, run))) return 'stale' as const;
          return 'recorded' as const;
        });
      } catch (error) {
        // The only key a run points along is its factory's version.
        if (failedWith(error, FOREIGN_KEY_VIOLATION)) return 'factory-not-found';
        throw error;
      }
    },

    async list(workspaceId, filter, { phases, after, limit }) {
      if (filter.factoryIds.length === 0) return { runs: [], next: null };
      const rows = await db
        .select(SUMMARY)
        .from(runs)
        .innerJoin(factories, ofFactory)
        .where(
          and(
            kept(workspaceId, filter),
            phases.length > 0 ? inArray(runs.phase, [...phases]) : undefined,
            after !== null
              ? sql`(${runs.createdAt}, ${runs.runId}) < (${after.createdAt}::timestamptz, ${after.id})`
              : undefined,
          ),
        )
        .orderBy(desc(runs.createdAt), desc(runs.runId))
        .limit(limit + 1);
      const page = rows.slice(0, limit);
      const last = page.at(-1);
      return {
        runs: page.map(summaryOf),
        next:
          rows.length > limit && last
            ? { createdAt: last.createdAt.toISOString(), id: last.id }
            : null,
      };
    },

    async count(workspaceId, filter) {
      if (filter.factoryIds.length === 0) return NO_RUNS;
      const rows = await db
        .select({ phase: runs.phase, runs: sql<number>`count(*)::int` })
        .from(runs)
        .where(kept(workspaceId, filter))
        .groupBy(runs.phase);
      const counts: Record<Phase, number> = { ...NO_RUNS };
      for (const row of rows) counts[row.phase] = Number(row.runs);
      return counts satisfies PhaseCounts;
    },

    async get(workspaceId, runId, viewerId): Promise<RunFound | null> {
      const [row] = await db
        .select({
          ...SUMMARY,
          agent: runs.agent,
          requestText: runs.requestText,
          conversation: runs.conversationSessionId,
          harness: cloudSessions.harness,
        })
        .from(runs)
        .innerJoin(factories, ofFactory)
        .leftJoin(cloudSessions, ofConversation)
        .where(
          and(
            eq(runs.workspaceId, workspaceId),
            eq(runs.runId, runId),
            viewerId === null ? undefined : viewableBy(viewerId),
          ),
        );
      if (!row) return null;
      const { agent, requestText, conversation, harness, ...summaryRow } = row;
      return {
        run: summaryOf(summaryRow),
        agent,
        request: { text: requestText },
        conversation,
        // The column is text: one the protocol names no harness reads as none known.
        harness: isHarness(harness) ? harness : null,
      };
    },
  };
}
