// @effect-diagnostics nodeBuiltinImport:off - The wiring reads the command line.
/**
 * `consola-runner`: a pool runner. It calls the cloud API over HTTPS (never a socket), takes the
 * sessions it is offered from the shared pool, and runs each in a sandbox of its own, whose
 * template's start script runs the session's host (`consola-host session`, `@consola/host`), or
 * takes over a session whose runner went away, following its host again in its sandbox. It runs
 * no conversation itself, and holds no workspace's credential: each session receives only a
 * session relay token with its claim, never raw model keys or git tokens.
 *
 *   consola-runner --api-url <https://… | http://127.0.0.1:<port>> [--runner-id <id>]
 *     [--slots <n, default 10>] [--harnesses <claude,codex>]
 *     [--idle-minutes <n, default 10>] [--max-session-minutes <n, default 480>]
 *
 * It prints nothing on stdout: its log goes to stderr, one JSON line per event, scrubbed of its
 * secrets (`runnerLog`). It exits 0 on SIGTERM or SIGINT once it has left its sessions running for
 * another runner to take over, and let go the leases of those that had ended, or left them to the
 * cell's sweep (`SHUTDOWN_RELEASE_BY`); 1, with an error line saying why, when it cannot start,
 * when it fails, or when stopping outlasts its grace. The design is "Cloud · Design: Shared
 * runner pools", https://linear.app/consola/document/cloud-design-shared-runner-pools-fb3d4614cc38.
 */
import { randomUUID } from 'node:crypto';
import { writeSync } from 'node:fs';
import { parseArgs } from 'node:util';
import * as NodeRuntime from '@effect/platform-node/NodeRuntime';
import { createLog, flushTelemetry } from '@consola/logging';
import { sandboxesFrom } from '@consola/sandbox';
import type { SandboxProvider } from '@consola/sandbox';
import * as Cause from 'effect/Cause';
import * as Clock from 'effect/Clock';
import * as Context from 'effect/Context';
import * as Duration from 'effect/Duration';
import * as Effect from 'effect/Effect';
import * as Exit from 'effect/Exit';
import * as Fiber from 'effect/Fiber';
import * as Logger from 'effect/Logger';
import * as Option from 'effect/Option';
import * as Schema from 'effect/Schema';
import type * as Scope from 'effect/Scope';
import { HARNESSES, isHarness, isRunnerId, RUNNER_SLOTS_MAX } from '@consola/runner-protocol';
import type { Harness } from '@consola/runner-protocol';
import { makeCellApi } from './adapters/cellApi.ts';
import { makeRecordCopier } from './adapters/recordCopies.ts';
import { makeSandboxSessions } from './adapters/sandboxSessions.ts';
import { makeUpdateSender, makeWork } from './adapters/work.ts';
import { LeaseBook } from './core/leases.ts';
import { effectLog } from './core/log.ts';
import type { Log } from './core/log.ts';
import {
  apiUrlProblem,
  leftoverVariables,
  safeReason,
  scrubSecrets,
  secretValuesOf,
  sessionTemplateFrom,
} from './core/runnerDecisions.ts';
import { makeSessionSecrets } from './core/sessionSecrets.ts';
import type { SecretSource, SessionSecrets } from './core/sessionSecrets.ts';

/** A session host's idle minutes, unless `--idle-minutes` says (spec §8.2: ten). */
export const DEFAULT_IDLE_MINUTES = 10;
/** The longest a runner lets a session's sandbox run, whatever it does: eight hours. */
export const DEFAULT_MAX_SESSION_MINUTES = 480;

/** How many sessions a runner takes at once, unless `--slots` says. */
export const DEFAULT_SLOTS = 10;
/** The harnesses a runner offers, unless `--harnesses` says. */
export const DEFAULT_HARNESSES: readonly Harness[] = ['claude', 'codex'];

const USAGE = `Usage:
  consola-runner --api-url <https://…, or http://127.0.0.1:<port>> [--runner-id <id>]
    [--slots <n, default ${DEFAULT_SLOTS}, at most ${RUNNER_SLOTS_MAX}>] [--harnesses <${DEFAULT_HARNESSES.join(',')}: the default>]
    [--idle-minutes <n, default ${DEFAULT_IDLE_MINUTES}: the session hosts'>] [--max-session-minutes <n, default ${DEFAULT_MAX_SESSION_MINUTES}>]

  --runner-id names this runner (default runner-<12 hex>, new each start: the lease decides who
  seals a session, so it need not stay the same).
  It reads CONSOLA_RUNNER_SECRET (the pool's secret), E2B_API_KEY (its sandboxes' provider) and
  CONSOLA_SESSION_TEMPLATE (default consola-session). Each session's relay token comes with its
  claim from the API, never raw model keys or git tokens from this environment.`;

