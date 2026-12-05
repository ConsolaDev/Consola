import { RUNNERS_ONLINE_WITHIN_SECONDS } from '@consola/runner-protocol';
import type {
  AgentRun,
  BatchCall,
  LeaseCall,
  RecordAnswer,
  RunnerWork,
  SealCall,
  Takeover,
  UpdateCall,
  WorkQuery,
} from '@consola/runner-protocol';
import { CELL_FAILURE_CODES, isEnded, transition } from '../domain/cloudSession.js';
import type { CloudSession } from '../domain/cloudSession.js';
import { SHARED_POOL } from '../domain/runnerLease.js';
import type { RunnerLease, StartFacts } from '../domain/runnerLease.js';
import { applyRunnerUpdate, UPDATE_ATTEMPTS } from './cloudSessions.js';
import type { ModelKeyReader, PoolPorts, SessionRepositories } from './ports.js';
import { keepSandboxLink } from './sandboxLinks.js';
import { receiveRecordMessage, sealUnfinished } from './sessionRecords.js';

/*
 * The shared pool's use cases: a start put in line, a runner's long poll for work, and the calls
 * a runner makes about a session while it holds the session's lease (claim, renew, update, record,
 * release), with a person's stop and the facts a start is checked against. Every call that changes
 * a session checks the lease first, by its number, so a runner cut off by a takeover changes
 * nothing. Times are whole seconds since the epoch. The design is "Cloud · Design: Shared runner
 * pools", https://linear.app/consola/document/cloud-design-shared-runner-pools-fb3d4614cc38.
 */

/**
 * Puts a session's start in the shared pool's line, as its runner will start it (`agentRun` for an
 * agent run), and wakes the polls this copy holds, so a runner waiting for work hears it at once.
 */
export async function queueStart(
  ports: PoolPorts,
  session: CloudSession,
  agentRun: AgentRun | null,
): Promise<void> {
  await ports.leases.queue({
    workspaceId: session.workspaceId,
    sessionId: session.id,
    pool: SHARED_POOL,
    harness: session.harness,
    queuedAt: ports.clock.nowSeconds(),
    agentRun,
  });
  ports.wake();
}

/**
 * A runner's look for work: notes that it asked (what it runs, its room, whether it takes
 * takeovers), so the pool reads online, then its next work (`RunnerLeaseStore.nextWork`): a stop
 * it was not told yet, a takeover, or the oldest start it can run. Null when there is none.
 */
export async function lookForWork(ports: PoolPorts, query: WorkQuery): Promise<RunnerWork | null> {
  const now = ports.clock.nowSeconds();
  await ports.leases.noteRunner({
    runnerId: query.runnerId,
    pool: SHARED_POOL,
    harnesses: query.harnesses,
    slots: query.slots,
    takeovers: query.takeovers,
    at: now,
  });
  return ports.leases.nextWork(query, SHARED_POOL, now, ports.settings);
}

/** A lease a runner claimed, the session it runs, and for a takeover what it takes over. */
export type Claimed = { lease: RunnerLease; session: CloudSession; takeover: Takeover | null };

export type ClaimAnswer =
  | { kind: 'claimed'; claimed: Claimed }
  | { kind: 'taken' }
  | { kind: 'ended' };

const TAKEN = { kind: 'taken' } as const;
const ENDED = { kind: 'ended' } as const;
const LOST = { kind: 'lost' } as const;

/**
 * A runner's claim of the lease it was offered, at the number it was offered (`call.lease`).
 *
 * - A session the app does not hold, or that ended (a person's stop raced the offer), is `ended`.
 *   For an ended one, its lease is asked to stop (`askStop`), whatever number the call names: a
 *   start still waiting in line has its lease removed, so nothing ever claims it, and a held lease,
 *   or one offered for takeover, is only marked, so its holder hears `stop` and the sweep seals and
 *   removes a takeover nobody holds. Then this runner's own claim at the next number goes, made
 *   before and whose answer was lost, which it never acted on (`release`, matched on the runner).
 *   A lease another runner holds is never removed.
 * - Otherwise the claim is the store's compare-and-set (`RunnerLeaseStore.claim`), the workspace's
 *   cap held at it: `taken` when another runner was first, the number moved or the workspace has
 *   no free slot; `ended` when the lease is gone. A claim made again by the runner that made it
 *   (its answer lost on the wire) is answered the same lease.
 * - A takeover is handed the sandbox the session runs in, when the session started and where the
 *   app's copy of its record stands. One with no sandbox is never handed over (the sweep ends such
 *   a lease rather than offer it): it is logged by ids and answered `taken`, and its claim runs out
 *   and the sweep ends it `runner_lost`.
 */
