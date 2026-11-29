import { and, eq } from 'drizzle-orm';
import type { ConnectionStore } from '../../application/connectionPorts.js';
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

function readSettings(text: string): McpSettings | null {
  try {
    const value: unknown = JSON.parse(text);
    if (
      isRecord(value) &&
      typeof value.url === 'string' &&
      typeof value.header === 'string' &&
      (value.scheme === 'bearer' || value.scheme === 'raw')
    ) {
      return { url: value.url, header: value.header, scheme: value.scheme };
    }
  } catch {
    // Not JSON: not settings.
  }
  return null;
}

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

/** A connection row as the domain holds it, or null for one whose settings do not parse. */
function connectionOf(row: ConnectionRow): StoredConnection | null {
  const settings = readSettings(row.settings);
  if (settings === null) return null;
  return {
    workspaceId: row.workspaceId,
    connectionId: row.connectionId,
    factoryId: row.factoryId,
    name: row.name,
    displayName: row.displayName,
    settings,
    health: row.health,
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
      return rows.flatMap((row) => connectionOf(row) ?? []);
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
        // The name's unique indexes are the only unique constraint a new id can break.
        if (failedWith(error, UNIQUE_VIOLATION)) return 'name_taken';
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
      await db
        .update(connectionTools)
        .set({ liveHash, liveSeenAt: new Date(seenAt) })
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

    async remove(workspaceId, connectionId) {
      const removed = await db
        .delete(connections)
        .where(here(workspaceId, connectionId))
        .returning({ id: connections.connectionId });
      return removed.length > 0 ? 'removed' : 'not_found';
    },
  };
}
