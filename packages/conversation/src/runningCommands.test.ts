import * as DateTime from 'effect/DateTime';
import { describe, expect, it } from 'vite-plus/test';

import { runningCommandsOf } from './runningCommands.ts';
import type { RunningCommandsInput } from './runningCommands.ts';

const at = (seconds: number) => DateTime.makeUnsafe(seconds * 1000);

const PROVIDER_THREAD = 'provider-thread-1';

interface Thread {
  readonly tasks?: ReadonlyArray<Record<string, unknown>>;
  readonly items?: ReadonlyArray<Record<string, unknown>>;
  readonly run?: string;
  readonly stops?: boolean;
}

/** A thread with one provider thread, one run (`run-1`) and what the test puts in them. */
const thread = ({ tasks = [], items = [], run = 'completed', stops = true }: Thread) =>
  ({
    providerThreads: [
      { id: PROVIDER_THREAD, providerSessionId: 'session-1', pendingBackgroundTasks: tasks },
    ],
    providerSessions: [
      { id: 'session-1', capabilities: { tools: { supportsBackgroundStop: stops } } },
    ],
    runs: [{ id: 'run-1', ordinal: 1, status: run }],
    turnItems: items,
  }) as unknown as RunningCommandsInput;

const item = (id: string, over: Record<string, unknown> = {}) => ({
  id,
  threadId: 'thread-1',
  runId: 'run-1',
  providerThreadId: PROVIDER_THREAD,
  nativeItemRef: { nativeId: `native-${id}` },
  type: 'command_execution',
  status: 'running',
  title: null,
  input: 'sleep 60',
  startedAt: at(10),
  ...over,
});

const task = (taskId: string, over: Record<string, unknown> = {}) => ({
  taskId,
  kind: 'command',
  ...over,
});

const brief = (input: Thread) =>
  runningCommandsOf(thread(input)).map(({ taskId, background, canStop }) => ({
    taskId,
    background,
    canStop,
  }));

describe('the commands a thread has running', () => {
  it('are none for a thread that runs none', () => {
    expect(runningCommandsOf(thread({}))).toEqual([]);
    expect(
      runningCommandsOf(thread({ items: [item('a', { status: 'completed' })], run: 'running' })),
    ).toEqual([]);
  });

  it('list a command the turn waits on, while the turn runs, with no stop of its own', () => {
    expect(brief({ items: [item('a')], run: 'running' })).toEqual([
      { taskId: 'native-a', background: false, canStop: false },
    ]);
  });

  it('list a command whose turn is over as left running, with a stop', () => {
    for (const run of ['completed', 'failed', 'interrupted', 'waiting']) {
      expect(brief({ items: [item('a')], run })).toEqual([
        { taskId: 'native-a', background: true, canStop: true },
      ]);
    }
  });

  it('list what Claude left running, during a turn too, once and from its settled call', () => {
    const [command, ...others] = runningCommandsOf(
      thread({
        run: 'running',
        tasks: [
          task('bash-1', {
            command: 'pnpm dev',
            description: 'pnpm dev',
            nativeItemId: 'native-a',
            itemId: 'a',
            sourceThreadId: 'thread-1',
          }),
        ],
        items: [
          item('a', { status: 'completed', input: 'pnpm dev', title: 'Start the dev server' }),
        ],
      }),
    );
    expect(others).toEqual([]);
    expect(command).toEqual({
      key: 'a',
      kind: 'command',
      taskId: 'bash-1',
      providerThreadId: PROVIDER_THREAD,
      output: { threadId: 'thread-1', itemId: 'a' },
      description: 'Start the dev server',
      command: 'pnpm dev',
      background: true,
      canStop: true,
      startedAt: at(10),
    });
  });

  it('keep one key for a command’s whole life, waited on and then left running', () => {
    const tasks = [task('bash-1', { itemId: 'a', sourceThreadId: 'thread-1' })];
    const lives = [
      runningCommandsOf(thread({ run: 'running', items: [item('a')] })),
      runningCommandsOf(thread({ run: 'running', tasks, items: [item('a')] })),
      runningCommandsOf(thread({ tasks, items: [item('a', { status: 'completed' })] })),
      // One whose call is gone from the thread, or in a subagent's.
      runningCommandsOf(thread({ tasks })),
    ];
    for (const commands of lives) {
      expect(commands.map(({ key }) => key)).toEqual(['a']);
    }
  });

  it('find the item of a task by its call alone, and never list the call beside it', () => {
    expect(
      brief({
        tasks: [task('bash-1', { nativeItemId: 'native-a' })],
        items: [item('a'), item('b')],
      }),
    ).toEqual([
      { taskId: 'bash-1', background: true, canStop: true },
      { taskId: 'native-b', background: true, canStop: true },
    ]);
  });

  it('show a command an old Claude lists as a task while its turn still waits on it as waited on', () => {
    expect(
      brief({
        run: 'running',
        tasks: [task('bash-1', { nativeItemId: 'native-a' })],
        items: [item('a')],
      }),
    ).toEqual([{ taskId: 'bash-1', background: false, canStop: false }]);
  });

  it('list monitors, and no subagent, no other task and nothing that ended', () => {
    expect(
      runningCommandsOf(
        thread({
          tasks: [
            task('m', { kind: 'monitor', command: 'tail -f x', description: 'Watch the log' }),
            task('s', { kind: 'subagent' }),
            task('w', { kind: 'background_task' }),
            task('gone', { ended: true }),
          ],
          items: [item('c', { monitor: true, startedAt: at(1) })],
        }),
      ).map(({ kind, taskId, description }) => [kind, taskId, description]),
    ).toEqual([
      ['monitor', 'native-c', null],
      ['monitor', 'm', 'Watch the log'],
    ]);
  });

  it('name a subagent’s command by its item in the subagent’s own thread', () => {
    expect(
      runningCommandsOf(
        thread({
          tasks: [
            task('bash-1', {
              command: 'pnpm test --watch',
              itemId: 'sub-item',
              sourceThreadId: 'sub-thread',
              parentTaskId: 'agent-1',
            }),
          ],
        }),
      ),
    ).toMatchObject([
      {
        output: { threadId: 'sub-thread', itemId: 'sub-item' },
        command: 'pnpm test --watch',
        description: null,
        startedAt: null,
      },
    ]);
  });

  it('say no words twice: a description that is the command is no description', () => {
    expect(
      runningCommandsOf(thread({ items: [item('a', { title: ' sleep 60 ' })], run: 'running' })),
    ).toMatchObject([{ command: 'sleep 60', description: null }]);
  });

  it('offer no stop where the harness has none, or where nothing names the command', () => {
    expect(brief({ items: [item('a')], stops: false })).toMatchObject([{ canStop: false }]);
    expect(brief({ items: [item('a', { nativeItemRef: null })] })).toEqual([
      { taskId: null, background: true, canStop: false },
    ]);
  });

  it('leave out a command that waits for an answer and one of a turn that was rolled back', () => {
    expect(brief({ items: [item('a', { status: 'waiting' })], run: 'running' })).toEqual([]);
    expect(brief({ items: [item('a')], run: 'rolled_back' })).toEqual([]);
  });

  it('come in the order they started, the ones with no known start last', () => {
    expect(
      brief({
        tasks: [task('unknown')],
        items: [item('late', { startedAt: at(30) }), item('early', { startedAt: at(5) })],
      }).map(({ taskId }) => taskId),
    ).toEqual(['native-early', 'native-late', 'unknown']);
  });
});
