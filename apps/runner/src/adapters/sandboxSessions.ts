/**
 * The runner's sessions: each session the work claims from the shared pool (`work.ts`) becomes a
 * sandbox, made through `@consola/sandbox`'s interface from the `consola-session` template, whose
 * start script clones the repository and runs the session's host, `consola-host session`
 * (`AGENTS.md`). The claim brings what the sandbox is given: the workspace's model key, in its
 * variables, and the session's git token, written to its file before the start script runs (a
 * takeover's over the file the runner before wrote, before its follow starts) and again whenever
 * the work hands a fresh one in (`writeGitToken`). The sandbox's id is said right after it is
 * made, so a runner that takes the session over can find it. What the session's host prints on
 * stdout becomes the session's updates (`runnerDecisions.ts`), said through the work's
 * update sender, but its record's lines, which go to that session's own copy (`recordCopies.ts`),
 * sealed once the command's lines are all read; how its command ends becomes the session's end,
 * said once. Every sandbox is stopped: on the cell's stop, after the host's `exit` line and a
 * grace, at the lifetime cap (a stop's length before it), when the command ends, and as soon as
 * the session's end is said while its command runs on (a failed clone). And its provider stops it
 * should the runner not: each sandbox is leased for `SANDBOX_LEASE_SECONDS` and renewed while the
 * runner holds it, never past the cap.
 *
 * A session taken over from a runner that went away (`takeOver`, "Cloud · Design: Shared runner
 * pools", https://linear.app/consola/document/cloud-design-shared-runner-pools-fb3d4614cc38,
 * "Leases and takeover") takes the same path, its sandbox and command had another way: its sandbox
 * attached by the id the claim carries and its lifetime renewed at once, its record's copy resumed
 * from where the cell holds it, and the template's follow script run in it, which prints the
 * host's lines again from that point; its end is the follow's. One that cannot run (its sandbox
 * not reached, its follow not started or ended before `ready`) says no end and is let go at once
 * (`endsUnsaid`: `release`), so the cell ends it.
 *
 * Three ways leave a sandbox running: a session let go (`abandon`: its lease is another
 * runner's), every session as the runner stops (`leaveAll`: each is left for another runner to
 * take over, `endsUnsaid`: `leave`), and a takeover that could not run. Each is read no more, its
 * command let go of and never killed, its record's copy dropped (but a seal on its way as the
 * runner stops, which goes on under the lease), and its sandbox renewed by no one here. A session
 * is `settled` once its path here is over (its command's last line read, its record ended) or it
 * was let go: the work lets its lease go, and forgets its secrets, only then, since its end can be
 * said while its command still runs.
 */
import {
  EMPTY_RECORD_COPY_POINT,
  isHostHeaders,
  isHostUrl,
  readSessionLine,
  SESSION_TEMPLATE,
} from '@consola/runner-protocol';
import type {
  Harness,
  RecordCopyPoint,
  SandboxLinkReport,
  SessionClaim,
  SessionStart,
  SessionUpdate,
  Takeover,
} from '@consola/runner-protocol';
import type { Command, RunningCommand, Sandbox, Sandboxes } from '@consola/sandbox';
import type * as Cause from 'effect/Cause';
import * as Clock from 'effect/Clock';
import * as Deferred from 'effect/Deferred';
import * as Duration from 'effect/Duration';
import * as Effect from 'effect/Effect';
import * as Fiber from 'effect/Fiber';
import * as Queue from 'effect/Queue';
import * as Schema from 'effect/Schema';
import * as Semaphore from 'effect/Semaphore';
import * as Stream from 'effect/Stream';
import {
  agentRunFilesFor,
  endOf,
  FOLLOW_FROM_VARIABLE,
  GIT_TOKEN_MOVE_ARGV,
  GIT_TOKEN_NEXT_FILE,
  harnessRefusal,
  HostLineBuffer,
  lifetimeStopAfterMs,
  MAX_LINE_BYTES,
  RECORD_LINE_START,
  SANDBOX_LEASE_RENEW_SECONDS,
  SANDBOX_LEASE_SECONDS,
  SESSION_FINISH_ARGV,
  SESSION_FOLLOW_ARGV,
  SESSION_START_ARGV,
  StderrTail,
  STOPPED_BEFORE_READY,
  sandboxEnvFor,
  sandboxLifetimeSeconds,
  sandboxLinkRefusal,
  scrubUpdate,
  updateForExit,
  updateForLine,
} from '../core/runnerDecisions.ts';
import type { LeaseBook } from '../core/leases.ts';
import type { Log } from '../core/log.ts';
import { isRecordLine, recordLineProblem } from '../core/recordCopies.ts';
import type { SessionSecrets } from '../core/sessionSecrets.ts';
import type { RecordCopier } from './recordCopies.ts';
import type { SandboxSessions, Say, UnsaidEnd } from './work.ts';

/**
 * How long after the host's `exit` line the runner stops the sandbox itself, should the host not
 * have ended: longer than the 15 seconds the host takes at most to stop (`@consola/host`'s
 * `runHostProcess`).
 */
export const EXIT_LINE_GRACE = Duration.seconds(30);

/** How long the runner waits for a command to end once it has stopped its sandbox. */
const STOPPED_COMMAND_WAIT = Duration.seconds(10);

/**
 * How long the runner waits, once it has asked a ready session's host to finish
 * (`SESSION_FINISH_ARGV`), for the host's `record-done` or its command's end before it stops the
 * sandbox: the host's own forced exit (its 15 s shutdown grace), so a `record-done` the host
 * prints at all comes in time, a slow reader's too (its catch-up and its last writes, about
 * 12 s). A provider's stop may end the host at once (E2B destroys the sandbox), and a host that
 * never printed `record-done` leaves its record sealed `unfinished`.
 */
export const HOST_FINISH_GRACE = Duration.seconds(15);

/**
 * How long a provider's call that makes or reaches a sandbox may take (`create`, `start`,
 * `exposePort`, a token's or an agent run's files; E2B's are network calls) before the session is
 * failed. A provider's call cannot be cancelled: a sandbox made after its create timed out is
 * stopped as it arrives.
 */
export const SANDBOX_CALL_TIMEOUT = Duration.seconds(60);

/**
 * How long a sandbox's `stop` may take before the runner goes on without it, so that a provider
 * that hangs never keeps a session's end from being said. The runner's stop for the lifetime cap
 * begins this long, and `HOST_FINISH_GRACE` more, before it (45 s), so the host's finish and the
 * stop come before the provider's own and are over by the cap (`lifetimeStopAfterMs`).
 */
export const SANDBOX_STOP_TIMEOUT = Duration.seconds(30);

/**
 * How long, from the moment the runner began to leave its sessions (`leaveAll`), letting go of
 * their commands may take, however late each begins: well inside the runner's 15 s shutdown grace
 * (`runRunnerProcess`), so the leases of the sessions that had ended can still be let go before
 * the runner stops waiting for them (13 s, `SHUTDOWN_RELEASE_BY` in `bin.ts`).
 */
export const LEAVE_TIMEOUT = Duration.seconds(5);

/**
 * How often the runner looks whether the cell took the end said of a session whose command ended
 * with no proof its host did (a takeover's follow, a handle that failed: `untilEndTaken`).
 */
const END_TAKEN_LOOK = Duration.millis(100);

/** How many times a sandbox's stop is asked, a failed one again after a doubling backoff. */
export const STOP_ATTEMPTS = 3;
const STOP_RETRY_BACKOFF = Duration.millis(500);

/**
 * How many sessions the runner remembers having ended here (and how each that said no end ended),
 * and how many asks it keeps for a session whose start has not begun (a stop, an abandon, a fresh
 * token), each the oldest let go past it: the work forks a session's start, so its other asks can
 * come first, and an ask about a session whose path is over must not wait for a start that never
 * comes.
 */
const REMEMBERED_SESSIONS_MAX = 4096;

