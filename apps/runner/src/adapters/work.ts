/**
 * The runner's work over the shared pool: it asks the cell for work by long poll, claims the
 * starts it is offered (a session whose runner went away among them, which it takes over), keeps
 * each lease it holds (renewing it, stopping its session when told, handing a fresh git token to
 * its sandbox), says each session's updates, and lets the lease go once its session ended and its
 * record's copy is done. The decisions are `core/leases.ts`; the calls are `cellApi.ts`'s. The
 * design is "Cloud · Design: Shared runner pools",
 * https://linear.app/consola/document/cloud-design-shared-runner-pools-fb3d4614cc38, and the
 * protocol's "The pool's calls".
 *
 * - **A lease's book is the one truth.** Every call about a session carries the book's lease
 *   (`LeaseBook.leaseOf`), and any call the cell answers `lost` marks that lease lost (`lose`, by
 *   its number), so nothing more names the session. Its keeper then abandons it within `lookMs`:
 *   the sessions stop reading and copying it, let go of its command and leave its sandbox running
 *   (another runner holds it now), and its secrets are forgotten. A lost session is never stopped
 *   and never released.
 * - **A session said no end of is let go another way** (`SandboxSessions.endsUnsaid`): a takeover
 *   that could not run is released at once, so the cell ends it; one left as the runner stops is
 *   forgotten with no call, so its lease runs out and the cell offers it to another runner.
 * - **Secrets live from the claim to the release.** A claim's model key and git token, and every
 *   token a renewal brings, join `SessionSecrets` at once, and are forgotten only at the release
 *   or the abandon. A release waits for the session's last line to be read and its record ended
 *   (`SandboxSessions.settled`), and for its seal to be answered, so nothing read after it goes
 *   unscrubbed, even where the session's end is said while its command still runs.
 * - **The cell may be away.** A poll, an update and a release the cell did not answer are made
 *   again after a jittered wait doubling to 30 s. A claim is made again at the number it was
 *   offered (the cell answers the same lease), after a jittered wait doubling from 1 s to 5 s,
 *   for a lease term after its first try, so the cell's own wait for GitHub ends the session in
 *   its words (the claim then answers `ended`); it runs beside the poll and takes a slot. A
 *   renewal is made again a third of the way to the lease's expiry (a second at least), and past
 *   it after a jittered wait doubling from 1 s to 10 s, until the cell answers: only `lost` or the
 *   release ends a keeper, since after an outage the cell waits a lease term before it takes
 *   anything over. A renewal the cell answered is made again a third of the way to the expiry it
 *   answered, a second at least too: an expiry already past by the runner's clock (a clock ahead of
 *   the cell's) is logged once per lease, and never renewed in a tight loop.
 * - **Updates wait in a bounded line.** While the cell is away each session holds at most
 *   `UPDATES_HELD_MAX` updates that are not its end; past it the oldest title or report goes (the
 *   next one replaces it anyway), else the oldest of the rest, never an end, with one line per
 *   session per outage.
 * - **A refused call is never sent again** (`CellUnreachable.refused`: a 400 or a 413, answered
 *   the same however often it is sent). A refused update is dropped, and a refused end counts as
 *   taken, so the session is let go; a refused release abandons the session; a refused claim is
 *   given up. A renewal is the exception: it carries nothing but the lease, so it is made again.
 * - **An answer the protocol's reader refuses is never waited out** (`CellUnreachable.unreadable`:
 *   the cell answered, and would answer the same again). A start's claim is given up at once, and
 *   the cell told why (`giveUp`, `claim_unreadable`, naming the field the reader refused), so the
 *   session ends as a fault in Consola rather than a runner that went away; a cell too old to know
 *   the call (404, 405) is told nothing more, and the lease runs out there. A takeover's claim is
 *   never given up: its session runs already, so its lease is left to run out, and the cell's
 *   sweep or another runner acts on it. A renewal's has landed at the cell, and what the runner
 *   misses by it is its expiry and any fresh git token in it: a stop still comes by the long poll.
 *   So it is logged once per session (the field alone), the renewals go on, and the session fails
 *   in words (`RENEWAL_UNREADABLE`, once) only once the git token it holds is about to run out
 *   (`GIT_TOKEN_MARGIN_MS`) with no fresher one heard since a renewal could not be read.
 * - **No line holds a secret.** Every line names ids, numbers and fixed words; the cell's
 *   reasons are logged by `cellApi.ts`, through `safeReason`.
 */
import { LEASE_SECONDS } from '@consola/runner-protocol';
import type {
  GiveUpCall,
  Harness,
  LeaseCall,
  Renewal,
  RunnerWork,
  SessionClaim,
  SessionUpdate,
  Takeover,
  UpdateCall,
} from '@consola/runner-protocol';
import * as Clock from 'effect/Clock';
import * as Deferred from 'effect/Deferred';
import * as Duration from 'effect/Duration';
import * as Effect from 'effect/Effect';
import * as Fiber from 'effect/Fiber';
import * as Result from 'effect/Result';
import type * as Scope from 'effect/Scope';
import {
  CELL_RETRY_FIRST_MS,
  CELL_RETRY_MAX_MS,
  renewAfterMs,
  retryDelayMs,
} from '../core/leases.ts';
import type { Held, LeaseBook } from '../core/leases.ts';
import type { Log } from '../core/log.ts';
import type { CopyState } from '../core/recordCopies.ts';
import { endOf, sessionSecretValuesOf } from '../core/runnerDecisions.ts';
import type { SessionSecrets } from '../core/sessionSecrets.ts';
import type { CellApi, CellUnreachable } from './cellApi.ts';

export type { Held } from '../core/leases.ts';

/**
 * How a session's path ended when it said no end (`SandboxSessions.endsUnsaid`): `release`, a
 * takeover that could not run, whose lease is let go at once, so the cell ends the session
 * (`runner_lost`) and seals what it holds of its record; `leave`, a session left as the runner
 * stops (`leaveAll`), whose lease is forgotten without a word, so it runs out and the cell offers
 * the session to another runner.
 */
