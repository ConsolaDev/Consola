// @effect-diagnostics nodeBuiltinImport:off - The wiring reads the command line.
/**
 * `consola-runner`: a workspace's runner. It dials its cell, the cloud app's runner socket, and
 * runs each session the cell asks for in a sandbox of its own, whose template's start script runs
 * the session's host (`consola-host session`, `@consola/host`). It runs no conversation itself.
 *
 *   consola-runner --cell-url <wss://…/api/runner> --runner-id <id>
 *     [--idle-minutes <n, default 10>] [--max-session-minutes <n, default 480>]
 *
 * It prints nothing on stdout: what it says goes to the cell, and its log, scrubbed of its
 * secrets, to stderr. It exits 0 on SIGTERM or SIGINT once its sandboxes are stopped; 1, with a
 * message on stderr, when it cannot start, when another runner replaced it, or when stopping
 * outlasts its grace.
 *
 * This is the runner's only wiring: `runnerCommand` takes the sandbox provider from a factory,
 * and `main` (which the bin, `main.ts`, calls) passes production's. A test entry
 * (`testing/localRunner.ts`) runs the same command on local sandboxes.
 */
import { parseArgs } from 'node:util';
import * as NodeRuntime from '@effect/platform-node/NodeRuntime';
import { sandboxesFrom } from '@consola/sandbox';
import type { SandboxProvider } from '@consola/sandbox';
import * as Cause from 'effect/Cause';
import * as Context from 'effect/Context';
import * as Duration from 'effect/Duration';
import * as Effect from 'effect/Effect';
import * as Exit from 'effect/Exit';
import * as Logger from 'effect/Logger';
import * as Schema from 'effect/Schema';
import { makeCellSocket } from './adapters/cellSocket.ts';
import { makeRecordCopier } from './adapters/recordCopies.ts';
import { makeSandboxSessions } from './adapters/sandboxSessions.ts';
import {
  cellUrlProblem,
  HARNESS_API_KEYS,
  harnessesFromEnv,
  readRepositories,
  scrubSecrets,
  secretValuesOf,
  sessionTemplateFrom,
} from './core/runnerDecisions.ts';
import type { RunnerOffer, SandboxSecrets } from './core/runnerDecisions.ts';

/** What the runner's stderr lines begin with, its log and its failures alike. */
const PREFIX = 'consola-runner';

/** A session host's idle minutes, unless `--idle-minutes` says (spec §8.2: ten). */
export const DEFAULT_IDLE_MINUTES = 10;
/** The longest a runner lets a session's sandbox run, whatever it does: eight hours. */
export const DEFAULT_MAX_SESSION_MINUTES = 480;

const USAGE = `Usage:
  consola-runner --cell-url <wss://…/api/runner, or ws: to loopback> --runner-id <id>
    [--idle-minutes <n, default ${DEFAULT_IDLE_MINUTES}: the session hosts'>] [--max-session-minutes <n, default ${DEFAULT_MAX_SESSION_MINUTES}>]

  It reads CONSOLA_RUNNER_SECRET, CONSOLA_RUNNER_REPOSITORIES (owner/name, comma-separated),
  GIT_TOKEN, ANTHROPIC_API_KEY (offers claude), OPENAI_API_KEY (offers codex), E2B_API_KEY
  (its sandboxes' provider) and CONSOLA_SESSION_TEMPLATE (default consola-session).`;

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

/** What `consola-runner` was asked to run: its flags, and what it read of its environment. */
export type RunnerArgs = {
  /** The cell's runner socket, checked by `cellUrlProblem`. */
  readonly cellUrl: string;
  readonly runnerId: string;
  /** `CONSOLA_RUNNER_SECRET`, sent in the socket's upgrade only. */
  readonly secret: string;
  /** The repositories it offers and the harnesses its API keys offer. */
  readonly offer: RunnerOffer;
  /** What a sandbox is given: the git token and its harness's key. */
  readonly secrets: SandboxSecrets;
  /** The values of `RUNNER_SECRET_VARIABLES`, taken out of whatever it reports or logs. */
  readonly secretValues: readonly string[];
  /** A session host's idle minutes. */
  readonly idleMinutes: number;
  /** The lifetime cap of a session's sandbox, in minutes. */
  readonly maxSessionMinutes: number;
  /** The template sessions start from (`CONSOLA_SESSION_TEMPLATE`, else `consola-session`). */
  readonly template: string;
};

/** The runner's environment, as `process.env` holds it. */
export type RunnerEnv = Readonly<Record<string, string | undefined>>;

/** Printable ASCII with no space, as the cell asks of `RUNNER_SECRET`: it goes in a header. */
const isHeaderSafe = (value: string): boolean => /^[\x21-\x7e]+$/.test(value);

const positiveMinutes = (value: string | undefined, fallback: number): number | null => {
  const minutes = Number(value ?? fallback);
  return Number.isFinite(minutes) && minutes > 0 ? minutes : null;
};

