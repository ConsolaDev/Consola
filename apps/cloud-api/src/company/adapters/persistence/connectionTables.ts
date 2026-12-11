// The connection tables in the company part (CON-226): what a workspace or a factory connects to
// (an MCP server today), the secret it holds sealed, the factories granted it, the tools it lists,
// the calls an agent made through it, and each run's token for the relay (CON-227). Each carries
// its workspace's id. A person is their id and no more, with no foreign key. A secret is sealed
// text (`BoundSealer`), never the secret itself, and a token is its hash.

import { sql } from 'drizzle-orm';
import {
  bigint,
  check,
  foreignKey,
  index,
  integer,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
} from 'drizzle-orm/pg-core';
import type { ConnectionAccess, ConnectionHealth } from '../../domain/mcpConnections.js';
import type { Sealed } from '../../domain/slack.js';
import { cloudSessions, factories } from './tables.js';

const at = (name: string) => timestamp(name, { withTimezone: true, precision: 3 });

/**
 * A connection to an outside service. `factory_id` is null for a workspace connection and names
 * its owner for a factory's own. `host`, `external_id`, `tenant_ref` and `endpoint_id` are for
 * other providers and stay null for MCP. `settings` is JSON text. Its name is unique among the
 * workspace's connections of a provider, and among a factory's.
 */
export const connections = pgTable(
  'connection',
  {
    workspaceId: text('workspace_id').notNull(),
    connectionId: text('connection_id').notNull(),
    provider: text('provider').notNull(),
    factoryId: text('factory_id'),
    name: text('name').notNull(),
    displayName: text('display_name').notNull(),
    host: text('host'),
    externalId: text('external_id'),
    tenantRef: text('tenant_ref'),
    endpointId: text('endpoint_id'),
    settings: text('settings').notNull(),
    health: text('health').$type<ConnectionHealth>().notNull().default('unchecked'),
    connectedBy: text('connected_by').notNull(),
    connectedAt: at('connected_at').notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.workspaceId, table.connectionId] }),
    foreignKey({
      name: 'connection_factory_fk',
      columns: [table.workspaceId, table.factoryId],
      foreignColumns: [factories.workspaceId, factories.factoryId],
    }).onDelete('cascade'),
    uniqueIndex('connection_workspace_name')
      .on(table.workspaceId, table.provider, table.name)
      .where(sql`${table.factoryId} is null`),
    uniqueIndex('connection_factory_name')
      .on(table.workspaceId, table.factoryId, table.provider, table.name)
      .where(sql`${table.factoryId} is not null`),
  ],
);

/** A connection's secret, sealed, with the key that sealed it. One per role and purpose. */
export const connectionSecrets = pgTable(
  'connection_secret',
  {
    workspaceId: text('workspace_id').notNull(),
    connectionId: text('connection_id').notNull(),
    role: text('role').notNull(),
    purpose: text('purpose').notNull(),
    sealed: text('sealed').$type<Sealed>().notNull(),
    keyId: text('key_id').notNull(),
    expiresAt: at('expires_at'),
    grantedBy: text('granted_by').notNull(),
  },
  (table) => [
    primaryKey({
      name: 'connection_secret_pk',
      columns: [table.workspaceId, table.connectionId, table.role, table.purpose],
    }),
    foreignKey({
      name: 'connection_secret_connection_fk',
      columns: [table.workspaceId, table.connectionId],
      foreignColumns: [connections.workspaceId, connections.connectionId],
    }).onDelete('cascade'),
  ],
);

/** A factory's use of a connection: read, or read and write. Its own connection has one too. */
export const connectionGrants = pgTable(
  'connection_grant',
  {
    workspaceId: text('workspace_id').notNull(),
    connectionId: text('connection_id').notNull(),
    factoryId: text('factory_id').notNull(),
    access: text('access').$type<ConnectionAccess>().notNull(),
    resources: text('resources'),
    grantedBy: text('granted_by').notNull(),
    grantedAt: at('granted_at').notNull(),
  },
  (table) => [
    primaryKey({
      name: 'connection_grant_pk',
      columns: [table.workspaceId, table.connectionId, table.factoryId],
    }),
    foreignKey({
      name: 'connection_grant_connection_fk',
      columns: [table.workspaceId, table.connectionId],
      foreignColumns: [connections.workspaceId, connections.connectionId],
    }).onDelete('cascade'),
    foreignKey({
      name: 'connection_grant_factory_fk',
      columns: [table.workspaceId, table.factoryId],
      foreignColumns: [factories.workspaceId, factories.factoryId],
    }).onDelete('cascade'),
    index('connection_grant_factory_idx').on(table.workspaceId, table.factoryId),
  ],
);

