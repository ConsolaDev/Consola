import { planAgentRun, planWebRequest } from '@consola/factory-spec';
import type {
  AgentRunPlaces,
  AgentTeam,
  PullRequestEvent,
  TeamAutomation,
  WebRequest,
} from '@consola/factory-spec';
import {
  AGENT_RUN_FACTORY_DIR,
  readAgentRun,
  SESSION_REPOSITORY_DIR,
  AGENT_RUN_FAILED_PREFIX,
} from '@consola/runner-protocol';
import type { AgentRun, Harness } from '@consola/runner-protocol';
import type { CellFailureCode, CloudSession, SessionOrigin, WebOrigin } from './cloudSession.js';
import { CONTROLS, cutTo, firstLineOf, oneLineOf } from './oneLine.js';
import { isoOfSeconds, REQUEST_TEXT_MAX_BYTES, stepRecordOf, WEB_TRIGGER_DETAIL } from './run.js';
import type { RunItem, RunStatus, RunWrite, StepStatus, WaitingOn } from './run.js';

/**
 * Agent runs: a software factory led by one agent, an alternative to the steps design. A GitHub event
 * fires an automation of a factory's team, which starts a cloud session nobody types into, whose
 * first agent is the automation's (by default the team's orchestrator). These are the rules the app
 * keeps about one: what it is called, where it came from, and the start it hands the runner.
 */

/** The longest an agent run's title may be, in characters. */
export const AGENT_RUN_TITLE_MAX = 200;

/**
 * An agent run's title, which the app gives it and the runner never replaces:
 * `<automation> · <owner/name>#<number> <title>`, on one line, cut to `AGENT_RUN_TITLE_MAX`.
 */
export function agentRunTitle(automation: string, event: PullRequestEvent): string {
  return oneLineOf(
    `${automation} · ${event.repository}#${event.number} ${event.title}`,
    AGENT_RUN_TITLE_MAX,
  );
}

/** Where an agent run came from: the factory, its automation and agent, and the pull request. */
export function agentRunOrigin(
  factory: { id: string; name: string },
  automation: TeamAutomation,
  event: PullRequestEvent,
): SessionOrigin {
  return {
    kind: 'automation',
    factoryId: factory.id,
    factoryName: factory.name,
    automation: automation.name,
    agent: automation.agent,
    item: {
      kind: 'pull_request',
      repository: event.repository,
      number: event.number,
      url: event.url,
      title: event.title,
      headSha: event.headSha,
    },
  };
}

/** The harness an agent run's first agent runs on: its own, or `claude` when it names none. */
export function agentRunHarness(team: AgentTeam, automation: TeamAutomation): Harness {
  return team.agents.find((agent) => agent.name === automation.agent)?.harness ?? 'claude';
}

/** What a person's session with a factory is called when the first line of their message says nothing. */
export const WEB_SESSION_FALLBACK_TITLE = 'New session';

/**
 * The title of a person's session with a factory, started from the web app: the first line of
 * their message that says anything (`firstLineOf`, as a request from Slack's), cut to
 * `AGENT_RUN_TITLE_MAX`; `New session` when no line does. The runner never replaces it, as with
 * every agent run.
 */
export function webSessionTitle(text: string): string {
  return firstLineOf(text, AGENT_RUN_TITLE_MAX) || WEB_SESSION_FALLBACK_TITLE;
}

/** Where a person's session with a factory came from: the factory, its orchestrator, its title. */
export function webOrigin(
  factory: { id: string; name: string },
  orchestrator: string,
  text: string,
): WebOrigin {
  return {
    kind: 'web',
    factoryId: factory.id,
    factoryName: factory.name,
    agent: orchestrator,
    title: webSessionTitle(text),
  };
}

/** A start for the runner, or why there is none (for the log). */
export type PlannedStart = { ok: true; value: AgentRun } | { ok: false; reason: string };

/** Where a run's sandbox holds its factory's files and its repository, as every plan is told. */
export const runPlaces = (runId: string): AgentRunPlaces => ({
  factoryDir: AGENT_RUN_FACTORY_DIR,
  repositoryDir: SESSION_REPOSITORY_DIR,
  runId,
});

/**
 * The start a plan makes, read back with the protocol's reader so the app never sends what a
 * runner would refuse. A plan that cannot be made (factory-spec throws: an automation's agent not
 * in the team, a team with no orchestrator) or that the reader refuses is `ok: false`, with the
 * reason, for the log. Every start the app hands a runner is read here.
 */
export function startOfPlan(plan: () => object): PlannedStart {
  let planned: object;
  try {
    planned = plan();
  } catch (error) {
    return {
      ok: false,
      reason: `the run could not be planned: ${error instanceof Error ? error.message : 'an unexpected error'}`,
    };
  }
  const read = readAgentRun(planned);
  return read.ok
    ? { ok: true, value: read.value }
    : { ok: false, reason: `the protocol refuses the start: ${read.reason}` };
}

