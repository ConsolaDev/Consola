import { EMPTY_RECORD_COPY_POINT } from '@consola/runner-protocol';
import type {
  ConversationRecordPart,
  DroppedAppDocument,
  RecordCopyPoint,
} from '@consola/runner-protocol';
import { and, asc, eq, isNotNull, isNull, sql } from 'drizzle-orm';
import type { ConversationRecordStore } from '../../application/ports.js';
import type { HeldCopy, KeptAppDocument, SessionRecord } from '../../domain/sessionRecord.js';
import type { Database, Transaction } from './database.js';
import {
  cloudSessions,
  conversationRecordAppDocumentContents,
  conversationRecordAppDocuments,
  conversationRecordBatches,
  conversationRecords,
  runnerLeases,
} from './tables.js';

/**
 * How many of a record's app documents' entries one statement writes: well under Postgres's 65,535
 * bind parameters, five each.
 */
const ENTRIES_PER_INSERT = 500;

/** How many bytes of app documents one statement writes, at most (one document past it alone). */
const CONTENT_BYTES_PER_INSERT = 8 * 1024 * 1024;

/** `rows` in runs, each of at most `max` rows and, past its first row, `maxSize` of `sizeOf`. */
function inRuns<Row>(
  rows: readonly Row[],
  max: number,
  sizeOf: (row: Row) => number = () => 0,
  maxSize = Number.POSITIVE_INFINITY,
): Row[][] {
  const runs: Row[][] = [];
  let run: Row[] = [];
  let size = 0;
  for (const row of rows) {
    const rowSize = sizeOf(row);
    if (run.length > 0 && (run.length >= max || size + rowSize > maxSize)) {
      runs.push(run);
      run = [];
      size = 0;
    }
    run.push(row);
    size += rowSize;
  }
  if (run.length > 0) runs.push(run);
  return runs;
}

// The columns are text the app wrote itself, from values the protocol's readers read (a batch's
// part) or its sealer made (the record): read back as such, never opened further.

/** The copy's own columns: what judging a message reads, never the record itself. */
const copyColumns = {
  workspaceId: conversationRecords.workspaceId,
  sessionId: conversationRecords.sessionId,
  held: conversationRecords.held,
  bytes: conversationRecords.bytes,
  sealed: conversationRecords.sealed,
};

type CopyRow = {
  workspaceId: string;
  sessionId: string;
  held: number;
  bytes: number;
  sealed: boolean;
};

const toHeld = ({ workspaceId, sessionId, held, bytes, sealed }: CopyRow): HeldCopy => ({
  workspaceId,
  sessionId,
  copy: { held, bytes, sealed },
});

/**
 * Where the session's copy of its record stands, read on `on`: `EMPTY_RECORD_COPY_POINT` while the
 * app holds none, null once it is sealed. What `pointOf` answers and a runner lease's claim reads.
 */
export async function copyPointOn(
  on: Database,
  sessionId: string,
): Promise<RecordCopyPoint | null> {
  const [row] = await on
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
  const { held, bytes, events, appDocuments } = row;
  return { held, bytes, events, appDocuments };
}

/**
 * The most a lease's `number`, an `integer`, holds. A number past it names no lease, and is lost
 * rather than sent to Postgres, which refuses it as out of range.
 */
const LEASE_NUMBER_MAX = 2_147_483_647;

/**
 * Whether a runner holds the session's lease at `lease`, its row locked on `tx` until the write's
 * transaction ends. A claim or an offer for takeover, each of which moves the number on, waits for
 * the write; a write after either finds no lease held at its number, and keeps nothing.
 */
async function holdsLease(tx: Transaction, sessionId: string, lease: number): Promise<boolean> {
  if (!Number.isInteger(lease) || lease < 0 || lease > LEASE_NUMBER_MAX) return false;
  const [held] = await tx
    .select({ sessionId: runnerLeases.sessionId })
    .from(runnerLeases)
    .where(
      and(
        eq(runnerLeases.sessionId, sessionId),
        eq(runnerLeases.number, lease),
        isNotNull(runnerLeases.runnerId),
      ),
    )
    .for('update');
  return held !== undefined;
}

