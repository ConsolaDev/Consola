import { and, eq, isNull, lt, or } from 'drizzle-orm';
import type { ConnectionStore, LiveHashNote } from '../../application/connectionPorts.js';
import { MCP_PROVIDER } from '../../domain/mcpConnections.js';
import type {
  Grant,
  McpSettings,
  McpTool,
  StoredConnection,
  ToolList,
} from '../../domain/mcpConnections.js';
import {
  connectionGrants,
  connectionSecrets,
  connectionTools,
  connections,
  mcpCalls,
} from './connectionTables.js';
import type { Database } from './database.js';
import { UNIQUE_VIOLATION, failedWith } from './sqlState.js';

/** The one secret an MCP connection holds. */
const SECRET_ROLE = 'bot';
const SECRET_PURPOSE = 'api_token';

type ConnectionRow = typeof connections.$inferSelect;
type GrantRow = typeof connectionGrants.$inferSelect;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** Settings read field by field: a field that does not parse takes its default. */
function readSettings(text: string): McpSettings {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    value = null;
  }
  const record = isRecord(value) ? value : {};
  return {
    url: typeof record.url === 'string' ? record.url : '',
    header: typeof record.header === 'string' ? record.header : 'authorization',
    scheme: record.scheme === 'raw' ? 'raw' : 'bearer',
  };
}

/** Whether the settings text parses whole, as settings. */
function settingsParse(text: string): boolean {
  try {
    const value: unknown = JSON.parse(text);
    return (
      isRecord(value) &&
      typeof value.url === 'string' &&
      typeof value.header === 'string' &&
      (value.scheme === 'bearer' || value.scheme === 'raw')
    );
  } catch {
    return false;
  }
}

/** The name of the constraint a failed statement broke, read through its causes. */
function brokenConstraint(error: unknown): string | null {
  let current = error;
  for (let depth = 0; current instanceof Error && depth < 5; depth++) {
    const named = current as { constraint?: unknown; constraint_name?: unknown };
    if (typeof named.constraint === 'string') return named.constraint;
    if (typeof named.constraint_name === 'string') return named.constraint_name;
    current = current.cause;
  }
  return null;
}

const NAME_INDEXES = new Set(['connection_workspace_name', 'connection_factory_name']);

function readTools(text: string): McpTool[] | null {
  try {
    const value: unknown = JSON.parse(text);
    if (!Array.isArray(value)) return null;
    const tools: McpTool[] = [];
    for (const item of value as unknown[]) {
      if (!isRecord(item) || typeof item.name !== 'string' || typeof item.readOnly !== 'boolean') {
        return null;
      }
      if (item.title !== undefined && typeof item.title !== 'string') return null;
      if (item.description !== undefined && typeof item.description !== 'string') return null;
      const tool: McpTool = {
        name: item.name,
        inputSchema: item.inputSchema,
        readOnly: item.readOnly,
      };
      if (item.title !== undefined) tool.title = item.title;
      if (item.description !== undefined) tool.description = item.description;
      tools.push(tool);
    }
    return tools;
  } catch {
    return null;
  }
}

/**
 * A connection row as the domain holds it. A row whose settings do not parse stays visible, as
 * `needs_reconnect`, so an admin can edit (which rewrites them) or remove it.
 */
function connectionOf(row: ConnectionRow): StoredConnection {
  return {
    workspaceId: row.workspaceId,
    connectionId: row.connectionId,
    factoryId: row.factoryId,
    name: row.name,
    displayName: row.displayName,
    settings: readSettings(row.settings),
    health: settingsParse(row.settings) ? row.health : 'needs_reconnect',
    connectedBy: row.connectedBy,
    connectedAt: row.connectedAt.toISOString(),
  };
}

const grantOf = (row: GrantRow): Grant => ({
  connectionId: row.connectionId,
  factoryId: row.factoryId,
  access: row.access,
  grantedBy: row.grantedBy,
  grantedAt: row.grantedAt.toISOString(),
});

const grantRow = (workspaceId: string, grant: Grant): typeof connectionGrants.$inferInsert => ({
  workspaceId,
  connectionId: grant.connectionId,
  factoryId: grant.factoryId,
  access: grant.access,
  grantedBy: grant.grantedBy,
  grantedAt: new Date(grant.grantedAt),
});

