import { PASS_MAX_LIFETIME_SECONDS, passClaims } from '@consola/runner-protocol';
import type { AgentRun, Harness, Repository, SessionUpdate } from '@consola/runner-protocol';
import type { Caller } from '../domain/caller.js';
import {
  CELL_FAILURE_CODES,
  isAgentRun,
  isEnded,
  readStartRequest,
  runnerFailure,
  transition,
} from '../domain/cloudSession.js';
import type { CloudSession, StartRequest } from '../domain/cloudSession.js';
import { coveredSpelling, startRefusal } from '../domain/runnerLease.js';
import type { StartRefusal, Waiting } from '../domain/runnerLease.js';
import type { HostVia } from '../domain/sessionGateway.js';
import { sealHostHeaders } from './hostHeaders.js';
import type {
  CloudSessionChanges,
  CloudSessionPorts,
  RunnerUpdatePorts,
  SessionGateway,
} from './ports.js';

export { readStartRequest };

/**
 * Where a person's page reaches the session's host, and what that address is (`via`). With a
 * gateway, the session's gateway address (`SessionGateway.addressOf`), never its sandbox's, so the
 * browser never learns where the sandbox is; without one, the address its runner reported. Null
 * while the host has no address, and for an id with no gateway address.
 */
export function shownAddress(
  session: CloudSession,
  gateway: SessionGateway | null,
): { hostUrl: string; via: HostVia } | null {
  if (session.hostUrl === null) return null;
  if (gateway === null) return { hostUrl: session.hostUrl, via: 'host' };
  const hostUrl = gateway.addressOf(session.id);
  return hostUrl === null ? null : { hostUrl, via: 'gateway' };
}

/** The session as a person's page reads it: its host named by `shownAddress`, or by none. */
export function shownSession(session: CloudSession, gateway: SessionGateway | null): CloudSession {
  return { ...session, hostUrl: shownAddress(session, gateway)?.hostUrl ?? null };
}

/**
 * A session as every answer a person reads says it (a start, the list, a read, a stop): its host
 * named by `shownAddress`, and why its start still waits in the pool's line (`waiting`, null for
 * a session that is not `starting`, and always on the runner's socket).
 */
export type ShownSession = CloudSession & { waiting: Waiting };

/**
 * The sessions as a person's page reads them (`ShownSession`). The pool is asked why a start
 * waits only for those still `starting`, and only for sessions the caller already reads as theirs
 * to see: it checks no workspace. `waiting` only advises, so when the pool cannot say, those
 * sessions answer `waiting: null` and a line names their ids alone, never what was thrown: a start
 * recorded and queued never fails for it.
 */
export async function shownSessions(
  ports: Pick<CloudSessionPorts, 'pool' | 'gateway' | 'report'>,
  sessions: readonly CloudSession[],
): Promise<ShownSession[]> {
  const starting = sessions.filter((session) => session.status === 'starting').map(({ id }) => id);
  let waiting: ReadonlyMap<string, Waiting> = new Map();
  if (starting.length > 0) {
    try {
      waiting = await ports.pool.waiting(starting);
    } catch {
      ports.report(
        `The pool could not say why sessions ${starting.join(', ')} wait: they answer waiting null.`,
      );
    }
  }
  return sessions.map((session) => ({
    ...shownSession(session, ports.gateway),
    waiting: session.status === 'starting' ? (waiting.get(session.id) ?? null) : null,
  }));
}

/** One session as a person's page reads it (`shownSessions`). */
export async function shownOne(
  ports: Pick<CloudSessionPorts, 'pool' | 'gateway' | 'report'>,
  session: CloudSession,
): Promise<ShownSession> {
  const [shown] = await shownSessions(ports, [session]);
  return shown ?? { ...shownSession(session, ports.gateway), waiting: null };
}

/** What a new session in the caller's workspace may start on. */
export type OptionsAnswer =
  | { kind: 'ok'; repositories: Repository[]; harnesses: Harness[] }
  | { kind: 'no_runner' | 'github_unavailable' };

/**
 * What a new session in the caller's workspace may start on (`SessionPool.startFacts`): the
 * repositories a start may name, and the harnesses a runner runs that the workspace has a model key
 * for. `no_runner` while no runner is online; `github_unavailable` when the repositories could
 * not be read.
 */
