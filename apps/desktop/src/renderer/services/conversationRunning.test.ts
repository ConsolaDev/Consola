import { ThreadId } from '@consola/conversation';
import type { OrchestrationV2ThreadProjection } from '@consola/conversation';
import type { RunningServer } from '@consola/conversation/running';
import { describe, expect, it, vi } from 'vitest';
import { makeConversationRunning } from './conversationRunning';
import type { RunningPorts } from './conversationRunning';

const THREAD = ThreadId.make('thread-sprocket');

/** A thread whose agent runs these commands, each named by its item. */
const projectionOf = (...commands: readonly string[]) =>
  ({
    thread: { id: THREAD },
    providerThreads: [{ id: 'provider-thread', providerSessionId: 'provider-session' }],
    providerSessions: [
      { id: 'provider-session', capabilities: { tools: { supportsBackgroundStop: true } } },
    ],
    runs: [{ id: 'run-1', status: 'completed' }],
    turnItems: commands.map((id) => ({
      id,
      threadId: THREAD,
      runId: 'run-1',
      providerThreadId: 'provider-thread',
      nativeItemRef: { nativeId: `native-${id}` },
      type: 'command_execution',
      status: 'running',
      title: null,
      input: id,
      startedAt: { epochMilliseconds: 1 },
    })),
  }) as unknown as OrchestrationV2ThreadProjection;

const server = (port: number): RunningServer => ({
  pid: port,
  port,
  url: `http://localhost:${port}`,
  processName: 'node',
  command: null,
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
    list: (...ports: readonly number[]) => say(ports.map(server)),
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
