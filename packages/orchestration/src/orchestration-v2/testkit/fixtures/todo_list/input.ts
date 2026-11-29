import { TODO_LIST_PROMPT } from '../shared.ts';
import type { OrchestratorFixtureInput } from '../shared.ts';

export function todoListInput(): OrchestratorFixtureInput {
  return {
    steps: [{ type: 'message', text: TODO_LIST_PROMPT }],
  };
}
