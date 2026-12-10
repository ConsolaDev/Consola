import type { Refusal } from './refusal';
import type { components } from './apiContract';
import {
  automationRequestWords,
  failedWords,
  HARNESS_NAMES,
  NO_REPOSITORY_TITLE,
  NO_REPOSITORY_WORDS,
  PROMPT_FOLD_WORDS,
  SESSION_STATUS_WORDS,
  WEB_REQUEST_WORDS,
  STARTING_WORDS,
  STOPPED_WORDS,
  UNPUSHED_CHANGES_WARNING,
  WAITING_WORDS,
} from './cloudSessionMessages';
import { SLACK_VIA_WORDS } from './runWords';

/**
 * Cloud sessions as the web app sees them: each a sandbox a runner of Consola's pool runs, with an
 * agent CLI working in it. The page shows one as its run's conversation (Runs): an agent run,
 * started by an automation of a factory's agent team when a pull request opens, by a request from
 * Slack, or by a person from a factory's New session page (`origin` names what started it,
 * `agentRun` is the runner's last report of it). A session a person started on a repository of
 * their own choice has no run, so no page leads to one, though the API still holds them. They
 * live in the API (`apps/cloud-api/AGENTS.md`, "Cloud sessions"), which decides
 * every status: `starting` goes to `running` or `failed`, and `running` to `stopped` or
 * `failed`, the two ends. A running session's chat connects straight to its sandbox's host, with
 * a short-lived pass the API signs.
 */

type Schemas = components['schemas'];

export type CloudSession = Schemas['CloudSession'];
export type CloudSessionOptions = Schemas['CloudSessionOptions'];
export type CloudSessionPass = Schemas['CloudSessionPass'];
export type CloudSessionStatus = CloudSession['status'];
export type Harness = CloudSession['harness'];
/** A failure the API decided itself, which the page words (never shows as a code). */
export type CellFailureCode = NonNullable<CloudSession['errorCode']>;
/**
 * Why a starting session's start still waits in the shared pool's line, as the API says: the
 * workspace runs as many sessions as the pool allows it, or no runner has room yet.
 */
export type WaitingReason = NonNullable<CloudSession['waiting']>;

/** What started an agent run: an automation of a factory's agent team, on a pull request. */
export type AutomationOrigin = Schemas['CloudSessionOrigin'];
/**
 * What started an agent run a person asked for in Slack, by mentioning a factory's bot
 * (`via: 'mention'`) or messaging it (`dm`): the factory, its orchestrator, and the message
 * (CON-144), whose `title` is its first line, written by a person and shown as text.
 */
export type SlackOrigin = Schemas['SlackSessionOrigin'];
/**
 * What started a person's session with a factory, from its New session page, with their first
 * message: its orchestrator takes it, and the session and its run are the person's alone. `title`
 * is the message's first line, shown as text.
 */
export type WebOrigin = Schemas['WebSessionOrigin'];
/**
 * What started an agent run: an automation on a pull request, a message in Slack, or a person's
 * first message to a factory from the web app. Every reader branches on its `kind`
 * (`requestFramingOf`): only an automation's has a pull request.
 */
export type AgentRunOrigin = NonNullable<CloudSession['origin']>;
/** The runner's last report of an agent run. */
export type AgentRunReport = Schemas['AgentRunReport'];
export type AgentRunState = AgentRunReport['state'];
/** An agent the run's first agent (the foreman) dispatched, as the runner last reported it. */
export type DispatchedAgent = NonNullable<AgentRunReport['agents']>[number];
export type DispatchedAgentStatus = DispatchedAgent['status'];

/**
 * An agent run: a session an automation, or a request from Slack, started, which nobody types
 * into.
 */
export type AgentRun = CloudSession & { origin: AgentRunOrigin };

/**
 * Whether a session is an agent run (an automation, or a request from Slack, started it), not a
 * person's own.
 */
export function isAgentRun(session: CloudSession): session is AgentRun {
  return session.origin !== null;
}

/**
 * Where an agent run stands, in the page's words: the runner's report while it has one, else the
 * session's status. A report that the run finished or failed is the run's end, whatever came of
 * the sandbox after it; a session that ended before such a report failed, or was stopped before
 * the run finished.
 */
export type AgentRunPhase = 'starting' | AgentRunState | 'stopped';

export function agentRunPhase(session: Pick<CloudSession, 'status' | 'agentRun'>): AgentRunPhase {
  const reported = session.agentRun?.state;
  if (reported === 'done' || reported === 'failed') return reported;
  switch (session.status) {
    case 'starting':
      return 'starting';
    case 'running':
      return reported ?? 'working';
    case 'stopped':
      return 'stopped';
    case 'failed':
      return 'failed';
  }
}

/** A pull request as a person names it: `owner/name#12 Title`. */
export function pullRequestLabel(item: AutomationOrigin['item']): string {
  const title = item.title.trim();
  return `${item.repository}#${item.number}${title ? ` ${title}` : ''}`;
}

