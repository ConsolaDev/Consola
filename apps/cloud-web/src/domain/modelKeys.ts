import type { components } from './apiContract';

/**
 * A workspace's model keys as the web app sees them: the API key each harness's sessions run on,
 * which an owner or admin enters once and the API keeps sealed. No answer holds a key, and the
 * page keeps none past the press that sends it. The API is the authority on the key's rules.
 */

export type ModelKeys = components['schemas']['ModelKeys'];
export type ModelKeyView = components['schemas']['ModelKey'];
export type ModelKeyHarness = ModelKeyView['harness'];
export type ModelKeyState = ModelKeyView['state'];
export type ModelKeyProblem = components['schemas']['InvalidModelKey']['problem'];

/** The harnesses that take a key, in the order the API lists them. */
export const MODEL_KEY_HARNESSES: readonly ModelKeyHarness[] = ['claude', 'codex'];

/** A harness's name, and the key it takes with where that key is made. */
export const MODEL_KEY_WORDS: Record<ModelKeyHarness, { label: string; words: string }> = {
  claude: {
    label: 'Claude Code',
    words: 'Anthropic API key (console.anthropic.com → API Keys), for Claude Code',
  },
  codex: {
    label: 'Codex',
    words: 'OpenAI API key (platform.openai.com → API keys), for Codex',
  },
};

const ON_DATE = new Intl.DateTimeFormat('en', { dateStyle: 'medium' });

/**
 * What each state says. `harness` is the harness's name; `setAt` is when the key was entered, or
 * null. A time that cannot be read is left out of "Set".
 */
export const MODEL_KEY_STATE_WORDS: Record<
  ModelKeyState,
  (harness: string, setAt: Date | null) => string
> = {
  set: (_harness, setAt) =>
    setAt === null || Number.isNaN(setAt.getTime()) ? 'Set' : `Set ${ON_DATE.format(setAt)}`,
  not_set: (harness) => `Not set: sessions on ${harness} can’t start`,
  needs_entering: () => 'Enter it again: Consola can no longer read it',
};

/** What the API's refusal of a key says, under the field. */
export const MODEL_KEY_PROBLEM_WORDS: Record<ModelKeyProblem, string> = {
  empty: 'Enter the key.',
  too_short: 'That key is too short. A key is at least 8 characters.',
  too_long: 'That key is too long. A key is at most 512 characters.',
  not_text: 'A key is letters, numbers and symbols only, with no spaces or line breaks.',
};

/** When a key was entered, from the API's epoch seconds. */
export function enteredAt(setAt: number | null): Date | null {
  return setAt === null ? null : new Date(setAt * 1000);
}
