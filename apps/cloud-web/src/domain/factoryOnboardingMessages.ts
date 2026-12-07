import {
  messageForFactoryProblem,
  messageForSave,
  messagesForFactoryChange,
} from './factoryMessages';
import type {
  ConnectionReadiness,
  ContinueRefusal,
  CreateRefusal,
  FillRefusal,
  Harness,
} from './factoryOnboarding';
import { MODEL_KEY_STATE_WORDS, MODEL_KEY_WORDS } from './modelKeys';
import type { ModelKeyState } from './modelKeys';

/** What New factory's onboarding says, for each step's refusal, each answer and each fact. */

/** GitHub's pull request events, as a person would say each happening. */
const PULL_REQUEST_EVENTS: Record<string, string> = {
  pull_request_opened: 'A pull request is opened',
  pull_request_ready: 'A pull request is marked ready for review',
  pull_request_reopened: 'A pull request is reopened',
  pull_request_synchronized: 'New commits are pushed to a pull request',
  pull_request_labeled: 'A pull request is labelled',
  pull_request_review_requested: 'A review is requested on a pull request',
  pull_request_merged: 'A pull request is merged',
  pull_request_closed: 'A pull request is closed without merging',
};

const PROVIDER_NAMES: Record<string, string> = { github: 'GitHub', slack: 'Slack' };

/** A trigger as what happens; one this build does not know is named as its provider sends it. */
export function startWords({ provider, event }: { provider: string; event: string }): string {
  const known = provider === 'github' ? PULL_REQUEST_EVENTS[event] : undefined;
  if (known) return known;
  return `${PROVIDER_NAMES[provider] ?? provider} sends ${event}`;
}

/** The ways in that every factory has, beside its starts. */
export const entryPointWords = {
  session: 'A new session in Consola',
  slack: 'A mention in Slack',
} as const;

/** Why a step cannot be left yet. */
export function continueRefusalWords(reason: ContinueRefusal): string {
  switch (reason.kind) {
    case 'origin-missing':
      return 'Pick a template, or start from scratch.';
    case 'factory-invalid':
      return reason.problems.map(messageForFactoryProblem).join(' ');
  }
}

/** Why the factory was not made, in one line. */
export function createRefusalWords(reason: CreateRefusal): string {
  const { name, team, form } = messagesForFactoryChange(reason);
  return name ?? team ?? form ?? 'The factory wasn’t made. Try again.';
}

function problemsWord(count: number): string {
  return count === 1 ? '1 problem' : `${count} problems`;
}

/** Why the new factory's files were not saved. The factory itself is made either way. */
export function fillRefusalWords(reason: FillRefusal): string {
  switch (reason.kind) {
    case 'invalid':
      return `The factory is made, but its files have ${problemsWord(reason.issues.length)}, so they weren’t saved. Open its definition to fix them.`;
    case 'version-moved':
      return 'The factory is made, and its files were saved meanwhile, perhaps by an earlier try. Open its definition to see them.';
    default:
      return `The factory is made, but its files weren’t saved. ${messageForSave(reason)}`;
  }
}

/** Each line's name on the Ready screen. */
export const READINESS_LABELS = {
  github: 'GitHub',
  slack: 'Slack',
  modelKey: (harness: Harness) => `${MODEL_KEY_WORDS[harness].label} key`,
};

function repositoriesWords(repositories: readonly string[]): string {
  const [only, ...others] = repositories;
  if (only === undefined) return 'Connected, no repository chosen';
  if (others.length === 0) return `Connected, working in ${only}`;
  return `Connected, ${repositories.length} repositories`;
}

export function githubReadinessWords(
  state: ConnectionReadiness,
  required: boolean,
  repositories: readonly string[],
): string {
  switch (state) {
    case 'connected':
      return repositoriesWords(repositories);
    case 'skipped':
      return required ? 'Skipped: it can’t start work until GitHub is connected' : 'Skipped';
    case 'not-needed':
      return 'Not needed';
    case 'unknown':
      return 'Couldn’t be checked';
  }
}

export function slackReadinessWords(state: ConnectionReadiness, required: boolean): string {
  switch (state) {
    case 'connected':
      return 'Connected';
    case 'skipped':
      return required ? 'Skipped: it can’t take requests until its Slack app is set up' : 'Skipped';
    case 'not-needed':
      return 'Not needed';
    case 'unknown':
      return 'Couldn’t be checked';
  }
}

export function modelKeyReadinessWords(state: ModelKeyState | 'unknown', harness: Harness): string {
  if (state === 'unknown') return 'Couldn’t be checked';
  return MODEL_KEY_STATE_WORDS[state](MODEL_KEY_WORDS[harness].label, null);
}