/**
 * How an agent run's first message reads in its conversation. The host sends Consola's prompt to
 * the orchestrator before anything else, and the thread records it as a user message, though no
 * person wrote it; so it is introduced by what started the run (how it came from Slack, and the
 * message's first line; or the automation, and its pull request), with the prompt itself folded
 * under `PROMPT_FOLD_WORDS`, still there to read. Read from the origin by its `kind`, never from
 * the prompt's words: the lead is the person's (or the pull request's) text, shown as text.
 */
export type RequestFraming = { sender: string; lead: string | null; fold: string };

export function requestFramingOf(origin: AgentRunOrigin): RequestFraming {
  const fold = PROMPT_FOLD_WORDS;
  const leadOf = (title: string) => (title.trim() === '' ? null : title.trim());
  switch (origin.kind) {
    case 'web':
      return { sender: WEB_REQUEST_WORDS, lead: leadOf(origin.title), fold };
    case 'slack': {
      // A way of asking a newer API names is still from Slack.
      const known = Object.hasOwn(SLACK_VIA_WORDS, origin.via);
      const sender = known ? SLACK_VIA_WORDS[origin.via] : 'From Slack';
      return { sender, lead: leadOf(origin.message.title), fold };
    }
    case 'automation':
      return {
        sender: automationRequestWords(origin.automation),
        lead: pullRequestLabel(origin.item),
        fold,
      };
  }
}

/** The agents an agent run dispatched, as the runner last reported them; none before a report. */
export function dispatchedAgents(session: Pick<CloudSession, 'agentRun'>): DispatchedAgent[] {
  return session.agentRun?.agents ?? [];
}

export function isHarness(value: unknown): value is Harness {
  return typeof value === 'string' && Object.hasOwn(HARNESS_NAMES, value);
}

export function isSessionStatus(value: unknown): value is CloudSessionStatus {
  return typeof value === 'string' && Object.hasOwn(SESSION_STATUS_WORDS, value);
}

/** Whether a value is a reason the API gives for a start that waits, one the page words. */
export function isWaiting(value: unknown): value is WaitingReason {
  return typeof value === 'string' && Object.hasOwn(WAITING_WORDS, value);
}

/** Where a pass's address leads, as the API says: the session gateway, or the host's own. */
export type PassVia = CloudSessionPass['via'];

/** Every `via` the API's contract names, so one it adds fails the typecheck here. */
const PASS_VIAS: Readonly<Record<PassVia, true>> = { gateway: true, host: true };

export function isPassVia(value: unknown): value is PassVia {
  return typeof value === 'string' && Object.hasOwn(PASS_VIAS, value);
}

/** Whether a session has ended: it never moves again. */
export function isEnded(status: CloudSessionStatus): boolean {
  return status === 'stopped' || status === 'failed';
}

/**
 * The repository a session works in, as its pages name it: `owner/name`, or "No repository" for
 * an agent run of a factory that names none, which works in an empty folder with no git token.
 */
export function repositoryWords(repository: string | null): string {
  return repository ?? NO_REPOSITORY_WORDS;
}

/** What hovering a session's repository says: which it is, or that it has none, and so pushes nowhere. */
export function repositoryTitle(repository: string | null): string {
  return repository === null ? NO_REPOSITORY_TITLE : `Repository ${repository}`;
}

const POLL_MS: Readonly<Record<CloudSessionStatus, number | null>> = {
  starting: 2000,
  running: 10_000,
  stopped: null,
  failed: null,
};

/** How long the page waits while an agent run runs: its report (state, result, agents) moves. */
export const AGENT_RUN_POLL_MS = 5000;

/**
 * How long the page waits before reading a session again: briefly while its sandbox starts,
 * longer while it runs (to notice it stop), and never once it has ended. A running agent run is
 * read more often, since what the page shows of it is its report, which only a read brings.
 */
export function pollIntervalMs(
  status: CloudSessionStatus,
  kind: 'session' | 'agent-run' = 'session',
): number | null {
  return kind === 'agent-run' && status === 'running' ? AGENT_RUN_POLL_MS : POLL_MS[status];
}

/** How long the page waits before reading that session again. */
export function sessionPollIntervalMs(session: CloudSession): number | null {
  return pollIntervalMs(session.status, isAgentRun(session) ? 'agent-run' : 'session');
}

/**
 * How the page holds a session's chat: none, `live` (connected to its host with a pass, and once
 * the session has ended told so, then read from its record), or `stored` (read from its record
 * alone, with no host and no pass).
 */
export type ChatHeld = 'none' | 'live' | 'stored';

