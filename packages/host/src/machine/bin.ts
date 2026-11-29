// @effect-diagnostics nodeBuiltinImport:off - The machine host's process: its arguments, stdout and exit.
/**
 * The machine host's wiring, where the core and the machine program meet:
 *
 *   consola-machine-host --state-dir <dir> [--socket <path>]
 *
 * It makes the state folder ready and locks it (`prepareStateFolder`: `0700`, its record and
 * settings `0600`, a fresh settings file with t3's update checks off, a second host on it refused),
 * builds the composition over `--state-dir` (t3's paths under it, its record the SQLite file
 * `<dir>/userdata/statev2.sqlite`), listens on the socket (`--socket`, else
 * `<dir>/socket/host.sock`), then prints one line on stdout, `{"type":"ready","socket":"<path>"}`,
 * and serves until SIGTERM or SIGINT, which close every session, then the composition; the
 * process then exits 0. Every log and every error goes to stderr.
 */
import { join, resolve } from 'node:path';
import * as NodeRuntime from '@effect/platform-node/NodeRuntime';
import * as Cause from 'effect/Cause';
import * as Duration from 'effect/Duration';
import * as Effect from 'effect/Effect';
import * as Exit from 'effect/Exit';
import * as Logger from 'effect/Logger';
import * as Schema from 'effect/Schema';
import { layerComposition } from '../runtime/orchestration.ts';
import type { CompositionOptions } from '../runtime/orchestration.ts';
import type * as Scope from 'effect/Scope';
import { listenMachineHost } from './adapters/machineServer.ts';
import { prepareStateFolder } from './adapters/stateFolder.ts';
import { machineComposition, makeMachineSessions } from './runtime/machineSessions.ts';
import type { MachineSessions, MachineStartFailed } from './runtime/machineSessions.ts';

export const MACHINE_USAGE =
  'usage: consola-machine-host --state-dir <dir> [--socket <path, default <dir>/socket/host.sock>]';

export class MachineUsageError extends Schema.TaggedError<MachineUsageError>()(
  'MachineUsageError',
  { reason: Schema.String },
) {
  override get message(): string {
    return `${this.reason}\n${MACHINE_USAGE}`;
  }
}

export type MachineArgs = { readonly stateDir: string; readonly socketPath: string };

/** The machine host's arguments, or what is wrong with them. */
export const parseMachineArgs = (
  argv: readonly string[],
): Effect.Effect<MachineArgs, MachineUsageError> =>
  Effect.gen(function* () {
    const values = new Map<string, string>();
    for (let index = 0; index < argv.length; index += 2) {
      const flag = argv[index] ?? '';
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
    };
  });

/**
 * One line on stderr as it starts: what a turn loads from its folder, until the folder-trust rule
 * (42.35, CON-203) is the machine host's to enforce.
 */
export const MACHINE_FOLDER_WARNING =
  "consola-machine-host: warning: a turn loads its folder's project settings, hooks and MCP servers with no trust prompt (CON-203 is not enforced yet), and t3 writes checkpoint refs into its git repository.";

/**
 * The machine host for `argv` over `sessionsFor`'s sessions (`makeMachineSessions` over
 * `layerComposition` in production): its sessions, its socket, the ready line, then serving until interrupted.
 */
export const machineCommand = (
  argv: readonly string[],
  sessionsFor: (
    options: CompositionOptions,
  ) => Effect.Effect<MachineSessions, MachineStartFailed, Scope.Scope>,
) =>
  Effect.scoped(
    Effect.gen(function* () {
      const args = yield* parseMachineArgs(argv);
      yield* prepareStateFolder(args.stateDir);
      process.stderr.write(`${MACHINE_FOLDER_WARNING}\n`);
      const sessions = yield* sessionsFor(machineComposition(args.stateDir));
      yield* listenMachineHost({ socketPath: args.socketPath, sessions });
      yield* Effect.sync(() => process.stdout.write(readyLine(args.socketPath)));
      return yield* Effect.never;
    }),
  );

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
 * Runs `program` as the machine host's process: logs to stderr; SIGTERM and SIGINT interrupt it
 * (every session closes, then the composition), then the process exits 0, or 1 past
 * `SHUTDOWN_GRACE`; a failure exits 1 with its message on stderr.
 */
export const runMachineProcess = <E>(program: Effect.Effect<void, E>): void => {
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
