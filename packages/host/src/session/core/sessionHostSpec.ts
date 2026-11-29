import type { AgentRun } from '@consola/runner-protocol';
import type { SessionSpec } from '../../core/sessionSpec.ts';

/** What the session host runs: one session (`SessionSpec`), which may be an agent run. */
export type SessionHostSpec = SessionSpec & {
  /**
   * An agent run (`--agent-run`): the host sends its prompt itself, and its threads open in t3's
   * `full-access` mode, with the agent run's tools over MCP (`AGENTS.md`, "Agent runs"). Only in a
   * sandbox: `session/bin.ts` refuses it with `--dev`.
   */
  agentRun?: AgentRun;
};
