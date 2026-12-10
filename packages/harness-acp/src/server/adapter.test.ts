import * as NodeServices from '@effect/platform-node/NodeServices';
import { describe, expect, it } from '@effect/vitest';
import * as EffectAcpErrors from '@consola/acp-protocol/errors';
import {
  ProviderDriverKind,
  ProviderInstanceId,
  ProviderSessionId,
  ThreadId,
} from '@consola/conversation';
import * as IdAllocator from '@consola/harness-core/server/IdAllocator';
import * as McpProviderSessions from '@consola/harness-core/server/McpProviderSessions';
import * as ProviderAdapter from '@consola/harness-core/server/ProviderAdapter';
import * as ProviderEventLoggers from '@consola/harness-core/server/ProviderEventLoggers';
import type { SelfInvocation } from '@consola/harness-core/server/nodeRuntime';
import * as TestProviderHost from '@consola/harness-testing/TestProviderHost';
import * as SecureRandom from 'effect/crypto/SecureRandom';
import * as Effect from 'effect/Effect';
import * as Fiber from 'effect/Fiber';
import * as Layer from 'effect/Layer';
import * as TestClock from 'effect/testing/TestClock';

import * as AcpSessionRuntime from './AcpSessionRuntime.ts';
import {
  AcpProviderCapabilitiesV2,
  acpUnnamedTextEndsInsideCode,
  makeAcpAdapterV2,
  sendPromptWhenIdle,
} from './adapter.ts';

describe('acpUnnamedTextEndsInsideCode', () => {
  it('detects text ending inside an unclosed inline code span or code fence', () => {
    expect(
      acpUnnamedTextEndsInsideCode('Permissions (config `umask 027` app `0750` & keyring `0'),
    ).toBe(true);
    expect(acpUnnamedTextEndsInsideCode('Use ``git status`` and ``npm test')).toBe(true);
    expect(acpUnnamedTextEndsInsideCode('Look at `foo.')).toBe(true);
    expect(acpUnnamedTextEndsInsideCode("Here is the script:\n```bash\necho 'done.'\n")).toBe(true);
    expect(acpUnnamedTextEndsInsideCode('~~~\nls\n')).toBe(true);
  });

  it('treats closed code and plain text as safe to split', () => {
    expect(acpUnnamedTextEndsInsideCode('Let me check `config.json`.')).toBe(false);
    expect(acpUnnamedTextEndsInsideCode('Use \\`escaped\\` ticks.')).toBe(false);
    expect(acpUnnamedTextEndsInsideCode('Here is the script:\n```bash\necho ok\n```\n')).toBe(
      false,
    );
    expect(acpUnnamedTextEndsInsideCode("I'll search **/*.ts for usages.")).toBe(false);
    expect(acpUnnamedTextEndsInsideCode('Checking')).toBe(false);
    expect(acpUnnamedTextEndsInsideCode('')).toBe(false);
  });
});

describe('sendPromptWhenIdle', () => {
  it.effect('retries busy prompts with exponential backoff starting at 50ms up to 1000ms', () =>
    Effect.gen(function* () {
      let attempts = 0;
      const busyError = new EffectAcpErrors.AcpRequestError({
        code: -32_000,
        method: 'session/prompt',
        errorMessage: 'Agent is already processing a previous request',
      });
      const fiber = yield* sendPromptWhenIdle({ interrupted: false, finalized: false }, () =>
        Effect.suspend(() => {
          attempts += 1;
          return attempts < 4 ? Effect.fail(busyError) : Effect.succeed('ok');
        }),
      ).pipe(Effect.forkChild);

      yield* TestClock.adjust('0 millis');
      expect(attempts).toBe(1);

      // 49ms is before the first 50ms backoff.
      yield* TestClock.adjust('49 millis');
      expect(attempts).toBe(1);

      // 50ms triggers retry #1.
      yield* TestClock.adjust('1 millis');
      expect(attempts).toBe(2);

      // Next backoff is 100ms.
      yield* TestClock.adjust('99 millis');
      expect(attempts).toBe(2);
      yield* TestClock.adjust('1 millis');
      expect(attempts).toBe(3);

      // Next backoff is 200ms.
      yield* TestClock.adjust('199 millis');
      expect(attempts).toBe(3);
      yield* TestClock.adjust('1 millis');
      expect(attempts).toBe(4);

      expect(yield* Fiber.join(fiber)).toBe('ok');
    }),
  );
});