export type SandboxSessionsOptions = {
  readonly sandboxes: Sandboxes;
  /** The template a session's sandbox is made from: `SESSION_TEMPLATE` unless named. */
  readonly template?: string;
  /**
   * The harnesses the runner runs: a claim for another is failed with no sandbox (the work fails
   * one before it starts anything, so this is a second wall).
   */
  readonly harnesses: readonly Harness[];
  /**
   * What the runner scrubs, the one set the work keeps: it adds a claim's model key and git token
   * before the session's start, and a fresh token before its write, and forgets them at the
   * release. Every update, log line and stderr tail is scrubbed of it.
   */
  readonly secrets: SessionSecrets;
  /** The host's idle minutes (`CONSOLA_SESSION_IDLE_MINUTES`). */
  readonly idleMinutes: number;
  /**
   * The longest a session's sandbox runs. Its provider stops it then; the runner stops it first,
   * whatever it is doing, a stop's length and a finish's grace before (`lifetimeStopAfterMs`).
   */
  readonly maxLifetime: Duration.Input;
  /** `EXIT_LINE_GRACE` unless a test shortens it. */
  readonly exitLineGrace?: Duration.Input;
  /**
   * `SANDBOX_STOP_TIMEOUT` unless a test shortens it; with the finish's grace, the lead of the
   * lifetime stop too.
   */
  readonly stopTimeout?: Duration.Input;
  /** `HOST_FINISH_GRACE` unless a test shortens it; part of the lifetime stop's lead too. */
  readonly hostFinishGrace?: Duration.Input;
  /** `LEAVE_TIMEOUT` unless a test shortens it. */
  readonly leaveTimeout?: Duration.Input;
  /** `SANDBOX_CALL_TIMEOUT` unless a test shortens it. */
  readonly callTimeout?: Duration.Input;
  /** `SANDBOX_LEASE_RENEW_SECONDS` unless a test shortens it. */
  readonly leaseRenewEvery?: Duration.Input;
  /**
   * The work's update sender (`makeUpdateSender`), which sends each session's updates in order,
   * an end until the cell takes it. Each is scrubbed of the secrets first.
   */
  readonly say: Say;
  /**
   * Where a session's record lines go, to its own copy (`recordCopies.ts`); a record line it could
   * not read, which ends what the copy takes and seals it; its end, once every line is read, which
   * seals it; where a taken-over session's copy goes on from; and its drop, when the session is
   * let go, or left, which keeps a seal on its way.
   */
  readonly records: Pick<RecordCopier, 'take' | 'broken' | 'end' | 'resume' | 'drop' | 'leave'>;
  /**
   * Where each session's end stands with the cell (the work's `LeaseBook`): the sandbox of a
   * session whose command ended with no proof its host did (a takeover's follow that ended, a
   * command whose handle failed once its sandbox's id was said) is stopped only once the cell took
   * its end.
   */
  readonly leases: Pick<LeaseBook, 'endStateOf'>;
  /**
   * The runner's log, scrubbed of `secrets` as each line is written: ids as fields, a failure's
   * cause as `err`, and never the environment.
   */
  readonly log: Log;
};

/**
 * A call on a sandbox failed; `problem` is its message (the provider's own, for `provider`), and
 * `cause` what the provider threw, which a line that logs the failure carries as `err`.
 */
class SandboxCallFailed extends Schema.TaggedError<SandboxCallFailed>()('SandboxCallFailed', {
  problem: Schema.String,
  cause: Schema.optional(Schema.Defect()),
}) {
  override get message(): string {
    return this.problem;
  }
}

const messageOf = (error: unknown): string =>
  error instanceof Error && error.message !== '' ? error.message : String(error);

const attempt = <A>(call: () => Promise<A>): Effect.Effect<A, SandboxCallFailed> =>
  Effect.tryPromise({
    try: call,
    catch: (error) => new SandboxCallFailed({ problem: messageOf(error), cause: error }),
  });

/** Why the runner stops a session's sandbox, the first to come. */
type StopReason =
  /** `ended`: the session's end was said while its command ran on (a failed clone, say). */
  | { readonly kind: 'cell' | 'lifetime' | 'exit-line' | 'ended' }
  /** Something the runner needs failed (exposing the port): the session fails with `error`. */
  | { readonly kind: 'failed'; readonly error: string };

type Held = {
  readonly start: SessionStart;
  /** The workspace's model key its claim brought, for its sandbox's variables. */
  readonly modelKey: string;
  /** The session it takes over from a runner that went away, or null for one it starts. */
  readonly takeover: Takeover | null;
  /**
   * Whether its record's lines go to its copy: not a takeover's whose record the cell holds sealed
   * already (`takeover.copy` null), which copies none of it.
   */
  readonly copiesRecord: boolean;
  /**
   * The newest git token the session was given (its claim's, or a fresher one the work handed in),
   * or null with no repository: what its token file holds once written.
   */
  gitToken: string | null;
  /**
   * Its start, or its takeover, began writing the token's file: a fresh token is written from then
   * on; before, the newest is kept (`gitToken`), which that first write puts in the file.
   */
  tokenFileBegun: boolean;
  /** One token write at a time, each writing the newest it holds, so the newest lands last. */
  readonly tokenWrites: Semaphore.Semaphore;
  readonly stopSignal: Deferred.Deferred<StopReason>;
  /** Done once the session is let go (`abandon`): its path ends there, saying nothing. */
  readonly abandonSignal: Deferred.Deferred<void>;
  /** Let go: nothing more of it is read, said, copied, renewed or stopped. */
  abandoned: boolean;
  /**
   * Its path ends having said no end (`UnsaidEnd`): a takeover that could not run (`release`), or
   * a session left as the runner stops (`leave`); null for every other.
   */
  unsaid: UnsaidEnd | null;
  /** Done once the session's end is said and its sandbox stopped, or it is let go. */
  readonly done: Deferred.Deferred<boolean>;
  sandbox: Sandbox | null;
  /**
   * Its sandbox's create, once asked: one left as the runner stops before its id was said is
   * stopped once made, since no runner could take it over.
   */
  creating: Promise<Sandbox> | null;
  /**
   * The cell has its sandbox's id: said right after the create, or, for a takeover, the one its
   * claim carried, set once attached.
   */
  sandboxSaid: boolean;
  /**
   * Its command (the start script, or a takeover's follow), once its start was asked, null when it
   * did not start: let go of (`release`), never killed, when the session is.
   */
  command: Promise<RunningCommand | null> | null;
  /** Its sandbox's stop was asked for: it is asked once. */
  stopAsked: boolean;
  /** Its end was said: nothing more is. */
  ended: boolean;
  ready: boolean;
  /** Its command has ended: the lines left are read, then the end is said. */
  ending: boolean;
  sawExitLine: boolean;
  /** The port its host serves on, as `ready` named it: no link may name it. */
  hostPort: number | null;
  /** When its sandbox ends at the latest (the lifetime cap), in ms since the epoch. */
  capAtMs: number | null;
  /** The ports a `sandbox-link` line asked for, each once: exposed or under way. */
  readonly linksAsked: Set<number>;
  /** Its record's copy was told the session ended, or dropped: no line reaches it after. */
  recordEnded: boolean;
  /** Done once its host printed `record-done`: a stop that asked it to finish goes on then. */
  readonly recordDone: Deferred.Deferred<void>;
};

/** What was asked about a session before its start began: the start does it. */
type Early = {
  /** The cell's stop: the start makes no sandbox, and says the session failed. */
  stop: boolean;
  /** The work failed the session (`fail`): the start makes no sandbox, and says this failure. */
  failure: string | null;
  /** Let go: the start does nothing at all. */
  abandoned: boolean;
  /** A fresh token, which the start writes instead of its claim's. */
  gitToken: string | null;
};

const COULD_NOT_RUN = 'The runner could not run the session.';

/** How many of an agent run's files are written at once: E2B's writes are network calls. */
const FILE_WRITES_AT_ONCE = 8;

/**
 * Writes `files` into `sandbox`, a few at a time; the first that fails rejects, naming its path
 * (an agent run's own, never a secret) with the provider's reason. No batch begins once the
 * session is no longer this runner's (`stillOurs`): a call cut short runs on, but nothing follows
 * it.
 */
const writeFiles = async (
  sandbox: Sandbox,
  files: ReadonlyArray<{ readonly path: string; readonly content: string }>,
  stillOurs: () => boolean,
): Promise<void> => {
  for (let from = 0; from < files.length; from += FILE_WRITES_AT_ONCE) {
    if (!stillOurs()) return;
    await Promise.all(
      files.slice(from, from + FILE_WRITES_AT_ONCE).map(async (file) => {
        try {
          await sandbox.writeFile(file.path, file.content);
        } catch (error) {
          throw new Error(
            `The agent run's file ${file.path} could not be written into the sandbox: ${messageOf(error)}`,
            { cause: error },
          );
        }
      }),
    );
  }
};

/** What a token's failed write says: the provider's reason, never the token. */
const TOKEN_NOT_WRITTEN = "The session's git token could not be written into the sandbox";

/**
 * Puts `token` in the sandbox's token file: written whole beside it (`GIT_TOKEN_NEXT_FILE`), then
 * moved over it by a command that names paths and no token (`GIT_TOKEN_MOVE_ARGV`), so git's
 * helper, which reads the file at every call, never reads half of one. Rejects with the
 * provider's reason; E2B's `writeFile` makes the missing folders. Answers false, moving nothing,
 * once the session is no longer this runner's (`stillOurs`): the runner that holds it now writes
 * its own, and a late move would put this runner's write over it.
 */
const placeToken = async (
  sandbox: Sandbox,
  token: string,
  stillOurs: () => boolean,
): Promise<boolean> => {
  let exitCode: number | null;
  try {
    await sandbox.writeFile(GIT_TOKEN_NEXT_FILE, `${token}\n`);
    if (!stillOurs()) return false;
    exitCode = (await sandbox.run({ argv: [...GIT_TOKEN_MOVE_ARGV] })).exitCode;
  } catch (error) {
    throw new Error(`${TOKEN_NOT_WRITTEN}: ${messageOf(error)}`, { cause: error });
  }
  if (exitCode !== 0) {
    throw new Error(
      `${TOKEN_NOT_WRITTEN}: moving it into place ended with ${exitCode === null ? 'a signal' : `exit ${exitCode}`}.`,
    );
  }
  return true;
};

