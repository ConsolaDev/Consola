import { hasAgentTeam, parseAgentTeam } from '@consola/factory-spec';
import type { AgentTeam, PluginsCarried, TeamAgent } from '@consola/factory-spec';
import type { AgentRun, Harness } from '@consola/runner-protocol';
import { agentRunRecord, FAILURE_WORDS, pluginsLeftOutLine } from '../domain/agentRun.js';
import type { AgentRunFacts } from '../domain/agentRun.js';
import { CELL_FAILURE_CODES, transition } from '../domain/cloudSession.js';
import type { CloudSession, SessionOrigin } from '../domain/cloudSession.js';
import type { Factory } from '../domain/factory.js';
import { checkRun, isoOfSeconds } from '../domain/run.js';
import { coveredSpelling, REFUSAL_CODES, startRefusal } from '../domain/runnerLease.js';
import type { RefusalCode } from '../domain/runnerLease.js';
import type { AgentServers } from '../domain/runServers.js';
import { readInstalledSkills, recordAgentRun } from './agentRuns.js';
import type { InstalledRead, RunKeeping } from './agentRuns.js';
import type { AgentRunPorts, CloudSessionPorts } from './ports.js';
import { checkRunServers, handAgentRun } from './runServers.js';

/*
 * What every request for a factory's orchestrator checks before it starts, whoever made it: a
 * person in Slack (`startSlackRequest`) or in the web app (`startWebSession`), and how it starts
 * once they pass. The checks record and send nothing: a refusal is the caller's to say, in its own
 * place. A request from Slack starts even when its run cannot be recorded
 * (`startOrchestratorSession`); one from the web does not, since its run is the only way to its
 * session (`startOrchestratorSessionWithRun`). Both get the installed plugins' skills from the
 * checks, and start through the same two steps, so neither can leave out those skills or the MCP
 * servers the factory's agents use: `unreachedServers` first, before anything is recorded, then
 * `handStart`.
 */

/** What a request for a factory's orchestrator starts with, once every check passed. */
export type OrchestratorStart = {
  /** The factory's agent team, as its latest files hold it, with no issues. */
  team: AgentTeam;
  /** Its orchestrator, which takes the request. */
  orchestrator: TeamAgent;
  /**
   * The repository the request works in, as the pool's facts spell it (GitHub's listing): the
   * first `factory.yml`'s `repos:` lists, or null when it lists none (an empty folder, with no git
   * token).
   */
  repository: string | null;
  /** The orchestrator's harness, `claude` when it names none. */
  harness: Harness;
  /** What the servers the team's agents name resolved to: the start gives its run's agents theirs. */
  resolved: AgentServers;
  /** The skills of the plugins installed for the workspace: the start's plan carries those that fit. */
  installed: Extract<InstalledRead, { ok: true }>;
};

/**
 * Why a request for a factory's orchestrator cannot start: its latest files hold no agent team
 * with no issues and an orchestrator (`no-orchestrator`); a server its agents name does not
 * resolve (`connections`, with the first problem's sentence); the pool's facts refuse it
 * (`startRefusal`, in its code, `REFUSAL_CODES`): no runner online (`runner_unavailable`), GitHub
 * not answering (`github_unavailable`), the repository not offered, no model key for the
 * orchestrator's harness (`no_model_key`, naming it), or the harness not run; or the plugins
 * installed for the workspace could not be read (`plugins-unread`).
 */
export type OrchestratorRefusal =
  | { kind: 'no-orchestrator' }
  | { kind: 'connections'; message: string }
  | { kind: 'plugins-unread' }
  | { kind: Exclude<RefusalCode, 'no_model_key'> }
  | { kind: 'no_model_key'; harness: Harness };

/**
 * The checks every request for a factory's orchestrator passes before anything is recorded or
 * sent, in this order:
 *
 * 1. the factory's latest files hold an agent team with no issues and an orchestrator;
 * 2. every server its agents name resolves (`serversForRun`); the first problem, in agent order,
 *    is what the person hears;
 * 3. the request works in the first repository the factory lists (`factory.yml`'s `repos:`), or
 *    in none when it lists none;
 * 4. the pool's facts take it (`startRefusal`): a runner online, that repository covered, if
 *    there is one (in any case, answered as the facts spell it), a model key for the
 *    orchestrator's harness (`claude` when it names none), and a runner that runs it;
 * 5. the plugins installed for the workspace are read (`readInstalledSkills`, which logs a failure
 *    as `about` says): a run never starts with fewer skills than its workspace installed.
 */
