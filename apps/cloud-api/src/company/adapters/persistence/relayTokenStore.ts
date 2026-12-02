import { eq, inArray } from 'drizzle-orm';
import type { RelayTokenStore } from '../../application/connectionPorts.js';
import type { ResolvedServer } from '../../domain/mcpConnections.js';
import type { RelayRun } from '../../domain/relay.js';
import { relayTokens } from './connectionTables.js';
import type { Database } from './database.js';

type RelayTokenRow = typeof relayTokens.$inferSelect;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const isStrings = (value: unknown): value is string[] =>
  Array.isArray(value) && value.every((each) => typeof each === 'string');

/** What a run was given, from the row's JSON, or null when any of it does not parse. */
function readServers(text: string): { factoryId: string; servers: ResolvedServer[] } | null {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return null;
  }
  if (!isRecord(value) || typeof value.factoryId !== 'string' || !Array.isArray(value.servers)) {
    return null;
  }
  const servers: ResolvedServer[] = [];
  for (const each of value.servers as unknown[]) {
    if (
      !isRecord(each) ||
      typeof each.name !== 'string' ||
      typeof each.connectionId !== 'string' ||
      !isStrings(each.tools) ||
      typeof each.bare !== 'boolean'
    ) {
      return null;
    }
    servers.push({
      name: each.name,
      connectionId: each.connectionId,
      tools: [...each.tools],
      bare: each.bare,
    });
  }
  return { factoryId: value.factoryId, servers };
}

function runOf(row: RelayTokenRow): RelayRun | null {
  const given = readServers(row.servers);
  if (given === null) return null;
  return {
    workspaceId: row.workspaceId,
    sessionId: row.sessionId,
    agent: row.agent,
    factoryId: given.factoryId,
    servers: given.servers,
    createdAt: row.createdAt.toISOString(),
  };
}

/** The relay tokens of runs' agents on `relay_token`, by their hash alone. */
export function createRelayTokenStore(db: Database): RelayTokenStore {
  return {
    async insert(made) {
      if (made.length === 0) return;
      // One statement, so a run's tokens are kept together or not at all.
      await db.insert(relayTokens).values(
        made.map(({ run, tokenHash }) => ({
          workspaceId: run.workspaceId,
          sessionId: run.sessionId,
          agent: run.agent,
          tokenHash,
          servers: JSON.stringify({ factoryId: run.factoryId, servers: run.servers }),
          createdAt: new Date(run.createdAt),
        })),
      );
    },

    async findByHash(tokenHash) {
      const [row] = await db.select().from(relayTokens).where(eq(relayTokens.tokenHash, tokenHash));
      return row ? runOf(row) : null;
    },

    async findForSessions(sessionIds) {
      if (sessionIds.length === 0) return [];
      const rows = await db
        .select()
        .from(relayTokens)
        .where(inArray(relayTokens.sessionId, [...sessionIds]));
      return rows.flatMap((row) => {
        const run = runOf(row);
        return run === null ? [] : [run];
      });
    },
  };
}
