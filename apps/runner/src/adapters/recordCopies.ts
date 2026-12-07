/**
 * The runner's copies of its sessions' records (`core/recordCopies.ts` decides; this acts): the
 * record lines each session's sandbox prints reach its own copy (`take`, from
 * `sandboxSessions.ts`, keyed by the sandbox's session), a line it could not read ends what the
 * copy takes and seals it at once (`broken`), its end seals it (`end`), a session taken over from
 * another runner goes on from where the cell holds its copy (`resume`), and a session let go to
 * another runner drops it without a word to the cell (`drop`). Each copy's messages go to the cell over the pool's
 * calls (`CellApi.batch` and `seal`, "Cloud · Design: Shared runner pools",
 * https://linear.app/consola/document/cloud-design-shared-runner-pools-fb3d4614cc38) by a sender
 * of its own: one message at a time, in order, each call carrying the session's lease
 * (`LeaseBook.leaseOf`), the cell's answer saying what goes next. The work holds a session's
 * lease in the book from its claim on, before the session starts, so a session with none was
 * released or lost: its copy is dropped (a line taken for it, or its sender finding none), never
 * left waiting. A call answered `lost` marks the lease lost (`LeaseBook.lose`), whose keeper then
 * lets the session go.
 * `done` says where a copy stands, which the work reads before it lets a lease go. `run`, forked
 * for the runner's life, builds the batches whose first line waited.
 *
 * Every move of the copies is one synchronous step, so two fibers (a session's lines, the tick, a
 * copy's sender) never interleave a copy's messages out of order, and a copy has one sender at
 * most: it starts when the copy has a message to send and ends once it has none.
 */
import { readRunnerMessage } from '@consola/runner-protocol';
import type { RecordBatch, RecordCopyPoint, RecordSeal } from '@consola/runner-protocol';
import * as Clock from 'effect/Clock';
import * as DateTime from 'effect/DateTime';
import * as Duration from 'effect/Duration';
import * as Effect from 'effect/Effect';
import * as Result from 'effect/Result';
import type * as Scope from 'effect/Scope';
import type { LeaseBook } from '../core/leases.ts';
import type { Log } from '../core/log.ts';
import { RecordCopies } from '../core/recordCopies.ts';
import type { CopyState, RecordCopyLimits, RecordLine, RecordStep } from '../core/recordCopies.ts';
import type { SecretSource } from '../core/sessionSecrets.ts';
import type { CellApi } from './cellApi.ts';

/** How often time is looked at: a batch whose first line waited is built. */
export const RECORD_TICK = Duration.millis(250);

export type RecordCopierOptions = {
  /** The cell's record calls (`makeCellApi`). */
  readonly cell: Pick<CellApi, 'batch' | 'seal'>;
  /**
   * The leases the runner holds, shared with the work: each call carries one, `lost` marks it,
   * and a session with none has its copy dropped.
   */
  readonly leases: Pick<LeaseBook, 'leaseOf' | 'lose'>;
  /**
   * What the runner scrubs (`SessionSecrets`), followed as it changes: taken out of what a record
   * line carries before it is held, a session's key and tokens included.
   */
  readonly secrets: SecretSource;
  /**
   * The runner's log: ids, numbers and reasons, never what a record holds. What the copies' rules
   * say (a copy dropped, a line left out) is a warning, each naming its session in its words.
   */
  readonly log: Log;
  /** The protocol's bounds and the runner's timing, unless a test shortens them. */
  readonly limits?: Partial<RecordCopyLimits>;
  /** `RECORD_TICK` unless a test shortens it. */
  readonly tick?: Duration.Input;
};

