import { RUNNERS_ONLINE_WITHIN_SECONDS } from '@consola/runner-protocol';
import type {
  AgentRun,
  BatchCall,
  GiveUpCall,
  LeaseCall,
  RecordAnswer,
  RunnerWork,
  SealCall,
  Takeover,
  UpdateCall,
  WorkQuery,
} from '@consola/runner-protocol';
import { CELL_FAILURE_CODES, isEnded, transition } from '../domain/cloudSession.js';
import type { CellFailureCode, CloudSession } from '../domain/cloudSession.js';
import { SHARED_POOL, sweepStep, unleasedEnd } from '../domain/runnerLease.js';
import type { RunnerLease, StartFacts, SweepStep } from '../domain/runnerLease.js';
import type { HeldCopy } from '../domain/sessionRecord.js';
import type { Sealed } from '../domain/slack.js';
import { applyRunnerUpdate, UPDATE_ATTEMPTS } from './cloudSessions.js';
import type { KeptGitToken, ModelKeyReader, PoolPorts, SessionRepositories } from './ports.js';
import { sealRunRelay } from './runRelay.js';
import { keepSandboxLink } from './sandboxLinks.js';
import { receiveRecordMessage, sealUnfinished } from './sessionRecords.js';

/*
 * The shared pool's use cases: a start put in line, a runner's long poll for work, and the calls
 * a runner makes about a session while it holds the session's lease (claim, renew, update, record,
 * release), with a person's stop, the facts a start is checked against, and the sweep that offers
 * a lease whose runner went away for takeover, or ends its session. Every call that changes a
 * session checks the lease first, by its number, so a runner cut off by a takeover changes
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
  // An agent run's relay tokens are kept sealed, apart from the run (`sealRunRelay`).
  const kept = sealRunRelay(ports.sessionSecrets, agentRun);
  await ports.leases.queue({
    workspaceId: session.workspaceId,
    sessionId: session.id,
    pool: SHARED_POOL,
    harness: session.harness,
    queuedAt: ports.clock.nowSeconds(),
    agentRun: kept.agentRun,
    relay: kept.relay,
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

/**
 * A lease a runner claimed, the session it runs, for a takeover what it takes over, the agent run
 * its start was queued with (null for a person's session) with its relay sealed apart (`relay`,
 * `sealRunRelay`), and the git token the lease keeps, sealed (null for none), which only a claim
 * reads.
 */
export type Claimed = {
  lease: RunnerLease;
  session: CloudSession;
  takeover: Takeover | null;
  agentRun: AgentRun | null;
  relay: Sealed | null;
  gitToken: KeptGitToken | null;
};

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
  const { lease, copy, agentRun, relay, gitToken } = result;
  if (!lease.takeover) {
    return {
      kind: 'claimed',
      claimed: { lease, session, takeover: null, agentRun, relay, gitToken },
    };
  }
  if (lease.sandboxId === null) {
    ports.log.warn(
      `The pool handed session ${session.id}'s takeover to no runner: its lease at ${lease.number} names no sandbox, so the sweep ends it.`,
      { sessionId: session.id },
    );
    return TAKEN;
  }
  const takeover = { sandboxId: lease.sandboxId, startedAt: session.createdAt, copy };
  return { kind: 'claimed', claimed: { lease, session, takeover, agentRun, relay, gitToken } };
}

/**
 * Renews the lease its holder holds at its number, for `settings.leaseSeconds` from now: the lease
 * as it now stands, and `stop` when its runner is to stop the session: a person asked to stop it
 * (`stopAsked`), or the session ended or is gone, read after the renewal, whatever ended it. So a
 * runner never keeps a sandbox for a session the app holds ended, though nothing asked its lease
 * to stop. `lost` when the runner does not hold it at that number (a takeover moved it on, or it
 * was let go).
 */
