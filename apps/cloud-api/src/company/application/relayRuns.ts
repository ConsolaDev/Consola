import { isEnded } from '../domain/cloudSession.js';
import { availableToFactory, credentialHeaders } from '../domain/mcpConnections.js';
import { RELAY_ANSWER_SECONDS, relayTokenEnds, toolsUnderGrant } from '../domain/relay.js';
import type { McpCallRecord, RelayCall, RelayResolve } from '../domain/relay.js';
import type { AgentGiven } from '../domain/runServers.js';
import type { ConnectionStore, RelayTokens, RelayTokenStore } from './connectionPorts.js';
import type { McpCredentials } from './mcpCredentials.js';
import type { Clock, CloudSessionStore, Ids } from './ports.js';

/*
 * A run's way to its factory's MCP servers through the relay (CON-227). The app makes a token for
 * each agent of the run that names a server as the run starts (`mint`), and keeps only its hash,
 * with the servers and tools that agent was given. The relay, which holds no database and no key, asks what a token reaches on a server
 * (`resolve`) and reports the calls agents made (`recordCalls`).
 *
 * `resolve` opens the connection's key, or its sign-in's access token (refreshed first when it is
 * close to its end, `McpCredentials`), to hand it to the relay, in the answer's headers. No report
 * line holds the key, the token, the headers or the run's token: a line names ids alone.
 */

/** What the relay's use cases need. */
export type RelayRunPorts = {
  store: ConnectionStore;
  /** Where each agent's token is kept, by its hash. */
  tokens: RelayTokenStore;
  /** Makes a token. */
  tokenMaker: RelayTokens;
  /** Whether a run's session still runs. */
  sessions: Pick<CloudSessionStore, 'find'>;
  /**
   * What a connection's calls carry: its key, or its sign-in's token, refreshed. Without
   * `CONNECTION_SECRETS_KEY` nothing opens, and no server resolves.
   */
  credentials: Pick<McpCredentials, 'secretFor' | 'refusedAgain'>;
  clock: Clock;
  /** A recorded call's id. */
  ids: Ids;
  /** Hears what went wrong, by ids alone, one line each. */
  report: (line: string) => void;
};

/** A run's start, as `mint` keeps it. */
export type RelayRunStart = {
  workspaceId: string;
  sessionId: string;
  factoryId: string;
  /** Each agent that names a server, with its own servers. */
  agents: readonly AgentGiven[];
};

/**
 * What a token reaches on a server: `resolved`, with the answer; `unknown` for a token or server
 * the run does not have, a connection gone, no longer granted to the run's factory or that needs
 * reconnecting, or none of the run's tools left under the grant as it is now; `ended` once the
 * run's session ended, or its token is past its 12 hours (`RELAY_TOKEN_SECONDS`), with the run as
 * the token's own row names it, so the relay ends every token of it; `unavailable` when no
 * credential can be had now, which may pass.
 */
export type RelayResolving =
  | { kind: 'resolved'; answer: RelayResolve }
  | { kind: 'unknown' }
  | { kind: 'ended'; workspaceId: string; sessionId: string }
  | { kind: 'unavailable' };

/** A credential its server answered 401 to, by the hash of its headers: see `resolve`. */
export type RefusedCredential = { credential: string; again: boolean };

const UNKNOWN = { kind: 'unknown' } as const;
const UNAVAILABLE = { kind: 'unavailable' } as const;

const runKey = (workspaceId: string, sessionId: string) => JSON.stringify([workspaceId, sessionId]);

