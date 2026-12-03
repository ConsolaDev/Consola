import { and, asc, eq, inArray, isNull, lt, ne, or, sql } from 'drizzle-orm';
import type {
  CheckOutcome,
  ConnectionStore,
  CredentialToSave,
  ForgottenSignIn,
  LiveHashNote,
  SignInSecrets,
  StoredSecret,
  TokensToSave,
} from '../../application/connectionPorts.js';
import { MCP_AUTH_KINDS, MCP_PROVIDER, reasonFor } from '../../domain/mcpConnections.js';
import { readServiceAccount } from '../../domain/mcpServiceAccount.js';
import { readOAuthSettings } from '../../domain/mcpSignIn.js';
import type { PendingSignIn, TokenLife } from '../../domain/mcpSignIn.js';
import type {
  Grant,
  McpSettings,
  McpTool,
  StoredConnection,
  ToolList,
} from '../../domain/mcpConnections.js';
import {
  connectionGrants,
  connectionRefreshes,
  connectionSecrets,
  connectionSignIns,
  connectionTools,
  connections,
  mcpCalls,
} from './connectionTables.js';
import type { Database, Transaction } from './database.js';
import {
  DEADLOCK_DETECTED,
  SERIALIZATION_FAILURE,
  UNIQUE_VIOLATION,
  failedWith,
} from './sqlState.js';

/**
 * What acts: every secret an MCP connection holds is the bot's (the integrations design's role),
 * an API key, a sign-in's tokens and client secret, or a service account's secret and token.
 */
const SECRET_ROLE = 'bot';
const SECRET_PURPOSE = 'api_token';
/**
 * A sign-in's secrets: whose they are is the access token's `granted_by`. A service account's are
 * its `client_secret` and its `access_token`, whose `granted_by` is who saved them and acts as no
 * one: only the connection's settings say which of the two they are.
 */
const TOKEN_PURPOSES = ['access_token', 'refresh_token', 'client_secret'] as const;
const PURPOSES = [SECRET_PURPOSE, ...TOKEN_PURPOSES] as const;
type Purpose = (typeof PURPOSES)[number];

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
  // A row from before sign-ins (CON-270) names no `auth`: it holds an API key.
  if (record.auth === 'oauth') {
    return {
      url: typeof record.url === 'string' ? record.url : '',
      header: 'authorization',
      scheme: 'bearer',
      auth: 'oauth',
      oauth: readOAuthSettings(record.oauth),
      serviceAccount: null,
    };
  }
  if (record.auth === 'client_credentials') {
    return {
      url: typeof record.url === 'string' ? record.url : '',
      header: 'authorization',
      scheme: 'bearer',
      auth: 'client_credentials',
      oauth: null,
      serviceAccount: readServiceAccount(record.serviceAccount),
    };
  }
  return {
    url: typeof record.url === 'string' ? record.url : '',
    header: typeof record.header === 'string' ? record.header : 'authorization',
    scheme: record.scheme === 'raw' ? 'raw' : 'bearer',
    auth: 'api_key',
    oauth: null,
    serviceAccount: null,
  };
}