/**
 * Reads its flags (`argv` without node and the script) and its environment. A flag that is wrong
 * is a `UsageError`; a variable that is missing or wrong a `StartFailed`. Neither ever quotes a
 * secret.
 */
export const parseRunnerArgs = (
  argv: readonly string[],
  env: RunnerEnv,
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
            'cell-url': { type: 'string' },
            'runner-id': { type: 'string' },
            'idle-minutes': { type: 'string' },
            'max-session-minutes': { type: 'string' },
          },
        }),
      catch: (error) =>
        new UsageError({ problem: error instanceof Error ? error.message : String(error) }),
    });
    if (parsed.positionals.length > 0) {
      return yield* refuse(`Unexpected argument ${parsed.positionals.join(' ')}.`);
    }
    const values = parsed.values;
    const cellUrl = values['cell-url'];
    if (cellUrl === undefined || cellUrl === '') return yield* refuse('--cell-url is required.');
    const urlProblem = cellUrlProblem(cellUrl);
    if (urlProblem !== null) return yield* refuse(urlProblem);
    const runnerId = values['runner-id'];
    if (runnerId === undefined || runnerId === '') return yield* refuse('--runner-id is required.');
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
        'CONSOLA_RUNNER_SECRET is not set: the runner connects to its cell with it.',
      );
    }
    if (!isHeaderSafe(secret)) {
      return yield* startFails('CONSOLA_RUNNER_SECRET must be printable characters with no space.');
    }
    const repositories = readRepositories(env.CONSOLA_RUNNER_REPOSITORIES);
    if (!repositories.ok) return yield* startFails(repositories.problem);
    const template = sessionTemplateFrom(env);
    if (!template.ok) return yield* startFails(template.problem);
    const harnesses = harnessesFromEnv(env);
    if (harnesses.length === 0) {
      return yield* startFails(
        `The runner offers no harness: set ${HARNESS_API_KEYS.claude} (claude) or ${HARNESS_API_KEYS.codex} (codex).`,
      );
    }
    const gitToken = env.GIT_TOKEN === '' ? undefined : env.GIT_TOKEN;
    const apiKeys = {
      ...(env.ANTHROPIC_API_KEY ? { claude: env.ANTHROPIC_API_KEY } : {}),
      ...(env.OPENAI_API_KEY ? { codex: env.OPENAI_API_KEY } : {}),
    };
    const args: RunnerArgs = {
      cellUrl,
      runnerId,
      secret,
      offer: { repositories: repositories.repositories, harnesses },
      secrets: { gitToken, apiKeys },
      secretValues: secretValuesOf(env),
      idleMinutes,
      maxSessionMinutes,
      template: template.template,
    };
    return args;
  });

/** Another runner with this one's secret said hello to the cell, which closed this one's socket. */
export class RunnerReplaced extends Schema.TaggedError<RunnerReplaced>()('RunnerReplaced', {
  problem: Schema.String,
}) {
  override get message(): string {
    return this.problem;
  }
}

/**
 * What the runner does as it begins to stop, whatever stops it (a signal, a replacement, a
 * failure). Under `runRunnerProcess` it arms the forced exit, `SHUTDOWN_GRACE` later, so stopping
 * that hangs (a sandbox's provider, say) cannot keep the process alive; anywhere else (a test
 * running the runner in its own process) it does nothing.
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
 * Runs the runner until it is stopped: its sessions (`makeSandboxSessions`) and its socket to the
 * cell (`makeCellSocket`), the cell's messages handed to the sessions. On SIGTERM, or once another
 * runner replaced it, every sandbox is stopped and its end told to the cell while the socket is
 * still open; then the socket closes. However it stops, `RunnerStopping` comes first. It logs to
 * stderr, scrubbed of its secrets, and never its environment; stdout stays empty.
 */
