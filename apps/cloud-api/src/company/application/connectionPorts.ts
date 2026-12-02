import type {
  ConnectionHealth,
  Grant,
  McpSettings,
  McpTool,
  StoredConnection,
  ToolList,
} from '../domain/mcpConnections.js';
import type {
  ClientAuthMethod,
  NoSignInReason,
  PendingSignIn,
  SignInOffer,
  SignInState,
} from '../domain/mcpSignIn.js';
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

/** A sign-in's sealed access token: whose sign-in it is, and when it ends (null: not said). */
export type StoredToken = StoredSecret & { expiresAt: string | null; grantedBy: string };

/** A signed-in connection's sealed secrets as they are now, each null when it has none. */
export type SignInSecrets = {
  access: StoredToken | null;
  refresh: StoredSecret | null;
  /** The secret of a client the issuer registered for it. */
  clientSecret: StoredSecret | null;
};

/**
 * What a sign-in or a refresh writes, each sealed for its row. A null `refresh` keeps the one held
 * on a refresh (the issuer did not rotate it), and keeps none on a sign-in.
 */
export type TokensToSave = {
  access: StoredSecret;
  accessExpiresAt: string | null;
  refresh: StoredSecret | null;
  /** The person whose sign-in it is: who the connection acts as. */
  grantedBy: string;
};

/**
 * Where connections are kept: each with its secret, its grants and the tools it listed. Every
 * method is scoped to a workspace. A change to a connection that is not there answers
 * `not_found`; none of them throws for it.
 */
export type ConnectionStore = {
  listMcp(workspaceId: string): Promise<StoredConnection[]>;
  findMcp(workspaceId: string, connectionId: string): Promise<StoredConnection | null>;
  /**
   * One transaction: the connection, its key (none for one that signs in) and its grants.
   * `name_taken` when the name is in use in its scope.
   */
  insertMcp(row: {
    connection: StoredConnection;
    secret: StoredSecret | null;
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
  /** Who each of the workspace's signed-in connections acts as: its access token's `granted_by`. */
  signedInAs(workspaceId: string): Promise<Map<string, string>>;
  /** A signed-in connection's sealed tokens and client secret, as they are now. */
  signInSecrets(workspaceId: string, connectionId: string): Promise<SignInSecrets>;
  /**
   * Finishes a sign-in, in one transaction: the connection's settings (its sign-in), its tokens
   * and client secret in place of any it had, and its health `unchecked`; only while the
   * connection is still at `settings.url`, the address the sign-in was for, under its row's lock
   * (`not_found` otherwise: one that moved meanwhile keeps its new address and gets no token).
   */
  saveSignIn(
    workspaceId: string,
    connectionId: string,
    change: { settings: McpSettings; tokens: TokensToSave; clientSecret: StoredSecret | null },
  ): Promise<'saved' | 'not_found'>;
  /**
   * Refreshes once (`REFRESH_BEFORE_SECONDS`): takes the connection's token rows `for update`, so
   * every other refresh of it waits, hands `work` the secrets as they are now (another may have
   * refreshed meanwhile), writes what it says to save, and commits before answering, so a token is
   * saved before it is used. `not_found` when the connection is not there.
   */
  refreshing<T>(
    workspaceId: string,
    connectionId: string,
    work: (held: SignInSecrets) => Promise<{ save: TokensToSave | null; result: T }>,
  ): Promise<T | 'not_found'>;
  /** Forgets a connection's sign-in: its tokens and client secret go, and its settings become these. */
  forgetSignIn(workspaceId: string, connectionId: string, settings: McpSettings): Promise<void>;
  /** Keeps a sign-in begun, and forgets those of the workspace that expired before `now`. */
  insertSignIn(pending: PendingSignIn, now: string): Promise<void>;
  /** Takes a sign-in begun, once: the first ask gets it, and it is gone. Null when none. */
  takeSignIn(workspaceId: string, signInId: string): Promise<PendingSignIn | null>;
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

/**
 * Where a run's relay token is kept: by its hash, never the token, one per session, with the
 * servers the run was given. Every method throws when the database does not answer.
 */
export type RelayTokenStore = {
  /** Keeps a run's token by its hash. A second token for one session throws: one per run. */
  insert(run: RelayRun, tokenHash: string): Promise<void>;
  /** The run whose token hashes to `tokenHash`, or null: none, or a row whose servers do not parse. */
  findByHash(tokenHash: string): Promise<RelayRun | null>;
  /** The runs of these sessions, whoever's, in no order. A row whose servers do not parse is left out. */
  findForSessions(sessionIds: readonly string[]): Promise<RelayRun[]>;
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

/** The relay's internal door did not answer as it should: nothing is known. */
export type RelayDown = { kind: 'relay_unavailable' };

/** What the relay found of a server's sign-in (`/internal/oauth/discover`). */
export type DiscoverAnswer =
  | ({ kind: 'sign_in' } & SignInOffer)
  | { kind: 'none'; reason: Exclude<NoSignInReason, 'no_client'> }
  | RelayDown;

/** A client as it says who it is at a token or revocation endpoint. */
export type ClientIdentity = {
  clientId: string;
  clientSecret: string | null;
  authMethod: ClientAuthMethod;
};

/** A refusal by an OAuth error's code alone, or the service said to try later. */
export type OAuthFailure = { kind: 'refused'; code: string } | { kind: 'unavailable' } | RelayDown;

export type RegisterAnswer =
  | {
      kind: 'registered';
      clientId: string;
      clientSecret: string | null;
      authMethod: ClientAuthMethod;
    }
  | OAuthFailure;

export type TokensAnswer =
  | { kind: 'tokens'; accessToken: string; refreshToken: string | null; expiresIn: number | null }
  | OAuthFailure;

/**
 * The relay's internal door's sign-in routes, which make every request of a sign-in: the app never
 * connects to a server or its authorization server itself. Each answers `relay_unavailable`
 * rather than throwing when the relay does not answer as it should, and never logs a secret.
 */
export type RelaySignIn = {
  discover(url: string): Promise<DiscoverAnswer>;
  register(input: {
    registrationEndpoint: string;
    redirectUri: string;
    clientName: string;
    clientUri: string;
    authMethod: ClientAuthMethod;
    scope: string | null;
  }): Promise<RegisterAnswer>;
  exchange(
    input: ClientIdentity & {
      tokenEndpoint: string;
      code: string;
      codeVerifier: string;
      redirectUri: string;
      resource: string;
    },
  ): Promise<TokensAnswer>;
  refresh(
    input: ClientIdentity & { tokenEndpoint: string; refreshToken: string; resource: string },
  ): Promise<TokensAnswer>;
  /** Best-effort: whether the service said the token is gone. */
  revoke(
    input: ClientIdentity & {
      revocationEndpoint: string;
      token: string;
      tokenKind: 'access_token' | 'refresh_token';
    },
  ): Promise<boolean>;
};

/** A sign-in's state, signed so the callback reads back only what the app signed. */
export type SignInStateSigner = {
  sign(state: SignInState): string;
  /** The state, or null for a text the app did not sign, or of another shape. */
  read(token: string): SignInState | null;
};

/** PKCE (RFC 7636) and a sign-in's id: random, from `node:crypto`. */
export type SignInRandom = {
  /** A new verifier, 32 random bytes in base64url (43 letters), and its S256 challenge. */
  pkce(): { verifier: string; challenge: string };
  /** A new pending sign-in's id: 32 random bytes in base64url. */
  signInId(): string;
};
