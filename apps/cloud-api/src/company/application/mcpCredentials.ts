import { sealBinding } from '../domain/mcpConnections.js';
import type { StoredConnection } from '../domain/mcpConnections.js';
import { tokenFresh } from '../domain/mcpSignIn.js';
import type { ConfiguredClient, OAuthSettings } from '../domain/mcpSignIn.js';
import type {
  BoundSealer,
  ClientIdentity,
  ConnectionStore,
  RelaySignIn,
  SignInSecrets,
  StoredSecret,
  TokensToSave,
} from './connectionPorts.js';
import type { Clock } from './ports.js';

/*
 * What a call to an MCP server carries (CON-270): an API key, opened, or a signed-in connection's
 * access token, refreshed when it is close to its end. A refresh is single-flight and saved before
 * use (the integrations design §4.7): the connection's token rows are taken `for update`, the
 * token is refreshed once, through the relay, written and committed, and only then used; every
 * other caller waits, and reads the new token. A refresh the service refuses leaves the
 * connection `needs_reconnect`. Nothing here logs a secret: a report line names ids alone.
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
  report: (line: string) => void;
};

/**
 * What a connection's calls carry: its key or access token (`secret`, for `credentialHeaders`);
 * that it needs reconnecting, and why, in words for a report line (a key that does not open, no
 * sign-in, a refresh refused), its health set so; or that nothing is known now (`unavailable`: no
 * key to open with, or the relay or the service did not answer a refresh).
 */
export type Credential =
  | { kind: 'secret'; secret: string }
  | { kind: 'needs_reconnect'; why: string }
  | { kind: 'unavailable' };

const UNAVAILABLE = { kind: 'unavailable' } as const;
const reconnect = (why: string) => ({ kind: 'needs_reconnect', why }) as const;

/** When a token that lives `expiresIn` seconds from `nowSeconds` ends, as ISO 8601, or null. */
export const endsAt = (nowSeconds: number, expiresIn: number | null): string | null =>
  expiresIn === null ? null : new Date((nowSeconds + expiresIn) * 1000).toISOString();

/** Revokes each token as far as the service answers, refresh token first. Never throws. */
async function revokeOpened(
  relay: RelaySignIn,
  oauth: OAuthSettings,
  client: ClientIdentity,
  tokens: Array<{ token: string; tokenKind: 'access_token' | 'refresh_token' }>,
): Promise<void> {
  const { revocationEndpoint } = oauth;
  if (revocationEndpoint === null) return;
  for (const each of tokens) {
    try {
      await relay.revoke({ ...client, revocationEndpoint, ...each });
    } catch {
      // Best-effort: the tokens are forgotten here whatever the service says.
    }
  }
}

