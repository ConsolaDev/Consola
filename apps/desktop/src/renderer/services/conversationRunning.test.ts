import { ThreadId, TurnItemId } from '@consola/conversation';
import type { OrchestrationV2ThreadProjection } from '@consola/conversation';
import type { RunningServer } from '@consola/conversation/running';
import { describe, expect, it, vi } from 'vitest';
import { makeConversationRunning } from './conversationRunning';
import type { RunningPorts } from './conversationRunning';

const THREAD = ThreadId.make('thread-sprocket');

const item = (id: string, runId: string) => ({
  id,
  threadId: THREAD,
  runId,
  providerThreadId: 'provider-thread',
  nativeItemRef: { nativeId: `native-${id}` },
  type: 'command_execution',
  status: 'running',
  title: null,
  input: id,
  startedAt: { epochMilliseconds: 1 },
});

/**
 * A thread whose agent runs these commands, each named by its item: the ones an earlier turn left
 * running (`left`), and the ones the last turn (`turn`, under way unless said) started (`waited`),
 * which it waits on while it runs.
 */
const threadOf = ({
  left = [],
  waited = [],
  turn = 'running',
}: {
  readonly left?: readonly string[];
  readonly waited?: readonly string[];
  readonly turn?: 'running' | 'completed';
}) =>
  ({
    thread: { id: THREAD },
    providerThreads: [{ id: 'provider-thread', providerSessionId: 'provider-session' }],
    providerSessions: [
      { id: 'provider-session', capabilities: { tools: { supportsBackgroundStop: true } } },
    ],
    runs: [
      { id: 'run-1', status: 'completed' },
      { id: 'run-2', status: turn },
    ],
    turnItems: [...left.map((id) => item(id, 'run-1')), ...waited.map((id) => item(id, 'run-2'))],
  }) as unknown as OrchestrationV2ThreadProjection;

/** A thread whose agent left these commands running, each named by its item. */
const projectionOf = (...commands: readonly string[]) => threadOf({ left: commands });

/** A server, and the command's item that runs it, when it is known. */
const server = (port: number, itemId?: string): RunningServer => ({
  pid: port,
  port,
  url: `http://localhost:${port}`,
  processName: 'node',
  command:
    itemId === undefined
      ? null
      : { threadId: THREAD, itemId: TurnItemId.make(itemId), taskId: `native-${itemId}` },
  canStop: true,
});

function setup(first: OrchestrationV2ThreadProjection | null = projectionOf()) {
  let projection = first;
  let say: (servers: readonly RunningServer[]) => void = () => {};
  const stopFollowing = vi.fn<() => void>();
  const followServers = vi.fn<RunningPorts['followServers']>((onServers) => {
    say = onServers;
    return stopFollowing;
  });
  const stopCommand = vi.fn<RunningPorts['stopCommand']>(async () => {});
  const stopOutput = vi.fn<() => void>();
  const commandOutput = vi.fn(() => stopOutput);
  const running = makeConversationRunning({
    projection: () => projection,
    followServers,
    itemSource: () => ({ commandOutput }),
    stopCommand,
    stopServer: async () => {},
  });
  const changed = vi.fn<() => void>();
  running.subscribe(changed);
  return {
    running,
    changed,
    followServers,
    stopFollowing,
    stopCommand,
    commandOutput,
    stopOutput,
    list: (...ports: readonly number[]) => say(ports.map((port) => server(port))),
    listServers: (...servers: readonly RunningServer[]) => say(servers),
    move(next: OrchestrationV2ThreadProjection | null) {
      projection = next;
      running.changed();
    },
  };
}

