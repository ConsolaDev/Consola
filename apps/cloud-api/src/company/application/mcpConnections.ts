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
  resolveAgentServers,
  sealBinding,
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
import { tokenHostOf } from '../domain/mcpServiceAccount.js';
import type { CheckFailure, NoClientCredentialsReason } from '../domain/mcpServiceAccount.js';
import type {
  BoundSealer,
  ConnectionStore,
  ForgottenSignIn,
  Later,
  ProbeAnswer,
  RelayProbe,
  StoredSecret,
} from './connectionPorts.js';
import { seenFactory } from './factories.js';
import { SERVER_REFUSED } from './mcpCredentials.js';
import type { McpCredentials } from './mcpCredentials.js';
import type { Clock, FactoryStore, Ids, TeamStore } from './ports.js';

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
 * probe, in `add`, `edit` and `check`. No answer, report or error holds it: a view has no field
 * for it, and a report line names ids alone. cloud-api never connects to the server: the relay
 * does (`RelayProbe`).
 *
 * A connection may sign in instead (`auth: 'oauth'`, CON-270): it is added with no key, signed in
 * to by `mcpSignIn.ts`, and acts as the person who signed in, whose id its view names (`actsAs`).
 * Its calls carry its access token (`McpCredentials`, which refreshes it). Its address changing,
 * its removal, and that person leaving the workspace forget its sign-in, and the tokens that went
 * are revoked as far as the service answers, after the answer. One that needs reconnecting is not
 * used until it is.
 */

/** What MCP connections need. */
export type McpConnectionPorts = {
  store: ConnectionStore;
  /** Null without `CONNECTION_SECRETS_KEY`: no key can be sealed or opened, so none is added or changed. */
  sealer: BoundSealer | null;
  /** The relay's internal door, or null when no relay is configured: then nothing is checked. */
  probe: RelayProbe | null;
  teams: TeamStore;
  /** The factories, and their versions' files, whose agent teams name servers. */
  factories: FactoryStore;
  clock: Clock;
  ids: Ids;
  /** What a connection's calls carry: its key, or its sign-in's token, refreshed. */
  credentials: Pick<McpCredentials, 'secretFor' | 'revoke'>;
  /** Runs what need not hold the answer up, once it is sent. */
  later: Later;
  /** Whether an address may be `http` to loopback (`RELAY_ALLOW_LOOPBACK`, in development). */
  loopback: boolean;
  /** Hears what went wrong on the relay's side or with a key, by ids alone, one line each. */
  report: (line: string) => void;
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
  owner: Owner;
  health: ConnectionHealth;
  /** Why it needs reconnecting, when the page says more than that; null otherwise. */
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
export type McpConnectionInput = McpDraft & { owner: Owner; grants: GrantChoice[] };

const NOT_ALLOWED = { kind: 'not-allowed' } as const;
const NOT_FOUND = { kind: 'not-found' } as const;
const NOT_CONFIGURED = { kind: 'not-configured' } as const;
const FACTORY_NOT_FOUND = { kind: 'factory-not-found' } as const;

/** Why a service account's credentials could not be sent anywhere: nothing was sent, or saved. */
export type NoServiceAccount =
  | { kind: 'no-client-credentials'; reason: NoClientCredentialsReason }
  /** The server's token address is on another host than the one the person was shown. */
  | { kind: 'token-host-moved' }
  | { kind: 'relay-not-configured' }
  | { kind: 'relay-unavailable' };

/** What a connection acts with from now on, as a person sent it. */
export type McpCredentialsInput =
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
      saveAnyway?: boolean | undefined;
    };

export type McpReplacing =
  | { kind: 'replaced'; connection: McpConnectionView }
  | { kind: 'invalid'; problems: DraftProblem[] }
  /** The new credentials could not be used, and `saveAnyway` was not asked: nothing changed. */
  | { kind: 'check-failed'; reason: CheckFailure }
  /** The connection's address is not the one the person was shown. */
  | { kind: 'address-changed' }
  /** Someone changed its credentials or address while these were checked. */
  | { kind: 'connection-changed' }
  | NoServiceAccount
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
  /** No `CONNECTION_SECRETS_KEY`: the key cannot be sealed. */
  | typeof NOT_CONFIGURED;

