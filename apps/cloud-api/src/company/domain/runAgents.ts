import { hasAgentTeam, parseAgentTeam } from '@consola/factory-spec';
import type { FactoryFile } from './factory.js';

/**
 * An agent of the team that takes an agent run, as its file says at the factory version the run
 * executed. It is what the file asks for, never what the run really ran on: the session's host
 * runs on its harness's default when the harness offers no such model, and only the run's
 * conversation says which model answered.
 */
export type RunAgent = {
  /** Its name in the factory. */
  readonly name: string;
  /** The file that defines it: `agents/<name>/agent.md`. */
  readonly file: string;
  /** The model its file asks for, as written; null when it names none (the harness's default). */
  readonly model: string | null;
};

/**
 * The agents of the team `files` hold, in the files' order; none when they hold no team. A file
 * with a problem is no agent of the team, as when a run starts.
 */
export function runAgentsOf(files: readonly FactoryFile[]): RunAgent[] {
  if (!hasAgentTeam(files)) return [];
  return parseAgentTeam(files).team.agents.map((agent) => ({
    name: agent.name,
    file: `agents/${agent.name}/agent.md`,
    model: agent.model ?? null,
  }));
}
