import { hasAgentTeam, parseAgentTeam } from '@consola/factory-spec';
import type { AgentTeam, TeamAgent } from '@consola/factory-spec';
import type { AgentRun, Harness } from '@consola/runner-protocol';
import { FAILURE_WORDS } from '../domain/agentRun.js';
import type { AgentRunFacts } from '../domain/agentRun.js';
import { CELL_FAILURE_CODES, transition } from '../domain/cloudSession.js';
import type { CellFailureCode, CloudSession, SessionOrigin } from '../domain/cloudSession.js';
import type { Factory } from '../domain/factory.js';
import { isoOfSeconds } from '../domain/run.js';
import { recordAgentRun } from './agentRuns.js';
import type { RunKeeping } from './agentRuns.js';
import { handToRunner } from './cloudSessions.js';
import type { AgentRunPorts, CloudSessionPorts, Offer } from './ports.js';
import { whatFailed } from './slackEvents.js';

/*
 * What every request for a factory's orchestrator checks before it starts, whoever made it: a
 * person in Slack (`startSlackRequest`) or in the web app (`startWebSession`), and how it starts
 * once they pass. The checks record and send nothing: a refusal is the caller's to say, in its own
 * place.
 */

/** What a request for a factory's orchestrator starts with, once every check passed. */
export type OrchestratorStart = {
  /** The factory's agent team, as its latest files hold it, with no issues. */
  team: AgentTeam;
  /** Its orchestrator, which takes the request. */
  orchestrator: TeamAgent;
  /**
   * The repository the request works in, as the runner offers it: the first `factory.yml`'s
   * `repos:` lists, or null when it lists none (an empty folder, with no git token).
   */
  repository: string | null;
  /** The orchestrator's harness, `claude` when it names none. */
  harness: Harness;
  /** What the workspace's connected runner offers: the start is handed to it. */
  offer: Offer;
};

/**
 * Why a request for a factory's orchestrator cannot start: its latest files hold no agent team
 * with no issues and an orchestrator (`no-orchestrator`); a server its agents name does not
 * resolve (`connections`, with the first problem's sentence); no runner is connected
 * (`runner_unavailable`); or the runner does not offer the repository or the harness.
 */
export type OrchestratorRefusal =
  | { kind: 'no-orchestrator' }
  | { kind: 'connections'; message: string }
  | {
      kind: Extract<
        CellFailureCode,
        'runner_unavailable' | 'repository_not_offered' | 'harness_not_offered'
      >;
    };

/**
 * The checks every request for a factory's orchestrator passes before anything is recorded or
 * sent, in this order:
 *
 * 1. the factory's latest files hold an agent team with no issues and an orchestrator;
 * 2. every server its agents name resolves (`serversForRun`); the first problem, in agent order,
 *    is what the person hears;
 * 3. the request works in the first repository the factory lists (`factory.yml`'s `repos:`), or
 *    in none when it lists none;
 * 4. a runner is connected for the workspace, and offers that repository, if there is one (in any
 *    case, answered as the runner spells it), and the orchestrator's harness (`claude` when it
 *    names none).
 */
export async function prepareOrchestratorStart(
  ports: Pick<AgentRunPorts, 'factories' | 'serversForRun' | 'runners'>,
  workspaceId: string,
  factory: Factory,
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
  const { problems } = await ports.serversForRun(workspaceId, factory.id, team);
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
  const offer = ports.runners.connected(workspaceId);
  if (!offer) return refuse({ kind: CELL_FAILURE_CODES.runnerUnavailable });
  let repository: string | null = null;
  if (wanted !== null) {
    const offered = offer.repositories.find((each) => each.toLowerCase() === wanted.toLowerCase());
    if (offered === undefined) return refuse({ kind: CELL_FAILURE_CODES.repositoryNotOffered });
    repository = offered;
  }
  if (!offer.harnesses.includes(harness)) {
    return refuse({ kind: CELL_FAILURE_CODES.harnessNotOffered });
  }
  return { ok: true, value: { team, orchestrator, repository, harness, offer } };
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
  const ended = transition(session, 'failed', ports.clock.nowSeconds());
  const changes = {
    status: ended.status,
    endedAt: ended.endedAt,
    errorCode: CELL_FAILURE_CODES.runnerUnreachable,
  };
  try {
    await ports.sessions.update(session.id, 'starting', changes);
    const held = (await ports.sessions.find(session.id)) ?? { ...ended, ...changes };
    await recordAgentRun(ports, held, facts);
    return held;
  } catch (error) {
    ports.report(
      `Run ${session.id} could not be ended after its start failed: ${whatFailed(error)}.`,
    );
    return { ...ended, ...changes };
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
  /** What the checks found (`prepareOrchestratorStart`): the repository, harness and runner. */
  prepared: OrchestratorStart;
  /** The person the session is, or null for one no person owns (a request from Slack's). */
  personId: string | null;
  origin: SessionOrigin;
  title: string;
  /** Who started its run: the person who asked. */
  startedBy: string;
  /** The start the runner is handed, read back from its plan. */
  agentRun: AgentRun;
  /**
   * What the caller records of it once the session's row exists and before its run (a request
   * from Slack's thread, whose foreign key needs the row). A throw fails the start.
   */
  afterInsert?: () => Promise<void>;
};

/**
 * What became of a start that was recorded: `started`, handed to the runner (or ended `failed`
 * because the runner could not be told, which `handToRunner` answers), or `start-failed`, ended
 * `failed` with `runner_unreachable` because what followed the record threw (`failStart`).
 */
export type OrchestratorSessionOutcome =
  | { kind: 'started'; session: CloudSession }
  | { kind: 'start-failed'; session: CloudSession };

/**
 * Starts a request for a factory's orchestrator once every check passed: records its session
 * (`starting`, on the runner the checks found), then what the caller records with it
 * (`afterInsert`), then its run (a request its person started, `recordAgentRun`), and hands the
 * start to the runner (`handToRunner`). From the record on, a failure ends the session `failed`
 * (`failStart`), so it is never left `starting`. The log hears ids and the outcome alone.
 */
export async function startOrchestratorSession(
  ports: AgentRunPorts,
  start: OrchestratorSessionStart,
): Promise<OrchestratorSessionOutcome> {
  const { id, now, about, workspaceId, factory, prepared } = start;
  const session: CloudSession = {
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
    runnerId: prepared.offer.runnerId,
    createdAt: now,
    endedAt: null,
    origin: start.origin,
    agentRun: null,
  };
  const facts: AgentRunFacts = {
    factoryVersion: factory.latestVersion,
    text: start.agentRun.prompt,
    createdAt: isoOfSeconds(now),
    startedBy: start.startedBy,
  };
  await ports.sessions.insert(session);
  // From here on the session exists: a failure ends it, so it is never left `starting`.
  let held: CloudSession;
  try {
    await start.afterInsert?.();
    await recordAgentRun(ports, session, facts);
    held = await handToRunner(ports, session, prepared.offer.runnerId, {
      agentRun: start.agentRun,
    });
  } catch (error) {
    ports.report(`Could not start ${about} as run ${id}: ${whatFailed(error)}.`);
    return { kind: 'start-failed', session: await failStart(ports, session, facts) };
  }
  ports.report(
    `Started ${about} as run ${id}${held.status === 'failed' ? ', which its runner could not be told of' : ''}.`,
  );
  return { kind: 'started', session: held };
}