export const runRunner = (
  args: RunnerArgs,
  provider: SandboxProvider,
): Effect.Effect<void, RunnerReplaced> =>
  Effect.gen(function* () {
    const log = (message: string) =>
      Effect.sync(() => {
        process.stderr.write(`${PREFIX}: ${scrubSecrets(message, args.secretValues)}\n`);
      });
    const { socket, sessions, records } = yield* Effect.acquireRelease(
      Effect.gen(function* () {
        const socket = yield* makeCellSocket({
          url: args.cellUrl,
          secret: args.secret,
          runnerId: args.runnerId,
          offer: args.offer,
          log,
        });
        const records = yield* makeRecordCopier({
          send: socket.sendRecord,
          log,
          secretValues: args.secretValues,
        });
        const sessions = yield* makeSandboxSessions({
          sandboxes: sandboxesFrom(provider),
          template: args.template,
          offer: args.offer,
          secrets: args.secrets,
          secretValues: args.secretValues,
          idleMinutes: args.idleMinutes,
          maxLifetime: Duration.minutes(args.maxSessionMinutes),
          report: socket.send,
          records,
          log,
        });
        return { socket, sessions, records };
      }),
      // Every sandbox first, its end said and its record sealed on the open socket; the socket
      // last.
      ({ socket, sessions }) => sessions.stopAll.pipe(Effect.andThen(socket.close)),
    );
    // Batches that waited, answers overdue, copies given up: for the runner's life.
    yield* Effect.forkScoped(records.run);
    // Added last, so the first to run as the scope closes: the forced exit is armed before any
    // sandbox is asked to stop, on a replacement or a failure as on a signal.
    const stopping = yield* RunnerStopping;
    yield* Effect.addFinalizer(() => stopping);
    yield* log(
      `runner ${args.runnerId} offers ${args.offer.repositories.join(', ')} with ${args.offer.harnesses.join(', ')} on template ${args.template}; dialling ${args.cellUrl}`,
    );
    yield* socket.connect({
      live: sessions.liveNow,
      onMessage: (message) => {
        if (message.type === 'session.start') return sessions.start(message);
        // A stop waits for the sandbox; the socket's next message does not.
        if (message.type === 'session.stop') {
          return sessions.stop(message.sessionId).pipe(Effect.forkDetach, Effect.asVoid);
        }
        // A record's ack, resend or refusal, for the copy of the session it names.
        return records.answer(message);
      },
      records: records.onSocket,
    });
    yield* socket.replaced;
    return yield* new RunnerReplaced({
      problem:
        'Another runner connected to the cell with this secret and replaced this one, which has stopped its sandboxes. Run one runner per secret.',
    });
  }).pipe(Effect.scoped);

/**
 * `consola-runner …`: `argv` and `env` read, a provider from `providerFor`, then the runner run on
 * it. No provider is a start failure.
 */
export const runnerCommand = (
  argv: readonly string[],
  env: RunnerEnv,
  providerFor: ProviderFor,
): Effect.Effect<void, UsageError | StartFailed | RunnerReplaced> =>
  Effect.gen(function* () {
    const args = yield* parseRunnerArgs(argv, env);
    const provider = yield* Effect.promise(() => providerFor(env));
    if (provider === null) {
      return yield* new StartFailed({
        problem:
          'No sandbox provider is configured, so the runner has nowhere to start sessions: set E2B_API_KEY to the key of the E2B account the consola-session template is built on.',
      });
    }
    return yield* runRunner(args, provider);
  });

/**
 * How long the runner may take to stop after a signal before it gives up: the sandboxes' stops
 * and the socket's close fit in it (`SHUTDOWN_STOP_TIMEOUT`, `adapters/sandboxSessions.ts`).
 */
const SHUTDOWN_GRACE = Duration.seconds(15);

/** What stderr says when the runner stops on a failure. */
const describeFailure = (cause: Cause.Cause<unknown>): string => {
  const error = Cause.squash(cause);
  if (Schema.is(UsageError)(error)) return `${error.message}\n\n${USAGE}`;
  if (Schema.is(StartFailed)(error) || Schema.is(RunnerReplaced)(error)) return error.message;
  return Cause.pretty(cause);
};

/**
 * Runs `program` as the runner's process. Every Effect log goes to stderr. SIGTERM and SIGINT
 * interrupt it, which stops everything it started; then the process exits 0. It exits 0 when
 * `program` ends, and 1 with a message on stderr when it fails. Stopping, from a signal or once
 * `program` says it began to stop (`RunnerStopping`), may take `SHUTDOWN_GRACE`: past it the
 * process exits 1, saying the runner did not stop in time.
 */
export const runRunnerProcess = <E>(program: Effect.Effect<void, E>): void => {
  let armed = false;
  // The process exits from `teardown` either way, so this timer never keeps it alive.
  const armForcedExit = () => {
    if (armed) return;
    armed = true;
    Effect.runFork(
      Effect.sleep(SHUTDOWN_GRACE).pipe(
        Effect.andThen(
          Effect.sync(() =>
            process.stderr.write(`${PREFIX}: the runner did not stop in time.\n`, () =>
              process.exit(1),
            ),
          ),
        ),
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
        if (Exit.isSuccess(exit) || Cause.hasInterruptsOnly(exit.cause)) {
          process.exit(0);
          return;
        }
        process.stderr.write(`${PREFIX}: ${describeFailure(exit.cause)}\n`, () => process.exit(1));
      },
    },
  );
};

/**
 * The runner's process for `argv`, on production's provider. `main.ts`, the bin, calls it once it
 * has loaded this module, its early signal handlers swapped for `runRunnerProcess`'s.
 */
export const main = (argv: readonly string[]): void => {
  runRunnerProcess(runnerCommand(argv, process.env, productionProvider));
};
