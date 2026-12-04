// @effect-diagnostics nodeBuiltinImport:off - It listens on real ports with real processes.
import { spawn } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import { existsSync } from 'node:fs';
import { createServer } from 'node:net';
import type { AddressInfo } from 'node:net';
import * as NodeServices from '@effect/platform-node/NodeServices';
import { assert, describe, it } from '@effect/vitest';
import { ThreadId, TurnItemId } from '@consola/conversation';
import { AGENT_THREAD_ENV } from '@consola/harness-core/server/ProviderHost';
import * as HostProcess from '@consola/harness-core/server/HostProcess';
import * as ProcessRunner from '@consola/harness-core/server/processRunner';
import * as Effect from 'effect/Effect';
import * as TestClock from 'effect/testing/TestClock';
import * as FileSystem from 'effect/FileSystem';
import * as Layer from 'effect/Layer';
import * as FetchHttpClient from 'effect/http/FetchHttpClient';
import type * as ChildProcessSpawner from 'effect/process/ChildProcessSpawner';

import * as BackgroundPolicy from '../background/BackgroundPolicy.ts';
import * as PortScanner from './PortScanner.ts';

const layerPolicy = Layer.mock(BackgroundPolicy.BackgroundPolicy)({
  shouldRunOpportunisticWork: Effect.succeed(false),
});

/** A process of the fake machine: its parent, its environment's thread when it can be read. */
interface FakeProcess {
  readonly ppid: number;
  readonly command: string;
  readonly thread?: string;
  readonly port?: number;
  /** The group it is in, when that is another's. */
  readonly pgid?: number;
  /** The file its output goes to. */
  readonly prints?: string;
  /** The rest of its environment. */
  readonly env?: string;
}

const output = (stdout: string): ProcessRunner.ProcessRunOutput => ({
  stdout,
  stderr: '',
  code: 0 as ChildProcessSpawner.ExitCode,
  timedOut: false,
  stdoutTruncated: false,
  stderrTruncated: false,
  stdoutInvalidUtf8: false,
  stderrInvalidUtf8: false,
});

/** The scanner over a Mac that holds these processes; `ran` collects what it asked of it. */
const fakeMac = (
  processes: Readonly<Record<number, FakeProcess>>,
  ran: string[] = [],
  /** The programs that do not answer in time now. */
  hangs: ReadonlySet<string> = new Set(),
) =>
  PortScanner.layer.pipe(
    Layer.provide(
      Layer.succeed(
        ProcessRunner.ProcessRunner,
        ProcessRunner.ProcessRunner.of({
          run: ({ command, args }) =>
            Effect.gen(function* () {
              ran.push([command, ...args].join(' '));
              if (hangs.has(command) || hangs.has(`${command} ${args[0] ?? ''}`)) {
                return yield* new ProcessRunner.ProcessTimeoutError({
                  command,
                  argumentCount: args.length,
                  timeoutMs: 5000,
                });
              }
              const listed = args.includes('-p')
                ? (args[args.indexOf('-p') + 1] ?? '').split(',').map(Number)
                : Object.keys(processes).map(Number);
              const rows = listed.flatMap((pid) => {
                const found = processes[pid];
                return found === undefined ? [] : [{ pid, ...found }];
              });
              if (command === 'lsof' && args.includes('-p')) {
                return output(
                  rows
                    .map(
                      (row) =>
                        `p${row.pid}\nf1\nn${row.prints ?? '->0x8ba9'}\nf2\nn${row.prints ?? '/dev/null'}\n`,
                    )
                    .join(''),
                );
              }
              if (command === 'lsof') {
                return output(
                  rows
                    .filter((row) => row.port !== undefined)
                    .map((row) => `p${row.pid}\nc${row.command}\nn127.0.0.1:${row.port}\n`)
                    .join(''),
                );
              }
              return output(
                rows
                  .map((row) =>
                    args.includes('-E')
                      ? `${row.pid} ${row.ppid} ${row.command}${row.thread === undefined ? '' : ` ${AGENT_THREAD_ENV}=${row.thread} HOME=/x`}${row.env === undefined ? '' : ` ${row.env}`}`
                      : `${row.pid} ${row.ppid} ${row.pgid ?? row.pid}`,
                  )
                  .join('\n'),
              );
            }),
        }),
      ),
    ),
    Layer.provide(layerPolicy),
    Layer.provide(FileSystem.layerNoop({})),
    Layer.provide(FetchHttpClient.layer),
    Layer.provide(Layer.succeed(HostProcess.Platform, 'darwin')),
    Layer.provide(Layer.succeed(HostProcess.Environment, {})),
  );