export async function renewHeldLease(
  ports: PoolPorts,
  sessionId: string,
  call: LeaseCall,
): Promise<{ kind: 'renewed'; lease: RunnerLease; stop: boolean } | { kind: 'lost' }> {
  const now = ports.clock.nowSeconds();
  const lease = await ports.leases.renew(
    sessionId,
    call.runnerId,
    call.lease,
    now,
    ports.settings.leaseSeconds,
  );
  if (lease === null) return LOST;
  if (lease.stopAsked) return { kind: 'renewed', lease, stop: true };
  const session = await ports.sessions.find(sessionId);
  return { kind: 'renewed', lease, stop: session === null || isEnded(session.status) };
}

/**
 * Applies what the runner holding a session's lease says of it, its `session.update`, for that
 * one session (`applyRunnerUpdate`, and `keepSandboxLink` for a link the update carries): first
 * the sandbox the session runs in, when the call names one, kept on the lease at its number
 * (`setSandbox`). `lost`, with nothing changed, when the runner does not hold the lease at that
 * number.
 *
 * Known and accepted: the lease is checked (`heldBy`) before the update applies, not in its
 * transaction, so an update that races a takeover by milliseconds can still land, an end
 * included. A session's status is a compare-and-set and an ended row takes no update, so it moves
 * the row at most as its old runner last saw it. A record's writes, which matter for the record,
 * are checked inside their own transaction (`ConversationRecordStore`, "under a lease").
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
 * A record's batch or seal from the runner holding the session's lease, kept
 * (`receiveRecordMessage`) under the lease's number, which each write checks again in its own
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
  const message = 'batch' in call ? call.batch : call.seal;
  const answer = await receiveRecordMessage(ports, { lease: call.lease }, message);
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
 * A runner gives up the claim it made at `call.lease`, which it could not read (`claim_unreadable`:
 * its reader refused the answer, and would refuse it every time). The claim was answered the lease
 * at the next number, so `lost` when that runner does not hold it there (another claim, a takeover,
 * or a give-up answered before), and nothing changes. A takeover's lease (`takeover`, which the
 * lease keeps once offered for takeover) is `refused`, and nothing changes either: its session ran
 * before the claim, and `claim_unreadable` says nothing ran, so it is left to run out, and the
 * sweep offers it again or ends it `runner_lost`, as any takeover its runner never renewed.
 * Otherwise, in this order: the session ends `failed` with the reason as its code, so the person
 * reads a fault in Consola rather than a runner that went away (a store that fails throws, and the
 * runner gives it up again); the lease is let go at that number; and a record the app holds
 * unsealed is sealed `unfinished` (a claim that was never read copied nothing, so there is none).
 * The field the runner's reader refused is logged: the protocol's reader took a field's path alone,
 * never what it held.
 */
