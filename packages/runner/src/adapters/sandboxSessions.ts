/**
 * The runner's sessions: each `session.start` the cell sends becomes a sandbox, made through
 * `@consola/sandbox`'s interface from the `consola-session` template, whose start script clones
 * the repository and runs the session's host, `consola-host session` (`AGENTS.md`). What the
 * session's host prints on stdout becomes the cell's `session.update`s (`runnerDecisions.ts`),
 * but its record's lines, which go to that session's own copy (`recordCopies.ts`), sealed once
 * the command's lines are all read; how its command ends becomes the session's end, said once.
 * Every sandbox is stopped: on the
 * cell's stop, after the host's `exit` line and a grace, at the lifetime cap (a stop's length
 * before it), when the command ends, as soon as the session's end is said while its command runs
 * on (a failed clone), and when the runner stops (`stopAll`). And its provider stops it should
 * the runner not: each sandbox is leased for `SANDBOX_LEASE_SECONDS` and renewed while the runner
 * holds it, never past the cap.
 */
import {
  isHostHeaders,
  isHostUrl,
  readSessionLine,
  SESSION_TEMPLATE,
} from '@consola/runner-protocol';
import type {
  AgentRunReport,
  HostHeaders,
  SandboxLinkReport,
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
import * as Stream from 'effect/Stream';
import {
  agentRunFilesFor,
  endOf,
  HostLineBuffer,
  lifetimeStopAfterMs,
  offerRefusal,
  SANDBOX_LEASE_RENEW_SECONDS,
  SANDBOX_LEASE_SECONDS,
  SESSION_FINISH_ARGV,
  SESSION_START_ARGV,
  StderrTail,
  sandboxEnvFor,
  sandboxLifetimeSeconds,
  sandboxLinkRefusal,
  scrubSecrets,
  scrubUpdate,
  updateForExit,
  updateForLine,
} from '../core/runnerDecisions.ts';
import type { RunnerOffer, SandboxSecrets } from '../core/runnerDecisions.ts';
import { isRecordLine } from '../core/recordCopies.ts';
import { makeSessionSecrets } from '../core/sessionSecrets.ts';
import type { RecordCopier } from './recordCopies.ts';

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
 * `exposePort`; E2B's are network calls) before the session is failed. A provider's call cannot
 * be cancelled: a sandbox made after its create timed out is stopped as it arrives.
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
 * command may take, however late each of them begins: under the runner's 15 s shutdown grace
 * (`runRunnerProcess`) less the 3 s the socket's close waits, so the socket closes and the process
 * exits on its own. Every end is said before this wait.
 */
export const SHUTDOWN_STOP_TIMEOUT = Duration.seconds(10);

/** How many times a sandbox's stop is asked, a failed one again after a doubling backoff. */
export const STOP_ATTEMPTS = 3;
const STOP_RETRY_BACKOFF = Duration.millis(500);

/** The runner-held git token as a sandbox's variables (`GIT_TOKEN`, and `GH_TOKEN` for an agent run). */
const legacyTokens = (start: SessionStart, token: string | undefined): Record<string, string> =>
  start.repository === undefined || token === undefined || token === ''
    ? {}
    : { GIT_TOKEN: token, ...(start.agentRun !== undefined ? { GH_TOKEN: token } : {}) };

export type SandboxSessionsOptions = {
  readonly sandboxes: Sandboxes;
  /** The template a session's sandbox is made from: `SESSION_TEMPLATE` unless named. */
  readonly template?: string;
  /** What the runner offers; a start for anything else is failed with no sandbox. */
  readonly offer: RunnerOffer;
  /** What a sandbox is given: the git token and its harness's API key. */
  readonly secrets: SandboxSecrets;
  /** Every secret the runner holds, taken out of whatever it reports or logs. */
  readonly secretValues: readonly string[];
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
  /** Where every update goes: the cell's socket. Each is scrubbed of the secrets first. */
  readonly report: (update: SessionUpdate) => Effect.Effect<void>;
  /**
   * Where a session's record lines go, to its own copy (`recordCopies.ts`), and its end, once
   * every line is read, which seals it.
   */
  readonly records: Pick<RecordCopier, 'take' | 'end'>;
  /** A line for the runner's own log. Scrubbed of the secrets, and never the environment. */
  readonly log: (message: string) => Effect.Effect<void>;
};

/** The sessions a runner holds now, for `hello` and what follows it. */
export type LiveSessions = {
  /** Every session not yet ended: its sandbox is being made, or runs. */
  readonly sessionIds: readonly string[];
  /** What the cell should know of each now: `running` and its address once ready, its title. */
  readonly states: readonly SessionUpdate[];
};

export type SandboxSessions = {
  /** Starts the session's sandbox in the background; a start for a session held is ignored. */
  readonly start: (start: SessionStart) => Effect.Effect<void>;
  /** The cell's stop: stops the session's sandbox, says `stopped`, returns once it has stopped. */
  readonly stop: (sessionId: string) => Effect.Effect<void>;
  readonly live: Effect.Effect<LiveSessions>;
  /** `live`, read now: the cell's socket reads it as it writes `hello`. */
  readonly liveNow: () => LiveSessions;
  /** Stops every sandbox, the runner stopping, and returns once each has stopped. */
  readonly stopAll: Effect.Effect<void>;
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
  readonly stopSignal: Deferred.Deferred<StopReason>;
  /** Done once the session's end is said and its sandbox stopped. */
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
  hostUrl: string | null;
  /** What a request to `hostUrl` carries to reach the host: a locked sandbox's credential. */
  hostHeaders: HostHeaders;
  title: string | null;
  /** An agent run's last report, said again with the session's state after each `hello`. */
  agentRun: AgentRunReport | null;
  /** The port its host serves on, as `ready` named it: no link may name it. */
  hostPort: number | null;
  /** When its sandbox ends at the latest (the lifetime cap), in ms since the epoch. */
  capAtMs: number | null;
  /** The ports a `sandbox-link` line asked for, each once: exposed or under way. */
  readonly linksAsked: Set<number>;
  /** Its links as the cell was told them, said again after each `hello`. */
  readonly links: Map<number, SandboxLinkReport>;
  /** Its record's copy was told the session ended: no line reaches it after. */
  recordEnded: boolean;
  /** Done once its host printed `record-done`: a stop that asked it to finish goes on then. */
  readonly recordDone: Deferred.Deferred<void>;
};

const COULD_NOT_RUN = 'The runner could not run the session.';

/** How many of an agent run's files are written at once: E2B's writes are network calls. */
const FILE_WRITES_AT_ONCE = 8;

/**
 * Writes `files` into `sandbox`, a few at a time; the first that fails rejects, naming its path
 * (an agent run's own, never a secret) with the provider's reason.
 */
const writeFiles = async (
  sandbox: Sandbox,
  files: ReadonlyArray<{ readonly path: string; readonly content: string }>,
): Promise<void> => {
  for (let from = 0; from < files.length; from += FILE_WRITES_AT_ONCE) {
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

export const makeSandboxSessions = (
  options: SandboxSessionsOptions,
): Effect.Effect<SandboxSessions> =>
  Effect.sync(() => {
    const held = new Map<string, Held>();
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
    // Glue until the pool runner's work loop (G4) adds each session's key and tokens at its claim.
    const secretSet = makeSessionSecrets(options.secretValues);
    const log = (message: string) => options.log(scrubSecrets(message, secretSet.values()));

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
     * Says `update` to the cell, unless the session's end was said; an end is said once. An end
     * said while the session's command still runs stops its sandbox: once ended, the session is in
     * no `hello`, so the cell could never ask for that stop.
     */
    const send = (session: Held, update: SessionUpdate): Effect.Effect<void> =>
      Effect.suspend(() => {
        if (session.ended) return Effect.void;
        const isEnd = endOf(update) !== null;
        if (isEnd) session.ended = true;
        if (update.title !== undefined) session.title = update.title;
        if (update.agentRun !== undefined) session.agentRun = update.agentRun;
        const said = options.report(scrubUpdate(update, secretSet.values()));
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

    /**
     * Stops the session's sandbox, once per session: a stop that fails is asked again, up to
     * `STOP_ATTEMPTS` times, each failure logged with its reason. All of it within `stopTimeout`,
     * and by the shutdown's deadline (`shutdownStopTimeout` after the runner began stopping, so
     * a stop that begins late gets what is left), whichever ends first; past it the session goes
     * on to say its end. Answers whether the sandbox stopped.
     */
    const stopSandbox = (session: Held): Effect.Effect<boolean> => {
      const sandbox = session.sandbox;
      if (sandbox === null || session.stopAsked) return Effect.succeed(false);
      session.stopAsked = true;
      const { sessionId } = session.start;
      const asking = Effect.gen(function* () {
        for (let asked = 1; ; asked += 1) {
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
        session.hostUrl = exposed.url;
        session.hostHeaders = exposed.headers;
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
        session.links.set(port, link);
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

    const onLine = (session: Held, sandbox: Sandbox, text: string): Effect.Effect<void> =>
      Effect.suspend(() => {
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

    /** Reads the command's stdout, line by line, until the command has ended and all is read. */
    const readLines = (
      session: Held,
      sandbox: Sandbox,
      chunks: Queue.Queue<string, Cause.Done>,
    ): Effect.Effect<void> =>
      Effect.suspend(() => {
        const lines = new HostLineBuffer();
        return Stream.fromQueue(chunks).pipe(
          Stream.runForEach((chunk) =>
            Effect.forEach(lines.push(chunk), (text) => onLine(session, sandbox, text), {
              discard: true,
            }),
          ),
        );
      });

    /**
     * Renews the lease of the session's sandbox every `leaseRenewEvery` (never past the cap,
     * `capAtMs`) until the runner asks it to stop. Each renewal is a fiber of its own, so one
     * that hangs (up to `callTimeout`) never holds back the next: they are asked at a fixed
     * rate, and the lease runs out only after three in a row fail. A renewal that fails is logged.
     */
    const renewLease = (session: Held, sandbox: Sandbox, capAtMs: number): Effect.Effect<void> =>
      Effect.gen(function* () {
        if (keepAlive === undefined) return;
        const { sessionId } = session.start;
        while (true) {
          yield* Effect.sleep(leaseRenewEvery);
          if (session.stopAsked || (yield* Deferred.isDone(session.stopSignal))) return;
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

    const runSession = (session: Held): Effect.Effect<void> => {
      const { sessionId } = session.start;
      return Effect.gen(function* () {
        const refusal = offerRefusal(options.offer, session.start);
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
              env: {
                ...sandboxEnvFor(
                  session.start,
                  options.secrets.apiKeys[session.start.harness] ?? '',
                  options.idleMinutes,
                ),
                // Glue until the work loop (G4) writes the claim's token to `GIT_TOKEN_FILE`:
                // the runner's own token still goes in the environment, as it did, and only for
                // a session with a repository.
                ...legacyTokens(session.start, options.secrets.gitToken),
              },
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
        yield* log(`session ${sessionId}: sandbox ${sandbox.id} created`);
        yield* renewLease(session, sandbox, capAtMs).pipe(Effect.forkChild);

        // A stop that came while the sandbox was being made: nothing is started in it.
        if (yield* Deferred.isDone(session.stopSignal)) {
          const reason = yield* Deferred.await(session.stopSignal);
          if (reason.kind === 'failed') return yield* failedWith(session, reason.error);
          return yield* send(
            session,
            updateForExit(sessionId, {
              exitCode: null,
              sawExitLine: false,
              stoppedByRunner: true,
              lastStderrLine: null,
              ready: false,
              stopRequested: reason.kind === 'cell',
            }),
          );
        }

        // An agent run's files and the run itself, written before the start script reads them.
        const agentRun = session.start.agentRun;
        if (agentRun !== undefined) {
          const files = agentRunFilesFor(agentRun);
          yield* withinCallTimeout(
            () => writeFiles(sandbox, files),
            `The sandbox did not take the agent run's files ${withinCallTimeoutText}.`,
          );
          yield* log(`session ${sessionId}: wrote the agent run's ${files.length} files`);
        }

        const chunks = yield* Queue.unbounded<string, Cause.Done>();
        const stderr = new StderrTail(secretSet);
        const command = yield* withinCallTimeout(
          () =>
            sandbox.start({
              argv: [...SESSION_START_ARGV],
              keepOutput: false,
              onStdout: (chunk) => {
                Queue.offerUnsafe(chunks, chunk);
              },
              onStderr: (chunk) => stderr.push(chunk),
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
          // The runner stopping: the end goes first, while the socket is open, whatever the
          // sandbox's stop then does (the process has its shutdown grace, and no more).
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
        Effect.ensuring(
          Effect.gen(function* () {
            // An end is always said, and the sandbox's stop always asked for, whatever happened
            // above (unless it was asked for already).
            yield* failedWith(session, COULD_NOT_RUN);
            yield* endRecord(session);
            yield* stopSandbox(session);
            held.delete(sessionId);
            yield* log(`session ${sessionId}: ended`);
            yield* Deferred.succeed(session.done, true);
          }),
        ),
      );
    };

    const liveNow = (): LiveSessions => {
      const open = [...held.values()].filter((session) => !session.ended);
      return {
        sessionIds: open.map((session) => session.start.sessionId),
        states: open.flatMap((session) => {
          const state: SessionUpdate = {
            type: 'session.update',
            sessionId: session.start.sessionId,
          };
          if (session.ready && session.hostUrl !== null) {
            state.status = 'running';
            state.hostUrl = session.hostUrl;
            state.hostHeaders = session.hostHeaders;
          }
          if (session.title !== null) state.title = session.title;
          if (session.agentRun !== null) state.agentRun = session.agentRun;
          // Each link again, after the state that says the session runs.
          const links: SessionUpdate[] =
            state.status === 'running'
              ? [...session.links.values()].map((link) => ({
                  type: 'session.update',
                  sessionId: session.start.sessionId,
                  link,
                }))
              : [];
          return state.status === undefined &&
            state.title === undefined &&
            state.agentRun === undefined
            ? []
            : [scrubUpdate(state, secretSet.values()), ...links];
        }),
      };
    };

    const sessions: SandboxSessions = {
      start: Effect.fn('SandboxSessions.start')(function* (start: SessionStart) {
        if (stopping) {
          return yield* options.report({
            type: 'session.update',
            sessionId: start.sessionId,
            status: 'failed',
            error: 'The runner is stopping, so it started no sandbox for the session.',
          });
        }
        if (held.has(start.sessionId)) {
          return yield* log(`session ${start.sessionId}: started already; the start is ignored`);
        }
        const session: Held = {
          start,
          stopSignal: yield* Deferred.make<StopReason>(),
          done: yield* Deferred.make<boolean>(),
          sandbox: null,
          stopAsked: false,
          ended: false,
          ready: false,
          ending: false,
          sawExitLine: false,
          hostUrl: null,
          hostHeaders: {},
          title: null,
          agentRun: null,
          hostPort: null,
          capAtMs: null,
          linksAsked: new Set(),
          links: new Map(),
          recordEnded: false,
          recordDone: yield* Deferred.make<void>(),
        };
        held.set(start.sessionId, session);
        yield* log(
          `session ${start.sessionId}: starting (${start.harness}, ${start.repository ?? 'no repository'})`,
        );
        yield* runSession(session).pipe(Effect.forkDetach);
      }),
      stop: Effect.fn('SandboxSessions.stop')(function* (sessionId: string) {
        const session = held.get(sessionId);
        if (session === undefined) return;
        yield* Deferred.succeed(session.stopSignal, { kind: 'cell' });
        yield* Deferred.await(session.done);
      }),
      live: Effect.sync(liveNow),
      liveNow,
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
    };
    return sessions;
  });