export type RecordCopier = {
  /**
   * One record line `sessionId`'s own sandbox printed. With no lease held for the session, its
   * copy is dropped instead, and the line not taken (`RecordCopies.unleased`).
   */
  readonly take: (sessionId: string, line: RecordLine) => Effect.Effect<void>;
  /**
   * `sessionId`'s sandbox printed a record line the runner could not read (`reason`, which the
   * runner makes safe before it logs it): its copy takes nothing more, and is sealed
   * `copy-fell-behind` now, its end the break's (`RecordCopies.broken`).
   */
  readonly broken: (sessionId: string, reason: string) => Effect.Effect<void>;
  /**
   * `sessionId` is taken over from another runner: its copy goes on from `point`, where the cell's
   * copy stands (`RecordCopies.resume`).
   */
  readonly resume: (sessionId: string, point: RecordCopyPoint) => Effect.Effect<void>;
  /** `sessionId`'s session ended, now: its record is sealed. */
  readonly end: (sessionId: string) => Effect.Effect<void>;
  /**
   * `sessionId`'s session was let go (its lease is another runner's, or left for one): its copy is
   * dropped, with no seal and no word to the cell, and nothing more of it is sent, logged with
   * `why` when it held one (`RecordCopies.abandon`).
   */
  readonly drop: (sessionId: string, why?: string) => Effect.Effect<void>;
  /**
   * `sessionId`'s session is left as the runner stops: a copy that holds its seal goes on until
   * the cell acknowledges it; any other is dropped as `drop` drops it, logged with `why`
   * (`RecordCopies.leave`).
   */
  readonly leave: (sessionId: string, why: string) => Effect.Effect<void>;
  /** Where `sessionId`'s copy stands: the work lets its lease go once it is not `copying`. */
  readonly done: (sessionId: string) => CopyState;
  /** Every `tick`, for as long as it runs: fork it for the runner's life. */
  readonly run: Effect.Effect<never>;
  /** What the runner holds of every copy, in bytes, for tests. */
  readonly heldBytes: () => number;
};

/** One sender of a copy: compared by identity, so an ended one never lets go of the next. */
type Sender = { readonly sessionId: string };

/** A copy's message as the cell's calls carry it, read from its JSON; null for one that is not. */
const messageOf = (text: string): RecordBatch | RecordSeal | null => {
  try {
    const read = readRunnerMessage(JSON.parse(text));
    if (!read.ok) return null;
    return read.value.type === 'record.batch' || read.value.type === 'record.seal'
      ? read.value
      : null;
  } catch {
    return null;
  }
};

/**
 * The copies, their senders running in the scope the copier is made in, so closing it ends them.
 */
