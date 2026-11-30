import { CLAUDE_LOCAL_BASH_TASK_PROMPT } from '../shared.ts';
import type { OrchestratorFixtureInput } from '../shared.ts';

export function claudeLocalBashTaskInput(): OrchestratorFixtureInput {
  return {
    steps: [{ type: 'message', text: CLAUDE_LOCAL_BASH_TASK_PROMPT }],
  };
}