export async function prepareOrchestratorStart(
  ports: Pick<AgentRunPorts, 'factories' | 'serversForRun' | 'pool' | 'installedPlugins' | 'log'>,
  workspaceId: string,
  factory: Factory,
  about: string,
): Promise<{ ok: true; value: OrchestratorStart } | { ok: false; refusal: OrchestratorRefusal }> {
  const refuse = (refusal: OrchestratorRefusal) => ({ ok: false as const, refusal });
  const version = await ports.factories.version(workspaceId, factory.id, factory.latestVersion);
  const files = version?.files ?? [];
  const parsed = hasAgentTeam(files) ? parseAgentTeam(files) : null;
  const orchestrator = parsed?.team.orchestrator;
  if (parsed === null || parsed.issues.length > 0 || orchestrator === undefined) {
    return refuse({ kind: 'no-orchestrator' });
  }
  const { team } = parsed;
  // An agent naming a server that does not resolve starts nothing: the first problem is the answer.
  const { resolved, problems } = await ports.serversForRun(workspaceId, factory.id, team);
  if (problems.size > 0) {
    const first = team.agents.flatMap((agent) => problems.get(agent.name) ?? []).at(0);
    return refuse({
      kind: 'connections',
      message: first?.message ?? FAILURE_WORDS.connections_unresolved,
    });
  }
  // A factory that lists no repository works in none: nothing to clone, and no git token.
  const wanted = team.repositories.at(0) ?? null;
  const harness = orchestrator.harness ?? 'claude';
  const facts = await ports.pool.startFacts(workspaceId);
  const refusal = startRefusal(facts, { repository: wanted, harness });
  if (refusal === 'no_model_key') return refuse({ kind: REFUSAL_CODES.no_model_key, harness });
  if (refusal !== null) return refuse({ kind: REFUSAL_CODES[refusal] });
  const repository = wanted === null ? null : (coveredSpelling(facts, wanted) ?? wanted);
  const installed = await readInstalledSkills(ports, workspaceId, `Did not start ${about}`);
  if (!installed.ok) return refuse({ kind: 'plugins-unread' });
  return { ok: true, value: { team, orchestrator, repository, harness, resolved, installed } };
}

/** What a session whose start failed ends with: `failed`, and the app's `runner_unreachable`. */
function startFailure(session: CloudSession, now: number) {
  const { status, endedAt } = transition(session, 'failed', now);
  return { status, endedAt, errorCode: CELL_FAILURE_CODES.runnerUnreachable };
}

/**
 * Ends a session whose start failed after it was recorded: `failed`, from `starting` only (a
 * compare-and-set, so an end already written stands), with the app's `runner_unreachable`, since
 * nothing was handed to its runner. Its run is recorded again from the session as it is then, so
 * the run says why. Never throws: a database that still does not answer is logged.
 */
export async function failStart(
  ports: Pick<CloudSessionPorts, 'sessions' | 'clock'> & RunKeeping,
  session: CloudSession,
  facts: AgentRunFacts,
): Promise<CloudSession> {
  const changes = startFailure(session, ports.clock.nowSeconds());
  try {
    await ports.sessions.update(session.id, 'starting', changes);
    const held = (await ports.sessions.find(session.id)) ?? { ...session, ...changes };
    await recordAgentRun(ports, held, facts);
    return held;
  } catch (error) {
    ports.log.error(`Run ${session.id} could not be ended after its start failed.`, {
      sessionId: session.id,
      err: error,
    });
    return { ...session, ...changes };
  }
}

/** What a request for a factory's orchestrator starts with, beyond the checks' answer. */
export type OrchestratorSessionStart = {
  /** The session's id, which its run and its plan already carry. */
  id: string;
  /** When it starts, in epoch seconds: the session's and its run's first time. */
  now: number;
  /** Who and what the log names it as: ids alone, never a message or a title. */
  about: string;
  workspaceId: string;
  factory: Factory;
  /** What the checks found (`prepareOrchestratorStart`): the repository, harness and runner, if any. */
  prepared: OrchestratorStart;
  /** The person the session is, or null for one no person owns (a request from Slack's). */
  personId: string | null;
  origin: SessionOrigin;
  title: string;
  /** Who started its run: the person who asked. */
  startedBy: string;
  /** The start the runner is handed, read back from its plan. */
  agentRun: AgentRun;
  /** Which of the installed plugins' skills that start carries, and which it left out. */
  plugins: PluginsCarried | undefined;
};