const adapterTestLayer = Layer.mergeAll(
  NodeServices.layer,
  SecureRandom.layerWebCrypto,
  IdAllocator.layer,
  McpProviderSessions.layer,
  Layer.succeed(
    ProviderEventLoggers.ProviderEventLoggers,
    ProviderEventLoggers.NoOpProviderEventLoggers,
  ),
  TestProviderHost.layer().pipe(Layer.provide(NodeServices.layer)),
);

const fakeSelfInvocation: SelfInvocation = {
  command: process.execPath,
  entrypoint: undefined,
};

describe('makeAcpAdapterV2 session/load fallback and configureSession', () => {
  it.live(
    'reuses the initialized ACP runtime when session/load fails cleanly and skips redundant config writes',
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
            String.raw`    process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: msg.id, error: { code: -32002, message: "missing session" } }) + "\n");`,
            '    return;',
            '  }',
            '  if (msg.method === "session/new") {',
            '    process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: {',
            '      sessionId: "reused-" + initializeCount,',
            '      modes: { currentModeId: "auto", availableModes: [{ id: "auto", name: "Auto" }] },',
            '      configOptions: [',
            '        { id: "model", name: "Model", category: "model", type: "select", currentValue: "m1", options: [{ value: "m1", name: "M1" }] },',
            '        { id: "reasoning", name: "Reasoning", category: "thought_level", type: "select", currentValue: "medium", options: [{ value: "medium", name: "Medium" }, { value: "high", name: "High" }] },',
            '      ],',
            String.raw`    } }) + "\n");`,
            '    return;',
            '  }',
            '  if (msg.method === "session/set_config_option" || msg.method === "session/set_mode") {',
            String.raw`    process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: msg.id, error: { code: -32603, message: "unexpected redundant write: " + msg.method } }) + "\n");`,
            '  }',
            '});',
          ].join('\n');

          let makeRuntimeCalls = 0;
          let setConfigCalls = 0;
          const setModeArgs: string[] = [];
          const instanceId = ProviderInstanceId.make('acpRegistry_reuse_test');
          const adapter = yield* makeAcpAdapterV2({
            instanceId,
            selfInvocation: fakeSelfInvocation,
            flavor: {
              driver: ProviderDriverKind.make('acpRegistry'),
              capabilities: AcpProviderCapabilitiesV2,
              sessionModeForPolicy: () => 'auto',
              makeRuntime: (input) =>
                Effect.gen(function* () {
                  makeRuntimeCalls += 1;
                  const runtime = yield* AcpSessionRuntime.make({
                    spawn: { command: process.execPath, args: ['-e', script], cwd: input.cwd },
                    cwd: input.cwd,
                    ...(input.resumeSessionId === undefined
                      ? {}
                      : { resumeSessionId: input.resumeSessionId }),
                    clientInfo: { name: 'adapter-test', version: '0.0.0' },
                    onTermination: input.onTermination,
                  });
                  return {
                    ...runtime,
                    setConfigOption: (...args) => {
                      setConfigCalls += 1;
                      return runtime.setConfigOption(...args);
                    },
                    setMode: (modeId) => {
                      setModeArgs.push(modeId);
                      return runtime.setMode(modeId);
                    },
                  };
                }),
            },
          });

          const session = yield* adapter.openSession({
            threadId: ThreadId.make('thread-reuse-1'),
            providerSessionId: ProviderSessionId.make('provider-session-reuse-1'),
            initialNativeThreadId: 'stale-native-session',
            modelSelection: {
              instanceId,
              model: 'm1',
              options: [{ id: 'reasoning', value: 'medium' }],
            },
            runtimePolicy: ProviderAdapter.ProviderAdapterV2RuntimePolicy.make({
              runtimeMode: 'full-access',
              interactionMode: 'default',
              cwd: process.cwd(),
            }),
          });
          const ensured = yield* session.ensureThread({
            threadId: ThreadId.make('thread-reuse-1'),
            modelSelection: {
              instanceId,
              model: 'm1',
              options: [{ id: 'reasoning', value: 'medium' }],
            },
            runtimePolicy: ProviderAdapter.ProviderAdapterV2RuntimePolicy.make({
              runtimeMode: 'full-access',
              interactionMode: 'default',
              cwd: process.cwd(),
            }),
          });

          expect(makeRuntimeCalls).toBe(1);
          expect(ensured.nativeThreadRef?.nativeId).toBe('reused-1');
          expect(setConfigCalls).toBe(0);
          // runtime.setMode is still invoked for policyMode so flavor wrappers can remap modes,
          // while AcpSessionRuntime.setMode suppresses the wire RPC (agent rejects any wire write).
          expect(setModeArgs).toEqual(['auto']);
        }),
      ).pipe(Effect.provide(adapterTestLayer)),
  );

  it.live(
    'falls back to respawning a fresh ACP runtime when the child process exits on session/load failure',
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const script = [
            'const readline = require("node:readline");',
            'const rl = readline.createInterface({ input: process.stdin });',
            'rl.on("line", (line) => {',
            '  if (!line.trim()) return;',
            '  const msg = JSON.parse(line);',
            '  if (msg.method === "initialize") {',
            String.raw`    process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { protocolVersion: 2, agentCapabilities: { loadSession: true } } }) + "\n");`,
            '    return;',
            '  }',
            '  if (msg.method === "session/load") {',
            String.raw`    process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: msg.id, error: { code: -32002, message: "fatal load error" } }) + "\n");`,
            '    process.exit(1);',
            '  }',
            '  if (msg.method === "session/new") {',
            String.raw`    process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { sessionId: "respawned-session" } }) + "\n");`,
            '  }',
            '});',
          ].join('\n');

          let makeRuntimeCalls = 0;
          const instanceId = ProviderInstanceId.make('acpRegistry_respawn_test');
          const adapter = yield* makeAcpAdapterV2({
            instanceId,
            selfInvocation: fakeSelfInvocation,
            flavor: {
              driver: ProviderDriverKind.make('acpRegistry'),
              capabilities: AcpProviderCapabilitiesV2,
              makeRuntime: (input) =>
                Effect.gen(function* () {
                  makeRuntimeCalls += 1;
                  return yield* AcpSessionRuntime.make({
                    spawn: { command: process.execPath, args: ['-e', script], cwd: input.cwd },
                    cwd: input.cwd,
                    ...(input.resumeSessionId === undefined
                      ? {}
                      : { resumeSessionId: input.resumeSessionId }),
                    clientInfo: { name: 'adapter-test', version: '0.0.0' },
                    onTermination: input.onTermination,
                  });
                }),
            },
          });

          const session = yield* adapter.openSession({
            threadId: ThreadId.make('thread-respawn-1'),
            providerSessionId: ProviderSessionId.make('provider-session-respawn-1'),
            initialNativeThreadId: 'crashed-native-session',
            modelSelection: { instanceId, model: 'default' },
            runtimePolicy: ProviderAdapter.ProviderAdapterV2RuntimePolicy.make({
              runtimeMode: 'full-access',
              interactionMode: 'default',
              cwd: process.cwd(),
            }),
          });
          const ensured = yield* session.ensureThread({
            threadId: ThreadId.make('thread-respawn-1'),
            modelSelection: { instanceId, model: 'default' },
            runtimePolicy: ProviderAdapter.ProviderAdapterV2RuntimePolicy.make({
              runtimeMode: 'full-access',
              interactionMode: 'default',
              cwd: process.cwd(),
            }),
          });

          expect(makeRuntimeCalls).toBe(2);
          expect(ensured.nativeThreadRef?.nativeId).toBe('respawned-session');
        }),
      ).pipe(Effect.provide(adapterTestLayer)),
  );
});