/**
 * The start the runner is handed for a person's session with a factory, with id `runId`:
 * factory-spec's plan for the person's message (`planWebRequest`), with no checkout, so the
 * default branch is used, read back as every start is (`startOfPlan`).
 */
export function webRequestStart(team: AgentTeam, request: WebRequest, runId: string): PlannedStart {
  return startOfPlan(() => planWebRequest(team, request, runPlaces(runId)));
}

/**
 * The start the runner is handed for an agent run with id `runId`: factory-spec's plan for the
 * automation on the event, with the pull request's head to check out, read back as every start is
 * (`startOfPlan`).
 */
export function agentRunStart(
  team: AgentTeam,
  automation: TeamAutomation,
  event: PullRequestEvent,
  runId: string,
): PlannedStart {
  return startOfPlan(() => ({
    ...planAgentRun(team, automation, event, runPlaces(runId)),
    checkout: { ref: `refs/pull/${event.number}/head`, sha: event.headSha },
  }));
}

/** What the app knows of an agent run's run that its session does not say. */
export type AgentRunFacts = {
  /** The factory version whose files the run started from. */
  readonly factoryVersion: number;
  /**
   * What the run's first agent was sent: the automation's prompt, as planned for the event, or
   * the request from Slack, as planned for the message.
   */
  readonly text: string;
  /** When the run was recorded first, as an ISO 8601 time. */
  readonly createdAt: string;
  /**
   * Who started it, by their id: the linked person who asked in Slack, or the person who started a
   * session with the factory from the web app. None (absent or null) for an automation's, which no
   * person started.
   */
  readonly startedBy?: string | null;
};

/** The longest one-line summary of an ended agent run, in characters. */
export const AGENT_RUN_SUMMARY_LINE_MAX = 300;

/** How each failure the app decides reads on a run's page, as its error. */
export const FAILURE_WORDS: Record<CellFailureCode, string> = {
  runner_restarted: 'The runner restarted, and the sandbox this run worked in is gone.',
  runner_unreachable: 'The cell could not hand this run to its runner.',
  runner_failed: 'The runner says the run failed, and gave no reason.',
  runner_unavailable: 'No runner was connected for this workspace, so nothing ran.',
  repository_not_offered: 'The runner does not offer this repository, so nothing ran.',
  harness_not_offered: "The runner does not offer the first agent's harness, so nothing ran.",
  agent_run_invalid: 'The run could not be planned from its factory files, so nothing ran.',
  connections_unresolved: "An agent's MCP servers do not all resolve, so nothing ran.",
};

/** `text` cut to at most `REQUEST_TEXT_MAX_BYTES` of UTF-8, at a whole character. */
function fitRequestText(text: string): string {
  const encoder = new TextEncoder();
  if (encoder.encode(text).length <= REQUEST_TEXT_MAX_BYTES) return text;
  let kept = '';
  let bytes = 0;
  for (const character of text) {
    const size = encoder.encode(character).length;
    if (bytes + size > REQUEST_TEXT_MAX_BYTES) break;
    kept += character;
    bytes += size;
  }
  return kept;
}

/** The first line of the orchestrator's result that says something, cut to one line of the list. */
function summaryLine(summary: string | undefined): string | null {
  const line = summary
    ?.split(/\r\n|\r|\n/)
    .map((each) => each.replaceAll(CONTROLS, ' ').trim())
    .find((each) => each !== '');
  return line === undefined ? null : cutTo(line, AGENT_RUN_SUMMARY_LINE_MAX);
}

/** Why a run failed, as its host said at the start of its summary, on one line, or null. */
function failureSaid(summary: string | undefined): string | null {
  if (summary?.startsWith(AGENT_RUN_FAILED_PREFIX) !== true) return null;
  return summaryLine(summary.slice(AGENT_RUN_FAILED_PREFIX.length));
}

/** Where an agent run stands: as a run, what it waits on, and as its one step. */
export type Standing = { status: RunStatus; waitingOn: WaitingOn | null; step: StepStatus };

/** Where an agent run stands, by its session and the runner's last report of it. */
export function standingOf(session: CloudSession): Standing {
  const state = session.agentRun?.state;
  switch (session.status) {
    case 'starting':
      return { status: 'queued', waitingOn: null, step: 'queued' };
    case 'running':
      if (state === 'waiting') return { status: 'waiting', waitingOn: 'person', step: 'waiting' };
      if (state === 'done') return { status: 'completed', waitingOn: null, step: 'completed' };
      if (state === 'failed') return { status: 'failed', waitingOn: null, step: 'failed' };
      return { status: 'running', waitingOn: null, step: 'running' };
    case 'stopped':
      // The host stops once its run is over and nobody is connected: a stop after a finished run
      // is the run's end, not a cancel.
      if (state === 'done') return { status: 'completed', waitingOn: null, step: 'completed' };
      if (state === 'failed') return { status: 'failed', waitingOn: null, step: 'failed' };
      return { status: 'cancelled', waitingOn: null, step: 'failed' };
    case 'failed':
      return { status: 'failed', waitingOn: null, step: 'failed' };
  }
}