/** Why a start was not recorded: its run cannot reach the MCP servers its agents use, in words. */
export type ServersRefusal = Extract<OrchestratorRefusal, { kind: 'connections' }>;

/**
 * What became of a start: `connections`, not recorded and nothing sent, because its run cannot
 * reach the servers its agents use (`unreachedServers`); `started`, recorded and handed to the
 * pool (or ended `failed` because the pool could not take it, or its way to its servers could
 * not be made, which `handAgentRun` answers); or `start-failed`, recorded and ended `failed` with
 * `runner_unreachable` because what followed the record threw (`failStart`).
 */
export type OrchestratorSessionOutcome =
  | ServersRefusal
  | { kind: 'started'; session: CloudSession }
  | { kind: 'start-failed'; session: CloudSession };

/**
 * Why a start's run cannot reach the MCP servers its agents use (`checkRunServers`), or null when
 * it can. Every start asks it before anything is recorded; the caller says the refusal, in its own
 * place, and logs it.
 */
function unreachedServers(
  ports: Pick<AgentRunPorts, 'relay'>,
  { agentRun, prepared }: OrchestratorSessionStart,
): ServersRefusal | null {
  const message = checkRunServers(ports, agentRun, prepared.harness, prepared.resolved);
  return message === null ? null : { kind: 'connections', message };
}

/** Why a session that was handed over ended `failed` at once, for the log: its code alone. */
function handedOverWords({ status, errorCode }: CloudSession): string {
  if (status !== 'failed') return '';
  return errorCode === CELL_FAILURE_CODES.runnerUnreachable
    ? ', which the pool could not take'
    : `, which ended at once: ${errorCode ?? 'failed'}`;
}

/** What a start records: its session, and what its run says that the session does not. */
type StartRecord = { session: CloudSession; facts: AgentRunFacts };

/** What a start records: a session `starting` on the runner the pool assigned, and its run's facts. */
function recordOf(start: OrchestratorSessionStart): StartRecord {
  const { id, now, workspaceId, factory, prepared } = start;
  return {
    session: {
      id,
      workspaceId,
      personId: start.personId,
      repository: prepared.repository,
      harness: prepared.harness,
      status: 'starting',
      title: start.title,
      hostUrl: null,
      error: null,
      errorCode: null,
      runnerId: null,
      createdAt: now,
      endedAt: null,
      origin: start.origin,
      agentRun: null,
    },
    facts: {
      factoryVersion: factory.latestVersion,
      text: start.agentRun.prompt,
      createdAt: isoOfSeconds(now),
      startedBy: start.startedBy,
    },
  };
}

/**
 * Hands a recorded session's start to the pool, after `first`, with its way to the MCP servers
 * its agents use when they use any (`handAgentRun`, which queues it, `queueOnPool`). A failure of
 * either ends the session `failed` (`failStart`), so it is never left `starting`. The log hears ids
 * and the outcome alone, and first which installed plugins' skills the start left out, in one line.
 */
async function handStart(
  ports: AgentRunPorts,
  start: OrchestratorSessionStart,
  { session, facts }: StartRecord,
  first?: () => Promise<void>,
): Promise<Exclude<OrchestratorSessionOutcome, ServersRefusal>> {
  const { id, about, factory, prepared } = start;
  const leftOut = pluginsLeftOutLine(id, start.plugins, prepared.installed.names);
  if (leftOut !== null) ports.log.info(leftOut, { sessionId: id });
  let held: CloudSession;
  try {
    await first?.();
    held = await handAgentRun(ports, session, start.agentRun, {
      factoryId: factory.id,
      resolved: prepared.resolved,
    });
  } catch (error) {
    ports.log.error(`Could not start ${about} as run ${id}.`, { sessionId: id, err: error });
    return { kind: 'start-failed', session: await failStart(ports, session, facts) };
  }
  if (held.status === 'failed') {
    ports.log.warn(`Started ${about} as run ${id}${handedOverWords(held)}.`, { sessionId: id });
  } else {
    ports.log.info(`Started ${about} as run ${id}.`, { sessionId: id });
  }
  return { kind: 'started', session: held };
}

