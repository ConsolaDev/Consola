import {
  hasAgentTeam,
  matchPullRequestAutomations,
  parseAgentTeam,
  pullRequestEventOf,
} from '@consola/factory-spec';
import type {
  AgentTeam,
  InstalledSkills,
  PullRequestEvent,
  TeamAutomation,
} from '@consola/factory-spec';
import {
  agentRunHarness,
  agentRunOrigin,
  agentRunRecord,
  agentRunStart,
  agentRunTitle,
  FAILURE_WORDS,
  installedSkillsOf,
  offerOf,
  OFFERED_CHARACTERS_MAX,
  refusedOffer,
  PLUGINS_UNREAD_WORDS,
  pluginsLeftOutLine,
} from '../domain/agentRun.js';
import type { AgentRunFacts, PluginOffer } from '../domain/agentRun.js';
import { CELL_FAILURE_CODES } from '../domain/cloudSession.js';
import type { CellFailureCode, CloudSession } from '../domain/cloudSession.js';
import type { Factory } from '../domain/factory.js';
import { isoOfSeconds } from '../domain/run.js';
import { coveredSpelling, REFUSAL_CODES, startRefusal } from '../domain/runnerLease.js';
import type { StartFacts } from '../domain/runnerLease.js';
import type { AgentServers } from '../domain/runServers.js';
import type { GitHubEvent } from '../domain/webhooks.js';
import type { AgentRunPorts, Clock, CloudSessionStore, Log, RunStore } from './ports.js';
import { recordRun } from './runs.js';
import { checkRunServers, handAgentRun } from './runServers.js';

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

/**
 * The skills of the plugins installed for a workspace, as a run's plan takes them, with each
 * install's name by its id for the log; or that they could not be read.
 */
export type InstalledRead =
  | { ok: true; skills: InstalledSkills; names: ReadonlyMap<string, string> }
  | { ok: false };

/**
 * Reads the plugins installed for a workspace as a run's plan takes them, one at a time, keeping of
 * each only what a run would carry. A plugin that gives agents nothing is not read, nor is one there
 * is no room left for (`OFFERED_CHARACTERS_MAX`), which is left out in words. So is one whose files
 * are missing or not what was approved, and it alone. A read that fails is `ok: false`, and logged as
 * `about` says, with ids only: the caller then starts nothing, since any plugin could be missing.
 */
export async function readInstalledSkills(
  ports: Pick<AgentRunPorts, 'installedPlugins' | 'log'>,
  workspaceId: string,
  about: string,
): Promise<InstalledRead> {
  try {
    const plugins = await ports.installedPlugins(workspaceId);
    const offers: PluginOffer[] = [];
    let room = OFFERED_CHARACTERS_MAX;
    for (const plugin of plugins) {
      if (plugin.carried === 0) continue;
      if (plugin.carried > room) {
        offers.push(refusedOffer(plugin, 'too-large'));
        continue;
      }
      const offer = offerOf(plugin, await plugin.read());
      if (offer.kind === 'offered') room -= plugin.carried;
      offers.push(offer);
    }
    return {
      ok: true,
      skills: installedSkillsOf(offers),
      names: new Map(plugins.map((each) => [each.installId, each.name])),
    };
  } catch (error) {
    ports.log.error(
      `${about}: the plugins installed for workspace ${workspaceId} could not be read.`,
      {
        workspaceId,
        err: error,
      },
    );
    return { ok: false };
  }
}

/** What one event's agent runs need to know of it: its workspace and its pull request. */
type Firing = {
  workspaceId: string;
  factory: Factory;
  team: AgentTeam;
  automation: TeamAutomation;
  event: PullRequestEvent;
  /** Why the run may not start: its agents' servers that do not resolve, said in words. */
  blockedBy: string | undefined;
  /** What the team's agents' servers resolved to. */
  resolved: AgentServers;
  /** Reads the skills of the plugins installed for the workspace, once for every run of the event. */
  installed: () => Promise<InstalledRead>;
};

const about = (event: GitHubEvent) =>
  `GitHub delivery ${event.deliveryId} (${event.event}) for workspace ${event.workspaceId}`;

/**
 * Starts the agent runs a GitHub event fires, once it is recorded for the first time:
 * for a `pull_request` event, each automation of each of the workspace's factories whose latest
 * files hold an agent team with no issues, whose triggers match it
 * (`matchPullRequestAutomations`), starts one run (`startAgentRun`). Any other event starts
 * nothing. A factory whose team has issues starts nothing, and says so in the log. The plugins
 * installed for the workspace are read once, when the first run that can start needs them, for
 * every run the event starts (`readInstalledSkills`). One run that cannot be recorded never stops
 * the others; it is logged, with ids, names and its cause. Answers the runs as they were recorded.
 * Throws only when the factories cannot be read.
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
  let installed: Promise<InstalledRead> | undefined;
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
    let servers: TeamServers;
    try {
      servers = await teamServers(ports, workspaceId, factory.id, team);
    } catch (error) {
      ports.log.error(
        `${about(message)}: the servers of factory ${factory.id} could not be read, so it starts nothing.`,
        { workspaceId, factoryId: factory.id, err: error },
      );
      continue;
    }
    const read = () => (installed ??= readInstalledSkills(ports, workspaceId, about(message)));
    for (const automation of matched) {
      try {
        started.push(
          await startAgentRun(ports, {
            workspaceId,
            factory,
            team,
            automation,
            event,
            ...servers,
            installed: read,
          }),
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

/** What the servers a team's agents name resolved to, and the words that stop its runs, if any. */
type TeamServers = Pick<Firing, 'blockedBy' | 'resolved'>;

