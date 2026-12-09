import { hasAgentTeam, parseAgentTeam } from '@consola/factory-spec';
import type { AgentTeam, TeamAgent } from '@consola/factory-spec';
import type { Caller } from '../domain/caller.js';
import { mayManageConnections } from '../domain/connections.js';
import { factoriesSeenBy } from '../domain/factory.js';
import type { Factory } from '../domain/factory.js';
import {
  agentServerProblems,
  availableToFactory,
  credentialHeaders,
  mcpDraftProblems,
  reasonFor,
  resolveAgentServers,
  sealBinding,
  serviceAccountSettings,
  settingsOf,
} from '../domain/mcpConnections.js';
import type {
  AvailableConnection,
  ConnectionAccess,
  ConnectionHealth,
  DraftProblem,
  Grant,
  McpAuthKind,
  McpDraft,
  McpSettings,
  ReconnectReason,
  ResolvedServer,
  ServerProblem,
  StoredConnection,
  ToolList,
} from '../domain/mcpConnections.js';
import { STARTS_PER_PERSON, STARTS_WINDOW_SECONDS } from '../domain/mcpSignIn.js';
import type { TokenLife } from '../domain/mcpSignIn.js';
import { tokenHostOf } from '../domain/mcpServiceAccount.js';
import type {
  CheckFailure,
  ClientCredentialsOffer,
  NoClientCredentialsReason,
} from '../domain/mcpServiceAccount.js';
import type {
  BoundSealer,
  CheckOutcome,
  ConnectionStore,
  CredentialToSave,
  ForgottenSignIn,
  Later,
  ProbeAnswer,
  RelayProbe,
  RelaySignIn,
  SameSite,
  StoredSecret,
} from './connectionPorts.js';
import { seenFactory } from './factories.js';
import type { Credential, McpCredentials } from './mcpCredentials.js';
import type { TriedSignIn } from './mcpSignIn.js';
import { createPersonLimit } from './personLimit.js';
import type { Clock, FactoryStore, Ids, Log, MembershipReader, TeamStore } from './ports.js';

/*
 * A workspace's MCP connections (CON-226): remote MCP servers an owner or admin connects by
 * address and API key, for the whole workspace or for one factory, and grants to factories. Every
 * member sees what is connected, as `factoriesSeenBy` lets them: the workspace's connections, the
 * grants to factories they see and the connections of those factories, never another team's.
 * Only owners and admins change them (`mayManageConnections`). A use case answers in the order it
 * checks: the caller's role (a member is refused before anything is read), what this deployment
 * can do (the key, the relay), the connection, what was sent, the factories it names, then what
 * the store finds.
 *
 * The API key is sealed for its row (`sealBinding`) and opened only to hand it to the relay's
 * probe, in `add`, `edit` and `check`. No answer, log line or error holds it: a view has no field
 * for it, and a log line names ids alone. cloud-api never connects to the server: the relay
 * does (`RelayProbe`).
 *
 * A connection may sign in instead (`auth: 'oauth'`, CON-270): it is added with no key, signed in
 * to by `mcpSignIn.ts`, and acts as the person who signed in, whose id its view names (`actsAs`).
 * Its calls carry its access token (`McpCredentials`, which refreshes it). Its address changing,
 * its removal, and that person leaving the workspace forget its sign-in, and the tokens that went
 * are revoked as far as the service answers, after the answer. One that needs reconnecting is not
 * used until it is.
 *
 * Or it may act as a service account (`auth: 'client_credentials'`): its client id and secret are
 * exchanged for a token at the address the server's own metadata names, which the relay reads and
 * whose host the person was shown. Nobody's leaving ends it.
 *
 * A service account's token is never revoked: not as its connection goes, nor one a switch got and
 * did not keep. It is short-lived, and another connection of the account may hold the same one.
 *
 * Who a connection acts as is changed on the same connection (`replaceCredentials`, and a sign-in):
 * its id, its name in files, its owner, its grants and the plugin it comes from stay. A key, a
 * service account's credentials or a sign-in is checked with the server before it replaces what is
 * held, and every write is made only over the connection as it was read (`credentialVersion`), so two changes
 * at once, or a check that began before one, never mix. The checks take their time, so the person's
 * role is read again just before such a change, or a connection added, is saved, and once more
 * after: one by someone removed or demoted meanwhile is not kept.
 */

/** What MCP connections need. */
export type McpConnectionPorts = {
  store: ConnectionStore;
  /** Null without `CONNECTION_SECRETS_KEY`: no key can be sealed or opened, so none is added or changed. */
  sealer: BoundSealer | null;
  /** The relay's internal door, or null when no relay is configured: then nothing is checked. */
  probe: RelayProbe | null;
  /** Reads where a server's client id and secret are exchanged; null when no relay is configured. */
  relay: Pick<RelaySignIn, 'options'> | null;
  /** Who is in which workspace, as `member` holds it now: a role is read again as a change is saved. */
  membership: MembershipReader;
  /** Whether two hosts are one site. */
  sameSite: SameSite;
  teams: TeamStore;
  /** The factories, and their versions' files, whose agent teams name servers. */
  factories: FactoryStore;
  clock: Clock;
  ids: Ids;
  /** What a connection's calls carry: its key, or its sign-in's token, refreshed. */
  credentials: Pick<McpCredentials, 'secretFor' | 'revoke' | 'refusedAgain' | 'serviceToken'>;
  /** Runs what need not hold the answer up, once it is sent. */
  later: Later;
  /** Whether an address may be `http` to loopback (`RELAY_ALLOW_LOOPBACK`, in development). */
  loopback: boolean;
  /** Hears what went wrong on the relay's side or with a key, by ids alone, one line each. */
  log: Log;
};

/** Who a connection belongs to: the whole workspace, or one factory. */
export type Owner = { kind: 'workspace' } | { kind: 'factory'; factoryId: string };

/** A factory's use of a connection, as a page sends and shows it. */
export type GrantChoice = { factoryId: string; access: ConnectionAccess };

/** A tool a connection's server listed, as a page shows it. */
export type ToolName = { name: string; readOnly: boolean };

/** A connection as the web app's Customize › MCPs shows it. Never its key. */
export type McpConnectionView = {
  connectionId: string;
  name: string;
  displayName: string;
  url: string;
  header: string;
  scheme: 'bearer' | 'raw';
  /** How it proves who it is: an API key, or a person's sign-in. */
  auth: McpAuthKind;
  /** The person whose sign-in it acts as, by id; null for any other kind, or before a sign-in. */
  actsAs: string | null;
  /** The service account it acts as, with no secret; null for any other kind. */
  serviceAccount: { clientId: string; tokenHost: string; scope: string | null } | null;
  /** Counts each change of what it acts with, or of its address: a change sends back the one it saw. */
  credentialVersion: number;
  owner: Owner;
  health: ConnectionHealth;
  /** Why it is as its health says, when the page says more than that; null otherwise. */
  reconnectReason: ReconnectReason | null;
  /**
   * The tools its server listed when it was last checked, or null before any check read them.
   * `changed`: the relay has since seen the server list other tools.
   */
  tools: {
    names: ToolName[];
    checkedAt: string;
    changed: boolean;
  } | null;
  /** The factories it is granted to that the caller sees. */
  grants: GrantChoice[];
};