export function createRelayRuns(ports: RelayRunPorts) {
  const { store, tokens } = ports;
  const at = (seconds: number) => new Date(seconds * 1000).toISOString();
  /** Which credential some headers carry, as the relay names one: the hash of their JSON, names sorted. */
  const hashOfHeaders = (headers: Record<string, string>) =>
    ports.tokenMaker.hashOf(
      JSON.stringify(
        Object.fromEntries(Object.entries(headers).sort(([a], [b]) => (a < b ? -1 : 1))),
      ),
    );

  return {
    /**
     * Gives each agent of a run that names a server a relay token of its own, for the servers its
     * own file names as they resolved when the run started, and keeps the tokens' hashes alone, all
     * of them or none. `handAgentRun` calls it as a run starts; a second token for one agent of a
     * session throws.
     */
    async mint(input: RelayRunStart): Promise<Array<{ agent: string; token: string }>> {
      const createdAt = at(ports.clock.nowSeconds());
      const minted = input.agents.map(({ agent, servers }) => {
        const { token, hash } = ports.tokenMaker.mint();
        const run = {
          workspaceId: input.workspaceId,
          sessionId: input.sessionId,
          agent,
          factoryId: input.factoryId,
          servers: servers.map((server) => ({ ...server, tools: [...server.tools] })),
          createdAt,
        };
        return { token, run, tokenHash: hash };
      });
      await tokens.insert(minted.map(({ run, tokenHash }) => ({ run, tokenHash })));
      return minted.map(({ run, token }) => ({ agent: run.agent, token }));
    },

    /**
     * What the token whose hash is `tokenHash` reaches on `server`, checked in this order: the
     * token is one the app made; it is not past its 12 hours, and its session has not ended
     * (`starting` or `running`); the token's agent was given the server; its connection is still
     * there, and still granted to the run's factory (a factory's own connection has its grant too);
     * it does not read `needs_reconnect`; some of its tools are left under the grant as it is now
     * (`toolsUnderGrant`); its key opens, or its sign-in's token does (refreshed when close to its
     * end). The tools are those that agent was given as the run started, never more, that the
     * checked list still has: a grant lowered to `read`, or a server its file named bare, keeps
     * only those the list marks read-only, and no list read keeps none. Another agent's tools are
     * never among them, whatever server the two share. The answer is never kept past the token's
     * end.
     * The connection's health is the last check's word, and a server unreachable then may answer
     * now, so only `needs_reconnect` is asked: the run is told what it is told of a connection
     * that is gone (`unknown`, which the relay says in words), until someone reconnects it. A key
     * that does not open, a sign-in gone or a refresh refused leaves it so. A refresh the relay or
     * the service did not answer in time changes nothing, and is `unavailable`: the run asks again.
     *
     * `refused`: the server answered 401 to a credential as the relay connected. When it is a service
     * account's token and still the one held, a new one is got with its client id and secret, once;
     * when that new one was refused too (`again`), the connection needs a person
     * (`credentials_refused`), and nothing is answered. Any other credential is answered as it is
     * now: the one refused may have been replaced meanwhile. (A sign-in's token is not renewed for a
     * run's 401, nor a key judged by it: a person's Check does that.)
     */
    async resolve(
      tokenHash: string,
      server: string,
      refused?: RefusedCredential,
    ): Promise<RelayResolving> {
      const run = await tokens.findByHash(tokenHash);
      if (run === null) return UNKNOWN;
      const { workspaceId, sessionId, factoryId } = run;
      const ends = relayTokenEnds(run);
      const ended = { kind: 'ended', workspaceId, sessionId } as const;
      if (ports.clock.nowSeconds() >= ends) return ended;
      const session = await ports.sessions.find(sessionId);
      if (session === null || session.workspaceId !== workspaceId || isEnded(session.status)) {
        return ended;
      }
      // An agent's file names a server once.
      const given = run.servers.find((each) => each.name === server);
      if (given === undefined) return UNKNOWN;
      const { connectionId } = given;
      const [connection, grants, lists] = await Promise.all([
        store.findMcp(workspaceId, connectionId),
        store.grants(workspaceId),
        store.toolLists(workspaceId),
      ]);
      if (connection === null) return UNKNOWN;
      const [available] = availableToFactory(factoryId, [connection], grants, lists);
      if (available === undefined || available.needsReconnect) return UNKNOWN;
      const tools = toolsUnderGrant(given, available);
      if (tools.length === 0) return UNKNOWN;
      const about = `MCP connection ${connectionId} (workspace ${workspaceId}, session ${sessionId})`;
      // One that needs reconnecting is set so, and said, by `secretFor`.
      let credential = await ports.credentials.secretFor(connection);
      if (
        refused !== undefined &&
        connection.settings.auth === 'client_credentials' &&
        credential.kind === 'secret' &&
        refused.credential ===
          hashOfHeaders(credentialHeaders(connection.settings, credential.secret))
      ) {
        if (refused.again) {
          await ports.credentials.refusedAgain(connection, credential.sealed);
          return UNKNOWN;
        }
        credential = await ports.credentials.secretFor(connection, { refused: credential.sealed });
      }
      if (credential.kind === 'needs_reconnect') return UNKNOWN;
      if (credential.kind === 'unavailable') {
        ports.report(
          `${about}: no credential could be had for it (no CONNECTION_SECRETS_KEY, or a refresh not answered), so the relay got none.`,
        );
        return UNAVAILABLE;
      }
      return {
        kind: 'resolved',
        answer: {
          sessionId,
          workspaceId,
          factoryId,
          connectionId,
          url: connection.settings.url,
          headers: credentialHeaders(connection.settings, credential.secret),
          tools,
          until: at(
            Math.min(
              ports.clock.nowSeconds() + RELAY_ANSWER_SECONDS,
              ends,
              // A token that lives less than a minute is never kept past its end.
              credential.expiresAt === null ? ends : Date.parse(credential.expiresAt) / 1000,
            ),
          ),
        },
      };
    },

    /**
     * Records the calls the relay reports, each with an id of its own and its run's factory. A
     * call is dropped, and counted in one report line, when its session has no token in its
     * workspace, the run was not given its connection, or the connection is gone. Of the lists
     * kept (`tool` null), the newest live tool list per connection is noted (`noteLiveHash`),
     * equal to the checked one or not, but only when its list started after both the last Check
     * and the live note already kept: the connection's page says its server's tools changed
     * while the two differ, and stops saying it when they match again. A hash on a call is not
     * noted: only a list says what it read, and when, so a call made after a Check never brings
     * back what its session listed before it. The calls and the notes are one transaction, so a
     * report sent again after a failure records its calls once. Throws when the database does
     * not answer; the relay reports the calls again.
     */
    async recordCalls(calls: readonly RelayCall[]): Promise<void> {
      if (calls.length === 0) return;
      const sessionIds = [...new Set(calls.map((call) => call.sessionId))];
      /** Each run's factory, and the connections its agents were given, every token's together. */
      const runs = new Map<string, { factoryId: string; given: Set<string> }>();
      for (const run of await tokens.findForSessions(sessionIds)) {
        const key = runKey(run.workspaceId, run.sessionId);
        const held = runs.get(key) ?? { factoryId: run.factoryId, given: new Set<string>() };
        for (const server of run.servers) held.given.add(server.connectionId);
        runs.set(key, held);
      }
      const workspaceIds = [...new Set(calls.map((call) => call.workspaceId))];
      const known = new Map(
        await Promise.all(
          workspaceIds.map(async (workspaceId) => {
            const held = await store.listMcp(workspaceId);
            const ids = new Set(held.map((connection) => connection.connectionId));
            return [workspaceId, { ids }] as const;
          }),
        ),
      );

      const kept: McpCallRecord[] = [];
      /** The newest live hash per connection, by workspace and connection. */
      const live = new Map<string, { call: RelayCall; liveHash: string }>();
      for (const call of calls) {
        const run = runs.get(runKey(call.workspaceId, call.sessionId));
        const held = known.get(call.workspaceId);
        const given = run?.given.has(call.connectionId) === true;
        if (run === undefined || held === undefined || !given || !held.ids.has(call.connectionId)) {
          continue;
        }
        const { liveHash, ...rest } = call;
        kept.push({ ...rest, callId: ports.ids.newId(), factoryId: run.factoryId });
        // A list's hash alone: a call's would be its session's last list, read before it.
        if (liveHash === null || call.tool !== null) continue;
        const key = runKey(call.workspaceId, call.connectionId);
        const newest = live.get(key);
        if (
          newest === undefined ||
          Date.parse(call.startedAt) >= Date.parse(newest.call.startedAt)
        ) {
          live.set(key, { call, liveHash });
        }
      }

      const notes = [...live.values()].map(({ call, liveHash }) => ({
        workspaceId: call.workspaceId,
        connectionId: call.connectionId,
        liveHash,
        seenAt: call.startedAt,
      }));
      await store.recordCalls(kept, notes);
      const dropped = calls.length - kept.length;
      if (dropped > 0) {
        ports.report(
          `Dropped ${dropped} of ${calls.length} calls the relay reported: their run, or its connection, is not here.`,
        );
      }
    },
  };
}

/** The relay's use cases, as `createRelayRuns` makes them. */
export type RelayRuns = ReturnType<typeof createRelayRuns>;
