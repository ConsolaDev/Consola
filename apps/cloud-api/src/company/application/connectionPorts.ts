import type {
  ConnectionHealth,
  Grant,
  McpSettings,
  StoredConnection,
  ToolList,
} from '../domain/mcpConnections.js';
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
  noteLiveHash(
    workspaceId: string,
    connectionId: string,
    liveHash: string,
    seenAt: string,
  ): Promise<void>;
  /** The tool lists read so far, by connection id. A row that does not parse is left out. */
  toolLists(workspaceId: string): Promise<Map<string, ToolList>>;
  setHealth(workspaceId: string, connectionId: string, health: ConnectionHealth): Promise<void>;
  /** The connection with its secret, grants, tools and calls. */
  remove(workspaceId: string, connectionId: string): Promise<'removed' | 'not_found'>;
};
