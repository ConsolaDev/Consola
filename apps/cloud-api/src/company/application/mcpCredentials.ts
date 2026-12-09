import { sealBinding } from '../domain/mcpConnections.js';
import type { ReconnectReason, StoredConnection } from '../domain/mcpConnections.js';
import type { ServiceAccountSettings } from '../domain/mcpServiceAccount.js';
import {
  CHECK_WAITS_MS,
  REFRESH_FAILED_SECONDS,
  REFRESH_LEASE_SECONDS,
  REFRESH_LOOK_MS,
  REFRESH_SAVES_MS,
  REFUSED_AGAIN_SECONDS,
  RUN_WAITS_MS,
  tokenFresh,
} from '../domain/mcpSignIn.js';
import type { ConfiguredClient, OAuthSettings, TokenLife } from '../domain/mcpSignIn.js';
import type { Sealed } from '../domain/slack.js';
import type {
  BoundSealer,
  ClientIdentity,
  ConnectionStore,
  ForgottenSignIn,
  RefreshBase,
  RefreshClaim,
  RelaySignIn,
  SignInNow,
  StoredSecret,
  TokensAnswer,
  TokensToSave,
  Waits,
} from './connectionPorts.js';
import type { Clock, Ids, Log } from './ports.js';

/*
 * What a call to an MCP server carries (CON-270): an API key, opened; a signed-in connection's
 * access token, refreshed when it is close to its end; or a service account's, got with its client
 * id and secret and renewed the same way, at the token address kept with the connection and no
 * other. Nothing here logs a secret: a log line names ids alone.
 *
 * A refresh (a service account's new token is one too) asks the service once and is saved before it is used (the integrations design §4.7),
 * and no database connection or lock is held while the service answers:
 *
 * 1. It claims a short lease on the connection (`claimRefresh`), and reads with it the address,
 *    the issuer, the client and the refresh token it will use.
 * 2. It asks the service, through the relay, holding nothing.
 * 3. It saves what came back (`saveRefresh`), only over the address, issuer and refresh token it
 *    began from, and lets the lease go. Only then is the new token used.
 *
 * In one process, every caller of a connection as it is now (its `credentialVersion`) shares one
 * refresh, and none gets a token of another version: what it acted with before, or since. A caller
 * that has waited long enough is told nothing is known, and the refresh goes on, so its tokens are
 * saved for the next ask. Another process sees the lease and looks again until the token is there. A process that died
 * leaves a lease that ends by itself. A service that could not be reached is not asked again for a
 * few seconds.
 */

export type McpCredentialPorts = {
  store: ConnectionStore;
  /** Null without `CONNECTION_SECRETS_KEY`: then nothing opens. */
  sealer: BoundSealer | null;
  /** The relay's sign-in routes, or null with no relay: then no token is refreshed or revoked. */
  relay: RelaySignIn | null;
  /** The clients registered by hand (`MCP_OAUTH_CLIENTS`), each bound to its issuer. */
  configured: readonly ConfiguredClient[];
  clock: Clock;
  /** A refresh's id, which holds its lease. */
  ids: Ids;
  waits: Waits;
  log: Log;
};

/**
 * What a connection's calls carry: its key or access token (`secret`, for `credentialHeaders`), and
 * for a token the sealed text it was opened from (`sealed`, null for a key), which tells it from any
 * saved since, and when it ends (null: not said, or a key); that it needs reconnecting, and why, in words for a log line (a key that does not open, no
 * sign-in, a refresh refused, or its health says so already); or that nothing is known now
 * (`unavailable`: no key to open with, the relay or the service did not answer a refresh in time,
 * or the connection moved since it was read), with whether it was the token address that did not
 * answer (`at`).
 */
export type Credential =
  | { kind: 'secret'; secret: string; sealed: Sealed | null; expiresAt: string | null }
  | { kind: 'needs_reconnect'; why: string }
  | { kind: 'unavailable'; at?: 'token_address' };

/**
 * A refresh's end, as every caller that shares it reads it: the `credentialVersion` its token is of,
 * which no two sign-ins, keys, service accounts or addresses share.
 */
type Refreshed = { credential: Credential; version: number | null };

/**
 * The relay's code for an answer with no error in it: a page in the way (HTML, a bare 403 or 404),
 * which says nothing of what was sent. An error in words OAuth does not name is `other_error`, a
 * refusal. (An older relay says `other` of both: what it refused is asked again.)
 */