/** The tools a connection's server listed (JSON text) and their hash, and the hash last seen live. */
export const connectionTools = pgTable(
  'connection_tools',
  {
    workspaceId: text('workspace_id').notNull(),
    connectionId: text('connection_id').notNull(),
    tools: text('tools').notNull(),
    toolsHash: text('tools_hash').notNull(),
    readAt: at('read_at').notNull(),
    liveHash: text('live_hash'),
    liveSeenAt: at('live_seen_at'),
  },
  (table) => [
    primaryKey({ name: 'connection_tools_pk', columns: [table.workspaceId, table.connectionId] }),
    foreignKey({
      name: 'connection_tools_connection_fk',
      columns: [table.workspaceId, table.connectionId],
      foreignColumns: [connections.workspaceId, connections.connectionId],
    }).onDelete('cascade'),
  ],
);

/**
 * One call an agent made through a connection: which, when, how long and how it ended. Never its
 * arguments or its result. `factory_id` is plain text: a call is history and outlives a factory
 * only as long as its connection does.
 */
export const mcpCalls = pgTable(
  'mcp_call',
  {
    workspaceId: text('workspace_id').notNull(),
    callId: text('call_id').notNull(),
    sessionId: text('session_id').notNull(),
    factoryId: text('factory_id').notNull(),
    connectionId: text('connection_id').notNull(),
    server: text('server').notNull(),
    /** Null for a request the relay refused before it named a tool. */
    tool: text('tool'),
    startedAt: at('started_at').notNull(),
    durationMs: integer('duration_ms').notNull(),
    outcome: text('outcome').notNull(),
    refusal: text('refusal'),
    responseBytes: integer('response_bytes'),
  },
  (table) => [
    primaryKey({ name: 'mcp_call_pk', columns: [table.workspaceId, table.callId] }),
    foreignKey({
      name: 'mcp_call_connection_fk',
      columns: [table.workspaceId, table.connectionId],
      foreignColumns: [connections.workspaceId, connections.connectionId],
    }).onDelete('cascade'),
    index('mcp_call_connection_idx').on(table.workspaceId, table.connectionId, table.startedAt),
  ],
);

/**
 * A session's token for the relay: its SHA-256 alone, never the token, one per session, and what
 * the run was given when it started, as JSON text (`{ factoryId, servers }`: `factoryId` null and
 * `servers` empty for an interactive session with no factory; otherwise each server's name, the
 * connection it resolved to and the tools it may call). For a session with a repository, the pinned
 * GitHub installation and repository ids and the last narrowed git token minted for it (sealed
 * under `SESSION_SECRETS_KEY`, never plain text) live beside it so repeat git resolves reuse the
 * token without minting again. It goes with its session. There is no `revoked_at`: a session that
 * ended is the revocation, which the relay hears as 410.
 */
export const relayTokens = pgTable(
  'relay_token',
  {
    workspaceId: text('workspace_id').notNull(),
    sessionId: text('session_id').notNull(),
    tokenHash: text('token_hash').notNull(),
    servers: text('servers').notNull(),
    createdAt: at('created_at').notNull(),
    gitInstallationId: bigint('git_installation_id', { mode: 'number' }),
    gitRepositoryId: bigint('git_repository_id', { mode: 'number' }),
    gitTokenSealed: text('git_token_sealed').$type<Sealed>(),
    gitTokenExpiresAt: bigint('git_token_expires_at', { mode: 'number' }),
  },
  (table) => [
    primaryKey({ name: 'relay_token_pk', columns: [table.workspaceId, table.sessionId] }),
    uniqueIndex('relay_token_hash').on(table.tokenHash),
    foreignKey({
      name: 'relay_token_session_fk',
      columns: [table.sessionId],
      foreignColumns: [cloudSessions.id],
    }).onDelete('cascade'),
    check(
      'relay_token_git_pin_check',
      sql`(${table.gitInstallationId} is null) = (${table.gitRepositoryId} is null)`,
    ),
    check(
      'relay_token_git_token_check',
      sql`(${table.gitTokenSealed} is null) = (${table.gitTokenExpiresAt} is null)`,
    ),
  ],
);
