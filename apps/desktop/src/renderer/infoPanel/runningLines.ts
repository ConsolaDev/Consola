import type { RunningServer } from '@consola/conversation/running';
import type { RunningCommand } from '@consola/conversation/runningCommands';

/**
 * What a command's row calls it: what the agent says it does, else the first line of the command,
 * as it is shown.
 */
export function commandName(command: Pick<RunningCommand, 'description' | 'command'>): string {
  const first = command.command?.split('\n').find((line) => line.trim().length > 0);
  return command.description ?? first?.trim() ?? 'Command';
}

/** What a server's row calls it, as a person would type it. */
export const serverName = (server: Pick<RunningServer, 'port'>): string =>
  `localhost:${server.port}`;

/** The heading's note: how many run, or nothing. */
export const runningCount = (count: number): string | undefined =>
  count === 0 ? undefined : String(count);

/** A command's row, and the servers it runs. */
export interface CommandGroup<Command, Server> {
  readonly command: Command;
  readonly servers: readonly Server[];
}

/** The server is the command's: the host names the command's item, in its thread. */
const runs = (
  command: Pick<RunningCommand, 'output'>,
  server: Pick<RunningServer, 'command'>,
): boolean =>
  server.command !== null &&
  server.command.itemId === command.output?.itemId &&
  server.command.threadId === command.output.threadId;

/**
 * The commands the section lists, in their order: the ones the agent left running and does not wait
 * on, its monitors, and one it still waits on that runs a listed server, so the server is drawn
 * under it. Any other command a turn waits on is the chat's to show, however long it runs: it joins
 * once its turn ends with it still running, as the thread then says it was left running.
 */
export function listedCommands<
  Command extends Pick<RunningCommand, 'background' | 'kind' | 'output'>,
>(
  commands: readonly Command[],
  servers: ReadonlyArray<Pick<RunningServer, 'command'>>,
): readonly Command[] {
  return commands.filter(
    (command) =>
      command.background ||
      command.kind === 'monitor' ||
      servers.some((server) => runs(command, server)),
  );
}

/**
 * What the section draws: each command with the servers it runs, then the servers that stand on
 * their own (nobody knows their command, or it is not listed here: a side chat's, a subagent's).
 */
export function runningGroups<
  Command extends Pick<RunningCommand, 'output'>,
  Server extends Pick<RunningServer, 'command'>,
>(
  commands: readonly Command[],
  servers: readonly Server[],
): {
  readonly groups: ReadonlyArray<CommandGroup<Command, Server>>;
  readonly alone: readonly Server[];
} {
  return {
    groups: commands.map((command) => ({
      command,
      servers: servers.filter((server) => runs(command, server)),
    })),
    alone: servers.filter((server) => !commands.some((command) => runs(command, server))),
  };
}
