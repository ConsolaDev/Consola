import { OPENCODE2_COMMAND_PROMPT } from '../shared.ts';
import type { OrchestratorFixtureInput } from '../shared.ts';

export function openCode2CommandInput(): OrchestratorFixtureInput {
  return { steps: [{ type: 'message', text: OPENCODE2_COMMAND_PROMPT }] };
}