export type UnsaidEnd = 'release' | 'leave';

/**
 * The sessions as the work sees them (`sandboxSessions.ts` implements it): a claimed session to
 * start, one to take over from a runner that went away, one to stop, one lost to another runner, a
 * fresh git token for a sandbox, and the runner's own stop, which leaves them all.
 */
export type SandboxSessions = {
  start(claim: SessionClaim): Effect.Effect<void>;
  /**
   * Takes over a session whose runner went away: attaches to its sandbox (`takeover.sandboxId`) and
   * follows its host again from where the cell's copy of its record stands (`takeover.copy`).
   */
  takeOver(claim: SessionClaim & { readonly takeover: Takeover }): Effect.Effect<void>;
  stop(sessionId: string): Effect.Effect<void>;
  /**
   * Fails the session with `error`, as the runner's own failure: its end says `failed` with it, and
   * its sandbox is stopped. A session whose start has not begun starts nothing, and says it. A stop
   * already under way stays as it is.
   */
  fail(sessionId: string, error: string): Effect.Effect<void>;
  /**
   * Stops reading and copying the session, letting go of its command and leaving its sandbox
   * running: another runner may hold it now.
   */
  abandon(sessionId: string): Effect.Effect<void>;
  writeGitToken(sessionId: string, token: string): Effect.Effect<void>;
  /**
   * The runner is stopping: every session it holds is left for another runner to take over. Each
   * is read no more, its command let go of, its sandbox's lifetime renewed no more and its record's
   * copy dropped with no seal, but a seal on its way, which goes on; no end is said and no sandbox
   * stopped (`endsUnsaid`: `leave`). A sandbox still being made, whose id no runner has, is stopped
   * once made. Returns once every session's path here is over.
   */
  leaveAll: Effect.Effect<void>;
  /**
   * Whether the session's path is over: its command's last line read and its record ended, or it
   * never started, or it was let go. Its end can be said while its command still runs (a failed
   * clone), and what is read after must still be scrubbed of its secrets, so its lease is let go
   * (and its secrets forgotten) only once this holds.
   */
  settled(sessionId: string): boolean;
  /**
   * How the session's path ended, once it is over, when it said no end (`UnsaidEnd`); null for
   * every other session.
   */
  endsUnsaid(sessionId: string): UnsaidEnd | null;
  /**
   * The work holds a new claim of the session (lost or let go here before, and claimed again):
   * what its path before left (`endsUnsaid`, its path over) is forgotten before its keeper first
   * looks, so the new lease is never let go for the old path's end, and an ask that comes before
   * its start or takeover begins is kept for it.
   */
  claimed(sessionId: string): void;
};

/**
 * Where a session's record copy stands (`core/recordCopies.ts` answers it): sealed and
 * acknowledged, dropped (refused, given up or lost), still copying, or no copy at all.
 */
export type { CopyState };

/** What the work asks of the records' copies before it lets a lease go. */
export type CopiesDone = { done(sessionId: string): CopyState };

/** A copy the work need not wait for: the release seals what the cell holds of the rest. */
const COPY_OVER: ReadonlySet<CopyState> = new Set(['sealed', 'dropped', 'none']);

/** Says one update about a session (with the sandbox it runs in, once one is made). */
export type Say = (
  sessionId: string,
  update: SessionUpdate,
  sandboxId?: string,
) => Effect.Effect<void>;

/**
 * How a session fails whose git token is about to run out while a renewal the runner could not
 * read may have carried the fresh one: the cell, which handed it, brings no other until that one
 * nears its end, and git in the sandbox would be refused with no word of why.
 */
export const RENEWAL_UNREADABLE =
  "Consola's runner could not read the API's renewal of this session's lease, so it never received the session's fresh git token, and it stopped the session before the one it held ran out. The fault is Consola's, not the session's.";

/**
 * How long before the git token a session holds runs out the runner fails the session, once a
 * renewal it could not read may have carried a fresher one (`RENEWAL_UNREADABLE`). The runner
 * renews no token itself (the cell brings a fresh one by renewal once the held one has under a
 * quarter of an hour left), so this is the runner's own unit: a lease term, three renewals, so
 * the failure is said before git is refused, a renewal or two late included.
 */
export const GIT_TOKEN_MARGIN_MS = LEASE_SECONDS * 1000;

/** The longest wait before a claim the cell did not answer is made again. */
export const CLAIM_RETRY_MAX_MS = 5000;
/**
 * How long after its first try a claim the cell does not answer is made again: a lease term, past
 * the cell's own wait for GitHub (half a lease term), which then ends the session in its words.
 */
export const CLAIM_FOR_MS = LEASE_SECONDS * 1000;
/**
 * The least wait before a renewal the cell did not answer is made again, and the first wait past
 * the lease's expiry.
 */
export const RENEW_RETRY_MIN_MS = 1000;
/** The longest wait before a renewal past the lease's expiry is made again. */
export const RENEW_RETRY_MAX_MS = 10_000;
/** How often a keeper looks for a lost lease, or a session that may be let go. */
export const KEEPER_LOOK_MS = 500;
/**
 * The most updates of one session that are not its end the update sender holds while the cell is
 * away, beside the one on its way; past it the oldest go.
 */
export const UPDATES_HELD_MAX = 32;

/** The work's timing, which a test shortens. */
export type WorkTiming = {
  /** The first wait before a claim is made again: `CELL_RETRY_FIRST_MS`. */
  readonly claimRetryFirstMs: number;
  /** `CLAIM_RETRY_MAX_MS`. */
  readonly claimRetryMaxMs: number;
  /** `CLAIM_FOR_MS`. */
  readonly claimForMs: number;
  /** The first wait before a poll, an update or a release is made again: `CELL_RETRY_FIRST_MS`. */
  readonly retryFirstMs: number;
  /** The longest such wait: `CELL_RETRY_MAX_MS`. */
  readonly retryMaxMs: number;
  /** `RENEW_RETRY_MIN_MS`. */
  readonly renewRetryMinMs: number;
  /** `RENEW_RETRY_MAX_MS`. */
  readonly renewRetryMaxMs: number;
  /** `KEEPER_LOOK_MS`. */
  readonly lookMs: number;
  /** `GIT_TOKEN_MARGIN_MS`. */
  readonly gitTokenMarginMs: number;
};