describe("the commands a conversation's agent runs", () => {
  it('come and go with its thread', () => {
    const { running, move } = setup();
    move(projectionOf('pnpm dev', 'sleep 60'));
    expect(running.view().commands.map((each) => each.command)).toEqual(['pnpm dev', 'sleep 60']);
    move(projectionOf('sleep 60'));
    expect(running.view().commands.map((each) => each.command)).toEqual(['sleep 60']);
    move(null);
    expect(running.view().commands).toEqual([]);
  });

  it('are the same objects while nothing about them changes, and nobody is told', () => {
    const { running, changed, move } = setup();
    move(projectionOf('pnpm dev'));
    const before = running.view();
    // Every word the agent streams is a change of the thread.
    move(projectionOf('pnpm dev'));
    expect(running.view()).toBe(before);
    expect(changed).toHaveBeenCalledTimes(1);
  });

  it('leave out one its turn waits on, until the turn ends with it still running', () => {
    const { running, changed, move } = setup();
    const named = () => running.view().commands.map((each) => each.command);
    move(threadOf({ waited: ['ls'] }));
    expect(named()).toEqual([]);
    expect(changed).not.toHaveBeenCalled();
    // The turn is over, and the agent left it running.
    move(threadOf({ waited: ['ls'], turn: 'completed' }));
    expect(named()).toEqual(['ls']);
    expect(running.view().commands[0]?.background).toBe(true);
    move(threadOf({ turn: 'completed' }));
    expect(named()).toEqual([]);
  });

  it('take in one its turn waits on while a server of its is listed, and not after', () => {
    const { running, move, listServers } = setup();
    const named = () => running.view().commands.map((each) => each.command);
    running.followServers();
    move(threadOf({ waited: ['pnpm dev', 'ls'] }));
    expect(named()).toEqual([]);
    listServers(server(5173, 'pnpm dev'), server(8080));
    expect(named()).toEqual(['pnpm dev']);
    listServers(server(8080));
    expect(named()).toEqual([]);
  });

  it('stay the same objects while what is listed does not change, and nobody is told', () => {
    const { running, changed, move, listServers } = setup();
    running.followServers();
    move(threadOf({ left: ['pnpm dev'] }));
    const before = running.view();
    expect(changed).toHaveBeenCalledTimes(1);
    // Quick commands its turn waits on come and go, and a server of its own command is listed.
    move(threadOf({ left: ['pnpm dev'], waited: ['ls'] }));
    move(threadOf({ left: ['pnpm dev'], waited: ['ls', 'git status'] }));
    move(threadOf({ left: ['pnpm dev'] }));
    expect(running.view()).toBe(before);
    expect(changed).toHaveBeenCalledTimes(1);
    listServers(server(5173, 'pnpm dev'));
    expect(running.view().commands).toBe(before.commands);
    expect(changed).toHaveBeenCalledTimes(2);
  });

  it('are stopped in the thread that runs them, by the name the thread gives them', async () => {
    const { running, move, stopCommand } = setup();
    move(projectionOf('pnpm dev'));
    const [command] = running.view().commands;
    if (command === undefined) throw new Error('no command');
    await running.stopCommand(command);
    expect(stopCommand).toHaveBeenCalledWith({ threadId: THREAD, taskId: 'native-pnpm dev' });
    await expect(running.stopCommand({ ...command, taskId: null })).rejects.toThrow('by itself');
  });

  it('are read only once their row asks, and not where they have no output', () => {
    const { running, move, commandOutput, stopOutput } = setup();
    move(projectionOf('pnpm dev'));
    const [command] = running.view().commands;
    if (command === undefined) throw new Error('no command');
    expect(commandOutput).not.toHaveBeenCalled();
    running.followOutput(command, () => {})?.();
    expect(commandOutput).toHaveBeenCalledWith(
      { threadId: THREAD, itemId: 'pnpm dev' },
      expect.any(Function),
    );
    expect(stopOutput).toHaveBeenCalledTimes(1);
    expect(running.hasOutput(command)).toBe(true);
    // One with no item, and a subagent's, whose thread the host does not serve.
    const theirs = {
      threadId: ThreadId.make('thread-of-a-subagent'),
      itemId: command.output?.itemId,
    };
    for (const output of [null, theirs]) {
      const unread = { ...command, output } as typeof command;
      expect(running.hasOutput(unread)).toBe(false);
      expect(running.followOutput(unread, () => {})).toBeUndefined();
    }
    expect(commandOutput).toHaveBeenCalledTimes(1);
  });
});

describe("a conversation's servers", () => {
  it('are followed only while somebody asks, once for all who ask', () => {
    const { running, followServers, stopFollowing, list } = setup();
    expect(followServers).not.toHaveBeenCalled();
    const first = running.followServers();
    const second = running.followServers();
    expect(followServers).toHaveBeenCalledTimes(1);
    list(5173);
    expect(running.view().servers.map(({ port }) => port)).toEqual([5173]);
    first();
    first();
    expect(stopFollowing).not.toHaveBeenCalled();
    second();
    expect(stopFollowing).toHaveBeenCalledTimes(1);
    // What was last known is kept, for a folded section.
    expect(running.view().servers).toHaveLength(1);
    running.followServers();
    expect(followServers).toHaveBeenCalledTimes(2);
  });

  it('are looked for once, and no more until asked again', () => {
    const { running, followServers, stopFollowing, list } = setup();
    running.lookForServers();
    // A second look while the first waits is the same one.
    running.lookForServers();
    expect(followServers).toHaveBeenCalledTimes(1);
    expect(stopFollowing).not.toHaveBeenCalled();
    list(5173);
    expect(running.view().servers).toHaveLength(1);
    expect(stopFollowing).toHaveBeenCalledTimes(1);
    running.lookForServers();
    expect(followServers).toHaveBeenCalledTimes(2);
    list();
    expect(running.view().servers).toEqual([]);
    expect(stopFollowing).toHaveBeenCalledTimes(2);
  });

  it('go on being followed when a section opens while a look waits', () => {
    const { running, followServers, stopFollowing, list } = setup();
    running.lookForServers();
    const stop = running.followServers();
    expect(followServers).toHaveBeenCalledTimes(1);
    list(5173);
    expect(stopFollowing).not.toHaveBeenCalled();
    // One that is followed needs no look.
    running.lookForServers();
    expect(followServers).toHaveBeenCalledTimes(1);
    stop();
    expect(stopFollowing).toHaveBeenCalledTimes(1);
  });

  it('tell nobody of a list that says the same', () => {
    const { running, changed, list } = setup();
    running.followServers();
    list(5173, 8080);
    const before = running.view();
    list(5173, 8080);
    expect(running.view()).toBe(before);
    expect(changed).toHaveBeenCalledTimes(1);
  });

  it('are let go with the conversation', () => {
    const { running, stopFollowing, followServers, list } = setup();
    running.followServers();
    running.close();
    expect(stopFollowing).toHaveBeenCalledTimes(1);
    list(5173);
    expect(running.view().servers).toEqual([]);
    running.followServers();
    expect(followServers).toHaveBeenCalledTimes(1);
  });
});
