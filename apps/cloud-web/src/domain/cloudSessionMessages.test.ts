import { describe, expect, it } from 'vitest';
import { agentModelNote, failedWords } from './cloudSessionMessages';

describe("where an agent run's model is set", () => {
  it("is its agent's file in the factory", () => {
    expect(agentModelNote('orchestrator')).toBe('set in agents/orchestrator/agent.md');
  });
});

describe('the shared pool’s failure codes', () => {
  const base = { error: null, repository: null, harness: 'claude' } as const;
  const codes = [
    'runner_lost',
    'start_waited_too_long',
    'no_model_key',
    'github_unavailable',
  ] as const;
  it('each have words of their own, none a failure with no code has', () => {
    const words = codes.map((errorCode) => failedWords({ ...base, errorCode }));
    expect(new Set(words).size).toBe(codes.length);
    expect(words).not.toContain(failedWords({ ...base, errorCode: null }));
  });
  it('names the harness a missing key was for', () => {
    expect(failedWords({ ...base, errorCode: 'no_model_key' })).toContain('no Claude Code key');
    expect(failedWords({ ...base, harness: 'codex', errorCode: 'no_model_key' })).toContain(
      'no Codex key',
    );
  });
});