/** The command line did not say what to run. `problem` names what is wrong, never a secret. */
export class UsageError extends Schema.TaggedError<UsageError>()('UsageError', {
  problem: Schema.String,
}) {
  override get message(): string {
    return this.problem;
  }
}

/** The runner could not start: a variable that is missing or wrong, or no sandbox provider. */
export class StartFailed extends Schema.TaggedError<StartFailed>()('StartFailed', {
  problem: Schema.String,
}) {
  override get message(): string {
    return this.problem;
  }
}

/**
 * The runner failed while it ran (a defect in its work or its copies). `problem` is what failed,
 * scrubbed of every secret the runner held then.
 */
export class RunnerFailed extends Schema.TaggedError<RunnerFailed>()('RunnerFailed', {
  problem: Schema.String,
}) {
  override get message(): string {
    return this.problem;
  }
}

/** What `consola-runner` was asked to run: its flags, and what it read of its environment. */
export type RunnerArgs = {
  /** The cloud API's origin, checked by `apiUrlProblem`. */
  readonly apiUrl: string;
  readonly runnerId: string;
  /** `CONSOLA_RUNNER_SECRET`, sent in a header only. */
  readonly secret: string;
  /** How many sessions it takes at once. */
  readonly slots: number;
  /** The harnesses it offers, each once. */
  readonly harnesses: readonly Harness[];
  /**
   * The secrets the runner scrubs: its own (`RUNNER_SECRET_VARIABLES`) now, and each held
   * session's relay token and sandbox headers added at its claim and forgotten at its release.
   */
  readonly secrets: SessionSecrets;
  /** A session host's idle minutes. */
  readonly idleMinutes: number;
  /** The lifetime cap of a session's sandbox, in minutes. */
  readonly maxSessionMinutes: number;
  /** The template sessions start from (`CONSOLA_SESSION_TEMPLATE`, else `consola-session`). */
  readonly template: string;
};

/** The runner's environment, as `process.env` holds it. */
export type RunnerEnv = Readonly<Record<string, string | undefined>>;

/** Printable ASCII with no space, as the API asks of `RUNNER_SECRET`: it goes in a header. */
const isHeaderSafe = (value: string): boolean => /^[\x21-\x7e]+$/.test(value);

const positiveMinutes = (value: string | undefined, fallback: number): number | null => {
  const minutes = Number(value ?? fallback);
  return Number.isFinite(minutes) && minutes > 0 ? minutes : null;
};

/**
 * How many milliseconds, at least, a log line waits on a full stderr pipe before what is left of
 * it is dropped.
 */
const STDERR_FULL_WAITS = 1000;
const pause = new Int32Array(new SharedArrayBuffer(4));
const encoder = new TextEncoder();

const isPipeFull = (error: unknown): boolean =>
  error instanceof Error && 'code' in error && error.code === 'EAGAIN';

/**
 * Writes `line` to fd 2, whole, before it returns, so a line said just before `process.exit` is
 * never lost. A non-blocking fd 2 (on macOS, once anything touched `process.stderr`) refuses
 * while its pipe is full: the rest is tried again a millisecond later, `STDERR_FULL_WAITS` times
 * at most. Any other failure (stderr closed) drops the line: there is nowhere left to say it.
 */
const writeStderr = (line: string): void => {
  let rest = encoder.encode(line);
  let waits = 0;
  while (rest.length > 0) {
    try {
      rest = rest.subarray(writeSync(2, rest));
    } catch (error) {
      if (!isPipeFull(error) || waits >= STDERR_FULL_WAITS) return;
      waits += 1;
      Atomics.wait(pause, 0, 0, 1);
    }
  }
};

/**
 * The runner's one log: a JSON line per event on stderr, written synchronously (`writeStderr`),
 * each scrubbed by `@consola/logging` of every value `secrets` holds as it is written (the
 * runner's own, the pool's secret and the E2B key, for good; each held session's relay token and
 * sandbox headers until its release), as it is, URL-encoded and JSON-escaped.
 */
