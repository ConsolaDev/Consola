import * as NodeServices from '@effect/platform-node/NodeServices';
import { assert, describe, it } from '@effect/vitest';
import * as EffectAcpErrors from '@consola/acp-protocol/errors';
import * as HostProcess from '@consola/harness-core/server/HostProcess';
import * as Cause from 'effect/Cause';
import * as Clock from 'effect/Clock';
import * as SecureRandom from 'effect/crypto/SecureRandom';
import * as Deferred from 'effect/Deferred';
import * as Effect from 'effect/Effect';
import * as Exit from 'effect/Exit';
import * as Fiber from 'effect/Fiber';
import * as FileSystem from 'effect/FileSystem';
import * as Layer from 'effect/Layer';
import * as Option from 'effect/Option';
import * as Path from 'effect/Path';
import * as Scope from 'effect/Scope';

import * as AcpSessionRuntime from './AcpSessionRuntime.ts';

const layerTest = Layer.mergeAll(NodeServices.layer, SecureRandom.layerWebCrypto);

const clientInfo = { name: 'acp-session-runtime-test', version: '0.0.0' };

/**
 * An agent that dies before it answers, the way Antigravity's linux-arm64 build dies on a kernel
 * with 16 KiB pages: it reads the runtime's `initialize`, says why on stderr (with its pid) and
 * waits to be aborted. The `sleep` it starts keeps its stdout open past its death, so the
 * connection ends by its writer, which fails when Node closes the agent's stdin at its exit: by
 * then the exit is known, and acp-protocol's grace (`exitedOr`) has nothing to wait for.
 */
const dyingAgent = [
  'read -r request',
  'sleep 30 </dev/null 2>/dev/null &',
  'echo "pid $$" >&2',
  "echo 'Check failed: sysconf(_SC_PAGE_SIZE) == kPageSize' >&2",
  'wait',
].join('\n');

/**
 * Asks the dying agent to initialize and aborts it once the runtime has read what it said, so its
 * stderr is in hand before it dies. Nothing waits on the clock: an agent that closed its stdin and
 * aborted itself failed the write at once, and its exit came within the 250 ms grace only when the
 * abort was quick, which on Linux, where a core dump holds the exit back, it often was not.
 */
const initializeAgainstDyingAgent = Effect.scoped(
  Effect.gen(function* () {
    const said = yield* Deferred.make<number>();
    let stderr = '';
    const runtime = yield* AcpSessionRuntime.make({
      spawn: { command: 'sh', args: ['-c', dyingAgent], cwd: process.cwd() },
      cwd: process.cwd(),
      clientInfo,
      // The runtime's end takes the agent's process group with it, the `sleep` included.
      ownDetachedProcessGroup: true,
      processGroupPlatform: process.platform,
      onStderr: (text) => {
        stderr += text;
        const pid = /pid (\d+)/.exec(stderr)?.[1];
        return pid !== undefined && stderr.includes('Check failed')
          ? Deferred.succeed(said, Number(pid)).pipe(Effect.asVoid)
          : Effect.void;
      },
    });
    const pending = yield* runtime.initialize().pipe(Effect.exit, Effect.forkChild);
    const pid = yield* Deferred.await(said);
    yield* Effect.sync(() => process.kill(pid, 'SIGABRT'));
    return yield* Fiber.join(pending);
  }),
);

/** `initialize` failed with the agent's abort and what it said on stderr, never otherwise. */
const assertDiedOfAbort = (exit: Exit.Exit<unknown, EffectAcpErrors.AcpError>, label: string) => {
  assert.isTrue(Exit.isFailure(exit), `${label}: initialize succeeded`);
  if (!Exit.isFailure(exit)) return;
  // An interrupt alone has no error: Antigravity's install read it as cancelled.
  const error = Cause.findErrorOption(exit.cause);
  assert.isTrue(Option.isSome(error), `${label}: ${Cause.pretty(exit.cause)}`);
  if (Option.isNone(error)) return;
  assert.instanceOf(
    error.value,
    EffectAcpErrors.AcpProcessExitedError,
    `${label}: ${Cause.pretty(exit.cause)}`,
  );
  const exited = error.value;
  assert.equal(exited.signal, 'SIGABRT', label);
  assert.match(exited.stderr ?? '', /Check failed: sysconf/, label);
};

