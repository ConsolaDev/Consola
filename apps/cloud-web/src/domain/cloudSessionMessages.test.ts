import { describe, expect, it } from 'vitest';
import { agentModelNote, failedWords } from './cloudSessionMessages';

describe("where an agent run's model is set", () => {
  it("is its agent's file in the factory", () => {
    expect(agentModelNote('orchestrator')).toBe('set in agents/orchestrator/agent.md');
  });
});

describe('the shared pool’s failure codes', () => {
  const base = { error: null, repository: null, harness: 'claude' } as const;
  it.each(['runner_lost', 'start_waited_too_long', 'no_model_key', 'github_unavailable'] as const)(
    '%s has words of its own',
    (errorCode) => {
      expect(failedWords({ ...base, errorCode })).not.toBe('This session failed.');
    },
  );
  it('names the harness a missing key was for', () => {
    expect(failedWords({ ...base, errorCode: 'no_model_key' })).toContain(
      'key (Settings › Model keys)',
    );
  });
});