export const runnerLog = (secrets: SecretSource): Log =>
  effectLog(
    createLog({
      service: 'runner',
      secrets: () => secrets.values(),
      destination: { write: writeStderr },
    }),
  );

/** `runner-` and twelve hex digits of a random UUID: a runner that did not choose its name. */
const newRunnerId = (): string => `runner-${randomUUID().replaceAll('-', '').slice(0, 12)}`;

/**
 * Reads its flags (`argv` without node and the script) and its environment. A flag that is wrong
 * is a `UsageError`; a variable that is missing or wrong a `StartFailed`. Neither ever quotes a
 * secret. A variable an earlier runner read (`NO_LONGER_READ`) that is still set (even empty) gets
 * a warning on `log` naming it, never its value, before anything else is decided. `secrets` is the
 * set the runner scrubs, holding the values `env` gives `RUNNER_SECRET_VARIABLES`: the one its log
 * reads, when the caller made the log first.
 */
export const parseRunnerArgs = (
  argv: readonly string[],
  env: RunnerEnv,
  log: Log,
  secrets: SessionSecrets = makeSessionSecrets(secretValuesOf(env)),
): Effect.Effect<RunnerArgs, UsageError | StartFailed> =>
  Effect.gen(function* () {
    const refuse = (problem: string) => Effect.fail(new UsageError({ problem }));
    const startFails = (problem: string) => Effect.fail(new StartFailed({ problem }));
    const parsed = yield* Effect.try({
      try: () =>
        parseArgs({
          args: [...argv],
          strict: true,
          allowPositionals: true,
          options: {
            'api-url': { type: 'string' },
            'runner-id': { type: 'string' },
            slots: { type: 'string' },
            harnesses: { type: 'string' },
            'idle-minutes': { type: 'string' },
            'max-session-minutes': { type: 'string' },
          },
        }),
      catch: (error) =>
        new UsageError({ problem: error instanceof Error ? error.message : String(error) }),
    });
    // Said right after argv parses, so it shows beside any start failure below.
    for (const name of leftoverVariables(env)) {
      yield* log.warn(
        `${name} is set but no longer read: each session reaches models and GitHub through the relay with a session token from the API.`,
      );
    }
    if (parsed.positionals.length > 0) {
      return yield* refuse(`Unexpected argument ${parsed.positionals.join(' ')}.`);
    }
    const values = parsed.values;
    const apiUrl = values['api-url'];
    if (apiUrl === undefined || apiUrl === '') return yield* refuse('--api-url is required.');
    const urlProblem = apiUrlProblem(apiUrl);
    if (urlProblem !== null) return yield* refuse(urlProblem);
    const givenId = values['runner-id'];
    if (givenId !== undefined && !isRunnerId(givenId)) {
      return yield* refuse(
        '--runner-id must be letters, digits, ., _ or -, starting with a letter or digit, 64 at most.',
      );
    }
    const runnerId = givenId ?? newRunnerId();
    const slotsText = values.slots ?? String(DEFAULT_SLOTS);
    const slots = /^[0-9]+$/.test(slotsText) ? Number(slotsText) : 0;
    if (!Number.isSafeInteger(slots) || slots < 1 || slots > RUNNER_SLOTS_MAX) {
      return yield* refuse(`--slots must be a whole number from 1 to ${RUNNER_SLOTS_MAX}.`);
    }
    const harnessNames = (values.harnesses ?? DEFAULT_HARNESSES.join(',')).split(',');
    const unknown = harnessNames.find((name) => !isHarness(name));
    if (unknown !== undefined) {
      return yield* refuse(
        `--harnesses names "${safeReason(unknown)}", which is not a harness (${HARNESSES.join(', ')}).`,
      );
    }
    if (new Set(harnessNames).size !== harnessNames.length) {
      return yield* refuse('--harnesses names a harness twice.');
    }
    const harnesses = harnessNames.filter(isHarness);
    const idleMinutes = positiveMinutes(values['idle-minutes'], DEFAULT_IDLE_MINUTES);
    if (idleMinutes === null) {
      return yield* refuse('--idle-minutes must be a number of minutes above 0.');
    }
    const maxSessionMinutes = positiveMinutes(
      values['max-session-minutes'],
      DEFAULT_MAX_SESSION_MINUTES,
    );
    if (maxSessionMinutes === null) {
      return yield* refuse('--max-session-minutes must be a number of minutes above 0.');
    }

    const secret = env.CONSOLA_RUNNER_SECRET ?? '';
    if (secret === '') {
      return yield* startFails(
        'CONSOLA_RUNNER_SECRET is not set: the runner calls the API with it.',
      );
    }
    if (!isHeaderSafe(secret)) {
      return yield* startFails('CONSOLA_RUNNER_SECRET must be printable characters with no space.');
    }
    const template = sessionTemplateFrom(env);
    if (!template.ok) return yield* startFails(template.problem);
    const args: RunnerArgs = {
      apiUrl,
      runnerId,
      secret,
      slots,
      harnesses,
      secrets,
      idleMinutes,
      maxSessionMinutes,
      template: template.template,
    };
    return args;
  });