const TIMING: WorkTiming = {
  claimRetryFirstMs: CELL_RETRY_FIRST_MS,
  claimRetryMaxMs: CLAIM_RETRY_MAX_MS,
  claimForMs: CLAIM_FOR_MS,
  retryFirstMs: CELL_RETRY_FIRST_MS,
  retryMaxMs: CELL_RETRY_MAX_MS,
  renewRetryMinMs: RENEW_RETRY_MIN_MS,
  renewRetryMaxMs: RENEW_RETRY_MAX_MS,
  lookMs: KEEPER_LOOK_MS,
  gitTokenMarginMs: GIT_TOKEN_MARGIN_MS,
};

export type UpdateSenderOptions = {
  readonly cell: CellApi;
  readonly book: LeaseBook;
  /** The runner's log: ids, numbers and fixed words, each session's id as `sessionId`. */
  readonly log: Log;
  readonly timing?: Partial<WorkTiming>;
  /** From 0 to 1, for the waits' jitter: `Math.random` unless a test fixes it. */
  readonly random?: () => number;
};

/**
 * An update waiting its turn, with the lease the book held as it was said: it goes out under that
 * lease alone, never under one the runner claimed since (the session lost, then taken back).
 */
type Said = { readonly update: SessionUpdate; readonly sandboxId?: string; readonly lease: number };

/** A session's updates not yet sent, in order, and whether this outage dropped some already. */
type Waiting = { readonly items: Said[]; overflowed: boolean };

/**
 * An update the next of its kind replaces at the cell, so the first to go when too many wait: a
 * title or an agent run's report, with no status, link or sandbox id beside it.
 */
const replaceable = (said: Said): boolean =>
  said.sandboxId === undefined &&
  said.update.status === undefined &&
  said.update.link === undefined &&
  said.update.hostUrl === undefined;

/**
 * The runner's one way to say a session's updates. Per session they go out one at a time, in the
 * order said, each made again after a jittered wait (doubling to 30 s) while the cell does not
 * answer, until it is taken, refused or `lost`. Each goes under the lease the book held as it was
 * said: one said with no lease held (`leaseOf` null: not claimed, released, or lost), or whose
 * lease the book no longer holds as it goes (lost, and the session claimed again since), is
 * dropped, with a line, and its wait ends as its lease goes; an answer that comes once the book no
 * longer holds the call's lease moves nothing. An end (`endOf`) marks the book `said` as it goes
 * out, then `applied`; a refused one counts as `applied`, so the session is let go (the cell ends
 * a session whose lease goes without its end). Any other refused update is dropped, with a line
 * naming the session alone. `lost` marks the lease lost (`LeaseBook.lose`, by its number), which
 * its keeper abandons.
 * At most `UPDATES_HELD_MAX` of a session's updates that are not its end wait their turn; past it
 * the oldest replaceable one goes (a title, a report), else the oldest that is not an end, with one
 * line per session until its line empties. An end is never dropped.
 * `say` returns once the update waits its turn, never waiting for the cell. Its senders run in
 * the scope it is made in.
 */
