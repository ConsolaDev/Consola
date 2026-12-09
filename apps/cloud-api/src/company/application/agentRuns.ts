import {
  hasAgentTeam,
  matchPullRequestAutomations,
  parseAgentTeam,
  pullRequestEventOf,
} from '@consola/factory-spec';
import type { AgentTeam, PullRequestEvent, TeamAutomation } from '@consola/factory-spec';
import {
  agentRunHarness,
  agentRunOrigin,
  agentRunRecord,
  agentRunStart,
  agentRunTitle,
  FAILURE_WORDS,
} from '../domain/agentRun.js';
import type { AgentRunFacts } from '../domain/agentRun.js';
import { CELL_FAILURE_CODES } from '../domain/cloudSession.js';
import type { CellFailureCode, CloudSession } from '../domain/cloudSession.js';
import type { Factory } from '../domain/factory.js';
import { isoOfSeconds } from '../domain/run.js';
import { coveredSpelling, REFUSAL_CODES, startRefusal } from '../domain/runnerLease.js';
import type { StartFacts } from '../domain/runnerLease.js';
import type { GitHubEvent } from '../domain/webhooks.js';
import { queueOnPool } from './cloudSessions.js';
import type { AgentRunPorts, Clock, CloudSessionStore, Log, RunStore } from './ports.js';
import { recordRun } from './runs.js';

/*
 * Agent runs: a software factory led by one agent. A GitHub `pull_request`
 * event fires the automations of a workspace's factories' agent teams whose triggers match it,
 * and each starts an agent run: a cloud session no person started or types into, whose first
 * agent is the automation's. The app records it, hands its start to the pool that runs the
 * workspace's sessions (`SessionPool`), and keeps what the runner reports (`applyRunnerUpdate`).
 *
 * Each agent run is also a run of the Runs pages: a request handed to its first agent, whose
 * conversation is its session (`agentRunRecord`). The app records that run itself, as
 * it starts the session, and again after every change to the session (`keepingRunsInStep`):
 * in this experiment the app, not a runner, decides that a run starts, so it is the run's writer.
 */

/** A GitHub event the webhook recorded for a workspace, as it hands it on to start its runs. */
export type { GitHubEvent } from '../domain/webhooks.js';

/** The event's name GitHub gives a pull request's webhook. */
const PULL_REQUEST = 'pull_request';

/** What one event's agent runs need to know of it: its workspace and its pull request. */
type Firing = {
  workspaceId: string;
  factory: Factory;
  team: AgentTeam;
  automation: TeamAutomation;
  event: PullRequestEvent;
  /** Why the run may not start: its agents' servers that do not resolve, said in words. */
  blockedBy: string | undefined;
};

const about = (event: GitHubEvent) =>
  `GitHub delivery ${event.deliveryId} (${event.event}) for workspace ${event.workspaceId}`;

/**
 * Starts the agent runs a GitHub event fires, once it is recorded for the first time:
 * for a `pull_request` event, each automation of each of the workspace's factories whose latest
 * files hold an agent team with no issues, whose triggers match it
 * (`matchPullRequestAutomations`), starts one run (`startAgentRun`). Any other event starts
 * nothing. A factory whose team has issues starts nothing, and says so in the log. One run that
 * cannot be recorded never stops the others; it is logged, with ids, names and its cause. Answers the
 * runs as they were recorded. Throws only when the factories cannot be read.
 */
export async function startAgentRunsFor(
  ports: AgentRunPorts,
  message: GitHubEvent,
): Promise<CloudSession[]> {
  if (message.event !== PULL_REQUEST) return [];
  const event = pullRequestEventOf(message.payload);
  if (!event) {
    ports.log.warn(`${about(message)} is no pull request the cell reads: it starts nothing.`);
    return [];
  }
  const { workspaceId } = message;
  const started: CloudSession[] = [];
  for (const factory of await ports.factories.list(workspaceId)) {
    const version = await ports.factories.version(workspaceId, factory.id, factory.latestVersion);
    if (!version || !hasAgentTeam(version.files)) continue;
    const { team, issues } = parseAgentTeam(version.files);
    if (issues.length > 0) {
      ports.log.warn(
        `${about(message)}: the team of factory ${factory.id} has ${issues.length} problem(s) in its files, so it starts nothing.`,
        { workspaceId, factoryId: factory.id },
      );
      continue;
    }
    const matched = matchPullRequestAutomations(team, event);
    if (matched.length === 0) continue;
    let blockedBy: string | undefined;
    try {
      blockedBy = await connectionsProblem(ports, workspaceId, factory.id, team);
    } catch (error) {
      ports.log.error(
        `${about(message)}: the servers of factory ${factory.id} could not be read, so it starts nothing.`,
        { workspaceId, factoryId: factory.id, err: error },
      );
      continue;
    }
    for (const automation of matched) {
      try {
        started.push(
          await startAgentRun(ports, { workspaceId, factory, team, automation, event, blockedBy }),
        );
      } catch (error) {
        ports.log.error(
          `${about(message)}: the automation ${automation.name} of factory ${factory.id} could not start a run.`,
          { workspaceId, factoryId: factory.id, err: error },
        );
      }
    }
  }
  return started;
}

