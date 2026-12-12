import type {
  ConnectionHealth,
  Grant,
  McpSettings,
  McpTool,
  StoredConnection,
  ToolList,
} from '../domain/mcpConnections.js';
import type { McpCallRecord, RelayRun } from '../domain/relay.js';
import type { Sealed } from '../domain/slack.js';

/**
 * Seals a secret to the row that holds it, and names the key it used. The binding (see
 * `sealBinding`) is authenticated with the text, so a sealed value copied to another row, or
 * opened under another key, opens to nothing. It never logs.
 */
export type BoundSealer = {
  /** The first 16 hex characters of the key's SHA-256: which key sealed a text. */
  readonly keyId: string;
  seal(secret: string, binding: string): Sealed;
  /** The secret, or null: another key or binding, a changed text, or a text not in this format. */
  open(sealed: Sealed, binding: string): string | null;
};

/** A connection's sealed secret and the key that sealed it. */
export type StoredSecret = { sealed: Sealed; keyId: string };

/**
 * Where connections are kept: each with its secret, its grants and the tools it listed. Every
 * method is scoped to a workspace. A change to a connection that is not there answers
 * `not_found`; none of them throws for it.
 */
export type ConnectionStore = {
  listMcp(workspaceId: string): Promise<StoredConnection[]>;
  findMcp(workspaceId: string, connectionId: string): Promise<StoredConnection | null>;
  /** One transaction: the connection, its secret and its grants. `name_taken` when the name is in use in its scope. */
  insertMcp(row: {
    connection: StoredConnection;
    secret: StoredSecret;
    grants: Grant[];
  }): Promise<'inserted' | 'name_taken'>;
  updateMcp(
    workspaceId: string,
    connectionId: string,
    change: { displayName?: string; settings?: McpSettings; secret?: StoredSecret },
  ): Promise<'updated' | 'not_found'>;
  replaceGrants(
    workspaceId: string,
    connectionId: string,
    grants: Grant[],
  ): Promise<'replaced' | 'not_found'>;
  /** Every grant of the workspace's connections. */
  grants(workspaceId: string): Promise<Grant[]>;
  secretOf(workspaceId: string, connectionId: string): Promise<StoredSecret | null>;
  saveTools(
    workspaceId: string,
    connectionId: string,
    list: Omit<ToolList, 'liveHash'>,
  ): Promise<void>;
  /**
   * Notes the tool list a server gave live, as one conditional update: only when `seenAt` is later
   * than both the checked list's `readAt` and the live note already kept. An equal hash is noted
   * too, which clears a "changed" when a server's tools change back.
   */
  noteLiveHash(
    workspaceId: string,
    connectionId: string,
    liveHash: string,
    seenAt: string,
  ): Promise<void>;
  /** Forgets the tool list a connection's server gave, as when the connection moved to another address. */
  forgetTools(workspaceId: string, connectionId: string): Promise<void>;
  /** The tool lists read so far, by connection id. A row that does not parse is left out. */
  toolLists(workspaceId: string): Promise<Map<string, ToolList>>;
  setHealth(workspaceId: string, connectionId: string, health: ConnectionHealth): Promise<void>;
  /** The connection with its secret, grants, tools and calls. */
  remove(workspaceId: string, connectionId: string): Promise<'removed' | 'not_found'>;
  /**
   * Keeps calls agents made through the relay, and notes the live tool lists they carried
   * (`noteLiveHash`'s rule), in one transaction: all or none, so a report sent again after a
   * failure never records its calls twice. A call whose connection is not there fails the whole
   * write (its foreign key): the caller drops those first.
   */
  recordCalls(calls: readonly McpCallRecord[], notes?: readonly LiveHashNote[]): Promise<void>;
};

/** A live tool list's hash, as one connection's server gave it when a call started. */
export type LiveHashNote = {
  workspaceId: string;
  connectionId: string;
  liveHash: string;
  seenAt: string;
};

/** Makes a run's relay token, and hashes one the relay presents. It never logs. */
export type RelayTokens = {
  /**
   * A new token, 32 random bytes and a 16-byte tag of them under the relay's secret, in
   * base64url (64 letters), and its hash: only the hash is kept.
   */
  mint(): { token: string; hash: string };
  /** A token's SHA-256, in hex. */
  hashOf(token: string): string;
};

/** A session's pinned GitHub installation/repository and sealed installation token kept on `relay_token`. */
export type RelayGitCredential = {
  installationId: number;
  repositoryId: number;
  tokenSealed: Sealed;
  tokenExpiresAt: number;
};

/**
 * Where a session's relay token is kept: by its hash, never the token, one per session, with the
 * servers a run was given and any pinned git credential. Every method throws when the database
 * does not answer.
 */
export type RelayTokenStore = {
  /** Keeps a session's token by its hash. A second token for one session throws: one per session. */
  insert(run: RelayRun, tokenHash: string): Promise<void>;
  /**
   * Keeps a session's token by its hash, replacing any existing row for `(workspaceId, sessionId)`:
   * used when a session claim mints or re-mints its relay token (for example after rotating
   * `SESSION_SECRETS_KEY`).
   */
  upsert(run: RelayRun, tokenHash: string): Promise<void>;
  /** The row whose token hashes to `tokenHash`, or null: none, or a row whose servers do not parse. */
  findByHash(tokenHash: string): Promise<RelayRun | null>;
  /** The row for one session in its workspace, or null when none exists or its servers do not parse. */
  findForSession(workspaceId: string, sessionId: string): Promise<RelayRun | null>;
  /** The rows of these sessions, whoever's, in no order. A row whose servers do not parse is left out. */
  findForSessions(sessionIds: readonly string[]): Promise<RelayRun[]>;
  /** Keeps the session's pinned GitHub installation/repository and last sealed git token on its row. */
  saveGitCredential(
    workspaceId: string,
    sessionId: string,
    credential: RelayGitCredential,
  ): Promise<void>;
};

/**
 * What the relay's internal door said of a server it was asked to read: its tools, with the hash
 * of their canonical JSON; why it could not (`message` is the relay's words, which may quote the
 * server, so they are never logged); or that the relay itself did not answer.
 */
export type ProbeAnswer =
  | { kind: 'tools'; tools: McpTool[]; toolsHash: string }
  | { kind: 'unreachable' | 'refused' | 'not_mcp' | 'too_large'; message: string }
  | { kind: 'relay_unavailable' };

/**
 * The relay's internal door, which connects to a server with the credential it is handed and
 * lists its tools: cloud-api never connects to an address a customer typed. It answers
 * `relay_unavailable` rather than throwing when the relay does not answer.
 */
export type RelayProbe = {
  probe(input: { url: string; headers: Record<string, string> }): Promise<ProbeAnswer>;
};