export async function sessionOptions(
  ports: CloudSessionPorts,
  caller: Caller,
): Promise<OptionsAnswer> {
  const facts = await ports.pool.startFacts(caller.workspaceId);
  if (facts.runners === 'offline') return { kind: 'no_runner' };
  if (facts.repositories === 'unavailable') return { kind: 'github_unavailable' };
  const keyed = new Set(facts.harnessesWithKeys);
  return {
    kind: 'ok',
    repositories: facts.repositories,
    harnesses: facts.harnessesRun.filter((harness) => keyed.has(harness)),
  };
}

export type StartAnswer =
  | { kind: 'ok'; session: ShownSession }
  | { kind: 'no_runner' | 'github_unavailable' | 'repository_not_offered' | 'harness_not_offered' }
  /** The workspace has no model key for the harness. */
  | { kind: 'no_model_key'; harness: Harness };

/**
 * What a person's start answers for each refusal (`startRefusal`), but `no_model_key`, whose answer
 * names its harness.
 */
const PERSON_REFUSALS = {
  runners_offline: 'no_runner',
  github_unavailable: 'github_unavailable',
  repository_not_covered: 'repository_not_offered',
  harness_not_run: 'harness_not_offered',
} as const satisfies Record<Exclude<StartRefusal, 'no_model_key'>, StartAnswer['kind']>;

/**
 * Starts a session for the caller. Nothing is recorded or sent unless the pool's facts take it
 * (`startRefusal`: a runner online, the repository covered, a model key for the harness, a runner
 * that runs it). The row is recorded `starting`, with the repository as the facts spell it and the
 * runner the pool assigns (none in the shared pool), before it is queued, so its first update
 * finds it. When the pool cannot take it, the row ends `failed` with the app's own code, and what
 * the transport said is never kept (`queueOnPool`). The answer says why it still waits.
 */
export async function startSession(
  ports: CloudSessionPorts,
  caller: Caller,
  request: StartRequest,
): Promise<StartAnswer> {
  const facts = await ports.pool.startFacts(caller.workspaceId);
  const refusal = startRefusal(facts, request);
  if (refusal === 'no_model_key') return { kind: 'no_model_key', harness: request.harness };
  if (refusal !== null) return { kind: PERSON_REFUSALS[refusal] };

  const session: CloudSession = {
    id: ports.ids.newId(),
    workspaceId: caller.workspaceId,
    personId: caller.personId,
    repository: coveredSpelling(facts, request.repository) ?? request.repository,
    harness: request.harness,
    status: 'starting',
    title: null,
    hostUrl: null,
    error: null,
    errorCode: null,
    runnerId: facts.assignedRunner,
    createdAt: ports.clock.nowSeconds(),
    endedAt: null,
    origin: null,
    agentRun: null,
  };
  await ports.sessions.insert(session);
  const queued = await queueOnPool(ports, session, null);
  return { kind: 'ok', session: await shownOne(ports, queued) };
}

/**
 * Hands a recorded `starting` row's start to the pool (`agentRun` for an agent run). When the pool
 * cannot take it, the row ends `failed` with the app's own code, `runner_unreachable`, and a line
 * says so by the session's id alone: what the transport or the store said is never kept nor
 * logged, since a store's error can quote what it was writing. Answers the row as it is now.
 */
export async function queueOnPool(
  ports: Pick<CloudSessionPorts, 'sessions' | 'pool' | 'clock' | 'report'>,
  session: CloudSession,
  agentRun: AgentRun | null,
): Promise<CloudSession> {
  try {
    await ports.pool.queue(session, agentRun);
  } catch {
    ports.report(
      `The pool could not take session ${session.id}'s start: it ends failed, runner_unreachable.`,
    );
    const failed = transition(session, 'failed', ports.clock.nowSeconds());
    const changes = {
      status: failed.status,
      endedAt: failed.endedAt,
      errorCode: CELL_FAILURE_CODES.runnerUnreachable,
    };
    await ports.sessions.update(session.id, 'starting', changes);
    const held = await ports.sessions.find(session.id);
    return held ?? { ...failed, ...changes };
  }
  return session;
}

/**
 * The caller's own sessions on a repository, newest first. The workspace's agent runs are runs,
 * listed with the runs (`GET /api/runs`), whose page opens each one's session as its
 * conversation; the caller's sessions with factories, started from the web app, are requests
 * there too, which only they see (`isPrivateRun`).
 */
