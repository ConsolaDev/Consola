import * as NodeServices from '@effect/platform-node/NodeServices';
import { assert, it } from '@effect/vitest';
import type * as Cause from 'effect/Cause';
import * as DateTime from 'effect/DateTime';
import * as Deferred from 'effect/Deferred';
import * as Effect from 'effect/Effect';
import * as Exit from 'effect/Exit';
import * as Fiber from 'effect/Fiber';
import * as FileSystem from 'effect/FileSystem';
import * as Path from 'effect/Path';
import * as Queue from 'effect/Queue';
import * as Scope from 'effect/Scope';
import * as Sink from 'effect/Sink';
import * as Stream from 'effect/Stream';
import * as ChildProcessSpawner from 'effect/process/ChildProcessSpawner';
import * as TestClock from 'effect/testing/TestClock';
import * as HostProcess from '@consola/harness-core/server/HostProcess';

import {
  applyPreferredCodexDefaultModel,
  CodexCliVersionCache,
  codexCustomEndpoint,
  codexRoutesSpendNativeQuota,
  makeCodexSkillsProbe,
  mapCodexModelCapabilities,
  probeCodexAppServerProvider,
  probeCodexCliVersion,
  resolveCodexAppServerArgs,
} from './CodexProvider.ts';

function makeFakeCodexAppServers() {
  const helpers: Array<{
    readonly codexHome: unknown;
    readonly crash: Effect.Effect<void>;
    readonly requests: unknown[];
    closed: boolean;
  }> = [];
  const spawner = ChildProcessSpawner.make((command) =>
    Effect.gen(function* () {
      const output = yield* Queue.unbounded<Uint8Array, Cause.Done>();
      const exited = yield* Deferred.make<ChildProcessSpawner.ExitCode>();
      const crash = Deferred.succeed(exited, ChildProcessSpawner.ExitCode(1)).pipe(
        Effect.andThen(Queue.end(output)),
        Effect.asVoid,
      );
      const helper = {
        codexHome: command._tag === 'StandardCommand' ? command.options.env?.CODEX_HOME : undefined,
        crash,
        requests: [] as unknown[],
        closed: false,
      };
      helpers.push(helper);
      yield* Effect.addFinalizer(() => Effect.sync(() => (helper.closed = true)));
      const respond = (id: unknown, result: unknown) =>
        Queue.offer(output, new TextEncoder().encode(`${JSON.stringify({ id, result })}\n`));
      return ChildProcessSpawner.makeHandle({
        pid: ChildProcessSpawner.ProcessId(900_000_000 + helpers.length),
        exitCode: Deferred.await(exited),
        isRunning: Effect.map(Deferred.isDone(exited), (done) => !done),
        kill: () => crash,
        unref: Effect.succeed(Effect.void),
        stdin: Sink.forEach((chunk: string | Uint8Array) =>
          Effect.forEach(
            (typeof chunk === 'string' ? chunk : new TextDecoder().decode(chunk))
              .split('\n')
              .filter(Boolean),
            (line) => {
              const frame = JSON.parse(line) as {
                readonly id?: number;
                readonly method: string;
                readonly params?: { readonly cwds: readonly string[] };
              };
              if (frame.id === undefined) return Effect.void;
              if (frame.method === 'initialize') {
                return respond(frame.id, {
                  codexHome: '/codex-home',
                  platformFamily: 'unix',
                  platformOs: 'linux',
                  userAgent: 'codex/0.0.0',
                });
              }
              helper.requests.push(frame.params);
              return respond(frame.id, {
                data: (frame.params?.cwds ?? []).map((cwd) => ({
                  cwd,
                  errors: [],
                  skills: [
                    {
                      name: `skill-in-${cwd}`,
                      path: `${cwd}/SKILL.md`,
                      enabled: true,
                      description: '',
                      scope: 'repo',
                    },
                  ],
                })),
              });
            },
            { discard: true },
          ),
        ),
        stdout: Stream.fromQueue(output),
        stderr: Stream.empty,
        all: Stream.empty,
        getInputFd: () => Sink.drain,
        getOutputFd: () => Stream.empty,
      });
    }),
  );
  return { helpers, spawner };
}

