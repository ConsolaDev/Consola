import { isOwnServerName } from '@consola/runner-protocol';
import type { Harness } from '@consola/runner-protocol';
import type { ResolvedServer } from './mcpConnections.js';

/*
 * The MCP servers one run's agents use. A team's agents name servers in their files, which resolve
 * to connections (`resolveAgentServers`); a run has some of those agents (its first, and those it
 * may dispatch), and its sandbox reaches their servers, and no others, through the relay.
 */

/** Each agent's servers, as they resolved, by the agent's name. */
export type AgentServers = ReadonlyMap<string, readonly ResolvedServer[]>;

/** A run's agents, by name: its first, and those it may dispatch. */
export type RunAgents = { agent: string; agents: ReadonlyArray<{ name: string }> };

/** The names of a run's agents: the first, and those it may dispatch. */
const agentNames = (run: RunAgents): string[] => [
  ...new Set([run.agent, ...run.agents.map((agent) => agent.name)]),
];

/**
 * What one agent of a run is given: the servers its own file names, as they resolved. Its relay
 * token reaches these and nothing more, so no agent of a run gains what another one's file names.
 */
export type AgentGiven = { agent: string; servers: ResolvedServer[] };

/**
 * What each agent of a run is given, from what its team's agents resolved to: the run's first
 * agent, then those it may dispatch. An agent that names no server is left out.
 */
export function serversOfRun(run: RunAgents, resolved: AgentServers): AgentGiven[] {
  return agentNames(run).flatMap((agent) => {
    const servers = (resolved.get(agent) ?? []).map(({ name, connectionId, tools, bare }) => ({
      name,
      connectionId,
      tools: [...tools],
      bare,
    }));
    return servers.length === 0 ? [] : [{ agent, servers }];
  });
}

/** Why a run whose servers all resolve still cannot reach them, as a person reads it. */
export const RUN_SERVERS_WORDS = {
  noRelay:
    "An agent of this run uses an MCP server, and this Consola has no relay set up to reach one through, so nothing ran. Whoever runs this Consola can set the relay's settings.",
  harness: (harness: Harness) =>
    `An agent of this run uses an MCP server, and this run's agents run on \`${harness}\`, which cannot reach one in the cloud yet, so nothing ran. Set \`harness: claude\` on the run's first agent, or remove \`mcpServers\`.`,
  ownName: (name: string) =>
    `An agent of this run uses an MCP server named \`${name}\`, the name Consola's own tools go by, so nothing ran. Give the connection another name.`,
  notMade:
    'Consola could not give this run its way to the MCP servers its agents use, so nothing ran. Try again.',
};

/**
 * Why a run whose servers all resolve still cannot reach them, or null when it can (or names
 * none): the deployment has no relay; the run's harness takes no servers (every agent of a run
 * runs on its first agent's, whatever its own file says); or a server has the name of Consola's
 * own. A run never starts with fewer servers than its agents' files name.
 */
export function runServersProblem(
  given: readonly AgentGiven[],
  facts: { relay: boolean; harness: Harness },
): string | null {
  if (given.length === 0) return null;
  if (!facts.relay) return RUN_SERVERS_WORDS.noRelay;
  if (facts.harness !== 'claude') return RUN_SERVERS_WORDS.harness(facts.harness);
  const own = given.flatMap((each) => each.servers).find((server) => isOwnServerName(server.name));
  return own === undefined ? null : RUN_SERVERS_WORDS.ownName(own.name);
}
