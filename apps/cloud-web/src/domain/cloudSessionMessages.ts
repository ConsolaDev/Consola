import { messageForRefusal } from './refusal';
import type {
  AgentRunPhase,
  CellFailureCode,
  CloudSession,
  CloudSessionStatus,
  DispatchedAgentStatus,
  Harness,
  PassAnswer,
  SessionAnswer,
  StartAnswer,
  StopAnswer,
} from './cloudSession';
import { clockTime } from './runWords';
import type { RecordCutOff } from './sessionChat';

/** What the Sessions pages say: the API answers in codes, and the page words each. */

/** What the page calls each harness: a harness the API gains fails the typecheck until named. */
export const HARNESS_NAMES: Readonly<Record<Harness, string>> = {
  claude: 'Claude Code',
  codex: 'Codex',
};

/** How a status is said, in a row and on a session's page. */
export const SESSION_STATUS_WORDS: Readonly<Record<CloudSessionStatus, string>> = {
  starting: 'Starting',
  running: 'Running',
  stopped: 'Stopped',
  failed: 'Failed',
};

/** The API's `no_runner`: no runner is configured or connected for the workspace. */
export const NO_RUNNER_WORDS = 'No runner is connected for this workspace.';

/**
 * What a session with no repository says where its repository would be: an agent run of a factory
 * that names none (a request from Slack), which works in an empty folder.
 */
export const NO_REPOSITORY_WORDS = 'No repository';

/** What hovering that says: the folder is empty, and nothing can be pushed from it. */
export const NO_REPOSITORY_TITLE =
  'No repository: it works in an empty folder, with no git credentials, so it pushes nowhere.';

/** A runner connected, with no repository or no harness to offer. */
export const NOTHING_OFFERED_WORDS =
  'This workspace’s runner offers no repository or harness to start a session with.';

/** What the New session form says above Start: the one thing starting trusts. */
export const START_NOTE =
  'Starting a session runs this repository’s own settings and hooks inside a sandbox for this session.';

export const STARTING_WORDS = 'Starting the sandbox…';

/** Above a running session's chat: the sandbox is all there is. */
export const UNPUSHED_CHANGES_WARNING =
  'Changes not pushed to a branch are lost when this session stops.';

export const STOPPED_WORDS = 'This session has stopped.';

/** A running session whose chat is on its way: a pass asked for, or the chat's code loading. */
export const CONNECTING_WORDS = 'Connecting to the session…';

/** The chat's code did not arrive (a new version of the app was deployed meanwhile, say). */
export const CHAT_NOT_LOADED_WORDS = 'The chat couldn’t be loaded. Reload the page to try again.';

/** A failure of the chat's connection the client gave no words for. */
export const CHAT_UNREACHABLE_WORDS = 'The session couldn’t be reached.';

/** The chat's connection failed, and tries again by itself: the client's words for why, then that. */
export function chatRetryingWords(failure: string): string {
  return `${failure} Trying again…`;
}

/** An ended session's conversation, while its chat's code loads. */
export const CONVERSATION_LOADING_WORDS = 'Loading the conversation…';

/** The host refused the session's thread: its words show in the timeline, and this beside Try again. */
export const THREAD_REFUSED_WORDS = 'This session’s host would not show its conversation.';

/** Once a session has ended: the first read of its conversation's record is under way. */
export const RECORD_READING_WORDS = 'Reading this session’s conversation…';

/** Once a session has ended: its conversation's record is not saved yet, and is read again. */
export const RECORD_SAVING_WORDS = 'Saving this session’s conversation…';

/** A read of the record got no answer, and another follows by itself: why, then that. */
export function recordReadRetryingWords(failure: string): string {
  return `${failure} Trying again…`;
}

/** No part of the session's record was ever kept, and the reads have stopped. */
export const RECORD_NOT_KEPT_WORDS = 'This session’s conversation was not kept.';

/** The record was copied in part and never sealed, and the reads have stopped. */
export const RECORD_NOT_SAVED_WORDS = 'This session’s conversation was not saved in full.';

/** The record was sealed, but Consola could not put it together, or the page could not read it. */
export const RECORD_UNREADABLE_WORDS = 'This session’s conversation was kept, but can’t be read.';

