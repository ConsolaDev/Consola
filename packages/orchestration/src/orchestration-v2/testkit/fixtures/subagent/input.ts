import { SUBAGENT_PROMPT } from '../shared.ts';
import type { OrchestratorFixtureInput } from '../shared.ts';

export function subagentInput(): OrchestratorFixtureInput {
  return {
    steps: [{ type: 'message', text: SUBAGENT_PROMPT }],
  };
}