it.effect('reuses one Codex skills helper per launch until it idles out', () =>
  Effect.gen(function* () {
    const { helpers, spawner } = makeFakeCodexAppServers();
    const providerScope = yield* Scope.make();
    const probe = yield* makeCodexSkillsProbe().pipe(
      Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
      Scope.provide(providerScope),
    );
    const read = (cwd: string, homePath = '/home-a') =>
      probe({ binaryPath: 'codex', homePath, cwd, environment: {} }).pipe(
        Effect.map((skills) => skills.map((skill) => skill.name)),
      );

    assert.deepStrictEqual(yield* read('/alpha'), ['skill-in-/alpha']);
    assert.deepStrictEqual(yield* read('/beta'), ['skill-in-/beta']);
    assert.strictEqual(helpers.length, 1);
    assert.deepStrictEqual(helpers[0]!.requests, [
      { cwds: ['/alpha'], forceReload: true },
      { cwds: ['/beta'], forceReload: true },
    ]);

    // Another home is another launch identity; the previous helper retires at once.
    assert.deepStrictEqual(yield* read('/alpha', '/home-b'), ['skill-in-/alpha']);
    assert.strictEqual(helpers.length, 2);
    assert.strictEqual(helpers[0]!.closed, true);
    assert.strictEqual(helpers[1]!.codexHome, '/home-b');

    // A helper that exits is replaced within the same read.
    yield* helpers[1]!.crash;
    assert.deepStrictEqual(yield* read('/beta', '/home-b'), ['skill-in-/beta']);
    assert.strictEqual(helpers.length, 3);

    yield* TestClock.adjust('29 seconds');
    assert.strictEqual(helpers[2]!.closed, false);
    yield* TestClock.adjust('1 second');
    assert.strictEqual(helpers[2]!.closed, true);
    assert.deepStrictEqual(yield* read('/alpha', '/home-b'), ['skill-in-/alpha']);
    assert.strictEqual(helpers.length, 4);

    yield* Scope.close(providerScope, Exit.void);
    assert.strictEqual(helpers[3]!.closed, true);
  }).pipe(Effect.provideService(HostProcess.Platform, 'linux')),
);

it('maps current Codex model capability fields', () => {
  const capabilities = mapCodexModelCapabilities({
    additionalSpeedTiers: [],
    defaultReasoningEffort: 'super-high',
    description: 'Test model',
    displayName: 'GPT Test',
    hidden: false,
    id: 'gpt-test',
    isDefault: true,
    model: 'gpt-test',
    availableAccessPrograms: { cyber: ['standard', 'daybreakBlue'] },
    defaultServiceTier: 'flex',
    serviceTiers: [
      {
        id: 'priority',
        name: 'Fast',
        description: 'Lower latency responses.',
      },
      {
        id: 'flex',
        name: 'Flex',
        description: 'Lower-cost asynchronous routing.',
      },
    ],
    supportedReasoningEfforts: [
      {
        description: 'Maximum reasoning',
        reasoningEffort: 'super-high',
      },
    ],
  });

  assert.deepStrictEqual(capabilities.optionDescriptors, [
    {
      id: 'reasoningEffort',
      label: 'Reasoning',
      type: 'select',
      options: [{ id: 'super-high', label: 'super-high', isDefault: true }],
      currentValue: 'super-high',
    },
    {
      id: 'serviceTier',
      label: 'Service Tier',
      type: 'select',
      options: [
        { id: 'default', label: 'Standard' },
        // Fast says the speed page's words, whatever the catalog's; Flex keeps the catalog's.
        {
          id: 'priority',
          label: 'Fast',
          description: '1.5x speed, more usage.',
        },
        {
          id: 'flex',
          label: 'Flex',
          description: 'Lower-cost asynchronous routing.',
          isDefault: true,
        },
      ],
      currentValue: 'flex',
    },
    {
      id: 'cyberAccessProgram',
      label: 'Cyber Access',
      type: 'select',
      options: [
        { id: 'standard', label: 'Standard', isDefault: true },
        { id: 'daybreakBlue', label: 'Daybreak Blue' },
      ],
      currentValue: 'standard',
    },
  ]);
});

it('uses standard routing when the catalog has no default service tier', () => {
  const capabilities = mapCodexModelCapabilities({
    additionalSpeedTiers: ['fast'],
    defaultReasoningEffort: 'medium',
    defaultServiceTier: null,
    description: 'Test model',
    displayName: 'GPT Test',
    hidden: false,
    id: 'gpt-test',
    isDefault: true,
    model: 'gpt-test',
    serviceTiers: [
      {
        id: 'priority',
        name: 'Fast',
        description: '1.5x speed, increased usage',
      },
      {
        id: 'ultrafast',
        name: 'Ultrafast',
        description: 'The fastest available responses for latency-sensitive work.',
      },
    ],
    supportedReasoningEfforts: [],
  });

  assert.deepStrictEqual(capabilities.optionDescriptors, [
    {
      id: 'serviceTier',
      label: 'Service Tier',
      type: 'select',
      options: [
        { id: 'default', label: 'Standard', isDefault: true },
        {
          id: 'priority',
          label: 'Fast',
          description: '1.5x speed, more usage.',
        },
        {
          id: 'ultrafast',
          label: 'Ultrafast',
          description:
            'The fastest available responses for latency-sensitive work, with more usage.',
        },
      ],
      currentValue: 'default',
    },
  ]);
});