export const makeUpdateSender = (
  options: UpdateSenderOptions,
): Effect.Effect<Say, never, Scope.Scope> =>
  Effect.gen(function* () {
    const scope = yield* Effect.scope;
    const timing = { ...TIMING, ...options.timing };
    const random = options.random ?? Math.random;
    const { cell, book, log } = options;
    /** Each session's updates not yet sent, in order: there while its sender runs. */
    const waiting = new Map<string, Waiting>();

    /** Whether the book still holds the lease `lease` of the session, not lost. */
    const holds = (sessionId: string, lease: number): boolean =>
      book.leaseOf(sessionId)?.lease === lease;

    /** Completes once the book no longer holds the lease `lease` of the session. */
    const untilLeaseGone = (sessionId: string, lease: number): Effect.Effect<void> =>
      Effect.gen(function* () {
        while (holds(sessionId, lease)) yield* Effect.sleep(Duration.millis(timing.lookMs));
      });

    const sendOne = (sessionId: string, said: Said): Effect.Effect<void> =>
      Effect.gen(function* () {
        const isEnd = endOf(said.update) !== null;
        for (let failures = 1; ; failures += 1) {
          const lease = book.leaseOf(sessionId);
          if (lease === null) {
            return yield* log.warn(
              `dropped an update of session ${sessionId}: it holds no lease of it`,
              { sessionId },
            );
          }
          if (lease.lease !== said.lease) {
            return yield* log.warn(
              `dropped an update of session ${sessionId}: it was said under lease ${said.lease}, and it holds lease ${lease.lease}`,
              { sessionId },
            );
          }
          if (isEnd) book.endSaid(sessionId);
          const call: UpdateCall =
            said.sandboxId === undefined
              ? { ...lease, update: said.update }
              : { ...lease, sandboxId: said.sandboxId, update: said.update };
          const answer = yield* Effect.result(cell.update(sessionId, call));
          // An answer that comes once the book no longer holds the lease the update went under
          // (lost meanwhile, or the session lost and claimed again since) takes no end of the
          // lease held now.
          const stillHeld = holds(sessionId, said.lease);
          if (Result.isSuccess(answer)) {
            if (answer.success === 'lost') {
              book.lose(sessionId, lease.lease);
              return yield* log.warn(
                `the cell answered an update of session ${sessionId}: lease lost`,
                { sessionId },
              );
            }
            if (isEnd && stillHeld) book.endApplied(sessionId);
            return;
          }
          if (answer.failure.refused) {
            if (!isEnd) {
              return yield* log.warn(
                `the cell refused an update of session ${sessionId}: it is dropped`,
                { sessionId },
              );
            }
            if (!stillHeld) {
              return yield* log.warn(
                `the cell refused the end of session ${sessionId} said under lease ${said.lease}, which it holds no more: it is dropped`,
                { sessionId },
              );
            }
            book.endApplied(sessionId);
            return yield* log.warn(
              `the cell refused the end of session ${sessionId}: it is taken as said, and the session let go`,
              { sessionId },
            );
          }
          // Its wait ends as its lease goes, so a lease lost while it waits holds up nothing said
          // under the next.
          yield* Effect.raceFirst(
            Effect.sleep(
              Duration.millis(
                retryDelayMs(failures, random(), timing.retryFirstMs, timing.retryMaxMs),
              ),
            ),
            untilLeaseGone(sessionId, said.lease),
          );
        }
      });

    /** Sends `sessionId`'s updates until none waits, then lets the next `say` start another. */
    const drain = (sessionId: string): Effect.Effect<void> =>
      Effect.gen(function* () {
        for (;;) {
          const next = waiting.get(sessionId)?.items.shift();
          if (next === undefined) {
            waiting.delete(sessionId);
            return;
          }
          yield* sendOne(sessionId, next);
        }
      });

    /**
     * Holds `said` behind `queued`; past `UPDATES_HELD_MAX` updates that are not an end, drops
     * the oldest replaceable one, else the oldest that is not an end. Answers whether it dropped.
     */
    const hold = (queued: Waiting, said: Said): boolean => {
      queued.items.push(said);
      const notEnds = queued.items.filter((each) => endOf(each.update) === null);
      if (notEnds.length <= UPDATES_HELD_MAX) return false;
      const dropped = notEnds.find(replaceable) ?? notEnds[0];
      if (dropped === undefined) return false;
      queued.items.splice(queued.items.indexOf(dropped), 1);
      return true;
    };

    // The queue and its sender's fork are one step an interrupt cannot cut, so no queue is left
    // that no fiber sends.
    return (sessionId: string, update: SessionUpdate, sandboxId?: string) =>
      Effect.uninterruptible(
        Effect.suspend(() => {
          if (update.sessionId !== sessionId) {
            return log.warn(
              `dropped an update said for session ${sessionId} about another session`,
              { sessionId },
            );
          }
          const lease = book.leaseOf(sessionId)?.lease;
          if (lease === undefined) {
            return log.warn(`dropped an update of session ${sessionId}: it holds no lease of it`, {
              sessionId,
            });
          }
          const said: Said =
            sandboxId === undefined ? { update, lease } : { update, sandboxId, lease };
          const queued = waiting.get(sessionId);
          if (queued !== undefined) {
            if (!hold(queued, said) || queued.overflowed) return Effect.void;
            queued.overflowed = true;
            return log.warn(
              `session ${sessionId}'s updates wait on the cell: past ${UPDATES_HELD_MAX} held, the oldest are dropped`,
              { sessionId },
            );
          }
          waiting.set(sessionId, { items: [said], overflowed: false });
          return Effect.forkIn(drain(sessionId), scope).pipe(Effect.asVoid);
        }),
      );
  });

export type WorkOptions = {
  readonly cell: CellApi;
  readonly sessions: SandboxSessions;
  /** What the runner scrubs: each held session's key and tokens join it, and leave at the end. */
  readonly secrets: SessionSecrets;
  /** The leases the runner holds, shared with the update sender and the records' copies. */
  readonly book: LeaseBook;
  readonly copies: CopiesDone;
  /** The update sender (`makeUpdateSender`) over the same book. */
  readonly say: Say;
  /** The runner's id: the book's. */
  readonly runnerId: string;
  /** The most sessions the runner runs at once. */
  readonly slots: number;
  /** What the runner runs: it says so in every poll, and fails a claim for anything else. */
  readonly harnesses: readonly Harness[];
  /**
   * Whether it takes over sessions whose runner went away: it says so in every poll, and a claim
   * that carries a takeover is taken over (`SandboxSessions.takeOver`); with false, neither.
   */
  readonly takeovers: boolean;
  /** The runner's log: ids, numbers and fixed words, each session's id as `sessionId`. */
  readonly log: Log;
  readonly timing?: Partial<WorkTiming>;
  /** From 0 to 1, for the waits' jitter: `Math.random` unless a test fixes it. */
  readonly random?: () => number;
};

export type Work = {
  /** Polls for work and claims it, for the runner's life (until `stopTakingWork`). */
  readonly run: Effect.Effect<never>;
  leaseOf(sessionId: string): LeaseCall | null;
  held(): readonly Held[];
  /** No more polls or claims; held leases are still renewed, ended and let go. */
  readonly stopTakingWork: Effect.Effect<void>;
  /** Completes once no lease is held and no claim is under way. */
  readonly allReleased: Effect.Effect<void>;
};

/** The poll was cut short: the runner stopped taking work. */
const STOPPED = Symbol('stopped');
/** A keeper's call was cut short: the lease was lost meanwhile. */
const LOST = Symbol('lost');

/**
 * The runner's work: `run` polls and claims; each held lease has a keeper, forked in the scope it
 * is made in, so keepers renew, release and abandon after `stopTakingWork` too, until that scope
 * closes.
 */
