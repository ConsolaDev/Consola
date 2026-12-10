import { MODEL_ID_PATTERN, parseAgentTeam } from '@consola/factory-spec';
import { AGENT_RUN_MODEL_PATTERN } from '@consola/runner-protocol';
import { describe, expect, it } from 'vitest';
import { webRequestStart } from './agentRun.js';
import { checkFactoryFiles } from './factory.js';

/*
 * A factory's files name the models its agents run on (an agent's `model:`, `factory.yml`'s
 * `defaults.model`), and every run carries them to its runner, whose protocol refuses a model
 * outside its rule. factory-spec depends on no other package, so it keeps a copy of that rule to
 * check a save by: here, where both are in reach, the two are held to one.
 */

const yml = (rest = '') => ({
  path: 'factory.yml',
  content: `version: 2\nname: Deploys\nalias: deploys\n${rest}`,
});
const agent = (model?: string) => ({
  path: 'agents/orchestrator/agent.md',
  content: `---\nagentType: ORCHESTRATOR\n${model === undefined ? '' : `model: ${model}\n`}---\nShip it.\n`,
});

describe("a factory's models", () => {
  it('are checked at save by the very rule the runner protocol carries them by', () => {
    expect(MODEL_ID_PATTERN.source).toBe(AGENT_RUN_MODEL_PATTERN.source);
    expect(MODEL_ID_PATTERN.flags).toBe(AGENT_RUN_MODEL_PATTERN.flags);
  });

  it('refuse at save a model every run would fail on, in factory.yml or in an agent', () => {
    for (const files of [
      [yml('defaults:\n  harness: claude\n  model: claude sonnet\n'), agent()],
      [yml(), agent('claude sonnet')],
      [yml(`defaults:\n  harness: claude\n  model: ${'a'.repeat(129)}\n`), agent()],
    ]) {
      const check = checkFactoryFiles(files);
      expect(check.ok).toBe(false);
      if (!check.ok) {
        expect(check.issues.map((issue) => issue.message)).toEqual([
          expect.stringMatching(/to be a model id: a letter or a digit/),
        ]);
      }
    }
  });

  it('start a run on any model a save takes', () => {
    for (const files of [
      [yml('defaults:\n  harness: claude\n  model: us.anthropic.claude-opus-5-5:0\n'), agent()],
      [yml(), agent('openrouter/anthropic/claude-sonnet-5-5')],
      [yml(`defaults:\n  harness: codex\n  model: ${'a'.repeat(128)}\n`), agent()],
    ]) {
      expect(checkFactoryFiles(files).ok).toBe(true);
      const { team } = parseAgentTeam(files);
      const start = webRequestStart(team, { text: 'Ship it.', repository: null }, 'session-1');
      expect(start).toMatchObject({ ok: true });
      // The model reaches the run: the orchestrator runs on the defaults' harness.
      expect(start.ok && start.value.model).toBeTruthy();
    }
  });
});