const here = (workspaceId: string, connectionId: string) =>
  and(eq(connections.workspaceId, workspaceId), eq(connections.connectionId, connectionId));

/**
 * Notes a live tool list on a connection's tools row, as one conditional update: only when
 * `seenAt` is later than both the list's own `read_at` (a Check since reads the server afresh) and
 * the live note already kept (a batch reported late never overwrites a newer one). `db` is the
 * database or a transaction.
 */
async function noteLive(db: Pick<Database, 'update'>, note: LiveHashNote): Promise<void> {
  const seenAt = new Date(note.seenAt);
  await db
    .update(connectionTools)
    .set({ liveHash: note.liveHash, liveSeenAt: seenAt })
    .where(
      and(
        eq(connectionTools.workspaceId, note.workspaceId),
        eq(connectionTools.connectionId, note.connectionId),
        lt(connectionTools.readAt, seenAt),
        or(isNull(connectionTools.liveSeenAt), lt(connectionTools.liveSeenAt, seenAt)),
      ),
    );
}

export function createConnectionStore(db: Database): ConnectionStore {
  const exists = async (workspaceId: string, connectionId: string): Promise<boolean> =>
    (
      await db
        .select({ id: connections.connectionId })
        .from(connections)
        .where(here(workspaceId, connectionId))
    ).length > 0;

  return {
    async listMcp(workspaceId) {
      const rows = await db
        .select()
        .from(connections)
        .where(
          and(eq(connections.workspaceId, workspaceId), eq(connections.provider, MCP_PROVIDER)),
        )
        .orderBy(connections.connectedAt, connections.connectionId);
      return rows.map(connectionOf);
    },

    async findMcp(workspaceId, connectionId) {
      const [row] = await db
        .select()
        .from(connections)
        .where(and(here(workspaceId, connectionId), eq(connections.provider, MCP_PROVIDER)));
      return row ? connectionOf(row) : null;
    },

    async insertMcp({ connection, secret, grants }) {
      const { workspaceId } = connection;
      try {
        await db.transaction(async (tx) => {
          await tx.insert(connections).values({
            workspaceId,
            connectionId: connection.connectionId,
            provider: MCP_PROVIDER,
            factoryId: connection.factoryId,
            name: connection.name,
            displayName: connection.displayName,
            settings: JSON.stringify(connection.settings),
            health: connection.health,
            connectedBy: connection.connectedBy,
            connectedAt: new Date(connection.connectedAt),
          });
          await tx.insert(connectionSecrets).values({
            workspaceId,
            connectionId: connection.connectionId,
            role: SECRET_ROLE,
            purpose: SECRET_PURPOSE,
            sealed: secret.sealed,
            keyId: secret.keyId,
            grantedBy: connection.connectedBy,
          });
          if (grants.length > 0) {
            await tx.insert(connectionGrants).values(grants.map((g) => grantRow(workspaceId, g)));
          }
        });
        return 'inserted';
      } catch (error) {
        // Only the name's indexes mean a taken name; a repeated id or grant is a caller's bug.
        const constraint = brokenConstraint(error);
        if (
          failedWith(error, UNIQUE_VIOLATION) &&
          constraint !== null &&
          NAME_INDEXES.has(constraint)
        ) {
          return 'name_taken';
        }
        throw error;
      }
    },

    async updateMcp(workspaceId, connectionId, change) {
      return db.transaction(async (tx) => {
        const [row] = await tx
          .select({ id: connections.connectionId })
          .from(connections)
          .where(here(workspaceId, connectionId));
        if (!row) return 'not_found';
        const set: Partial<typeof connections.$inferInsert> = {};
        if (change.displayName !== undefined) set.displayName = change.displayName;
        if (change.settings !== undefined) set.settings = JSON.stringify(change.settings);
        if (Object.keys(set).length > 0) {
          await tx.update(connections).set(set).where(here(workspaceId, connectionId));
        }
        if (change.secret !== undefined) {
          await tx
            .update(connectionSecrets)
            .set({ sealed: change.secret.sealed, keyId: change.secret.keyId })
            .where(
              and(
                eq(connectionSecrets.workspaceId, workspaceId),
                eq(connectionSecrets.connectionId, connectionId),
                eq(connectionSecrets.role, SECRET_ROLE),
                eq(connectionSecrets.purpose, SECRET_PURPOSE),
              ),
            );
        }
        return 'updated';
      });
    },

    async replaceGrants(workspaceId, connectionId, grants) {
      return db.transaction(async (tx) => {
        const [row] = await tx
          .select({ id: connections.connectionId })
          .from(connections)
          .where(here(workspaceId, connectionId));
        if (!row) return 'not_found';
        await tx
          .delete(connectionGrants)
          .where(
            and(
              eq(connectionGrants.workspaceId, workspaceId),
              eq(connectionGrants.connectionId, connectionId),
            ),
          );
        if (grants.length > 0) {
          await tx
            .insert(connectionGrants)
            .values(grants.map((g) => grantRow(workspaceId, { ...g, connectionId })));
        }
        return 'replaced';
      });
    },

    async grants(workspaceId) {
      const rows = await db
        .select()
        .from(connectionGrants)
        .where(eq(connectionGrants.workspaceId, workspaceId))
        .orderBy(connectionGrants.connectionId, connectionGrants.factoryId);
      return rows.map(grantOf);
    },

    async secretOf(workspaceId, connectionId) {
      const [row] = await db
        .select()
        .from(connectionSecrets)
        .where(
          and(
            eq(connectionSecrets.workspaceId, workspaceId),
            eq(connectionSecrets.connectionId, connectionId),
            eq(connectionSecrets.role, SECRET_ROLE),
            eq(connectionSecrets.purpose, SECRET_PURPOSE),
          ),
        );
      return row ? { sealed: row.sealed, keyId: row.keyId } : null;
    },

    async saveTools(workspaceId, connectionId, list) {
      if (!(await exists(workspaceId, connectionId))) return;
      const values = {
        tools: JSON.stringify(list.tools),
        toolsHash: list.toolsHash,
        readAt: new Date(list.readAt),
        liveHash: null,
        liveSeenAt: null,
      };
      await db
        .insert(connectionTools)
        .values({ workspaceId, connectionId, ...values })
        .onConflictDoUpdate({
          target: [connectionTools.workspaceId, connectionTools.connectionId],
          set: values,
        });
    },

    async noteLiveHash(workspaceId, connectionId, liveHash, seenAt) {
      await noteLive(db, { workspaceId, connectionId, liveHash, seenAt });
    },

    async forgetTools(workspaceId, connectionId) {
      await db
        .delete(connectionTools)
        .where(
          and(
            eq(connectionTools.workspaceId, workspaceId),
            eq(connectionTools.connectionId, connectionId),
          ),
        );
    },

    async toolLists(workspaceId) {
      const rows = await db
        .select()
        .from(connectionTools)
        .where(eq(connectionTools.workspaceId, workspaceId));
      const lists = new Map<string, ToolList>();
      for (const row of rows) {
        const tools = readTools(row.tools);
        if (tools === null) continue;
        lists.set(row.connectionId, {
          tools,
          toolsHash: row.toolsHash,
          readAt: row.readAt.toISOString(),
          liveHash: row.liveHash,
        });
      }
      return lists;
    },

    async setHealth(workspaceId, connectionId, health) {
      await db.update(connections).set({ health }).where(here(workspaceId, connectionId));
    },

    async recordCalls(calls, notes = []) {
      if (calls.length === 0 && notes.length === 0) return;
      await db.transaction(async (tx) => {
        if (calls.length > 0) {
          await tx.insert(mcpCalls).values(
            calls.map((call) => ({
              workspaceId: call.workspaceId,
              callId: call.callId,
              sessionId: call.sessionId,
              factoryId: call.factoryId,
              connectionId: call.connectionId,
              server: call.server,
              tool: call.tool,
              startedAt: new Date(call.startedAt),
              durationMs: call.durationMs,
              outcome: call.outcome,
              refusal: call.refusal,
              responseBytes: call.responseBytes,
            })),
          );
        }
        for (const note of notes) await noteLive(tx, note);
      });
    },

    async remove(workspaceId, connectionId) {
      const removed = await db
        .delete(connections)
        .where(here(workspaceId, connectionId))
        .returning({ id: connections.connectionId });
      return removed.length > 0 ? 'removed' : 'not_found';
    },
  };
}
