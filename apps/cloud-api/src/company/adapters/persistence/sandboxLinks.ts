import { and, asc, eq } from 'drizzle-orm';
import type { SandboxLinkStore } from '../../application/ports.js';
import type { SandboxLink } from '../../domain/sandboxLink.js';
import type { Database } from './database.js';
import { cloudSessionLinks, cloudSessions } from './tables.js';

type Row = typeof cloudSessionLinks.$inferSelect;

// The sandbox's headers never ride with a link: only `findWithHeaders` reads them, sealed.
const toLink = ({ hostHeaders: _sealed, ...row }: Row): SandboxLink => row;

/** Sessions' sandbox links on one Drizzle database (`cloud_session_link`). */
export function createSandboxLinkStore(db: Database): SandboxLinkStore {
  return {
    keep(link, max) {
      return db.transaction(async (tx) => {
        // The session's row, held for the transaction, so two reports for one session are counted
        // one after the other.
        await tx
          .select({ id: cloudSessions.id })
          .from(cloudSessions)
          .where(eq(cloudSessions.id, link.sessionId))
          .for('update');
        const held = await tx
          .select({ port: cloudSessionLinks.port })
          .from(cloudSessionLinks)
          .where(eq(cloudSessionLinks.sessionId, link.sessionId));
        const ports = held.map((row) => row.port);
        if (!ports.includes(link.port) && ports.length >= max) return 'full';
        await tx
          .insert(cloudSessionLinks)
          .values({
            workspaceId: link.workspaceId,
            sessionId: link.sessionId,
            port: link.port,
            url: link.url,
            hostHeaders: link.hostHeaders,
            endsBy: link.endsBy,
            createdAt: link.now,
          })
          // A port reported again: where it is and what it needs are the runner's to say again;
          // who may open it is kept.
          .onConflictDoUpdate({
            target: [cloudSessionLinks.sessionId, cloudSessionLinks.port],
            set: { url: link.url, hostHeaders: link.hostHeaders, endsBy: link.endsBy },
          });
        return 'kept';
      });
    },
    async list(workspaceId, sessionId) {
      const rows = await db
        .select()
        .from(cloudSessionLinks)
        .where(
          and(
            eq(cloudSessionLinks.workspaceId, workspaceId),
            eq(cloudSessionLinks.sessionId, sessionId),
          ),
        )
        .orderBy(asc(cloudSessionLinks.port));
      return rows.map(toLink);
    },
    async find(workspaceId, sessionId, port) {
      const [row] = await db
        .select()
        .from(cloudSessionLinks)
        .where(
          and(
            eq(cloudSessionLinks.workspaceId, workspaceId),
            eq(cloudSessionLinks.sessionId, sessionId),
            eq(cloudSessionLinks.port, port),
          ),
        );
      return row ? toLink(row) : null;
    },
    async findWithHeaders(sessionId, port) {
      const [row] = await db
        .select()
        .from(cloudSessionLinks)
        .where(and(eq(cloudSessionLinks.sessionId, sessionId), eq(cloudSessionLinks.port, port)));
      return row ? { link: toLink(row), hostHeaders: row.hostHeaders } : null;
    },
    async setScope(workspaceId, sessionId, port, change) {
      const [row] = await db
        .update(cloudSessionLinks)
        .set({ scope: change.scope, scopeChangedAt: change.at, scopeChangedBy: change.by })
        .where(
          and(
            eq(cloudSessionLinks.workspaceId, workspaceId),
            eq(cloudSessionLinks.sessionId, sessionId),
            eq(cloudSessionLinks.port, port),
          ),
        )
        .returning();
      return row ? toLink(row) : null;
    },
  };
}