describe.skipIf(HostProcess.Platform.defaultValue() === 'win32')(
  'a request pending when the agent dies',
  () => {
    // The agent's exit is known when the writer fails, so without acp-protocol's half of the fix
    // this fails every time: the end would be the write's ("Failed to write an outgoing ACP
    // message"), with no exit and no stderr.
    it.live("fails with the agent's exit and stderr, not with the write that found it gone", () =>
      initializeAgainstDyingAgent.pipe(
        Effect.map((exit) => assertDiedOfAbort(exit, 'agent aborted')),
        Effect.provide(layerTest),
      ),
    );

    // The end closes the runtime's scope, and the RPC client resumes the pending call as
    // interrupted, sometimes before the end's own error reaches it: which comes first is not the
    // test's to choose, so each attempt may take either order, and every one must fail with the
    // exit. The order that needs harness-acp's half is held below, every time.
    it.live("fails with the agent's exit whichever way its end arrives, never as interrupted", () =>
      Effect.gen(function* () {
        for (let attempt = 1; attempt <= 10; attempt++) {
          assertDiedOfAbort(yield* initializeAgainstDyingAgent, `attempt ${attempt}`);
        }
      }).pipe(Effect.provide(layerTest)),
    );
  },
);

/** An agent that reads `initialize`, says so on stderr, and never answers. */
const silentAgent = ['read -r request', "echo 'request read' >&2", 'exec sleep 30'].join('\n');

/**
 * Starts the silent agent in a scope of the test's own and asks it to initialize. The scope closes
 * once `untilClosed` is done, which waits for the agent to have read the request, so the request
 * is still pending as it closes; returns the request's exit.
 */
const initializeUntilClosed = (
  options: Pick<AcpSessionRuntime.AcpSessionRuntimeOptions, 'onStderr' | 'onTermination'>,
  untilClosed: Effect.Effect<void>,
) =>
  Effect.gen(function* () {
    const scope = yield* Scope.make();
    return yield* Effect.gen(function* () {
      const runtime = yield* AcpSessionRuntime.make({
        spawn: { command: 'sh', args: ['-c', silentAgent], cwd: process.cwd() },
        cwd: process.cwd(),
        clientInfo,
        ...options,
      }).pipe(Effect.provideService(Scope.Scope, scope));
      const pending = yield* runtime.initialize().pipe(Effect.exit, Effect.forkChild);
      yield* untilClosed;
      yield* Scope.close(scope, Exit.void);
      return yield* Fiber.join(pending);
    }).pipe(Effect.ensuring(Scope.close(scope, Exit.void)));
  });