/** The app's records of its cloud sessions' conversations, on one Drizzle database. */
export function createConversationRecordStore(db: Database): ConversationRecordStore {
  return {
    async copyOf(sessionId) {
      const [row] = await db
        .select(copyColumns)
        .from(conversationRecords)
        .where(eq(conversationRecords.sessionId, sessionId));
      return row ? toHeld(row) : null;
    },

    async batchAt(sessionId, sequence) {
      const [row] = await db
        .select({ part: conversationRecordBatches.part })
        .from(conversationRecordBatches)
        .where(
          and(
            eq(conversationRecordBatches.sessionId, sessionId),
            eq(conversationRecordBatches.sequence, sequence),
          ),
        );
      if (!row) return null;
      const part = JSON.parse(row.part) as ConversationRecordPart;
      return { type: 'record.batch', sessionId, sequence, part };
    },

    async keepBatch(workspaceId, batch, from, to, counts, lease) {
      return db.transaction(async (tx) => {
        if (lease !== null && !(await holdsLease(tx, batch.sessionId, lease))) return 'lease-lost';
        if (from.held === 0) {
          // The first batch makes the copy; one made meanwhile is a copy that moved.
          const made = await tx
            .insert(conversationRecords)
            .values({
              workspaceId,
              sessionId: batch.sessionId,
              held: to.held,
              bytes: to.bytes,
              eventsHeld: counts.events,
              documentsHeld: counts.appDocuments,
            })
            .onConflictDoNothing()
            .returning({ sessionId: conversationRecords.sessionId });
          if (made.length === 0) return 'moved';
        } else {
          // The counts move with the copy, under its compare-and-set: once for each batch kept.
          const moved = await tx
            .update(conversationRecords)
            .set({
              held: to.held,
              bytes: to.bytes,
              eventsHeld: sql`${conversationRecords.eventsHeld} + ${counts.events}`,
              documentsHeld: sql`${conversationRecords.documentsHeld} + ${counts.appDocuments}`,
            })
            .where(
              and(
                eq(conversationRecords.sessionId, batch.sessionId),
                eq(conversationRecords.workspaceId, workspaceId),
                eq(conversationRecords.held, from.held),
                eq(conversationRecords.sealed, false),
              ),
            )
            .returning({ sessionId: conversationRecords.sessionId });
          if (moved.length === 0) return 'moved';
        }
        await tx.insert(conversationRecordBatches).values({
          workspaceId,
          sessionId: batch.sessionId,
          sequence: batch.sequence,
          part: JSON.stringify(batch.part),
        });
        return 'kept';
      });
    },

    async partsOf(sessionId) {
      const rows = await db
        .select({ part: conversationRecordBatches.part })
        .from(conversationRecordBatches)
        .where(eq(conversationRecordBatches.sessionId, sessionId))
        .orderBy(asc(conversationRecordBatches.sequence));
      return rows.map((row) => JSON.parse(row.part) as ConversationRecordPart);
    },

    async seal(held, to, { sealedBy, refusal, outcome }, lease) {
      return db.transaction(async (tx) => {
        if (lease !== null && !(await holdsLease(tx, held.sessionId, lease))) return 'lease-lost';
        const sealed = await tx
          .update(conversationRecords)
          .set({
            held: to.held,
            bytes: to.bytes,
            sealed: true,
            sealedBy,
            refusal,
            ...(outcome.kind === 'record'
              ? {
                  record: JSON.stringify(outcome.record),
                  droppedAppDocuments: JSON.stringify(outcome.droppedAppDocuments),
                }
              : { unreadable: outcome.reason }),
          })
          .where(
            and(
              eq(conversationRecords.sessionId, held.sessionId),
              eq(conversationRecords.workspaceId, held.workspaceId),
              eq(conversationRecords.held, held.copy.held),
              eq(conversationRecords.sealed, false),
            ),
          )
          .returning({ sessionId: conversationRecords.sessionId });
        if (sealed.length === 0) return 'moved';
        // The app documents it keeps, beside it, in the same write: each distinct document's
        // bytes once, then the entries that refer to them, in runs a statement can bind.
        if (outcome.kind === 'record') {
          const contents = outcome.documentContents.map(({ sha256, content }) => ({
            workspaceId: held.workspaceId,
            sessionId: held.sessionId,
            sha256,
            bytes: content.byteLength,
            content,
          }));
          for (const run of inRuns(
            contents,
            ENTRIES_PER_INSERT,
            (row) => row.bytes,
            CONTENT_BYTES_PER_INSERT,
          )) {
            await tx.insert(conversationRecordAppDocumentContents).values(run);
          }
          const entries = outcome.record.appDocuments.map((document) => ({
            workspaceId: held.workspaceId,
            sessionId: held.sessionId,
            attachmentId: document.attachmentId,
            sha256: document.sha256,
            csp: document.csp === undefined ? null : JSON.stringify(document.csp),
          }));
          for (const run of inRuns(entries, ENTRIES_PER_INSERT)) {
            await tx.insert(conversationRecordAppDocuments).values(run);
          }
        }
        // Sealed: a later message below its last is acknowledged without being compared.
        await tx
          .delete(conversationRecordBatches)
          .where(eq(conversationRecordBatches.sessionId, held.sessionId));
        return 'sealed';
      });
    },

    pointOf: (sessionId) => copyPointOn(db, sessionId),

    async listUnsealed({ workspaceId, runnerId }) {
      const rows = await db
        .select(copyColumns)
        .from(conversationRecords)
        .innerJoin(cloudSessions, eq(cloudSessions.id, conversationRecords.sessionId))
        .where(
          and(
            eq(conversationRecords.workspaceId, workspaceId),
            eq(conversationRecords.sealed, false),
            eq(cloudSessions.workspaceId, workspaceId),
            eq(cloudSessions.runnerId, runnerId),
          ),
        )
        .orderBy(asc(conversationRecords.sessionId));
      return rows.map(toHeld);
    },

    async listUnleasedUnsealed() {
      const rows = await db
        .select(copyColumns)
        .from(conversationRecords)
        .leftJoin(runnerLeases, eq(runnerLeases.sessionId, conversationRecords.sessionId))
        .where(and(eq(conversationRecords.sealed, false), isNull(runnerLeases.sessionId)))
        .orderBy(asc(conversationRecords.sessionId));
      return rows.map(toHeld);
    },

    async recordOf(workspaceId, sessionId): Promise<SessionRecord> {
      // Never the record itself: a page told it holds the answer already costs no read of it.
      const [row] = await db
        .select({
          held: conversationRecords.held,
          sealed: conversationRecords.sealed,
          sealedBy: conversationRecords.sealedBy,
          refusal: conversationRecords.refusal,
          droppedAppDocuments: conversationRecords.droppedAppDocuments,
          unreadable: conversationRecords.unreadable,
        })
        .from(conversationRecords)
        .where(ofSession(workspaceId, sessionId));
      if (!row) return { state: 'none' };
      if (!row.sealed || row.sealedBy === null) return { state: 'copying' };
      // A sealed row holds its record or why it has none (`conversation_record_outcome_check`).
      if (row.unreadable !== null) return { state: 'unreadable', reason: row.unreadable };
      return {
        state: 'sealed',
        sealedBy: row.sealedBy,
        refusal: row.refusal,
        droppedAppDocuments: JSON.parse(row.droppedAppDocuments ?? '[]') as DroppedAppDocument[],
        held: row.held,
      };
    },

    async appDocumentOf(sessionId, attachmentId) {
      const [row] = await db
        .select({
          attachmentId: conversationRecordAppDocuments.attachmentId,
          sha256: conversationRecordAppDocuments.sha256,
          bytes: conversationRecordAppDocumentContents.bytes,
          csp: conversationRecordAppDocuments.csp,
          content: conversationRecordAppDocumentContents.content,
        })
        .from(conversationRecordAppDocuments)
        .innerJoin(
          conversationRecordAppDocumentContents,
          and(
            eq(
              conversationRecordAppDocumentContents.workspaceId,
              conversationRecordAppDocuments.workspaceId,
            ),
            eq(
              conversationRecordAppDocumentContents.sessionId,
              conversationRecordAppDocuments.sessionId,
            ),
            eq(conversationRecordAppDocumentContents.sha256, conversationRecordAppDocuments.sha256),
          ),
        )
        .innerJoin(conversationRecords, ofSealedRecordOfDocument)
        .where(
          and(
            eq(conversationRecordAppDocuments.sessionId, sessionId),
            eq(conversationRecordAppDocuments.attachmentId, attachmentId),
          ),
        );
      if (!row) return null;
      const { csp, content, ...entry } = row;
      return {
        ...entry,
        ...(csp === null ? {} : { csp: JSON.parse(csp) as NonNullable<KeptAppDocument['csp']> }),
        content: new Uint8Array(content),
      };
    },

    async hasAppDocument(workspaceId, sessionId, attachmentId) {
      const [row] = await db
        .select({ attachmentId: conversationRecordAppDocuments.attachmentId })
        .from(conversationRecordAppDocuments)
        .innerJoin(conversationRecords, ofSealedRecordOfDocument)
        .where(
          and(
            eq(conversationRecordAppDocuments.workspaceId, workspaceId),
            eq(conversationRecordAppDocuments.sessionId, sessionId),
            eq(conversationRecordAppDocuments.attachmentId, attachmentId),
          ),
        );
      return row !== undefined;
    },

    async recordTextOf(workspaceId, sessionId) {
      const [row] = await db
        .select({ record: conversationRecords.record })
        .from(conversationRecords)
        .where(and(ofSession(workspaceId, sessionId), eq(conversationRecords.sealed, true)));
      return row?.record ?? null;
    },
  };
}

/**
 * The sealed record an app document's entry belongs to. Entries are written only in the seal's
 * own transaction, but both reads of them join `sealed` too, so no other write of them can hand
 * out an address or a document before the seal.
 */
const ofSealedRecordOfDocument = and(
  eq(conversationRecords.workspaceId, conversationRecordAppDocuments.workspaceId),
  eq(conversationRecords.sessionId, conversationRecordAppDocuments.sessionId),
  eq(conversationRecords.sealed, true),
);

/** The session's record, in the workspace that holds it. */
const ofSession = (workspaceId: string, sessionId: string) =>
  and(
    eq(conversationRecords.sessionId, sessionId),
    eq(conversationRecords.workspaceId, workspaceId),
  );