it('says Fast in the speed page’s words for an older catalog’s `fast` tier too', () => {
  const capabilities = mapCodexModelCapabilities({
    additionalSpeedTiers: ['fast'],
    defaultReasoningEffort: 'medium',
    defaultServiceTier: null,
    description: 'Test model',
    displayName: 'GPT Test',
    hidden: false,
    id: 'gpt-test',
    isDefault: true,
    model: 'gpt-test',
    supportedReasoningEfforts: [],
  });

  assert.deepStrictEqual(capabilities.optionDescriptors, [
    {
      id: 'serviceTier',
      label: 'Service Tier',
      type: 'select',
      options: [
        { id: 'default', label: 'Standard', isDefault: true },
        { id: 'fast', label: 'Fast', description: '1.5x speed, more usage.' },
      ],
      currentValue: 'default',
    },
  ]);
});

it('marks the most preferred available model as default', () => {
  const models = applyPreferredCodexDefaultModel([
    { slug: 'gpt-5.6-terra', name: 'GPT-5.6-Terra', isCustom: false, capabilities: null },
    { slug: 'gpt-5.4', name: 'GPT-5.4', isCustom: false, isDefault: true, capabilities: null },
  ]);

  assert.deepStrictEqual(
    models.map((model) => ({ slug: model.slug, isDefault: model.isDefault })),
    [
      { slug: 'gpt-5.6-terra', isDefault: true },
      { slug: 'gpt-5.4', isDefault: undefined },
    ],
  );
});

it('ranks qualified Codex models while preserving their wire ids', () => {
  const models = applyPreferredCodexDefaultModel([
    {
      slug: 'openai.gpt-5.6-luna',
      name: 'Luna',
      isCustom: false,
      isDefault: true,
      capabilities: null,
    },
    { slug: 'openai.gpt-5.6-sol', name: 'Sol', isCustom: false, capabilities: null },
  ]);
  assert.deepStrictEqual(
    models.filter((model) => model.isDefault).map((model) => model.slug),
    ['openai.gpt-5.6-sol'],
  );
});

it('ignores custom models that shadow a preferred slug', () => {
  const models = applyPreferredCodexDefaultModel([
    { slug: 'gpt-5.6-sol', name: 'gpt-5.6-sol', isCustom: true, capabilities: null },
    { slug: 'gpt-5.4', name: 'GPT-5.4', isCustom: false, isDefault: true, capabilities: null },
  ]);

  assert.deepStrictEqual(models.find((model) => model.isDefault)?.slug, 'gpt-5.4');
});

it('reports native quota only for an OpenAI login on a native route', () => {
  const chatgpt = { type: 'chatgpt', email: 'a@example.com', planType: 'pro' } as const;
  const hub = {
    model_provider: 'hub',
    model_providers: { hub: { base_url: 'https://hub.example.com/v1' } },
  };
  const cases = [
    ['default route', chatgpt, true, {}, true],
    ['openai base url', chatgpt, true, { openai_base_url: 'https://chatgpt.com/x' }, true],
    ['openai proxy url', chatgpt, true, { openai_base_url: 'https://proxy.example.com' }, false],
    ['custom provider', chatgpt, true, hub, false],
    ['unknown provider id', chatgpt, true, { model_provider: 'missing' }, false],
    ['unreadable config', chatgpt, true, null, false],
    ['login not required', chatgpt, false, {}, false],
    ['api key', { type: 'apiKey' }, true, {}, false],
  ] as const;
  for (const [name, account, requiresOpenaiAuth, config, expected] of cases) {
    assert.strictEqual(
      codexRoutesSpendNativeQuota({ account, requiresOpenaiAuth }, config),
      expected,
      name,
    );
  }
  // The custom endpoint is what a usage-limit hub is matched against.
  assert.strictEqual(codexCustomEndpoint(hub), 'https://hub.example.com');
  assert.strictEqual(
    codexCustomEndpoint({ openai_base_url: 'http://127.0.0.1:8317/v1' }),
    'http://127.0.0.1:8317',
  );
  assert.strictEqual(codexCustomEndpoint({ openai_base_url: 'https://chatgpt.com/x' }), undefined);
  assert.strictEqual(codexCustomEndpoint({}), undefined);
});