/**
 * Starts a request for a factory's orchestrator once every check passed, the last of them its own:
 * its run reaches the MCP servers its agents use (`connections` otherwise, and nothing is recorded
 * or sent). It records its session, then what the caller records with it (`afterInsert`: a request from Slack's thread, whose
 * foreign key needs the session's row; a throw fails the start), then its run (a request its
 * person started, `recordAgentRun`, which logs a run it cannot record and goes on), and hands the
 * start to the pool (`handStart`).
 */
export async function startOrchestratorSession(
  ports: AgentRunPorts,
  start: OrchestratorSessionStart & { afterInsert?: () => Promise<void> },
): Promise<OrchestratorSessionOutcome> {
  const unreached = unreachedServers(ports, start);
  if (unreached !== null) return unreached;
  const recorded = recordOf(start);
  await ports.sessions.insert(recorded.session);
  return handStart(ports, start, recorded, async () => {
    await start.afterInsert?.();
    await recordAgentRun(ports, recorded.session, recorded.facts);
  });
}

/**
 * Starts a request whose session is reached only through its run (one from the web app), with the
 * same last check as `startOrchestratorSession` (`connections`): saves the two together
 * (`saveWithRun`), and only then hands the start to the pool (`handStart`). `not-saved` when they
 * could not be saved: no session and no run is held, and the pool heard nothing.
 */
export async function startOrchestratorSessionWithRun(
  ports: AgentRunPorts,
  start: OrchestratorSessionStart,
): Promise<OrchestratorSessionOutcome | { kind: 'not-saved' }> {
  const unreached = unreachedServers(ports, start);
  if (unreached !== null) return unreached;
  const recorded = recordOf(start);
  const problem = await saveWithRun(ports, recorded.session, recorded.facts);
  if (problem !== null) {
    const line = `Did not start ${start.about} as run ${start.id}: not saved, ${problem.why}.`;
    const fields = { sessionId: start.id, err: problem.err };
    if (problem.err === undefined) ports.log.warn(line, fields);
    else ports.log.error(line, fields);
    return { kind: 'not-saved' };
  }
  return handStart(ports, start, recorded);
}

/**
 * Saves a session and its run, both or neither (`insertWithRun`). Null once they are saved, else
 * why not, for the log alone: what the run's check refused (its fields), the store's refusal, or
 * that the store failed, with what it threw as `err`. Never throws.
 */
async function saveWithRun(
  ports: AgentRunPorts,
  session: CloudSession,
  facts: AgentRunFacts,
): Promise<{ why: string; err?: unknown } | null> {
  const record = agentRunRecord(session, facts, isoOfSeconds(ports.clock.nowSeconds()));
  if (record === null) return { why: 'not an agent run' };
  const checked = checkRun(record);
  if (!checked.ok) return { why: checked.problems.map((problem) => problem.field).join(', ') };
  try {
    const recording = await ports.sessions.insertWithRun(session, checked.run);
    return recording === 'recorded' ? null : { why: recording };
  } catch (error) {
    await endIfSaved(ports, session);
    return { why: 'the store failed', err: error };
  }
}

/**
 * Ends a session whose save threw, in case the database kept it and only its answer was lost: no
 * runner will hear of it, so it must not read as starting. With no row, as nearly always, it
 * changes nothing. Its run follows it (`keepingRunsInStep`). Never throws: while the database
 * still does not answer, a row it kept is ended by the pool's sweep, which ends a start no lease
 * holds (`runner_unreachable`).
 */
async function endIfSaved(
  ports: Pick<AgentRunPorts, 'sessions' | 'clock' | 'log'>,
  session: CloudSession,
): Promise<void> {
  try {
    const failure = startFailure(session, ports.clock.nowSeconds());
    await ports.sessions.update(session.id, 'starting', failure);
  } catch (error) {
    ports.log.error(`Run ${session.id} could not be ended after its save.`, {
      sessionId: session.id,
      err: error,
    });
  }
}