export async function giveUpClaim(
  ports: PoolPorts,
  sessionId: string,
  call: GiveUpCall,
): Promise<'given-up' | 'lost' | 'refused'> {
  const claimed = call.lease + 1;
  const lease = await ports.leases.heldBy(sessionId, call.runnerId, claimed);
  if (lease === null) return 'lost';
  if (lease.takeover) {
    ports.log.warn(
      `The pool refused runner ${call.runnerId}'s give-up of session ${sessionId} at ${call.lease}: it is a takeover, whose session ran before the claim, so its lease runs out instead.`,
      { sessionId },
    );
    return 'refused';
  }
  const now = ports.clock.nowSeconds();
  const ending = await endFailed(ports, sessionId, CELL_FAILURE_CODES.claimUnreadable, now);
  const why = `${call.reason}${call.field === undefined ? '' : `, \`${call.field}\``}`;
  ports.log.error(
    ending?.endedHere === true
      ? `The pool ended session ${sessionId}: runner ${call.runnerId} could not read its claim at ${call.lease} (${why}).`
      : `Runner ${call.runnerId} gave up its claim of session ${sessionId} at ${call.lease} (${why}): the session had ended already.`,
    { sessionId },
  );
  if (!(await ports.leases.release(sessionId, call.runnerId, claimed))) return 'given-up';
  await sealLeftUnsealed(ports, sessionId, ending?.session.endedAt ?? null);
  ports.wake();
  return 'given-up';
}

/**
 * Ends a live session `failed`, `runner_lost`, at `now` (`endFailed`). Answers the session as it
 * now is (ended by this or by another change), or null when it could not be read or ended, which
 * is logged by its id.
 */
async function endAsLost(
  ports: PoolPorts,
  sessionId: string,
  now: number,
): Promise<CloudSession | null> {
  let failure: unknown;
  try {
    const ending = await endFailed(ports, sessionId, CELL_FAILURE_CODES.runnerLost, now);
    return ending === null ? null : ending.session;
  } catch (error) {
    failure = error;
  }
  ports.log.error(
    `The pool could not end session ${sessionId} once its runner let go of its lease: it is left to the sweep.`,
    { sessionId, err: failure },
  );
  return null;
}

/** A session `endFailed` left ended, and whether it was this that ended it. */
export type Ending = { session: CloudSession; endedHere: boolean };

/**
 * Ends a live session `failed` with the app's `code`, at `now`: a compare-and-set on its status as
 * every update is, read again when it moved, up to `UPDATE_ATTEMPTS` looks (a status moves at most
 * twice). Answers the session as it now is, ended, with `endedHere` when this ended it rather than
 * another change, or null when the app holds no such session. Throws when the store fails, or
 * when the session is still live after the last look.
 */
export async function endFailed(
  ports: Pick<PoolPorts, 'sessions'>,
  sessionId: string,
  code: CellFailureCode,
  now: number,
): Promise<Ending | null> {
  let session = await ports.sessions.find(sessionId);
  for (let look = 0; look < UPDATE_ATTEMPTS && session !== null; look += 1) {
    if (isEnded(session.status)) return { session, endedHere: false };
    const failed = transition(session, 'failed', now);
    const changes = {
      status: failed.status,
      endedAt: failed.endedAt,
      error: null,
      errorCode: code,
    };
    if (await ports.sessions.update(session.id, session.status, changes)) {
      return { session: { ...session, ...changes }, endedHere: true };
    }
    session = await ports.sessions.find(sessionId);
  }
  if (session === null) return null;
  if (isEnded(session.status)) return { session, endedHere: false };
  throw new Error(`Session ${sessionId} is still live after ${UPDATE_ATTEMPTS} looks.`);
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
  let failure: unknown;
  try {
    if ((await sealHeldUnsealed(ports, sessionId, sessionEndedAt)) !== 'moved') return;
  } catch (error) {
    failure = error;
  }
  ports.log.error(
    `The pool could not seal session ${sessionId}'s record once its runner let go of its lease: it is left to the sweep.`,
    { sessionId, err: failure },
  );
}

/**
 * Seals, `unfinished`, by Consola and under no lease (`sealUnfinished`, through `sealCopy` like
 * every seal), the record the app holds unsealed of a session no lease holds, with
 * `sessionEndedAt` (or now) as its end: `sealed`; `needs-none` when the app holds none, or holds
 * it sealed; `moved` when the copy moved meanwhile, and nothing changed. Throws when the store
 * fails.
 */