/**
 * The sentences of every problem with the servers the team's agents name, in agent order, each
 * once, joined (the failure's own words when none is said);
 * `undefined` when every server resolves (or no agent names one).
 */
export async function connectionsProblem(
  ports: Pick<AgentRunPorts, 'serversForRun'>,
  workspaceId: string,
  factoryId: string,
  team: AgentTeam,
): Promise<string | undefined> {
  const { problems } = await ports.serversForRun(workspaceId, factoryId, team);
  if (problems.size === 0) return undefined;
  const sentences = team.agents.flatMap((agent) =>
    (problems.get(agent.name) ?? []).map((problem) => problem.message),
  );
  // Each sentence once, first seen first: agents often share one ("not yet", a missing server).
  const said = [...new Set(sentences)].join(' ');
  return said === '' ? FAILURE_WORDS.connections_unresolved : said;
}

/**
 * Starts one agent run: the row is recorded whatever happens, so a person sees that the event
 * arrived and why nothing ran. Its title is the app's (`agentRunTitle`), its origin the factory,
 * automation and pull request. A run whose agents name an MCP server that does not resolve is
 * recorded `failed`, `connections_unresolved` (the problems in its error): it is checked first,
 * before the pool is asked anything, and starts no token, no sandbox and no message to a runner.
 * Otherwise it needs the pool's facts to take the event's repository and the harness the first
 * agent runs on (`agentRunHarness`; `startRefusal`), and a start the protocol reads
 * (`agentRunStart`); short of any of them, the row is recorded `failed` with the app's code for it
 * (`REFUSAL_CODES`: `runner_unavailable`, `github_unavailable`, `repository_not_offered`,
 * `no_model_key`, `harness_not_offered`; or `agent_run_invalid`, whose reason is logged), and
 * nothing is sent. Facts that cannot be read (a store that failed) are `runner_unavailable`, the
 * nearest code: the pool could not say whether a runner would take it. Otherwise it is recorded
 * `starting`, with no runner (the runner that claims its lease runs it), and queued, as a
 * person's session is (`queueOnPool`).
 */
export async function startAgentRun(ports: AgentRunPorts, firing: Firing): Promise<CloudSession> {
  const { workspaceId, factory, team, automation, event, blockedBy } = firing;
  const id = ports.ids.newId();
  const now = ports.clock.nowSeconds();
  const harness = agentRunHarness(team, automation);
  const about = `The agent run ${id} of automation ${automation.name} (factory ${factory.id})`;

  let code: CellFailureCode | null = null;
  let facts: StartFacts | null = null;
  const start = agentRunStart(team, automation, event, id);
  if (blockedBy !== undefined) {
    code = CELL_FAILURE_CODES.connectionsUnresolved;
    ports.log.warn(`${about} did not start: its agents' servers do not resolve.`, {
      sessionId: id,
      factoryId: factory.id,
    });
  } else {
    try {
      facts = await ports.pool.startFacts(workspaceId);
    } catch (error) {
      code = CELL_FAILURE_CODES.runnerUnavailable;
      ports.log.error(`${about} did not start: the pool's facts could not be read.`, {
        sessionId: id,
        factoryId: factory.id,
        err: error,
      });
    }
    if (facts !== null) {
      const refusal = startRefusal(facts, { repository: event.repository, harness });
      if (refusal !== null) code = REFUSAL_CODES[refusal];
      else if (!start.ok) {
        code = CELL_FAILURE_CODES.agentRunInvalid;
        ports.log.warn(`${about} did not start: ${start.reason}`, {
          sessionId: id,
          factoryId: factory.id,
        });
      }
    }
  }

  const session: CloudSession = {
    id,
    workspaceId,
    personId: null,
    repository:
      (facts === null ? null : coveredSpelling(facts, event.repository)) ?? event.repository,
    harness,
    status: code === null ? 'starting' : 'failed',
    title: agentRunTitle(automation.name, event),
    hostUrl: null,
    error: code === CELL_FAILURE_CODES.connectionsUnresolved ? (blockedBy ?? null) : null,
    errorCode: code,
    runnerId: null,
    createdAt: now,
    endedAt: code === null ? null : now,
    origin: agentRunOrigin(factory, automation, event),
    agentRun: null,
  };
  await ports.sessions.insert(session);
  await recordAgentRun(ports, session, {
    factoryVersion: factory.latestVersion,
    text: start.ok ? start.value.prompt : automation.prompt,
    createdAt: isoOfSeconds(now),
  });
  if (code !== null || !start.ok) return session;
  return queueOnPool(ports, session, start.value);
}