export async function claimLease(
  ports: PoolPorts,
  sessionId: string,
  call: LeaseCall,
): Promise<ClaimAnswer> {
  const session = await ports.sessions.find(sessionId);
  if (session === null) return ENDED;
  if (isEnded(session.status)) {
    await ports.leases.askStop(sessionId);
    await ports.leases.release(sessionId, call.runnerId, call.lease + 1);
    return ENDED;
  }
  const now = ports.clock.nowSeconds();
  const result = await ports.leases.claim(
    sessionId,
    call.runnerId,
    call.lease,
    now,
    ports.settings,
  );
  if (result.kind === 'gone') return ENDED;
  if (result.kind === 'taken') return TAKEN;
  const { lease, copy } = result;
  if (!lease.takeover) return { kind: 'claimed', claimed: { lease, session, takeover: null } };
  if (lease.sandboxId === null) {
    ports.report(
      `The pool handed session ${session.id}'s takeover to no runner: its lease at ${lease.number} names no sandbox, so the sweep ends it.`,
    );
    return TAKEN;
  }
  const takeover = { sandboxId: lease.sandboxId, startedAt: session.createdAt, copy };
  return { kind: 'claimed', claimed: { lease, session, takeover } };
}

/**
 * Renews the lease its holder holds at its number, for `settings.leaseSeconds` from now: the lease
 * as it now stands, `stopAsked` saying whether a person asked to stop it. `lost` when the runner
 * does not hold it at that number (a takeover moved it on, or it was let go).
 */
export async function renewHeldLease(
  ports: PoolPorts,
  sessionId: string,
  call: LeaseCall,
): Promise<{ kind: 'renewed'; lease: RunnerLease } | { kind: 'lost' }> {
  const now = ports.clock.nowSeconds();
  const lease = await ports.leases.renew(
    sessionId,
    call.runnerId,
    call.lease,
    now,
    ports.settings.leaseSeconds,
  );
  return lease === null ? LOST : { kind: 'renewed', lease };
}

/**
 * Applies what the runner holding a session's lease says of it, as the socket applies a
 * `session.update`, for that one session (`applyRunnerUpdate`, and `keepSandboxLink` for a link
 * the update carries): first the sandbox the session runs in, when the call names one, kept on the
 * lease at its number (`setSandbox`). `lost`, with nothing changed, when the runner does not hold
 * the lease at that number.
 *
 * Known and accepted: the lease is checked (`heldBy`) before the update applies, not in its
 * transaction, so an update that races a takeover by milliseconds can still land. A session's
 * status is a compare-and-set and an ended row takes no update, so such an update moves nothing
 * the new runner would not say again. A record's writes, which matter for the record, are checked
 * inside their own transaction (`ConversationRecordStore`, "under a lease").
 */
export async function applyLeasedUpdate(
  ports: PoolPorts,
  sessionId: string,
  call: UpdateCall,
): Promise<'applied' | 'lost'> {
  if ((await ports.leases.heldBy(sessionId, call.runnerId, call.lease)) === null) return 'lost';
  if (
    call.sandboxId !== undefined &&
    !(await ports.leases.setSandbox(sessionId, call.lease, call.sandboxId))
  ) {
    return 'lost';
  }
  // The call's path names the session, and the update may speak of that one alone.
  const holds = (session: CloudSession) => session.id === sessionId;
  await applyRunnerUpdate(ports, holds, call.update);
  if (call.update.link !== undefined) {
    await keepSandboxLink(ports, holds, call.update.sessionId, call.update.link);
  }
  return 'applied';
}

/**
 * A record's batch or seal from the runner holding the session's lease, kept as the socket keeps
 * one (`receiveRecordMessage`), under the lease's number, which each write checks again in its own
 * transaction. `lost` when the runner does not hold the lease at that number, checked first so a
 * runner cut off by a takeover never has the app put a record together for a seal it resends;
 * null when nothing is answered (the copy moved, and the runner sends it again).
 */
export async function receiveLeasedRecord(
  ports: PoolPorts,
  sessionId: string,
  call: BatchCall | SealCall,
): Promise<RecordAnswer | 'lost' | null> {
  if ((await ports.leases.heldBy(sessionId, call.runnerId, call.lease)) === null) return 'lost';
  const writer = { holds: (session: CloudSession) => session.id === sessionId, lease: call.lease };
  const message = 'batch' in call ? call.batch : call.seal;
  const answer = await receiveRecordMessage(ports, writer, message);
  return answer === 'lease-lost' ? 'lost' : answer;
}