/**
 * Whether a session ever had a conversation to show: only one whose host came up. The runner
 * reports the host's address as the session starts running (`hostUrl`, which the API never
 * clears), so an ended session with none never ran: its start failed (no runner took it, its
 * repository or harness was not offered, its connections did not resolve, an agent run that
 * could not be composed, a sandbox that never came up) or it was stopped while it started. Its
 * page shows why, and has no conversation to read.
 */
export function hadConversation(session: Pick<CloudSession, 'hostUrl'>): boolean {
  return session.hostUrl !== null;
}

/**
 * What a read of the session does to its chat, given how the page holds it (`refused`: the API
 * refused its pass). A session starting has no chat. A running one needs a live chat, so with
 * none the page asks for a pass (`ask-pass`). An ended one keeps the chat the page holds, which
 * it tells the session ended so it reads the record and switches to it, and the conversation on
 * screen stays; with none, the page opens one from the record alone (`stored`), but only for a
 * session that ran (`hadConversation`): one that never did has no chat, and its page says why it
 * ended. So the end never unmounts a chat: only a read the page can no longer vouch for does
 * (`keepsShownOn`).
 */
export function chatOnRead(
  session: Pick<CloudSession, 'status' | 'hostUrl'>,
  held: ChatHeld | 'refused',
): 'none' | 'keep' | 'ask-pass' | 'stored' {
  switch (session.status) {
    case 'starting':
      return 'none';
    case 'running':
      return held === 'live' ? 'keep' : 'ask-pass';
    case 'stopped':
    case 'failed':
      if (held === 'live' || held === 'stored') return 'keep';
      return hadConversation(session) ? 'stored' : 'none';
  }
}

/**
 * Whether the chat may ask the API for a new pass when its own expires: only while the session
 * runs. A session starting has no host yet, and one ended never will, so no pass is asked for and
 * the chat does not loop reconnecting.
 */
export function shouldRenewPass(status: CloudSessionStatus): boolean {
  return status === 'running';
}

/**
 * Whether a read that came to nothing keeps what the page shows (a session, with its chat),
 * saying when it was read: only while the API is out for a while (`unavailable`), since
 * the next read may work. Signed out, or with another workspace open, the page says so instead
 * and a running chat unmounts, so no one goes on using a session the page can no longer vouch
 * for; and a session the API no longer has is gone.
 */
export function keepsShownOn(answer: { kind: Refusal['kind'] | 'not-found' }): boolean {
  return answer.kind === 'unavailable';
}

/** What a run's page shows of its session. */
export type SessionScreen =
  /**
   * The sandbox is starting, or its start waits in the pool's line (`inLine`, why in its words):
   * the words beside the sandbox drawn as it comes up, read again shortly.
   */
  | { kind: 'starting'; words: string; inLine: boolean }
  /** The chat, with the warning above it for a session no factory started. */
  | { kind: 'running'; warning: string }
  /**
   * The words: in a line above the conversation read from the session's record, which takes no
   * message, for a session that ran; alone for one that never did (`hadConversation`).
   */
  | { kind: 'stopped'; words: string }
  | { kind: 'failed'; words: string };

export function sessionScreen(
  session: Pick<
    CloudSession,
    'status' | 'error' | 'errorCode' | 'repository' | 'harness' | 'waiting'
  >,
): SessionScreen {
  switch (session.status) {
    case 'starting':
      // A start still in the pool's line says why it waits; any other is the sandbox starting.
      return isWaiting(session.waiting)
        ? { kind: 'starting', words: WAITING_WORDS[session.waiting], inLine: true }
        : { kind: 'starting', words: STARTING_WORDS, inLine: false };
    case 'running':
      return { kind: 'running', warning: UNPUSHED_CHANGES_WARNING };
    case 'stopped':
      return { kind: 'stopped', words: STOPPED_WORDS };
    case 'failed':
      return { kind: 'failed', words: failedWords(session) };
  }
}

/** What reading a workspace's session options came to. */
export type SessionOptionsAnswer =
  | { kind: 'loaded'; options: CloudSessionOptions }
  /** No runner of Consola's pool is online right now. */
  | { kind: 'no-runner' }
  /** GitHub did not answer when the workspace's repositories had to be listed. */
  | { kind: 'github-unavailable' }
  | Refusal;

/** What reading one session came to. */
export type SessionAnswer =
  | { kind: 'found'; session: CloudSession }
  /** None, or someone else's: the API says the same of both. */
  | { kind: 'not-found' }
  | Refusal;

/** What stopping a session came to: once stopped, the session, ended. */
export type StopAnswer =
  | { kind: 'stopped'; session: CloudSession }
  | { kind: 'not-found' }
  | Refusal;

/** What asking for a pass to a session's host came to. */
export type PassAnswer =
  | { kind: 'issued'; pass: CloudSessionPass }
  /** The session is not running, or its host has no address yet. */
  | { kind: 'not-found' }
  /** The API has no pass key, and so no runner. */
  | { kind: 'no-runner' }
  | Refusal;