/**
 * What the runner does as it begins to stop, whatever stops it (a signal or a failure). Under
 * `runRunnerProcess` it arms the forced exit, `SHUTDOWN_GRACE` later, so stopping that hangs (a
 * sandbox's provider, say) cannot keep the process alive; anywhere else (a test running the
 * runner in its own process) it does nothing.
 */
export const RunnerStopping = Context.Reference<Effect.Effect<void>>(
  '@consola/runner/RunnerStopping',
  { defaultValue: () => Effect.void },
);

/**
 * The sandbox provider a runner starts its sessions on, from its environment, or null when none
 * is configured. A runner with none fails at start, and never falls back to a fake.
 */
export type ProviderFor = (env: RunnerEnv) => Promise<SandboxProvider | null>;

/**
 * Production's provider: E2B (`@consola/sandbox/e2b`), on Consola's account, where the
 * `consola-session` template is built (`packages/host/sandbox-template/README.md`), with
 * `E2B_API_KEY`. The key is read here and handed to the provider, never left for E2B's SDK to find
 * in the process's environment, so it is one of `RUNNER_SECRET_VARIABLES`: scrubbed from
 * everything the runner says, and never given to a sandbox. Without it, none. E2B's provider is
 * loaded here, once production asks for it, so a runner on another provider (the tests' local
 * sandboxes, `testing/localRunner.ts`) never loads E2B's SDK (`boundary.test.ts`).
 */
export const productionProvider: ProviderFor = async (env) => {
  // As it is, so the value the runner scrubs is the one E2B is given.
  const apiKey = env.E2B_API_KEY ?? '';
  if (apiKey.trim() === '') return null;
  const { E2BProvider } = await import('@consola/sandbox/e2b');
  return new E2BProvider({ apiKey });
};

/**
 * How long the runner may take to stop after a signal before it gives up (`runRunnerProcess`):
 * leaving its sessions fits in it (`LEAVE_TIMEOUT`, `adapters/sandboxSessions.ts`), and so does
 * the release of the leases of the sessions that had ended (`SHUTDOWN_RELEASE_BY`).
 */
const SHUTDOWN_GRACE = Duration.seconds(15);

/**
 * How long after it began to stop the runner waits for the leases it still holds to be let go:
 * those of sessions that had ended, each once its end is taken and its record's seal answered
 * (`work.ts`); a session it left is forgotten with no call. What is still held then is left to the
 * cell's sweep, which ends it and seals what it holds `unfinished` once its lease runs out. Two
 * seconds inside `SHUTDOWN_GRACE`, for the scope's close.
 */
export const SHUTDOWN_RELEASE_BY = Duration.seconds(13);

/** What `runUntilStopped` runs, and what it scrubs a failure of. */
export type RunUntilStopped = {
  /** The work's long poll and claims (`Work.run`), on the runner's own fiber. */
  readonly work: Effect.Effect<never>;
  /** The records' copies' batches (`RecordCopier.run`), forked into the runner's scope. */
  readonly copies: Effect.Effect<never>;
  /** The runner's stop, run once either ends, or the runner is interrupted. */
  readonly stop: Effect.Effect<void>;
  /** The secrets a failure's text is scrubbed of, as they are when it fails. */
  readonly secrets: () => readonly string[];
};

/**
 * Runs `work` and `copies` for the runner's life, the copies watched (a fiber nobody joins would
 * die unseen, its copies stuck `copying` and their leases renewed for good): a defect in either
 * ends the runner with a `RunnerFailed`, its text scrubbed of `secrets` as they are then, before
 * `stop` lets any session's go. Whatever ends it (that, or an interrupt: a signal), the work is let
 * go of and `stop` runs while the scope is still open, so the copies, the keepers and the senders
 * forked into it go on through the stop and end only with the scope: an interrupt ends the wait on
 * the copies, never them.
 */
