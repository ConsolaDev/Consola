/**
 * The runner's sessions: each session the work claims from the shared pool (`work.ts`) becomes a
 * sandbox, made through `@consola/sandbox`'s interface from the `consola-session` template, whose
 * start script clones the repository and runs the session's host, `consola-host session`
 * (`AGENTS.md`). The claim brings what the sandbox is given: the workspace's model key, in its
 * variables, and the session's git token, written to its file before the start script runs and
 * again whenever the work hands a fresh one in (`writeGitToken`). The sandbox's id is said right
 * after it is made, so a runner that takes the session over can find it. What the session's host
 * prints on stdout becomes the session's updates (`runnerDecisions.ts`), said through the work's
 * update sender, but its record's lines, which go to that session's own copy (`recordCopies.ts`),
 * sealed once the command's lines are all read; how its command ends becomes the session's end,
 * said once. Every sandbox is stopped: on the
 * cell's stop, after the host's `exit` line and a grace, at the lifetime cap (a stop's length
 * before it), when the command ends, as soon as the session's end is said while its command runs
 * on (a failed clone), and when the runner stops (`stopAll`). And its provider stops it should
 * the runner not: each sandbox is leased for `SANDBOX_LEASE_SECONDS` and renewed while the runner
 * holds it, never past the cap. A session let go (`abandon`: its lease is another runner's) is
 * the exception: it is read no more, and its sandbox is left running, renewed by no one here.
 * A session is `settled` once its path here is over (its command's last line read, its record
 * ended) or it was let go: the work lets its lease go, and forgets its secrets, only then, since
 * its end can be said while its command still runs.
 */
import {
  isHostHeaders,
  isHostUrl,
  readSessionLine,
  SESSION_TEMPLATE,
} from '@consola/runner-protocol';
import type {
  Harness,
  SandboxLinkReport,
  SessionClaim,
  SessionStart,
  SessionUpdate,
} from '@consola/runner-protocol';
import type { Sandbox, Sandboxes } from '@consola/sandbox';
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
  SESSION_START_ARGV,
  StderrTail,
  STOPPED_BEFORE_READY,
  sandboxEnvFor,
  sandboxLifetimeSeconds,
  sandboxLinkRefusal,
  scrubSecrets,
  scrubUpdate,
  updateForExit,
  updateForLine,
} from '../core/runnerDecisions.ts';
import { isRecordLine, recordLineProblem } from '../core/recordCopies.ts';
import type { SessionSecrets } from '../core/sessionSecrets.ts';
import type { RecordCopier } from './recordCopies.ts';
import type { SandboxSessions, Say } from './work.ts';

/**
 * How long after the host's `exit` line the runner stops the sandbox itself, should the host not
 * have ended: longer than the 15 seconds the host takes at most to stop (`@consola/host`'s
 * `runHostProcess`).
 */
export const EXIT_LINE_GRACE = Duration.seconds(30);

/**
 * How long the runner waits for a command to end once it has stopped its sandbox, and no later
 * than the shutdown's bound once the runner is stopping.
 */
const STOPPED_COMMAND_WAIT = Duration.seconds(10);

/**
 * How long the runner waits, once it has asked a ready session's host to finish
 * (`SESSION_FINISH_ARGV`), for the host's `record-done` or its command's end before it stops the
 * sandbox: over the host's own end of its record (8 s, `@consola/host`'s `RECORD_CATCH_UP`: its
 * thread's stop and the catch-up), under its shutdown grace (15 s). A provider's stop may end the host at once (E2B destroys the sandbox),
 * and a host that never printed `record-done` leaves its record sealed `unfinished`.
 */
export const HOST_FINISH_GRACE = Duration.seconds(10);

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
 * begins this long, and `HOST_FINISH_GRACE` more, before it (40 s), so the host's finish and the
 * stop come before the provider's own and are over by the cap (`lifetimeStopAfterMs`).
 */
export const SANDBOX_STOP_TIMEOUT = Duration.seconds(30);

/**
 * How long, from the moment the runner began stopping, a sandbox's `stop` and the wait for its
 * command may take, however late each of them begins: well inside the runner's 15 s shutdown grace
 * (`runRunnerProcess`), so the ends said and the seals sent by then can be taken, and the leases
 * let go, before the runner stops waiting for them (13 s, `SHUTDOWN_RELEASE_BY` in `bin.ts`), and
 * the process exits on its own. Every end is said before this wait.
 */