/** After any of those, on a page that followed the session live: what it saw stays on screen. */
export const SHOWS_WHAT_WAS_SEEN_WORDS = 'This page shows what it saw while the session ran.';

/** Why a sealed record ends early, in the page's words: a reason the client gains is named here. */
const CUT_OFF_REASONS: Readonly<Record<RecordCutOff, string>> = {
  'copy-fell-behind': 'its copy fell behind',
  'too-large': 'it grew too large to keep whole',
  unfinished: 'the session stopped before it was saved in full',
};

/**
 * A sealed record that is not whole: what shows ends early, or, on a page that followed the
 * session live and saw more than the record holds, what was kept ends early and the page shows
 * what it saw.
 */
export function cutOffWords(cutOff: RecordCutOff, seenLive: boolean): string {
  const reason = CUT_OFF_REASONS[cutOff];
  return seenLive
    ? `What was kept of this conversation ends early: ${reason}. ${SHOWS_WHAT_WAS_SEEN_WORDS}`
    : `This conversation may end early: ${reason}.`;
}

/** The app views a sealed record left out: their tools show as plain rows. */
export function appsNotKeptWords(count: number): string {
  return count === 1
    ? 'An app in this conversation was not kept, so its tool shows as a plain row.'
    : `${count} apps in this conversation were not kept, so their tools show as plain rows.`;
}

/**
 * Where an agent run's model is set, beside its name in the composer: its agent's file, part of
 * the factory version people saved, so the page offers no other.
 */
export function agentModelNote(agent: string): string {
  return `set in agents/${agent}/agent.md`;
}

/** Why an agent run's model is said and not offered, for the pointer's hover and a screen reader. */
export const AGENT_MODEL_WORDS =
  "An agent run's agents run on the models their files set (the harness's default where a file sets none), in the factory version people saved.";

type Failed = Pick<CloudSession, 'error' | 'errorCode' | 'repository' | 'harness'>;

/**
 * A failure the API decided itself, by its code. The last five are an agent run's that the API
 * could not hand to a runner when the pull request's event arrived: it was recorded failed, and
 * nothing ran.
 */
const FAILURE_CODE_WORDS: Readonly<Record<CellFailureCode, (session: Failed) => string>> = {
  runner_restarted: () => 'The runner restarted.',
  runner_unreachable: () => 'The runner couldn’t be reached to start this session.',
  runner_failed: () => 'The runner stopped this session without saying why.',
  runner_unavailable: () =>
    'No runner was connected when the pull request’s event arrived, so this run never started.',
  repository_not_offered: ({ repository }) =>
    `The connected runner doesn’t offer ${repository ?? 'its repository'}, so this run never started.`,
  harness_not_offered: ({ harness }) =>
    `The connected runner has no API key for ${HARNESS_NAMES[harness] ?? harness}, so this run never started.`,
  agent_run_invalid: () =>
    'Consola Cloud couldn’t put this run together from the factory’s files, so it never started.',
  connections_unresolved: () =>
    'An agent of this run names an MCP server that doesn’t resolve, so it never started.',
};

/**
 * Why a session failed: the runner's message as it came, or the sentence for the API's code. A
 * code this page does not know (a newer API's) is never shown as text.
 */
export function failedWords(session: Failed): string {
  if (session.error) return `This session failed: ${session.error}`;
  const code = session.errorCode;
  if (code && Object.hasOwn(FAILURE_CODE_WORDS, code)) return FAILURE_CODE_WORDS[code](session);
  return 'This session failed.';
}

/** How an agent run's phase is said (`agentRunPhase`), in a row and on its page. */
export const AGENT_RUN_PHASE_WORDS: Readonly<Record<AgentRunPhase, string>> = {
  starting: 'Starting',
  working: 'Working',
  waiting: 'Waiting on a question',
  done: 'Finished',
  failed: 'Failed',
  stopped: 'Stopped before it finished',
};

/** How a dispatched agent's status is said. */
export const DISPATCHED_STATUS_WORDS: Readonly<Record<DispatchedAgentStatus, string>> = {
  working: 'Working',
  done: 'Done',
  failed: 'Failed',
};