export function createMcpCredentials(ports: McpCredentialPorts) {
  const { store } = ports;
  const about = (connection: StoredConnection) =>
    `MCP connection ${connection.connectionId} (workspace ${connection.workspaceId})`;

  const open = (
    sealer: BoundSealer,
    connection: StoredConnection,
    secret: StoredSecret | null,
    purpose: 'api_token' | 'access_token' | 'refresh_token' | 'client_secret',
  ): string | null =>
    secret === null
      ? null
      : sealer.open(
          secret.sealed,
          sealBinding(connection.workspaceId, connection.connectionId, purpose),
        );

  /**
   * The client a signed-in connection says it is at its issuer: Consola's metadata document's
   * address, the client registered by hand for that very issuer (by its id, so a client that
   * changed in the configuration is not taken for it), or the one the issuer registered, whose
   * secret is sealed for the connection. Null when it cannot say: the configuration lost it, or its
   * secret does not open.
   */
  function clientOf(
    sealer: BoundSealer,
    connection: StoredConnection,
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
    const secret = open(sealer, connection, clientSecret, 'client_secret');
    return secret === null
      ? null
      : { clientId: client.clientId, clientSecret: secret, authMethod: client.authMethod };
  }

  /** Refreshes a signed-in connection's token once, under its rows' lock: see the file's note. */
  async function refreshed(
    sealer: BoundSealer,
    relay: RelaySignIn,
    connection: StoredConnection,
    oauth: OAuthSettings,
  ): Promise<Credential> {
    const { workspaceId, connectionId } = connection;
    const outcome = await store.refreshing(
      workspaceId,
      connectionId,
      async (held): Promise<{ save: TokensToSave | null; result: Credential }> => {
        const now = ports.clock.nowSeconds();
        const { access } = held;
        if (access === null) return { save: null, result: reconnect('it holds no sign-in.') };
        // Another caller refreshed it while this one waited for the lock: use what it saved.
        if (tokenFresh(access.expiresAt, now)) {
          const secret = open(sealer, connection, access, 'access_token');
          return {
            save: null,
            result:
              secret === null ? reconnect('its token does not open.') : { kind: 'secret', secret },
          };
        }
        const refreshToken = open(sealer, connection, held.refresh, 'refresh_token');
        if (refreshToken === null) {
          return { save: null, result: reconnect('its sign-in ended, with no way to renew it.') };
        }
        const client = clientOf(sealer, connection, oauth, held.clientSecret);
        if (client === null) {
          return {
            save: null,
            result: reconnect('its client is no longer configured, or opens no more.'),
          };
        }
        const answer = await relay.refresh({
          ...client,
          tokenEndpoint: oauth.tokenEndpoint,
          refreshToken,
          resource: oauth.resource,
        });
        if (answer.kind === 'refused') {
          return {
            save: null,
            result: reconnect(`the service refused to renew its sign-in (${answer.code}).`),
          };
        }
        if (answer.kind !== 'tokens') return { save: null, result: UNAVAILABLE };
        const seal = (secret: string, purpose: 'access_token' | 'refresh_token'): StoredSecret => ({
          sealed: sealer.seal(secret, sealBinding(workspaceId, connectionId, purpose)),
          keyId: sealer.keyId,
        });
        return {
          save: {
            access: seal(answer.accessToken, 'access_token'),
            accessExpiresAt: endsAt(now, answer.expiresIn),
            refresh:
              answer.refreshToken === null ? null : seal(answer.refreshToken, 'refresh_token'),
            // A refresh renews the same person's sign-in.
            grantedBy: access.grantedBy,
          },
          result: { kind: 'secret', secret: answer.accessToken },
        };
      },
    );
    return outcome === 'not_found' ? reconnect('it is gone.') : outcome;
  }

  return {
    /**
     * What `connection`'s calls carry now. A signed-in connection's token within
     * `REFRESH_BEFORE_SECONDS` of its end is refreshed first. One that needs reconnecting is set
     * `needs_reconnect`, and said in one report line by ids alone.
     */
    async secretFor(connection: StoredConnection): Promise<Credential> {
      const { sealer } = ports;
      if (sealer === null) return UNAVAILABLE;
      const { settings } = connection;
      let credential: Credential;
      if (settings.auth === 'api_key') {
        const secret = await store.secretOf(connection.workspaceId, connection.connectionId);
        const key = open(sealer, connection, secret, 'api_token');
        credential =
          key === null ? reconnect('its key does not open.') : { kind: 'secret', secret: key };
      } else if (settings.oauth === null) {
        credential = reconnect('it has not been signed in to.');
      } else {
        const held = await store.signInSecrets(connection.workspaceId, connection.connectionId);
        if (held.access !== null && tokenFresh(held.access.expiresAt, ports.clock.nowSeconds())) {
          const token = open(sealer, connection, held.access, 'access_token');
          credential =
            token === null
              ? reconnect('its token does not open.')
              : { kind: 'secret', secret: token };
        } else if (held.access === null) {
          credential = reconnect('it holds no sign-in.');
        } else if (ports.relay === null) {
          credential = UNAVAILABLE;
        } else {
          credential = await refreshed(sealer, ports.relay, connection, settings.oauth);
        }
      }
      if (credential.kind === 'needs_reconnect') {
        await store.setHealth(connection.workspaceId, connection.connectionId, 'needs_reconnect');
        ports.report(`${about(connection)} needs reconnecting: ${credential.why}`);
      }
      return credential;
    },

    /**
     * Revokes a signed-in connection's tokens as far as the service answers (RFC 7009), from the
     * secrets it held (read before they were forgotten). Best-effort: nothing it does or fails to
     * do keeps them, and it never throws.
     */
    async revoke(connection: StoredConnection, held: SignInSecrets): Promise<void> {
      const { sealer, relay } = ports;
      const oauth = connection.settings.oauth;
      if (sealer === null || relay === null || oauth === null) return;
      const client = clientOf(sealer, connection, oauth, held.clientSecret);
      if (client === null) return;
      const tokens: Array<{ token: string; tokenKind: 'access_token' | 'refresh_token' }> = [];
      const refresh = open(sealer, connection, held.refresh, 'refresh_token');
      if (refresh !== null) tokens.push({ token: refresh, tokenKind: 'refresh_token' });
      const access = open(sealer, connection, held.access, 'access_token');
      if (access !== null) tokens.push({ token: access, tokenKind: 'access_token' });
      await revokeOpened(relay, oauth, client, tokens);
    },
  };
}

/** What a connection's calls carry, as `createMcpCredentials` makes it. */
export type McpCredentials = ReturnType<typeof createMcpCredentials>;
