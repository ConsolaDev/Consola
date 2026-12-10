// @effect-diagnostics nodeBuiltinImport:off - The machine host's process: its arguments, stdout and exit.
/**
 * The machine host's wiring, where the core and the machine program meet:
 *
 *   consola-machine-host --state-dir <dir> [--socket <path>] [--end-with-stdin]
 *
 * It makes the state folder ready and locks it (`prepareStateFolder`: `0700`, its record and
 * settings `0600`, a fresh settings file with t3's update checks off, a second host on it refused),
 * builds the composition over `--state-dir` (t3's paths under it, its record the SQLite file
 * `<dir>/userdata/statev2.sqlite`), listens on the socket (`--socket`, else
 * `<dir>/socket/host.sock`), then prints one line on stdout, `{"type":"ready","socket":"<path>"}`,
 * and serves until SIGTERM or SIGINT, which close every session, then the composition; the
 * process then exits 0. With `--end-with-stdin` it also stops so once its stdin ends: desktop main
 * hands it a pipe it never writes, which closes when main's process ends however it ends, so a
 * Consola that crashed leaves no host holding the state folder. Every log and every error goes to
 * stderr.
 */
import { join, resolve } from 'node:path';
import * as NodeRuntime from '@effect/platform-node/NodeRuntime';
import * as Cause from 'effect/Cause';
import * as Deferred from 'effect/Deferred';
import * as Duration from 'effect/Duration';
import * as Effect from 'effect/Effect';
import * as Exit from 'effect/Exit';
import * as Logger from 'effect/Logger';
import * as Schema from 'effect/Schema';
import { layerComposition } from '../runtime/orchestration.ts';
import type { CompositionOptions } from '../runtime/orchestration.ts';
import type * as Scope from 'effect/Scope';
import { consolaToolServer, makeConsolaMcp, SESSION_CAPABILITIES } from '../runtime/consolaMcp.ts';
import { listenMachineHost } from './adapters/machineServer.ts';
import { listenMachineMcp } from './adapters/mcpListener.ts';
import { prepareStateFolder } from './adapters/stateFolder.ts';
import { machineComposition, makeMachineSessions } from './runtime/machineSessions.ts';
import type { MachineSessions, MachineStartFailed } from './runtime/machineSessions.ts';

export const MACHINE_USAGE =
  'usage: consola-machine-host --state-dir <dir> [--socket <path, default <dir>/socket/host.sock>] [--end-with-stdin]';

export class MachineUsageError extends Schema.TaggedError<MachineUsageError>()(
  'MachineUsageError',
  { reason: Schema.String },
) {
  override get message(): string {
    return `${this.reason}\n${MACHINE_USAGE}`;
  }
}

export type MachineArgs = {
  readonly stateDir: string;
  readonly socketPath: string;
  /** Stop, as on SIGTERM, once stdin ends (`--end-with-stdin`). */
  readonly endWithStdin: boolean;
};

/** The flag that stops the host once its stdin ends: main's pipe, closed as main's process ends. */
export const END_WITH_STDIN_FLAG = '--end-with-stdin';

/** The machine host's arguments, or what is wrong with them. */
export const parseMachineArgs = (
  argv: readonly string[],
): Effect.Effect<MachineArgs, MachineUsageError> =>
  Effect.gen(function* () {
    const values = new Map<string, string>();
    let endWithStdin = false;
    for (let index = 0; index < argv.length; index += 2) {
      const flag = argv[index] ?? '';
      if (flag === END_WITH_STDIN_FLAG) {
        endWithStdin = true;
        // A flag alone: the next argument is the next flag.
        index -= 1;
        continue;
      }
      const value = argv[index + 1];
      if (flag !== '--state-dir' && flag !== '--socket') {
        return yield* new MachineUsageError({ reason: `Unknown argument ${flag}.` });
      }
      if (value === undefined || value === '') {
        return yield* new MachineUsageError({ reason: `${flag} needs a value.` });
      }
      values.set(flag, value);
    }
    const stateDir = values.get('--state-dir');
    if (stateDir === undefined) {
      return yield* new MachineUsageError({ reason: '--state-dir is required.' });
    }
    const socket = values.get('--socket');
    return {
      stateDir: resolve(stateDir),
      socketPath:
        socket === undefined ? join(resolve(stateDir), 'socket', 'host.sock') : resolve(socket),
      endWithStdin,
    };
  });

/**
 * How the machine host runs beyond its arguments: `consolaApps: false` gives its sessions' CLIs no
 * MCP server of Consola's (`testing/replayMachine.ts`: a recorded fixture holds none).
 */
export type MachineOptions = { readonly consolaApps?: boolean };

/**
 * The machine host for `argv` over `sessionsFor`'s sessions (`makeMachineSessions` over
 * `layerComposition` in production): Consola's MCP server on its loopback port
 * (`adapters/mcpListener.ts`, every session's provider sessions handed it as `t3-code`), its
 * sessions, its socket, the ready line, then serving until interrupted.
 */