export const SHUTDOWN_STOP_TIMEOUT = Duration.seconds(10);

/** How many times a sandbox's stop is asked, a failed one again after a doubling backoff. */
export const STOP_ATTEMPTS = 3;
const STOP_RETRY_BACKOFF = Duration.millis(500);

/**
 * How many sessions the runner remembers having ended here, and how many asks it keeps for a
 * session whose start has not begun (a stop, an abandon, a fresh token), each the oldest let go
 * past it: the work forks a session's start, so its other asks can come first, and an ask about a
 * session whose path is over must not wait for a start that never comes.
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
  /**
   * `HOST_FINISH_GRACE` unless a test shortens it; part of the lifetime stop's lead too. Once the
   * runner begins to stop, a finish ends by half the shutdown's bound (`shutdownStopTimeout`).
   */
  readonly hostFinishGrace?: Duration.Input;
  /** `SHUTDOWN_STOP_TIMEOUT` unless a test shortens it. */
  readonly shutdownStopTimeout?: Duration.Input;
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
   * not read, which ends what the copy takes; its end, once every line is read, which seals it;
   * and its drop, when the session is let go.
   */
  readonly records: Pick<RecordCopier, 'take' | 'broken' | 'end' | 'drop'>;
  /** A line for the runner's log. Scrubbed of the secrets, and never the environment. */
  readonly log: (message: string) => Effect.Effect<void>;
};

/** A call on a sandbox failed; `problem` is its message (the provider's own, for `provider`). */
class SandboxCallFailed extends Schema.TaggedError<SandboxCallFailed>()('SandboxCallFailed', {
  problem: Schema.String,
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
    catch: (error) => new SandboxCallFailed({ problem: messageOf(error) }),
  });

/** Why the runner stops a session's sandbox, the first to come. */
type StopReason =
  /** `ended`: the session's end was said while its command ran on (a failed clone, say). */
  | { readonly kind: 'cell' | 'lifetime' | 'exit-line' | 'shutdown' | 'ended' }
  /** Something the runner needs failed (exposing the port): the session fails with `error`. */
  | { readonly kind: 'failed'; readonly error: string };