async function sealHeldUnsealed(
  ports: PoolPorts,
  sessionId: string,
  sessionEndedAt: number | null,
): Promise<'sealed' | 'needs-none' | 'moved'> {
  const held = await ports.records.copyOf(sessionId);
  if (held === null || held.copy.sealed) return 'needs-none';
  return (await sealUnfinished(ports, held, sessionEndedAt)) === null ? 'moved' : 'sealed';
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

/** What one sweep did: the takeover offers that landed, the sessions it ended, the records it sealed. */
export type SweepCounts = { offered: number; ended: number; sealed: number };

/** How long the pool remembers a runner after it last asked for work. */
export const RUNNER_FORGOTTEN_AFTER_SECONDS = 3600;

type Act = Exclude<SweepStep, { kind: 'none' }>;

/** The code a log line names for what the sweep did with a lease. */
const codeOf = (act: Act): string => (act.kind === 'end' ? act.code : act.kind);

/**
 * The shared pool's sweep at `now`, which the composition runs on a timer, through
 * `createPoolSweeper`. In this order, each item on its own: one that fails is logged by its ids
 * and its code, with what it threw as `err` and never what a record holds, and left to the next
 * sweep, and this one goes on to the next item.
 *
 * 1. Every lease of the shared pool, with its session (read in one `findMany`), by `sweepStep`.
 *    `offer-takeover` is `offerTakeover` at the number and the expiry read, counted only when it
 *    lands, and the polls this copy holds are woken once when any did. `end` (`runner_lost`,
 *    `start_waited_too_long`) and `release-ended` remove the lease first, by compare-and-set on
 *    the number and the expiry read; only when that lands does `end` end the session `failed`
 *    with its code, and either seal the record `unfinished` by Consola. So two sweeps that read one
 *    lease act on it once, and a read that another sweep or a claim acted on since, or that its
 *    holder renewed since (a renewal moves the expiry), changes nothing. What fails after the lease
 *    went is picked up by steps 2 and 3 of this same sweep, or a later one: a live session with no
 *    lease, an unsealed record with no lease. A `start_waited_too_long` whose end failed so is
 *    ended `runner_unreachable` there, as a `starting` session with no lease is.
 * 2. Every live session with no lease (`unleasedLive`), ended by `unleasedEnd`: `running` ends
 *    `failed`, `runner_lost`, at once, since a running session always had a lease (its runner let
 *    go of it, or the sweep removed it, but its end was not written); `starting` ends `failed`,
 *    `runner_unreachable`, once it was made `startWaitSeconds` ago (its start never put in line,
 *    or its lease gone without its end).
 * 3. Every unsealed record with no lease (`listUnleasedUnsealed`) of a session that ended, sealed
 *    `unfinished` by Consola with the session's end. A live session's is sealed with its end, once
 *    step 2 has ended it.
 * 4. The runners that did not ask for work within `RUNNER_FORGOTTEN_AFTER_SECONDS` are forgotten.
 *
 * Before `settings.sweepFrom` it acts on nothing and answers zeros: after the app was away
 * longer than a lease, every lease has run out, and its runners get one lease term to renew before
 * anything is taken over, ended, sealed or forgotten, so a session whose runner is alive is never
 * taken from it for the app's own absence. It still reads the three lists, and `readsFailed` says
 * whether any read failed (`createPoolSweeper` moves `sweepFrom` on when one did, and when every act
 * a sweep tried threw, `actsFailed`).
 */
export async function sweepPool(ports: PoolPorts, now: number): Promise<SweepCounts> {
  const {
    readsFailed: _readsFailed,
    actsFailed: _actsFailed,
    ...counts
  } = await sweepPoolReading(ports, now);
  return counts;
}

/**
 * What `sweepPoolReading` did; whether any read it made failed; and whether every act it tried on
 * an item (steps 1 to 3) threw, at least one tried. A compare-and-set that did not land is no
 * throw, and forgetting runners is no act on an item.
 */
export type SweepReport = SweepCounts & { readsFailed: boolean; actsFailed: boolean };

/** The acts on items a sweep tried, and how many of them threw. */
type Tries = { tried: number; threw: number };

/** `sweepPool`, with whether any of its reads failed, and whether every act it tried threw. */
export async function sweepPoolReading(ports: PoolPorts, now: number): Promise<SweepReport> {
  const counts: SweepCounts = { offered: 0, ended: 0, sealed: 0 };
  if (now < ports.settings.sweepFrom) {
    return { ...counts, readsFailed: !(await readsSucceed(ports)), actsFailed: false };
  }
  const tries: Tries = { tried: 0, threw: 0 };
  let readsFailed = !(await sweepLeases(ports, now, counts, tries));
  if (counts.offered > 0) ports.wake();
  readsFailed = !(await endUnleasedLive(ports, now, counts, tries)) || readsFailed;
  readsFailed = !(await sealUnleasedRecords(ports, now, counts, tries)) || readsFailed;
  try {
    await ports.leases.forgetRunners(now - RUNNER_FORGOTTEN_AFTER_SECONDS);
  } catch (error) {
    ports.log.error("The pool's sweep could not forget the runners not seen for an hour.", {
      err: error,
    });
  }
  const actsFailed = tries.tried > 0 && tries.threw === tries.tried;
  return { ...counts, readsFailed, actsFailed };
}

/** The sweep's three reads, with nothing acted on: do they all answer? */
async function readsSucceed(ports: PoolPorts): Promise<boolean> {
  try {
    const leases = await ports.leases.ofPool(SHARED_POOL);
    await ports.sessions.findMany(leases.map((lease) => lease.sessionId));
    await ports.leases.unleasedLive();
    await ports.records.listUnleasedUnsealed();
    return true;
  } catch (error) {
    ports.log.error("The pool's sweep could not read the pool while it waits: it tries again.", {
      err: error,
    });
    return false;
  }
}

/** What `createPoolSweeper` makes: a sweep at `now`, and the time before which it acts on nothing. */
export type PoolSweeper = {
  sweep(now: number): Promise<SweepCounts>;
  graceUntil(): number;
};

/**
 * The shared pool's sweep with its grace term. It starts with `settings.sweepFrom`, and moves it to
 * `now + settings.leaseSeconds` (never back) when a sweep's reads failed, when every act a sweep
 * tried threw (at least one tried: one failing item among others that land moves nothing, so one
 * bad row never halts the pool), or when more than a lease term passed since the last good sweep
 * ended: in each the app could not have served its runners' renewals, so they get a lease term to
 * renew before anything is taken over or ended. The gap is checked before the sweep acts, and is
 * counted from when the last good sweep ended (`ports.clock`, never before its `now`), so a sweep
 * slower than a lease term is no gap. Its state is in the closure, `now` is the caller's, and it
 * sets no timer: the composition calls `sweep` every few seconds.
 */
export function createPoolSweeper(ports: PoolPorts): PoolSweeper {
  let sweepFrom = ports.settings.sweepFrom;
  let lastGood: number | null = null;
  const leaseSeconds = ports.settings.leaseSeconds;
  return {
    graceUntil: () => sweepFrom,
    async sweep(now) {
      if (lastGood !== null && now - lastGood > leaseSeconds) {
        sweepFrom = Math.max(sweepFrom, now + leaseSeconds);
      }
      const { readsFailed, actsFailed, ...counts } = await sweepPoolReading(
        { ...ports, settings: { ...ports.settings, sweepFrom } },
        now,
      );
      if (readsFailed || actsFailed) sweepFrom = Math.max(sweepFrom, now + leaseSeconds);
      else lastGood = Math.max(now, ports.clock.nowSeconds());
      return counts;
    },
  };
}

const byId = (sessions: readonly CloudSession[]): ReadonlyMap<string, CloudSession> =>
  new Map(sessions.map((session) => [session.id, session]));

/** Step 1 of `sweepPool`: what `sweepStep` says of each lease of the shared pool. */
async function sweepLeases(
  ports: PoolPorts,
  now: number,
  counts: SweepCounts,
  tries: Tries,
): Promise<boolean> {
  let leases: RunnerLease[];
  let sessions: ReadonlyMap<string, CloudSession>;
  try {
    leases = await ports.leases.ofPool(SHARED_POOL);
    sessions = byId(await ports.sessions.findMany(leases.map((lease) => lease.sessionId)));
  } catch (error) {
    ports.log.error("The pool's sweep could not read the shared pool's leases: it tries again.", {
      err: error,
    });
    return false;
  }
  for (const lease of leases) {
    // A lease goes with its session (its key cascades): one whose session is gone went with it.
    const session = sessions.get(lease.sessionId);
    if (session === undefined) continue;
    const step = sweepStep(lease, session, now, ports.settings);
    if (step.kind === 'none') continue;
    tries.tried += 1;
    try {
      await act(ports, lease, session, step, now, counts);
    } catch (error) {
      tries.threw += 1;
      ports.log.error(
        `The pool's sweep failed on session ${lease.sessionId}'s lease at ${lease.number} (${codeOf(step)}): a later step or sweep picks it up.`,
        { err: error },
      );
    }
  }
  return true;
}

/** Does what `sweepStep` said of `lease`, as read, and counts what landed. */
async function act(
  ports: PoolPorts,
  lease: RunnerLease,
  session: CloudSession,
  step: Act,
  now: number,
  counts: SweepCounts,
): Promise<void> {
  // Each acts on the lease as read, its number and its expiry: one another sweep acted on, a claim
  // moved on or its holder renewed since is left alone, and so is its session.
  if (step.kind === 'offer-takeover') {
    if (await ports.leases.offerTakeover(lease.sessionId, lease.number, lease.expiresAt)) {
      counts.offered += 1;
    }
    return;
  }
  // The lease goes first.
  if (!(await ports.leases.remove(lease.sessionId, lease.number, lease.expiresAt))) return;
  let endedAt = session.endedAt;
  if (step.kind === 'end') {
    const ending = await endFailed(ports, lease.sessionId, step.code, now);
    if (ending === null) return;
    if (ending.endedHere) counts.ended += 1;
    endedAt = ending.session.endedAt;
  }
  if ((await sealHeldUnsealed(ports, lease.sessionId, endedAt ?? now)) === 'sealed') {
    counts.sealed += 1;
  }
}

/** Step 2 of `sweepPool`: every live session with no lease, ended by `unleasedEnd`. */
async function endUnleasedLive(
  ports: PoolPorts,
  now: number,
  counts: SweepCounts,
  tries: Tries,
): Promise<boolean> {
  let live: CloudSession[];
  try {
    live = await ports.leases.unleasedLive();
  } catch (error) {
    ports.log.error(
      "The pool's sweep could not read the live sessions with no lease: it tries again.",
      { err: error },
    );
    return false;
  }
  for (const session of live) {
    const code = unleasedEnd(session, now, ports.settings);
    if (code === null) continue;
    tries.tried += 1;
    try {
      const ending = await endFailed(ports, session.id, code, now);
      if (ending?.endedHere) counts.ended += 1;
    } catch (error) {
      tries.threw += 1;
      ports.log.error(
        `The pool's sweep could not end session ${session.id}, which no lease holds (${code}): the next sweep tries again.`,
        { err: error },
      );
    }
  }
  return true;
}

/** Step 3 of `sweepPool`: every unsealed record with no lease, of a session that ended. */
async function sealUnleasedRecords(
  ports: PoolPorts,
  now: number,
  counts: SweepCounts,
  tries: Tries,
): Promise<boolean> {
  let unsealed: HeldCopy[];
  let sessions: ReadonlyMap<string, CloudSession>;
  try {
    unsealed = await ports.records.listUnleasedUnsealed();
    sessions = byId(await ports.sessions.findMany(unsealed.map((held) => held.sessionId)));
  } catch (error) {
    ports.log.error(
      "The pool's sweep could not read the unsealed records with no lease: it tries again.",
      { err: error },
    );
    return false;
  }
  for (const held of unsealed) {
    // A record goes with its session; a live one's waits for step 2 to end it, and its end.
    const session = sessions.get(held.sessionId);
    if (session === undefined || !isEnded(session.status)) continue;
    tries.tried += 1;
    try {
      if ((await sealUnfinished(ports, held, session.endedAt ?? now)) !== null) counts.sealed += 1;
    } catch (error) {
      tries.threw += 1;
      ports.log.error(
        `The pool's sweep could not seal session ${held.sessionId}'s record, which no lease holds (unfinished): the next sweep tries again.`,
        { err: error },
      );
    }
  }
  return true;
}
