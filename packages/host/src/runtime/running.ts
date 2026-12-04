import type { ThreadId } from '@consola/conversation';
import { RunningStopError } from '@consola/conversation/running';
import type {
  RunningServer,
  StopRunningCommandInput,
  StopRunningServerInput,
} from '@consola/conversation/running';
import { runningCommandsOf } from '@consola/conversation/runningCommands';
import * as Effect from 'effect/Effect';
import * as Option from 'effect/Option';
import * as Queue from 'effect/Queue';
import * as Stream from 'effect/Stream';
import type * as Orchestrator from '@consola/orchestration/orchestration-v2/Orchestrator.ts';
import type * as ProviderSessionManager from '@consola/orchestration/orchestration-v2/ProviderSessionManager.ts';
import type * as PortScanner from '@consola/orchestration/preview/PortScanner.ts';

/** What a session's agent has running on this machine (`ThreadHandle.running`). */
export type Running = {
  /**
   * The local servers the session's agent has open, as they are now and again each time they
   * change, read from the machine only while this is subscribed. Never another session's.
   */
  readonly servers: Stream.Stream<readonly RunningServer[]>;
  /** Stops one of them, and what it started. Only a server the list would show now. */
  stopServer(input: StopRunningServerInput): Effect.Effect<void, RunningStopError>;
  /**
   * Stops one command that the session's thread, or one of its side chats, left running, and
   * nothing else. Only one the record says runs in the background now, and only through the
   * harness that runs it: never a process a client names.
   */
  stopCommand(input: StopRunningCommandInput): Effect.Effect<void, RunningStopError>;
};

/** What the port scanner answers for one listener. */
type Discovered = Effect.Success<ReturnType<PortScanner.PortDiscovery['Service']['scan']>>[number];

/** A server of the session's, and the thread whose agent runs it. */
type OwnServer = { readonly threadId: ThreadId; readonly server: RunningServer };

const sameServers = (a: readonly RunningServer[], b: readonly RunningServer[]): boolean =>
  a.length === b.length &&
  a.every(
    (server, index) =>
      server.pid === b[index]?.pid &&
      server.port === b[index].port &&
      server.processName === b[index].processName &&
      server.canStop === b[index].canStop &&
      server.command?.itemId === b[index].command?.itemId,
  );

const STOP_REASONS = {
  'not-found': 'not-running',
  'shared-group': 'unsupported',
  unsupported: 'unsupported',
  'signal-failed': 'failed',
  'agent-command': 'unsupported',
  unchecked: 'failed',
} as const;

const asStopError = (error: {
  readonly reason: keyof typeof STOP_REASONS;
  readonly message: string;
}) => new RunningStopError({ reason: STOP_REASONS[error.reason], message: error.message });

/** What a client that names no server of its session's is told, whoever's it may be. */
const NO_SUCH_SERVER = 'This server is no longer running.';

/** What a stop of a server no signal may end alone is told. */
const NOT_ALONE = 'This server is part of the agent itself, so it cannot be stopped on its own.';

/**
 * The session's servers, over the machine's port scanner; `owns` says which threads are its own, and
 * `stopCommand` stops one of their commands (`makeCommandStop`).
 */