it.effect('caches probeCodexCliVersion by resolved binary path, mtime, and size', () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const tempDir = yield* fs.makeTempDirectoryScoped({ prefix: 'codex-version-cache-' });
    const binaryPath = path.join(tempDir, 'codex');
    yield* fs.writeFileString(binaryPath, '#!/bin/sh\necho codex-cli 0.145.0\n');
    yield* fs.chmod(binaryPath, 0o755);

    let spawnCount = 0;
    let currentOutput = 'codex-cli 0.145.0\n';
    const spawner = ChildProcessSpawner.make(() =>
      Effect.sync(() => {
        spawnCount += 1;
        return ChildProcessSpawner.makeHandle({
          pid: ChildProcessSpawner.ProcessId(910_000_000 + spawnCount),
          exitCode: Effect.succeed(ChildProcessSpawner.ExitCode(0)),
          isRunning: Effect.succeed(false),
          kill: () => Effect.void,
          unref: Effect.succeed(Effect.void),
          stdin: Sink.drain,
          stdout: Stream.make(new TextEncoder().encode(currentOutput)),
          stderr: Stream.empty,
          all: Stream.empty,
          getInputFd: () => Sink.drain,
          getOutputFd: () => Stream.empty,
        });
      }),
    );

    const cache = new Map();
    const runWithEnv = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
      effect.pipe(
        Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
        Effect.provideService(CodexCliVersionCache, cache),
        Effect.provideService(HostProcess.Platform, 'linux'),
      );

    assert.strictEqual(
      yield* runWithEnv(probeCodexCliVersion({ binaryPath, cwd: tempDir })),
      '0.145.0',
    );
    assert.strictEqual(spawnCount, 1);

    // Repeated version probes and --strict-config arg resolution hit the cache.
    assert.strictEqual(
      yield* runWithEnv(probeCodexCliVersion({ binaryPath, cwd: tempDir })),
      '0.145.0',
    );
    const args = yield* runWithEnv(
      resolveCodexAppServerArgs({ binaryPath, launchArgs: '--strict-config', cwd: tempDir }),
    );
    assert.deepStrictEqual(args, ['app-server', '--strict-config']);
    assert.strictEqual(spawnCount, 1);

    // Replacing the binary changes its size/mtime and invalidates the cache entry.
    currentOutput = 'codex-cli 0.156.1\n';
    yield* fs.writeFileString(binaryPath, '#!/bin/sh\necho codex-cli 0.156.1 # updated\n');
    assert.strictEqual(
      yield* runWithEnv(probeCodexCliVersion({ binaryPath, cwd: tempDir })),
      '0.156.1',
    );
    assert.strictEqual(spawnCount, 2);
  }).pipe(Effect.provide(NodeServices.layer)),
);

