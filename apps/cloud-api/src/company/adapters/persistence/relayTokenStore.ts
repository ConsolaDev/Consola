import { and, eq, inArray } from 'drizzle-orm';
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

/** What a session/run was given, from the row's JSON, or null when any of it does not parse. */
function readServers(text: string): { factoryId: string | null; servers: ResolvedServer[] } | null {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return null;
  }
  if (
    !isRecord(value) ||
    (value.factoryId !== null && typeof value.factoryId !== 'string') ||
    !Array.isArray(value.servers)
  ) {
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
  const gitPin =
    row.gitInstallationId !== null && row.gitRepositoryId !== null
      ? { installationId: row.gitInstallationId, repositoryId: row.gitRepositoryId }
      : null;
  const gitToken =
    row.gitTokenSealed !== null && row.gitTokenExpiresAt !== null
      ? { sealed: row.gitTokenSealed, expiresAt: row.gitTokenExpiresAt }
      : null;
  const run: RelayRun = {
    workspaceId: row.workspaceId,
    sessionId: row.sessionId,
    factoryId: given.factoryId,
    servers: given.servers,
    createdAt: row.createdAt.toISOString(),
  };
  if (gitPin !== null) run.gitPin = gitPin;
  if (gitToken !== null) run.gitToken = gitToken;
  return run;
}

/** Sessions' relay tokens on `relay_token`, by their hash alone. */
export function createRelayTokenStore(db: Database): RelayTokenStore {
  return {
    async insert(run, tokenHash) {
      await db.insert(relayTokens).values({
        workspaceId: run.workspaceId,
        sessionId: run.sessionId,
        tokenHash,
        servers: JSON.stringify({ factoryId: run.factoryId, servers: run.servers }),
        createdAt: new Date(run.createdAt),
        gitInstallationId: run.gitPin?.installationId ?? null,
        gitRepositoryId: run.gitPin?.repositoryId ?? null,
        gitTokenSealed: run.gitToken?.sealed ?? null,
        gitTokenExpiresAt: run.gitToken?.expiresAt ?? null,
      });
    },

    async upsert(run, tokenHash) {
      const values = {
        workspaceId: run.workspaceId,
        sessionId: run.sessionId,
        tokenHash,
        servers: JSON.stringify({ factoryId: run.factoryId, servers: run.servers }),
        createdAt: new Date(run.createdAt),
        gitInstallationId: run.gitPin?.installationId ?? null,
        gitRepositoryId: run.gitPin?.repositoryId ?? null,
        gitTokenSealed: run.gitToken?.sealed ?? null,
        gitTokenExpiresAt: run.gitToken?.expiresAt ?? null,
      };
      await db
        .insert(relayTokens)
        .values(values)
        .onConflictDoUpdate({
          target: [relayTokens.workspaceId, relayTokens.sessionId],
          set: {
            tokenHash: values.tokenHash,
            servers: values.servers,
            createdAt: values.createdAt,
            gitInstallationId: values.gitInstallationId,
            gitRepositoryId: values.gitRepositoryId,
            gitTokenSealed: values.gitTokenSealed,
            gitTokenExpiresAt: values.gitTokenExpiresAt,
          },
        });
    },

    async findByHash(tokenHash) {
      const [row] = await db.select().from(relayTokens).where(eq(relayTokens.tokenHash, tokenHash));
      return row ? runOf(row) : null;
    },

    async findForSession(workspaceId, sessionId) {
      const [row] = await db
        .select()
        .from(relayTokens)
        .where(and(eq(relayTokens.workspaceId, workspaceId), eq(relayTokens.sessionId, sessionId)));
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

    async saveGitCredential(workspaceId, sessionId, credential) {
      await db
        .update(relayTokens)
        .set({
          gitInstallationId: credential.installationId,
          gitRepositoryId: credential.repositoryId,
          gitTokenSealed: credential.tokenSealed,
          gitTokenExpiresAt: credential.tokenExpiresAt,
        })
        .where(and(eq(relayTokens.workspaceId, workspaceId), eq(relayTokens.sessionId, sessionId)));
    },
  };
}