export const makeWork = (options: WorkOptions): Effect.Effect<Work, never, Scope.Scope> =>
  Effect.gen(function* () {
    const { cell, sessions, secrets, book, copies, say, runnerId, harnesses, takeovers, log } =
      options;
    if (runnerId !== book.runnerId) {
      return yield* Effect.die(new Error("the work's runner id is not its book's"));
    }
    const scope = yield* Effect.scope;
    const timing = { ...TIMING, ...options.timing };
    const random = options.random ?? Math.random;
    const stopping = yield* Deferred.make<void>();
    /** The sessions whose claim is under way: a lease the cell may grant, and a slot it takes. */
    const claiming = new Set<string>();
    /** The sessions whose stop was asked of the sessions, so it is asked once. */
    const stopsAsked = new Set<string>();
    /** Each session's last token write: the next one waits for it, so tokens land in order. */
    const lastTokenWrite = new Map<string, Fiber.Fiber<void>>();
    /** The sessions whose lease was renewed to an expiry already past: said once each. */
    const pastExpirySaid = new Set<string>();
    /** When the git token each session holds runs out, in seconds: its claim's, then each fresh one's. */
    const tokenExpiry = new Map<string, number>();
    /**
     * The sessions a renewal of which could not be read since the last git token heard for them:
     * that renewal may have carried a fresh one, which the cell then brings no other of for a while.
     */
    const tokenUnheard = new Set<string>();
    /** The sessions whose unreadable renewal was logged: once each. */
    const unreadableSaid = new Set<string>();
    /** The sessions failed because their git token ran out unheard (`RENEWAL_UNREADABLE`): once each. */
    const failedUnheard = new Set<string>();

    const retryDelay = (failures: number) =>
      Duration.millis(retryDelayMs(failures, random(), timing.retryFirstMs, timing.retryMaxMs));

    const sleepUnlessStopping = (duration: Duration.Duration) =>
      Deferred.await(stopping).pipe(Effect.timeoutOrElse({ duration, orElse: () => Effect.void }));

    const askStop = (sessionId: string): Effect.Effect<void> =>
      Effect.suspend(() => {
        if (stopsAsked.has(sessionId)) return Effect.void;
        stopsAsked.add(sessionId);
        return Effect.forkIn(sessions.stop(sessionId), scope).pipe(Effect.asVoid);
      });

    /**
     * Writes a session's fresh token, heard under lease `lease`, once the one before it is
     * written: never two at once. One whose lease the book no longer holds by then (lost, and the
     * session claimed again since) is not written: the session's path now has a token of its own.
     */
    const writeToken = (sessionId: string, lease: number, token: string): Effect.Effect<void> =>
      Effect.uninterruptible(
        Effect.gen(function* () {
          const before = lastTokenWrite.get(sessionId);
          const write = (before === undefined ? Effect.void : Fiber.await(before)).pipe(
            Effect.andThen(
              Effect.suspend(() => {
                const now = book.leaseOf(sessionId)?.lease;
                if (now === lease) return sessions.writeGitToken(sessionId, token);
                return now === undefined
                  ? Effect.void
                  : log.warn(
                      `session ${sessionId}: a fresh git token heard under lease ${lease} is not written: it holds lease ${now}`,
                      { sessionId },
                    );
              }),
            ),
          );
          lastTokenWrite.set(sessionId, yield* Effect.forkIn(write, scope));
        }),
      );

    /** Forgets everything the runner held for a session, its lease last. */
    const forget = (sessionId: string) =>
      Effect.sync(() => {
        secrets.forget(sessionId);
        stopsAsked.delete(sessionId);
        lastTokenWrite.delete(sessionId);
        pastExpirySaid.delete(sessionId);
        tokenExpiry.delete(sessionId);
        tokenUnheard.delete(sessionId);
        unreadableSaid.delete(sessionId);
        failedUnheard.delete(sessionId);
        book.drop(sessionId);
      });

    /**
     * A session no longer this runner's (a lost lease, a refused release): it is no longer read,
     * and its sandbox is left as it is, to whichever runner holds it, or to the cell's sweep.
     */
    const abandon = (sessionId: string, why: string): Effect.Effect<void> =>
      Effect.gen(function* () {
        yield* log.warn(why, { sessionId });
        yield* sessions.abandon(sessionId);
        yield* forget(sessionId);
      });

    /**
     * A renewal the cell answered and the reader refused: it landed at the cell, and a stop still
     * comes by the long poll, so the renewals go on. Logged once per session, the field alone; and
     * a git token in it would be lost, the next one the cell brings only once that one nears its
     * end, so the session holds the token it has as unheard until a fresh one is read.
     */
    const renewalUnreadable = (
      sessionId: string,
      lease: number,
      field: string | undefined,
    ): Effect.Effect<void> =>
      Effect.suspend(() => {
        tokenUnheard.add(sessionId);
        if (unreadableSaid.has(sessionId)) return Effect.void;
        unreadableSaid.add(sessionId);
        const named = field === undefined ? '' : ` (\`${field}\`)`;
        return log.warn(
          `session ${sessionId}: the cell's renewal of lease ${lease} could not be read${named}: the renewals go on, and the session fails only if its git token is about to run out with no fresher one heard`,
          { sessionId },
        );
      });

    /**
     * Fails a session, once, whose git token is about to run out (`GIT_TOKEN_MARGIN_MS`) while a
     * renewal that could not be read may have carried its fresh one. Nothing for a session with
     * no token, none unheard, or whose end is said already.
     */
    const failIfTokenRunsOut = (
      sessionId: string,
      lease: number,
      nowMs: number,
    ): Effect.Effect<void> =>
      Effect.suspend(() => {
        const expiry = tokenExpiry.get(sessionId);
        if (expiry === undefined || !tokenUnheard.has(sessionId)) return Effect.void;
        if (failedUnheard.has(sessionId) || book.endStateOf(sessionId) !== 'none') {
          return Effect.void;
        }
        if (expiry * 1000 - nowMs > timing.gitTokenMarginMs) return Effect.void;
        failedUnheard.add(sessionId);
        return log
          .warn(
            `session ${sessionId}: its git token runs out, and a renewal of lease ${lease} that could not be read may have carried the fresh one: the session fails`,
            { sessionId },
          )
          .pipe(Effect.andThen(Effect.forkIn(sessions.fail(sessionId, RENEWAL_UNREADABLE), scope)));
      }).pipe(Effect.asVoid);

    const lostLine = (sessionId: string) =>
      `session ${sessionId}'s lease is lost: it is left to the runner that holds it`;

    /** Completes once the book holds the session lost, or not at all. */
    const untilLost = (sessionId: string): Effect.Effect<typeof LOST> =>
      Effect.gen(function* () {
        for (;;) {
          const state = book.endStateOf(sessionId);
          if (state === null || state === 'lost') return;
          yield* Effect.sleep(Duration.millis(timing.lookMs));
        }
      }).pipe(Effect.as(LOST));

    /**
     * One renewal; answers when the next is due, in the clock's milliseconds, and how many renewals
     * in a row have failed past the lease's expiry (`late`), which the wait past it doubles with.
     */
    const renew = (sessionId: string, late: number): Effect.Effect<{ at: number; late: number }> =>
      Effect.gen(function* () {
        const lease = book.leaseOf(sessionId);
        if (lease === null) return { at: 0, late };
        const answer = yield* Effect.raceFirst(
          Effect.result(cell.renew(sessionId, lease)),
          untilLost(sessionId),
        );
        const nowMs = yield* Clock.currentTimeMillis;
        // Lost while the cell answered (an update's `lost`, say): no stop, no token, no expiry.
        if (answer === LOST || book.leaseOf(sessionId) === null) return { at: nowMs, late };
        if (Result.isFailure(answer) && answer.failure.unreadable === true) {
          yield* renewalUnreadable(sessionId, lease.lease, answer.failure.field);
        }
        const next = yield* renewed(sessionId, lease, answer, nowMs, late);
        // After every answer, read or not: a token unheard may be about to run out.
        yield* failIfTokenRunsOut(sessionId, lease.lease, nowMs);
        return next;
      });

    /** What one renewal's answer comes to: when the next is due, and how late the renewals run. */
    const renewed = (
      sessionId: string,
      lease: LeaseCall,
      answer: Result.Result<Renewal | 'lost', CellUnreachable>,
      nowMs: number,
      late: number,
    ): Effect.Effect<{ at: number; late: number }> =>
      Effect.gen(function* () {
        if (Result.isFailure(answer)) {
          // Refused, not answered or unreadable alike: a renewal carries nothing but the lease. An
          // unreadable one landed at the cell, but its expiry was not heard, so it goes again as
          // after any failure.
          const expiry = book.expiryOf(sessionId) ?? 0;
          if (nowMs < expiry * 1000) {
            return {
              at: nowMs + Math.max(timing.renewRetryMinMs, renewAfterMs(expiry, nowMs)),
              late: 0,
            };
          }
          const wait = retryDelayMs(
            late + 1,
            random(),
            timing.renewRetryMinMs,
            timing.renewRetryMaxMs,
          );
          return { at: nowMs + wait, late: late + 1 };
        }
        const renewal = answer.success;
        if (renewal === 'lost') {
          book.lose(sessionId, lease.lease);
          return { at: nowMs, late: 0 };
        }
        book.renewed(sessionId, renewal.leaseExpiresAt);
        if (renewal.leaseExpiresAt * 1000 <= nowMs && !pastExpirySaid.has(sessionId)) {
          pastExpirySaid.add(sessionId);
          yield* log.warn(
            `session ${sessionId}'s lease ${lease.lease} was renewed to an expiry already past by this runner's clock: is its clock ahead of the cell's?`,
            { sessionId },
          );
        }
        if (renewal.gitToken !== undefined) {
          const token = renewal.gitToken.token;
          // Held before it is written, so a line that echoes it is scrubbed from the start.
          secrets.add(sessionId, [token]);
          tokenExpiry.set(sessionId, renewal.gitToken.expiresAt);
          tokenUnheard.delete(sessionId);
          yield* writeToken(sessionId, lease.lease, token);
        }
        if (renewal.stop) yield* askStop(sessionId);
        // A second at least, as after a failure: an expiry at or before this runner's clock (a
        // clock ahead of the cell's) would otherwise have it renewed again at once, for good.
        return {
          at: nowMs + Math.max(timing.renewRetryMinMs, renewAfterMs(renewal.leaseExpiresAt, nowMs)),
          late: 0,
        };
      });

    /**
     * Lets a session's lease go, until the cell takes it, refuses it or answers `lost`. A `lose`
     * heard meanwhile (by its call or its wait) abandons it within `lookMs`, as a renewal's does.
     * A release of a session whose end the cell has not taken (a takeover that could not run)
     * has the cell end it.
     */
    const release = (sessionId: string): Effect.Effect<void> =>
      Effect.gen(function* () {
        for (let failures = 1; ; failures += 1) {
          // Gone from the book (only `forget` drops it, a lost lease stays as `lost`): no call.
          if (book.endStateOf(sessionId) === null) return;
          const lease = book.leaseOf(sessionId);
          if (lease === null) return yield* abandon(sessionId, lostLine(sessionId));
          const answer = yield* Effect.raceFirst(
            Effect.result(cell.release(sessionId, lease)),
            untilLost(sessionId),
          );
          if (answer === LOST) continue;
          if (Result.isSuccess(answer)) {
            if (answer.success === 'lost') {
              book.lose(sessionId, lease.lease);
              return yield* abandon(sessionId, lostLine(sessionId));
            }
            yield* log.info(`released session ${sessionId} at lease ${lease.lease}`, { sessionId });
            return yield* forget(sessionId);
          }
          if (answer.failure.refused) {
            return yield* abandon(
              sessionId,
              `the cell refused the release of session ${sessionId}: it is dropped, its lease left to run out`,
            );
          }
          yield* untilLost(sessionId).pipe(
            Effect.timeoutOrElse({ duration: retryDelay(failures), orElse: () => Effect.void }),
          );
        }
      });

    /**
     * A held lease's keeper: renews it when due, abandons it once lost, and lets it go once its
     * end is taken, its session's path is over (`settled`) and its record's copy is over. A
     * session whose path ended saying no end (`endsUnsaid`) is let go at once (`release`: a
     * takeover that could not run) or forgotten with no call (`leave`: left as the runner stops,
     * so its lease runs out at the cell), once a seal its copy holds is answered. Once the runner
     * stops taking work, a session whose end is not said and whose path here is over is being
     * left: its lease is renewed no more, so the cell offers it the sooner. Nothing else ends it.
     */
    const keeper = (sessionId: string): Effect.Effect<void> =>
      Effect.gen(function* () {
        const startMs = yield* Clock.currentTimeMillis;
        let next = { at: startMs + renewAfterMs(book.expiryOf(sessionId) ?? 0, startMs), late: 0 };
        for (;;) {
          const state = book.endStateOf(sessionId);
          if (state === null) return;
          if (state === 'lost') return yield* abandon(sessionId, lostLine(sessionId));
          const unsaid = sessions.endsUnsaid(sessionId);
          // Its seal, should its copy hold one, goes on under the lease first.
          if (unsaid === 'leave' && COPY_OVER.has(copies.done(sessionId))) {
            yield* log.info(
              `session ${sessionId} is left for another runner to take over: its lease runs out at the cell`,
              { sessionId },
            );
            return yield* forget(sessionId);
          }
          if (
            (state === 'applied' || unsaid === 'release') &&
            sessions.settled(sessionId) &&
            COPY_OVER.has(copies.done(sessionId))
          ) {
            return yield* release(sessionId);
          }
          const nowMs = yield* Clock.currentTimeMillis;
          const beingLeft =
            state === 'none' && sessions.settled(sessionId) && (yield* Deferred.isDone(stopping));
          if (beingLeft || nowMs < next.at) {
            const waitMs = beingLeft ? timing.lookMs : Math.min(timing.lookMs, next.at - nowMs);
            yield* Effect.sleep(Duration.millis(waitMs));
            continue;
          }
          next = yield* renew(sessionId, next.late);
        }
      });

    /**
     * Tells the cell the runner gives up its claim of `work` (made at the number it was offered),
     * whose answer its reader refused, naming the field the reader named: the cell ends the session
     * `claim_unreadable`. Made again while the cell does not answer, for `claimForMs`; `lost` (the
     * lease is not this claim's now) or a refusal ends it, and past the window the lease is left
     * to run out at the cell. So is a cell older than the call (`unknown`: no route for it), told
     * once and never again: the lease runs out there, and its sweep ends the session `runner_lost`
     * as before the call was made.
     */
    const giveUpClaim = Effect.fn('giveUpClaim')(function* (
      work: Extract<RunnerWork, { kind: 'start' }>,
      field: string | undefined,
    ) {
      const { sessionId, lease } = work;
      const call: GiveUpCall = { runnerId, lease, reason: 'claim_unreadable' };
      if (field !== undefined) call.field = field;
      const firstMs = yield* Clock.currentTimeMillis;
      for (let failures = 1; ; failures += 1) {
        const answer = yield* Effect.result(cell.giveUp(sessionId, call));
        if (Result.isSuccess(answer)) {
          return yield* log.warn(
            answer.success === 'given-up'
              ? `gave up the claim of session ${sessionId} at lease ${lease}: its answer could not be read, and the cell ends the session`
              : answer.success === 'lost'
                ? `gave up the claim of session ${sessionId} at lease ${lease}: the cell holds it for this claim no more`
                : `gave up the claim of session ${sessionId} at lease ${lease}: the cell does not know the give-up (it is older than this runner), so its lease runs out at the cell`,
            { sessionId },
          );
        }
        if (answer.failure.refused) {
          return yield* log.warn(
            `the cell refused the give-up of session ${sessionId} at lease ${lease}: its lease runs out at the cell`,
            { sessionId },
          );
        }
        const leftMs = firstMs + timing.claimForMs - (yield* Clock.currentTimeMillis);
        if (leftMs <= 0) {
          return yield* log.warn(
            `could not tell the cell why the claim of session ${sessionId} at lease ${lease} was given up: its lease runs out at the cell`,
            { sessionId },
          );
        }
        const wait = retryDelayMs(
          failures,
          random(),
          timing.claimRetryFirstMs,
          timing.claimRetryMaxMs,
        );
        yield* Effect.sleep(Duration.millis(Math.min(wait, leftMs)));
      }
    });

    /**
     * Claims an offered start at its number, again while the cell does not answer, for
     * `claimForMs` after the first try; a refusal gives it up at once, and so does an answer the
     * reader refused, which the cell is then told of (`giveUpClaim`), but for a takeover's, whose
     * lease is left to run out.
     */
    const claimAt = Effect.fn('claimAt')(function* (work: Extract<RunnerWork, { kind: 'start' }>) {
      const call = { runnerId, lease: work.lease };
      const firstMs = yield* Clock.currentTimeMillis;
      for (let failures = 1; ; failures += 1) {
        const answer = yield* Effect.result(cell.claim(work.sessionId, call));
        if (Result.isSuccess(answer)) {
          const claimed = answer.success;
          return claimed === 'taken' || claimed === 'ended' ? null : claimed;
        }
        if (answer.failure.refused) {
          yield* log.warn(
            `the cell refused the claim of session ${work.sessionId} at lease ${work.lease}`,
            { sessionId: work.sessionId },
          );
          return null;
        }
        // The cell answered, and its answer would be refused however often it was asked again.
        if (answer.failure.unreadable === true) {
          // A takeover's session runs already, and `claim_unreadable` says nothing ran: its claim is
          // never given up, but left to run out at the cell, whose sweep offers the session again
          // or ends it as a runner that went away, as for any takeover not renewed.
          if (work.takeover) {
            yield* log.warn(
              `could not read the takeover claim of session ${work.sessionId} at lease ${work.lease}: it is not given up, and its lease runs out at the cell`,
              { sessionId: work.sessionId },
            );
            return null;
          }
          yield* giveUpClaim(work, answer.failure.field);
          return null;
        }
        const leftMs = firstMs + timing.claimForMs - (yield* Clock.currentTimeMillis);
        if (leftMs <= 0) {
          yield* log.warn(
            `gave up claiming session ${work.sessionId} at lease ${work.lease} after ${failures} tries`,
            { sessionId: work.sessionId },
          );
          return null;
        }
        const wait = retryDelayMs(
          failures,
          random(),
          timing.claimRetryFirstMs,
          timing.claimRetryMaxMs,
        );
        // The last try comes at the window's end, never past it.
        yield* Effect.sleep(Duration.millis(Math.min(wait, leftMs)));
      }
    });

    /**
     * A claim the cell granted: held, its secrets kept (a takeover's model key and git token as a
     * start's), its session started or taken over, its keeper forked.
     */
    const holdClaim = Effect.fn('holdClaim')(function* (sessionId: string, claim: SessionClaim) {
      const { takeover } = claim;
      if (takeover !== null && !takeovers) {
        // Neither started, renewed nor released: a release would end a session that runs on.
        return yield* log.warn(
          `session ${sessionId}'s claim at lease ${claim.lease} is a takeover, which this runner does not take: its lease is left to run out`,
          { sessionId },
        );
      }
      book.hold(sessionId, {
        lease: claim.lease,
        leaseExpiresAt: claim.leaseExpiresAt,
        repository: claim.start.repository !== undefined,
      });
      // Before its keeper first looks: what its path here before left is not this lease's.
      sessions.claimed(sessionId);
      secrets.add(sessionId, [
        claim.modelKey,
        ...(claim.gitToken === null ? [] : [claim.gitToken.token]),
        // Its agents' relay tokens, which its start holds of its own.
        ...sessionSecretValuesOf(claim.start),
      ]);
      if (claim.gitToken !== null) tokenExpiry.set(sessionId, claim.gitToken.expiresAt);
      const harness = claim.start.harness;
      if (harnesses.includes(harness)) {
        yield* Effect.forkIn(
          takeover === null ? sessions.start(claim) : sessions.takeOver({ ...claim, takeover }),
          scope,
        );
      } else {
        yield* log.warn(`session ${sessionId} runs on ${harness}, which this runner does not run`, {
          sessionId,
        });
        yield* say(sessionId, {
          type: 'session.update',
          sessionId,
          status: 'failed',
          error: `This runner does not run ${harness}.`,
        });
      }
      yield* Effect.forkIn(keeper(sessionId), scope);
    });

    const offered = Effect.fn('offered')(function* (work: Extract<RunnerWork, { kind: 'start' }>) {
      if (yield* Deferred.isDone(stopping)) return;
      const sessionId = work.sessionId;
      if (book.endStateOf(sessionId) !== null || claiming.has(sessionId)) {
        return yield* log.warn(`ignored a start of session ${sessionId}: it holds it already`, {
          sessionId,
        });
      }
      if (work.takeover && !takeovers) {
        return yield* log.warn(
          `ignored a takeover of session ${sessionId}: this runner takes none over`,
          { sessionId },
        );
      }
      // Lost here and offered again before its path here is over: the cell offers it again.
      if (!sessions.settled(sessionId)) {
        return yield* log.warn(
          `ignored a start of session ${sessionId}: its path here is not over`,
          { sessionId },
        );
      }
      // Beside the poll, which goes on (a pool whose runner stops asking reads as offline), and
      // taking a slot until it is held or given up.
      claiming.add(sessionId);
      const claimed = Effect.gen(function* () {
        const claim = yield* claimAt(work);
        if (claim !== null) yield* holdClaim(sessionId, claim);
      }).pipe(
        Effect.ensuring(
          Effect.sync(() => {
            claiming.delete(sessionId);
          }),
        ),
      );
      yield* Effect.forkIn(claimed, scope);
    });

    const stopOffered = Effect.fn('stopOffered')(function* (
      work: Extract<RunnerWork, { kind: 'stop' }>,
    ) {
      const held = book.leaseOf(work.sessionId);
      if (held === null) {
        return yield* log.warn(
          `ignored a stop of session ${work.sessionId}: it holds no lease of it`,
          { sessionId: work.sessionId },
        );
      }
      if (held.lease !== work.lease) {
        return yield* log.warn(
          `ignored a stop of session ${work.sessionId} at lease ${work.lease}: it holds lease ${held.lease}`,
          { sessionId: work.sessionId },
        );
      }
      yield* askStop(work.sessionId);
    });

    const run: Effect.Effect<never> = Effect.gen(function* () {
      let failures = 0;
      for (;;) {
        if (yield* Deferred.isDone(stopping)) return yield* Effect.never;
        const polled = yield* Effect.raceFirst(
          Effect.result(
            cell.work({
              runnerId,
              slots: Math.max(0, options.slots - book.busy() - claiming.size),
              harnesses: [...harnesses],
              takeovers,
            }),
          ),
          Deferred.await(stopping).pipe(Effect.as(STOPPED)),
        );
        if (polled === STOPPED) continue;
        if (Result.isFailure(polled)) {
          failures += 1;
          yield* sleepUnlessStopping(retryDelay(failures));
          continue;
        }
        failures = 0;
        const work = polled.success;
        if (work === null) continue;
        if (work.kind === 'start') yield* offered(work);
        else yield* stopOffered(work);
      }
    });

    return {
      run,
      leaseOf: (sessionId) => book.leaseOf(sessionId),
      held: () => book.held(),
      stopTakingWork: Deferred.succeed(stopping, undefined).pipe(Effect.asVoid),
      allReleased: Effect.gen(function* () {
        while (claiming.size > 0 || book.size() > 0) {
          yield* Effect.sleep(Duration.millis(timing.lookMs));
        }
      }),
    } satisfies Work;
  });
