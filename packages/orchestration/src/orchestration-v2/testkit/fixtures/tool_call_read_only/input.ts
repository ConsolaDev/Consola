import { TOOL_CALL_READ_ONLY_PROMPT } from '../shared.ts';
import type { OrchestratorFixtureInput } from '../shared.ts';

export function toolCallReadOnlyInput(): OrchestratorFixtureInput {
  return {
    steps: [{ type: 'message', text: TOOL_CALL_READ_ONLY_PROMPT }],
  };
}
