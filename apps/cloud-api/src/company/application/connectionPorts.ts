import type {
  ConnectionHealth,
  Grant,
  McpSettings,
  McpTool,
  ReconnectReason,
  StoredConnection,
  ToolList,
} from '../domain/mcpConnections.js';
import type {
  ClientCredentialsOffer,
  NoClientCredentialsReason,
  SecretAuthMethod,
} from '../domain/mcpServiceAccount.js';
import type {
  ClientAuthMethod,
  NoSignInReason,
  OwnNoSignInReason,
  PendingSignIn,
  SignInOffer,
  SignInState,
  TokenLife,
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

/**
 * A sealed access token: when it came (null: kept before that was) and when it ends (null: not
 * said), and whose it is: the person whose sign-in
 * it is, or for a service account's the person who saved its credentials, whom it does not act as.
 */
export type StoredToken = StoredSecret & TokenLife & { grantedBy: string };

/** A connection's sealed secrets as they are now, each null when it has none. */
export type SignInSecrets = {
  /** An API key. */
  key: StoredSecret | null;
  /** A sign-in's access token, or the one a service account's credentials last gave. */
  access: StoredToken | null;
  refresh: StoredSecret | null;
  /** A service account's client secret, or that of a client the issuer registered for a sign-in. */
  clientSecret: (StoredSecret & { grantedBy: string }) | null;
};

/** What a connection acts with, as it is saved: a key, or a service account's credentials. */
export type CredentialToSave =
  | { kind: 'api_key'; key: StoredSecret }
  | {
      kind: 'client_credentials';
      clientSecret: StoredSecret;
      /** The token the credentials gave when they were checked, if they were. */
      token: (StoredSecret & TokenLife) | null;
    };

/**
 * What a sign-in or a refresh writes, each sealed for its row. A null `refresh` keeps the one held
 * on a refresh (the issuer did not rotate it), and keeps none on a sign-in.
 */
export type TokensToSave = {
  access: StoredSecret & TokenLife;
  refresh: StoredSecret | null;
  /** The person whose sign-in it is: who the connection acts as. */
  grantedBy: string;
};

/** A connection as one read finds it: its settings, health and sealed secrets together. */
export type SignInNow = {
  settings: McpSettings;
  health: ConnectionHealth;
  /** Its `credentialVersion`. */
  version: number;
  secrets: SignInSecrets;
};

/**
 * A sign-in, or a service account's credentials, the store really let go of: the connection's
 * settings as they were, and the secrets it deleted, read as they were deleted, so what is revoked
 * is exactly what is gone.
 */
export type ForgottenSignIn = {
  workspaceId: string;
  connectionId: string;
  settings: McpSettings;
  secrets: SignInSecrets;
};

/** A refresh's claim: the lease is its own, or another's; either way the connection as it is now. */
export type RefreshClaim =
  | ({ kind: 'claimed' } & SignInNow)
  | ({ kind: 'held' } & SignInNow)
  | { kind: 'not_found' };

/** What a claimed refresh began from: it saves only over these. Every save writes another sealed text. */
export type RefreshBase = {
  /** The refresh's id, which holds the lease. */
  holder: string;
  url: string;
} & (
  | {
      kind: 'sign_in';
      issuer: string;
      /** The sealed refresh token it sent. */
      refresh: Sealed;
    }
  | {
      kind: 'service_account';
      /** The sealed client secret it sent, and the sealed token it replaces. */
      clientSecret: Sealed;
      access: Sealed | null;
    }
);

/** What a check found, as it is saved: the tools it read, or the health a failure leaves. */
export type CheckOutcome = {
  tools: Omit<ToolList, 'liveHash'> | null;
  health: ConnectionHealth;
  reason: ReconnectReason | null;
};

/**
 * Where connections are kept: each with its secret, its grants and the tools it listed. Every
 * method is scoped to a workspace, but for the sweep of expired sign-ins and a pending sign-in's
 * taking, by its unguessable id. A change to a connection that is not there answers `not_found`;
 * none of them throws for it.
 *
 * Every change of a sign-in locks the connection's own row first (`FOR NO KEY UPDATE`, which lets
 * rows that point at it be added meanwhile), then its secrets, for as long as the change takes and
 * no longer: no method waits on the network. A wait for a lock is bounded, and a deadlock is tried
 * again.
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
    secret: CredentialToSave | null;
    grants: Grant[];
  }): Promise<'inserted' | 'name_taken'>;
  /**
   * Changes the name shown, and how a connection with a key reaches its server, with the new key if
   * one came (`secret`, and who entered it). `settings` or `secret` is written only while the
   * connection's `credentialVersion` is `version` (`changed` otherwise), and counts one more.
   */
  updateMcp(
    workspaceId: string,
    connectionId: string,
    change: {
      displayName?: string;
      version?: number;
      settings?: McpSettings;
      secret?: StoredSecret & { grantedBy: string };
    },
  ): Promise<'updated' | 'changed' | 'not_found'>;
  /**
   * Replaces what a connection acts with, in one transaction, only while its `credentialVersion` is
   * `version`: its settings, every secret it had, its health and, when the check listed them, its
   * tools. Answers what went (`replaced`), so its tokens are revoked.
   */
  replaceCredential(
    workspaceId: string,
    connectionId: string,
    change: {
      version: number;
      settings: McpSettings;
      credential: CredentialToSave;
      /** Who replaced it. */
      grantedBy: string;
      outcome: CheckOutcome;
    },
  ): Promise<
    | { kind: 'replaced'; replaced: ForgottenSignIn | null }
    | { kind: 'changed' }
    | { kind: 'not_found' }
  >;
  /**
   * Saves what a check found, only while the connection's `credentialVersion` is still the one it
   * checked: one whose credentials were replaced meanwhile is left as it is.
   */
  saveCheck(
    workspaceId: string,
    connectionId: string,
    version: number,
    outcome: CheckOutcome,
  ): Promise<void>;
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
  /**
   * Forgets the tool list a connection's server gave, as when the connection moved to another
   * address, only while its `credentialVersion` is still `version`.
   */
  forgetTools(workspaceId: string, connectionId: string, version: number): Promise<void>;
  /** The tool lists read so far, by connection id. A row that does not parse is left out. */
  toolLists(workspaceId: string): Promise<Map<string, ToolList>>;
  /**
   * Sets its health, and forgets why it needed reconnecting once it does not. One whose person left
   * (`reconnectReason`) keeps `needs_reconnect` until someone signs in again, whatever a Check that
   * began before says.
   */
  setHealth(workspaceId: string, connectionId: string, health: ConnectionHealth): Promise<void>;
  /** The connection with its secret, grants, tools and calls; with the sign-in that went, if any. */
  remove(
    workspaceId: string,
    connectionId: string,
  ): Promise<{ kind: 'removed'; signIn: ForgottenSignIn | null } | { kind: 'not_found' }>;
  /** Who each of the workspace's signed-in connections acts as: its access token's `granted_by`. */
  signedInAs(workspaceId: string): Promise<Map<string, string>>;
  /** A connection's settings, health and sign-in's secrets, as one read. Null when it is not there. */
  signInNow(workspaceId: string, connectionId: string): Promise<SignInNow | null>;
  /**
   * Finishes a sign-in, in one transaction: the connection's settings (its sign-in), its tokens
   * and client secret in place of whatever it had (`replaced`), and what its server said to it
   * (`outcome`), or its health `unchecked` where that is null; only
   * while the connection is at `settings.url`, the address the sign-in was for, with the
   * `credentialVersion` it began at (`version`), under its row's lock (`not_found` otherwise: one
   * that moved, or whose credentials were replaced, meanwhile keeps them and gets no token).
   */
  saveSignIn(
    workspaceId: string,
    connectionId: string,
    change: {
      version: number;
      settings: McpSettings;
      tokens: TokensToSave;
      clientSecret: StoredSecret | null;
      outcome?: CheckOutcome | null;
    },
  ): Promise<{ kind: 'saved'; replaced: ForgottenSignIn | null } | { kind: 'not_found' }>;
  /**
   * Claims the lease to refresh a connection's tokens, for `seconds`, and answers the connection as
   * it is now, read with the claim: `held` while another refresh's lease has not ended. A lease
   * past its end is taken over.
   */
  claimRefresh(
    workspaceId: string,
    connectionId: string,
    lease: { holder: string; seconds: number },
  ): Promise<RefreshClaim>;
  /**
   * Writes a refresh's tokens and lets go of its lease, only while the connection still signs in
   * at the same address and issuer with the refresh token that was sent, or acts at the same
   * address as the service account whose secret was. A null `refresh` keeps the one held.
   *
   * - `superseded`: another refresh or sign-in saved first. So is a lease taken over by another,
   *   unless the service gave a new refresh token: the one sent may be spent, so the new one is
   *   kept, never lost.
   * - `forgotten`: the connection, or its sign-in, is gone or moved. Nothing is written.
   */
  saveRefresh(
    workspaceId: string,
    connectionId: string,
    base: RefreshBase,
    tokens: TokensToSave,
  ): Promise<'saved' | 'superseded' | 'forgotten'>;
  /** Lets go of a refresh's lease, if it is still its own. */
  releaseRefresh(workspaceId: string, connectionId: string, holder: string): Promise<void>;
  /**
   * Sets a connection `needs_reconnect`, for `reason` where one is to be said, only while what it
   * acts with is still what was seen: its `credentialVersion`, and its access token (null for
   * none). One signed in to, refreshed or given other credentials since is left as it is.
   */
  needsReconnect(
    workspaceId: string,
    connectionId: string,
    seen: { version: number; access: Sealed | null },
    reason: ReconnectReason | null,
  ): Promise<'set' | 'changed'>;
  /**
   * Moves a connection to `settings` (another address, or with nothing to act with), in one
   * transaction: its secrets and its tools go, and its health is `health`, `unchecked` unless said.
   * Answers what went, if anything; `changed` when its `credentialVersion` is no longer `version`.
   */
  forgetSignIn(
    workspaceId: string,
    connectionId: string,
    version: number,
    settings: McpSettings,
    health?: 'unchecked' | 'needs_reconnect',
  ): Promise<{ kind: 'forgotten'; signIn: ForgottenSignIn | null } | { kind: 'changed' }>;
  /**
   * Forgets every sign-in of a person who left the workspace (`leaveWorkspace` does the same in
   * the leaving's own transaction): each connection that acted as them is `needs_reconnect`,
   * `person_left`, and their sign-ins begun there go. A key or a service account someone entered
   * acts as no person, and stays when they leave. Answers the sign-ins that went.
   */
  forgetPerson(workspaceId: string, personId: string): Promise<ForgottenSignIn[]>;
  /** Keeps a sign-in begun, in place of one the same person began to the same connection. */
  insertSignIn(pending: PendingSignIn): Promise<'kept' | 'not_found'>;
  /**
   * Takes a sign-in begun, once, by its id, only for the person and the session it began in: the
   * first ask gets it, and it is gone. Null when none is theirs.
   */
  takeSignIn(
    signInId: string,
    asking: { personId: string; sessionId: string },
  ): Promise<PendingSignIn | null>;
  /** Forgets every workspace's sign-ins that expired before `now`. Answers how many. */
  sweepSignIns(now: string): Promise<number>;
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

/** Makes an agent's relay token, and hashes one the relay presents. It never logs. */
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
 * Where the relay tokens of runs' agents are kept: each by its hash, never the token, one per agent
 * of a session, with the servers that agent was given. Every method throws when the database does not answer.
 */
export type RelayTokenStore = {
  /**
   * Keeps the tokens of a run's agents by their hashes, all of them or none. A second token for one
   * agent of a session throws: one each.
   */
  insert(tokens: ReadonlyArray<{ run: RelayRun; tokenHash: string }>): Promise<void>;
  /** What the token that hashes to `tokenHash` reaches, or null: none, or a row that does not parse. */
  findByHash(tokenHash: string): Promise<RelayRun | null>;
  /**
   * What these sessions' tokens reach, one per agent, whoever's, in no order. A row that does not
   * parse is left out.
   */
  findForSessions(sessionIds: readonly string[]): Promise<RelayRun[]>;
};

/**
 * What the relay's internal door said of a server it was asked to read: its tools, with the hash
 * of their canonical JSON; why it could not (`message` is the relay's words, which may quote the
 * server, so they are never logged); or that the relay itself did not answer.
 */
export type ProbeAnswer =
  | { kind: 'tools'; tools: McpTool[]; toolsHash: string }
  /** `unauthorized`: the server answered 401, so it takes this key or token no more. */
  | {
      kind: 'unreachable' | 'unauthorized' | 'refused' | 'not_mcp' | 'too_large';
      message: string;
    }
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
  | { kind: 'none'; reason: Exclude<NoSignInReason, OwnNoSignInReason> }
  | RelayDown;

/** Whether the relay found that a server takes a client id and secret, or why not. */
export type ClientCredentialsAnswer =
  | ({ kind: 'offered' } & ClientCredentialsOffer)
  | { kind: 'none'; reason: NoClientCredentialsReason };

/** What the relay found of each way a server may be connected (`/internal/oauth/options`). */
export type OptionsAnswer =
  | {
      kind: 'options';
      signIn: Exclude<DiscoverAnswer, RelayDown>;
      clientCredentials: ClientCredentialsAnswer;
    }
  | RelayDown;

/** A client as it says who it is at a token or revocation endpoint. */
export type ClientIdentity = {
  clientId: string;
  clientSecret: string | null;
  authMethod: ClientAuthMethod;
};

/**
 * A refusal by the relay's code for the error alone (`other` where there was no error: a page in the
 * way), or the service did not answer, or said to try later.
 */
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
  /** `discover`'s answer, and whether the server takes a client id and secret, from one reading. */
  options(url: string): Promise<OptionsAnswer>;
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
  /** A service account's token. It never comes with a refresh token. */
  clientCredentials(input: {
    clientId: string;
    clientSecret: string;
    authMethod: SecretAuthMethod;
    tokenEndpoint: string;
    resource: string;
    scope: string | null;
  }): Promise<TokensAnswer>;
  /** Best-effort: whether the service said the token is gone. */
  revoke(
    input: ClientIdentity & {
      revocationEndpoint: string;
      token: string;
      tokenKind: 'access_token' | 'refresh_token';
    },
  ): Promise<boolean>;
};

/** Waits, until `signal` ends the wait early. Application code reaches no timer of its own. */
export type Waits = { wait(ms: number, signal?: AbortSignal): Promise<void> };

/** Runs a task once the answer that called for it is sent. It never throws. */
export type Later = (task: () => Promise<void>) => void;

/**
 * Whether two hosts are one site: one registrable domain (by the Public Suffix List, its private
 * part too, so two customers of one hosting service are two sites), or the very same host.
 */
export type SameSite = (a: string, b: string) => boolean;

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