export const runUntilStopped = (
  run: RunUntilStopped,
): Effect.Effect<never, RunnerFailed, Scope.Scope> =>
  Effect.gen(function* () {
    const copying = yield* Effect.forkScoped(run.copies);
    return yield* Effect.raceFirst(run.work, Fiber.join(copying)).pipe(
      Effect.catchCauseIf(
        (cause) => !Cause.hasInterruptsOnly(cause),
        (cause) =>
          Effect.fail(
            new RunnerFailed({ problem: scrubSecrets(Cause.pretty(cause), run.secrets()) }),
          ),
      ),
      Effect.ensuring(run.stop),
    );
  });

/**
 * Runs the runner until it is stopped, on the shared pool over HTTPS: one lease book, the cell's
 * client (`makeCellApi`) with the pool's token, the update sender, the records' copies, the
 * sessions' sandboxes and the work, all in one scope, in that order (each takes what came before
 * it), then the work's long poll and the copies' batches for the runner's life. It takes over the
 * sessions whose runner went away that the cell offers it (`takeovers: true`).
 *
 * However it stops (a signal interrupts it, or a failure), `RunnerStopping` comes first, then: no
 * more polls or claims (`stopTakingWork`); every session left running for another runner to take
 * over, read no more, its command let go of, its record's copy dropped, with no end said, no
 * sandbox stopped and no lease released (`leaveAll`); then the leases of the sessions that had
 * ended let go, waited for until `SHUTDOWN_RELEASE_BY` after the stop began (`allReleased`); then
 * the scope closes. It logs on `log` (`runnerLog`, scrubbed of `args.secrets`), and never its
 * environment; stdout stays empty.
 */
export const runRunner = (
  args: RunnerArgs,
  provider: SandboxProvider,
  log: Log,
): Effect.Effect<void, RunnerFailed> =>
  Effect.gen(function* () {
    const book = new LeaseBook(args.runnerId);
    const cell = makeCellApi({ apiUrl: args.apiUrl, token: args.secret, log });
    const say = yield* makeUpdateSender({ cell, book, log });
    const records = yield* makeRecordCopier({ cell, leases: book, secrets: args.secrets, log });
    const sessions = yield* makeSandboxSessions({
      sandboxes: sandboxesFrom(provider),
      template: args.template,
      harnesses: args.harnesses,
      secrets: args.secrets,
      idleMinutes: args.idleMinutes,
      maxLifetime: Duration.minutes(args.maxSessionMinutes),
      say,
      records,
      leases: book,
      log,
    });
    const work = yield* makeWork({
      cell,
      sessions,
      secrets: args.secrets,
      book,
      copies: records,
      runnerId: args.runnerId,
      slots: args.slots,
      harnesses: args.harnesses,
      takeovers: true,
      say,
      log,
    });
    const stopping = yield* RunnerStopping;

    // Run while the scope is still open: the keepers, the senders and the copies it waits on were
    // forked into it, and its close would end them.
    const stop = Effect.gen(function* () {
      yield* stopping;
      const beganMs = yield* Clock.currentTimeMillis;
      yield* log.info(
        `runner ${args.runnerId} is stopping: its sessions are left running for another runner to take over`,
      );
      yield* work.stopTakingWork;
      yield* sessions.leaveAll;
      const leftMs =
        beganMs + Duration.toMillis(SHUTDOWN_RELEASE_BY) - (yield* Clock.currentTimeMillis);
      const released = yield* work.allReleased.pipe(
        Effect.timeoutOption(Duration.millis(Math.max(0, leftMs))),
      );
      if (Option.isNone(released)) {
        const held = work.held().map((each) => each.sessionId);
        yield* log.warn(
          `not let go within ${Duration.format(SHUTDOWN_RELEASE_BY)}, left to the cell's sweep: ${held.join(', ') || 'a claim under way'}`,
        );
      }
    });

    yield* log.info(
      `runner ${args.runnerId} takes up to ${args.slots} sessions (${args.harnesses.join(', ')}) on template ${args.template} from ${new URL(args.apiUrl).origin}`,
    );
    return yield* runUntilStopped({
      work: work.run,
      copies: records.run,
      stop,
      secrets: () => args.secrets.values(),
    });
  }).pipe(Effect.scoped);

/** Where the runner says what happens (`runnerLog`), and the secrets that log is scrubbed of. */
export type RunnerOutput = {
  readonly log: Log;
  /** Seeded with the values `env` gives `RUNNER_SECRET_VARIABLES`; the runner's `args.secrets`. */
  readonly secrets: SessionSecrets;
};