type Held = {
  readonly start: SessionStart;
  /** The workspace's model key its claim brought, for its sandbox's variables. */
  readonly modelKey: string;
  /**
   * The newest git token the session was given (its claim's, or a fresher one the work handed in),
   * or null with no repository: what its token file holds once written.
   */
  gitToken: string | null;
  /** Its start began writing the token's file: a fresh token is written from then on, not kept. */
  tokenFileBegun: boolean;
  /** One token write at a time, each writing the newest it holds, so the newest lands last. */
  readonly tokenWrites: Semaphore.Semaphore;
  readonly stopSignal: Deferred.Deferred<StopReason>;
  /** Done once the session is let go (`abandon`): its path ends there, saying nothing. */
  readonly abandonSignal: Deferred.Deferred<void>;
  /** Let go: nothing more of it is read, said, copied, renewed or stopped. */
  abandoned: boolean;
  /** Done once the session's end is said and its sandbox stopped, or it is let go. */
  readonly done: Deferred.Deferred<boolean>;
  sandbox: Sandbox | null;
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
    /** Set once `stopAll` began: a start after it would make a sandbox nothing stops. */
    let stopping = false;
    /**
     * Set once `stopAll` began, to `shutdownStopTimeout` after that moment (epoch milliseconds):
     * every sandbox's stop, and every wait for a command, ends by then.
     */
    const shutdownDeadline = Deferred.makeUnsafe<number>();
    const exitLineGrace = options.exitLineGrace ?? EXIT_LINE_GRACE;
    const stopTimeout = options.stopTimeout ?? SANDBOX_STOP_TIMEOUT;
    const hostFinishGrace = options.hostFinishGrace ?? HOST_FINISH_GRACE;
    const shutdownStopTimeout = options.shutdownStopTimeout ?? SHUTDOWN_STOP_TIMEOUT;
    const callTimeout = options.callTimeout ?? SANDBOX_CALL_TIMEOUT;
    const leaseRenewEvery =
      options.leaseRenewEvery ?? Duration.seconds(SANDBOX_LEASE_RENEW_SECONDS);
    /** A provider that renews a lifetime leases its sandboxes; any other gets the whole cap. */
    const keepAlive = options.sandboxes.keepAlive;
    const leaseSeconds = keepAlive === undefined ? null : SANDBOX_LEASE_SECONDS;
    const { secrets } = options;
    const log = (message: string) => options.log(scrubSecrets(message, secrets.values()));

    /** What was asked about `sessionId` before its start, made on the first ask. */
    const earlyOf = (sessionId: string): Early => {
      const found = early.get(sessionId);
      if (found !== undefined) return found;
      const made: Early = { stop: false, abandoned: false, gitToken: null };
      remember(early, sessionId, made);
      return made;
    };

    /** Returns at the shutdown's deadline, once the runner began stopping; never before. */
    const untilShutdownDeadline = Deferred.await(shutdownDeadline).pipe(
      Effect.flatMap((deadline) =>
        Effect.flatMap(Clock.currentTimeMillis, (nowMs) =>
          Effect.sleep(Duration.millis(Math.max(0, deadline - nowMs))),
        ),
      ),
    );

    /**
     * Returns once the first half of the shutdown's bound has passed, once the runner began
     * stopping; never before. A host's finish ends by then, leaving the rest to the stops.
     */
    const untilShutdownFinishEnds = Deferred.await(shutdownDeadline).pipe(
      Effect.flatMap((deadline) =>
        Effect.flatMap(Clock.currentTimeMillis, (nowMs) =>
          Effect.sleep(
            Duration.millis(
              Math.max(0, deadline - Duration.toMillis(shutdownStopTimeout) / 2 - nowMs),
            ),
          ),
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
     * Says `update` about the session, unless its end was said or it was let go; an end is said
     * once. An end said while the session's command still runs stops its sandbox: once its end is
     * taken the work lets its lease go, and nothing would ask for that stop.
     */
    const send = (session: Held, update: SessionUpdate): Effect.Effect<void> =>
      Effect.suspend(() => {
        if (session.ended || session.abandoned) return Effect.void;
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
     * Stops the session's sandbox, once per session: a stop that fails is asked again, up to
     * `STOP_ATTEMPTS` times, each failure logged with its reason. All of it within `stopTimeout`,
     * and by the shutdown's deadline (`shutdownStopTimeout` after the runner began stopping, so
     * a stop that begins late gets what is left), whichever ends first; past it the session goes
     * on to say its end. Answers whether the sandbox stopped. A session let go is never stopped:
     * its sandbox is another runner's.
     */
    const stopSandbox = (session: Held): Effect.Effect<boolean> => {
      const sandbox = session.sandbox;
      if (sandbox === null || session.stopAsked || session.abandoned) return Effect.succeed(false);
      session.stopAsked = true;
      const { sessionId } = session.start;
      const asking = Effect.gen(function* () {
        for (let asked = 1; ; asked += 1) {
          if (session.abandoned) return false;
          const problem = yield* attempt(() => sandbox.stop()).pipe(
            Effect.as(null),
            Effect.catchTag('SandboxCallFailed', (error) => Effect.succeed(error.problem)),
          );
          if (problem === null) return true;
          yield* log(
            `session ${sessionId}: its sandbox did not stop (attempt ${asked} of ${STOP_ATTEMPTS}): ${problem}`,
          );
          if (asked >= STOP_ATTEMPTS) return false;
          yield* Effect.sleep(Duration.times(STOP_RETRY_BACKOFF, 2 ** (asked - 1)));
        }
      });
      const outOfTime = (within: string) =>
        log(
          `session ${sessionId}: its sandbox did not stop ${within}; the runner goes on without it`,
        ).pipe(Effect.as(false));
      return Effect.raceFirst(
        asking,
        untilShutdownDeadline.pipe(
          Effect.andThen(
            outOfTime(`within ${Duration.toSeconds(shutdownStopTimeout)} s of the runner stopping`),
          ),
        ),
      ).pipe(
        Effect.timeoutOrElse({
          duration: stopTimeout,
          orElse: () => outOfTime(`within ${Duration.toSeconds(stopTimeout)} s`),
        }),
      );
    };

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
            log(`session ${sessionId}: its host was not asked to finish: ${error.problem}`).pipe(
              Effect.as(null),
            ),
          ),
        );
        if (asked !== 0) {
          if (asked !== null) {
            yield* log(
              `session ${sessionId}: its host was not asked to finish (exit ${asked}); its sandbox is stopped now`,
            );
          }
          return;
        }
        yield* Effect.raceFirst(Deferred.await(session.recordDone), ended);
      }).pipe(
        Effect.timeoutOrElse({
          duration: grace,
          orElse: () =>
            log(
              `session ${sessionId}: its host did not finish within ${seconds} s; its sandbox is stopped anyway`,
            ),
        }),
        // The runner stopping cuts a finish short, so the stops keep the rest of its bound.
        (finishing) =>
          Effect.raceFirst(
            finishing,
            untilShutdownFinishEnds.pipe(
              Effect.andThen(
                log(
                  `session ${sessionId}: the runner is stopping, so its host's finish is cut short`,
                ),
              ),
            ),
          ),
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
            ? log(`session ${session.start.sessionId}: port ${port} not exposed: ${error}`)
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
        // The headers are the sandbox's credential: they go to the cell, never to a log.
        yield* send(session, {
          type: 'session.update',
          sessionId: session.start.sessionId,
          status: 'running',
          hostUrl: exposed.url,
          hostHeaders: exposed.headers,
        });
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
          return log(`session ${sessionId}: port ${port} has no link: ${refusal}`);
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
            log(`session ${sessionId}: port ${port} has no link: ${error.problem}`).pipe(
              Effect.as(null),
            ),
          ),
        );
        if (exposed === null || session.capAtMs === null) return;
        if (!isHostUrl(exposed.url) || !isHostHeaders(exposed.headers)) {
          return yield* log(
            `session ${sessionId}: port ${port} has no link: the sandbox exposed it at an address or with headers the cell does not take`,
          );
        }
        const link: SandboxLinkReport = {
          port,
          url: exposed.url,
          headers: exposed.headers,
          endsBy: Math.floor(session.capAtMs / 1000),
        };
        // The headers are the sandbox's credential: they go to the cell, never to a log.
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
     * takes nothing more of its record, and is sealed `copy-fell-behind`. No `record-done` would
     * be taken now, so a stop that asked the host to finish waits for none.
     */
    const recordLineBroken = (session: Held, reason: string): Effect.Effect<void> =>
      Effect.suspend(() =>
        session.abandoned || session.recordEnded
          ? Effect.void
          : options.records
              .broken(session.start.sessionId, reason)
              .pipe(Effect.andThen(Deferred.succeed(session.recordDone, undefined))),
      );

    const onLine = (session: Held, sandbox: Sandbox, text: string): Effect.Effect<void> =>
      Effect.suspend(() => {
        // A session let go is another runner's to read.
        if (session.abandoned) return Effect.void;
        const read = readSessionLine(text);
        // A record's line goes to this sandbox's own session's copy, whatever it says.
        if (read.kind === 'host' && isRecordLine(read.line)) {
          if (session.recordEnded) return Effect.void;
          const taken = options.records.take(session.start.sessionId, read.line);
          // The host's last word on its record: a stop that asked it to finish may go on.
          return read.line.type === 'record-done'
            ? taken.pipe(Effect.andThen(Deferred.succeed(session.recordDone, undefined)))
            : taken;
        }
        // A record line it cannot read: the copy takes nothing after it, so no later line reads as
        // if none were missing. Any other line is not judged: the start script and the agent print
        // what they like.
        if (text.startsWith(RECORD_LINE_START)) {
          return recordLineBroken(session, recordLineProblem(text) ?? 'it could not be read');
        }
        // The start script prints it before the host runs, never after the host said `ready`.
        if (read.kind === 'clone-failed' && session.ready) {
          return log(
            `session ${session.start.sessionId}: a clone-failed line after ready, ignored`,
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
     * Renews the lease of the session's sandbox every `leaseRenewEvery` (never past the cap,
     * `capAtMs`) until the runner asks it to stop or lets the session go. Each renewal is a fiber
     * of its own, so one that hangs (up to `callTimeout`) never holds back the next: they are
     * asked at a fixed rate, and the lease runs out only after three in a row fail. A renewal that
     * fails is logged.
     */
    const renewLease = (session: Held, sandbox: Sandbox, capAtMs: number): Effect.Effect<void> =>
      Effect.gen(function* () {
        if (keepAlive === undefined) return;
        const { sessionId } = session.start;
        while (true) {
          yield* Effect.sleep(leaseRenewEvery);
          if (session.stopAsked || session.abandoned) return;
          if (yield* Deferred.isDone(session.stopSignal)) return;
          const nowMs = yield* Clock.currentTimeMillis;
          const seconds = sandboxLifetimeSeconds(capAtMs - nowMs, leaseSeconds);
          yield* withinCallTimeout(
            () => keepAlive.renew(sandbox, seconds),
            `it did not answer ${withinCallTimeoutText}`,
          ).pipe(
            Effect.catchTag('SandboxCallFailed', (error) =>
              log(`session ${sessionId}: its sandbox's lease was not renewed: ${error.problem}`),
            ),
            Effect.forkChild,
          );
        }
      });

    /**
     * Says the end of a session stopped before its start script ran (the cell's stop, the runner
     * stopping), or its failure, and answers whether there was such a stop.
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

    const runSession = (session: Held): Effect.Effect<void> => {
      const { sessionId } = session.start;
      const running = Effect.gen(function* () {
        const refusal = harnessRefusal(options.harnesses, session.start.harness);
        if (refusal !== null) return yield* failedWith(session, refusal);
        const maxLifetimeMs = Duration.toMillis(options.maxLifetime);
        const capAtMs = (yield* Clock.currentTimeMillis) + maxLifetimeMs;
        session.capAtMs = capAtMs;
        // The runner's own stop comes first, so the session ends `stopped`, never as a sandbox
        // its provider ended at the cap.
        yield* Effect.sleep(
          Duration.millis(
            lifetimeStopAfterMs(
              maxLifetimeMs,
              Duration.toMillis(stopTimeout) + Duration.toMillis(hostFinishGrace),
            ),
          ),
        ).pipe(
          Effect.andThen(Deferred.succeed(session.stopSignal, { kind: 'lifetime' })),
          Effect.forkChild,
        );
        // Its provider's own stop: the lease, renewed below, never past the cap.
        const lifetimeSeconds = sandboxLifetimeSeconds(
          capAtMs - (yield* Clock.currentTimeMillis),
          leaseSeconds,
        );
        const sandbox = yield* withinCallTimeout(
          () =>
            options.sandboxes.create({
              template: options.template ?? SESSION_TEMPLATE,
              // The claim's model key, and never a token: with a repository, the file it is in.
              env: sandboxEnvFor(session.start, session.modelKey, options.idleMinutes),
              // No `publicPorts`: the sandbox's ports stay locked to the provider's credential,
              // which `ready` reports with the host's address, and the session gateway adds for
              // the browser (Linear: "10.5 A session gateway: sandboxes stay private, the
              // browser reaches the host through Consola", https://linear.app/consola/issue/CON-105).
              lifetimeSeconds,
            }),
          `The sandbox was not made ${withinCallTimeoutText}.`,
          // Made after all: nothing will use it, and nothing else would stop it.
          (late) =>
            log(
              `session ${sessionId}: its sandbox was made after its create timed out; it is stopped`,
            ).pipe(
              Effect.andThen(attempt(() => late.stop())),
              Effect.catchTag('SandboxCallFailed', (error) =>
                log(`session ${sessionId}: that sandbox did not stop: ${error.problem}`),
              ),
            ),
        );
        session.sandbox = sandbox;
        // Said before anything else about the session, so a runner that takes it over finds it.
        yield* options.say(sessionId, { type: 'session.update', sessionId }, sandbox.id);
        yield* log(`session ${sessionId}: sandbox ${sandbox.id} created`);
        yield* renewLease(session, sandbox, capAtMs).pipe(Effect.forkChild);

        // A stop that came while the sandbox was being made: nothing is written or started.
        if (yield* stoppedAlready(session)) return;

        // An agent run's files and the run itself, and the git token's file, written before the
        // start script reads them.
        const agentRun = session.start.agentRun;
        if (agentRun !== undefined) {
          const files = agentRunFilesFor(agentRun);
          yield* withinCallTimeout(
            () => writeFiles(sandbox, files, stillOurs(session)),
            `The sandbox did not take the agent run's files ${withinCallTimeoutText}.`,
          );
          yield* log(`session ${sessionId}: wrote the agent run's ${files.length} files`);
        }
        if (session.gitToken !== null) {
          // From here a fresh token is written as it comes; before, the start writes the newest.
          session.tokenFileBegun = true;
          yield* writeToken(session, sandbox);
          yield* log(`session ${sessionId}: wrote its git token's file`);
        }

        // A stop that came while they were written: the start script is not run.
        if (yield* stoppedAlready(session)) return;

        const chunks = yield* Queue.unbounded<string, Cause.Done>();
        const stderr = new StderrTail(secrets);
        const command = yield* withinCallTimeout(
          () =>
            sandbox.start({
              argv: [...SESSION_START_ARGV],
              keepOutput: false,
              // A session let go is read no more: its output is another runner's.
              onStdout: (chunk) => {
                if (!session.abandoned) Queue.offerUnsafe(chunks, chunk);
              },
              onStderr: (chunk) => {
                if (!session.abandoned) stderr.push(chunk);
              },
            }),
          `The sandbox did not start the session ${withinCallTimeoutText}.`,
        );
        const reading = yield* readLines(session, sandbox, chunks).pipe(Effect.forkChild);

        const outcome = yield* Effect.raceFirst(
          attempt(() => command.wait()).pipe(
            Effect.map((result) => ({ stop: null, exitCode: result.exitCode })),
          ),
          Deferred.await(session.stopSignal).pipe(
            Effect.map((reason): { stop: StopReason; exitCode: null } => ({
              stop: reason,
              exitCode: null,
            })),
          ),
        );
        let exitCode = outcome.exitCode;
        if (outcome.stop !== null) {
          yield* log(`session ${sessionId}: stopping its sandbox (${outcome.stop.kind})`);
          // The runner stopping: the end goes first, whatever the sandbox's stop then does (the
          // process has its shutdown grace, and no more).
          if (outcome.stop.kind === 'shutdown') {
            yield* send(
              session,
              updateForExit(sessionId, {
                exitCode: null,
                sawExitLine: session.sawExitLine,
                stoppedByRunner: true,
                lastStderrLine: stderr.lastLine(),
                ready: session.ready,
                stopRequested: false,
              }),
            );
          }
          // A ready host is asked to finish first, so its record is done before the provider's
          // stop, which may end it at once: for the cell's stop, the lifetime cap and the
          // runner's shutdown. A failed session's sandbox is stopped now, and so is one the
          // backstop after an `exit` line stops (`exit-line`), whose host is ending by itself.
          // A host that said `exit` and is stopped another way is asked all the same; its
          // `record-done` came before its `exit` line, so the wait for it ends at once.
          const stop = outcome.stop.kind;
          if (session.ready && (stop === 'cell' || stop === 'lifetime' || stop === 'shutdown')) {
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
              ? yield* Effect.raceFirst(
                  attempt(() => command.wait()).pipe(
                    Effect.map((result): number | null => result.exitCode),
                    Effect.timeoutOrElse({
                      duration: STOPPED_COMMAND_WAIT,
                      orElse: () => Effect.succeed(null),
                    }),
                    Effect.catchTag('SandboxCallFailed', () => Effect.succeed(null)),
                  ),
                  untilShutdownDeadline.pipe(Effect.as(null)),
                )
              : null;
        }

        // All of the command's output has arrived by now: read the rest, then say the end.
        session.ending = true;
        Queue.endUnsafe(chunks);
        yield* Fiber.join(reading);
        yield* endRecord(session);
        const reason = outcome.stop;
        if (reason?.kind === 'failed') return yield* failedWith(session, reason.error);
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
      }).pipe(
        Effect.catchTag('SandboxCallFailed', (error) => failedWith(session, error.problem)),
        Effect.catchDefect((defect) =>
          log(`session ${sessionId}: ${messageOf(defect)}`).pipe(
            Effect.andThen(failedWith(session, COULD_NOT_RUN)),
          ),
        ),
      );
      // Letting the session go cuts its path short wherever it is (a provider's call it waits for
      // runs on, and a sandbox it makes is left running): nothing more is read, renewed or said.
      return Effect.raceFirst(running, Deferred.await(session.abandonSignal)).pipe(
        Effect.ensuring(
          Effect.gen(function* () {
            // An end is always said, and the sandbox's stop always asked for, whatever happened
            // above (unless it was asked for already), but for a session let go.
            yield* failedWith(session, COULD_NOT_RUN);
            yield* endRecord(session);
            yield* stopSandbox(session);
            held.delete(sessionId);
            remember(over, sessionId, true);
            yield* log(`session ${sessionId}: ended`);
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

    const sessions: SandboxSessions = {
      start: Effect.fn('SandboxSessions.start')(function* (claim: SessionClaim) {
        const { start } = claim;
        const { sessionId } = start;
        if (held.has(sessionId)) {
          return yield* log(`session ${sessionId}: started already; the start is ignored`);
        }
        // From here to `held.set` nothing yields, so no ask about the session falls between them.
        const asked = early.get(sessionId);
        early.delete(sessionId);
        over.delete(sessionId);
        if (asked?.abandoned === true) {
          remember(over, sessionId, true);
          return yield* log(
            `session ${sessionId}: let go before its start began; nothing is started`,
          );
        }
        if (stopping) {
          return yield* endedUnstarted(
            sessionId,
            'The runner is stopping, so it started no sandbox for the session.',
          );
        }
        if (asked?.stop === true) {
          yield* endedUnstarted(sessionId, STOPPED_BEFORE_READY);
          return yield* log(
            `session ${sessionId}: stopped before its start began; nothing is started`,
          );
        }
        const session: Held = {
          start,
          modelKey: claim.modelKey,
          // With no repository there is no token, whatever came.
          gitToken:
            start.repository === undefined
              ? null
              : (asked?.gitToken ?? claim.gitToken?.token ?? null),
          tokenFileBegun: false,
          tokenWrites: Semaphore.makeUnsafe(1),
          stopSignal: Deferred.makeUnsafe<StopReason>(),
          abandonSignal: Deferred.makeUnsafe<void>(),
          abandoned: false,
          done: Deferred.makeUnsafe<boolean>(),
          sandbox: null,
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
        yield* log(
          `session ${sessionId}: starting (${start.harness}, ${start.repository ?? 'no repository'})`,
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
      abandon: Effect.fn('SandboxSessions.abandon')(function* (sessionId: string) {
        const session = held.get(sessionId);
        if (session === undefined) {
          // Its start has not begun: it starts nothing. A copy of a session whose path is over
          // (its seal not yet answered) is another runner's too.
          if (!over.has(sessionId)) earlyOf(sessionId).abandoned = true;
          return yield* options.records.drop(sessionId);
        }
        if (!session.abandoned) {
          session.abandoned = true;
          session.recordEnded = true;
          yield* log(
            session.sandbox === null
              ? `session ${sessionId}: let go to another runner before its sandbox was made`
              : `session ${sessionId}: let go to another runner; its sandbox ${session.sandbox.id} is left running`,
          );
          yield* options.records.drop(sessionId);
          yield* Deferred.succeed(session.abandonSignal, undefined);
        }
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
          return yield* log(`session ${sessionId} has no repository: a git token is not written`);
        }
        // A session whose end is said, whose sandbox is stopping, or let go, needs none.
        if (session.ended || session.stopAsked || session.abandoned) return;
        session.gitToken = token;
        // Its start has not begun the token's file: it writes the newest then.
        const sandbox = session.sandbox;
        if (!session.tokenFileBegun || sandbox === null) return;
        yield* writeToken(session, sandbox).pipe(
          Effect.flatMap((written) =>
            written ? log(`session ${sessionId}: wrote a fresh git token`) : Effect.void,
          ),
          Effect.catchTag('SandboxCallFailed', (error) =>
            log(`session ${sessionId}: its fresh git token was not written: ${error.problem}`),
          ),
        );
      }),
      stopAll: Effect.gen(function* () {
        stopping = true;
        const nowMs = yield* Clock.currentTimeMillis;
        yield* Deferred.succeed(shutdownDeadline, nowMs + Duration.toMillis(shutdownStopTimeout));
        const all = [...held.values()];
        yield* Effect.forEach(
          all,
          (session) => Deferred.succeed(session.stopSignal, { kind: 'shutdown' }),
          { discard: true },
        );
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
    };
    return sessions;
  });
