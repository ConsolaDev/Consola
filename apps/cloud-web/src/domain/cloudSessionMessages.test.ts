import { describe, expect, it } from 'vitest';
import { agentModelNote } from './cloudSessionMessages';

describe("where an agent run's model is set", () => {
  it("is its agent's file in the factory", () => {
    expect(agentModelNote('orchestrator')).toBe('set in agents/orchestrator/agent.md');
  });
});
