import { PROPOSED_PLAN_PROMPT } from '../shared.ts';
import type { OrchestratorFixtureInput } from '../shared.ts';

export function proposedPlanInput(): OrchestratorFixtureInput {
  return {
    interactionMode: 'plan',
    steps: [{ type: 'message', text: PROPOSED_PLAN_PROMPT }],
  };
}