const scan = Effect.flatMap(PortScanner.PortDiscovery, (ports) => ports.scan());

const owners = Effect.map(scan, (servers) =>
  servers.map((server): [number, string | null] => [server.port, server.agent?.threadId ?? null]),
);

const tableOf = (rows: ReadonlyArray<readonly [pid: number, ppid: number]>) =>
  new Map(rows.map(([pid, ppid]) => [pid, { ppid }]));

describe('searchedParents', () => {
  it('goes up from a process and stops at this server, its launcher and launchd', () => {
    const parents = tableOf([
      [50, 40],
      [40, 30],
      [30, 7],
      [7, 1],
      [60, 1],
      [70, 8],
      [8, 7],
    ]);
    assert.deepEqual(PortScanner.searchedParents(parents, 50, 7), [40, 30]);
    assert.deepEqual(PortScanner.searchedParents(parents, 30, 7), []);
    assert.deepEqual(PortScanner.searchedParents(parents, 60, 7), []);
    assert.deepEqual(PortScanner.searchedParents(parents, 70, 7, 8), []);
    assert.deepEqual(PortScanner.searchedParents(parents, 99, 7), []);
  });

  it('gives up on a loop and on a chain that is too long', () => {
    assert.deepEqual(
      PortScanner.searchedParents(
        tableOf([
          [2, 3],
          [3, 2],
        ]),
        2,
        7,
      ),
      [3],
    );
    const long = tableOf(
      Array.from({ length: 100 }, (_, index): [number, number] => [100 + index, 101 + index]),
    );
    assert.equal(PortScanner.searchedParents(long, 100, 7).length, 32);
  });
});

describe('whose a listener is', () => {
  const host = process.pid;
  // Claude, started by this server for thread `one`, with a shell of its own under it.
  const claude = { [5000]: { ppid: host, command: 'claude', thread: 'one' } };
  const shell = { [5001]: { ppid: 5000, command: '/bin/zsh -c x' } };

  it.effect('takes the mark from its own environment', () =>
    Effect.gen(function* () {
      assert.deepEqual(yield* owners, [[4001, 'two']]);
    }).pipe(
      Effect.provide(
        fakeMac({
          ...claude,
          ...shell,
          // Its own mark, not its parents'.
          [5002]: { ppid: 5001, command: 'node server.js', thread: 'two', port: 4001 },
        }),
      ),
    ),
  );

  it.effect("takes it from the agent above it when macOS hides a program's environment", () =>
    Effect.gen(function* () {
      assert.deepEqual(yield* owners, [[4002, 'one']]);
    }).pipe(
      Effect.provide(
        fakeMac({
          ...claude,
          ...shell,
          [5003]: { ppid: 5001, command: '/usr/bin/ruby -run -e httpd', port: 4002 },
        }),
      ),
    ),
  );

  it.effect('lists no agent CLI, no DevTools browser and nothing of the person’s own', () =>
    Effect.gen(function* () {
      assert.deepEqual(yield* owners, []);
    }).pipe(
      Effect.provide(
        fakeMac({
          // The CLI itself, marked and not.
          [5000]: { ppid: host, command: 'claude', thread: 'one', port: 4003 },
          [5010]: { ppid: host, command: 'codex', port: 4004 },
          ...shell,
          [5004]: {
            ppid: 5001,
            command: 'Chrome --remote-debugging-port=9222',
            port: 4005,
          },
          // Started by the person, and by what started this server.
          [900]: { ppid: 1, command: '/usr/bin/ruby', port: 4006 },
          [host]: { ppid: 901, command: 'host' },
          [901]: { ppid: 1, command: 'Consola', port: 4007 },
          // Its parents are gone, so nothing says whose it is.
          [5005]: { ppid: 1, command: '/usr/bin/nc -l', port: 4008 },
        }),
      ),
    ),
  );

  it.effect('reads each listener once, and its parents only when it carries no mark', () => {
    const ran: string[] = [];
    return Effect.gen(function* () {
      yield* scan;
      const first = [...ran];
      yield* scan;
      assert.deepEqual(first, [
        'lsof -iTCP -sTCP:LISTEN -P -n -F pcn',
        'ps -E -ww -o pid=,ppid=,command= -p 5002,5003',
        'ps -A -o pid=,ppid=,pgid=',
        'ps -E -ww -o pid=,ppid=,command= -p 5001,5000',
      ]);
      assert.deepEqual(ran.slice(first.length), ['lsof -iTCP -sTCP:LISTEN -P -n -F pcn']);
    }).pipe(
      Effect.provide(
        fakeMac(
          {
            ...claude,
            ...shell,
            [5002]: { ppid: 5001, command: 'node server.js', thread: 'one', port: 4001 },
            [5003]: { ppid: 5001, command: '/usr/bin/ruby', port: 4002 },
          },
          ran,
        ),
      ),
    );
  });
});