export async function listSessions(
  ports: CloudSessionPorts,
  caller: Caller,
): Promise<ShownSession[]> {
  const sessions = await ports.sessions.listOwn(caller.workspaceId, caller.personId);
  return shownSessions(ports, sessions);
}

export type SessionAnswer = { kind: 'ok'; session: ShownSession } | { kind: 'not_found' };

/**
 * One of the caller's own sessions, or one of the workspace's agent runs (`isSeenBy`); another
 * person's session is `not_found`, as if it did not exist.
 */
export async function getSession(
  ports: CloudSessionPorts,
  caller: Caller,
  sessionId: string,
): Promise<SessionAnswer> {
  const session = await ports.sessions.findSeen(caller.workspaceId, caller.personId, sessionId);
  return session ? { kind: 'ok', session: await shownOne(ports, session) } : { kind: 'not_found' };
}

/**
 * Ends a session the caller sees (their own, or an agent run of the workspace) at once, whether
 * or not its runner is there: the row becomes `stopped`, and only then is the pool asked to stop
 * it (`SessionPool.stop`, which never fails the stop). On the runner's socket, the runner is told
 * only if it is the session's own runner and connected; a runner that is away, or that cannot be
 * told, still holds the sandbox, but the row is ended, so when its `hello` lists the session the
 * app answers with a stop (`runnerConnected`). In the shared pool, a start still in line is taken
 * out of it, and a held lease's runner hears `stop` (`askToStop`). A stop of an ended session
 * changes and sends nothing.
 */
export async function stopSession(
  ports: CloudSessionPorts,
  caller: Caller,
  sessionId: string,
): Promise<SessionAnswer> {
  const session = await ports.sessions.findSeen(caller.workspaceId, caller.personId, sessionId);
  if (!session) return { kind: 'not_found' };
  if (isEnded(session.status)) return { kind: 'ok', session: await shownOne(ports, session) };

  const now = ports.clock.nowSeconds();
  const won = await ports.sessions.update(session.id, session.status, {
    status: 'stopped',
    endedAt: now,
  });
  const current = (await ports.sessions.find(session.id)) ?? session;
  // Another change ended it first (a runner's failure): that end stands, and nobody is told.
  if (won) await ports.pool.stop(session);
  return { kind: 'ok', session: await shownOne(ports, current) };
}

/**
 * A row's status moves at most twice (`starting` to `running`, then to an end), and an ended row
 * is left alone. So an update that loses its compare-and-set to another change finds, by its
 * third look, either a row it can change or one that has ended.
 */
export const UPDATE_ATTEMPTS = 3;

/**
 * Ends every session of someone who is no longer in a workspace (removed, or left), there: each
 * one that has not ended becomes `stopped`, and the pool is asked to stop it as a person's stop
 * asks it (`stopSession`), a runner that cannot be told changing nothing. A session whose status moves
 * as it is stopped is read again and stopped, up to `UPDATE_ATTEMPTS` looks, so none they started
 * runs on; one that ended meanwhile keeps its end. Their sessions with factories, started from the
 * web app, are theirs and end too (`listOwned`); the workspace's agent runs no person owns are
 * left alone.
 */
export async function endSessionsOfFormerMember(
  ports: Pick<CloudSessionPorts, 'sessions' | 'pool' | 'clock'>,
  left: { workspaceId: string; personId: string },
): Promise<void> {
  const sessions = await ports.sessions.listOwned(left.workspaceId, left.personId);
  for (const listed of sessions) {
    let session: CloudSession | null = listed;
    for (let look = 0; look < UPDATE_ATTEMPTS && session && !isEnded(session.status); look++) {
      const won = await ports.sessions.update(session.id, session.status, {
        status: 'stopped',
        endedAt: ports.clock.nowSeconds(),
      });
      if (won) {
        await ports.pool.stop(session);
        break;
      }
      session = await ports.sessions.find(session.id);
    }
  }
}

/**
 * What an update changes on a live row: its status, as `nextStatus` allows, and what it says. An
 * agent run's title is the app's (`agentRunTitle`), so a runner's title never replaces it; its
 * report is kept whole, the latest replacing the one before. A host's address comes with the
 * headers a request there needs, kept sealed (`sealHostHeaders`), and replaces those before it:
 * an address with none needs none.
 */
