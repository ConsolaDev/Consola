import { describe, expect, it } from 'vitest';
import {
  MODEL_KEY_HARNESSES,
  MODEL_KEY_PROBLEM_WORDS,
  MODEL_KEY_STATE_WORDS,
  MODEL_KEY_WORDS,
} from './modelKeys';
import type { ModelKeyProblem, ModelKeyState } from './modelKeys';

const STATES: ModelKeyState[] = ['set', 'not_set', 'needs_entering'];
const PROBLEMS: ModelKeyProblem[] = ['empty', 'too_short', 'too_long', 'not_text'];

describe('model key words', () => {
  it('names every harness, its provider and where its key is made', () => {
    expect(MODEL_KEY_HARNESSES).toEqual(['claude', 'codex']);
    expect(MODEL_KEY_WORDS.claude.label).toBe('Claude Code');
    expect(MODEL_KEY_WORDS.claude.words).toBe(
      'Anthropic API key (console.anthropic.com → API Keys), for Claude Code',
    );
    expect(MODEL_KEY_WORDS.codex.words).toBe(
      'OpenAI API key (platform.openai.com → API keys), for Codex',
    );
  });

  it('says every state, with the date or the harness where it needs one', () => {
    for (const state of STATES) {
      expect(
        MODEL_KEY_STATE_WORDS[state]('Codex', new Date(Date.UTC(2026, 11, 5, 12))).length,
      ).toBeGreaterThan(0);
    }
    const when = new Date(Date.UTC(2026, 11, 5, 12));
    expect(MODEL_KEY_STATE_WORDS.set('Codex', when)).toMatch(/^Set .*2026/);
    expect(MODEL_KEY_STATE_WORDS.not_set('Codex', null)).toBe(
      'Not set: sessions on Codex can’t start',
    );
    expect(MODEL_KEY_STATE_WORDS.needs_entering('Codex', null)).toBe(
      'Enter it again: Consola can no longer read it',
    );
  });

  it('says every problem the server names', () => {
    for (const problem of PROBLEMS) {
      expect(MODEL_KEY_PROBLEM_WORDS[problem].length).toBeGreaterThan(0);
    }
  });
});
