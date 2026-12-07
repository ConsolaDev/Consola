import type { OrchestrationV2ThreadProjection, ThreadId } from '@consola/conversation';
import type { RunningServer } from '@consola/conversation/running';
import { runningCommandsOf } from '@consola/conversation/runningCommands';
import type { RunningCommand } from '@consola/conversation/runningCommands';
import type { ItemSource } from '@consola/conversation-client/state/item-source';
import { listedCommands } from '../infoPanel/runningLines';

/**
 * What a session's agent has running, for the info panel: the commands its conversation's thread
 * says it left running, and the local servers its host lists. It belongs to the held conversation,
 * and the panel reaches it through the registry (`useHeldRunning`), so it loads no conversation
 * client.
 *
 * The commands come with the thread, which the window follows anyway: every one the thread says
 * runs is kept, and the view lists those `listedCommands` picks, picked again each time the thread
 * or the servers change, so a command whose turn ends with it still running joins then. The
 * servers are read from the machine, so they are read only while the panel asks (`followServers`,
 * or `lookForServers` for one look); the last list is kept after. It opens no connection: the
 * conversation hands in what it reaches (`sessionConversation.ts`; the website's demo, nothing).
 */

/** What a command printed, as it is followed, or why it cannot be read. */
export type RunningOutput = Parameters<Parameters<NonNullable<ItemSource['commandOutput']>>[1]>[0];

export interface ConversationRunningView {
  /**
   * The commands the panel lists (`listedCommands`), the one that started first first: the ones the
   * agent left running, its monitors, and one it waits on that runs a listed server. Not every
   * command that runs: one a turn waits on is the chat's to show.
   */
  readonly commands: readonly RunningCommand[];
  /** The servers as they were last listed, by port. */
  readonly servers: readonly RunningServer[];
}

/** What the panel draws, and what a row of it does. */
export interface HeldRunning {
  /** The view now: the same object until something in it changes. */
  readonly view: () => ConversationRunningView;
  /** Calls `onChange` after each change of the view; answers the way to stop. */
  readonly subscribe: (onChange: () => void) => () => void;
  /** Keeps the servers up to date until the answer is called. */
  readonly followServers: () => () => void;
  /** Reads the servers once. */
  readonly lookForServers: () => void;
  /**
   * Whether what a command prints can be read: the host serves it for the conversation's own thread,
   * and not for a subagent's.
   */
  readonly hasOutput: (command: RunningCommand) => boolean;
  /** Follows what a command prints until the answer is called; undefined for one with no output. */
  readonly followOutput: (
    command: RunningCommand,
    onChange: (output: RunningOutput) => void,
  ) => (() => void) | undefined;
  /** Stops one command, alone. Rejects with why not, in words. */
  readonly stopCommand: (command: RunningCommand) => Promise<void>;
  /** Stops one server. Rejects with why not, in words. */
  readonly stopServer: (server: RunningServer) => Promise<void>;
}

export interface ConversationRunning extends HeldRunning {
  /** The conversation's thread changed. */
  readonly changed: () => void;
  readonly close: () => void;
}

export interface RunningPorts {
  /** The session's own thread as it is held now. */
  readonly projection: () => OrchestrationV2ThreadProjection | null;
  readonly followServers: (onServers: (servers: readonly RunningServer[]) => void) => () => void;
  /** Reads what a command printed. */
  readonly itemSource: () => Pick<ItemSource, 'commandOutput'>;
  readonly stopCommand: (command: {
    readonly threadId: ThreadId;
    readonly taskId: string;
  }) => Promise<void>;
  readonly stopServer: (server: RunningServer) => Promise<void>;
}

export const NOTHING_RUNNING: ConversationRunningView = { commands: [], servers: [] };

const sameCommand = (a: RunningCommand, b: RunningCommand): boolean =>
  a.key === b.key &&
  a.kind === b.kind &&
  a.command === b.command &&
  a.description === b.description &&
  a.background === b.background &&
  a.canStop === b.canStop &&
  a.output?.itemId === b.output?.itemId &&
  a.output?.threadId === b.output?.threadId &&
  a.startedAt?.epochMilliseconds === b.startedAt?.epochMilliseconds;

const sameServer = (a: RunningServer, b: RunningServer): boolean =>
  a.pid === b.pid &&
  a.port === b.port &&
  a.url === b.url &&
  a.processName === b.processName &&
  a.canStop === b.canStop &&
  a.command?.itemId === b.command?.itemId &&
  a.command?.taskId === b.command?.taskId;

/** `next`, with what did not change as it was, so nothing is drawn again for it. */
function kept<T>(
  before: readonly T[],
  next: readonly T[],
  same: (a: T, b: T) => boolean,
): readonly T[] {
  const rows = next.map((row) => before.find((each) => same(each, row)) ?? row);
  return rows.length === before.length && rows.every((row, index) => row === before[index])
    ? before
    : rows;
}

export function makeConversationRunning(ports: RunningPorts): ConversationRunning {
  let view = NOTHING_RUNNING;
  /** Every command the thread says runs, of which the view lists some. */
  let threadCommands: readonly RunningCommand[] = [];
  let closed = false;
  let followers = 0;
  let stopFollowing: (() => void) | null = null;
  const listeners = new Set<() => void>();

  const show = (next: {
    readonly threadCommands?: readonly RunningCommand[];
    readonly servers?: readonly RunningServer[];
  }) => {
    if (closed) return;
    threadCommands = next.threadCommands ?? threadCommands;
    const servers = kept(view.servers, next.servers ?? view.servers, sameServer);
    const commands = kept(view.commands, listedCommands(threadCommands, servers), sameCommand);
    if (commands === view.commands && servers === view.servers) return;
    view = { commands, servers };
    for (const listener of [...listeners]) listener();
  };

  const ownOutput = ({ output }: RunningCommand): RunningCommand['output'] =>
    output !== null && output.threadId === ports.projection()?.thread.id ? output : null;

  /** Who waits for the next list, and then looks no more. */
  let looking: (() => void) | null = null;

  const followServers = () => {
    if (closed) return () => {};
    followers += 1;
    stopFollowing ??= ports.followServers((servers) => {
      show({ servers });
      looking?.();
    });
    let following = true;
    return () => {
      if (!following) return;
      following = false;
      followers -= 1;
      if (followers > 0) return;
      stopFollowing?.();
      stopFollowing = null;
    };
  };

  return {
    view: () => view,
    subscribe(onChange) {
      listeners.add(onChange);
      return () => {
        listeners.delete(onChange);
      };
    },
    followServers,
    lookForServers() {
      // Followed already, the list is kept up to date.
      if (closed || followers > 0) return;
      const stop = followServers();
      looking = () => {
        looking = null;
        stop();
      };
    },
    hasOutput: (command) => ownOutput(command) !== null,
    followOutput(command, onChange) {
      const output = ownOutput(command);
      if (closed || output === null) return undefined;
      return ports.itemSource().commandOutput?.(output, onChange);
    },
    stopCommand(command) {
      const threadId = ports.projection()?.thread.id;
      if (threadId === undefined || command.taskId === null) {
        return Promise.reject(new Error('This command cannot be stopped by itself.'));
      }
      return ports.stopCommand({ threadId, taskId: command.taskId });
    },
    stopServer: (server) => ports.stopServer(server),
    changed() {
      const projection = ports.projection();
      show({ threadCommands: projection === null ? [] : runningCommandsOf(projection) });
    },
    close() {
      if (closed) return;
      closed = true;
      listeners.clear();
      stopFollowing?.();
      stopFollowing = null;
    },
  };
}