it.effect(
  'runs skills/list, config/read, and account/read concurrently and skips duplicate model/list when models_cache.json is fresh',
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const codexHome = yield* fs.makeTempDirectoryScoped({ prefix: 'codex-probe-home-' });
      const now = yield* DateTime.now;
      // Write a fresh models_cache.json stamped at/after probe start.
      yield* fs.writeFileString(
        path.join(codexHome, 'models_cache.json'),
        JSON.stringify({ fetched_at: DateTime.formatIso(DateTime.add(now, { seconds: 60 })) }),
      );

      const releaseAccountRead = yield* Deferred.make<void>();
      const skillsSeen = yield* Deferred.make<void>();
      const configSeen = yield* Deferred.make<void>();
      const accountSeen = yield* Deferred.make<void>();
      const methodsBeforeAccountReply: string[] = [];
      let accountReplied = false;
      let modelListCalls = 0;

      const spawner = ChildProcessSpawner.make((command) =>
        Effect.gen(function* () {
          if (command._tag === 'StandardCommand' && command.command === 'pgrep') {
            return ChildProcessSpawner.makeHandle({
              pid: ChildProcessSpawner.ProcessId(920_000_001),
              exitCode: Effect.succeed(ChildProcessSpawner.ExitCode(1)),
              isRunning: Effect.succeed(false),
              kill: () => Effect.void,
              unref: Effect.succeed(Effect.void),
              stdin: Sink.drain,
              stdout: Stream.empty,
              stderr: Stream.empty,
              all: Stream.empty,
              getInputFd: () => Sink.drain,
              getOutputFd: () => Stream.empty,
            });
          }

          const output = yield* Queue.unbounded<Uint8Array, Cause.Done>();
          const exited = yield* Deferred.make<ChildProcessSpawner.ExitCode>();
          const close = Deferred.succeed(exited, ChildProcessSpawner.ExitCode(0)).pipe(
            Effect.andThen(Queue.end(output)),
            Effect.asVoid,
          );
          const respond = (id: unknown, result: unknown) =>
            Queue.offer(output, new TextEncoder().encode(`${JSON.stringify({ id, result })}\n`));

          return ChildProcessSpawner.makeHandle({
            pid: ChildProcessSpawner.ProcessId(920_000_002),
            exitCode: Deferred.await(exited),
            isRunning: Effect.map(Deferred.isDone(exited), (done) => !done),
            kill: () => close,
            unref: Effect.succeed(Effect.void),
            stdin: Sink.forEach((chunk: string | Uint8Array) =>
              Effect.forEach(
                (typeof chunk === 'string' ? chunk : new TextDecoder().decode(chunk))
                  .split('\n')
                  .filter(Boolean),
                (line) => {
                  const frame = JSON.parse(line) as {
                    readonly id?: number;
                    readonly method: string;
                  };
                  if (frame.id === undefined) return Effect.void;
                  if (frame.method === 'initialize') {
                    return respond(frame.id, {
                      codexHome,
                      platformFamily: 'unix',
                      platformOs: 'linux',
                      userAgent: 'Consola/0.156.1',
                    });
                  }
                  if (!accountReplied) methodsBeforeAccountReply.push(frame.method);
                  if (frame.method === 'skills/list') {
                    return Deferred.succeed(skillsSeen, undefined).pipe(
                      Effect.andThen(respond(frame.id, { data: [] })),
                    );
                  }
                  if (frame.method === 'config/read') {
                    return Deferred.succeed(configSeen, undefined).pipe(
                      Effect.andThen(respond(frame.id, { config: {}, origins: {} })),
                    );
                  }
                  if (frame.method === 'account/read') {
                    return Deferred.succeed(accountSeen, undefined).pipe(
                      Effect.andThen(
                        Deferred.await(releaseAccountRead).pipe(
                          Effect.tap(() => Effect.sync(() => (accountReplied = true))),
                          Effect.andThen(
                            respond(frame.id, {
                              account: {
                                type: 'chatgpt',
                                email: 'dev@example.com',
                                planType: 'pro',
                              },
                              requiresOpenaiAuth: true,
                            }),
                          ),
                          Effect.forkDetach,
                          Effect.asVoid,
                        ),
                      ),
                    );
                  }
                  if (frame.method === 'model/list') {
                    modelListCalls += 1;
                    return respond(frame.id, {
                      data: [
                        {
                          id: 'gpt-5.4',
                          model: 'gpt-5.4',
                          displayName: 'GPT-5.4',
                          description: 'GPT-5.4',
                          defaultReasoningEffort: 'medium',
                          isDefault: true,
                          hidden: false,
                          supportedReasoningEfforts: [],
                        },
                      ],
                      nextCursor: null,
                    });
                  }
                  if (frame.method === 'account/rateLimits/read') {
                    return respond(frame.id, {
                      rateLimits: {
                        limitId: 'codex',
                        primary: null,
                        secondary: null,
                        credits: null,
                      },
                      rateLimitsByLimitId: {},
                    });
                  }
                  return respond(frame.id, {});
                },
                { discard: true },
              ),
            ),
            stdout: Stream.fromQueue(output),
            stderr: Stream.empty,
            all: Stream.empty,
            getInputFd: () => Sink.drain,
            getOutputFd: () => Stream.empty,
          });
        }),
      );

      const probeFiber = yield* probeCodexAppServerProvider({
        probeTimeoutMs: 10_000,
        binaryPath: 'codex',
        cwd: codexHome,
        skipNativeUsage: true,
      }).pipe(
        Effect.scoped,
        Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
        Effect.provideService(HostProcess.Platform, 'linux'),
        Effect.forkChild({ startImmediately: true }),
      );

      // All three RPCs must be dispatched before account/read is answered.
      yield* Deferred.await(skillsSeen);
      yield* Deferred.await(configSeen);
      yield* Deferred.await(accountSeen);
      assert.isTrue(methodsBeforeAccountReply.includes('skills/list'));
      assert.isTrue(methodsBeforeAccountReply.includes('config/read'));
      assert.isTrue(methodsBeforeAccountReply.includes('account/read'));

      yield* Deferred.succeed(releaseAccountRead, undefined);
      const snapshot = yield* Fiber.join(probeFiber);

      assert.strictEqual(modelListCalls, 1);
      assert.deepStrictEqual(
        snapshot.models?.map((model) => model.slug),
        ['gpt-5.4'],
      );
    }).pipe(Effect.provide(NodeServices.layer)),
);
