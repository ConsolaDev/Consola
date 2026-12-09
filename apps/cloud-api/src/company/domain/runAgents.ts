import { agentModelOf, hasAgentTeam, parseAgentTeam } from '@consola/factory-spec';
import type { AgentModel, TeamAgent } from '@consola/factory-spec';
import type { Harness } from '@consola/runner-protocol';
import type { FactoryFile } from './factory.js';

/**
 * An agent of the team that takes an agent run, as its files say at the factory version the run
 * executed. Its model is what the files ask for, never what the run really ran on: the session's
 * host runs on its harness's default when the harness offers no such model, and only the run's
 * conversation says which model answered.
 */
export type RunAgent = {
  /** Its name in the factory. */
  readonly name: string;
  /** The file that defines it: `agents/<name>/agent.md`. */
  readonly file: string;
  /**
   * The model the files ask it to run on, on the run's harness, as written: its own file's
   * `model:`, else `factory.yml`'s `defaults.model` when the run is on `defaults.harness`
   * (`agentModelOf`); null otherwise (the harness's default).
   */
  readonly model: string | null;
  /** Where `model` is set: `agent`, its own file, or `defaults`, `factory.yml`; else null. */
  readonly modelFrom: 'agent' | 'defaults' | null;
};

/** An agent's own model alone: what is known of a run whose harness is not. */
const ownModel = (agent: TeamAgent): AgentModel | undefined =>
  agent.model === undefined ? undefined : { model: agent.model, from: 'agent' };

/**
 * The agents of the team `files` hold, in the files' order; none when they hold no team. A file
 * with a problem is no agent of the team, as when a run starts. `harness` is the one the run's
 * session runs on, as its row records it: every agent of the run runs on it. Null when no session
 * holds the run (none the app records, which starts each run with its session): each agent's own
 * model alone is said then, since a default's applies only on its harness.
 */
export function runAgentsOf(files: readonly FactoryFile[], harness: Harness | null): RunAgent[] {
  if (!hasAgentTeam(files)) return [];
  const { team } = parseAgentTeam(files);
  return team.agents.map((agent) => {
    const model = harness === null ? ownModel(agent) : agentModelOf(team, agent, harness);
    return {
      name: agent.name,
      file: `agents/${agent.name}/agent.md`,
      model: model?.model ?? null,
      modelFrom: model?.from ?? null,
    };
  });
}
