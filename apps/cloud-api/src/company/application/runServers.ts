import { readAgentRun } from '@consola/runner-protocol';
import type { AgentRun } from '@consola/runner-protocol';
import { CELL_FAILURE_CODES, transition } from '../domain/cloudSession.js';
import type { CellFailureCode, CloudSession } from '../domain/cloudSession.js';
import { RUN_SERVERS_WORDS, runServersProblem, serversOfRun } from '../domain/runServers.js';
import type { AgentServers } from '../domain/runServers.js';
import { queueOnPool } from './cloudSessions.js';
import type { AgentRunPorts } from './ports.js';

/*
 * How a run gets its way to the MCP servers its agents use (CON-269). Every start of an agent run
 * asks `checkRunServers` before anything is recorded or sent, and hands the run over with
 * `handAgentRun`, which makes a token for each of its agents that names a server.
 */

/**
 * Why a run cannot reach the servers its agents use, as a person reads it, or null when it can.
 * `resolved` is what the team's agents resolved to (`serversForRun`, with no problem).
 */
export function checkRunServers(
  ports: Pick<AgentRunPorts, 'relay'>,
  run: Pick<AgentRun, 'agent' | 'agents'>,
  harness: CloudSession['harness'],
  resolved: AgentServers,
): string | null {
  return runServersProblem(serversOfRun(run, resolved), {
    relay: ports.relay !== null,
    harness,
  });
}

/**
 * Hands a recorded `starting` agent run to the pool (`queueOnPool`), with its way to its MCP
 * servers when its agents use any: for each agent that names a server, a token of its own, made
 * now and kept as its hash, which reaches that agent's servers and no other agent's. A run whose
 * agents use none is handed over as it is, and no token is made. A run that uses some and cannot be
 * given its way to them ends `failed` with why, and nothing is sent: it never starts with fewer
 * servers than its agents' files name. The tokens are in the start alone, never in a row in the
 * clear, a log line or an error: the shared pool keeps them sealed with the start's lease until a
 * runner claims it (`queueStart`). Answers the row as it is now.
 */
export async function handAgentRun(
  ports: Pick<AgentRunPorts, 'sessions' | 'pool' | 'clock' | 'relay' | 'log'>,
  session: CloudSession,
  start: AgentRun,
  servers: { factoryId: string; resolved: AgentServers },
): Promise<CloudSession> {
  const given = serversOfRun(start, servers.resolved);
  if (given.length === 0) return queueOnPool(ports, session, start);

  const problem = checkRunServers(ports, start, session.harness, servers.resolved);
  const { relay } = ports;
  if (problem !== null || relay === null) {
    return endUnsent(
      ports,
      session,
      CELL_FAILURE_CODES.connectionsUnresolved,
      problem ?? RUN_SERVERS_WORDS.noRelay,
    );
  }
  let minted: ReadonlyArray<{ agent: string; token: string }>;
  try {
    minted = await relay.mint({
      workspaceId: session.workspaceId,
      sessionId: session.id,
      factoryId: servers.factoryId,
      agents: given,
    });
  } catch (error) {
    // Its kind alone: a cause could quote a token just made, which no scrub knows yet.
    ports.log.error(`The agent run ${session.id} did not start: its relay tokens were not made.`, {
      sessionId: session.id,
      kind: error instanceof Error ? error.name : 'unknown',
    });
    return endUnsent(
      ports,
      session,
      CELL_FAILURE_CODES.connectionsUnresolved,
      RUN_SERVERS_WORDS.notMade,
    );
  }
  const tokens = new Map(minted.map(({ agent, token }) => [agent, token]));
  const agents = given.map(({ agent, servers: own }) => ({
    agent,
    // An agent left without one is refused by the reader, like any other bad token.
    token: tokens.get(agent) ?? '',
    servers: own.map((server) => server.name),
  }));
  const read = readAgentRun({ ...start, relay: { url: relay.url, agents } });
  if (!read.ok) {
    ports.log.warn(`The agent run ${session.id} did not start: the protocol refuses its relay.`, {
      sessionId: session.id,
    });
    return endUnsent(ports, session, CELL_FAILURE_CODES.agentRunInvalid, null);
  }
  return queueOnPool(ports, session, read.value);
}

/** Ends a `starting` session that was sent to no runner, with why. Answers the row as it is now. */
async function endUnsent(
  ports: Pick<AgentRunPorts, 'sessions' | 'clock'>,
  session: CloudSession,
  errorCode: CellFailureCode,
  error: string | null,
): Promise<CloudSession> {
  const failed = transition(session, 'failed', ports.clock.nowSeconds());
  const changes = {
    status: failed.status,
    endedAt: failed.endedAt,
    errorCode,
    ...(error === null ? {} : { error }),
  };
  await ports.sessions.update(session.id, 'starting', changes);
  const held = await ports.sessions.find(session.id);
  return held ?? { ...failed, ...changes };
}