function changesOf(
  session: CloudSession,
  update: SessionUpdate,
  now: number,
  secrets: RunnerUpdatePorts['sessionSecrets'],
): CloudSessionChanges {
  const moved = update.status ? transition(session, update.status, now) : session;
  const changes: CloudSessionChanges = {};
  if (moved.status !== session.status) {
    changes.status = moved.status;
    changes.endedAt = moved.endedAt;
    if (moved.status === 'failed') Object.assign(changes, runnerFailure(update.error));
  }
  if (update.title !== undefined && !isAgentRun(session)) changes.title = update.title;
  if (update.hostUrl !== undefined) {
    changes.hostUrl = update.hostUrl;
    changes.hostHeaders = sealHostHeaders(secrets, update.hostHeaders);
  }
  if (update.agentRun !== undefined) changes.agentRun = update.agentRun;
  return changes;
}

/**
 * Applies what a runner said of a session. It counts only for a session the runner holds
 * (`holds`: on the runner's socket, the runner the row names, in the workspace that runner serves,
 * `belongsToRunner`; for a pool's runner, the session its lease holds), and never changes an ended
 * row. A runner's failure keeps its own message in `error`, or gets the app's `runner_failed` when
 * it gave none; a title and a host address are stored as given. The write is a compare-and-set on
 * the status it read, so a late update never overwrites an end. One that loses to another change
 * (a person's stop, the start failing) reads the row again and tries once more, so a title or an
 * address is not lost to a status that moved meanwhile, and is dropped only once the row has
 * ended.
 */
export async function applyRunnerUpdate(
  ports: RunnerUpdatePorts,
  holds: (session: CloudSession) => boolean,
  update: SessionUpdate,
): Promise<void> {
  for (let attempt = 0; attempt < UPDATE_ATTEMPTS; attempt += 1) {
    const session = await ports.sessions.find(update.sessionId);
    if (!session || !holds(session) || isEnded(session.status)) return;
    const changes = changesOf(session, update, ports.clock.nowSeconds(), ports.sessionSecrets);
    if (Object.keys(changes).length === 0) return;
    if (await ports.sessions.update(session.id, session.status, changes)) return;
  }
}

/** A pass lives as long as a pass may, five minutes; the page asks for another when it needs one. */
export const PASS_LIFETIME_SECONDS = PASS_MAX_LIFETIME_SECONDS;

export type PassAnswer =
  | { kind: 'ok'; pass: string; hostUrl: string; via: HostVia; expiresAt: number }
  | { kind: 'not_found' | 'no_runner' };

/**
 * A pass for a running session the caller sees (their own, or an agent run of the workspace),
 * which its host checks before it serves them: the protocol's claims for the caller and the
 * session (`passClaims`), for `PASS_LIFETIME_SECONDS`. `expiresAt` is the pass's `exp`, in whole
 * seconds. Anything else is `not_found`, as if it did not exist: a session still starting or
 * ended, a running one whose host has no address yet, another person's or another workspace's,
 * or an id the app does not hold. An app with no pass key issues none (`no_runner`: such an app
 * has no runner either).
 *
 * `hostUrl` is where the chat reaches the host, and `via` says what it is (`shownAddress`): with a
 * gateway, the session's gateway address (`gateway`, which the gateway checks the pass against),
 * never the sandbox's; without one, the address its runner reported (`host`). A session with no
 * gateway address is `not_found` then.
 */
export async function issuePass(
  ports: CloudSessionPorts,
  caller: Caller,
  sessionId: string,
): Promise<PassAnswer> {
  const session = await ports.sessions.findSeen(caller.workspaceId, caller.personId, sessionId);
  if (session?.status !== 'running' || session.hostUrl === null) {
    return { kind: 'not_found' };
  }
  if (!ports.passes) return { kind: 'no_runner' };
  const claims = passClaims({
    personId: caller.personId,
    workspaceId: caller.workspaceId,
    sessionId: session.id,
    issuedAt: ports.clock.nowSeconds(),
    lifetimeSeconds: PASS_LIFETIME_SECONDS,
  });
  const address = shownAddress(session, ports.gateway);
  if (address === null) return { kind: 'not_found' };
  const pass = await ports.passes.sign(claims);
  return { kind: 'ok', pass, hostUrl: address.hostUrl, via: address.via, expiresAt: claims.exp };
}
