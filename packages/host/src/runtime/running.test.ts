import { ThreadId, TurnItemId } from '@consola/conversation';
import { ProviderAdapterProtocolError } from '@consola/harness-core/server/ProviderAdapter';
import type * as PortScanner from '@consola/orchestration/preview/PortScanner.ts';
import { PreviewStopLocalServerError } from '@consola/orchestration/contracts/index.ts';
import * as Effect from 'effect/Effect';
import * as Fiber from 'effect/Fiber';
import * as Option from 'effect/Option';
import * as Stream from 'effect/Stream';
import { describe, expect, it } from 'vite-plus/test';
import { makeCommandStop, makeRunningServers } from './running.ts';

type Ports = PortScanner.PortDiscovery['Service'];
type Server = Effect.Success<ReturnType<Ports['scan']>>[number];
type Listener = Parameters<Ports['subscribe']>[1];

type Agent = NonNullable<Server['agent']>;

const server = (
  port: number,
  thread: string | null,
  pid: number | null = port,
  agent: Partial<Agent> = {},
): Server => ({
  host: 'localhost',
  port,
  url: `http://localhost:${port}`,
  processName: 'node',
  pid,
  terminal: null,
  agent: thread === null ? null : { threadId: ThreadId.make(thread), stoppable: true, ...agent },
});

/** A scanner a test fills: what it lists, who holds and follows it, and what it was told to stop. */
const fakePorts = (
  initial: readonly Server[],
  fails?: PreviewStopLocalServerError,
  unreadable?: PreviewStopLocalServerError,
) => {
  const state = {
    listed: initial,
    held: 0,
    listeners: new Set<Listener>(),
    stopped: [] as Array<{ pid: number; port: number }>,
  };
  const ports: Parameters<typeof makeRunningServers>[0] = {
    scan: () => Effect.sync(() => state.listed),
    check: Effect.suspend(() =>
      unreadable === undefined ? Effect.succeed(state.listed) : Effect.fail(unreadable),
    ),
    retain: Effect.acquireRelease(
      Effect.sync(() => {
        state.held += 1;
      }),
      () =>
        Effect.sync(() => {
          state.held -= 1;
        }),
    ),
    subscribe: (_input, listener) =>
      Effect.acquireRelease(
        Effect.sync(() => {
          state.listeners.add(listener);
        }),
        () => Effect.sync(() => state.listeners.delete(listener)),
      ),
    stopServer: (input) =>
      Effect.suspend(() => {
        state.stopped.push(input);
        return fails === undefined ? Effect.void : Effect.fail(fails);
      }),
  };
  const list = (servers: readonly Server[]) =>
    Effect.gen(function* () {
      state.listed = servers;
      yield* Effect.forEach([...state.listeners], (listener) => listener(servers));
    });
  return { state, ports, list };
};

/** The command that runs a server, as its harness says. */
const runBy = (taskId: string, background = true): Partial<Agent> => ({
  command: {
    threadId: ThreadId.make('session-one'),
    itemId: TurnItemId.make(`item-${taskId}`),
    taskId,
    background,
  },
});

const noStop: Parameters<typeof makeRunningServers>[2] = () => Effect.void;

const ownsOne = (id: ThreadId) => Effect.succeed(id === 'session-one' || id === 'one-side');

describe('the servers a session is shown', () => {
  it('are its own threads’ alone, as they change, and the machine is read only while one follows', () =>
    Effect.runPromise(
      Effect.gen(function* () {
        const { state, ports, list } = fakePorts([
          server(3000, 'session-one'),
          server(3001, 'session-two'),
          server(3002, null),
          server(3003, 'session-one', null),
        ]);
        const running = makeRunningServers(ports, ownsOne, noStop);
        expect(state.held).toBe(0);

        const seen: number[][] = [];
        const following = yield* running.servers.pipe(
          Stream.runForEach((servers) =>
            Effect.sync(() => {
              seen.push(servers.map(({ port }) => port));
            }),
          ),
          Effect.forkChild,
        );
        while (state.listeners.size === 0) yield* Effect.sleep('1 millis');
        yield* Effect.sleep('5 millis');
        expect(state.held).toBe(1);
        expect(seen).toEqual([[3000]]);

        // Another session's change says nothing here; a side chat's server is this session's.
        yield* list([server(3000, 'session-one'), server(3009, 'session-two')]);
        yield* Effect.sleep('5 millis');
        yield* list([server(3000, 'session-one'), server(3004, 'one-side')]);
        yield* Effect.sleep('5 millis');
        expect(seen).toEqual([[3000], [3000, 3004]]);

        yield* Fiber.interrupt(following);
        expect(state.held).toBe(0);
        expect(state.listeners.size).toBe(0);
      }),
    ));

  it('say which command runs each, and which can be stopped', () =>
    Effect.runPromise(
      Effect.gen(function* () {
        const { ports } = fakePorts([
          server(3000, 'session-one', 41, runBy('left')),
          server(3001, 'session-one', 42, runBy('waited', false)),
          server(3002, 'session-one', 43),
          server(3003, 'session-one', 44, { stoppable: false }),
        ]);
        const head = yield* makeRunningServers(ports, ownsOne, noStop).servers.pipe(
          Stream.take(1),
          Stream.runCollect,
        );
        expect([...head][0]?.map(({ port, command, canStop }) => [port, command, canStop])).toEqual(
          [
            [3000, { threadId: 'session-one', itemId: 'item-left', taskId: 'left' }, true],
            [3001, { threadId: 'session-one', itemId: 'item-waited', taskId: 'waited' }, false],
            [3002, null, true],
            [3003, null, false],
          ],
        );
      }),
    ));

  it('say where each is opened, and nothing of the thread that started it', () =>
    Effect.runPromise(
      Effect.gen(function* () {
        const { ports } = fakePorts([server(3000, 'session-one')]);
        const head = yield* makeRunningServers(ports, ownsOne, noStop).servers.pipe(
          Stream.take(1),
          Stream.runCollect,
        );
        expect([...head]).toEqual([
          [
            {
              pid: 3000,
              port: 3000,
              url: 'http://localhost:3000',
              processName: 'node',
              command: null,
              canStop: true,
            },
          ],
        ]);
      }),
    ));
});