/** What keeping an agent run's run needs: the runs, the clock, and the log. */
export type RunKeeping = { runs: RunStore; clock: Clock; log: Log };

/**
 * Records an agent run's run as its session stands now (`agentRunRecord`). A run the app cannot
 * record (`recordRun`'s refusal, or a store that fails) is logged, with its id and why, and never
 * stops the session: the session is what runs, and the run only says so.
 */
export async function recordAgentRun(
  ports: RunKeeping,
  session: CloudSession,
  facts: AgentRunFacts,
): Promise<void> {
  const record = agentRunRecord(session, facts, isoOfSeconds(ports.clock.nowSeconds()));
  if (record === null) return;
  try {
    const answer = await recordRun(ports.runs, session.workspaceId, record);
    if (answer.kind === 'invalid') {
      const fields = answer.problems.map((problem) => problem.field).join(', ');
      ports.log.warn(`The run of agent run ${session.id} was not recorded: ${fields}.`, {
        sessionId: session.id,
      });
    } else if (answer.kind !== 'recorded' && answer.kind !== 'stale') {
      ports.log.warn(`The run of agent run ${session.id} was not recorded: ${answer.kind}.`, {
        sessionId: session.id,
      });
    }
  } catch (error) {
    ports.log.error(`The run of agent run ${session.id} was not recorded.`, {
      sessionId: session.id,
      err: error,
    });
  }
}

/**
 * The cloud session store, with each agent run's run kept in step with its session: after every
 * change that lands (`update`'s compare-and-set won), the session is read again and, for an agent
 * run, its run recorded again from what the run already holds (its factory version, its text and
 * when it was made) and the session as it is now. Every writer of a session goes through it (a
 * runner's update, the pool's sweep, a person's stop, a start handed over), so none can move a
 * session without its run. A run the app holds no record of is left alone and logged: the record
 * made as the session started is the only one that may create it. Who started the run (the person
 * who asked in Slack) is the run's own, kept from that first record.
 */
export function keepingRunsInStep(
  sessions: CloudSessionStore,
  ports: RunKeeping,
): CloudSessionStore {
  return {
    ...sessions,
    async update(sessionId, expected, changes) {
      const won = await sessions.update(sessionId, expected, changes);
      if (won) await followSession(sessions, ports, sessionId);
      return won;
    },
  };
}

async function followSession(
  sessions: CloudSessionStore,
  ports: RunKeeping,
  sessionId: string,
): Promise<void> {
  try {
    const session = await sessions.find(sessionId);
    if (session === null || session.origin === null) return;
    // The app's own read: it keeps every agent run's run, a private one included.
    const found = await ports.runs.get(session.workspaceId, session.id, null);
    if (found === null) {
      ports.log.warn(
        `Agent run ${session.id} changed, but the cell holds no run of it to follow.`,
        {
          sessionId: session.id,
        },
      );
      return;
    }
    await recordAgentRun(ports, session, {
      factoryVersion: found.run.factory.version,
      text: found.request.text,
      createdAt: found.run.createdAt,
      startedBy: found.run.startedBy,
    });
  } catch (error) {
    ports.log.error(`The run of agent run ${sessionId} was not followed.`, {
      sessionId,
      err: error,
    });
  }
}
