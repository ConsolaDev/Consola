import { SIMPLE_PROMPT } from '../shared.ts';
import type { OrchestratorFixtureInput } from '../shared.ts';

export function simpleInput(): OrchestratorFixtureInput {
  return {
    steps: [{ type: 'message', text: SIMPLE_PROMPT }],
  };
}