/** What marks an agent run in the list, beside its automation's name. */
export const AGENT_RUN_LABEL = 'Agent run';

/** An agent run that has reported no result yet, by where it stands. */
export function noSummaryWords(phase: AgentRunPhase, agent: string): string {
  switch (phase) {
    case 'starting':
      return `${agent} starts once the sandbox is ready.`;
    case 'working':
    case 'waiting':
      return `${agent} hasn’t reported a result yet.`;
    default:
      return `${agent} reported no result.`;
  }
}

/** An agent run that has dispatched no agent, by where it stands. */
export function noAgentsWords(phase: AgentRunPhase, agent: string): string {
  return phase === 'starting' || phase === 'working' || phase === 'waiting'
    ? `${agent} hasn’t dispatched an agent yet.`
    : `${agent} dispatched no agent.`;
}

/** A dispatched agent that has sent no report. */
export const NO_AGENT_REPORT = 'No report yet.';

/** The fold that keeps Consola's prompt to an agent run's orchestrator, under its request. */
export const PROMPT_FOLD_WORDS = 'What the orchestrator was told';

/** Who a session with a factory, started from its New session page, came from, over its first message. */
export const WEB_REQUEST_WORDS = 'From you, privately';

/** Who an automation's agent run on a pull request came from, over its first message. */
export function automationRequestWords(automation: string): string {
  return `The ${automation} automation, on a pull request`;
}

/** How many agents the run dispatched, as the section's head counts them. */
export function dispatchedCount(count: number): string {
  return count === 1 ? '1 agent' : `${count} agents`;
}

/**
 * A session that is not the person’s, or not there: the API says the same of both. (An agent
 * run is every member’s, so for one this is a run that is gone or a wrong link.)
 */
const NOT_HERE = 'This session isn’t here. It may be someone else’s, or the link may be wrong.';

/** Why a session could not be started, for what was asked. */
export function messageForStartAnswer(
  answer: Exclude<StartAnswer, { kind: 'started' }>,
  asked: { repository: string; harness: Harness },
): string {
  if (answer.kind !== 'refused') return messageForRefusal(answer);
  switch (answer.code) {
    case 'no_runner':
      return NO_RUNNER_WORDS;
    case 'repository_not_offered':
      return `This runner does not offer ${asked.repository}.`;
    case 'harness_not_offered':
      return `This runner has no API key for ${HARNESS_NAMES[asked.harness]}.`;
    case 'invalid_request':
      return 'Consola Cloud couldn’t read this repository or harness. Pick them again.';
  }
}

/** Why a session could not be read. */
export function messageForSessionAnswer(answer: Exclude<SessionAnswer, { kind: 'found' }>): string {
  return answer.kind === 'not-found' ? NOT_HERE : messageForRefusal(answer);
}

/** Why a session could not be stopped. */
export function messageForStopAnswer(answer: Exclude<StopAnswer, { kind: 'stopped' }>): string {
  return answer.kind === 'not-found' ? NOT_HERE : messageForRefusal(answer);
}

/** Why there is no pass to the session's host. */
export function messageForPassAnswer(answer: Exclude<PassAnswer, { kind: 'issued' }>): string {
  if (answer.kind === 'not-found') return 'This session isn’t running any more.';
  if (answer.kind === 'no-runner') return NO_RUNNER_WORDS;
  return messageForRefusal(answer);
}

/** No session yet. */
export const NO_SESSIONS_TITLE = 'No sessions yet';
export const NO_SESSIONS_WORDS =
  'A session runs an agent on one of the runner’s repositories, in a sandbox of its own. Only you see your sessions; agent runs a factory starts on a pull request show here for everyone.';

/** A list that refreshed and could not: the rows stay as they were read last. */
export function sessionsRefreshFailedWords(at: string): string {
  return `Couldn’t refresh. These are the sessions as of ${clockTime(at)}.`;
}

/** A session's page that refreshed and could not: the session stays as it was read last. */
export function sessionRefreshFailedWords(at: string): string {
  return `Couldn’t refresh. This is the session as of ${clockTime(at)}.`;
}