describe.skipIf(HostProcess.Platform.defaultValue() === 'win32')(
  "a request pending when the runtime's scope closes",
  () => {
    // The runtime records an end it reads on stderr, and the test's `onTermination` holds the
    // reader there, after the end is recorded and before the end fails the pending request. The
    // scope then closes, so the RPC client resumes the request as interrupted before the end
    // reaches it, every time: without harness-acp's half of the fix, it ends interrupted.
    it.live('fails with the end the runtime recorded, not as interrupted', () =>
      Effect.gen(function* () {
        const end = new EffectAcpErrors.AcpTransportError({
          detail: "The agent's stderr ended the session",
          cause: undefined,
        });
        const recorded = yield* Deferred.make<void>();
        const exit = yield* initializeUntilClosed(
          {
            onStderr: (text) => (text.includes('request read') ? Effect.fail(end) : Effect.void),
            onTermination: () =>
              Deferred.succeed(recorded, undefined).pipe(Effect.andThen(Effect.never)),
          },
          Deferred.await(recorded),
        );
        assert.isTrue(Exit.isFailure(exit), 'initialize succeeded');
        if (!Exit.isFailure(exit)) return;
        const error = Cause.findErrorOption(exit.cause);
        assert.isTrue(Option.isSome(error), Cause.pretty(exit.cause));
        if (Option.isNone(error)) return;
        assert.strictEqual(error.value, end);
      }).pipe(Effect.provide(layerTest)),
    );

    // A stop the runtime was asked for (its scope closing) records no end, so its pending requests
    // stay interrupted.
    it.live('stays interrupted when the runtime is stopped with no end recorded', () =>
      Effect.gen(function* () {
        const read = yield* Deferred.make<void>();
        const exit = yield* initializeUntilClosed(
          {
            onStderr: (text) =>
              text.includes('request read')
                ? Deferred.succeed(read, undefined).pipe(Effect.asVoid)
                : Effect.void,
          },
          Deferred.await(read),
        );
        assert.isTrue(Exit.isFailure(exit), 'initialize succeeded');
        if (!Exit.isFailure(exit)) return;
        assert.isTrue(Cause.hasInterruptsOnly(exit.cause), Cause.pretty(exit.cause));
      }).pipe(Effect.provide(layerTest)),
    );
  },
);

describe('sweepStaleLinuxCgroupSiblings', () => {
  it.effect("removes a dead host's empty cgroups, made under Consola's prefix or t3's", () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const parent = yield* fileSystem.makeTempDirectoryScoped({ prefix: 'consola-acp-sweep-' });
      for (const name of [
        'consola-acp-4001-a', // a dead host's, empty: swept
        't3-acp-4002-b', // a dead host's from before the rename, empty: swept
        'consola-acp-4003-c', // a live host's: kept
        't3-acp-4004-d', // a dead host's, still populated: kept
        'consola-acp-77-e', // this host's own: kept
        'other-acp-4005-f', // not an ACP runtime's: kept
      ]) {
        yield* fileSystem.makeDirectory(path.join(parent, name));
      }
      const removed: string[] = [];
      AcpSessionRuntime.sweepStaleLinuxCgroupSiblings(parent, {
        currentPid: 77,
        isProcessAlive: (pid) => pid === 4003,
        readPopulated: (sibling) => (path.basename(sibling) === 't3-acp-4004-d' ? '1' : '0'),
        remove: (sibling) => removed.push(path.basename(sibling)),
      });
      assert.deepStrictEqual([...removed].sort(), ['consola-acp-4001-a', 't3-acp-4002-b']);
    }).pipe(Effect.scoped, Effect.provide(layerTest)),
  );
});