/** One server an agent's file names, and what it resolves to for the factory. */
export type AgentServerView = {
  name: string;
  /** The connection it resolves to, or null when it does not resolve (its problems say why). */
  connectionId: string | null;
  /** The tools the agent may call on it, empty when it does not resolve. */
  tools: string[];
};

/**
 * A connection a factory may use, with the access its grant gives. `shadowed`: a workspace
 * connection whose name the factory's own connection also uses, so agents use the own one.
 */
export type FactoryConnectionView = McpConnectionView & {
  access: ConnectionAccess;
  shadowed: boolean;
};

/** An agent of a factory's latest files, with the servers it names and what keeps them from it. */
export type AgentServersView = {
  agent: string;
  servers: AgentServerView[];
  problems: ServerProblem[];
};

/** The Connections section of a factory's page. */
export type FactoryMcpView = {
  canManage: boolean;
  /** Its own connections and the workspace's granted to it. */
  connections: FactoryConnectionView[];
  /** Each agent of its latest files. */
  agents: AgentServersView[];
};

export type McpConnectionsList = {
  canManage: boolean;
  /** Whether a relay is configured, so a connection can be checked. */
  relayConfigured: boolean;
  connections: McpConnectionView[];
};

/** What a new connection is: the draft, who owns it, and the factories granted it. */
export type McpConnectionInput = McpDraft & {
  owner: Owner;
  grants: GrantChoice[];
  /** For a service account: the host its secret goes to, as the person was shown it. */
  tokenHost?: string | undefined;
  /** The person accepted that that host is another site's than the server's. */
  acceptsOtherSite?: true | undefined;
};

const NOT_ALLOWED = { kind: 'not-allowed' } as const;
const NOT_FOUND = { kind: 'not-found' } as const;
const NOT_CONFIGURED = { kind: 'not-configured' } as const;
const FACTORY_NOT_FOUND = { kind: 'factory-not-found' } as const;

/** Why a service account's credentials could not be sent anywhere: nothing was sent, or saved. */
export type NoServiceAccount =
  | { kind: 'no-client-credentials'; reason: NoClientCredentialsReason }
  /** The server's token address is on another host than the one the person was shown. */
  | { kind: 'token-host-moved' }
  /**
   * The token host is another site's than the server's, and the person did not accept that: a server
   * that names a real service's token host is given its token.
   */
  | { kind: 'other-site'; serverHost: string; tokenHost: string }
  | { kind: 'relay-not-configured' }
  | { kind: 'relay-unavailable' };

/** The person tried as many credentials as they may for now: nothing was asked, or changed. */
export type TooManyTries = { kind: 'too-many' };

/** What a connection acts with from now on, as a person sent it. */
export type McpCredentialsInput = {
  /** The connection's `credentialVersion` as the person was shown it: another's change is never undone unseen. */
  credentialVersion: number;
} & (
  | {
      auth: 'api_key';
      url: string;
      apiKey: string;
      header?: string | undefined;
      scheme?: 'bearer' | 'raw' | undefined;
      saveAnyway?: boolean | undefined;
    }
  | {
      auth: 'client_credentials';
      url: string;
      tokenHost: string;
      clientId: string;
      clientSecret: string;
      scope?: string | undefined;
      /** As for a connection added (`McpConnectionInput`). `saveAnyway` is not it. */
      acceptsOtherSite?: true | undefined;
      saveAnyway?: boolean | undefined;
    }
);

export type McpReplacing =
  | { kind: 'replaced'; connection: McpConnectionView }
  | { kind: 'invalid'; problems: DraftProblem[] }
  /** The new credentials could not be used, and `saveAnyway` was not asked: nothing changed. */
  | { kind: 'check-failed'; reason: CheckFailure }
  /** The connection's address is not the one the person was shown. */
  | { kind: 'address-changed' }
  /** Someone changed its credentials or address since the person was shown it. */
  | { kind: 'connection-changed' }
  | NoServiceAccount
  | TooManyTries
  | typeof NOT_ALLOWED
  | typeof NOT_FOUND
  | typeof NOT_CONFIGURED;

export type McpAdding =
  | { kind: 'added'; connection: McpConnectionView }
  | { kind: 'invalid'; problems: DraftProblem[] }
  | typeof NOT_ALLOWED
  /** A factory it is owned by or granted to is not one the workspace has. */
  | typeof FACTORY_NOT_FOUND
  /** A connection of the workspace, or of the owning factory, has the name already. */
  | { kind: 'name-taken' }
  | NoServiceAccount
  | TooManyTries
  /** No `CONNECTION_SECRETS_KEY`: the key cannot be sealed. */
  | typeof NOT_CONFIGURED;

/** What an edit changes. The `name` and the owner stay. */
export type McpConnectionEdit = Partial<Omit<McpDraft, 'name'>> & {
  /** The connection's `credentialVersion` as the person was shown it. */
  credentialVersion: number;
  /**
   * The address the connection had when the person opened the form: where they mean a key to be
   * sent, the new one or, with another header or scheme, the one it holds.
   */
  shownUrl?: string | undefined;
};

export type McpEditing =
  | { kind: 'edited'; connection: McpConnectionView }
  | { kind: 'invalid'; problems: DraftProblem[] }
  /** The connection's address is not the one the person was shown: nothing was changed. */
  | { kind: 'address-changed' }
  /** Someone changed its credentials or address since the person was shown it: nothing was changed. */
  | { kind: 'connection-changed' }
  | typeof NOT_ALLOWED
  | typeof NOT_FOUND
  | typeof NOT_CONFIGURED;

export type McpGranting =
  | { kind: 'granted'; connection: McpConnectionView }
  | typeof NOT_ALLOWED
  | typeof NOT_FOUND
  | typeof FACTORY_NOT_FOUND;

export type McpChecking =
  | { kind: 'checked'; connection: McpConnectionView }
  | typeof NOT_ALLOWED
  | typeof NOT_FOUND
  | { kind: 'relay-not-configured' }
  /** The relay did not answer: nothing was learnt of the server, and nothing changed. */
  | { kind: 'relay-unavailable' }
  /** Its token address did not answer, so the server was not asked, and nothing changed. */
  | { kind: 'check-failed'; reason: 'token_unreachable' }
  /** No `CONNECTION_SECRETS_KEY`: the key cannot be opened. */
  | typeof NOT_CONFIGURED;

export type McpRemoving = { kind: 'removed' } | typeof NOT_ALLOWED | typeof NOT_FOUND;

export type FactoryMcpRead = { kind: 'found'; view: FactoryMcpView } | typeof NOT_FOUND;

/**
 * Each agent's servers for a run. `resolved` holds every agent that names a server, with those
 * that resolved; `problems` only the agents with a problem. An agent that names none is in
 * neither, so a run may start only when `problems` is empty.
 */
export type RunServers = {
  resolved: Map<string, ResolvedServer[]>;
  problems: Map<string, ServerProblem[]>;
};