/**
 * The servers the team's agents name, as they resolved. `blockedBy` is the sentences of every
 * problem with them, in agent order, each once, joined (the failure's own words when none is
 * said); `undefined` when every server resolves (or no agent names one).
 */
async function teamServers(
  ports: Pick<AgentRunPorts, 'serversForRun'>,
  workspaceId: string,
  factoryId: string,
  team: AgentTeam,
): Promise<TeamServers> {
  const { resolved, problems } = await ports.serversForRun(workspaceId, factoryId, team);
  if (problems.size === 0) return { resolved, blockedBy: undefined };
  const sentences = team.agents.flatMap((agent) =>
    (problems.get(agent.name) ?? []).map((problem) => problem.message),
  );
  // Each sentence once, first seen first: agents often share one ("not yet", a missing server).
  const said = [...new Set(sentences)].join(' ');
  return { resolved, blockedBy: said === '' ? FAILURE_WORDS.connections_unresolved : said };
}

/**
 * Starts one agent run: the row is recorded whatever happens, so a person sees that the event
 * arrived and why nothing ran. Its title is the app's (`agentRunTitle`), its origin the factory,
 * automation and pull request. Each of these, in order, ends it as `failed`, with nothing sent:
 *
 * 1. an agent names an MCP server that does not resolve, or that the run cannot reach
 *    (`checkRunServers`: no relay is set up, or its harness takes none) (`connections_unresolved`,
 *    why in its error), checked before the pool is asked anything;
 * 2. the pool's facts do not take the event's repository and the first agent's harness (`claude`
 *    when it names none; `startRefusal`), by the app's code for it (`REFUSAL_CODES`:
 *    `runner_unavailable`, `github_unavailable`, `repository_not_offered`, `no_model_key`,
 *    `harness_not_offered`); facts that cannot be read (a store that failed) are
 *    `runner_unavailable`, the nearest code: the pool could not say whether a runner would take it;
 * 3. the workspace's plugins could not be read (`agent_run_invalid`, with `PLUGINS_UNREAD_WORDS` its
 *    error), which are read only now;
 * 4. the protocol refuses its start (`agent_run_invalid`, its reason logged).
 *
 * The start carries the skills of the installed plugins that fit; the others are named in one log
 * line. The run is then recorded `starting`, with no runner (the runner that claims its lease runs
 * it), and queued with its way to its agents' servers (`handAgentRun`, then `queueOnPool`), as a
 * person's session is.
 */
export async function startAgentRun(ports: AgentRunPorts, firing: Firing): Promise<CloudSession> {
  const { workspaceId, factory, team, automation, event, resolved } = firing;
  const id = ports.ids.newId();
  const now = ports.clock.nowSeconds();
  const harness = agentRunHarness(team, automation);
  const about = `The agent run ${id} of automation ${automation.name} (factory ${factory.id})`;

  let code: CellFailureCode | null = null;
  let error: string | null = null;
  let facts: StartFacts | null = null;
  const planned = (skills: InstalledSkills) => agentRunStart(team, automation, event, id, skills);
  // Who is in the run does not turn on its skills, so its servers are checked before they are read.
  const bare = planned(installedSkillsOf([]));
  const blockedBy =
    firing.blockedBy ?? (bare.ok ? checkRunServers(ports, bare.value, harness, resolved) : null);
  if (blockedBy !== null) {
    code = CELL_FAILURE_CODES.connectionsUnresolved;
    error = blockedBy;
    ports.log.warn(`${about} did not start: it cannot reach its agents' servers.`, {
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
    }
  }

  // Only a run that can start reads the plugins: what one that cannot says has none of them.
  const installed = code === null ? await firing.installed() : null;
  const start = installed?.ok ? planned(installed.skills) : bare;
  if (installed?.ok === false) {
    code = CELL_FAILURE_CODES.agentRunInvalid;
    error = PLUGINS_UNREAD_WORDS;
    ports.log.warn(
      `${about} did not start: the plugins installed for its workspace could not be read.`,
      { sessionId: id, factoryId: factory.id },
    );
  } else if (code === null && !start.ok) {
    code = CELL_FAILURE_CODES.agentRunInvalid;
    ports.log.warn(`${about} did not start: ${start.reason}`, {
      sessionId: id,
      factoryId: factory.id,
    });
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
    error,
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
  const leftOut = installed?.ok ? pluginsLeftOutLine(id, start.plugins, installed.names) : null;
  if (leftOut !== null) ports.log.info(leftOut, { sessionId: id });
  return handAgentRun(ports, session, start.value, { factoryId: factory.id, resolved });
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