export type McpEditing =
  | { kind: 'edited'; connection: McpConnectionView }
  | { kind: 'invalid'; problems: DraftProblem[] }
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

/** What a server told the relay. */
type Told = Exclude<ProbeAnswer, { kind: 'relay_unavailable' }>;

/** What a probe came to, once saved. */
type Probed = 'listed' | 'failed' | 'relay-unavailable';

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
    const [connection, grants, lists, seen, actsAs] = await Promise.all([
      store.findMcp(workspaceId, connectionId),
      store.grants(workspaceId),
      store.toolLists(workspaceId),
      seenIds(caller),
      store.signedInAs(workspaceId),
    ]);
    if (connection === null) return null;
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

  const sealedKey = (
    sealer: BoundSealer,
    workspaceId: string,
    connectionId: string,
    apiKey: string,
  ): StoredSecret => ({
    sealed: sealer.seal(apiKey, sealBinding(workspaceId, connectionId, 'api_token')),
    keyId: sealer.keyId,
  });

  /**
   * Asks the relay to read the server's tools with `secret` (its key, or its sign-in's token). Null
   * when the relay did not answer, or the probe threw, which is reported: nothing was learnt. What
   * the relay says of a failure is neither kept nor logged: it can quote the server.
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
    ports.report(`The relay did not answer for ${about(workspaceId, connectionId)}.`);
    return null;
  }

  /** Saves what a server told: its tools and `ok`, or the health a failure leaves (its tools as they were). */
  async function save(workspaceId: string, connectionId: string, answer: Told): Promise<Probed> {
    if (answer.kind === 'tools') {
      await store.saveTools(workspaceId, connectionId, {
        tools: answer.tools,
        toolsHash: answer.toolsHash,
        readAt: now(),
      });
      await store.setHealth(workspaceId, connectionId, 'ok');
      return 'listed';
    }
    await store.setHealth(workspaceId, connectionId, HEALTH_OF[answer.kind]);
    return 'failed';
  }

  /** Asks for the server's tools with an API key, and saves what it told. */
  async function probeAndSave(
    probe: RelayProbe,
    workspaceId: string,
    connectionId: string,
    settings: McpSettings,
    apiKey: string,
  ): Promise<Probed> {
    const answer = await ask(probe, workspaceId, connectionId, settings, apiKey);
    return answer === null ? 'relay-unavailable' : save(workspaceId, connectionId, answer);
  }

  const needsReconnect = async (workspaceId: string, connectionId: string, why: string) => {
    await store.setHealth(workspaceId, connectionId, 'needs_reconnect');
    ports.report(`${about(workspaceId, connectionId)} needs reconnecting: ${why}`);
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
        apiKey: connection.settings.auth === 'oauth' ? '' : 'stored',
      },
      policy,
    ).some((problem) => problem.field === 'url' || problem.field === 'header');

  /**
   * Reads the tools of a connection as it is now, with what its calls carry: the Check. A sign-in's
   * token that the server answers 401 to is renewed, once, and the server asked once more. Only when
   * it takes neither, or there is no renewing it, does the connection need reconnecting, unless
   * someone signed in again meanwhile: it is a sign-in to begin again, not a refusal of the connection.
   */
  async function checkNow(
    probe: RelayProbe,
    stored: StoredConnection,
  ): Promise<Probed | 'needs-reconnect' | 'unavailable'> {
    const { workspaceId, connectionId } = stored;
    if (!reachable(stored)) {
      await needsReconnect(workspaceId, connectionId, 'its address or header cannot be read.');
      return 'needs-reconnect';
    }
    // A person's Check: what needed reconnecting is tried again, and may turn out to work.
    const credential = await ports.credentials.secretFor(stored, { recheck: true });
    if (credential.kind === 'needs_reconnect') return 'needs-reconnect';
    if (credential.kind === 'unavailable') return 'unavailable';
    const { settings } = stored;
    const answer = await ask(probe, workspaceId, connectionId, settings, credential.secret);
    if (answer === null) return 'relay-unavailable';
    if (answer.kind !== 'unauthorized' || credential.sealed === null) {
      return save(workspaceId, connectionId, answer);
    }

    const renewed = await ports.credentials.secretFor(stored, {
      recheck: true,
      refused: credential.sealed,
    });
    if (renewed.kind === 'needs_reconnect') return 'needs-reconnect';
    if (renewed.kind === 'unavailable') return 'unavailable';
    const again = await ask(probe, workspaceId, connectionId, settings, renewed.secret);
    if (again === null) return 'relay-unavailable';
    if (again.kind !== 'unauthorized') return save(workspaceId, connectionId, again);
    const set = await store.needsReconnect(workspaceId, connectionId, renewed.sealed);
    if (set === 'set') {
      ports.report(`${about(workspaceId, connectionId)} needs reconnecting: ${SERVER_REFUSED}`);
    }
    return 'failed';
  }

  /** Revokes the tokens of a sign-in that went, after the answer: a slow service holds no one up. */
  const revokeLater = (signIn: ForgottenSignIn | null) => {
    if (signIn !== null) ports.later(() => ports.credentials.revoke(signIn));
  };

  /**
   * Changes a connection that signs in: its name shown, or its address, which forgets its sign-in
   * (its tokens and client secret go, revoked as far as the service answers, and its tools), so
   * it acts nowhere until someone signs in again. It takes no key and no other header.
   */
  async function editSignedIn(
    caller: Caller,
    stored: StoredConnection,
    change: Partial<Omit<McpDraft, 'name'>>,
  ): Promise<McpEditing> {
    const { workspaceId, connectionId } = stored;
    const draft: McpDraft = {
      name: stored.name,
      displayName: change.displayName ?? stored.displayName,
      url: change.url ?? stored.settings.url,
      auth: 'oauth',
      apiKey: change.apiKey ?? '',
      ...(change.header === undefined ? {} : { header: change.header }),
      ...(change.scheme === undefined ? {} : { scheme: change.scheme }),
    };
    const problems = mcpDraftProblems(draft, policy).filter((problem) => problem.field !== 'name');
    if (problems.length > 0) return { kind: 'invalid', problems };
    if (change.displayName !== undefined) {
      const updated = await store.updateMcp(workspaceId, connectionId, {
        displayName: draft.displayName.trim(),
      });
      if (updated === 'not_found') return NOT_FOUND;
    }
    if (draft.url !== stored.settings.url) {
      revokeLater(await store.forgetSignIn(workspaceId, connectionId, settingsOf(draft)));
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
      const [all, grants, lists, seen, actsAs] = await Promise.all([
        store.listMcp(workspaceId),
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
     * key, `unchecked`, until a sign-in to it finishes (`mcpSignIn.ts`), which reads its tools.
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
      };
      const problems = mcpDraftProblems(draft, policy);
      if (problems.length > 0) return { kind: 'invalid', problems };
      const grants = await grantsFor(caller, input.owner, input.grants);
      if (!Array.isArray(grants)) return grants;

      const { workspaceId, personId } = caller;
      const connectionId = ports.ids.newId();
      const at = now();
      const settings = settingsOf(draft);
      const inserted = await store.insertMcp({
        connection: {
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
        },
        secret:
          settings.auth === 'oauth'
            ? null
            : sealedKey(sealer, workspaceId, connectionId, draft.apiKey),
        grants: grants.map((g) => ({ connectionId, ...g, grantedBy: personId, grantedAt: at })),
      });
      if (inserted === 'name_taken') return { kind: 'name-taken' };
      if (probe !== null && settings.auth === 'api_key') {
        await probeAndSave(probe, workspaceId, connectionId, settings, draft.apiKey);
      }
      const connection = await viewFor(caller, connectionId);
      if (connection === null) {
        throw new Error(`${about(workspaceId, connectionId)} was gone as soon as it was added`);
      }
      return { kind: 'added', connection };
    },

    /**
     * Changes a connection's name shown, address, header, scheme or key; its `name` and owner stay.
     * No key, or an empty one, keeps the sealed key. An edit that names the address, header,
     * scheme or a new key is checked again: by the relay with the key it now has, or `unchecked`
     * with no relay; a key that no longer opens leaves it `needs_reconnect`. The tools read from
     * an address it no longer has go, unless the relay read the new one's. An edit of the name
     * shown alone checks nothing.
     */
    async edit(
      caller: Caller,
      connectionId: string,
      change: Partial<Omit<McpDraft, 'name'>>,
    ): Promise<McpEditing> {
      if (!mayManageConnections(caller.role)) return NOT_ALLOWED;
      const { sealer, probe } = ports;
      if (sealer === null) return NOT_CONFIGURED;
      const { workspaceId } = caller;
      const stored = await store.findMcp(workspaceId, connectionId);
      if (stored === null) return NOT_FOUND;
      if (stored.settings.auth === 'oauth') return editSignedIn(caller, stored, change);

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
      if (problems.length > 0) return { kind: 'invalid', problems };

      const reaches =
        newKey !== null ||
        change.url !== undefined ||
        change.header !== undefined ||
        change.scheme !== undefined;
      const settings = settingsOf(draft);
      const updated = await store.updateMcp(workspaceId, connectionId, {
        ...(change.displayName === undefined ? {} : { displayName: draft.displayName.trim() }),
        ...(reaches ? { settings } : {}),
        ...(newKey === null
          ? {}
          : { secret: sealedKey(sealer, workspaceId, connectionId, newKey) }),
      });
      if (updated === 'not_found') return NOT_FOUND;

      if (reaches) {
        let probed: Probed | 'unchecked' = 'unchecked';
        if (probe === null) {
          await store.setHealth(workspaceId, connectionId, 'unchecked');
        } else {
          // The key it has, when no new one came: one that does not open leaves it
          // `needs_reconnect` (`secretFor` says so).
          const held =
            newKey === null ? await ports.credentials.secretFor(stored, { recheck: true }) : null;
          const apiKey = newKey ?? (held?.kind === 'secret' ? held.secret : null);
          if (apiKey !== null) {
            probed = await probeAndSave(probe, workspaceId, connectionId, settings, apiKey);
            if (probed === 'relay-unavailable') {
              await store.setHealth(workspaceId, connectionId, 'unchecked');
            }
          }
        }
        if (probed !== 'listed' && settings.url !== stored.settings.url) {
          await store.forgetTools(workspaceId, connectionId);
        }
      }
      const connection = await viewFor(caller, connectionId);
      return connection === null ? NOT_FOUND : { kind: 'edited', connection };
    },

    /** Replaces what a connection acts with. (The contract's commit: not built yet.) */
    // oxlint-disable-next-line typescript/require-await -- built in the next commit
    async replaceCredentials(
      _caller: Caller,
      _connectionId: string,
      _input: McpCredentialsInput,
    ): Promise<McpReplacing> {
      return NOT_CONFIGURED;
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
     * changes nothing (`relay-unavailable`).
     */
    async check(caller: Caller, connectionId: string): Promise<McpChecking> {
      if (!mayManageConnections(caller.role)) return NOT_ALLOWED;
      const { sealer, probe } = ports;
      if (probe === null) return { kind: 'relay-not-configured' };
      if (sealer === null) return NOT_CONFIGURED;
      const { workspaceId } = caller;
      const stored = await store.findMcp(workspaceId, connectionId);
      if (stored === null) return NOT_FOUND;

      const checked = await checkNow(probe, stored);
      if (checked === 'relay-unavailable' || checked === 'unavailable') {
        return { kind: 'relay-unavailable' };
      }
      const connection = await viewFor(caller, connectionId);
      return connection === null ? NOT_FOUND : { kind: 'checked', connection };
    },

    /**
     * Removes a connection, with its key or its sign-in, grants, tools and calls. The tokens that
     * went with it are revoked as far as the service answers.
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
      const [all, grants, lists, seen, team, actsAs] = await Promise.all([
        store.listMcp(workspaceId),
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