describe('which command runs a server', () => {
  const host = process.pid;
  const FILE = '/private/tmp/agent/tasks/dev.output';
  const command = (background: boolean, name = 'dev') => ({
    threadId: ThreadId.make('one'),
    itemId: TurnItemId.make(`item-${name}`),
    taskId: name,
    background,
  });
  const claude = { [5000]: { ppid: host, command: 'claude', thread: 'one', prints: '/log' } };
  const tree = {
    ...claude,
    // The command's shell prints to its file; the server it started, under a supervisor, to a pipe.
    [5001]: { ppid: 5000, command: '/bin/zsh -c x', thread: 'one', prints: FILE },
    [5002]: { ppid: 5001, command: 'node --watch', thread: 'one', pgid: 5001 },
    [5003]: { ppid: 5002, command: 'node server.js', thread: 'one', port: 4001, pgid: 5001 },
    // An MCP server of the agent's own, in the CLI's group.
    [5004]: { ppid: 5000, command: 'node mcp.js', thread: 'one', port: 4002, pgid: 5000 },
  };
  const agentOf = (port: number) =>
    Effect.map(scan, (servers) => servers.find((server) => server.port === port)?.agent);

  it.effect('is asked of the harness by the files it and what started it print to', () => {
    const ran: string[] = [];
    return Effect.gen(function* () {
      const ports = yield* PortScanner.PortDiscovery;
      const asked: string[][] = [];
      let running = command(true);
      let known = true;
      yield* ports.traceAgentCommands({
        commandOf: ({ outputs }) =>
          Effect.sync(() => {
            asked.push([...outputs]);
            return known && outputs.includes(FILE) ? running : undefined;
          }),
      });
      assert.deepEqual(yield* agentOf(4001), {
        threadId: ThreadId.make('one'),
        stoppable: true,
        command: command(true),
      });
      // Its own file first, then what started it, and never the CLI's.
      assert.deepEqual(asked, [[FILE], []]);
      assert.include(ran, 'lsof -a -p 5003,5002,5001,5004 -d 1,2 -F pfn');
      // Read once while it listens, and asked each time, since a command can end before its server.
      running = command(false);
      assert.equal((yield* agentOf(4001))?.command?.background, false);
      known = false;
      assert.isUndefined((yield* agentOf(4001))?.command);
      assert.equal(ran.filter((line) => line.startsWith('lsof -a')).length, 1);
      assert.equal(ran.filter((line) => line.startsWith('ps -A')).length, 1);
    }).pipe(Effect.scoped, Effect.provide(fakeMac(tree, ran)));
  });

  it.effect('is asked by the variable a harness names its commands with', () =>
    Effect.gen(function* () {
      const ports = yield* PortScanner.PortDiscovery;
      yield* ports.traceAgentCommands({
        variable: 'TOOL_CALL',
        commandOf: ({ variable }) =>
          Effect.succeed(variable === 'call-1' ? command(true, 'call-1') : undefined),
      });
      assert.equal((yield* agentOf(4005))?.command?.taskId, 'call-1');
      assert.isUndefined((yield* agentOf(4006))?.command);
    }).pipe(
      Effect.scoped,
      Effect.provide(
        fakeMac({
          ...claude,
          [5005]: {
            ppid: 5000,
            command: 'node a.js',
            thread: 'one',
            port: 4005,
            env: 'TOOL_CALL=call-1',
          },
          [5006]: { ppid: 5000, command: 'node b.js', thread: 'one', port: 4006 },
        }),
      ),
    ),
  );

  it.effect('reads a server again once a harness that can tell joins', () =>
    Effect.gen(function* () {
      const ports = yield* PortScanner.PortDiscovery;
      // Found before any agent was started.
      assert.isUndefined((yield* agentOf(4001))?.command);
      yield* ports.traceAgentCommands({
        commandOf: ({ outputs }) =>
          Effect.succeed(outputs.includes(FILE) ? command(true) : undefined),
      });
      assert.equal((yield* agentOf(4001))?.command?.taskId, 'dev');
    }).pipe(Effect.scoped, Effect.provide(fakeMac(tree))),
  );

  it.effect('asks nothing of the machine when no harness can tell', () => {
    const ran: string[] = [];
    return Effect.gen(function* () {
      assert.isUndefined((yield* agentOf(4001))?.command);
      assert.isFalse(ran.some((line) => line.startsWith('lsof -a')));
    }).pipe(Effect.provide(fakeMac(tree, ran)));
  });

  it.effect('says which servers share the agent CLI’s own group, which no stop can end alone', () =>
    Effect.gen(function* () {
      assert.equal((yield* agentOf(4001))?.stoppable, true);
      assert.equal((yield* agentOf(4002))?.stoppable, false);
    }).pipe(Effect.provide(fakeMac(tree))),
  );

  it.effect('signals no server a command runs, waited on or left running', () => {
    let running = command(true);
    return Effect.gen(function* () {
      const ports = yield* PortScanner.PortDiscovery;
      yield* ports.traceAgentCommands({
        commandOf: ({ outputs }) => Effect.succeed(outputs.includes(FILE) ? running : undefined),
      });
      for (const background of [true, false]) {
        running = command(background);
        assert.equal(
          (yield* Effect.flip(ports.stopServer({ pid: 5003, port: 4001 }))).reason,
          'agent-command',
        );
      }
    }).pipe(Effect.scoped, Effect.provide(fakeMac(tree)));
  });

  it.effect('counts as unknown while the files cannot be read', () => {
    const hangs = new Set(['lsof -a']);
    return Effect.gen(function* () {
      const ports = yield* PortScanner.PortDiscovery;
      yield* ports.traceAgentCommands({ commandOf: () => Effect.succeed(command(true)) });
      assert.equal((yield* Effect.flip(ports.check)).reason, 'unchecked');
      hangs.clear();
      assert.equal((yield* agentOf(4001))?.command?.taskId, 'dev');
    }).pipe(Effect.scoped, Effect.provide(fakeMac(tree, [], hangs)));
  });
});