const PAGE_IN_THE_WAY = 'other';

/** What a token address said, where a page in the way has not answered at all. */
const answered = (answer: TokensAnswer): TokensAnswer =>
  answer.kind === 'refused' && answer.code === PAGE_IN_THE_WAY ? { kind: 'unavailable' } : answer;

/** Why a connection needs reconnecting once its server answers 401 to its token. */
const SERVER_REFUSED = 'its server refused its token.';

/** A service account's token as its token address gave it, or why there is none. */
export type ServiceToken =
  | ({ kind: 'token'; token: string } & TokenLife)
  /** It refused the client id, the secret or the scopes, with the relay's code for the error. */
  | { kind: 'refused'; code: string }
  /** It did not answer, or a page in the way did: nothing is known. */
  | { kind: 'unavailable' }
  /** The relay did not, so nothing was asked of it. */
  | { kind: 'relay_unavailable' };

const UNAVAILABLE = { kind: 'unavailable' } as const;
const TOKEN_UNREACHABLE = { kind: 'unavailable', at: 'token_address' } as const;
const reconnect = (why: string) => ({ kind: 'needs_reconnect', why }) as const;
const secretOf = (secret: string, sealed: Sealed | null, expiresAt: string | null) =>
  ({ kind: 'secret', secret, sealed, expiresAt }) as const;

const isoOf = (seconds: number): string => new Date(seconds * 1000).toISOString();

/** The life of a token asked for at `nowSeconds` that lives `expiresIn` seconds (null: not said). */
export const lifeOf = (nowSeconds: number, expiresIn: number | null): TokenLife => ({
  issuedAt: isoOf(nowSeconds),
  expiresAt: expiresIn === null ? null : isoOf(nowSeconds + expiresIn),
});

/** A token to revoke, by what it is. */
export type RevokedToken = { token: string; tokenKind: 'access_token' | 'refresh_token' };