/**
 * The follow script's own variable: the point the host prints the record again from
 * (`FOLLOW_FROM_VARIABLE`, a `RecordCopyPoint` as JSON, four whole numbers).
 */
const followEnvFor = (from: RecordCopyPoint): Readonly<Record<string, string>> => ({
  [FOLLOW_FROM_VARIABLE]: JSON.stringify(from),
});

/** Remembers `key` in `kept` (as the newest), the oldest let go past `REMEMBERED_SESSIONS_MAX`. */
const remember = <V>(kept: Map<string, V>, key: string, value: V): void => {
  kept.delete(key);
  kept.set(key, value);
  if (kept.size > REMEMBERED_SESSIONS_MAX) {
    const oldest = kept.keys().next();
    if (oldest.done !== true) kept.delete(oldest.value);
  }
};

export const makeSandboxSessions = (
  options: SandboxSessionsOptions,
): Effect.Effect<SandboxSessions> =>
  Effect.sync(() => {
    /** Every session whose start began and whose path is not over. */
    const held = new Map<string, Held>();
    /** What was asked about a session whose start has not begun (the work forks the start). */
    const early = new Map<string, Early>();
    /**
     * Sessions whose path here is over (ended, or let go): an ask about one is for nothing, and
     * never kept for a start. A start of one again (another runner's session taken back) is new.
     */
    const over = new Map<string, true>();
    /** How each session whose path is over said no end ended (`endsUnsaid`). */
    const unsaidEnds = new Map<string, UnsaidEnd>();
    /** Set once `leaveAll` began: a start after it would make a sandbox nothing stops. */
    let stopping = false;
    /**
     * Set once `leaveAll` began, to `leaveTimeout` after that moment (epoch milliseconds): letting
     * go of every command ends by then.
     */
    const leaveDeadline = Deferred.makeUnsafe<number>();
    const exitLineGrace = options.exitLineGrace ?? EXIT_LINE_GRACE;
    const stopTimeout = options.stopTimeout ?? SANDBOX_STOP_TIMEOUT;
    const hostFinishGrace = options.hostFinishGrace ?? HOST_FINISH_GRACE;
    const leaveTimeout = options.leaveTimeout ?? LEAVE_TIMEOUT;
    const callTimeout = options.callTimeout ?? SANDBOX_CALL_TIMEOUT;
    const leaseRenewEvery =
      options.leaseRenewEvery ?? Duration.seconds(SANDBOX_LEASE_RENEW_SECONDS);
    /** A provider that renews a lifetime leases its sandboxes; any other gets the whole cap. */
    const keepAlive = options.sandboxes.keepAlive;
    const leaseSeconds = keepAlive === undefined ? null : SANDBOX_LEASE_SECONDS;
    const { secrets, log } = options;

    /** What was asked about `sessionId` before its start, made on the first ask. */
    const earlyOf = (sessionId: string): Early => {
      const found = early.get(sessionId);
      if (found !== undefined) return found;
      const made: Early = { stop: false, failure: null, abandoned: false, gitToken: null };
      remember(early, sessionId, made);
      return made;
    };

    /** Returns at the leave's deadline, once the runner began leaving its sessions; never before. */
    const untilLeaveDeadline = Deferred.await(leaveDeadline).pipe(
      Effect.flatMap((deadline) =>
        Effect.flatMap(Clock.currentTimeMillis, (nowMs) =>
          Effect.sleep(Duration.millis(Math.max(0, deadline - nowMs))),
        ),
      ),
    );

    /**
     * A provider's call, failed with `problem` once it has taken `callTimeout`. The call itself
     * runs on (a provider cannot be told to stop one), so what it answers late goes to `late`.
     */
    const withinCallTimeout = <A>(
      call: () => Promise<A>,
      problem: string,
      late: (value: A) => Effect.Effect<void> = () => Effect.void,
    ): Effect.Effect<A, SandboxCallFailed> =>
      Effect.suspend(() => {
        // Called once, whether it answers in time or late; one that throws fails as it rejects.
        let pending: Promise<A>;
        try {
          pending = call();
        } catch (error) {
          pending = Promise.reject(error);
        }
        return attempt(() => pending).pipe(
          Effect.timeoutOrElse({
            duration: callTimeout,
            orElse: () =>
              attempt(() => pending).pipe(
                Effect.flatMap(late),
                Effect.ignore,
                Effect.forkDetach,
                Effect.andThen(Effect.fail(new SandboxCallFailed({ problem }))),
              ),
          }),
        );
      });
    const withinCallTimeoutText = `within ${Duration.toSeconds(callTimeout)} s`;

    /**
     * Says `update` about the session, unless its end was said, it was let go or its path ends
     * having said no end; an end is said once. An end said while the session's command still runs
     * stops its sandbox: once its end is taken the work lets its lease go, and nothing would ask
     * for that stop.
     */
    const send = (session: Held, update: SessionUpdate): Effect.Effect<void> =>
      Effect.suspend(() => {
        if (session.ended || session.abandoned || session.unsaid !== null) return Effect.void;
        const isEnd = endOf(update) !== null;
        if (isEnd) session.ended = true;
        const said = options.say(session.start.sessionId, scrubUpdate(update, secrets.values()));
        if (!isEnd || session.ending) return said;
        return said.pipe(
          Effect.andThen(Deferred.succeed(session.stopSignal, { kind: 'ended' })),
          Effect.asVoid,
        );
      });

    const failedWith = (session: Held, error: string) =>
      send(session, {
        type: 'session.update',
        sessionId: session.start.sessionId,
        status: 'failed',
        error,
      });

    /** Whether the session is still this runner's: false once it is let go (`abandon`). */
    const stillOurs = (session: Held) => () => !session.abandoned;

    /**
     * A takeover that cannot run (`why`, for the log): its path ends having said no end, its
     * record's copy is dropped (the cell seals what it holds `unfinished` once the lease goes), its
     * sandbox is left as it is, and its lease is let go at once (`endsUnsaid`: `release`), so the
     * cell ends the session. Another runner could have taken over a sandbox a passing failure kept
     * from this one, so nothing here ends it.
     */
    const cannotTakeOver = (session: Held, why: string): Effect.Effect<void> =>
      Effect.suspend(() => {
        if (session.ended || session.abandoned || session.unsaid !== null) return Effect.void;
        session.unsaid = 'release';
        session.recordEnded = true;
        const { sessionId } = session.start;
        return log
          .warn(
            `session ${sessionId}: it could not be taken over (${why}); its lease is let go, and the cell ends it`,
            { sessionId },
          )
          .pipe(
            Effect.andThen(options.records.drop(sessionId, 'its session could not be taken over')),
          );
      });

    /** The session's failure (`error`), or, for a takeover not ready yet, no end (`cannotTakeOver`). */
    const failedOrUnsaid = (session: Held, error: string): Effect.Effect<void> =>
      session.takeover !== null && !session.ready
        ? cannotTakeOver(session, error)
        : failedWith(session, error);

    /**
     * Writes the newest token the session holds into its sandbox's token file (`placeToken`), one
     * write at a time, within `callTimeout`; answers whether it did. Nothing is written for a
     * session let go, however long the write waited for the one before it. Fails with the
     * provider's reason.
     */
    const writeToken = (
      session: Held,
      sandbox: Sandbox,
    ): Effect.Effect<boolean, SandboxCallFailed> =>
      session.tokenWrites.withPermit(
        Effect.suspend(() => {
          // Read once the write before it is done, so the newest is the one that lands last.
          const token = session.gitToken;
          if (token === null || session.abandoned) return Effect.succeed(false);
          return withinCallTimeout(
            () => placeToken(sandbox, token, stillOurs(session)),
            `${TOKEN_NOT_WRITTEN} ${withinCallTimeoutText}.`,
          );
        }),
      );

    /**
     * Writes the newest token as `writeToken` does, logging how it went (`written`, or
     * `unwritten` with the provider's reason), never the token. One that fails leaves the session
     * as it is: the next fresh token is written over the file again.
     */
    const writeTokenOrLog = (
      session: Held,
      sandbox: Sandbox,
      written: string,
      unwritten: string,
    ): Effect.Effect<void> =>
      writeToken(session, sandbox).pipe(
        Effect.flatMap((wrote) =>
          wrote
            ? log.info(`session ${session.start.sessionId}: ${written}`, {
                sessionId: session.start.sessionId,
              })
            : Effect.void,
        ),
        Effect.catchTag('SandboxCallFailed', (error) =>
          log.warn(`session ${session.start.sessionId}: ${unwritten}: ${error.problem}`, {
            sessionId: session.start.sessionId,
            err: error,
          }),
        ),
      );

    /** Writes a fresh token a renewal brought (`writeTokenOrLog`). */
    const writeFreshToken = (session: Held, sandbox: Sandbox): Effect.Effect<void> =>
      writeTokenOrLog(
        session,
        sandbox,
        'wrote a fresh git token',
        'its fresh git token was not written',
      );

    /**
     * Stops the session's sandbox, once per session: a stop that fails is asked again, up to
     * `STOP_ATTEMPTS` times, each failure logged with its reason, all of it within `stopTimeout`;
     * past it the session goes on to say its end. Answers whether the sandbox stopped. A session
     * let go is never stopped (its sandbox is another runner's, or left for one), nor is a
     * takeover that could not run.
     */
    const stopSandbox = (session: Held): Effect.Effect<boolean> => {
      const sandbox = session.sandbox;
      if (sandbox === null || session.stopAsked || session.abandoned || session.unsaid !== null) {
        return Effect.succeed(false);
      }
      session.stopAsked = true;
      const { sessionId } = session.start;
      const asking = Effect.gen(function* () {
        for (let asked = 1; ; asked += 1) {
          if (session.abandoned) return false;
          const failure = yield* attempt(() => sandbox.stop()).pipe(
            Effect.as(null),
            Effect.catchTag('SandboxCallFailed', (error) => Effect.succeed(error)),
          );
          if (failure === null) return true;
          yield* log.warn(
            `session ${sessionId}: its sandbox did not stop (attempt ${asked} of ${STOP_ATTEMPTS}): ${failure.problem}`,
            { sessionId, err: failure },
          );
          if (asked >= STOP_ATTEMPTS) return false;
          yield* Effect.sleep(Duration.times(STOP_RETRY_BACKOFF, 2 ** (asked - 1)));
        }
      });
      return asking.pipe(
        Effect.timeoutOrElse({
          duration: stopTimeout,
          orElse: () =>
            log
              .warn(
                `session ${sessionId}: its sandbox did not stop within ${Duration.toSeconds(stopTimeout)} s; the runner goes on without it`,
                { sessionId },
              )
              .pipe(Effect.as(false)),
        }),
      );
    };

    /**
     * Lets go of the session's command, never killing it: the session's host runs on in a sandbox
     * another runner holds, or will. Best effort, within `callTimeout`, and by the leave's deadline
     * once the runner is leaving its sessions; a command still starting is let go of once it has.
     */
    const letCommandGo = (session: Held): Effect.Effect<void> =>
      Effect.suspend(() => {
        const started = session.command;
        if (started === null) return Effect.void;
        const { sessionId } = session.start;
        return Effect.raceFirst(
          withinCallTimeout(
            () => started.then((command) => command?.release()),
            `it did not answer ${withinCallTimeoutText}`,
          ).pipe(
            Effect.catchTag('SandboxCallFailed', (error) =>
              log.warn(`session ${sessionId}: its command was not let go of: ${error.problem}`, {
                sessionId,
                err: error,
              }),
            ),
          ),
          untilLeaveDeadline.pipe(
            Effect.andThen(
              log.warn(
                `session ${sessionId}: its command was not let go of within ${Duration.toSeconds(leaveTimeout)} s of the runner stopping`,
                { sessionId },
              ),
            ),
          ),
        );
      });

    /**
     * A session left as the runner stops before its sandbox's id was said: no runner could take
     * that sandbox over, so it is stopped once its create (still under way, or just answered) has
     * made it. Nothing waits for it: the runner may exit first, and the sandbox's lifetime then
     * ends it.
     */
    const stopUnsaidSandbox = (session: Held): Effect.Effect<void> =>
      Effect.suspend(() => {
        const creating = session.creating;
        if (session.sandboxSaid || creating === null) return Effect.void;
        const { sessionId } = session.start;
        return attempt(() => creating).pipe(
          Effect.matchEffect({
            // Nothing was made, so nothing is left running.
            onFailure: (error) =>
              log.warn(
                `session ${sessionId}: the sandbox it asked for was not made: ${error.problem}`,
                { sessionId, err: error },
              ),
            onSuccess: (sandbox) =>
              log
                .info(
                  `session ${sessionId}: its sandbox ${sandbox.id}, never said to the cell, is stopped`,
                  { sessionId },
                )
                .pipe(
                  Effect.andThen(attempt(() => sandbox.stop())),
                  Effect.catchTag('SandboxCallFailed', (error) =>
                    log.warn(
                      `session ${sessionId}: its sandbox ${sandbox.id} did not stop: ${error.problem}`,
                      { sessionId, err: error },
                    ),
                  ),
                ),
          }),
          Effect.forkDetach,
          Effect.asVoid,
        );
      });

    /**
     * Asks a ready session's host to finish before its sandbox is stopped, so its record is done
     * however the provider stops a sandbox: the template's finish script signals the host, which
     * prints `record-done` as it stops. Then waits for that line, the command's end or `grace`,
     * whichever comes first. A template with no such script, or a host that is not running,
     * answers non-zero, and nothing is waited for. Never fails: the stop goes on either way.
     */
    const finishHost = (
      session: Held,
      sandbox: Sandbox,
      ended: Effect.Effect<unknown>,
      grace: Duration.Input,
    ): Effect.Effect<void> => {
      const { sessionId } = session.start;
      const seconds = Duration.toSeconds(grace);
      return Effect.gen(function* () {
        const asked = yield* attempt(() => sandbox.run({ argv: [...SESSION_FINISH_ARGV] })).pipe(
          Effect.map((result) => result.exitCode),
          Effect.catchTag('SandboxCallFailed', (error) =>
            log
              .warn(`session ${sessionId}: its host was not asked to finish: ${error.problem}`, {
                sessionId,
                err: error,
              })
              .pipe(Effect.as(null)),
          ),
        );
        if (asked !== 0) {
          if (asked !== null) {
            yield* log.warn(
              `session ${sessionId}: its host was not asked to finish (exit ${asked}); its sandbox is stopped now`,
              { sessionId },
            );
          }
          return;
        }
        yield* Effect.raceFirst(Deferred.await(session.recordDone), ended);
      }).pipe(
        Effect.timeoutOrElse({
          duration: grace,
          orElse: () =>
            log.warn(
              `session ${sessionId}: its host did not finish within ${seconds} s; its sandbox is stopped anyway`,
              { sessionId },
            ),
        }),
      );
    };

    /** `ready`: the port it names is exposed, and the cell told the session runs there. */
    const becomeReady = (session: Held, sandbox: Sandbox, port: number): Effect.Effect<void> =>
      Effect.gen(function* () {
        // An ended session is not exposed: its sandbox is stopping.
        if (session.ready || session.ended) return;
        const refuse = (error: string) =>
          // Once the command has ended the session's end says what happened; nothing to stop.
          session.ending
            ? log.warn(`session ${session.start.sessionId}: port ${port} not exposed: ${error}`, {
                sessionId: session.start.sessionId,
                port,
              })
            : Deferred.succeed(session.stopSignal, { kind: 'failed', error }).pipe(Effect.asVoid);
        const exposed = yield* withinCallTimeout(
          () => sandbox.exposePort(port),
          `The sandbox did not expose the session's port ${withinCallTimeoutText}.`,
        ).pipe(
          Effect.catchTag('SandboxCallFailed', (error) =>
            refuse(error.problem).pipe(Effect.as(null)),
          ),
        );
        if (exposed === null) return;
        if (!isHostUrl(exposed.url)) {
          return yield* refuse(
            "The sandbox exposed the session's port at an address the cell does not take.",
          );
        }
        if (!isHostHeaders(exposed.headers)) {
          return yield* refuse(
            "The sandbox's port needs headers the cell does not take, so nothing could reach it.",
          );
        }
        session.ready = true;
        session.hostPort = port;
        // The headers are the sandbox's credential: they go to the cell, never to a log, and are
        // scrubbed from everything else the runner says while it holds the session.
        secrets.add(session.start.sessionId, Object.values(exposed.headers));
        yield* send(session, {
          type: 'session.update',
          sessionId: session.start.sessionId,
          status: 'running',
          hostUrl: exposed.url,
          hostHeaders: exposed.headers,
        });
        // Until now a stop says no end (`cannotTakeOver`); from here the session is this runner's.
        if (session.takeover !== null) {
          yield* log.info(
            `session ${session.start.sessionId}: taken over; its host in sandbox ${sandbox.id} said ready`,
            { sessionId: session.start.sessionId },
          );
        }
      });

    /**
     * `sandbox-link` (42.49, CON-217): the port it names is exposed, and the cell told where and
     * with what credential, as `ready`'s port is, and when the sandbox ends at the latest. The line
     * may be the agent's, so it reaches only this sandbox's ports (`sandboxLinkRefusal`), and a
     * port that cannot be exposed is logged, never the session's failure. Who may open the link is
     * the cell's to say: nothing here names anyone.
     */
    const exposeLink = (session: Held, sandbox: Sandbox, port: number): Effect.Effect<void> =>
      Effect.suspend(() => {
        // Judged as the line is read, in the order the lines came; only the provider's call goes
        // on a fiber of its own, so the lines behind this one go on being read meanwhile.
        const { sessionId } = session.start;
        const refusal = sandboxLinkRefusal(
          {
            ready: session.ready,
            over: session.ended || session.ending,
            hostPort: session.hostPort,
            asked: session.linksAsked,
            reserved: options.sandboxes.reservedPorts,
          },
          port,
        );
        if (refusal !== null) {
          return log.warn(`session ${sessionId}: port ${port} has no link: ${refusal}`, {
            sessionId,
            port,
          });
        }
        session.linksAsked.add(port);
        return linkPort(session, sandbox, port).pipe(Effect.forkChild, Effect.asVoid);
      });

    /** Exposes a port a link was asked for, and tells the cell. */
    const linkPort = (session: Held, sandbox: Sandbox, port: number): Effect.Effect<void> =>
      Effect.gen(function* () {
        const { sessionId } = session.start;
        const exposed = yield* withinCallTimeout(
          () => sandbox.exposePort(port),
          `The sandbox did not expose port ${port} ${withinCallTimeoutText}.`,
        ).pipe(
          Effect.catchTag('SandboxCallFailed', (error) =>
            log
              .warn(`session ${sessionId}: port ${port} has no link: ${error.problem}`, {
                sessionId,
                port,
                err: error,
              })
              .pipe(Effect.as(null)),
          ),
        );
        if (exposed === null || session.capAtMs === null) return;
        if (!isHostUrl(exposed.url) || !isHostHeaders(exposed.headers)) {
          return yield* log.warn(
            `session ${sessionId}: port ${port} has no link: the sandbox exposed it at an address or with headers the cell does not take`,
            { sessionId, port },
          );
        }
        const link: SandboxLinkReport = {
          port,
          url: exposed.url,
          headers: exposed.headers,
          endsBy: Math.floor(session.capAtMs / 1000),
        };
        // The headers are the sandbox's credential: they go to the cell, never to a log, and are
        // scrubbed from everything else the runner says while it holds the session.
        secrets.add(sessionId, Object.values(exposed.headers));
        yield* send(session, { type: 'session.update', sessionId, link });
      });

    /**
     * Tells the session's record copy its session ended, once: every line is read by then, so the
     * copy is sealed. Its end is the runner's, never a line's.
     */
    const endRecord = (session: Held): Effect.Effect<void> =>
      Effect.suspend(() => {
        if (session.recordEnded) return Effect.void;
        session.recordEnded = true;
        return options.records.end(session.start.sessionId);
      });

    /**
     * The session's sandbox printed a record line the runner could not read (`reason`): its copy
     * takes nothing more of its record, and is sealed `copy-fell-behind` now. No `record-done`
     * would be taken now, so a stop that asked the host to finish waits for none. A takeover that
     * copies no record has no copy to end.
     */
    const recordLineBroken = (session: Held, reason: string): Effect.Effect<void> =>
      Effect.suspend(() =>
        session.abandoned || session.recordEnded || !session.copiesRecord
          ? Effect.void
          : options.records
              .broken(session.start.sessionId, reason)
              .pipe(Effect.andThen(Deferred.succeed(session.recordDone, undefined))),
      );

    const onLine = (session: Held, sandbox: Sandbox, text: string): Effect.Effect<void> =>
      Effect.suspend(() => {
        // A session let go is another runner's to read, and one that said no end is over.
        if (session.abandoned || session.unsaid !== null) return Effect.void;
        const read = readSessionLine(text);
        // A record's line goes to this sandbox's own session's copy, whatever it says.
        if (read.kind === 'host' && isRecordLine(read.line)) {
          // The host's last word on its record: a stop that asked it to finish may go on.
          const lastWord =
            read.line.type === 'record-done'
              ? Deferred.succeed(session.recordDone, undefined).pipe(Effect.asVoid)
              : Effect.void;
          // A takeover whose record the cell holds sealed copies none of it.
          if (!session.copiesRecord) return lastWord;
          if (session.recordEnded) return Effect.void;
          return options.records
            .take(session.start.sessionId, read.line)
            .pipe(Effect.andThen(lastWord));
        }
        // A record line it cannot read: the copy takes nothing after it, so no later line reads as
        // if none were missing. Any other line is not judged: the start script and the agent print
        // what they like.
        if (text.startsWith(RECORD_LINE_START)) {
          return recordLineBroken(session, recordLineProblem(text) ?? 'it could not be read');
        }
        // The start script prints it before the host runs, never after the host said `ready`, and
        // a takeover's follow runs no start script.
        if (read.kind === 'clone-failed' && (session.ready || session.takeover !== null)) {
          return log.warn(
            `session ${session.start.sessionId}: a clone-failed line ${session.takeover === null ? 'after ready' : 'in its follow'}, ignored`,
            { sessionId: session.start.sessionId },
          );
        }
        if (read.kind === 'host' && read.line.type === 'ready') {
          return becomeReady(session, sandbox, read.line.port);
        }
        if (read.kind === 'host' && read.line.type === 'sandbox-link') {
          return exposeLink(session, sandbox, read.line.port);
        }
        if (read.kind === 'host' && read.line.type === 'exit') {
          if (session.sawExitLine) return Effect.void;
          session.sawExitLine = true;
          // A backstop: the host ends by itself after its exit line. Interrupted once the
          // command's lines are all read, which is once it has ended.
          return Effect.sleep(exitLineGrace).pipe(
            Effect.andThen(Deferred.succeed(session.stopSignal, { kind: 'exit-line' })),
            Effect.forkChild,
            Effect.asVoid,
          );
        }
        const update = updateForLine(session.start.sessionId, text);
        return update === null ? Effect.void : send(session, update);
      });

    /**
     * Reads the command's stdout, line by line, until the command has ended and all is read. A
     * record line dropped for its length ends what its copy takes, where it came.
     */
    const readLines = (
      session: Held,
      sandbox: Sandbox,
      chunks: Queue.Queue<string, Cause.Done>,
    ): Effect.Effect<void> =>
      Effect.suspend(() => {
        const lines = new HostLineBuffer();
        return Stream.fromQueue(chunks).pipe(
          Stream.runForEach((chunk) =>
            Effect.forEach(
              lines.read(chunk),
              (line) =>
                typeof line === 'string'
                  ? onLine(session, sandbox, line)
                  : recordLineBroken(session, `it is longer than ${MAX_LINE_BYTES} bytes`),
              { discard: true },
            ),
          ),
        );
      });

    /**
     * Renews the lease of the session's sandbox once, for `SANDBOX_LEASE_SECONDS` from now, never
     * past the cap (`capAtMs`), within `callTimeout`; a renewal that fails is logged.
     */
    const renewOnce = (session: Held, sandbox: Sandbox, capAtMs: number): Effect.Effect<void> =>
      Effect.gen(function* () {
        if (keepAlive === undefined) return;
        const nowMs = yield* Clock.currentTimeMillis;
        const seconds = sandboxLifetimeSeconds(capAtMs - nowMs, leaseSeconds);
        yield* withinCallTimeout(
          () => keepAlive.renew(sandbox, seconds),
          `it did not answer ${withinCallTimeoutText}`,
        ).pipe(
          Effect.catchTag('SandboxCallFailed', (error) =>
            log.warn(
              `session ${session.start.sessionId}: its sandbox's lease was not renewed: ${error.problem}`,
              { sessionId: session.start.sessionId, err: error },
            ),
          ),
        );
      });

    /**
     * Renews the lease of the session's sandbox every `leaseRenewEvery` (`renewOnce`) until the
     * runner asks it to stop or lets the session go. Each renewal is a fiber of its own, so one
     * that hangs (up to `callTimeout`) never holds back the next: they are asked at a fixed rate,
     * and the lease runs out only after three in a row fail.
     */
    const renewLease = (session: Held, sandbox: Sandbox, capAtMs: number): Effect.Effect<void> =>
      Effect.gen(function* () {
        if (keepAlive === undefined) return;
        while (true) {
          yield* Effect.sleep(leaseRenewEvery);
          if (session.stopAsked || session.abandoned || session.unsaid !== null) return;
          if (yield* Deferred.isDone(session.stopSignal)) return;
          yield* renewOnce(session, sandbox, capAtMs).pipe(Effect.forkChild);
        }
      });

    /**
     * Says the end of a session stopped before its start script ran (the cell's stop, the lifetime
     * cap), or its failure, and answers whether there was such a stop.
     */
    const stoppedAlready = (session: Held): Effect.Effect<boolean> =>
      Effect.gen(function* () {
        if (!(yield* Deferred.isDone(session.stopSignal))) return false;
        const reason = yield* Deferred.await(session.stopSignal);
        if (reason.kind === 'failed') {
          yield* failedWith(session, reason.error);
          return true;
        }
        yield* send(
          session,
          updateForExit(session.start.sessionId, {
            exitCode: null,
            sawExitLine: false,
            stoppedByRunner: true,
            lastStderrLine: null,
            ready: false,
            stopRequested: reason.kind === 'cell',
          }),
        );
        return true;
      });

    /**
     * A takeover stopped before its follow said `ready` (`reason`): it says no end
     * (`cannotTakeOver`). The cell's stop and the lifetime cap stop its sandbox first, as the stop
     * of a session that never became ready (the cell's release then ends it); any other reason
     * leaves it as it is.
     */
    const takeoverStoppedEarly = (session: Held, reason: StopReason): Effect.Effect<void> =>
      Effect.gen(function* () {
        if (reason.kind === 'cell' || reason.kind === 'lifetime') yield* stopSandbox(session);
        yield* cannotTakeOver(
          session,
          reason.kind === 'failed'
            ? reason.error
            : `stopped (${reason.kind}) before its host said ready`,
        );
      });

    /**
     * Returns once the cell took the session's end (`applied`), which it does only from the
     * lease's holder, or the runner holds no lease of it. A runner whose session another took over
     * hears `lost` instead: this never returns then, and the work lets the session go
     * (`abandon`), which cuts its path short, so nothing stops a sandbox another runner holds.
     */
    const untilEndTaken = (sessionId: string): Effect.Effect<void> =>
      Effect.gen(function* () {
        for (;;) {
          const state = options.leases.endStateOf(sessionId);
          if (state === 'applied' || state === null) return;
          if (state === 'lost') return yield* Effect.never;
          yield* Effect.sleep(END_TAKEN_LOOK);
        }
      });

    /** A command started in the session's sandbox, its output read as it comes. */
    type Started = {
      readonly command: RunningCommand;
      readonly chunks: Queue.Queue<string, Cause.Done>;
      readonly stderr: StderrTail;
    };

    /**
     * Starts `command` in the session's sandbox (the start script, or a takeover's follow) within
     * `callTimeout`, failing with `problem`: its stdout goes to the lines' queue and its stderr to
     * its tail until the session is let go, its output only listened to. Kept on the session
     * (`command`), so letting the session go reaches it, one still starting included.
     */
    const startCommand = (
      session: Held,
      sandbox: Sandbox,
      command: Pick<Command, 'argv' | 'env'>,
      problem: string,
    ): Effect.Effect<Started, SandboxCallFailed> =>
      Effect.gen(function* () {
        const chunks = yield* Queue.unbounded<string, Cause.Done>();
        const stderr = new StderrTail(secrets);
        const running = yield* withinCallTimeout(() => {
          const starting = sandbox.start({
            ...command,
            keepOutput: false,
            // A session let go is read no more: its output is another runner's.
            onStdout: (chunk) => {
              if (!session.abandoned) Queue.offerUnsafe(chunks, chunk);
            },
            onStderr: (chunk) => {
              if (!session.abandoned) stderr.push(chunk);
            },
          });
          session.command = starting.then(
            (started) => started,
            () => null,
          );
          return starting;
        }, problem);
        return { command: running, chunks, stderr };
      });

    /**
     * Makes a session's sandbox from the template, says its id, writes an agent run's files and
     * the git token's file, and starts the start script (`SESSION_START_ARGV`); null when a stop
     * came first, whose end is then said (`stoppedAlready`).
     */
    const startSandbox = (
      session: Held,
      capAtMs: number,
    ): Effect.Effect<
      { readonly sandbox: Sandbox; readonly started: Started } | null,
      SandboxCallFailed
    > =>
      Effect.gen(function* () {
        const { sessionId } = session.start;
        // Its provider's own stop: the lease, renewed below, never past the cap.
        const lifetimeSeconds = sandboxLifetimeSeconds(
          capAtMs - (yield* Clock.currentTimeMillis),
          leaseSeconds,
        );
        const sandbox = yield* withinCallTimeout(
          () => {
            const making = options.sandboxes.create({
              template: options.template ?? SESSION_TEMPLATE,
              // The claim's model key, and never a token: with a repository, the file it is in.
              env: sandboxEnvFor(session.start, session.modelKey, options.idleMinutes),
              // No `publicPorts`: the sandbox's ports stay locked to the provider's credential,
              // which `ready` reports with the host's address, and the session gateway adds for
              // the browser (Linear: "10.5 A session gateway: sandboxes stay private, the
              // browser reaches the host through Consola", https://linear.app/consola/issue/CON-105).
              lifetimeSeconds,
            });
            session.creating = making;
            return making;
          },
          `The sandbox was not made ${withinCallTimeoutText}.`,
          // Made after all: nothing will use it, and nothing else would stop it.
          (late) =>
            log
              .warn(
                `session ${sessionId}: its sandbox was made after its create timed out; it is stopped`,
                { sessionId },
              )
              .pipe(
                Effect.andThen(attempt(() => late.stop())),
                Effect.catchTag('SandboxCallFailed', (error) =>
                  log.warn(`session ${sessionId}: that sandbox did not stop: ${error.problem}`, {
                    sessionId,
                    err: error,
                  }),
                ),
              ),
        );
        session.sandbox = sandbox;
        // Said before anything else about the session, so a runner that takes it over finds it.
        yield* options.say(sessionId, { type: 'session.update', sessionId }, sandbox.id);
        session.sandboxSaid = true;
        yield* log.info(`session ${sessionId}: sandbox ${sandbox.id} created`, { sessionId });
        yield* renewLease(session, sandbox, capAtMs).pipe(Effect.forkChild);

        // A stop that came while the sandbox was being made: nothing is written or started.
        if (yield* stoppedAlready(session)) return null;

        // An agent run's files and the run itself, and the git token's file, written before the
        // start script reads them.
        const agentRun = session.start.agentRun;
        if (agentRun !== undefined) {
          const files = agentRunFilesFor(agentRun);
          yield* withinCallTimeout(
            () => writeFiles(sandbox, files, stillOurs(session)),
            `The sandbox did not take the agent run's files ${withinCallTimeoutText}.`,
          );
          yield* log.info(`session ${sessionId}: wrote the agent run's ${files.length} files`, {
            sessionId,
          });
        }
        if (session.gitToken !== null) {
          // From here a fresh token is written as it comes; before, the start writes the newest.
          session.tokenFileBegun = true;
          yield* writeToken(session, sandbox);
          yield* log.info(`session ${sessionId}: wrote its git token's file`, { sessionId });
        }

        // A stop that came while they were written: the start script is not run.
        if (yield* stoppedAlready(session)) return null;

        const started = yield* startCommand(
          session,
          sandbox,
          { argv: [...SESSION_START_ARGV] },
          `The sandbox did not start the session ${withinCallTimeoutText}.`,
        );
        return { sandbox, started };
      });

    /**
     * Takes a session over from a runner that went away: attaches to its sandbox by the id its
     * claim carries, renews its lifetime at once (the runner before renews it no more), writes its
     * claim's git token (or a fresher one that came meanwhile) over the one the runner before wrote,
     * resumes its record's copy from where the cell holds it, and starts the template's follow
     * script (`SESSION_FOLLOW_ARGV`) with that point (`FOLLOW_FROM_VARIABLE`; the empty point when
     * the cell holds the record sealed, which is then copied none of). Each provider's call within
     * `callTimeout`. Null when it cannot run (`cannotTakeOver`), or a stop came first
     * (`takeoverStoppedEarly`): its path then ends with no end said.
     */
    const followSandbox = (
      session: Held,
      takeover: Takeover,
      capAtMs: number,
    ): Effect.Effect<{ readonly sandbox: Sandbox; readonly started: Started } | null> =>
      Effect.gen(function* () {
        const { sessionId } = session.start;
        const sandbox = yield* withinCallTimeout(
          () => options.sandboxes.attach(takeover.sandboxId),
          `The sandbox did not answer ${withinCallTimeoutText}.`,
        ).pipe(
          Effect.catchTag('SandboxCallFailed', (error) =>
            cannotTakeOver(
              session,
              `its sandbox ${takeover.sandboxId} could not be reached: ${error.problem}`,
            ).pipe(Effect.as(null)),
          ),
        );
        if (sandbox === null) return null;
        session.sandbox = sandbox;
        // The cell has its id: the claim carried it.
        session.sandboxSaid = true;
        yield* log.info(`session ${sessionId}: its sandbox ${sandbox.id} attached`, { sessionId });
        // A stop that came meanwhile (the cell's, or a cap already past): nothing is followed.
        if (yield* Deferred.isDone(session.stopSignal)) {
          yield* takeoverStoppedEarly(session, yield* Deferred.await(session.stopSignal));
          return null;
        }
        yield* renewOnce(session, sandbox, capAtMs);
        yield* renewLease(session, sandbox, capAtMs).pipe(Effect.forkChild);
        // Its file holds the token the runner before wrote, which runs out first: the cell mints
        // one at every claim, a takeover's included, and brings a fresh one by renewal only once
        // that one nears its end. So the claim's (or a fresher one that came meanwhile) is put
        // over it now, the way a fresh one is, and every fresh one after it as it comes. One that
        // cannot be written is logged, and the takeover goes on: the next fresh token tries again.
        session.tokenFileBegun = true;
        yield* writeTokenOrLog(
          session,
          sandbox,
          "wrote its git token's file",
          "its git token's file was not written",
        );
        if (takeover.copy !== null) yield* options.records.resume(sessionId, takeover.copy);
        return yield* startCommand(
          session,
          sandbox,
          {
            argv: [...SESSION_FOLLOW_ARGV],
            env: followEnvFor(takeover.copy ?? EMPTY_RECORD_COPY_POINT),
          },
          `The sandbox did not start following its host ${withinCallTimeoutText}.`,
        ).pipe(
          Effect.map((started) => ({ sandbox, started })),
          Effect.catchTag('SandboxCallFailed', (error) =>
            cannotTakeOver(session, `its host could not be followed: ${error.problem}`).pipe(
              Effect.as(null),
            ),
          ),
        );
      });

    /** What a follow's exit says, for the log line of a takeover whose follow ended before `ready`. */
    const followEnd = (exitCode: number | null): string =>
      exitCode === null
        ? 'its follow ended by a signal before its host said ready'
        : exitCode === 127
          ? 'its follow ended with exit 127 before its host said ready: the template has no follow script'
          : exitCode === 1
            ? 'its follow ended with exit 1 before its host said ready: no host could be followed'
            : `its follow ended with exit ${exitCode} before its host said ready`;

    const runSession = (session: Held): Effect.Effect<void> => {
      const { sessionId } = session.start;
      const { takeover } = session;
      const running = Effect.gen(function* () {
        const refusal = harnessRefusal(options.harnesses, session.start.harness);
        if (refusal !== null) return yield* failedWith(session, refusal);
        const maxLifetimeMs = Duration.toMillis(options.maxLifetime);
        // The cap counts from the session's start: a takeover's as the runner before counted it.
        const startedAtMs =
          takeover === null ? yield* Clock.currentTimeMillis : takeover.startedAt * 1000;
        const capAtMs = startedAtMs + maxLifetimeMs;
        session.capAtMs = capAtMs;
        // The runner's own stop comes first, so the session ends `stopped`, never as a sandbox
        // its provider ended at the cap; a takeover past it is stopped at once.
        const stopAtMs =
          startedAtMs +
          lifetimeStopAfterMs(
            maxLifetimeMs,
            Duration.toMillis(stopTimeout) + Duration.toMillis(hostFinishGrace),
          );
        const nowMs = yield* Clock.currentTimeMillis;
        if (stopAtMs <= nowMs) {
          yield* Deferred.succeed(session.stopSignal, { kind: 'lifetime' });
        } else {
          yield* Effect.sleep(Duration.millis(stopAtMs - nowMs)).pipe(
            Effect.andThen(Deferred.succeed(session.stopSignal, { kind: 'lifetime' })),
            Effect.forkChild,
          );
        }

        // How the sandbox and its command are had is all a takeover changes: the rest is shared.
        const acquired =
          takeover === null
            ? yield* startSandbox(session, capAtMs)
            : yield* followSandbox(session, takeover, capAtMs);
        if (acquired === null) return;
        const { sandbox, started } = acquired;
        const { command, chunks, stderr } = started;
        const reading = yield* readLines(session, sandbox, chunks).pipe(Effect.forkChild);

        // How the command ended: its exit, the runner's stop, or its handle's failure (`unheard`:
        // E2B's rejects on a stream reset while the sandbox runs on), an end of unknown cause.
        type Outcome = {
          readonly stop: StopReason | null;
          readonly exitCode: number | null;
          readonly unheard: string | null;
        };
        const outcome = yield* Effect.raceFirst(
          attempt(() => command.wait()).pipe(
            Effect.map(
              (result): Outcome => ({ stop: null, exitCode: result.exitCode, unheard: null }),
            ),
            Effect.catchTag('SandboxCallFailed', (error) =>
              Effect.succeed<Outcome>({ stop: null, exitCode: null, unheard: error.problem }),
            ),
          ),
          Deferred.await(session.stopSignal).pipe(
            Effect.map((reason): Outcome => ({ stop: reason, exitCode: null, unheard: null })),
          ),
        );
        let exitCode = outcome.exitCode;
        // A takeover stopped before its host said `ready` says no end.
        if (outcome.stop !== null && takeover !== null && !session.ready) {
          yield* log.info(`session ${sessionId}: stopping its takeover (${outcome.stop.kind})`, {
            sessionId,
          });
          return yield* takeoverStoppedEarly(session, outcome.stop);
        }
        if (outcome.stop !== null) {
          yield* log.info(`session ${sessionId}: stopping its sandbox (${outcome.stop.kind})`, {
            sessionId,
          });
          // A ready host is asked to finish first, so its record is done before the provider's
          // stop, which may end it at once: for the cell's stop and the lifetime cap. A failed
          // session's sandbox is stopped now, and so is one the backstop after an `exit` line
          // stops (`exit-line`), whose host is ending by itself. A host that said `exit` and is
          // stopped another way is asked all the same; its `record-done` came before its `exit`
          // line, so the wait for it ends at once.
          const stop = outcome.stop.kind;
          if (session.ready && (stop === 'cell' || stop === 'lifetime')) {
            yield* finishHost(
              session,
              sandbox,
              attempt(() => command.wait()).pipe(Effect.ignore),
              hostFinishGrace,
            );
          }
          // A sandbox that did not stop may run its command on, and a session whose end is said
          // needs no exit code: neither is waited for.
          const stopped = yield* stopSandbox(session);
          exitCode =
            stopped && !session.ended
              ? yield* attempt(() => command.wait()).pipe(
                  Effect.map((result): number | null => result.exitCode),
                  Effect.timeoutOrElse({
                    duration: STOPPED_COMMAND_WAIT,
                    orElse: () => Effect.succeed(null),
                  }),
                  Effect.catchTag('SandboxCallFailed', () => Effect.succeed(null)),
                )
              : null;
        }

        // All of the command's output has arrived by now: read the rest, then say the end.
        session.ending = true;
        Queue.endUnsafe(chunks);
        yield* Fiber.join(reading);
        // A takeover's follow that ended before its host said `ready` (an older template's
        // missing script, a host gone): no end is said.
        if (takeover !== null && !session.ready) {
          return yield* cannotTakeOver(session, outcome.unheard ?? followEnd(exitCode));
        }
        yield* endRecord(session);
        const reason = outcome.stop;
        if (reason?.kind === 'failed') return yield* failedWith(session, reason.error);
        if (outcome.unheard !== null) {
          yield* failedWith(session, outcome.unheard);
        } else {
          yield* send(
            session,
            updateForExit(sessionId, {
              exitCode,
              sawExitLine: session.sawExitLine,
              stoppedByRunner: reason !== null,
              lastStderrLine: stderr.lastLine(),
              ready: session.ready,
              stopRequested: reason?.kind === 'cell',
            }),
          );
        }
        // An end the runner did not make is no proof the host ended: the runner that took the
        // session over from this one, cut off, connects to the follow socket, and the host hands it
        // a takeover's lines; and a handle that failed (a stream reset, as a network that went
        // away resets it) says nothing of the sandbox, ready or not, once its id was said (another
        // runner may take it over then). So the sandbox is stopped then only once the cell took the
        // end said, which it takes from the lease's holder alone.
        const endUnproven =
          (takeover !== null && session.ready) || (outcome.unheard !== null && session.sandboxSaid);
        if (reason === null && endUnproven) yield* untilEndTaken(sessionId);
      }).pipe(
        Effect.catchTag('SandboxCallFailed', (error) => failedOrUnsaid(session, error.problem)),
        Effect.catchDefect((defect) =>
          log
            .error(`session ${sessionId}: ${messageOf(defect)}`, { sessionId, err: defect })
            .pipe(Effect.andThen(failedOrUnsaid(session, COULD_NOT_RUN))),
        ),
      );
      // Letting the session go cuts its path short wherever it is (a provider's call it waits for
      // runs on, and a sandbox it makes is left running): nothing more is read, renewed or said.
      return Effect.raceFirst(running, Deferred.await(session.abandonSignal)).pipe(
        Effect.ensuring(
          Effect.gen(function* () {
            // An end is always said, and the sandbox's stop always asked for, whatever happened
            // above (unless it was asked for already), but for a session let go, left, or taken
            // over and unable to run: its command is let go of instead, never killed.
            yield* failedOrUnsaid(session, COULD_NOT_RUN);
            yield* endRecord(session);
            yield* stopSandbox(session);
            if (session.abandoned || session.unsaid !== null) yield* letCommandGo(session);
            if (session.unsaid === 'leave') yield* stopUnsaidSandbox(session);
            held.delete(sessionId);
            remember(over, sessionId, true);
            if (session.unsaid !== null) remember(unsaidEnds, sessionId, session.unsaid);
            yield* log.info(`session ${sessionId}: ended`, { sessionId });
            yield* Deferred.succeed(session.done, true);
          }),
        ),
      );
    };

    /** Says a session's end that no start made a sandbox for, its path over at once. */
    const endedUnstarted = (sessionId: string, error: string): Effect.Effect<void> =>
      Effect.suspend(() => {
        remember(over, sessionId, true);
        return options.say(sessionId, {
          type: 'session.update',
          sessionId,
          status: 'failed',
          error,
        });
      });

    /**
     * Lets the session go (`abandon`) or leaves it as the runner stops (`leaveAll`, `left`): it is
     * read no more, its record's copy is dropped with no word to the cell (one left keeps sending a
     * seal on its way), and its path is cut short (`runSession`), which lets go of its command and
     * stops nothing. One left whose end was not
     * said ends unsaid (`leave`), its lease to run out at the cell, which offers it to another
     * runner.
     */
    const letGo = (session: Held, left: boolean): Effect.Effect<void> =>
      Effect.gen(function* () {
        if (session.abandoned) return;
        const { sessionId } = session.start;
        session.abandoned = true;
        session.recordEnded = true;
        if (left && !session.ended && session.unsaid === null) session.unsaid = 'leave';
        const sandbox = session.sandbox;
        const to = left ? 'left for another runner to take over' : 'let go to another runner';
        yield* log.info(
          sandbox === null
            ? `session ${sessionId}: ${to} before its sandbox was made`
            : `session ${sessionId}: ${to}; its sandbox ${sandbox.id} is left running`,
          { sessionId },
        );
        // A seal on its way goes on as the runner stops, so the cell holds the copy sealed.
        yield* left
          ? options.records.leave(
              sessionId,
              'its session was left for another runner as this one stops',
            )
          : options.records.drop(sessionId, 'its session was let go to another runner');
        yield* Deferred.succeed(session.abandonSignal, undefined);
      });

    /**
     * Forgets what was remembered of a session's path before (that it is over, and how it said no
     * end): it is claimed again, so neither stands for the new lease.
     */
    const forgetPathBefore = (sessionId: string): void => {
      over.delete(sessionId);
      unsaidEnds.delete(sessionId);
    };

    /**
     * Holds a claimed session, its start or its takeover begun: from here to `held.set` nothing
     * yields, so no ask about the session falls between them. Null when its path is over at once.
     */
    const holdFrom = (claim: SessionClaim, takeover: Takeover | null): Effect.Effect<Held | null> =>
      Effect.gen(function* () {
        const { start } = claim;
        const { sessionId } = start;
        const asked = early.get(sessionId);
        early.delete(sessionId);
        forgetPathBefore(sessionId);
        const what = takeover === null ? 'its start' : 'its takeover';
        if (asked?.abandoned === true) {
          remember(over, sessionId, true);
          yield* log.info(`session ${sessionId}: let go before ${what} began; nothing is started`, {
            sessionId,
          });
          return null;
        }
        if (stopping) {
          remember(over, sessionId, true);
          if (takeover === null) {
            yield* endedUnstarted(
              sessionId,
              'The runner is stopping, so it started no sandbox for the session.',
            );
            return null;
          }
          // Its sandbox runs on: left, as every session is as the runner stops.
          remember(unsaidEnds, sessionId, 'leave');
          yield* log.info(
            `session ${sessionId}: the runner is stopping, so it is left for another runner to take over`,
            { sessionId },
          );
          return null;
        }
        const failure = asked?.failure ?? null;
        if (failure !== null && takeover === null) {
          yield* endedUnstarted(sessionId, failure);
          yield* log.warn(
            `session ${sessionId}: failed before its start began; nothing is started`,
            {
              sessionId,
            },
          );
          return null;
        }
        if (asked?.stop === true && takeover === null) {
          yield* endedUnstarted(sessionId, STOPPED_BEFORE_READY);
          yield* log.info(
            `session ${sessionId}: stopped before its start began; nothing is started`,
            { sessionId },
          );
          return null;
        }
        // With no repository there is no token, whatever came; a fresh one that came first is
        // newer than the claim's.
        const freshToken = start.repository === undefined ? null : (asked?.gitToken ?? null);
        const session: Held = {
          start,
          modelKey: claim.modelKey,
          takeover,
          copiesRecord: takeover === null || takeover.copy !== null,
          gitToken:
            start.repository === undefined ? null : (freshToken ?? claim.gitToken?.token ?? null),
          tokenFileBegun: false,
          tokenWrites: Semaphore.makeUnsafe(1),
          stopSignal: Deferred.makeUnsafe<StopReason>(),
          abandonSignal: Deferred.makeUnsafe<void>(),
          abandoned: false,
          unsaid: null,
          done: Deferred.makeUnsafe<boolean>(),
          sandbox: null,
          creating: null,
          sandboxSaid: false,
          command: null,
          stopAsked: false,
          ended: false,
          ready: false,
          ending: false,
          sawExitLine: false,
          hostPort: null,
          capAtMs: null,
          linksAsked: new Set(),
          recordEnded: false,
          recordDone: Deferred.makeUnsafe<void>(),
        };
        held.set(sessionId, session);
        // A takeover the cell stopped before it began: its sandbox is stopped once attached.
        if (asked?.stop === true) yield* Deferred.succeed(session.stopSignal, { kind: 'cell' });
        if (failure !== null) {
          yield* Deferred.succeed(session.stopSignal, { kind: 'failed', error: failure });
        }
        return session;
      });

    const sessions: SandboxSessions = {
      start: Effect.fn('SandboxSessions.start')(function* (claim: SessionClaim) {
        const { start } = claim;
        const { sessionId } = start;
        if (held.has(sessionId)) {
          return yield* log.warn(`session ${sessionId}: started already; the start is ignored`, {
            sessionId,
          });
        }
        const session = yield* holdFrom(claim, null);
        if (session === null) return;
        yield* log.info(
          `session ${sessionId}: starting (${start.harness}, ${start.repository ?? 'no repository'})`,
          { sessionId },
        );
        yield* runSession(session).pipe(Effect.forkDetach);
      }),
      takeOver: Effect.fn('SandboxSessions.takeOver')(function* (
        claim: SessionClaim & { readonly takeover: Takeover },
      ) {
        const { start, takeover } = claim;
        const { sessionId } = start;
        if (held.has(sessionId)) {
          return yield* log.warn(`session ${sessionId}: held already; the takeover is ignored`, {
            sessionId,
          });
        }
        const session = yield* holdFrom(claim, takeover);
        if (session === null) return;
        yield* log.info(
          `session ${sessionId}: taking it over in sandbox ${takeover.sandboxId} (${start.harness}, ${start.repository ?? 'no repository'}, ${takeover.copy === null ? 'its record sealed' : `its record from message ${takeover.copy.held}`})`,
          { sessionId },
        );
        yield* runSession(session).pipe(Effect.forkDetach);
      }),
      stop: Effect.fn('SandboxSessions.stop')(function* (sessionId: string) {
        const session = held.get(sessionId);
        if (session === undefined) {
          // Its start has not begun: it makes no sandbox, and says so.
          if (!over.has(sessionId)) earlyOf(sessionId).stop = true;
          return;
        }
        yield* Deferred.succeed(session.stopSignal, { kind: 'cell' });
        yield* Deferred.await(session.done);
      }),
      fail: Effect.fn('SandboxSessions.fail')(function* (sessionId: string, error: string) {
        const session = held.get(sessionId);
        if (session === undefined) {
          // Its start has not begun: it makes no sandbox, and says this failure.
          if (!over.has(sessionId)) earlyOf(sessionId).failure = error;
          return;
        }
        // The first reason to stop wins: a stop already under way stays as it is.
        yield* Deferred.succeed(session.stopSignal, { kind: 'failed', error });
      }),
      abandon: Effect.fn('SandboxSessions.abandon')(function* (sessionId: string) {
        const session = held.get(sessionId);
        if (session === undefined) {
          // Its start has not begun: it starts nothing. A copy of a session whose path is over
          // (its seal not yet answered) is another runner's too.
          if (!over.has(sessionId)) earlyOf(sessionId).abandoned = true;
          return yield* options.records.drop(sessionId);
        }
        yield* letGo(session, false);
        yield* Deferred.await(session.done);
      }),
      writeGitToken: Effect.fn('SandboxSessions.writeGitToken')(function* (
        sessionId: string,
        token: string,
      ) {
        const session = held.get(sessionId);
        if (session === undefined) {
          // Its start has not begun: it writes this one instead of its claim's.
          if (!over.has(sessionId)) earlyOf(sessionId).gitToken = token;
          return;
        }
        if (session.start.repository === undefined) {
          return yield* log.warn(
            `session ${sessionId} has no repository: a git token is not written`,
            { sessionId },
          );
        }
        // A session whose end is said, whose sandbox is stopping, or let go, needs none.
        if (session.ended || session.stopAsked || session.abandoned || session.unsaid !== null) {
          return;
        }
        session.gitToken = token;
        // Its start or its takeover has not begun the token's file: it writes the newest then.
        const sandbox = session.sandbox;
        if (!session.tokenFileBegun || sandbox === null) return;
        yield* writeFreshToken(session, sandbox);
      }),
      leaveAll: Effect.gen(function* () {
        stopping = true;
        const nowMs = yield* Clock.currentTimeMillis;
        yield* Deferred.succeed(leaveDeadline, nowMs + Duration.toMillis(leaveTimeout));
        const all = [...held.values()];
        yield* Effect.forEach(all, (session) => letGo(session, true), { discard: true });
        yield* Effect.forEach(all, (session) => Deferred.await(session.done), {
          discard: true,
          concurrency: 'unbounded',
        });
      }),
      settled: (sessionId) => {
        // Held from its start until its path's last step: its command's last line read and its
        // record ended (or no command ran). One let go is read no more.
        const session = held.get(sessionId);
        return session === undefined || session.abandoned;
      },
      endsUnsaid: (sessionId) => (held.has(sessionId) ? null : (unsaidEnds.get(sessionId) ?? null)),
      claimed: (sessionId) => {
        // A session claimed again while its path here is still under way keeps it: the work
        // claims none whose path is not `settled`, so this is the old path's memory alone.
        if (!held.has(sessionId)) forgetPathBefore(sessionId);
      },
    };
    return sessions;
  });