/** Whether the settings text parses whole, as settings: a sign-in kept that does not is not. */
function settingsParse(text: string): boolean {
  try {
    const value: unknown = JSON.parse(text);
    return (
      isRecord(value) &&
      typeof value.url === 'string' &&
      typeof value.header === 'string' &&
      (value.scheme === 'bearer' || value.scheme === 'raw') &&
      (value.auth === undefined || MCP_AUTH_KINDS.some((kind) => kind === value.auth)) &&
      (value.oauth === undefined ||
        value.oauth === null ||
        readOAuthSettings(value.oauth) !== null) &&
      (value.serviceAccount === undefined ||
        value.serviceAccount === null ||
        readServiceAccount(value.serviceAccount) !== null)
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
  const health = settingsParse(row.settings) ? row.health : 'needs_reconnect';
  return {
    workspaceId: row.workspaceId,
    connectionId: row.connectionId,
    factoryId: row.factoryId,
    name: row.name,
    displayName: row.displayName,
    settings: readSettings(row.settings),
    health,
    reconnectReason: reasonFor(health, row.reconnectReason),
    credentialVersion: row.credentialVersion,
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

type SecretRow = typeof connectionSecrets.$inferSelect;

const secretRowsOf = (workspaceId: string, connectionId: string) =>
  and(
    eq(connectionSecrets.workspaceId, workspaceId),
    eq(connectionSecrets.connectionId, connectionId),
    eq(connectionSecrets.role, SECRET_ROLE),
    inArray(connectionSecrets.purpose, [...PURPOSES]),
  );

/** A connection's secrets, from its rows. */
function signInSecretsOf(rows: readonly SecretRow[]): SignInSecrets {
  const of = (purpose: Purpose) => rows.find((row) => row.purpose === purpose);
  const key = of(SECRET_PURPOSE);
  const access = of('access_token');
  const refresh = of('refresh_token');
  const client = of('client_secret');
  return {
    key: key ? { sealed: key.sealed, keyId: key.keyId } : null,
    access: access
      ? {
          sealed: access.sealed,
          keyId: access.keyId,
          issuedAt: access.issuedAt?.toISOString() ?? null,
          expiresAt: access.expiresAt?.toISOString() ?? null,
          grantedBy: access.grantedBy,
        }
      : null,
    refresh: refresh ? { sealed: refresh.sealed, keyId: refresh.keyId } : null,
    clientSecret: client
      ? { sealed: client.sealed, keyId: client.keyId, grantedBy: client.grantedBy }
      : null,
  };
}

const timeOf = (text: string | null | undefined): Date | null =>
  text === null || text === undefined ? null : new Date(text);

/** A row of a secret. */
const secretRow = (
  workspaceId: string,
  connectionId: string,
  purpose: Purpose,
  secret: StoredSecret & Partial<TokenLife>,
  grantedBy: string,
): typeof connectionSecrets.$inferInsert => ({
  workspaceId,
  connectionId,
  role: SECRET_ROLE,
  purpose,
  sealed: secret.sealed,
  keyId: secret.keyId,
  issuedAt: timeOf(secret.issuedAt),
  expiresAt: timeOf(secret.expiresAt),
  grantedBy,
});

/** What a connection acts with, as rows: who entered it is each row's `granted_by`. */
function credentialRows(
  workspaceId: string,
  connectionId: string,
  credential: CredentialToSave,
  grantedBy: string,
): Array<typeof connectionSecrets.$inferInsert> {
  if (credential.kind === 'api_key') {
    return [secretRow(workspaceId, connectionId, SECRET_PURPOSE, credential.key, grantedBy)];
  }
  const { clientSecret, token } = credential;
  return [
    secretRow(workspaceId, connectionId, 'client_secret', clientSecret, grantedBy),
    ...(token === null
      ? []
      : [secretRow(workspaceId, connectionId, 'access_token', token, grantedBy)]),
  ];
}

type SignInRow = typeof connectionSignIns.$inferSelect;

/** A pending sign-in from its row, or null when its settings do not parse. */
function pendingOf(row: SignInRow): PendingSignIn | null {
  let settings: unknown;
  try {
    settings = JSON.parse(row.settings);
  } catch {
    return null;
  }
  const read = readOAuthSettings(settings);
  if (read === null) return null;
  return {
    workspaceId: row.workspaceId,
    signInId: row.signInId,
    connectionId: row.connectionId,
    personId: row.personId,
    sessionId: row.authSessionId,
    url: row.url,
    credentialVersion: row.credentialVersion,
    settings: read,
    verifier: row.verifier,
    clientSecret: row.clientSecret,
    createdAt: row.createdAt.toISOString(),
    expiresAt: row.expiresAt.toISOString(),
  };
}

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

/**
 * A connection's row, locked until the transaction ends, or null when it is not there. Every
 * change of a sign-in takes this lock before any other of the connection's rows, so two changes
 * wait one for the other and never meet halfway. It lets rows that point at the connection (a
 * call, its tools) be added meanwhile.
 */
async function lockedConnection(
  tx: Transaction,
  workspaceId: string,
  connectionId: string,
  strength: 'no key update' | 'update' | 'key share' = 'no key update',
): Promise<ConnectionRow | null> {
  const [row] = await tx
    .select()
    .from(connections)
    .where(here(workspaceId, connectionId))
    .for(strength);
  return row ?? null;
}

/** A connection's secrets now. */
const secretsIn = async (
  tx: Transaction,
  workspaceId: string,
  connectionId: string,
): Promise<SignInSecrets> =>
  signInSecretsOf(
    await tx.select().from(connectionSecrets).where(secretRowsOf(workspaceId, connectionId)),
  );

/**
 * Deletes every secret of a locked connection, and answers the sign-in, or the service account's
 * credentials, that went with them: null for none. (A key has nothing to revoke.)
 */
async function letGo(tx: Transaction, row: ConnectionRow): Promise<ForgottenSignIn | null> {
  const { workspaceId, connectionId } = row;
  const gone = await tx
    .delete(connectionSecrets)
    .where(secretRowsOf(workspaceId, connectionId))
    .returning();
  return gone.every((each) => each.purpose === SECRET_PURPOSE)
    ? null
    : {
        workspaceId,
        connectionId,
        settings: readSettings(row.settings),
        secrets: signInSecretsOf(gone),
      };
}

/**
 * The longest a change of a sign-in waits for a row another change holds. Nothing holds one while
 * the network answers, so a wait this long means something is wrong, and the change fails.
 */
const LOCK_WAIT = sql`set local lock_timeout = '5s'`;

/** How many times a change that met a deadlock is tried. */
const TRIES = 3;

/**
 * Forgets every sign-in of a person in a workspace they left, in `tx`: the secrets of each
 * connection that acted as them, which is then `needs_reconnect` (`person_left`), and the sign-ins
 * they began there. A service account's token they were the one to save is none of theirs: only a
 * connection that signs in acts as a person, so any other is left as it is. Every MCP connection of the workspace is locked first, by id, so a sign-in of
 * theirs being saved is either seen here, or waits and is then found to be a leaver's
 * (`mcpSignIn.ts` asks again after it saves). Answers the sign-ins that went, to be revoked once
 * the transaction stands.
 */
export async function forgetSignInsOf(
  tx: Transaction,
  left: { workspaceId: string; personId: string },
): Promise<ForgottenSignIn[]> {
  const { workspaceId, personId } = left;
  await tx.execute(LOCK_WAIT);
  const rows = await tx
    .select()
    .from(connections)
    .where(and(eq(connections.workspaceId, workspaceId), eq(connections.provider, MCP_PROVIDER)))
    .orderBy(asc(connections.connectionId))
    .for('no key update');
  const theirs = await tx
    .select({ connectionId: connectionSecrets.connectionId })
    .from(connectionSecrets)
    .where(
      and(
        eq(connectionSecrets.workspaceId, workspaceId),
        eq(connectionSecrets.role, SECRET_ROLE),
        eq(connectionSecrets.purpose, 'access_token'),
        eq(connectionSecrets.grantedBy, personId),
      ),
    );
  const ids = new Set(theirs.map((each) => each.connectionId));
  const forgotten: ForgottenSignIn[] = [];
  for (const row of rows) {
    if (!ids.has(row.connectionId) || readSettings(row.settings).auth !== 'oauth') continue;
    const gone = await letGo(tx, row);
    if (gone !== null) forgotten.push(gone);
    await tx
      .update(connections)
      .set({ health: 'needs_reconnect', reconnectReason: 'person_left' })
      .where(here(workspaceId, row.connectionId));
  }
  await tx
    .delete(connectionSignIns)
    .where(
      and(eq(connectionSignIns.workspaceId, workspaceId), eq(connectionSignIns.personId, personId)),
    );
  return forgotten;
}

/** A sign-in's or a refresh's tokens, as rows. A null refresh token is no row. */
const tokenRows = (workspaceId: string, connectionId: string, tokens: TokensToSave) => [
  secretRow(workspaceId, connectionId, 'access_token', tokens.access, tokens.grantedBy),
  ...(tokens.refresh === null
    ? []
    : [secretRow(workspaceId, connectionId, 'refresh_token', tokens.refresh, tokens.grantedBy)]),
];

const leaseOf = (workspaceId: string, connectionId: string) =>
  and(
    eq(connectionRefreshes.workspaceId, workspaceId),
    eq(connectionRefreshes.connectionId, connectionId),
  );

/** One more replacement of what a connection acts with, or its address. */
const COUNTED = { credentialVersion: sql`${connections.credentialVersion} + 1` };

/** Writes a connection's tool list, in place of the one it had. */
async function writeTools(
  db: Pick<Database, 'insert'>,
  workspaceId: string,
  connectionId: string,
  list: Omit<ToolList, 'liveHash'>,
): Promise<void> {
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
}

/** The tools a locked connection's check read, if it did. */
async function writeOutcome(
  tx: Transaction,
  row: ConnectionRow,
  { tools, health, reason }: CheckOutcome,
): Promise<void> {
  const { workspaceId, connectionId } = row;
  if (tools !== null) await writeTools(tx, workspaceId, connectionId, tools);
  // Who it acted as left: only a new sign-in, or other credentials, end that.
  if (row.reconnectReason === 'person_left') return;
  await tx
    .update(connections)
    .set({ health, reconnectReason: reasonFor(health, reason) })
    .where(here(workspaceId, connectionId));
}

export function createConnectionStore(db: Database): ConnectionStore {
  /**
   * One transaction that locks rows: each wait for a lock is bounded, and one Postgres ended as a
   * deadlock, or could not serialise, is tried again from its start.
   */
  async function locking<T>(work: (tx: Transaction) => Promise<T>): Promise<T> {
    for (let tried = 1; ; tried++) {
      try {
        return await db.transaction(async (tx) => {
          await tx.execute(LOCK_WAIT);
          return work(tx);
        });
      } catch (error) {
        const met =
          failedWith(error, DEADLOCK_DETECTED) || failedWith(error, SERIALIZATION_FAILURE);
        if (!met || tried >= TRIES) throw error;
      }
    }
  }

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
          if (secret !== null) {
            const { connectionId, connectedBy } = connection;
            await tx
              .insert(connectionSecrets)
              .values(credentialRows(workspaceId, connectionId, secret, connectedBy));
          }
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
      return locking(async (tx) => {
        const row = await lockedConnection(tx, workspaceId, connectionId);
        if (row === null) return 'not_found';
        const reaches = change.settings !== undefined || change.secret !== undefined;
        if (reaches && change.version !== undefined && row.credentialVersion !== change.version) {
          return 'changed';
        }
        if (change.displayName !== undefined || reaches) {
          await tx
            .update(connections)
            .set({
              ...(change.displayName === undefined ? {} : { displayName: change.displayName }),
              ...(change.settings === undefined
                ? {}
                : { settings: JSON.stringify(change.settings) }),
              ...(reaches ? COUNTED : {}),
            })
            .where(here(workspaceId, connectionId));
        }
        if (change.secret !== undefined) {
          const { sealed, keyId, grantedBy } = change.secret;
          // It may hold no key to replace: a change of credentials that was not kept leaves none.
          await tx
            .insert(connectionSecrets)
            .values(secretRow(workspaceId, connectionId, SECRET_PURPOSE, change.secret, grantedBy))
            .onConflictDoUpdate({
              target: [
                connectionSecrets.workspaceId,
                connectionSecrets.connectionId,
                connectionSecrets.role,
                connectionSecrets.purpose,
              ],
              set: { sealed, keyId, grantedBy },
            });
        }
        return 'updated';
      });
    },

    async replaceCredential(workspaceId, connectionId, change) {
      return locking(async (tx) => {
        const row = await lockedConnection(tx, workspaceId, connectionId);
        if (row === null) return { kind: 'not_found' };
        if (row.credentialVersion !== change.version) return { kind: 'changed' };
        const replaced = await letGo(tx, row);
        await tx
          .insert(connectionSecrets)
          .values(credentialRows(workspaceId, connectionId, change.credential, change.grantedBy));
        await tx
          .update(connections)
          .set({ settings: JSON.stringify(change.settings), reconnectReason: null, ...COUNTED })
          .where(here(workspaceId, connectionId));
        await writeOutcome(tx, { ...row, reconnectReason: null }, change.outcome);
        return { kind: 'replaced', replaced };
      });
    },

    async saveCheck(workspaceId, connectionId, version, outcome) {
      await locking(async (tx) => {
        const row = await lockedConnection(tx, workspaceId, connectionId);
        if (row === null || row.credentialVersion !== version) return;
        await writeOutcome(tx, row, outcome);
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
      await writeTools(db, workspaceId, connectionId, list);
    },

    async noteLiveHash(workspaceId, connectionId, liveHash, seenAt) {
      await noteLive(db, { workspaceId, connectionId, liveHash, seenAt });
    },

    async forgetTools(workspaceId, connectionId, version) {
      await locking(async (tx) => {
        const row = await lockedConnection(tx, workspaceId, connectionId);
        if (row === null || row.credentialVersion !== version) return;
        await tx
          .delete(connectionTools)
          .where(
            and(
              eq(connectionTools.workspaceId, workspaceId),
              eq(connectionTools.connectionId, connectionId),
            ),
          );
      });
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
      await db
        .update(connections)
        .set(health === 'needs_reconnect' ? { health } : { health, reconnectReason: null })
        .where(
          and(
            here(workspaceId, connectionId),
            health === 'needs_reconnect'
              ? undefined
              : or(
                  isNull(connections.reconnectReason),
                  ne(connections.reconnectReason, 'person_left'),
                ),
          ),
        );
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
      return locking(async (tx) => {
        const row = await lockedConnection(tx, workspaceId, connectionId, 'update');
        if (row === null) return { kind: 'not_found' };
        const signIn = await letGo(tx, row);
        await tx.delete(connections).where(here(workspaceId, connectionId));
        return { kind: 'removed', signIn };
      });
    },

    async signedInAs(workspaceId) {
      const rows = await db
        .select({
          connectionId: connectionSecrets.connectionId,
          grantedBy: connectionSecrets.grantedBy,
        })
        .from(connectionSecrets)
        .where(
          and(
            eq(connectionSecrets.workspaceId, workspaceId),
            eq(connectionSecrets.role, SECRET_ROLE),
            eq(connectionSecrets.purpose, 'access_token'),
          ),
        );
      return new Map(rows.map((row) => [row.connectionId, row.grantedBy]));
    },

    async signInNow(workspaceId, connectionId) {
      // One statement, so the settings and the secrets are of the same moment.
      const rows = await db
        .select({ connection: connections, secret: connectionSecrets })
        .from(connections)
        .leftJoin(
          connectionSecrets,
          and(
            eq(connectionSecrets.workspaceId, connections.workspaceId),
            eq(connectionSecrets.connectionId, connections.connectionId),
            eq(connectionSecrets.role, SECRET_ROLE),
            inArray(connectionSecrets.purpose, [...PURPOSES]),
          ),
        )
        .where(here(workspaceId, connectionId));
      const [first] = rows;
      if (!first) return null;
      const { settings, health, credentialVersion: version } = connectionOf(first.connection);
      const secrets = rows.flatMap((row) => (row.secret === null ? [] : [row.secret]));
      return { settings, health, version, secrets: signInSecretsOf(secrets) };
    },

    async saveSignIn(workspaceId, connectionId, change) {
      const { version, settings, tokens, clientSecret, outcome = null } = change;
      return locking(async (tx) => {
        const row = await lockedConnection(tx, workspaceId, connectionId);
        if (row === null) return { kind: 'not_found' };
        if (row.credentialVersion !== version || readSettings(row.settings).url !== settings.url) {
          return { kind: 'not_found' };
        }
        const replaced = await letGo(tx, row);
        await tx
          .update(connections)
          .set({
            settings: JSON.stringify(settings),
            health: 'unchecked',
            reconnectReason: null,
            ...COUNTED,
          })
          .where(here(workspaceId, connectionId));
        const rows = tokenRows(workspaceId, connectionId, tokens);
        if (clientSecret !== null) {
          rows.push(
            secretRow(workspaceId, connectionId, 'client_secret', clientSecret, tokens.grantedBy),
          );
        }
        await tx.insert(connectionSecrets).values(rows);
        if (outcome !== null) await writeOutcome(tx, { ...row, reconnectReason: null }, outcome);
        return { kind: 'saved', replaced };
      });
    },

    async claimRefresh(workspaceId, connectionId, { holder, seconds }) {
      return locking(async (tx) => {
        const row = await lockedConnection(tx, workspaceId, connectionId);
        if (row === null) return { kind: 'not_found' };
        const until = sql`clock_timestamp() + make_interval(secs => ${seconds}::double precision)`;
        const claimed = await tx
          .insert(connectionRefreshes)
          .values({ workspaceId, connectionId, holder, until })
          .onConflictDoUpdate({
            target: [connectionRefreshes.workspaceId, connectionRefreshes.connectionId],
            set: { holder, until },
            setWhere: sql`${connectionRefreshes.until} <= clock_timestamp()`,
          })
          .returning({ holder: connectionRefreshes.holder });
        const { settings, health, credentialVersion: version } = connectionOf(row);
        const secrets = await secretsIn(tx, workspaceId, connectionId);
        const kind = claimed.length > 0 ? 'claimed' : 'held';
        return { kind, settings, health, version, secrets };
      });
    },

    async saveRefresh(workspaceId, connectionId, base, tokens) {
      return locking(async (tx) => {
        const row = await lockedConnection(tx, workspaceId, connectionId);
        if (row === null) return 'forgotten';
        const released = await tx
          .delete(connectionRefreshes)
          .where(
            and(leaseOf(workspaceId, connectionId), eq(connectionRefreshes.holder, base.holder)),
          )
          .returning({ holder: connectionRefreshes.holder });
        const settings = readSettings(row.settings);
        const held = await secretsIn(tx, workspaceId, connectionId);
        if (settings.url !== base.url) return 'forgotten';
        if (base.kind === 'service_account') {
          if (
            settings.auth !== 'client_credentials' ||
            held.clientSecret?.sealed !== base.clientSecret
          ) {
            return 'forgotten';
          }
          if ((held.access?.sealed ?? null) !== base.access) return 'superseded';
        } else {
          if (
            settings.auth !== 'oauth' ||
            settings.oauth?.issuer !== base.issuer ||
            held.access === null
          ) {
            return 'forgotten';
          }
          if (held.refresh?.sealed !== base.refresh) return 'superseded';
        }
        // Another refresh took the lease over. One that rotated nothing has nothing to lose; a new
        // refresh token is kept, since the one both sent may be spent.
        if (released.length === 0 && tokens.refresh === null) return 'superseded';
        await tx
          .delete(connectionSecrets)
          .where(
            and(
              secretRowsOf(workspaceId, connectionId),
              inArray(
                connectionSecrets.purpose,
                tokens.refresh === null ? ['access_token'] : ['access_token', 'refresh_token'],
              ),
            ),
          );
        await tx.insert(connectionSecrets).values(tokenRows(workspaceId, connectionId, tokens));
        // The service renewed it, so it works: a refresh that lost the lease may have been refused
        // for the same token and said otherwise, or its token address not have answered before.
        const said =
          row.health === 'needs_reconnect'
            ? row.reconnectReason !== 'person_left'
            : row.reconnectReason === 'token_unreachable';
        if (said) {
          await tx
            .update(connections)
            .set({ health: 'unchecked', reconnectReason: null })
            .where(here(workspaceId, connectionId));
        }
        return 'saved';
      });
    },

    async releaseRefresh(workspaceId, connectionId, holder) {
      await db
        .delete(connectionRefreshes)
        .where(and(leaseOf(workspaceId, connectionId), eq(connectionRefreshes.holder, holder)));
    },

    async needsReconnect(workspaceId, connectionId, seen, reason) {
      return locking(async (tx) => {
        const row = await lockedConnection(tx, workspaceId, connectionId);
        if (row === null || row.credentialVersion !== seen.version) return 'changed';
        const held = await secretsIn(tx, workspaceId, connectionId);
        if ((held.access?.sealed ?? null) !== seen.access) return 'changed';
        await tx
          .update(connections)
          .set({
            health: 'needs_reconnect',
            reconnectReason: reason ?? reasonFor('needs_reconnect', row.reconnectReason),
          })
          .where(here(workspaceId, connectionId));
        return 'set';
      });
    },

    async forgetSignIn(workspaceId, connectionId, version, settings, health = 'unchecked') {
      return locking(async (tx) => {
        const row = await lockedConnection(tx, workspaceId, connectionId);
        if (row === null || row.credentialVersion !== version) return { kind: 'changed' };
        const signIn = await letGo(tx, row);
        await tx
          .update(connections)
          .set({
            settings: JSON.stringify(settings),
            health,
            reconnectReason: null,
            ...COUNTED,
          })
          .where(here(workspaceId, connectionId));
        await tx
          .delete(connectionTools)
          .where(
            and(
              eq(connectionTools.workspaceId, workspaceId),
              eq(connectionTools.connectionId, connectionId),
            ),
          );
        return { kind: 'forgotten', signIn };
      });
    },

    async forgetPerson(workspaceId, personId) {
      return locking((tx) => forgetSignInsOf(tx, { workspaceId, personId }));
    },

    async insertSignIn(pending) {
      return locking(async (tx) => {
        const { workspaceId, connectionId } = pending;
        const row = await lockedConnection(tx, workspaceId, connectionId, 'key share');
        if (row === null) return 'not_found';
        const begun = {
          signInId: pending.signInId,
          authSessionId: pending.sessionId,
          url: pending.url,
          credentialVersion: pending.credentialVersion,
          settings: JSON.stringify(pending.settings),
          verifier: pending.verifier,
          clientSecret: pending.clientSecret,
          createdAt: new Date(pending.createdAt),
          expiresAt: new Date(pending.expiresAt),
        };
        await tx
          .insert(connectionSignIns)
          .values({ workspaceId, connectionId, personId: pending.personId, ...begun })
          .onConflictDoUpdate({
            target: [
              connectionSignIns.workspaceId,
              connectionSignIns.connectionId,
              connectionSignIns.personId,
            ],
            set: begun,
          });
        return 'kept';
      });
    },

    async takeSignIn(signInId, asking) {
      const [row] = await db
        .delete(connectionSignIns)
        .where(
          and(
            eq(connectionSignIns.signInId, signInId),
            eq(connectionSignIns.personId, asking.personId),
            eq(connectionSignIns.authSessionId, asking.sessionId),
          ),
        )
        .returning();
      return row ? pendingOf(row) : null;
    },

    async sweepSignIns(now) {
      const gone = await db
        .delete(connectionSignIns)
        .where(lt(connectionSignIns.expiresAt, new Date(now)))
        .returning({ id: connectionSignIns.signInId });
      return gone.length;
    },
  };
}