export const makeRecordCopier = (
  options: RecordCopierOptions,
): Effect.Effect<RecordCopier, never, Scope.Scope> =>
  Effect.gen(function* () {
    const scope = yield* Effect.scope;
    const { cell, leases, log } = options;
    const copies = new RecordCopies({ limits: options.limits ?? {}, secrets: options.secrets });
    const tick = options.tick ?? RECORD_TICK;
    /** The sender each copy has while it has a message to send, by session. */
    const senders = new Map<string, Sender>();

    const logAll = (lines: readonly string[]): Effect.Effect<void> =>
      Effect.forEach(lines, (line) => log.warn(line), { discard: true });

    /** How a copy's step ends: its lines logged, then its wait before the next send, if any. */
    const after = (step: RecordStep): Effect.Effect<void> =>
      logAll(step.log).pipe(
        Effect.andThen(
          step.retryInMs === undefined
            ? Effect.void
            : Effect.sleep(Duration.millis(step.retryInMs)),
        ),
      );

    /**
     * Sends `sessionId`'s copy, one message at a time, until it has none to send: each with the
     * session's lease, the copy dropped once there is none; the cell's answer, or the call's
     * failure, moves the copy, and says how long to wait before the next.
     */
    const sender = (me: Sender): Effect.Effect<void> =>
      Effect.gen(function* () {
        const { sessionId } = me;
        for (;;) {
          // One synchronous look: a copy with nothing to send lets this sender go in the same
          // move, so the next line that gives it one starts another.
          if (!copies.hasToSend(sessionId)) {
            if (senders.get(sessionId) === me) senders.delete(sessionId);
            return;
          }
          const lease = leases.leaseOf(sessionId);
          if (lease === null) {
            yield* after(copies.unleased(sessionId));
            continue;
          }
          // Never null after `hasToSend`, and never unreadable, since every message is read back
          // before it is held: a copy that came to either would be dropped rather than sent wrong.
          const next = copies.next(sessionId);
          const message = next === null ? null : messageOf(next.text);
          if (message === null) {
            yield* after(copies.refused(sessionId));
            continue;
          }
          const answer = yield* Effect.result(
            message.type === 'record.batch'
              ? cell.batch(sessionId, { ...lease, batch: message })
              : cell.seal(sessionId, { ...lease, seal: message }),
          );
          // Answered once the book no longer holds the lease the call carried: the answer is that
          // lease's, and moves nothing. With no lease now the copy is dropped next (`unleased`);
          // with another (the session lost, then claimed again since, as a takeover) this sender
          // goes on with the copy the session has now.
          const now = leases.leaseOf(sessionId);
          if (now?.lease !== lease.lease) {
            if (now !== null) {
              yield* log.warn(
                `session ${sessionId}: an answer about its record's copy under lease ${lease.lease} came once it held lease ${now.lease}; it moves nothing`,
                { sessionId },
              );
            }
            continue;
          }
          if (Result.isSuccess(answer)) {
            if (answer.success === 'lost') leases.lose(sessionId, lease.lease);
            yield* after(copies.answered(sessionId, answer.success));
          } else if (answer.failure.refused) {
            yield* after(copies.refused(sessionId));
          } else {
            yield* after(copies.failed(sessionId));
          }
        }
      }).pipe(
        Effect.ensuring(
          Effect.sync(() => {
            if (senders.get(me.sessionId) === me) senders.delete(me.sessionId);
          }),
        ),
      );

    /**
     * Starts a sender for each of `sessionIds` whose copy has a message to send and has none. The
     * check and the fork are one step an interrupt cannot cut, so no copy is left waiting with no
     * sender.
     */
    const startSenders = (sessionIds: readonly string[]): Effect.Effect<void> =>
      Effect.uninterruptible(
        Effect.suspend(() => {
          const starting: Sender[] = [];
          for (const sessionId of sessionIds) {
            if (senders.has(sessionId) || !copies.hasToSend(sessionId)) continue;
            const me: Sender = { sessionId };
            senders.set(sessionId, me);
            starting.push(me);
          }
          return Effect.forEach(starting, (me) => Effect.forkIn(sender(me), scope), {
            discard: true,
          });
        }),
      );

    /**
     * The copies moved once, at the clock's now: its lines logged, and a sender started for each
     * session `sending` names that now has a message to send.
     */
    const step = (
      move: (nowMs: number) => RecordStep,
      sending: () => readonly string[],
    ): Effect.Effect<void> =>
      Effect.flatMap(Clock.currentTimeMillis, (nowMs) => {
        const { log: lines } = move(nowMs);
        return startSenders(sending()).pipe(Effect.andThen(logAll(lines)));
      });

    const copier: RecordCopier = {
      take: (sessionId, line) =>
        step(
          (nowMs) =>
            leases.leaseOf(sessionId) === null
              ? copies.unleased(sessionId, line)
              : copies.take(sessionId, line, nowMs),
          () => [sessionId],
        ),
      broken: (sessionId, reason) =>
        step(
          (nowMs) =>
            copies.broken(sessionId, reason, DateTime.formatIso(DateTime.makeUnsafe(nowMs)), nowMs),
          () => [sessionId],
        ),
      resume: (sessionId, point) => Effect.sync(() => copies.resume(sessionId, point)),
      leave: (sessionId, why) =>
        step(
          () => copies.leave(sessionId, why),
          () => [],
        ),
      end: (sessionId) =>
        step(
          (nowMs) => copies.end(sessionId, DateTime.formatIso(DateTime.makeUnsafe(nowMs)), nowMs),
          () => [sessionId],
        ),
      drop: (sessionId, why) =>
        step(
          () => copies.abandon(sessionId, why),
          () => [],
        ),
      done: (sessionId) => copies.done(sessionId),
      run: Effect.forever(
        Effect.sleep(tick).pipe(
          Effect.andThen(
            step(
              (nowMs) => copies.tick(nowMs),
              () => copies.sessionsToSend(),
            ),
          ),
        ),
      ),
      heldBytes: () => copies.heldBytes,
    };
    return copier;
  });