export const machineCommand = (
  argv: readonly string[],
  sessionsFor: (
    options: CompositionOptions,
  ) => Effect.Effect<MachineSessions, MachineStartFailed, Scope.Scope>,
  options?: MachineOptions,
) =>
  Effect.scoped(
    Effect.gen(function* () {
      const args = yield* parseMachineArgs(argv);
      yield* prepareStateFolder(args.stateDir);
      // Defer background provider CLI health probes until after `ready` is printed.
      const serverReady = yield* Deferred.make<void>();
      const composition: CompositionOptions = {
        ...machineComposition(args.stateDir),
        serverReady: Deferred.await(serverReady),
      };
      let sessions: MachineSessions | undefined;
      if (options?.consolaApps ?? true) {
        // Bind the MCP listener concurrently with building the composition; `setPort` completes
        // before `listenMachineHost` accepts any session open request.
        const mcp = yield* makeConsolaMcp(SESSION_CAPABILITIES);
        const [, builtSessions] = yield* Effect.all(
          [
            listenMachineMcp(
              consolaToolServer({
                mcp,
                // The thread is the session's (its id the session's): its checkout is its folder.
                folderOf: (threadId) => sessions?.get(threadId)?.cwd ?? null,
              }),
            ).pipe(Effect.flatMap((listening) => mcp.setPort(listening.port))),
            sessionsFor({ ...composition, mcp: mcp.layer }),
          ],
          { concurrency: 'unbounded' },
        );
        sessions = builtSessions;
      } else {
        sessions = yield* sessionsFor(composition);
      }
      yield* listenMachineHost({ socketPath: args.socketPath, sessions });
      yield* Effect.sync(() => process.stdout.write(readyLine(args.socketPath)));
      yield* Deferred.succeed(serverReady, undefined);
      if (args.endWithStdin) yield* Effect.sync(stopWhenStdinEnds);
      return yield* Effect.never;
    }),
  );

/**
 * Stops the process as SIGTERM does (every session closes, then the composition) once stdin ends
 * or closes: the same path, so a parent that went away and a parent that asked end alike.
 */
const stopWhenStdinEnds = (): void => {
  let ended = false;
  const stop = () => {
    if (ended) return;
    ended = true;
    process.kill(process.pid, 'SIGTERM');
  };
  process.stdin.once('end', stop);
  process.stdin.once('close', stop);
  // Nothing is read: anything written is let go, and the stream ends with the pipe.
  process.stdin.on('data', () => undefined);
  process.stdin.on('error', stop);
  process.stdin.resume();
};

/** The line the machine host prints on stdout once it listens. */
export function readyLine(socketPath: string): string {
  return `${JSON.stringify({ type: 'ready', socket: socketPath })}\n`;
}

/** How long stopping may take before the process exits 1 regardless. */
const SHUTDOWN_GRACE = Duration.seconds(15);

const describe = (cause: Cause.Cause<unknown>): string => {
  const error = Cause.squash(cause);
  return error instanceof Error ? error.message : String(error);
};

/**
 * The variables that only start the host, and that none of its children may see:
 * `ELECTRON_RUN_AS_NODE`, with which desktop main runs it on Electron's own Node. Left in its
 * environment, every CLI it starts and every command an agent runs would get it (Codex hands its
 * environment on whole), and an Electron app among them (`electron .`, a dev server's, an
 * editor's) would run as plain Node and exit.
 */
export const LAUNCH_ONLY_VARIABLES: readonly string[] = ['ELECTRON_RUN_AS_NODE'];

/** Takes `LAUNCH_ONLY_VARIABLES` out of `env`, the process's own as the host starts. */
export const forgetLaunchVariables = (env: NodeJS.ProcessEnv): void => {
  for (const name of LAUNCH_ONLY_VARIABLES) delete env[name];
};

/**
 * Runs `program` as the machine host's process: first takes the variables that only started it
 * out of its environment (`forgetLaunchVariables`), before anything it runs can inherit them;
 * logs to stderr; SIGTERM and SIGINT interrupt it (every session closes, then the composition),
 * then the process exits 0, or 1 past `SHUTDOWN_GRACE`; a failure exits 1 with its message on
 * stderr.
 */
export const runMachineProcess = <E>(program: Effect.Effect<void, E>): void => {
  forgetLaunchVariables(process.env);
  let armed = false;
  const armForcedExit = () => {
    if (armed) return;
    armed = true;
    Effect.runFork(
      Effect.sleep(SHUTDOWN_GRACE).pipe(
        Effect.andThen(
          Effect.sync(() =>
            process.stderr.write('consola-machine-host: it did not stop in time.\n', () =>
              process.exit(1),
            ),
          ),
        ),
      ),
    );
  };
  process.once('SIGTERM', armForcedExit);
  process.once('SIGINT', armForcedExit);
  NodeRuntime.runMain(program.pipe(Effect.provideService(Logger.LogToStderr, true)), {
    disableErrorReporting: true,
    teardown: (exit) => {
      if (Exit.isSuccess(exit) || Cause.hasInterruptsOnly(exit.cause)) {
        process.exit(0);
        return;
      }
      process.stderr.write(`consola-machine-host: ${describe(exit.cause)}\n`, () =>
        process.exit(1),
      );
    },
  });
};

/** The machine host's process for `argv`, on the production composition. */
export const main = (argv: readonly string[]): void => {
  runMachineProcess(
    machineCommand(argv, (options) => makeMachineSessions(layerComposition(options))),
  );
};