describe('a machine that cannot be read', () => {
  const processes = {
    [5000]: { ppid: process.pid, command: 'claude', thread: 'one' },
    [5001]: { ppid: 5000, command: '/bin/zsh -c x' },
    [5002]: { ppid: 5001, command: 'node server.js', thread: 'one', port: 4001 },
  };

  for (const program of ['lsof', 'ps']) {
    it.effect(`keeps the last known list for 30 s while ${program} does not answer`, () => {
      const hangs = new Set<string>();
      const all: Record<number, FakeProcess> = { ...processes };
      return Effect.gen(function* () {
        const ports = yield* PortScanner.PortDiscovery;
        assert.deepEqual(yield* owners, [[4001, 'one']]);
        // Another listener, so `ps` is asked again too.
        all[5003] = { ppid: 5001, command: 'node other.js', thread: 'one', port: 4002 };
        hangs.add(program);
        assert.deepEqual(yield* owners, [[4001, 'one']]);
        // A stop, or anything that has to be sure, is told that nothing is known.
        assert.equal((yield* Effect.flip(ports.check)).reason, 'unchecked');
        assert.equal(
          (yield* Effect.flip(ports.stopServer({ pid: 5002, port: 4001 }))).reason,
          'unchecked',
        );
        yield* TestClock.adjust('30 seconds');
        assert.deepEqual(yield* owners, [[4001, 'one']]);
        yield* TestClock.adjust('1 second');
        assert.deepEqual(yield* owners, []);
        // Read again, it is all there again.
        hangs.clear();
        assert.deepEqual(yield* owners, [
          [4001, 'one'],
          [4002, 'one'],
        ]);
        assert.equal((yield* ports.check).length, 2);
      }).pipe(Effect.provide(fakeMac(all, [], hangs)));
    });
  }

  it.effect('knows nothing of a machine it never read', () =>
    Effect.gen(function* () {
      assert.deepEqual(yield* owners, []);
      const ports = yield* PortScanner.PortDiscovery;
      assert.equal((yield* Effect.flip(ports.check)).reason, 'unchecked');
    }).pipe(Effect.provide(fakeMac(processes, [], new Set(['lsof'])))),
  );
});