/**
 * Why an agent run failed, in words: the runner's message, or the app's sentence for its own code,
 * or the reason the host gave (`AGENT_RUN_FAILED_PREFIX`, the first line of its summary), or that the
 * agent says so. Null while it has not failed.
 */
export function agentRunError(session: CloudSession): string | null {
  if (standingOf(session).status !== 'failed') return null;
  return (
    session.error ??
    (session.errorCode === null ? null : FAILURE_WORDS[session.errorCode]) ??
    failureSaid(session.agentRun?.summary) ??
    'The agent says its run failed.'
  );
}

/**
 * How a run was started, as the Runs pages filter it: a request a person made in the web app is
 * `manual` ("By a person"), never a background run; an automation's run and a request from Slack
 * came on an event (a pull request's, a Slack message), `event`.
 */
function triggerOf(origin: SessionOrigin): RunWrite['trigger'] {
  return origin.kind === 'web' ? 'manual' : 'event';
}

/**
 * What started a run, as the Runs pages name it: the event (`pull_request`), Slack's way, or the
 * web app (`web`, a private run: `isPrivateRun`).
 */
function triggerDetailOf(origin: SessionOrigin): string {
  switch (origin.kind) {
    case 'automation':
      return origin.item.kind;
    case 'slack':
      return `slack_${origin.via}`;
    case 'web':
      return WEB_TRIGGER_DETAIL;
  }
}

/**
 * A run's item: the pull request an automation ran on, or the Slack message a request came from.
 * A request from the web app is about no item.
 */
function itemOf(origin: SessionOrigin): RunItem | null {
  if (origin.kind === 'web') return null;
  if (origin.kind === 'slack') {
    return {
      url: origin.message.permalink,
      title: origin.message.title,
      kind: 'slack',
      repo: null,
      number: null,
    };
  }
  return {
    url: origin.item.url,
    title: origin.item.title,
    kind: 'pr',
    repo: origin.item.repository,
    number: origin.item.number,
  };
}

/**
 * An agent run as the Runs pages show it: a **request** (the orchestrator spec, "A request is a
 * run"), since an automation of a team hands its event to an agent (by default the orchestrator)
 * rather than running steps of its own, and a request from Slack hands a person's message to the
 * orchestrator, as a session a person starts with a factory from the web app does. Its one step is
 * that agent (`orchestrator`), its trigger `event` (`pull_request`, `slack_mention`, `slack_dm`
 * and `slack_reply`), or `manual` for a request from the web app (`web`, a private run), its item the pull request or the Slack message (a
 * request from the web app has none, and is called by its origin's title instead), its text what
 * the agent was sent, who started it (the person who asked in Slack or on the web, else nobody),
 * and its
 * conversation the cloud session the agent works in. Its id is the session's. Where it stands
 * follows the session and the runner's last report (`standingOf`); an error is the runner's
 * message or the app's sentence for its own code (`agentRunError`). Null for a session that is no
 * agent run.
 */
export function agentRunRecord(
  session: CloudSession,
  facts: AgentRunFacts,
  updatedAt: string,
): RunWrite | null {
  const { origin } = session;
  if (origin === null) return null;
  const { status, waitingOn, step } = standingOf(session);
  const ended = status === 'completed' || status === 'failed' || status === 'cancelled';
  const error = agentRunError(session);
  const startedAt = session.status === 'starting' ? null : isoOfSeconds(session.createdAt);
  const finishedAt = session.endedAt === null ? null : isoOfSeconds(session.endedAt);
  return {
    id: session.id,
    factoryId: origin.factoryId,
    factoryVersion: facts.factoryVersion,
    parent: null,
    automation: null,
    status,
    waitingOn,
    trigger: triggerOf(origin),
    triggerDetail: triggerDetailOf(origin),
    startedBy: facts.startedBy ?? null,
    item: itemOf(origin),
    ...(origin.kind === 'web' ? { title: origin.title } : {}),
    runner: 'cloud',
    steps: [
      stepRecordOf({
        id: 'orchestrator',
        kind: 'orchestrator',
        status: step,
        attempt: 1,
        agent: origin.agent,
        model: null,
        startedAt,
        finishedAt,
        costUsd: null,
        error,
        skipped: null,
      }),
    ],
    request: {
      text: fitRequestText(facts.text),
      budget: null,
      spent: { usd: 0, runs: 0 },
      question: null,
    },
    conversation: session.id,
    summary: ended ? summaryLine(session.agentRun?.summary) : null,
    error,
    costUsd: null,
    createdAt: facts.createdAt,
    startedAt,
    finishedAt,
    updatedAt,
  };
}