describe('stopping a server', () => {
  const stopping = (
    listed: readonly Server[],
    input: { pid: number; port: number },
    fails?: PreviewStopLocalServerError,
    unreadable?: PreviewStopLocalServerError,
  ) =>
    Effect.runPromise(
      Effect.gen(function* () {
        const { state, ports } = fakePorts(listed, fails, unreadable);
        const commands: Array<{ threadId: string; taskId: string }> = [];
        const answer = yield* makeRunningServers(ports, ownsOne, (command) =>
          Effect.sync(() => {
            commands.push(command);
          }),
        )
          .stopServer(input)
          .pipe(
            Effect.match({
              onFailure: (error) => ({ reason: error.reason, message: error.message }),
              onSuccess: () => 'stopped' as const,
            }),
          );
        return { answer, stopped: state.stopped, commands };
      }),
    );

  it('stops one of its own', async () => {
    expect(
      await stopping([server(3000, 'session-one', 41)], { pid: 41, port: 3000 }),
    ).toMatchObject({
      answer: 'stopped',
      stopped: [{ pid: 41, port: 3000 }],
      commands: [],
    });
  });

  it('stops nothing that is another session’s, nobody’s, or another process on the port', async () => {
    const listed = [
      server(3000, 'session-one', 41),
      server(3001, 'session-two', 42),
      server(3002, null, 43),
    ];
    for (const input of [
      { pid: 42, port: 3001 },
      { pid: 43, port: 3002 },
      { pid: 42, port: 3000 },
      { pid: 41, port: 3001 },
      { pid: 99, port: 9999 },
    ]) {
      expect(await stopping(listed, input)).toMatchObject({
        answer: { reason: 'not-running', message: 'This server is no longer running.' },
        stopped: [],
      });
    }
  });

  it('stops one a command runs through that command, in the thread that runs it, and signals nothing', async () => {
    const listed = [server(3000, 'one-side', 41, runBy('bash-1'))];
    expect(await stopping(listed, { pid: 41, port: 3000 })).toEqual({
      answer: 'stopped',
      stopped: [],
      commands: [{ threadId: 'one-side', taskId: 'bash-1' }],
    });
  });

  it('signals no server that shares the agent’s own processes', async () => {
    const listed = [server(3000, 'session-one', 41, { stoppable: false })];
    expect(await stopping(listed, { pid: 41, port: 3000 })).toMatchObject({
      answer: { reason: 'unsupported', message: expect.stringContaining('on its own') },
      stopped: [],
      commands: [],
    });
  });

  it('says it could not check, and stops nothing, when the machine cannot be read', async () => {
    expect(
      await stopping(
        [server(3000, 'session-one', 41)],
        { pid: 41, port: 3000 },
        undefined,
        new PreviewStopLocalServerError({ reason: 'unchecked' }),
      ),
    ).toMatchObject({
      answer: {
        reason: 'failed',
        message: 'Consola could not check what is running. Try again.',
      },
      stopped: [],
    });
  });

  it('says why one could not be stopped', async () => {
    const listed = [server(3000, 'session-one', 41)];
    const told = async (reason: PreviewStopLocalServerError['reason']) =>
      (await stopping(listed, { pid: 41, port: 3000 }, new PreviewStopLocalServerError({ reason })))
        .answer;
    expect(await told('not-found')).toMatchObject({ reason: 'not-running' });
    expect(await told('shared-group')).toEqual({
      reason: 'unsupported',
      message: expect.stringContaining('Consola'),
    });
    expect(await told('signal-failed')).toMatchObject({ reason: 'failed' });
  });
});

