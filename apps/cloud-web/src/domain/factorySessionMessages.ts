import { HARNESS_NAMES } from './cloudSessionMessages';
import { FACTORY_SESSION_TEXT_MAX } from './factorySession';
import type { FactorySessionRefusal, FactorySessionTextProblem } from './factorySession';
import type { CloudSession } from './cloudSession';
import { messageForRefusal } from './refusal';
import type { Refusal } from './refusal';

/* What a factory's New session page says: its box, the line under it, and every answer. */

/** What the box asks for, and its label for a screen reader. */
export function messagePlaceholder(factoryName: string): string {
  return `Message ${factoryName}…`;
}

/** The chip under the box: the session is the person's alone. */
export const PRIVATE_CHIP = 'Private to you';

/** What the chip means, for a pointer. */
export const PRIVATE_TITLE =
  'Only you see this session and its run. Nobody else in the workspace does, owners and admins included.';

/** The note beside it: each message sent from here starts a session, and a run, of its own. */
export const NEW_SESSION_NOTE = 'A new session, its own run';

/** The send button's name, and its name while the start is on its way. */
export const SEND_WORDS = 'Send';
export const SENDING_WORDS = 'Starting…';

const TEXT_PROBLEM_WORDS: Record<FactorySessionTextProblem, string> = {
  empty: 'Write a message first.',
  too_long: `That message is too long. Keep it to ${FACTORY_SESSION_TEXT_MAX.toLocaleString('en-US')} characters.`,
  invalid: 'That message holds characters that can’t be sent. Remove them and try again.',
};

/** Why a session with a factory did not start, said under the box, which keeps the text. */
export function factorySessionRefusalWords(
  refusal: FactorySessionRefusal,
  factoryName: string,
): string {
  switch (refusal.code) {
    case 'invalid_text':
      return TEXT_PROBLEM_WORDS[refusal.problem];
    case 'factory_not_found':
      return 'This factory was deleted, or moved to a team you’re not in, so nothing started.';
    case 'no_orchestrator':
      return `${factoryName} has no orchestrator in its files, so it can’t take a session yet. Add one in its definition.`;
    case 'connections_unresolved':
      return refusal.message;
    case 'agent_run_invalid':
      return `${factoryName}’s files couldn’t be turned into a session, so nothing started. Check its definition.`;
    case 'repository_not_offered':
      return `Consola can’t start on ${factoryName}’s repository: neither this workspace’s runner nor its GitHub connection offers it.`;
    case 'harness_not_offered':
      return `No runner runs the harness ${factoryName}’s orchestrator runs on right now, so this can’t start.`;
    case 'no_model_key':
      return `This workspace has no ${HARNESS_NAMES[refusal.harness] ?? refusal.harness} key. An owner or admin can add one in Settings › Model keys.`;
    case 'no_runner':
      return 'No runner is connected for this workspace, so nothing started.';
    case 'plugins_unread':
      return 'The plugins installed for this workspace couldn’t be read, so nothing started. Try again.';
    case 'github_unavailable':
      return 'GitHub didn’t answer. Try again in a moment.';
    case 'not_saved':
      return 'This session couldn’t be saved, so nothing started. Try again.';
  }
}

/** A start the API recorded, but that ended at once: its runner could not be told of it. */
export const START_NOT_HANDED_WORDS =
  'The session couldn’t be handed to the runner, so it ended at once. Try again.';

/**
 * Why a start the API recorded ended at once: the API's own sentence when its way to the MCP
 * servers its agents use could not be made (`connections_unresolved`), and otherwise that its
 * runner could not be told of it.
 */
export function startEndedWords(session: Pick<CloudSession, 'error' | 'errorCode'>): string {
  return session.errorCode === 'connections_unresolved' && session.error
    ? session.error
    : START_NOT_HANDED_WORDS;
}

/** Why a start came to nothing for a reason every page of the workspace shares. */
export function factorySessionFailedWords(refusal: Refusal): string {
  return messageForRefusal(refusal);
}