/** The health a failed probe leaves: a server that answered as no MCP server, or too much, refused. */
const HEALTH_OF: Record<
  Exclude<ProbeAnswer['kind'], 'tools' | 'relay_unavailable'>,
  ConnectionHealth
> = {
  unreachable: 'unreachable',
  unauthorized: 'refused',
  refused: 'refused',
  not_mcp: 'refused',
  too_large: 'refused',
};

/** A check that got no token to ask the server with: its address did not answer. */
const TOKEN_UNREACHABLE: CheckOutcome = {
  tools: null,
  health: 'unreachable',
  reason: 'token_unreachable',
};

/** Whether what could not be had is for the token address not answering. */
const unavailableAt = (credential: Extract<Credential, { kind: 'unavailable' }>) =>
  credential.at === 'token_address' ? 'token-unreachable' : 'unavailable';

/** An address changed with no key given for it. */
const KEY_FOR_ITS_ADDRESS: DraftProblem = {
  field: 'apiKey',
  message: 'Enter the key again: the key is kept for the address it was given for.',
};

/** An edit that has a key sent, and does not say the address the person was shown. */
const FOR_WHICH_ADDRESS = 'Say which address the connection had when you opened it.';

/** How many times a Check begins: again when the connection was given other credentials under it. */
const CHECKS = 2;

/** What a server told the relay. */
type Told = Exclude<ProbeAnswer, { kind: 'relay_unavailable' }>;

/** What a probe came to, once saved. */
type Probed = 'listed' | 'failed' | 'relay-unavailable';

/** What trying credentials before they are saved came to. */
type Tried = {
  /** Why they could not be used, or null when the server listed its tools. */
  problem: CheckFailure | 'relay-not-configured' | 'relay-unavailable' | null;
  outcome: CheckOutcome;
  /** The token a service account's credentials gave. */
  token: ({ token: string } & TokenLife) | null;
};

const ownerOf = (connection: StoredConnection): Owner =>
  connection.factoryId === null
    ? { kind: 'workspace' }
    : { kind: 'factory', factoryId: connection.factoryId };

function viewOf(
  connection: StoredConnection,
  grants: readonly Grant[],
  list: ToolList | undefined,
  seen: ReadonlySet<string>,
  actsAs: ReadonlyMap<string, string>,
): McpConnectionView {
  const { settings } = connection;
  return {
    connectionId: connection.connectionId,
    name: connection.name,
    displayName: connection.displayName,
    url: settings.url,
    header: settings.header,
    scheme: settings.scheme,
    auth: settings.auth,
    actsAs: settings.auth === 'oauth' ? (actsAs.get(connection.connectionId) ?? null) : null,
    serviceAccount:
      settings.serviceAccount === null
        ? null
        : {
            clientId: settings.serviceAccount.clientId,
            tokenHost: tokenHostOf(settings.serviceAccount),
            scope: settings.serviceAccount.scope,
          },
    credentialVersion: connection.credentialVersion,
    owner: ownerOf(connection),
    health: connection.health,
    reconnectReason: connection.reconnectReason,
    tools:
      list === undefined
        ? null
        : {
            names: list.tools.map((tool) => ({ name: tool.name, readOnly: tool.readOnly })),
            checkedAt: list.readAt,
            changed: list.liveHash !== null && list.liveHash !== list.toolsHash,
          },
    grants: grants
      .filter((g) => g.connectionId === connection.connectionId && seen.has(g.factoryId))
      .map((g) => ({ factoryId: g.factoryId, access: g.access })),
  };
}

/** One choice per factory, in the order first named: `read` unless every mention says `write`. */
function collapse(grants: readonly GrantChoice[]): GrantChoice[] {
  const access = new Map<string, ConnectionAccess>();
  for (const { factoryId, access: wanted } of grants) {
    const held = access.get(factoryId);
    access.set(factoryId, held === 'read' || wanted === 'read' ? 'read' : 'write');
  }
  return [...access].map(([factoryId, chosen]) => ({ factoryId, access: chosen }));
}