describe('stopping a command', () => {
  type Harness = 'stops' | 'fails' | 'cannot' | 'gone';

  /** A stop asked of a thread whose agent left `bash-1` running and waits on `native-waited`. */
  const stopping = (
    asked: { readonly threadId: string; readonly taskId: string },
    harness: Harness = 'stops',
  ) =>
    Effect.runPromise(
      Effect.gen(function* () {
        const stopped: Array<{ thread: string; taskId: string }> = [];
        const runtime =
          harness === 'cannot'
            ? {}
            : {
                stopCommand: (input: {
                  readonly providerThread: { readonly id: string };
                  readonly taskId: string;
                }) =>
                  Effect.suspend(() => {
                    stopped.push({ thread: input.providerThread.id, taskId: input.taskId });
                    return harness === 'fails'
                      ? Effect.fail(
                          new ProviderAdapterProtocolError({
                            driver: 'claudeAgent' as never,
                            detail: 'Claude did not stop the command.',
                          }),
                        )
                      : Effect.void;
                  }),
              };
        const records = {
          providerThreads: [
            {
              id: 'provider-thread-1',
              providerSessionId: 'provider-session-1',
              pendingBackgroundTasks: [
                { taskId: 'bash-1', kind: 'command', command: 'pnpm dev' },
                { taskId: 'bash-ended', kind: 'command', ended: true },
                { taskId: 'agent-1', kind: 'subagent' },
              ],
            },
          ],
          providerSessions: [
            { id: 'provider-session-1', capabilities: { tools: { supportsBackgroundStop: true } } },
          ],
          runs: [{ id: 'run-1', status: 'running' }],
          turnItems: [
            {
              id: 'waited',
              threadId: 'session-one',
              type: 'command_execution',
              status: 'running',
              input: 'sleep 60',
              title: null,
              runId: 'run-1',
              providerThreadId: 'provider-thread-1',
              nativeItemRef: { nativeId: 'native-waited' },
              startedAt: null,
            },
          ],
        };
        const orchestrator = {
          getThreadRecords: () => Effect.succeed(records),
        } as unknown as Parameters<typeof makeCommandStop>[0];
        const sessions = {
          get: () => Effect.succeed(harness === 'gone' ? Option.none() : Option.some(runtime)),
        } as unknown as Parameters<typeof makeCommandStop>[1];
        const answer = yield* makeCommandStop(
          orchestrator,
          sessions,
          ownsOne,
        )({ threadId: ThreadId.make(asked.threadId), taskId: asked.taskId }).pipe(
          Effect.match({
            onFailure: (error) => ({ reason: error.reason, message: error.message }),
            onSuccess: () => 'stopped' as const,
          }),
        );
        return { answer, stopped };
      }),
    );

  const LEFT_RUNNING = { threadId: 'session-one', taskId: 'bash-1' };
  const NOT_RUNNING = {
    answer: { reason: 'not-running', message: 'This command is no longer running.' },
    stopped: [],
  };

  it('stops one the agent left running, through the harness that runs it', async () => {
    expect(await stopping(LEFT_RUNNING)).toEqual({
      answer: 'stopped',
      stopped: [{ thread: 'provider-thread-1', taskId: 'bash-1' }],
    });
  });

  it('stops nothing in another session', async () => {
    expect(await stopping({ ...LEFT_RUNNING, threadId: 'session-two' })).toEqual(NOT_RUNNING);
  });

  it('has nothing to do for one that has ended, and fails at nothing', async () => {
    for (const taskId of ['bash-ended', 'agent-1', 'no-such-task', 'waited', '4242']) {
      expect(await stopping({ ...LEFT_RUNNING, taskId })).toEqual({
        answer: 'stopped',
        stopped: [],
      });
    }
    expect(await stopping(LEFT_RUNNING, 'gone')).toEqual({ answer: 'stopped', stopped: [] });
  });

  it('never stops one the turn waits on', async () => {
    expect(await stopping({ ...LEFT_RUNNING, taskId: 'native-waited' })).toMatchObject({
      answer: { reason: 'unsupported' },
      stopped: [],
    });
  });

  it('says so when the harness stops none by itself, or did not stop this one', async () => {
    expect(await stopping(LEFT_RUNNING, 'cannot')).toEqual({
      answer: {
        reason: 'unsupported',
        message: 'This agent cannot stop one command by itself.',
      },
      stopped: [],
    });
    expect((await stopping(LEFT_RUNNING, 'fails')).answer).toEqual({
      reason: 'failed',
      message: 'The command could not be stopped.',
    });
  });
});