describe('terminatePosixOwnedProcessTree', () => {
  const makeIdentity = (
    pid: number,
    ppid: number,
    pgid: number,
    sid: number,
  ): AcpSessionRuntime.AcpPosixProcessIdentity => ({
    pid,
    ppid,
    pgid,
    sid,
    startTime: `start-${pid}`,
    executable: `proc-${pid}`,
  });

  const makeMockController = (input: {
    readonly initial: readonly AcpSessionRuntime.AcpPosixProcessIdentity[];
    readonly exitOnSignal: (pid: number, signal: NodeJS.Signals) => boolean;
  }) => {
    const alive = new Map(input.initial.map((entry) => [entry.pid, entry]));
    const signals: Array<{ readonly pid: number; readonly signal: NodeJS.Signals }> = [];
    const controller: AcpSessionRuntime.AcpPosixProcessTreeController = {
      snapshot: () => [...alive.values()],
      identity: (pid) => alive.get(pid),
      childPidsOf: (pid) =>
        [...alive.values()].filter((entry) => entry.ppid === pid).map((entry) => entry.pid),
      childrenOf: (pid) => [...alive.values()].filter((entry) => entry.ppid === pid),
      signalProcess: (pid, signal) => {
        signals.push({ pid, signal });
        if (input.exitOnSignal(pid, signal)) {
          alive.delete(pid);
        }
      },
    };
    return { controller, signals };
  };

  it.live(
    'returns immediately once owned processes exit after SIGTERM without waiting for grace',
    () =>
      Effect.gen(function* () {
        const current = makeIdentity(process.pid, 1, 9000, 9000);
        const root = makeIdentity(50_001, process.pid, 50_001, 50_001);
        const child = makeIdentity(50_002, 50_001, 50_001, 50_001);
        const { controller, signals } = makeMockController({
          initial: [current, root, child],
          exitOnSignal: (_pid, signal) => signal === 'SIGTERM',
        });

        const startedAt = yield* Clock.currentTimeMillis;
        yield* AcpSessionRuntime.terminatePosixOwnedProcessTree({
          controller,
          rootPid: root.pid,
          grace: '5 seconds',
        });
        const elapsedMs = (yield* Clock.currentTimeMillis) - startedAt;

        assert.isBelow(elapsedMs, 500);
        assert.deepStrictEqual(
          signals.filter((entry) => entry.signal === 'SIGKILL'),
          [],
        );
        assert.deepStrictEqual(
          signals.map((entry) => `${entry.pid}:${entry.signal}`),
          ['50002:SIGTERM', '50001:SIGTERM'],
        );
      }),
  );

  it.effect('escalates to SIGKILL after grace for stubborn processes that ignore SIGTERM', () =>
    Effect.gen(function* () {
      const current = makeIdentity(process.pid, 1, 9000, 9000);
      const root = makeIdentity(50_010, process.pid, 50_010, 50_010);
      const { controller, signals } = makeMockController({
        initial: [current, root],
        exitOnSignal: (_pid, signal) => signal === 'SIGKILL',
      });

      yield* AcpSessionRuntime.terminatePosixOwnedProcessTree({
        controller,
        rootPid: root.pid,
        grace: '30 millis',
      });

      assert.deepStrictEqual(
        signals.map((entry) => `${entry.pid}:${entry.signal}`),
        ['50010:SIGTERM', '50010:SIGKILL'],
      );
    }),
  );
});

describe('clearResumeSessionId', () => {
  it.live(
    'reuses the initialized child process to create a fresh session after session/load fails',
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const script = [
            'const readline = require("node:readline");',
            'const rl = readline.createInterface({ input: process.stdin });',
            'let initializeCount = 0;',
            'rl.on("line", (line) => {',
            '  if (!line.trim()) return;',
            '  const msg = JSON.parse(line);',
            '  if (msg.method === "initialize") {',
            '    initializeCount += 1;',
            String.raw`    process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { protocolVersion: 2, agentCapabilities: { loadSession: true } } }) + "\n");`,
            '    return;',
            '  }',
            '  if (msg.method === "session/load") {',
            String.raw`    process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: msg.id, error: { code: -32002, message: "session not found" } }) + "\n");`,
            '    return;',
            '  }',
            '  if (msg.method === "session/new") {',
            String.raw`    process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { sessionId: "fresh-init-" + initializeCount } }) + "\n");`,
            '  }',
            '});',
          ].join('\n');
          const runtime = yield* AcpSessionRuntime.make({
            spawn: { command: process.execPath, args: ['-e', script], cwd: process.cwd() },
            cwd: process.cwd(),
            resumeSessionId: 'missing-session',
            clientInfo,
          });

          const loadFailure = yield* runtime.start().pipe(Effect.flip);
          assert.instanceOf(loadFailure, EffectAcpErrors.AcpRequestError);
          assert.strictEqual(loadFailure.method, 'session/load');

          assert.isDefined(runtime.clearResumeSessionId);
          yield* runtime.clearResumeSessionId;
          const fresh = yield* runtime.start();
          // initialize ran only once on the reused child process.
          assert.strictEqual(fresh.sessionId, 'fresh-init-1');
        }),
      ).pipe(Effect.provide(layerTest)),
  );
});
