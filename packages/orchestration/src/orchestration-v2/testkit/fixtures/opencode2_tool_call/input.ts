import { OPENCODE2_TOOL_CALL_PROMPT } from '../shared.ts';
import type { OrchestratorFixtureInput } from '../shared.ts';

export function openCode2ToolCallInput(): OrchestratorFixtureInput {
  return { steps: [{ type: 'message', text: OPENCODE2_TOOL_CALL_PROMPT }] };
}
