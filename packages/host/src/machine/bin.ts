// @effect-diagnostics nodeBuiltinImport:off - The machine host's process: its arguments, stdout and exit.
/**
 * The machine host's wiring, where the core and the machine program meet:
 *
 *   consola-machine-host --state-dir <dir> [--socket <path>] [--worktrees-dir <dir>] [--end-with-stdin]
 *
 * It makes the state folder ready and locks it (`prepareStateFolder`: `0700`, its record and
 * settings `0600`, a fresh settings file with t3's update checks off, a second host on it refused),
 * builds the composition over `--state-dir` (t3's paths under it, its record the SQLite file
 * `<dir>/userdata/statev2.sqlite`), listens on the socket (`--socket`, else
 * `<dir>/socket/host.sock`), then prints one line on stdout, `{"type":"ready","socket":"<path>"}`,
 * and serves until SIGTERM or SIGINT, which close every session, then the composition; the
 * process then exits 0. With `--end-with-stdin` it also stops so once its stdin ends: desktop main
 * hands it a pipe it never writes, which closes when main's process ends however it ends, so a
 * Consola that crashed leaves no host holding the state folder. With `--worktrees-dir` (desktop
 * main's managed worktrees folder) it makes a conversation's own worktree there, directly
 * (`runtime/worktrees.ts`): its first message may ask for one, its agent gets the worktree tools,
 * and main reads them (`GET /machine/worktrees`); without it, none of that. Every log and every
 * error goes to stderr.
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
import { ThreadId } from '@consola/conversation';
import { consolaToolServer, makeConsolaMcp, SESSION_CAPABILITIES } from '../runtime/consolaMcp.ts';
import type { ExtraTools } from '../runtime/consolaMcp.ts';
import { conversationFolder } from '../runtime/worktrees.ts';
import type { WorktreeSession } from '../runtime/worktrees.ts';
import { toolError } from '../core/mcpProtocol.ts';
import { WORKTREE_TOOLS } from '../core/worktrees.ts';
import { listenMachineHost } from './adapters/machineServer.ts';
import { listenMachineMcp } from './adapters/mcpListener.ts';
import { prepareStateFolder } from './adapters/stateFolder.ts';
import { machineComposition, makeMachineSessions } from './runtime/machineSessions.ts';
import type {
  MachineSessions,
  MachineSessionsOptions,
  MachineStartFailed,
} from './runtime/machineSessions.ts';

export const MACHINE_USAGE =
  'usage: consola-machine-host --state-dir <dir> [--socket <path, default <dir>/socket/host.sock>] [--worktrees-dir <dir>] [--end-with-stdin]';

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
  /** Where conversations' own worktrees are made (`--worktrees-dir`), or null for none. */
  readonly worktreesDir: string | null;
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
      if (flag !== '--state-dir' && flag !== '--socket' && flag !== '--worktrees-dir') {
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
    const worktreesDir = values.get('--worktrees-dir');
    return {
      stateDir: resolve(stateDir),
      socketPath:
        socket === undefined ? join(resolve(stateDir), 'socket', 'host.sock') : resolve(socket),
      endWithStdin,
      worktreesDir: worktreesDir === undefined ? null : resolve(worktreesDir),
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
    machine: MachineSessionsOptions,
  ) => Effect.Effect<MachineSessions, MachineStartFailed, Scope.Scope>,
  options?: MachineOptions,
) =>
  Effect.scoped(
    Effect.gen(function* () {
      const args = yield* parseMachineArgs(argv);
      yield* prepareStateFolder(args.stateDir);
      const composition = machineComposition(args.stateDir);
      let sessions: MachineSessions | undefined;
      // A session's own thread, as the worktree tools read it: a side chat's or an agent's thread
      // is no session's.
      const sessionOf = (threadId: ThreadId): WorktreeSession | undefined => {
        const session = sessions?.get(threadId);
        return session === undefined
          ? undefined
          : {
              threadId: ThreadId.make(session.sessionId),
              projectRoot: session.cwd,
              handle: session.handle,
            };
      };
      // The worktree tools, where the host makes worktrees (`--worktrees-dir`).
      const worktreeTools: ExtraTools | undefined =
        args.worktreesDir === null
          ? undefined
          : {
              tools: WORKTREE_TOOLS,
              callTool: (caller, name, toolArgs) => {
                const host = sessions?.worktrees;
                return host === undefined || host === null
                  ? Effect.succeed(toolError('This host makes no worktrees.'))
                  : host.tools(sessionOf).callTool(caller, name, toolArgs);
              },
            };
      let mcpLayer: CompositionOptions['mcp'];
      if (options?.consolaApps ?? true) {
        // Listening before any session opens: every credential waits for the port.
        const mcp = yield* makeConsolaMcp(SESSION_CAPABILITIES);
        const listening = yield* listenMachineMcp(
          consolaToolServer({
            mcp,
            // The thread is the session's (its id the session's): its checkout is the folder its
            // conversation works in, its own worktree where it has one.
            folderOf: (threadId) => {
              const session = sessions?.get(threadId);
              return session === undefined ? null : conversationFolder(session);
            },
            ...(worktreeTools === undefined ? {} : { extra: worktreeTools }),
          }),
        );
        yield* mcp.setPort(listening.port);
        mcpLayer = mcp.layer;
      }
      sessions = yield* sessionsFor(
        mcpLayer === undefined ? composition : { ...composition, mcp: mcpLayer },
        args.worktreesDir === null ? {} : { worktreesDir: args.worktreesDir },
      );
      yield* listenMachineHost({ socketPath: args.socketPath, sessions });
      yield* Effect.sync(() => process.stdout.write(readyLine(args.socketPath)));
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
    machineCommand(argv, (options, machine) =>
      makeMachineSessions(layerComposition(options), machine),
    ),
  );
};
