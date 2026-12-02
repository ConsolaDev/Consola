import { isEnded } from '../domain/cloudSession.js';
import { availableToFactory, credentialHeaders, sealBinding } from '../domain/mcpConnections.js';
import type { ResolvedServer } from '../domain/mcpConnections.js';
import { RELAY_ANSWER_SECONDS, relayTokenEnds, runToolsUnderGrant } from '../domain/relay.js';
import type { McpCallRecord, RelayCall, RelayResolve } from '../domain/relay.js';
import type {
  BoundSealer,
  ConnectionStore,
  RelayTokens,
  RelayTokenStore,
} from './connectionPorts.js';
import type { Clock, CloudSessionStore, Ids } from './ports.js';

/*
 * A run's way to its factory's MCP servers through the relay (CON-227). The app gives the run a
 * token when it starts (`mint`), and keeps only its hash, with the servers and tools the run was
 * given. The relay, which holds no database and no key, asks what a token reaches on a server
 * (`resolve`) and reports the calls agents made (`recordCalls`).
 *
 * `resolve` opens the connection's key to hand it to the relay, in the answer's headers. No report
 * line holds the key, the headers or the token: a line names ids alone.
 */

/** What the relay's use cases need. */
export type RelayRunPorts = {
  store: ConnectionStore;
  /** Where each run's token is kept, by its hash. */
  tokens: RelayTokenStore;
  /** Makes a run's token. */
  tokenMaker: RelayTokens;
  /** Whether a run's session still runs. */
  sessions: Pick<CloudSessionStore, 'find'>;
  /** Null without `CONNECTION_SECRETS_KEY`: then no key opens, and no server resolves. */
  sealer: BoundSealer | null;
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
  servers: ResolvedServer[];
};

/**
 * What a token reaches on a server: `resolved`, with the answer; `unknown` for a token or server
 * the run does not have, a connection gone or no longer granted to the run's factory, or none of
 * the run's tools left under the grant as it is now; `ended` once the run's session ended, or
 * its token is past its 12 hours (`RELAY_TOKEN_SECONDS`);
 * `unavailable` when the connection's key does not open.
 */
export type RelayResolving =
  | { kind: 'resolved'; answer: RelayResolve }
  | { kind: 'unknown' }
  | { kind: 'ended' }
  | { kind: 'unavailable' };

const UNKNOWN = { kind: 'unknown' } as const;
const ENDED = { kind: 'ended' } as const;
const UNAVAILABLE = { kind: 'unavailable' } as const;

const runKey = (workspaceId: string, sessionId: string) => JSON.stringify([workspaceId, sessionId]);

export function createRelayRuns(ports: RelayRunPorts) {
  const { store, tokens } = ports;
  const at = (seconds: number) => new Date(seconds * 1000).toISOString();

  return {
    /**
     * Gives a run its relay token, for the servers its agents were given as it started (what
     * `serversForRun` resolved, for the run's own agents), and keeps the token's hash alone.
     * `handAgentRun` calls it as a run starts; a second token for one session throws.
     */
    async mint(input: RelayRunStart): Promise<{ token: string }> {
      const { token, hash } = ports.tokenMaker.mint();
      await tokens.insert(
        {
          workspaceId: input.workspaceId,
          sessionId: input.sessionId,
          factoryId: input.factoryId,
          servers: input.servers.map((server) => ({ ...server, tools: [...server.tools] })),
          createdAt: at(ports.clock.nowSeconds()),
        },
        hash,
      );
      return { token };
    },

    /**
     * What the token whose hash is `tokenHash` reaches on `server`, checked in this order: the
     * token is one the app made; it is not past its 12 hours, and its session has not ended
     * (`starting` or `running`); the run was given the server; its connection is still there, and still granted to the run's factory (a
     * factory's own connection has its grant too); some of its tools are left under the grant as
     * it is now (`toolsUnderGrant`); its key opens. The tools are those the run was given as it
     * started, never more, that the checked list still has: a grant lowered to `read`, or a server
     * the file named bare, keeps only those the list marks read-only, and no list read keeps none.
     * A server two agents name is resolved as the two together, each by its own rule. The answer is
     * never kept past the token's end.
     * The connection's health is not asked: it is the last check's word, and a server unreachable
     * then may answer now. A key that does not open leaves the connection `needs_reconnect`.
     */
    async resolve(tokenHash: string, server: string): Promise<RelayResolving> {
      const run = await tokens.findByHash(tokenHash);
      if (run === null) return UNKNOWN;
      const { workspaceId, sessionId, factoryId } = run;
      const ends = relayTokenEnds(run);
      if (ports.clock.nowSeconds() >= ends) return ENDED;
      const session = await ports.sessions.find(sessionId);
      if (session === null || session.workspaceId !== workspaceId || isEnded(session.status)) {
        return ENDED;
      }
      const [first, ...others] = run.servers.filter((each) => each.name === server);
      if (first === undefined) return UNKNOWN;
      // One name resolves to one connection as a run starts: an entry on another is no run's.
      const { connectionId } = first;
      const given = [first, ...others.filter((each) => each.connectionId === connectionId)];
      const [connection, grants, lists] = await Promise.all([
        store.findMcp(workspaceId, connectionId),
        store.grants(workspaceId),
        store.toolLists(workspaceId),
      ]);
      if (connection === null) return UNKNOWN;
      const [available] = availableToFactory(factoryId, [connection], grants, lists);
      if (available === undefined) return UNKNOWN;
      const tools = runToolsUnderGrant(given, available);
      if (tools.length === 0) return UNKNOWN;
      const about = `MCP connection ${connectionId} (workspace ${workspaceId}, session ${sessionId})`;
      const { sealer } = ports;
      if (sealer === null) {
        ports.report(
          `${about}: no key opens without CONNECTION_SECRETS_KEY, so the relay got none.`,
        );
        return UNAVAILABLE;
      }
      const secret = await store.secretOf(workspaceId, connectionId);
      const apiKey =
        secret === null
          ? null
          : sealer.open(secret.sealed, sealBinding(workspaceId, connectionId, 'api_token'));
      if (apiKey === null) {
        await store.setHealth(workspaceId, connectionId, 'needs_reconnect');
        ports.report(`${about} needs reconnecting: its key does not open, so the relay got none.`);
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
          headers: credentialHeaders(connection.settings, apiKey),
          tools,
          until: at(Math.min(ports.clock.nowSeconds() + RELAY_ANSWER_SECONDS, ends)),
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
      const runs = new Map(
        (await tokens.findForSessions(sessionIds)).map((run) => [
          runKey(run.workspaceId, run.sessionId),
          run,
        ]),
      );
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
        const given = run?.servers.some((server) => server.connectionId === call.connectionId);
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