/**
 * The runner holding a session's lease lets it go. `lost` when it does not hold it at that number,
 * and nothing changes. Then, each on its own, since the lease is gone and no runner will end or
 * seal the session: a session still live ends `failed`, `runner_lost` (its runner gave it up
 * without saying how it ended), and a record the app holds unsealed is sealed `unfinished`. Either
 * one that fails is logged by ids and left to the pool's sweep; the answer is still `released`.
 */
export async function releaseLease(
  ports: PoolPorts,
  sessionId: string,
  call: LeaseCall,
): Promise<'released' | 'lost'> {
  if (!(await ports.leases.release(sessionId, call.runnerId, call.lease))) return 'lost';
  const now = ports.clock.nowSeconds();
  const session = await endAsLost(ports, sessionId, now);
  await sealLeftUnsealed(ports, sessionId, session?.endedAt ?? null);
  return 'released';
}

/**
 * Ends a live session `failed`, `runner_lost`, at `now`, a compare-and-set on its status as every
 * update is, read again when it moved, up to `UPDATE_ATTEMPTS` looks. Answers the session as it now
 * is (ended by this or by another change), or null when it could not be read or ended, which is
 * logged by its id.
 */
async function endAsLost(
  ports: PoolPorts,
  sessionId: string,
  now: number,
): Promise<CloudSession | null> {
  try {
    let session = await ports.sessions.find(sessionId);
    for (let look = 0; look < UPDATE_ATTEMPTS && session !== null; look += 1) {
      if (isEnded(session.status)) return session;
      const failed = transition(session, 'failed', now);
      const changes = {
        status: failed.status,
        endedAt: failed.endedAt,
        error: null,
        errorCode: CELL_FAILURE_CODES.runnerLost,
      };
      if (await ports.sessions.update(session.id, session.status, changes)) {
        return { ...session, ...changes };
      }
      session = await ports.sessions.find(sessionId);
    }
    if (session === null || isEnded(session.status)) return session;
  } catch {
    // Logged below, by its id alone.
  }
  ports.report(
    `The pool could not end session ${sessionId} once its runner let go of its lease: it is left to the sweep.`,
  );
  return null;
}

/**
 * Seals, `unfinished`, the record the app holds unsealed of a session whose lease is gone, with
 * the session's end (or now). A record the app holds none of, or holds sealed, is left as it is.
 * One that cannot be sealed now (the copy moved, or the store failed) is logged by its id and left
 * to the pool's sweep, which seals every unsealed record with no lease.
 */
async function sealLeftUnsealed(
  ports: PoolPorts,
  sessionId: string,
  sessionEndedAt: number | null,
): Promise<void> {
  try {
    const held = await ports.records.copyOf(sessionId);
    if (held === null || held.copy.sealed) return;
    if ((await sealUnfinished(ports, held, sessionEndedAt)) !== null) return;
  } catch {
    // Logged below, by its id alone.
  }
  ports.report(
    `The pool could not seal session ${sessionId}'s record once its runner let go of its lease: it is left to the sweep.`,
  );
}

/**
 * Asks the session's runner to stop it, after a person's stop ended its row: a start still waiting
 * in line has its lease removed, so nothing ever claims it; a held lease, or one offered for
 * takeover, is marked, so its holder hears `stop` on its next look for work or its next renewal,
 * and a takeover of it is offered no more. Then wakes the polls this copy holds.
 */
export async function askToStop(ports: PoolPorts, session: CloudSession): Promise<void> {
  await ports.leases.askStop(session.id);
  ports.wake();
}

/**
 * What a start in the shared pool is checked against (`startRefusal`): whether a runner of the
 * pool asked for work within `RUNNERS_ONLINE_WITHIN_SECONDS`, the harnesses those runners run, each
 * once, the harnesses the workspace has a model key for, and the repositories its GitHub
 * installations cover (`unavailable` when GitHub does not answer).
 */
export async function poolStartFacts(
  ports: PoolPorts & { modelKeys: ModelKeyReader; repositories: SessionRepositories },
  workspaceId: string,
): Promise<StartFacts> {
  const since = ports.clock.nowSeconds() - RUNNERS_ONLINE_WITHIN_SECONDS;
  const [online, harnessesWithKeys, covered] = await Promise.all([
    ports.leases.onlineRunners(SHARED_POOL, since),
    ports.modelKeys.harnessesWithKeys(workspaceId),
    ports.repositories.covered(workspaceId),
  ]);
  return {
    runners: online.length > 0 ? 'online' : 'offline',
    harnessesRun: [...new Set(online.flatMap((runner) => runner.harnesses))],
    harnessesWithKeys,
    repositories: covered.kind === 'ok' ? covered.repositories : 'unavailable',
  };
}
