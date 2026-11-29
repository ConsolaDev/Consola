import { OPENCODE_SUBAGENT_PROMPT } from '../shared.ts';
import type { OrchestratorFixtureInput } from '../shared.ts';

export function openCodeChildApprovalInput(): OrchestratorFixtureInput {
  return {
    steps: [
      { type: 'message', text: OPENCODE_SUBAGENT_PROMPT },
      { type: 'approve_next_runtime_request' },
    ],
  };
}