export function createMcpCredentials(ports: McpCredentialPorts) {
  const { store } = ports;
  /** The refreshes under way in this process, one per connection, which its callers share. */
  const refreshes = new Map<string, Promise<Refreshed>>();
  /**
   * The tokens got because the one before was refused, by their sealed text, and until when one
   * refused in turn says the credentials are no good. Kept by this process alone: another, or a
   * restart, gets one token more before it says so.
   */
  const gotAfterRefusal = new Map<string, number>();
  /**
   * The refreshes that just could not reach the service, by the sealed text each began from: until
   * when it is not asked again, and what it came to.
   */
  const failed = new Map<string, { until: number; credential: Credential }>();

  /** A refresh that came to nothing: the service, or the relay before it, did not answer. */
  function unreached(sent: Sealed, answer: 'unavailable' | 'relay_unavailable'): Credential {
    const credential = answer === 'unavailable' ? TOKEN_UNREACHABLE : UNAVAILABLE;
    failed.set(sent, { until: ports.clock.nowSeconds() + REFRESH_FAILED_SECONDS, credential });
    return credential;
  }

  const about = (at: { workspaceId: string; connectionId: string }) =>
    `MCP connection ${at.connectionId} (workspace ${at.workspaceId})`;

  const open = (
    sealer: BoundSealer,
    at: { workspaceId: string; connectionId: string },
    secret: StoredSecret | null,
    purpose: 'api_token' | 'access_token' | 'refresh_token' | 'client_secret',
  ): string | null =>
    secret === null
      ? null
      : sealer.open(secret.sealed, sealBinding(at.workspaceId, at.connectionId, purpose));

  /**
   * The client a signed-in connection says it is at its issuer: Consola's metadata document's
   * address, the client registered by hand for that very issuer (by its id, so a client that
   * changed in the configuration is not taken for it), or the one the issuer registered, whose
   * secret is sealed for the connection. Null when it cannot say: the configuration lost it, or its
   * secret does not open.
   */
  function clientOf(
    sealer: BoundSealer,
    at: { workspaceId: string; connectionId: string },
    oauth: OAuthSettings,
    clientSecret: StoredSecret | null,
  ): ClientIdentity | null {
    const { client } = oauth;
    if (client.kind === 'metadata_document') {
      return { clientId: client.clientId, clientSecret: null, authMethod: 'none' };
    }
    if (client.kind === 'configured') {
      const configured = ports.configured.find(
        (each) => each.issuer === oauth.issuer && each.clientId === client.clientId,
      );
      return configured === undefined
        ? null
        : {
            clientId: configured.clientId,
            clientSecret: configured.clientSecret,
            authMethod: configured.authMethod,
          };
    }
    if (client.authMethod === 'none') {
      return { clientId: client.clientId, clientSecret: null, authMethod: 'none' };
    }
    const secret = open(sealer, at, clientSecret, 'client_secret');
    return secret === null
      ? null
      : { clientId: client.clientId, clientSecret: secret, authMethod: client.authMethod };
  }

  /**
   * The client a service account says it is at its token address, or null when its secret does not
   * open.
   */
  function serviceClientOf(
    sealer: BoundSealer,
    at: { workspaceId: string; connectionId: string },
    service: ServiceAccountSettings,
    clientSecret: StoredSecret | null,
  ): {
    clientId: string;
    clientSecret: string;
    authMethod: ServiceAccountSettings['authMethod'];
  } | null {
    const secret = open(sealer, at, clientSecret, 'client_secret');
    return secret === null
      ? null
      : { clientId: service.clientId, clientSecret: secret, authMethod: service.authMethod };
  }

  /** Asks a service account's token address for a token, once. Never throws. */
  async function tokenFor(
    service: ServiceAccountSettings,
    clientSecret: string,
  ): Promise<ServiceToken> {
    if (ports.relay === null) return { kind: 'relay_unavailable' };
    const asked = ports.clock.nowSeconds();
    let answer: TokensAnswer;
    try {
      answer = answered(
        await ports.relay.clientCredentials({
          clientId: service.clientId,
          clientSecret,
          authMethod: service.authMethod,
          tokenEndpoint: service.tokenEndpoint,
          resource: service.resource,
          scope: service.scope,
        }),
      );
    } catch {
      answer = { kind: 'relay_unavailable' };
    }
    if (answer.kind !== 'tokens') return answer;
    return { kind: 'token', token: answer.accessToken, ...lifeOf(asked, answer.expiresIn) };
  }

  /** Revokes each token as far as the service answers (RFC 7009). Never throws. */
  async function revokeTokens(
    oauth: OAuthSettings,
    client: ClientIdentity,
    tokens: readonly RevokedToken[],
  ): Promise<void> {
    const { relay } = ports;
    const { revocationEndpoint } = oauth;
    if (relay === null || revocationEndpoint === null) return;
    for (const each of tokens) {
      try {
        await relay.revoke({ ...client, revocationEndpoint, ...each });
      } catch {
        // Best-effort: the tokens are forgotten here whatever the service says.
      }
    }
  }

  /**
   * The connection's token as `now` holds it, when it may be used as it is; null when it ends, or is
   * the one its server `refused`.
   */
  function usable(
    sealer: BoundSealer,
    at: { workspaceId: string; connectionId: string },
    now: SignInNow,
    refused: Sealed | null,
  ): Credential | null {
    const { access } = now.secrets;
    if (access === null || access.sealed === refused) return null;
    if (!tokenFresh(access, ports.clock.nowSeconds())) return null;
    const token = open(sealer, at, access, 'access_token');
    return token === null
      ? reconnect('its token does not open.')
      : secretOf(token, access.sealed, access.expiresAt);
  }

  /** Sets it `needs_reconnect` while what it acts with is still what was seen, and says so once. */
  async function stopped(
    at: { workspaceId: string; connectionId: string },
    now: Pick<SignInNow, 'version'> & { secrets: Pick<SignInNow['secrets'], 'access'> },
    why: string,
    reason: ReconnectReason | null = null,
  ): Promise<Credential> {
    const seen = { version: now.version, access: now.secrets.access?.sealed ?? null };
    const set = await store.needsReconnect(at.workspaceId, at.connectionId, seen, reason);
    // Signed in to, or refreshed, by someone else meanwhile: the next ask reads what they saved.
    if (set === 'changed') return UNAVAILABLE;
    ports.log.warn(`${about(at)} needs reconnecting: ${why}`, {
      workspaceId: at.workspaceId,
      connectionId: at.connectionId,
    });
    return reconnect(why);
  }

  /** Saves a refresh, trying again when the database fails: a new refresh token is never dropped. */
  async function savedRefresh(
    at: { workspaceId: string; connectionId: string },
    base: RefreshBase,
    tokens: TokensToSave,
  ): Promise<'saved' | 'superseded' | 'forgotten' | 'failed'> {
    for (const pause of REFRESH_SAVES_MS) {
      if (pause > 0) await ports.waits.wait(pause);
      try {
        return await store.saveRefresh(at.workspaceId, at.connectionId, base, tokens);
      } catch {
        // Tried again: only the failure of the last is said.
      }
    }
    ports.log.error(`${about(at)}: the tokens of its refresh could not be saved.`, {
      workspaceId: at.workspaceId,
      connectionId: at.connectionId,
    });
    return 'failed';
  }

  /** A service account's new token, its lease claimed: asked for with its secret, saved, then used. */
  async function renewClaimed(
    sealer: BoundSealer,
    at: { workspaceId: string; connectionId: string },
    holder: string,
    now: Extract<RefreshClaim, { kind: 'claimed' }>,
    refused: Sealed | null,
  ): Promise<Credential> {
    const { access, clientSecret } = now.secrets;
    const { serviceAccount: service, url } = now.settings;
    if (service === null || clientSecret === null) {
      return stopped(at, now, 'it holds no client ID and secret.');
    }
    // Another process renewed it before this one claimed it: use what it saved.
    const saved = usable(sealer, at, now, refused);
    if (saved?.kind === 'secret') return saved;
    const client = serviceClientOf(sealer, at, service, clientSecret);
    if (client === null) return stopped(at, now, 'its client secret does not open.');
    const answer = await tokenFor(service, client.clientSecret);
    if (answer.kind === 'refused') {
      return stopped(
        at,
        now,
        `its token address refused its client ID and secret (${answer.code}).`,
        'credentials_refused',
      );
    }
    if (answer.kind !== 'token') {
      return unreached(clientSecret.sealed, answer.kind);
    }
    const token: StoredSecret & TokenLife = {
      sealed: sealer.seal(
        answer.token,
        sealBinding(at.workspaceId, at.connectionId, 'access_token'),
      ),
      keyId: sealer.keyId,
      issuedAt: answer.issuedAt,
      expiresAt: answer.expiresAt,
    };
    const outcome = await savedRefresh(
      at,
      {
        kind: 'service_account',
        holder,
        url,
        clientSecret: clientSecret.sealed,
        access: access?.sealed ?? null,
      },
      {
        access: token,
        refresh: null,
        grantedBy: clientSecret.grantedBy,
      },
    );
    switch (outcome) {
      case 'saved':
        return secretOf(answer.token, token.sealed, answer.expiresAt);
      case 'superseded': {
        const latest = await store.signInNow(at.workspaceId, at.connectionId);
        if (latest === null || latest.version !== now.version) return UNAVAILABLE;
        return usable(sealer, at, latest, refused) ?? UNAVAILABLE;
      }
      case 'forgotten':
        // Its credentials were replaced while it was asked: nothing keeps what came back. It is not
        // revoked, since the new credentials may be the same account's, given the same token.
        return UNAVAILABLE;
      case 'failed':
        return UNAVAILABLE;
    }
  }

  /** One refresh, its lease claimed: see the file's note. The lease is let go whatever it answers. */
  async function refreshClaimed(
    sealer: BoundSealer,
    relay: RelaySignIn,
    at: { workspaceId: string; connectionId: string },
    holder: string,
    now: Extract<RefreshClaim, { kind: 'claimed' }>,
    refused: Sealed | null,
  ): Promise<Credential> {
    if (now.settings.auth === 'client_credentials') {
      return renewClaimed(sealer, at, holder, now, refused);
    }
    const { secrets } = now;
    const { oauth, url } = now.settings;
    if (now.settings.auth !== 'oauth' || oauth === null || secrets.access === null) {
      return stopped(at, now, 'it holds no sign-in.');
    }
    // Another process refreshed it before this one claimed it: use what it saved.
    const saved = usable(sealer, at, now, refused);
    if (saved?.kind === 'needs_reconnect') return stopped(at, now, saved.why);
    if (saved !== null) return saved;
    const refreshToken = open(sealer, at, secrets.refresh, 'refresh_token');
    if (secrets.refresh === null || refreshToken === null) {
      return stopped(at, now, 'its sign-in ended, with no way to renew it.');
    }
    const client = clientOf(sealer, at, oauth, secrets.clientSecret);
    if (client === null) {
      return stopped(at, now, 'its client is no longer configured, or opens no more.');
    }
    const asked = ports.clock.nowSeconds();
    let answer: TokensAnswer;
    try {
      answer = answered(
        await relay.refresh({
          ...client,
          tokenEndpoint: oauth.tokenEndpoint,
          refreshToken,
          resource: oauth.resource,
        }),
      );
    } catch {
      answer = { kind: 'relay_unavailable' };
    }
    if (answer.kind === 'refused') {
      return stopped(at, now, `the service refused to renew its sign-in (${answer.code}).`);
    }
    if (answer.kind !== 'tokens') {
      return unreached(secrets.refresh.sealed, answer.kind);
    }
    const seal = (secret: string, purpose: 'access_token' | 'refresh_token'): StoredSecret => ({
      sealed: sealer.seal(secret, sealBinding(at.workspaceId, at.connectionId, purpose)),
      keyId: sealer.keyId,
    });
    const { accessToken, refreshToken: rotated } = answer;
    const access = { ...seal(accessToken, 'access_token'), ...lifeOf(asked, answer.expiresIn) };
    const outcome = await savedRefresh(
      at,
      {
        kind: 'sign_in',
        holder,
        url,
        issuer: oauth.issuer,
        refresh: secrets.refresh.sealed,
      },
      {
        access,
        refresh: rotated === null ? null : seal(rotated, 'refresh_token'),
        // A refresh renews the same person's sign-in.
        grantedBy: secrets.access.grantedBy,
      },
    );
    switch (outcome) {
      case 'saved':
        return secretOf(accessToken, access.sealed, access.expiresAt);
      case 'superseded': {
        const latest = await store.signInNow(at.workspaceId, at.connectionId);
        if (latest === null || latest.version !== now.version) return UNAVAILABLE;
        return usable(sealer, at, latest, refused) ?? UNAVAILABLE;
      }
      case 'forgotten':
        // Its sign-in was forgotten while the service renewed it: nothing keeps what came back.
        await revokeTokens(oauth, client, [
          ...(rotated === null ? [] : [{ token: rotated, tokenKind: 'refresh_token' as const }]),
          { token: accessToken, tokenKind: 'access_token' },
        ]);
        return UNAVAILABLE;
      case 'failed':
        return UNAVAILABLE;
    }
  }

  /** Refreshes a connection, waiting out another process's lease, and never throws. */
  async function refreshOnce(
    sealer: BoundSealer,
    relay: RelaySignIn,
    at: { workspaceId: string; connectionId: string },
    refused: Sealed | null,
  ): Promise<Refreshed> {
    const { workspaceId, connectionId } = at;
    const holder = ports.ids.newId();
    const lease = { holder, seconds: REFRESH_LEASE_SECONDS };
    try {
      // Past a lease's length and a little more, its holder has ended or it can be taken over.
      for (
        let waited = 0;
        waited <= (REFRESH_LEASE_SECONDS + 5) * 1000;
        waited += REFRESH_LOOK_MS
      ) {
        const now = await store.claimRefresh(workspaceId, connectionId, lease);
        if (now.kind === 'not_found') {
          return { credential: reconnect('it is gone.'), version: null };
        }
        const { version } = now;
        if (now.kind === 'claimed') {
          try {
            const credential = await refreshClaimed(sealer, relay, at, holder, now, refused);
            return { credential, version };
          } finally {
            // One that cannot be let go of ends by itself.
            await store.releaseRefresh(workspaceId, connectionId, holder).catch(() => undefined);
          }
        }
        const saved = usable(sealer, at, now, refused);
        if (saved !== null) return { credential: saved, version };
        await ports.waits.wait(REFRESH_LOOK_MS);
      }
    } catch (error) {
      ports.log.error(`${about(at)}: its refresh failed, and the database may not have answered.`, {
        workspaceId: at.workspaceId,
        connectionId: at.connectionId,
        err: error,
      });
    }
    return { credential: UNAVAILABLE, version: null };
  }

  /**
   * What every caller of a connection, as it is now, shares while its token is refreshed, as long as
   * each waits. One whose token the server `refused` shares only with callers of that very refusal, since another's
   * refresh may come to the same token: the lease keeps the two apart.
   */
  async function refreshed(
    sealer: BoundSealer,
    relay: RelaySignIn,
    connection: StoredConnection,
    now: SignInNow,
    { waitMs, refused }: { waitMs: number; refused: Sealed | null },
  ): Promise<Credential> {
    const at = { workspaceId: connection.workspaceId, connectionId: connection.connectionId };
    const { credentialVersion } = connection;
    const key = JSON.stringify([at.workspaceId, at.connectionId, credentialVersion, refused]);
    let shared = refreshes.get(key);
    if (shared === undefined) {
      const seconds = ports.clock.nowSeconds();
      for (const [sent, { until }] of failed) if (until <= seconds) failed.delete(sent);
      // What the last try sent: a refresh token, or a service account's secret.
      const sends =
        now.settings.auth === 'client_credentials' ? now.secrets.clientSecret : now.secrets.refresh;
      const before = sends === null ? undefined : failed.get(sends.sealed);
      if (before !== undefined) return before.credential;
      shared = refreshOnce(sealer, relay, at, refused).finally(() => refreshes.delete(key));
      refreshes.set(key, shared);
    }
    const done = new AbortController();
    const late = ports.waits
      .wait(waitMs, done.signal)
      .then((): Refreshed => ({ credential: UNAVAILABLE, version: null }));
    const { credential, version } = await Promise.race([shared, late]).finally(() => done.abort());
    // A token of another version is another's, or for another address: no use to this call.
    if (credential.kind === 'secret' && version !== credentialVersion) return UNAVAILABLE;
    return credential;
  }

  /**
   * What a connection's calls carry when the one it holds is to be renewed: the new token; or, when
   * none came in time, the one it holds, until that ends, unless its server `refused` it. It is read
   * again first, so one of another version, or one let go of meanwhile, is never carried.
   */
  async function renewed(
    sealer: BoundSealer,
    relay: RelaySignIn,
    connection: StoredConnection,
    now: SignInNow,
    asks: { waitMs: number; refused: Sealed | null; recheck: boolean },
  ): Promise<Credential> {
    const got = await refreshed(sealer, relay, connection, now, asks);
    if (got.kind !== 'unavailable') return got;
    const { workspaceId, connectionId, credentialVersion } = connection;
    const held = await store.signInNow(workspaceId, connectionId);
    if (held === null || held.version !== credentialVersion) return got;
    if (held.health === 'needs_reconnect' && !asks.recheck) return got;
    const { access } = held.secrets;
    if (access === null || access.sealed === asks.refused) return got;
    const ends = access.expiresAt === null ? Infinity : Date.parse(access.expiresAt) / 1000;
    if (!(ends > ports.clock.nowSeconds())) return got;
    const token = open(sealer, connection, access, 'access_token');
    return token === null ? got : secretOf(token, access.sealed, access.expiresAt);
  }

  /**
   * The server answered 401 to a token got because it had answered 401 already: the connection needs
   * a person, while that token is still the one it holds.
   */
  async function refusedAgain(connection: StoredConnection, sealed: Sealed | null): Promise<void> {
    const set = await store.needsReconnect(
      connection.workspaceId,
      connection.connectionId,
      { version: connection.credentialVersion, access: sealed },
      connection.settings.auth === 'client_credentials' ? 'credentials_refused' : null,
    );
    if (set === 'set') {
      ports.log.warn(`${about(connection)} needs reconnecting: ${SERVER_REFUSED}`, {
        workspaceId: connection.workspaceId,
        connectionId: connection.connectionId,
      });
    }
  }

  const cases = {
    /**
     * What `connection`'s calls carry now. One that is `needs_reconnect` carries nothing until it
     * is reconnected; `recheck`, a person's own Check or edit, tries what it holds all the same. A
     * token close to its end (`tokenFresh`) is refreshed first (or, for a service
     * account, got afresh), as is one its server `refused` (its sealed text), while it is still the
     * one held; when no new one comes in time, the one held is carried until it ends, unless it was
     * refused. One saved since is answered as it is, and one with nothing to renew it needs
     * reconnecting. One found to need reconnecting is set so, and said in one log line by ids
     * alone. One whose address, or what it acts with, changed since it was read (another
     * `credentialVersion`) is `unavailable`: what it holds now is not for the call that asked.
     */
    async secretFor(
      connection: StoredConnection,
      options: { recheck?: boolean; refused?: Sealed | null } = {},
    ): Promise<Credential> {
      const { sealer } = ports;
      if (sealer === null) return UNAVAILABLE;
      const recheck = options.recheck === true;
      const refused = options.refused ?? null;
      if (connection.health === 'needs_reconnect' && !recheck) {
        return reconnect('its health says so.');
      }
      const { workspaceId, connectionId, settings } = connection;
      // Read together, so a secret is never used at an address it is not for.
      const now = await store.signInNow(workspaceId, connectionId);
      if (now === null) return reconnect('it is gone.');
      if (now.version !== connection.credentialVersion) return UNAVAILABLE;
      if (settings.auth === 'api_key') {
        const key = open(sealer, connection, now.secrets.key, 'api_token');
        return key === null
          ? stopped(connection, now, 'its key does not open.')
          : secretOf(key, null, null);
      }
      if (now.health === 'needs_reconnect' && !recheck) return reconnect('its health says so.');
      const waitMs = recheck ? CHECK_WAITS_MS : RUN_WAITS_MS;
      if (settings.auth === 'client_credentials') {
        if (now.settings.serviceAccount === null || now.secrets.clientSecret === null) {
          return stopped(connection, now, 'it holds no client ID and secret.');
        }
        const held = usable(sealer, connection, now, refused);
        // A token that does not open is got afresh: the secret is what matters.
        if (held?.kind === 'secret') return held;
        if (ports.relay === null) return UNAVAILABLE;
        return renewed(sealer, ports.relay, connection, now, { waitMs, refused, recheck });
      }
      if (now.settings.oauth === null) {
        return stopped(connection, now, 'it has not been signed in to.');
      }
      if (now.secrets.access === null) return stopped(connection, now, 'it holds no sign-in.');
      const usableNow = usable(sealer, connection, now, refused);
      if (usableNow?.kind === 'needs_reconnect') return stopped(connection, now, usableNow.why);
      if (usableNow !== null) return usableNow;
      if (now.secrets.access.sealed === refused && now.secrets.refresh === null) {
        return stopped(connection, now, SERVER_REFUSED);
      }
      if (ports.relay === null) return UNAVAILABLE;
      return renewed(sealer, ports.relay, connection, now, { waitMs, refused, recheck });
    },

    refusedAgain,

    /**
     * What a service account's calls carry once its server answered 401 to the token `refused` (its
     * sealed text): a new token, got with its client id and secret; or that it needs a person, when
     * the one refused was got for such a refusal moments ago.
     */
    async secretAfterRefusal(
      connection: StoredConnection,
      refused: Sealed | null,
    ): Promise<Credential> {
      const seconds = ports.clock.nowSeconds();
      for (const [sealed, until] of gotAfterRefusal) {
        if (until <= seconds) gotAfterRefusal.delete(sealed);
      }
      if (refused !== null && gotAfterRefusal.has(refused)) {
        await refusedAgain(connection, refused);
        return reconnect(SERVER_REFUSED);
      }
      const got = await cases.secretFor(connection, { refused });
      if (got.kind === 'secret' && got.sealed !== null && got.sealed !== refused) {
        gotAfterRefusal.set(got.sealed, seconds + REFUSED_AGAIN_SECONDS);
      }
      return got;
    },

    serviceToken: tokenFor,

    /**
     * Revokes the tokens of a sign-in the store let go of, as far as the service answers (RFC 7009,
     * the refresh token first), but for those in `keep` (a service may hand the same token out
     * again). Best-effort: the tokens are gone here already, and it never throws. A service
     * account's token is left to run out: it is short-lived, and another connection of the same
     * account, or something else of the customer's, may hold the very same one.
     */
    async revoke(signIn: ForgottenSignIn, keep: readonly string[] = []): Promise<void> {
      const { sealer } = ports;
      const { oauth } = signIn.settings;
      if (sealer === null || oauth === null) return;
      const client = clientOf(sealer, signIn, oauth, signIn.secrets.clientSecret);
      if (client === null) return;
      const tokens = (['refresh_token', 'access_token'] as const).flatMap((tokenKind) => {
        const held = tokenKind === 'access_token' ? signIn.secrets.access : signIn.secrets.refresh;
        const token = open(sealer, signIn, held, tokenKind);
        return token === null || keep.includes(token) ? [] : [{ token, tokenKind }];
      });
      await revokeTokens(oauth, client, tokens);
    },

    revokeTokens,

    /** Once every refresh under way has ended and saved, so a process that stops loses no token. */
    async settled(): Promise<void> {
      await Promise.all(refreshes.values());
    },
  };
  return cases;
}

/** What a connection's calls carry, as `createMcpCredentials` makes it. */
export type McpCredentials = ReturnType<typeof createMcpCredentials>;