export function createMcpConnections(ports: McpConnectionPorts) {
  const { store } = ports;
  const policy = { loopback: ports.loopback };
  const now = () => new Date(ports.clock.nowSeconds() * 1000).toISOString();
  const about = (workspaceId: string, connectionId: string) =>
    `MCP connection ${connectionId} (workspace ${workspaceId})`;

  /**
   * Whether the person may try one more credential, which is then counted: changing what a connection
   * acts with, and adding a service account's, together. Each has the relay ask addresses with it.
   */
  const mayTry = createPersonLimit(ports.clock, {
    most: STARTS_PER_PERSON,
    seconds: STARTS_WINDOW_SECONDS,
  });

  /** Whether the caller is still an owner or admin, as `member` holds it now. */
  async function mayStillManage({ personId, workspaceId }: Caller): Promise<boolean> {
    const role = await ports.membership.roleOf(personId, workspaceId);
    return role !== null && mayManageConnections(role);
  }

  /** The ids of the factories the caller sees: all of them for owners and admins. */
  async function seenIds(caller: Caller): Promise<Set<string>> {
    const { workspaceId } = caller;
    const [teams, factories] = await Promise.all([
      ports.teams.list(workspaceId),
      ports.factories.list(workspaceId),
    ]);
    return new Set(factoriesSeenBy(caller, teams, factories).map((factory) => factory.id));
  }

  /** The connection as the caller sees it now, or null when it is not there. */
  async function viewFor(caller: Caller, connectionId: string): Promise<McpConnectionView | null> {
    const { workspaceId } = caller;
    // Read first: what is shown beside a `credentialVersion` is never older than it.
    const connection = await store.findMcp(workspaceId, connectionId);
    if (connection === null) return null;
    const [grants, lists, seen, actsAs] = await Promise.all([
      store.grants(workspaceId),
      store.toolLists(workspaceId),
      seenIds(caller),
      store.signedInAs(workspaceId),
    ]);
    return viewOf(connection, grants, lists.get(connectionId), seen, actsAs);
  }

  /**
   * The grants a connection of `owner` gets for `wanted`: for a factory's own, exactly one, for
   * that factory, `read` unless the choice for it says `write` (any other is ignored); for the
   * workspace's, one per factory named. Each factory must be one the caller sees, which an owner
   * or admin does of every factory there is.
   */
  async function grantsFor(
    caller: Caller,
    owner: Owner,
    wanted: readonly GrantChoice[],
  ): Promise<GrantChoice[] | typeof FACTORY_NOT_FOUND> {
    const choices = collapse(wanted);
    if (owner.kind === 'factory') {
      const factory = await seenFactory(ports.teams, ports.factories, caller, owner.factoryId);
      if (!factory) return FACTORY_NOT_FOUND;
      const own = choices.find((choice) => choice.factoryId === factory.id);
      return [{ factoryId: factory.id, access: own?.access === 'write' ? 'write' : 'read' }];
    }
    if (choices.length === 0) return [];
    const seen = await seenIds(caller);
    return choices.every((choice) => seen.has(choice.factoryId)) ? choices : FACTORY_NOT_FOUND;
  }

  const sealed = (
    sealer: BoundSealer,
    at: { workspaceId: string; connectionId: string },
    purpose: 'api_token' | 'client_secret' | 'access_token',
    secret: string,
  ): StoredSecret => ({
    sealed: sealer.seal(secret, sealBinding(at.workspaceId, at.connectionId, purpose)),
    keyId: sealer.keyId,
  });

  /**
   * Where the server at `url` has a client id and secret exchanged, as the relay reads it now; or
   * why nowhere, or not at the host the person was shown (`tokenHost`): a server's metadata never
   * sends a secret somewhere they were not told of. Nor to another site than the server's, unless
   * they accepted that: a look-alike server may name a real service's token host, and the account's
   * token for that service is then sent to the server.
   */
  async function offerOf(
    url: string,
    { tokenHost, acceptsOtherSite }: { tokenHost: string; acceptsOtherSite: boolean },
  ): Promise<{ kind: 'offer'; offer: ClientCredentialsOffer } | NoServiceAccount> {
    if (ports.relay === null) return { kind: 'relay-not-configured' };
    const ways = await ports.relay.options(url);
    if (ways.kind === 'relay_unavailable') return { kind: 'relay-unavailable' };
    const { clientCredentials: found } = ways;
    if (found.kind === 'none') return { kind: 'no-client-credentials', reason: found.reason };
    const { issuer, tokenEndpoint, revocationEndpoint, resource, authMethod } = found;
    const offer = { issuer, tokenEndpoint, revocationEndpoint, resource, authMethod };
    if (tokenHostOf(offer) !== tokenHost) return { kind: 'token-host-moved' };
    const server = new URL(url);
    const oneSite = ports.sameSite(new URL(tokenEndpoint).hostname, server.hostname);
    return oneSite || acceptsOtherSite
      ? { kind: 'offer', offer }
      : { kind: 'other-site', serverHost: server.host, tokenHost };
  }

  /**
   * Asks the relay to read the server's tools with `secret` (its key, or its sign-in's token). Null
   * when the relay did not answer, or the probe threw, which is logged by ids: nothing was learnt.
   * What the relay says of a failure, and what a probe that throws says, is neither kept nor
   * logged: it can quote the server's address, whose path may hold a credential no scrub knows.
   * The relay's own adapter never throws (`createRelayProbe`), and logs why it could not answer
   * with its own cause.
   */
  async function ask(
    probe: RelayProbe,
    workspaceId: string,
    connectionId: string,
    settings: McpSettings,
    secret: string,
  ): Promise<Told | null> {
    let answer: ProbeAnswer;
    try {
      answer = await probe.probe({
        url: settings.url,
        headers: credentialHeaders(settings, secret),
      });
    } catch {
      answer = { kind: 'relay_unavailable' };
    }
    if (answer.kind !== 'relay_unavailable') return answer;
    ports.log.warn(`The relay did not answer for ${about(workspaceId, connectionId)}.`, {
      workspaceId,
      connectionId,
    });
    return null;
  }

  /** What a server told, as it is saved: its tools and `ok`, or the health a failure leaves. */
  const outcomeOf = (answer: Told): CheckOutcome =>
    answer.kind === 'tools'
      ? {
          tools: { tools: answer.tools, toolsHash: answer.toolsHash, readAt: now() },
          health: 'ok',
          reason: null,
        }
      : { tools: null, health: HEALTH_OF[answer.kind], reason: null };

  /** Saves what a server told of the connection as `stored` read it (its tools as they were, on a failure). */
  async function save(stored: StoredConnection, answer: Told): Promise<Probed> {
    const { workspaceId, connectionId, credentialVersion } = stored;
    await store.saveCheck(workspaceId, connectionId, credentialVersion, outcomeOf(answer));
    return answer.kind === 'tools' ? 'listed' : 'failed';
  }

  /** Asks for the server's tools with an API key, and saves what it told. */
  async function probeAndSave(
    probe: RelayProbe,
    stored: StoredConnection,
    apiKey: string,
  ): Promise<Probed> {
    const { workspaceId, connectionId, settings } = stored;
    const answer = await ask(probe, workspaceId, connectionId, settings, apiKey);
    return answer === null ? 'relay-unavailable' : save(stored, answer);
  }

  /**
   * Tries what a person sent before any of it is saved: a service account's token is asked for
   * first, then the server for its tools with the token, or the key.
   */
  async function tryCredentials(
    stored: StoredConnection,
    settings: McpSettings,
    secret: string,
  ): Promise<Tried> {
    const { workspaceId, connectionId } = stored;
    const unchecked: CheckOutcome = { tools: null, health: 'unchecked', reason: null };
    const refused: CheckOutcome = {
      tools: null,
      health: 'needs_reconnect',
      reason: 'credentials_refused',
    };
    let token: Tried['token'] = null;
    if (settings.serviceAccount !== null) {
      const given = await ports.credentials.serviceToken(settings.serviceAccount, secret);
      if (given.kind === 'relay_unavailable') {
        return { problem: 'relay-unavailable', outcome: unchecked, token };
      }
      if (given.kind === 'refused') {
        ports.log.warn(
          `The token address of ${about(workspaceId, connectionId)} refused the client ID and secret entered for it (${given.code}).`,
          { workspaceId, connectionId },
        );
        return { problem: 'credentials_refused', outcome: refused, token };
      }
      if (given.kind === 'unavailable') {
        return { problem: 'token_unreachable', outcome: TOKEN_UNREACHABLE, token };
      }
      token = { token: given.token, issuedAt: given.issuedAt, expiresAt: given.expiresAt };
    }
    if (ports.probe === null) {
      return { problem: 'relay-not-configured', outcome: unchecked, token };
    }
    const answer = await ask(
      ports.probe,
      workspaceId,
      connectionId,
      settings,
      token?.token ?? secret,
    );
    if (answer === null) return { problem: 'relay-unavailable', outcome: unchecked, token };
    if (answer.kind === 'tools') return { problem: null, outcome: outcomeOf(answer), token };
    const outcome = answer.kind === 'unauthorized' && token !== null ? refused : outcomeOf(answer);
    return { problem: answer.kind, outcome, token };
  }

  const needsReconnect = async (stored: StoredConnection, why: string) => {
    const { workspaceId, connectionId, credentialVersion } = stored;
    await store.saveCheck(workspaceId, connectionId, credentialVersion, {
      tools: null,
      health: 'needs_reconnect',
      reason: reasonFor('needs_reconnect', stored.reconnectReason),
    });
    ports.log.warn(`${about(workspaceId, connectionId)} needs reconnecting: ${why}`, {
      workspaceId,
      connectionId,
    });
  };

  /** Whether the stored address and header are ones a draft could be saved with today. */
  const reachable = (connection: StoredConnection) =>
    !mcpDraftProblems(
      {
        name: connection.name,
        displayName: connection.displayName,
        url: connection.settings.url,
        header: connection.settings.header,
        scheme: connection.settings.scheme,
        auth: connection.settings.auth,
        apiKey: connection.settings.auth === 'api_key' ? 'stored' : '',
      },
      policy,
    ).some((problem) => problem.field === 'url' || problem.field === 'header');

  /**
   * Reads the tools of a connection as it is now, with what its calls carry: the Check. A token that
   * the server answers 401 to is renewed (a service account's got afresh), once, and the server
   * asked once more. Only when it takes neither, or there is no renewing it, does the connection
   * need reconnecting, unless someone changed what it acts with meanwhile: it is a sign-in to begin
   * again, or credentials to enter again, not a refusal of the connection.
   */
  async function checkNow(
    probe: RelayProbe,
    stored: StoredConnection,
  ): Promise<Probed | 'needs-reconnect' | 'unavailable' | 'token-unreachable'> {
    const { workspaceId, connectionId } = stored;
    if (!reachable(stored)) {
      await needsReconnect(stored, 'its address or header cannot be read.');
      return 'needs-reconnect';
    }
    // A person's Check: what needed reconnecting is tried again, and may turn out to work.
    const credential = await ports.credentials.secretFor(stored, { recheck: true });
    if (credential.kind === 'needs_reconnect') return 'needs-reconnect';
    if (credential.kind === 'unavailable') return unavailableAt(credential);
    const { settings } = stored;
    const answer = await ask(probe, workspaceId, connectionId, settings, credential.secret);
    if (answer === null) return 'relay-unavailable';
    if (answer.kind !== 'unauthorized' || credential.sealed === null) {
      return save(stored, answer);
    }

    const renewed = await ports.credentials.secretFor(stored, {
      recheck: true,
      refused: credential.sealed,
    });
    if (renewed.kind === 'needs_reconnect') return 'needs-reconnect';
    if (renewed.kind === 'unavailable') return unavailableAt(renewed);
    const again = await ask(probe, workspaceId, connectionId, settings, renewed.secret);
    if (again === null) return 'relay-unavailable';
    if (again.kind !== 'unauthorized') return save(stored, again);
    await ports.credentials.refusedAgain(stored, renewed.sealed);
    return 'failed';
  }

  /** Revokes the tokens of a sign-in that went, after the answer: a slow service holds no one up. */
  const revokeLater = (signIn: ForgottenSignIn | null) => {
    if (signIn !== null) ports.later(() => ports.credentials.revoke(signIn));
  };

  /**
   * Lets go of credentials just saved, at `version`, by someone who may no longer manage: the
   * connection then holds nothing, and needs reconnecting. Nothing is let go of once someone
   * changed them in turn.
   */
  async function notKept(
    { workspaceId, connectionId }: StoredConnection,
    version: number,
    settings: McpSettings,
  ): Promise<void> {
    const gone = { ...settings, serviceAccount: null };
    await store.forgetSignIn(workspaceId, connectionId, version, gone, 'needs_reconnect');
    ports.log.warn(
      `${about(workspaceId, connectionId)} needs reconnecting: who replaced what it acts with may no longer.`,
      { workspaceId, connectionId },
    );
  }

  /**
   * Changes a connection that signs in, or acts as a service account: its name shown, or its
   * address, which forgets its sign-in or its credentials (its tokens and client secret go, a
   * sign-in's revoked as far as the service answers, and its tools), so it acts nowhere until someone signs in, or
   * enters credentials, again. It takes no key and no other header. Null when what it acts with
   * changed meanwhile: nothing was changed.
   */
  async function editWithToken(
    caller: Caller,
    stored: StoredConnection,
    auth: 'oauth' | 'client_credentials',
    change: McpConnectionEdit,
  ): Promise<McpEditing | null> {
    const { workspaceId, connectionId } = stored;
    const draft: McpDraft = {
      name: stored.name,
      displayName: change.displayName ?? stored.displayName,
      url: change.url ?? stored.settings.url,
      auth,
      apiKey: change.apiKey ?? '',
      ...(change.header === undefined ? {} : { header: change.header }),
      ...(change.scheme === undefined ? {} : { scheme: change.scheme }),
    };
    // Its name cannot change here, and its credentials are another route's.
    const problems = mcpDraftProblems(draft, policy).filter(
      ({ field }) => !['name', 'clientId', 'clientSecret', 'scope'].includes(field),
    );
    if (problems.length > 0) return { kind: 'invalid', problems };
    if (draft.url !== stored.settings.url) {
      const { credentialVersion } = stored;
      const forgotten = await store.forgetSignIn(
        workspaceId,
        connectionId,
        credentialVersion,
        settingsOf(draft),
      );
      if (forgotten.kind === 'changed') return null;
      revokeLater(forgotten.signIn);
    }
    if (change.displayName !== undefined) {
      const updated = await store.updateMcp(workspaceId, connectionId, {
        displayName: draft.displayName.trim(),
      });
      if (updated === 'not_found') return NOT_FOUND;
    }
    const connection = await viewFor(caller, connectionId);
    return connection === null ? NOT_FOUND : { kind: 'edited', connection };
  }

  /**
   * Changes a connection that holds a key (`edit`). A key is kept for the address it was given for:
   * one that comes with another address replaces it, and with none the edit is refused before
   * anything is saved or asked, so the stored key is never sent to a new address. Null when what it
   * acts with changed meanwhile: nothing was changed.
   */
  async function editKeyed(
    caller: Caller,
    sealer: BoundSealer,
    stored: StoredConnection,
    change: McpConnectionEdit,
  ): Promise<McpEditing | null> {
    const { probe } = ports;
    const { workspaceId, connectionId } = stored;
    const newKey = change.apiKey === undefined || change.apiKey === '' ? null : change.apiKey;
    const draft: McpDraft = {
      name: stored.name,
      displayName: change.displayName ?? stored.displayName,
      url: change.url ?? stored.settings.url,
      header: change.header ?? stored.settings.header,
      scheme: change.scheme ?? stored.settings.scheme,
      apiKey: newKey ?? '',
    };
    // The name cannot change here, and a key left out is kept, so neither is the edit's problem.
    const problems = mcpDraftProblems(draft, policy).filter(
      (problem) => problem.field !== 'name' && (newKey !== null || problem.field !== 'apiKey'),
    );
    if (newKey === null && draft.url !== stored.settings.url) problems.push(KEY_FOR_ITS_ADDRESS);
    const sendsKey = newKey !== null || change.header !== undefined || change.scheme !== undefined;
    if (sendsKey && change.shownUrl === undefined) {
      const field = newKey === null ? 'header' : 'apiKey';
      problems.push({ field, message: FOR_WHICH_ADDRESS });
    }
    if (problems.length > 0) return { kind: 'invalid', problems };

    const reaches =
      newKey !== null ||
      change.url !== undefined ||
      change.header !== undefined ||
      change.scheme !== undefined;
    const settings = settingsOf(draft);
    const updated = await store.updateMcp(workspaceId, connectionId, {
      ...(change.displayName === undefined ? {} : { displayName: draft.displayName.trim() }),
      ...(reaches ? { version: stored.credentialVersion, settings } : {}),
      ...(newKey === null
        ? {}
        : {
            secret: {
              ...sealed(sealer, stored, 'api_token', newKey),
              grantedBy: caller.personId,
            },
          }),
    });
    if (updated === 'not_found') return NOT_FOUND;
    if (updated === 'changed') return null;

    if (reaches) {
      // The connection as this edit left it: what its check finds is saved over that alone.
      const edited: StoredConnection = {
        ...stored,
        settings,
        credentialVersion: stored.credentialVersion + 1,
      };
      const unchecked = () =>
        store.saveCheck(workspaceId, connectionId, edited.credentialVersion, {
          tools: null,
          health: 'unchecked',
          reason: null,
        });
      let probed: Probed | 'unchecked' = 'unchecked';
      if (probe === null) {
        await unchecked();
      } else {
        // The key it has, when no new one came: one that does not open leaves it
        // `needs_reconnect` (`secretFor` says so).
        const held =
          newKey === null ? await ports.credentials.secretFor(edited, { recheck: true }) : null;
        const apiKey = newKey ?? (held?.kind === 'secret' ? held.secret : null);
        if (apiKey !== null) {
          probed = await probeAndSave(probe, edited, apiKey);
          if (probed === 'relay-unavailable') await unchecked();
        }
      }
      if (probed !== 'listed' && settings.url !== stored.settings.url) {
        await store.forgetTools(workspaceId, connectionId, edited.credentialVersion);
      }
    }
    const connection = await viewFor(caller, connectionId);
    return connection === null ? NOT_FOUND : { kind: 'edited', connection };
  }

  /** The agent team of the factory's latest files, or null with none, or with issues. */
  async function latestTeam(workspaceId: string, factory: Factory): Promise<AgentTeam | null> {
    const version = await ports.factories.version(workspaceId, factory.id, factory.latestVersion);
    if (!version || !hasAgentTeam(version.files)) return null;
    const { team, issues } = parseAgentTeam(version.files);
    return issues.length > 0 ? null : team;
  }

  return {
    /**
     * The workspace's connections as the caller sees them: every one for owners and admins; for a
     * member, the workspace's and those of the factories they see, each with only the grants to
     * factories they see.
     */
    async list(caller: Caller): Promise<McpConnectionsList> {
      const { workspaceId } = caller;
      const all = await store.listMcp(workspaceId);
      const [grants, lists, seen, actsAs] = await Promise.all([
        store.grants(workspaceId),
        store.toolLists(workspaceId),
        seenIds(caller),
        store.signedInAs(workspaceId),
      ]);
      return {
        canManage: mayManageConnections(caller.role),
        relayConfigured: ports.probe !== null,
        connections: all
          .filter((c) => c.factoryId === null || seen.has(c.factoryId))
          .map((c) => viewOf(c, grants, lists.get(c.connectionId), seen, actsAs)),
      };
    },

    /**
     * Connects a server: the connection, its key sealed for its row and its grants, in one
     * write; then, with a relay configured, the tools the relay reads with the key. A server that
     * cannot be read is kept, with the health that says why; with no relay, or one that does not
     * answer, it stays `unchecked`. A connection that signs in (`auth: 'oauth'`) is kept with no
     * key, `unchecked`, until a sign-in to it finishes (`mcpSignIn.ts`), which reads its tools. A
     * service account's (`auth: 'client_credentials'`) is kept only where the server takes one, at
     * the token host the person was shown, and accepted where it is another site's; then its token is asked for and its tools read, its
     * health saying why when they cannot be, as a key's does.
     */
    async add(caller: Caller, input: McpConnectionInput): Promise<McpAdding> {
      if (!mayManageConnections(caller.role)) return NOT_ALLOWED;
      const { sealer, probe } = ports;
      if (sealer === null) return NOT_CONFIGURED;
      const draft: McpDraft = {
        name: input.name,
        displayName: input.displayName,
        url: input.url,
        apiKey: input.apiKey,
        ...(input.header === undefined ? {} : { header: input.header }),
        ...(input.scheme === undefined ? {} : { scheme: input.scheme }),
        ...(input.auth === undefined ? {} : { auth: input.auth }),
        clientId: input.clientId,
        clientSecret: input.clientSecret,
        scope: input.scope,
      };
      const problems = mcpDraftProblems(draft, policy);
      if (problems.length > 0) return { kind: 'invalid', problems };
      const grants = await grantsFor(caller, input.owner, input.grants);
      if (!Array.isArray(grants)) return grants;

      const { workspaceId, personId } = caller;
      const connectionId = ports.ids.newId();
      const at = now();
      let settings = settingsOf(draft);
      let secret: CredentialToSave | null = null;
      if (settings.auth === 'client_credentials') {
        if (!mayTry(personId)) return { kind: 'too-many' };
        const { clientId = '', clientSecret = '', scope = '' } = draft;
        const found = await offerOf(draft.url, {
          tokenHost: input.tokenHost ?? '',
          acceptsOtherSite: input.acceptsOtherSite === true,
        });
        if (found.kind !== 'offer') return found;
        settings = serviceAccountSettings(draft.url, {
          ...found.offer,
          clientId,
          scope: scope === '' ? null : scope,
        });
        const here = { workspaceId, connectionId };
        secret = {
          kind: 'client_credentials',
          clientSecret: sealed(sealer, here, 'client_secret', clientSecret),
          token: null,
        };
      } else if (settings.auth === 'api_key') {
        const key = sealed(sealer, { workspaceId, connectionId }, 'api_token', draft.apiKey);
        secret = { kind: 'api_key', key };
      }
      const added: StoredConnection = {
        workspaceId,
        connectionId,
        factoryId: input.owner.kind === 'factory' ? input.owner.factoryId : null,
        name: draft.name,
        displayName: draft.displayName.trim(),
        settings,
        health: 'unchecked',
        reconnectReason: null,
        credentialVersion: 0,
        connectedBy: personId,
        connectedAt: at,
      };
      // The server may have taken its time: asked again, just before it is kept and just after.
      if (!(await mayStillManage(caller))) return NOT_ALLOWED;
      const inserted = await store.insertMcp({
        connection: added,
        secret,
        grants: grants.map((g) => ({ connectionId, ...g, grantedBy: personId, grantedAt: at })),
      });
      if (inserted === 'name_taken') return { kind: 'name-taken' };
      if (!(await mayStillManage(caller))) {
        await store.remove(workspaceId, connectionId);
        return NOT_ALLOWED;
      }
      if (probe !== null && settings.auth === 'api_key') {
        await probeAndSave(probe, added, draft.apiKey);
      }
      if (probe !== null && settings.auth === 'client_credentials') {
        const checked = await checkNow(probe, added);
        if (checked === 'token-unreachable') {
          await store.saveCheck(workspaceId, connectionId, 0, TOKEN_UNREACHABLE);
        }
      }
      const connection = await viewFor(caller, connectionId);
      if (connection === null) {
        throw new Error(`${about(workspaceId, connectionId)} was gone as soon as it was added`);
      }
      return { kind: 'added', connection };
    },

    /**
     * Changes a connection's name shown, address, header, scheme or key; its `name` and owner stay.
     * No key, or an empty one, keeps the sealed key, but for another address, which needs a key given
     * for it. A new key, header or scheme has a key sent, so it comes with the address the person was
     * shown (`shownUrl`): one another admin changed since is refused (`address-changed`) before
     * anything is saved or asked, so a key is never sent to an address they did not see. An edit that names the address, header,
     * scheme or a new key is checked again: by the relay with the key it now has, or `unchecked`
     * with no relay; a key that no longer opens leaves it `needs_reconnect`. The tools read from
     * an address it no longer has go, unless the relay read the new one's. An edit of the name
     * shown alone checks nothing. One that meets another's change of what the connection acts with,
     * or of its address, whether made since the person was shown it (`credentialVersion`) or as this
     * is saved, changes nothing and sends nothing (`connection-changed`).
     */
    async edit(
      caller: Caller,
      connectionId: string,
      change: McpConnectionEdit,
    ): Promise<McpEditing> {
      if (!mayManageConnections(caller.role)) return NOT_ALLOWED;
      const { sealer } = ports;
      if (sealer === null) return NOT_CONFIGURED;
      const stored = await store.findMcp(caller.workspaceId, connectionId);
      if (stored === null) return NOT_FOUND;
      const { auth, url } = stored.settings;
      if (change.shownUrl !== undefined && change.shownUrl !== url) {
        return { kind: 'address-changed' };
      }
      if (change.credentialVersion !== stored.credentialVersion) {
        return { kind: 'connection-changed' };
      }
      const edited =
        auth === 'api_key'
          ? await editKeyed(caller, sealer, stored, change)
          : await editWithToken(caller, stored, auth, change);
      if (edited !== null) return edited;
      // Never begun again over what someone else just saved: their key is for their address, and
      // the person edited another.
      const now = await store.findMcp(caller.workspaceId, connectionId);
      return now === null ? NOT_FOUND : { kind: 'connection-changed' };
    },

    /**
     * Replaces what a connection acts with, whichever it held, by a key or a service account's
     * credentials: checked with the server first, so a failed check changes nothing and says why,
     * unless the person asked to save them all the same (`saveAnyway`), as adding a connection
     * does. One another admin changed since the person was shown it (`credentialVersion`) is
     * `connection-changed`, before anything is asked or sent. The connection's id, name, owner, grants and plugin stay. What went is forgotten, and a
     * sign-in's tokens revoked as far as the service answers. A token got for a change that failed,
     * or lost to another, is left to run out. Who replaced it is kept with the secrets
     * (`granted_by`) and said in a log line, by ids. Someone who may no longer manage by the time
     * it is saved changes nothing, and what they saved as they lost that is let go of.
     */
    async replaceCredentials(
      caller: Caller,
      connectionId: string,
      input: McpCredentialsInput,
    ): Promise<McpReplacing> {
      if (!mayManageConnections(caller.role)) return NOT_ALLOWED;
      const { sealer } = ports;
      if (sealer === null) return NOT_CONFIGURED;
      const { workspaceId, personId } = caller;
      const stored = await store.findMcp(workspaceId, connectionId);
      if (stored === null) return NOT_FOUND;
      const draft: McpDraft = {
        name: stored.name,
        displayName: stored.displayName,
        url: input.url,
        auth: input.auth,
        apiKey: input.auth === 'api_key' ? input.apiKey : '',
        ...(input.auth === 'api_key'
          ? {
              ...(input.header === undefined ? {} : { header: input.header }),
              ...(input.scheme === undefined ? {} : { scheme: input.scheme }),
            }
          : { clientId: input.clientId, clientSecret: input.clientSecret, scope: input.scope }),
      };
      const problems = mcpDraftProblems(draft, policy).filter(({ field }) => field !== 'name');
      if (problems.length > 0) return { kind: 'invalid', problems };
      if (stored.settings.url !== input.url) return { kind: 'address-changed' };
      if (stored.credentialVersion !== input.credentialVersion) {
        return { kind: 'connection-changed' };
      }
      if (!mayTry(personId)) return { kind: 'too-many' };

      let settings = settingsOf(draft);
      if (input.auth === 'client_credentials') {
        const found = await offerOf(input.url, {
          tokenHost: input.tokenHost,
          acceptsOtherSite: input.acceptsOtherSite === true,
        });
        if (found.kind !== 'offer') return found;
        const { clientId, scope = '' } = input;
        settings = serviceAccountSettings(input.url, {
          ...found.offer,
          clientId,
          scope: scope === '' ? null : scope,
        });
      }
      const secret = input.auth === 'api_key' ? input.apiKey : input.clientSecret;
      const tried = await tryCredentials(stored, settings, secret);
      if (tried.problem !== null && input.saveAnyway !== true) {
        return tried.problem === 'relay-not-configured' || tried.problem === 'relay-unavailable'
          ? { kind: tried.problem }
          : { kind: 'check-failed', reason: tried.problem };
      }

      const here = { workspaceId, connectionId };
      const { token } = tried;
      const credential: CredentialToSave =
        input.auth === 'api_key'
          ? { kind: 'api_key', key: sealed(sealer, here, 'api_token', secret) }
          : {
              kind: 'client_credentials',
              clientSecret: sealed(sealer, here, 'client_secret', secret),
              token:
                token === null
                  ? null
                  : {
                      ...sealed(sealer, here, 'access_token', token.token),
                      issuedAt: token.issuedAt,
                      expiresAt: token.expiresAt,
                    },
            };
      // Asked again, just before it is saved and just after: the check took its time.
      if (!(await mayStillManage(caller))) return NOT_ALLOWED;
      const saved = await store.replaceCredential(workspaceId, connectionId, {
        version: stored.credentialVersion,
        settings,
        credential,
        grantedBy: personId,
        outcome: tried.outcome,
      });
      if (saved.kind === 'not_found') return NOT_FOUND;
      if (saved.kind === 'changed') return { kind: 'connection-changed' };
      ports.log.info(
        `${about(workspaceId, connectionId)}: ${personId} replaced what it acts with (${stored.settings.auth} by ${settings.auth}).`,
        { workspaceId, connectionId, personId },
      );
      revokeLater(saved.replaced);
      if (!(await mayStillManage(caller))) {
        await notKept(stored, stored.credentialVersion + 1, settings);
        return NOT_ALLOWED;
      }
      const connection = await viewFor(caller, connectionId);
      return connection === null ? NOT_FOUND : { kind: 'replaced', connection };
    },

    /**
     * Sets which factories may use a connection, and how, as a whole. A factory's own connection
     * keeps its one grant, for its factory, `read` unless the choice for it says `write`. A grant
     * that stays as it was keeps who granted it and when.
     */
    async setGrants(
      caller: Caller,
      connectionId: string,
      wanted: readonly GrantChoice[],
    ): Promise<McpGranting> {
      if (!mayManageConnections(caller.role)) return NOT_ALLOWED;
      const { workspaceId, personId } = caller;
      const stored = await store.findMcp(workspaceId, connectionId);
      if (stored === null) return NOT_FOUND;
      const grants = await grantsFor(caller, ownerOf(stored), wanted);
      if (!Array.isArray(grants)) return grants;

      const held = (await store.grants(workspaceId)).filter((g) => g.connectionId === connectionId);
      const at = now();
      const rows = grants.map(
        (g): Grant =>
          held.find((h) => h.factoryId === g.factoryId && h.access === g.access) ?? {
            connectionId,
            ...g,
            grantedBy: personId,
            grantedAt: at,
          },
      );
      if ((await store.replaceGrants(workspaceId, connectionId, rows)) === 'not_found') {
        return NOT_FOUND;
      }
      const connection = await viewFor(caller, connectionId);
      return connection === null ? NOT_FOUND : { kind: 'granted', connection };
    },

    /**
     * Asks the relay to read the server's tools again, with the connection's key, and saves what
     * it read (`ok`), or the health that says why it could not (the list as it was). A key that
     * does not open (another key's, or another row's), or an address or header Consola would not
     * save today, leaves it `needs_reconnect`, and nothing is asked. A relay that does not answer
     * changes nothing (`relay-unavailable`), and neither does a token address that does not
     * (`check-failed`, with the reason a switch has).
     */
    async check(caller: Caller, connectionId: string): Promise<McpChecking> {
      if (!mayManageConnections(caller.role)) return NOT_ALLOWED;
      const { sealer, probe } = ports;
      if (probe === null) return { kind: 'relay-not-configured' };
      if (sealer === null) return NOT_CONFIGURED;
      const { workspaceId } = caller;
      for (let tried = 1; tried <= CHECKS; tried += 1) {
        const stored = await store.findMcp(workspaceId, connectionId);
        if (stored === null) return NOT_FOUND;
        const checked = await checkNow(probe, stored);
        if (checked === 'relay-unavailable') return { kind: 'relay-unavailable' };
        if (checked === 'token-unreachable') {
          return { kind: 'check-failed', reason: 'token_unreachable' };
        }
        if (checked !== 'unavailable') break;
        const now = await store.findMcp(workspaceId, connectionId);
        if (now?.credentialVersion === stored.credentialVersion) {
          return { kind: 'relay-unavailable' };
        }
        // Given other credentials, or another address, as it was checked: checked as it is now.
      }
      const connection = await viewFor(caller, connectionId);
      return connection === null ? NOT_FOUND : { kind: 'checked', connection };
    },

    /**
     * Removes a connection, with its key, its sign-in or its credentials, grants, tools and calls. A
     * sign-in's tokens are revoked as far as the service answers.
     */
    async remove(caller: Caller, connectionId: string): Promise<McpRemoving> {
      if (!mayManageConnections(caller.role)) return NOT_ALLOWED;
      const { workspaceId } = caller;
      const stored = await store.findMcp(workspaceId, connectionId);
      if (stored === null) return NOT_FOUND;
      const removed = await store.remove(workspaceId, connectionId);
      if (removed.kind === 'not_found') return NOT_FOUND;
      revokeLater(removed.signIn);
      return { kind: 'removed' };
    },

    /**
     * Reads the server's tools with a sign-in's token that would replace what `stored` holds
     * (`settings`, as it would be). Nothing is saved: what it read is the sign-in's to save with itself.
     */
    async trySignIn(
      stored: StoredConnection,
      settings: McpSettings,
      token: string,
    ): Promise<TriedSignIn> {
      const { problem, outcome } = await tryCredentials(stored, settings, token);
      if (problem === null) return { kind: 'works', outcome };
      return problem === 'unauthorized' || problem === 'refused'
        ? { kind: 'refused' }
        : { kind: 'not-checked' };
    },

    /** Reads a signed-in connection's tools with its new token, once its sign-in is saved. */
    async afterSignIn(target: { workspaceId: string; connectionId: string }): Promise<void> {
      const { probe } = ports;
      if (probe === null) return;
      const stored = await store.findMcp(target.workspaceId, target.connectionId);
      if (stored !== null) await checkNow(probe, stored);
    },

    /**
     * The Connections section of a factory the caller sees: its own connections and the
     * workspace's granted to it, and each agent of its latest files with the servers it names,
     * what they resolve to and its problems. A factory with no team, or a team with issues, has
     * no agents here.
     */
    async forFactory(caller: Caller, factoryId: string): Promise<FactoryMcpRead> {
      const factory = await seenFactory(ports.teams, ports.factories, caller, factoryId);
      if (!factory) return NOT_FOUND;
      const { workspaceId } = caller;
      const all = await store.listMcp(workspaceId);
      const [grants, lists, seen, team, actsAs] = await Promise.all([
        store.grants(workspaceId),
        store.toolLists(workspaceId),
        seenIds(caller),
        latestTeam(workspaceId, factory),
        store.signedInAs(workspaceId),
      ]);
      const available = availableToFactory(factory.id, all, grants, lists);
      const access = new Map(available.map((a) => [a.connectionId, a]));
      const ownNames = new Set(available.filter((a) => a.ownedByFactory).map((a) => a.name));
      const connections = all.flatMap((c) => {
        const held = access.get(c.connectionId);
        return held === undefined
          ? []
          : [
              {
                ...viewOf(c, grants, lists.get(c.connectionId), seen, actsAs),
                access: held.access,
                // The factory's own connection of a name wins in resolution (`resolveAgentServers`).
                shadowed: !held.ownedByFactory && ownNames.has(held.name),
              },
            ];
      });
      return {
        kind: 'found',
        view: {
          canManage: mayManageConnections(caller.role),
          connections,
          agents: (team?.agents ?? []).map((agent) => agentView(agent, available)),
        },
      };
    },

    /**
     * Each agent's servers for a run of the factory, for the system as it starts one (no caller):
     * see `RunServers`. A team that names no server reads nothing.
     */
    async serversForRun(
      workspaceId: string,
      factoryId: string,
      team: AgentTeam,
    ): Promise<RunServers> {
      const resolved = new Map<string, ResolvedServer[]>();
      const problems = new Map<string, ServerProblem[]>();
      const naming = team.agents.filter((agent) => (agent.mcpServers ?? []).length > 0);
      if (naming.length === 0) return { resolved, problems };
      const [all, grants, lists] = await Promise.all([
        store.listMcp(workspaceId),
        store.grants(workspaceId),
        store.toolLists(workspaceId),
      ]);
      const available = availableToFactory(factoryId, all, grants, lists);
      for (const agent of naming) {
        resolved.set(agent.name, resolveAgentServers(agent.mcpServers ?? [], available).resolved);
        const found = agentServerProblems(agent, available);
        if (found.length > 0) problems.set(agent.name, found);
      }
      return { resolved, problems };
    },
  };
}

function agentView(agent: TeamAgent, available: readonly AvailableConnection[]): AgentServersView {
  const servers = agent.mcpServers ?? [];
  const { resolved } = resolveAgentServers(servers, available);
  return {
    agent: agent.name,
    servers: servers.map((server) => {
      const found = resolved.find((r) => r.name === server.name);
      return {
        name: server.name,
        connectionId: found?.connectionId ?? null,
        tools: found?.tools ?? [],
      };
    }),
    problems: agentServerProblems(agent, available),
  };
}

/** The use cases of MCP connections, as `createMcpConnections` makes them. */
export type McpConnections = ReturnType<typeof createMcpConnections>;