/**
 * `consola-runner …`: `argv` and `env` read, a provider from `providerFor`, then the runner run on
 * it, saying what happens on `output.log`. No provider is a start failure.
 */
export const runnerCommand = (
  argv: readonly string[],
  env: RunnerEnv,
  providerFor: ProviderFor,
  output: RunnerOutput,
): Effect.Effect<void, UsageError | StartFailed | RunnerFailed> =>
  Effect.gen(function* () {
    const args = yield* parseRunnerArgs(argv, env, output.log, output.secrets);
    const provider = yield* Effect.promise(() => providerFor(env));
    if (provider === null) {
      return yield* new StartFailed({
        problem:
          'No sandbox provider is configured, so the runner has nowhere to start sessions: set E2B_API_KEY to the key of the E2B account the consola-session template is built on.',
      });
    }
    return yield* runRunner(args, provider, output.log);
  });

/**
 * The error line the runner stops on when it fails, on `log`, which is scrubbed of the runner's
 * own secrets (the pool's secret and the E2B key) for as long as it runs. A failure while it ran
 * is a `RunnerFailed`, scrubbed already of every secret it held then, a session's relay token
 * among them (`runUntilStopped`), since its stop forgets them. Anything else, a defect
 * outside the work and its copies, is logged as its cause.
 */
const sayFailure = (log: Log, cause: Cause.Cause<unknown>): Effect.Effect<void> => {
  const error = Cause.squash(cause);
  if (Schema.is(UsageError)(error)) return log.error(error.message, { usage: USAGE });
  if (Schema.is(StartFailed)(error) || Schema.is(RunnerFailed)(error)) {
    return log.error(error.message);
  }
  return log.error('the runner failed', { err: error });
};

/**
 * Runs `program` as the runner's process, saying how it ends on `log`. Every Effect log goes to
 * stderr. SIGTERM and SIGINT interrupt it, which stops everything it started; then the process
 * exits 0. It exits 0 when `program` ends, and 1 with an error line when it fails. Stopping, from
 * a signal or once `program` says it began to stop (`RunnerStopping`), may take `SHUTDOWN_GRACE`:
 * past it the process exits 1, saying the runner did not stop in time. `log` writes each line
 * before it returns (`runnerLog`), so a line said just before an exit is never lost, and the last
 * spans are flushed before it (`flushTelemetry`, a second and a half at most).
 */
export const runRunnerProcess = <E>(program: Effect.Effect<void, E>, log: Log): void => {
  let armed = false;
  // The process exits from `teardown` either way, so this timer never keeps it alive.
  const armForcedExit = () => {
    if (armed) return;
    armed = true;
    Effect.runFork(
      Effect.sleep(SHUTDOWN_GRACE).pipe(
        Effect.andThen(log.error('the runner did not stop in time.')),
        Effect.andThen(Effect.sync(() => process.exit(1))),
      ),
    );
  };
  process.once('SIGTERM', armForcedExit);
  process.once('SIGINT', armForcedExit);
  NodeRuntime.runMain(
    program.pipe(
      Effect.provideService(Logger.LogToStderr, true),
      Effect.provideService(RunnerStopping, Effect.sync(armForcedExit)),
    ),
    {
      disableErrorReporting: true,
      teardown: (exit) => {
        const stopped = Exit.isSuccess(exit) || Cause.hasInterruptsOnly(exit.cause);
        if (!stopped) Effect.runSync(sayFailure(log, exit.cause));
        // `process.exit` emits no `beforeExit`, so the last spans would be dropped.
        void flushTelemetry().then(() => process.exit(stopped ? 0 : 1));
      },
    },
  );
};

/**
 * The runner's process for `argv`, on production's provider unless `providerFor` says (the tests'
 * `testing/localRunner.ts`), with one log, scrubbed of the secret set the runner keeps. `main.ts`,
 * the bin, calls it once it has loaded this module, its early signal handlers swapped for
 * `runRunnerProcess`'s.
 */
export const main = (
  argv: readonly string[],
  providerFor: ProviderFor = productionProvider,
): void => {
  const env = process.env;
  const secrets = makeSessionSecrets(secretValuesOf(env));
  const log = runnerLog(secrets);
  runRunnerProcess(runnerCommand(argv, env, providerFor, { log, secrets }), log);
};
