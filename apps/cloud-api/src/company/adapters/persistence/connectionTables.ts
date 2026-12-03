// The connection tables in the company part (CON-226): what a workspace or a factory connects to
// (an MCP server today), the secret it holds sealed, the factories granted it, the tools it lists,
// the calls an agent made through it, each run's token for the relay (CON-227), and a sign-in begun
// and not finished, with who is renewing one (CON-270). Each carries its workspace's id. A person is their id and no more, with no foreign key. A secret is sealed
// text (`BoundSealer`), never the secret itself, and a token is its hash.

import { sql } from 'drizzle-orm';
import {
  foreignKey,
  index,
  integer,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
} from 'drizzle-orm/pg-core';
import type {
  ConnectionAccess,
  ConnectionHealth,
  ReconnectReason,
} from '../../domain/mcpConnections.js';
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
    /** Why it is `needs_reconnect`, when that is known and worth saying; gone once signed in again. */
    reconnectReason: text('reconnect_reason').$type<ReconnectReason>(),
    /** Counts the times a person replaced what it acts with, or its address. */
    credentialVersion: integer('credential_version').notNull().default(0),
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
    /** When an access token came, and when it ends; null for any other secret, or not known. */
    issuedAt: at('issued_at'),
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
 * Who is renewing a connection's sign-in now, and until when they may (CON-270): a short lease,
 * claimed before the service is asked and gone once its answer is saved, so nothing is locked
 * while the network answers. `holder` is the id of one refresh. `until` is the database's own
 * clock, which every API process shares. One past `until` is anyone's to take.
 */
export const connectionRefreshes = pgTable(
  'connection_refresh',
  {
    workspaceId: text('workspace_id').notNull(),
    connectionId: text('connection_id').notNull(),
    holder: text('holder').notNull(),
    until: at('until').notNull(),
  },
  (table) => [
    primaryKey({ name: 'connection_refresh_pk', columns: [table.workspaceId, table.connectionId] }),
    foreignKey({
      name: 'connection_refresh_connection_fk',
      columns: [table.workspaceId, table.connectionId],
      foreignColumns: [connections.workspaceId, connections.connectionId],
    }).onDelete('cascade'),
  ],
);

/**
 * A sign-in to a connection's server begun and not finished (CON-270): taken once, by its
 * callback, or forgotten once it expires. One per person and connection: beginning again
 * replaces it. The callback finds it by `sign_in_id` alone, which is all the state names. It names the person, the Better Auth session it began
 * in (`auth_session_id`, an id alone, with no foreign key: the rule's), the connection's address
 * then, the sign-in the connection takes on (`settings`, JSON text, no secret), and PKCE's verifier
 * and a registered client's secret, each sealed for this sign-in alone. It goes with its connection.
 */
export const connectionSignIns = pgTable(
  'connection_sign_in',
  {
    workspaceId: text('workspace_id').notNull(),
    signInId: text('sign_in_id').notNull(),
    connectionId: text('connection_id').notNull(),
    personId: text('person_id').notNull(),
    authSessionId: text('auth_session_id').notNull(),
    url: text('url').notNull(),
    /** The connection's `credential_version` then: one replaced since finishes nothing. */
    credentialVersion: integer('credential_version').notNull().default(0),
    settings: text('settings').notNull(),
    verifier: text('verifier').$type<Sealed>().notNull(),
    clientSecret: text('client_secret').$type<Sealed>(),
    createdAt: at('created_at').notNull(),
    expiresAt: at('expires_at').notNull(),
  },
  (table) => [
    primaryKey({ name: 'connection_sign_in_pk', columns: [table.workspaceId, table.signInId] }),
    foreignKey({
      name: 'connection_sign_in_connection_fk',
      columns: [table.workspaceId, table.connectionId],
      foreignColumns: [connections.workspaceId, connections.connectionId],
    }).onDelete('cascade'),
    uniqueIndex('connection_sign_in_id').on(table.signInId),
    uniqueIndex('connection_sign_in_person').on(
      table.workspaceId,
      table.connectionId,
      table.personId,
    ),
    index('connection_sign_in_expires_idx').on(table.expiresAt),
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
 * One agent's token for the relay in one run: its SHA-256 alone, never the token, one per agent of
 * a session, and what that agent was given when the run started, as JSON text (`{ factoryId,
 * servers }`: each server's name, the connection it resolved to and the tools it may call). It goes
 * with its session. There is no
 * `revoked_at`: a session that ended is the revocation, which the relay hears as 410.
 */
export const relayTokens = pgTable(
  'relay_token',
  {
    workspaceId: text('workspace_id').notNull(),
    sessionId: text('session_id').notNull(),
    agent: text('agent').notNull(),
    tokenHash: text('token_hash').notNull(),
    servers: text('servers').notNull(),
    createdAt: at('created_at').notNull(),
  },
  (table) => [
    primaryKey({
      name: 'relay_token_pk',
      columns: [table.workspaceId, table.sessionId, table.agent],
    }),
    uniqueIndex('relay_token_hash').on(table.tokenHash),
    foreignKey({
      name: 'relay_token_session_fk',
      columns: [table.sessionId],
      foreignColumns: [cloudSessions.id],
    }).onDelete('cascade'),
  ],
);
