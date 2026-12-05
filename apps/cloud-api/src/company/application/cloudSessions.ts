import { PASS_MAX_LIFETIME_SECONDS, passClaims } from '@consola/runner-protocol';
import type { SessionUpdate } from '@consola/runner-protocol';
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
import type { HostVia } from '../domain/sessionGateway.js';
import { sealHostHeaders } from './hostHeaders.js';
import type {
  CloudSessionChanges,
  CloudSessionPorts,
  Offer,
  RunnerUpdatePorts,
  SessionGateway,
  SessionStartRequest,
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

/** What the connected runner offers the caller's workspace. */
export type OptionsAnswer =
  | { kind: 'ok'; repositories: Offer['repositories']; harnesses: Offer['harnesses'] }
  | { kind: 'no_runner' };

export function sessionOptions(ports: CloudSessionPorts, caller: Caller): OptionsAnswer {
  const offer = ports.runners.connected(caller.workspaceId);
  if (!offer) return { kind: 'no_runner' };
  return { kind: 'ok', repositories: offer.repositories, harnesses: offer.harnesses };
}

export type StartAnswer =
  | { kind: 'ok'; session: CloudSession }
  | { kind: 'no_runner' | 'repository_not_offered' | 'harness_not_offered' };

/**
 * Starts a session for the caller. Nothing is recorded or sent unless a runner is connected and
 * offers both the repository and the harness. The row is recorded `starting` before the runner is
 * told, so its first update finds it. When the runner cannot be told, the row ends `failed` with
 * the app's own code, and what the transport said is never kept (`handToRunner`).
 */
export async function startSession(
  ports: CloudSessionPorts,
  caller: Caller,
  request: StartRequest,
): Promise<StartAnswer> {
  const offer = ports.runners.connected(caller.workspaceId);
  if (!offer) return { kind: 'no_runner' };
  if (!offer.repositories.includes(request.repository)) return { kind: 'repository_not_offered' };
  if (!offer.harnesses.includes(request.harness)) return { kind: 'harness_not_offered' };

  const session: CloudSession = {
    id: ports.ids.newId(),
    workspaceId: caller.workspaceId,
    personId: caller.personId,
    repository: request.repository,
    harness: request.harness,
    status: 'starting',
    title: null,
    hostUrl: null,
    error: null,
    errorCode: null,
    runnerId: offer.runnerId,
    createdAt: ports.clock.nowSeconds(),
    endedAt: null,
    origin: null,
    agentRun: null,
  };
  await ports.sessions.insert(session);
  const handed = await handToRunner(ports, session, offer.runnerId, {});
  return { kind: 'ok', session: shownSession(handed, ports.gateway) };
}

/**
 * Hands a `starting` row's start to `runnerId`, `extra` beside the session's own fields. When the
 * runner cannot be told, the row ends `failed` with the app's own code, and what the transport
 * said is never kept. Answers the row as it is now.
 */
export async function handToRunner(
  ports: Pick<CloudSessionPorts, 'sessions' | 'runners' | 'clock'>,
  session: CloudSession,
  runnerId: string,
  extra: Pick<SessionStartRequest, 'agentRun'>,
): Promise<CloudSession> {
  try {
    await ports.runners.startSession(runnerId, {
      sessionId: session.id,
      workspaceId: session.workspaceId,
      repository: session.repository,
      harness: session.harness,
      ...extra,
    });
  } catch {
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
): Promise<CloudSession[]> {
  const sessions = await ports.sessions.listOwn(caller.workspaceId, caller.personId);
  return sessions.map((session) => shownSession(session, ports.gateway));
}

export type SessionAnswer = { kind: 'ok'; session: CloudSession } | { kind: 'not_found' };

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
  return session
    ? { kind: 'ok', session: shownSession(session, ports.gateway) }
    : { kind: 'not_found' };
}

/**
 * Ends a session the caller sees (their own, or an agent run of the workspace) at once, whether
 * or not its runner is connected: the row becomes `stopped`, and the runner is told only if it is
 * the session's own runner and connected. A runner that is away, or that cannot be told, still
 * holds the sandbox, but the row is ended, so when its `hello` lists the session the app answers
 * with a stop (`runnerConnected`). A stop of an ended session changes and sends nothing.
 */
export async function stopSession(
  ports: CloudSessionPorts,
  caller: Caller,
  sessionId: string,
): Promise<SessionAnswer> {
  const session = await ports.sessions.findSeen(caller.workspaceId, caller.personId, sessionId);
  if (!session) return { kind: 'not_found' };
  if (isEnded(session.status)) return { kind: 'ok', session: shownSession(session, ports.gateway) };

  const now = ports.clock.nowSeconds();
  const won = await ports.sessions.update(session.id, session.status, {
    status: 'stopped',
    endedAt: now,
  });
  const current = shownSession((await ports.sessions.find(session.id)) ?? session, ports.gateway);
  // Another change ended it first (a runner's failure): that end stands, and nobody is told.
  if (!won) return { kind: 'ok', session: current };

  await tellRunnerToStop(ports, session);
  return { kind: 'ok', session: current };
}

/**
 * Tells a session's runner to stop it, once its row has ended: only when it is the session's own
 * runner and connected. A runner that cannot be told still holds the sandbox, but the row is
 * ended, so its `hello` will have it stop what it still holds.
 */
async function tellRunnerToStop(
  ports: Pick<CloudSessionPorts, 'runners'>,
  session: CloudSession,
): Promise<void> {
  const { runnerId } = session;
  if (runnerId === null || ports.runners.connected(session.workspaceId)?.runnerId !== runnerId) {
    return;
  }
  try {
    await ports.runners.stopSession(runnerId, session.id);
  } catch {
    // The row is ended; `hello` will have the runner stop what it still holds.
  }
}

/**
 * A row's status moves at most twice (`starting` to `running`, then to an end), and an ended row
 * is left alone. So an update that loses its compare-and-set to another change finds, by its
 * third look, either a row it can change or one that has ended.
 */
export const UPDATE_ATTEMPTS = 3;

/**
 * Ends every session of someone who is no longer in a workspace (removed, or left), there: each
 * one that has not ended becomes `stopped`, and its runner is told as a person's stop tells it
 * (`stopSession`), a runner that cannot be told changing nothing. A session whose status moves
 * as it is stopped is read again and stopped, up to `UPDATE_ATTEMPTS` looks, so none they started
 * runs on; one that ended meanwhile keeps its end. Their sessions with factories, started from the
 * web app, are theirs and end too (`listOwned`); the workspace's agent runs no person owns are
 * left alone.
 */
export async function endSessionsOfFormerMember(
  ports: Pick<CloudSessionPorts, 'sessions' | 'runners' | 'clock'>,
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
        await tellRunnerToStop(ports, session);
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
