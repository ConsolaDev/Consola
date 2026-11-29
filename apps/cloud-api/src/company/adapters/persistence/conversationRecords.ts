import type { ConversationRecordPart, DroppedAppDocument } from '@consola/runner-protocol';
import { and, asc, eq } from 'drizzle-orm';
import type { ConversationRecordStore } from '../../application/ports.js';
import type { HeldCopy, KeptAppDocument, SessionRecord } from '../../domain/sessionRecord.js';
import type { Database } from './database.js';
import {
  cloudSessions,
  conversationRecordAppDocuments,
  conversationRecordBatches,
  conversationRecords,
} from './tables.js';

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

    async keepBatch(workspaceId, batch, from, to) {
      return db.transaction(async (tx) => {
        if (from.held === 0) {
          // The first batch makes the copy; one made meanwhile is a copy that moved.
          const made = await tx
            .insert(conversationRecords)
            .values({ workspaceId, sessionId: batch.sessionId, held: to.held, bytes: to.bytes })
            .onConflictDoNothing()
            .returning({ sessionId: conversationRecords.sessionId });
          if (made.length === 0) return false;
        } else {
          const moved = await tx
            .update(conversationRecords)
            .set({ held: to.held, bytes: to.bytes })
            .where(
              and(
                eq(conversationRecords.sessionId, batch.sessionId),
                eq(conversationRecords.workspaceId, workspaceId),
                eq(conversationRecords.held, from.held),
                eq(conversationRecords.sealed, false),
              ),
            )
            .returning({ sessionId: conversationRecords.sessionId });
          if (moved.length === 0) return false;
        }
        await tx.insert(conversationRecordBatches).values({
          workspaceId,
          sessionId: batch.sessionId,
          sequence: batch.sequence,
          part: JSON.stringify(batch.part),
        });
        return true;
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

    async seal(held, to, { sealedBy, refusal, outcome }) {
      return db.transaction(async (tx) => {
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
        if (sealed.length === 0) return false;
        // The app documents it keeps, beside it, in the same write.
        if (outcome.kind === 'record' && outcome.documents.length > 0) {
          await tx.insert(conversationRecordAppDocuments).values(
            outcome.documents.map((document) => ({
              workspaceId: held.workspaceId,
              sessionId: held.sessionId,
              attachmentId: document.attachmentId,
              sha256: document.sha256,
              bytes: document.bytes,
              csp: document.csp === undefined ? null : JSON.stringify(document.csp),
              content: document.content,
            })),
          );
        }
        // Sealed: a later message below its last is acknowledged without being compared.
        await tx
          .delete(conversationRecordBatches)
          .where(eq(conversationRecordBatches.sessionId, held.sessionId));
        return true;
      });
    },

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
          bytes: conversationRecordAppDocuments.bytes,
          csp: conversationRecordAppDocuments.csp,
          content: conversationRecordAppDocuments.content,
        })
        .from(conversationRecordAppDocuments)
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

/** The session's record, in the workspace that holds it. */
const ofSession = (workspaceId: string, sessionId: string) =>
  and(
    eq(conversationRecords.sessionId, sessionId),
    eq(conversationRecords.workspaceId, workspaceId),
  );
