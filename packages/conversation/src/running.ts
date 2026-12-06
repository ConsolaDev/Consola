/**
 * What a session's agent has running, Consola's own: the local servers it has open, and the stop
 * of one of them, or of one of its commands.
 *
 * The commands themselves are on the thread already (its items, and the background tasks on its
 * provider thread), so they are not listed here. The servers are not: the host reads them from the
 * machine while a client subscribes, the list as it is and then again each time it changes, and
 * only the ones this session's agent started. A stop names what the host listed, and the host
 * reads its own list again before it stops anything, so a client can end nothing it was not shown.
 * A host that lists no servers (a cloud session's) sends an empty list. It does no I/O, and loads
 * anywhere.
 */
import * as Schema from 'effect/Schema';
import * as Rpc from 'effect/rpc/Rpc';
import * as RpcGroup from 'effect/rpc/RpcGroup';

import { EnvironmentAuthorizationError } from './auth.ts';
import { PositiveInt, ThreadId, TrimmedNonEmptyString, TurnItemId } from './baseSchemas.ts';
import { RpcScopeAuthorization } from './rpc.ts';

export const RUNNING_WS_METHODS = {
  subscribeServers: 'running.subscribeServers',
  stopServer: 'running.stopServer',
  stopCommand: 'running.stopCommand',
} as const;

const LocalPort = Schema.Int.check(Schema.isGreaterThan(0)).check(Schema.isLessThan(65_536));

/** A port the session's agent has open on this machine. */
export const RunningServer = Schema.Struct({
  /** The process that listens. With the port it says which server a stop means. */
  pid: PositiveInt,
  port: LocalPort,
  /** Where a browser on this machine opens it: `http://localhost:<port>`. */
  url: Schema.String,
  /** The program's name as the machine gives it, when it gives one. */
  processName: Schema.NullOr(TrimmedNonEmptyString),
  /** The agent's command that runs it, where its harness can tell: shown with it, and ended by it. */
  command: Schema.NullOr(
    Schema.Struct({ threadId: ThreadId, itemId: TurnItemId, taskId: TrimmedNonEmptyString }),
  ),
  /**
   * A stop can end it and nothing else of the agent's: through its command, once the agent does not
   * wait on that, or by itself. Not one that shares the agent's own processes, as an MCP server does.
   */
  canStop: Schema.Boolean,
});
export type RunningServer = typeof RunningServer.Type;

/** The session's servers now, by port. */
export const RunningServers = Schema.Struct({ servers: Schema.Array(RunningServer) });
export type RunningServers = typeof RunningServers.Type;

/** One server of the last list: both must still name a server of this session's. */
export const StopRunningServerInput = Schema.Struct({ pid: PositiveInt, port: LocalPort });
export type StopRunningServerInput = typeof StopRunningServerInput.Type;

/**
 * One command the thread left running: a background task by its id, or a command's item by its
 * native id. Never a process.
 */
export const StopRunningCommandInput = Schema.Struct({
  threadId: ThreadId,
  taskId: TrimmedNonEmptyString,
});
export type StopRunningCommandInput = typeof StopRunningCommandInput.Type;

/**
 * Why nothing was stopped: it is not this session's, or a server that is not running any more
 * (`not-running`, whichever, so the answer says nothing of another session), it cannot be stopped on its own
 * (`unsupported`), or the stop did not work (`failed`). `message` says so to the person.
 */
export class RunningStopError extends Schema.TaggedError<RunningStopError>()('RunningStopError', {
  reason: Schema.Literals(['not-running', 'unsupported', 'failed']),
  message: Schema.String,
}) {}

export const WsRunningSubscribeServersRpc = Rpc.make(RUNNING_WS_METHODS.subscribeServers, {
  payload: Schema.Struct({}),
  success: RunningServers,
  error: EnvironmentAuthorizationError,
  stream: true,
});

export const WsRunningStopServerRpc = Rpc.make(RUNNING_WS_METHODS.stopServer, {
  payload: StopRunningServerInput,
  error: Schema.Union([RunningStopError, EnvironmentAuthorizationError]),
});

export const WsRunningStopCommandRpc = Rpc.make(RUNNING_WS_METHODS.stopCommand, {
  payload: StopRunningCommandInput,
  error: Schema.Union([RunningStopError, EnvironmentAuthorizationError]),
});

/** The three methods, beside the thread's (`WsThreadRpcGroup`). */
export const RunningRpcGroup = RpcGroup.make(
  WsRunningSubscribeServersRpc,
  WsRunningStopServerRpc,
  WsRunningStopCommandRpc,
).middleware(RpcScopeAuthorization);