const freePort = (): Promise<number> =>
  new Promise((resolve) => {
    const server = createServer().listen(0, '127.0.0.1', () => {
      const { port } = server.address() as AddressInfo;
      server.close(() => resolve(port));
    });
  });

describe('on this Mac', () => {
  const layerReal = PortScanner.layer.pipe(
    Layer.provide(layerPolicy),
    Layer.provide(ProcessRunner.layer),
    Layer.provide(FetchHttpClient.layer),
    Layer.provide(NodeServices.layer),
  );

  it.live.runIf(process.platform === 'darwin' && existsSync('/usr/bin/nc'))(
    'finds an Apple program that an agent CLI’s shell started, and stops it alone',
    () =>
      Effect.gen(function* () {
        const ports = yield* PortScanner.PortDiscovery;
        const port = yield* Effect.promise(freePort);
        // The agent runs: without it, a scan before `nc` listens would be the last.
        ports.trackAgent();
        // A node in the CLI's place, marked as a harness marks it, which starts `nc` in a shell.
        const cli: ChildProcess = yield* Effect.acquireRelease(
          Effect.sync(() =>
            spawn(
              process.execPath,
              [
                '-e',
                `require('node:child_process').spawn('/bin/zsh', ['-c', '/usr/bin/nc -lk 127.0.0.1 ${port}; true'], { detached: true, stdio: 'ignore' }); setInterval(() => {}, 1000);`,
              ],
              { env: { ...process.env, [AGENT_THREAD_ENV]: 'thread-nc' }, stdio: 'ignore' },
            ),
          ),
          (child) => Effect.sync(() => child.kill('SIGKILL')),
        );
        const find = Effect.gen(function* () {
          while (true) {
            const found = (yield* ports.scan()).find((server) => server.port === port);
            if (found !== undefined) return found;
            yield* Effect.sleep('100 millis');
          }
        });
        const server = yield* find;
        assert.equal(server.agent?.threadId, 'thread-nc');
        assert.equal(server.processName, 'nc');
        yield* ports.stopServer({ pid: server.pid!, port });
        assert.isFalse((yield* ports.scan()).some((listed) => listed.port === port));
        assert.isNull(cli.exitCode);
      }).pipe(Effect.scoped, Effect.provide(layerReal)),
  );
});
