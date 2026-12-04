/**
 * What the session's agent has running, beyond what its thread says: the local servers it has open,
 * and the stop of one, or of one command it left running (`@consola/conversation/running`,
 * Consola's own). Its commands are read from the thread (`runningCommandsOf`, below).
 *
 * The host reads the machine only while a client follows the servers, so a view follows them only
 * while it shows them.
 */
import { RUNNING_WS_METHODS } from '@consola/conversation/running';
import type {
  StopRunningCommandInput,
  StopRunningServerInput,
} from '@consola/conversation/running';
import * as Effect from 'effect/Effect';
import * as Stream from 'effect/Stream';

import { request, subscribe } from '../rpc/client.ts';

export type { RunningServer } from '@consola/conversation/running';
export { runningCommandsOf } from '@consola/conversation/runningCommands';
export type { RunningCommand } from '@consola/conversation/runningCommands';

/**
 * The servers the session's agent has open, as they are and again each time they change, on every
 * session the supervisor opens. A host that does not serve them says nothing.
 */
export const runningServers = () =>
  subscribe(RUNNING_WS_METHODS.subscribeServers, {}, { onDefect: () => Effect.void }).pipe(
    Stream.map((listed) => listed.servers),
  );

/** Stops one of the servers last listed. */
export const stopRunningServer = (server: StopRunningServerInput) =>
  request(RUNNING_WS_METHODS.stopServer, { pid: server.pid, port: server.port });

/** Stops one command the agent left running. */
export const stopRunningCommand = (command: StopRunningCommandInput) =>
  request(RUNNING_WS_METHODS.stopCommand, command);