export const makeRunningServers = (
  ports: Pick<
    PortScanner.PortDiscovery['Service'],
    'scan' | 'check' | 'subscribe' | 'retain' | 'stopServer'
  >,
  owns: (threadId: ThreadId) => Effect.Effect<boolean>,
  stopCommand: Running['stopCommand'],
): Pick<Running, 'servers' | 'stopServer'> => {
  const ownServers = Effect.fnUntraced(function* (discovered: readonly Discovered[]) {
    const own: OwnServer[] = [];
    for (const server of discovered) {
      const { agent, pid, port, url, processName } = server;
      if (agent == null || pid === null || !(yield* owns(agent.threadId))) continue;
      const { command } = agent;
      own.push({
        threadId: agent.threadId,
        server: {
          pid,
          port,
          url,
          processName,
          command:
            command === undefined
              ? null
              : { threadId: command.threadId, itemId: command.itemId, taskId: command.taskId },
          canStop: command?.background ?? agent.stoppable !== false,
        },
      });
    }
    return own;
  });
  const listed = (discovered: readonly Discovered[]) =>
    Effect.map(ownServers(discovered), (own) => own.map(({ server }) => server));

  return {
    servers: Stream.callback<readonly RunningServer[]>(
      (mailbox) =>
        Effect.gen(function* () {
          // The scanner polls only while something holds it: this, until the client goes.
          yield* ports.retain;
          const initial = yield* ports.scan();
          Queue.offerUnsafe(mailbox, yield* listed(initial));
          yield* ports.subscribe({ configuredUrls: [], initialSnapshot: initial }, (discovered) =>
            Effect.map(listed(discovered), (own) => {
              Queue.offerUnsafe(mailbox, own);
            }),
          );
        }),
      { bufferSize: 1, strategy: 'sliding' },
    ).pipe(Stream.changesWith(sameServers)),
    stopServer: Effect.fn('Running.stopServer')(function* ({ pid, port }) {
      // The scanner stops whatever it lists, so whose it is is asked first. It reads the machine
      // again itself before it signals anything.
      const now = yield* ports.check.pipe(Effect.mapError(asStopError));
      const found = (yield* ownServers(now)).find(
        ({ server }) => server.pid === pid && server.port === port,
      );
      if (found === undefined) {
        return yield* new RunningStopError({ reason: 'not-running', message: NO_SUCH_SERVER });
      }
      const { command, canStop } = found.server;
      // Through its command, so the agent is told and not woken by an end it cannot explain.
      if (command !== null) {
        return yield* stopCommand({ threadId: found.threadId, taskId: command.taskId });
      }
      if (!canStop) {
        return yield* new RunningStopError({ reason: 'unsupported', message: NOT_ALONE });
      }
      yield* ports.stopServer({ pid, port }).pipe(Effect.mapError(asStopError));
    }),
  };
};

/** How long a harness has to stop a command before the stop is given up. */
const STOP_COMMAND_TIMEOUT = '15 seconds';

/** The stop of one of a thread's commands; `mayStop` says which threads a client may stop one of. */
export const makeCommandStop = (
  orchestrator: Pick<Orchestrator.OrchestratorV2['Service'], 'getThreadRecords'>,
  sessions: Pick<ProviderSessionManager.ProviderSessionManagerV2['Service'], 'get'>,
  mayStop: (threadId: ThreadId) => Effect.Effect<boolean>,
): Running['stopCommand'] =>
  Effect.fn('Running.stopCommand')(function* ({ threadId, taskId }) {
    const failed = (reason: RunningStopError['reason'], message: string) =>
      new RunningStopError({ reason, message });
    const unreadable = failed('failed', 'The command could not be stopped.');
    if (!(yield* mayStop(threadId))) {
      return yield* failed('not-running', 'This command is no longer running.');
    }
    // Read now: what the client saw may have ended since, and then there is nothing to stop.
    const records = yield* orchestrator
      .getThreadRecords(threadId, ['providerThreads', 'providerSessions', 'runs', 'turnItems'])
      .pipe(Effect.mapError(() => unreadable));
    const command = runningCommandsOf(records).find((each) => each.taskId === taskId);
    const providerThread = records.providerThreads.find(
      (each) => each.id === command?.providerThreadId,
    );
    if (command === undefined || providerThread?.providerSessionId == null) return;
    if (!command.background) {
      return yield* failed(
        'unsupported',
        'The agent waits on this command. Stop the turn to stop it.',
      );
    }
    const runtime = yield* sessions
      .get(providerThread.providerSessionId)
      .pipe(Effect.mapError(() => unreadable));
    if (Option.isNone(runtime)) return;
    if (runtime.value.stopCommand === undefined) {
      return yield* failed('unsupported', 'This agent cannot stop one command by itself.');
    }
    yield* runtime.value.stopCommand({ providerThread, taskId }).pipe(
      Effect.timeout(STOP_COMMAND_TIMEOUT),
      Effect.catch((cause) =>
        Effect.logWarning('A command did not stop.', cause).pipe(Effect.andThen(unreadable)),
      ),
    );
  });
