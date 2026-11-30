import { TOOL_CALL_WRITE_PROMPT } from '../shared.ts';
import type { OrchestratorFixtureInput } from '../shared.ts';

export function toolCallRestrictedGranularInput(): OrchestratorFixtureInput {
  return {
    steps: [
      { type: 'message', text: TOOL_CALL_WRITE_PROMPT },
      { type: 'approve_next_runtime_request' },
    ],
  };
}
