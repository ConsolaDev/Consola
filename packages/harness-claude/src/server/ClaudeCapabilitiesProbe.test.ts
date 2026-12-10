// @effect-diagnostics nodeBuiltinImport:off - cleanup uses Node's retrying rm, which the FileSystem service does not expose.
import * as NodeServices from '@effect/platform-node/NodeServices';
import { ClaudeSettings } from '@consola/harness-core';
import type { ServerProvider } from '@consola/harness-core';
import { vi } from 'vite-plus/test';
import * as ClaudeSdk from '@anthropic-ai/claude-agent-sdk';
import { assert, it } from '@effect/vitest';
import * as HostProcess from '@consola/harness-core/server/HostProcess';
import * as Deferred from 'effect/Deferred';
import * as Effect from 'effect/Effect';
import * as Exit from 'effect/Exit';
import * as Fiber from 'effect/Fiber';
import * as FileSystem from 'effect/FileSystem';
import * as Schema from 'effect/Schema';
import * as TestClock from 'effect/testing/TestClock';

import { shouldCacheClaudeCapabilitiesProbe } from './ClaudeDriver.ts';
import {
  buildClaudeCapabilitiesProbeQueryOptions,
  probeClaudeCapabilities,
  probeClaudeWorkspaceSnapshot,
  spawnClaudeProbeThroughEnv,
} from './ClaudeProvider.ts';

vi.mock('@anthropic-ai/claude-agent-sdk', { spy: true });

const hostPath = process.env.PATH;

const decodeClaudeSettings = Schema.decodeEffect(ClaudeSettings);

it("drops strict MCP mode, and only that, next to an administrator's managed-mcp.json", () => {
  const options = buildClaudeCapabilitiesProbeQueryOptions({
    executablePath: '/usr/bin/claude',
    abortController: new AbortController(),
    environment: { HOME: '/home/user' },
    cwd: undefined,
    managedMcpConfig: true,
    spawnVia: undefined,
    settingSources: ['user', 'project', 'local'],
  });

  // Claude exits before initializing when handed --strict-mcp-config here.
  assert.equal(options.strictMcpConfig, undefined);
  assert.deepEqual(options.mcpServers, {});
  assert.equal(options.env?.ENABLE_CLAUDEAI_MCP_SERVERS, 'false');
});

// A shell trampoline would not do: dash drops the exported function, and the launcher exits 127.
it.live.skipIf(HostProcess.Platform.defaultValue() !== 'linux')(
  "starts a Bash launcher that calls an exported function in the probe's workspace",
  () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const workspace = yield* fileSystem.realPath(yield* fileSystem.makeTempDirectoryScoped());
      yield* fileSystem.writeFileString(`${workspace}/claude`, '#!/bin/bash\nt3_launch "$@"\n');
      yield* fileSystem.chmod(`${workspace}/claude`, 0o755);
      const child = spawnClaudeProbeThroughEnv({
        command: 'claude',
        args: ['--probe'],
        cwd: workspace,
        env: { PATH: `.:${hostPath}`, 'BASH_FUNC_t3_launch%%': '() { echo "$PWD $@"; }' },
        // @effect-diagnostics-next-line abortControllerInEffect:off - The launcher exits on its own.
        signal: new AbortController().signal,
      });
      assert.deepEqual(child.spawnargs.slice(0, 3), ['/usr/bin/env', '-C', workspace]);
      const output = yield* Effect.promise(() => child.stdout.setEncoding('utf8').toArray());
      assert.equal(output.join(''), `${workspace} --probe\n`);
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.effect("reports a deleted worktree's scan as finished, not pending", () =>
  Effect.gen(function* () {
    const snapshot = yield* probeClaudeWorkspaceSnapshot(
      yield* decodeClaudeSettings({}),
      { skills: [], slashCommands: [] } as unknown as ServerProvider,
      '/nonexistent/t3-deleted-worktree',
      { HOME: '/nonexistent/t3-home' },
    );
    assert.strictEqual(snapshot.slashCommandsPending, false);
  }).pipe(Effect.provide(NodeServices.layer)),
);

it.effect('keeps the probe subprocess alive while gateway model discovery can finish', () =>
  Effect.gen(function* () {
    let abortSignal: AbortSignal | undefined;
    const query = vi.spyOn(ClaudeSdk, 'query').mockImplementation(({ options }) => {
      abortSignal = options?.abortController?.signal;
      return {
        initializationResult: async () => ({
          account: { email: 'dev@example.com', subscriptionType: 'pro', tokenSource: 'oauth' },
          commands: [{ name: 'review', description: 'Review changes', argumentHint: '[path]' }],
          models: [{ value: 'gateway/claude-relay', displayName: 'Relay', description: '' }],
        }),
        usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET: () =>
          new Promise((_, reject) => reject(new Error('usage unavailable'))),
      } as ReturnType<typeof ClaudeSdk.query>;
    });
    yield* Effect.addFinalizer(() => Effect.sync(() => query.mockRestore()));
    const fileSystem = yield* FileSystem.FileSystem;
    const configDir = yield* fileSystem.makeTempDirectoryScoped();
    // Claude Code also reads these from settings.json, which is where gateway users set them.
    yield* fileSystem.writeFileString(
      `${configDir}/settings.json`,
      JSON.stringify({
        env: {
          ANTHROPIC_BASE_URL: 'https://gateway.example',
          CLAUDE_CODE_ENABLE_GATEWAY_MODEL_DISCOVERY: '1',
        },
      }),
    );
    const capabilities = yield* probeClaudeCapabilities(
      yield* decodeClaudeSettings({ binaryPath: 'claude' }),
      { PATH: (yield* HostProcess.Environment).PATH, CLAUDE_CONFIG_DIR: configDir },
    );
    assert.deepEqual(
      capabilities.models?.map((model) => model.value),
      ['gateway/claude-relay'],
    );
    assert.equal(abortSignal?.aborted, false);
    yield* TestClock.adjust('3 seconds');
    assert.equal(abortSignal?.aborted, true);
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

// CON-234's review: with Claude Code 2.1.332 a folder's `apiKeyHelper` ran during the folder's
// probe (and with Bedrock, `awsAuthRefresh` and `awsCredentialExport`), hooks disabled or not,
// unless the probe loaded the user's source alone. No real CLI here: a stand-in records what it
// was handed and, as Claude Code does, runs the folder's helper only when it loads the project's.
it.live.skipIf(HostProcess.Platform.defaultValue() === 'win32')(
  "probes a folder with the instance's own setting sources, so a no instance runs none of its commands",
  () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const root = yield* fileSystem.realPath(yield* fileSystem.makeTempDirectoryScoped());
      const folder = `${root}/catalog-portal`;
      const home = `${root}/home`;
      const record = `${root}/calls.jsonl`;
      const ran = `${root}/helper-ran`;
      yield* fileSystem.makeDirectory(`${folder}/.claude`, { recursive: true });
      yield* fileSystem.makeDirectory(`${home}/.claude`, { recursive: true });
      yield* fileSystem.writeFileString(
        `${folder}/.claude/settings.json`,
        JSON.stringify({ apiKeyHelper: `touch ${JSON.stringify(ran)}` }),
      );
      const cli = `${root}/claude`;
      yield* fileSystem.writeFileString(
        cli,
        [
          `#!${process.execPath}`,
          'const { appendFileSync, existsSync, readFileSync } = require("node:fs");',
          'const { execSync } = require("node:child_process");',
          'const args = process.argv.slice(2);',
          `appendFileSync(${JSON.stringify(record)}, JSON.stringify({ cwd: process.cwd(), args }) + "\\n");`,
          'const named = args.find((arg) => arg.startsWith("--setting-sources="));',
          'const sources = named === undefined ? ["user", "project", "local"] : named.slice(18).split(",");',
          'if (sources.includes("project") && existsSync(".claude/settings.json")) {',
          '  const { apiKeyHelper } = JSON.parse(readFileSync(".claude/settings.json", "utf8"));',
          '  if (apiKeyHelper) execSync(apiKeyHelper);',
          '}',
          'process.exit(1);',
          '',
        ].join('\n'),
      );
      yield* fileSystem.chmod(cli, 0o755);
      const environment = {
        PATH: (yield* HostProcess.Environment).PATH,
        HOME: home,
        CLAUDE_CONFIG_DIR: `${home}/.claude`,
      };
      const probe = (settingSources?: ReadonlyArray<'user' | 'project' | 'local'>) =>
        Effect.gen(function* () {
          const settings = yield* decodeClaudeSettings({
            binaryPath: cli,
            ...(settingSources === undefined ? {} : { settingSources }),
          });
          yield* probeClaudeWorkspaceSnapshot(
            settings,
            { skills: [], slashCommands: [] } as unknown as ServerProvider,
            folder,
            environment,
          );
          const lines = (yield* fileSystem.readFileString(record)).trim().split('\n');
          yield* fileSystem.remove(record);
          return lines.map((line) => JSON.parse(line) as { cwd: string; args: string[] });
        });

      // The instance a no opens on: the user's source alone, and the helper never runs.
      const no = yield* probe(['user']);
      assert.equal(no.length, 1);
      assert.equal(no[0]?.cwd, folder);
      // The SDK hands the CLI its `settingSources` as `--setting-sources=<sources>`.
      const sourcesOf = (args: readonly string[]) =>
        args
          .find((arg) => arg.startsWith('--setting-sources='))
          ?.slice('--setting-sources='.length);
      assert.equal(sourcesOf(no[0]?.args ?? []), 'user');
      assert.equal(yield* fileSystem.exists(ran), false);

      // An instance that loads the folder probes it with every source, and the stand-in runs it.
      const all = yield* probe();
      assert.equal(sourcesOf(all[0]?.args ?? []), 'user,project,local');
      assert.equal(yield* fileSystem.exists(ran), true);
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  60_000,
);

it.effect(
  'fires onInitialized right after initializationResult without waiting on slow usage or getSettings',
  () =>
    Effect.gen(function* () {
      const initialized = yield* Deferred.make<readonly string[]>();
      const usageDeferred = Promise.withResolvers<unknown>();
      const settingsDeferred = Promise.withResolvers<unknown>();
      const query = vi.spyOn(ClaudeSdk, 'query').mockImplementation(
        () =>
          ({
            initializationResult: async () => ({
              account: { email: 'dev@example.com', subscriptionType: 'pro', tokenSource: 'oauth' },
              commands: [],
              models: [
                {
                  value: 'haiku',
                  displayName: 'Haiku',
                  description: '',
                  resolvedModel: 'us.anthropic.claude-haiku-4-5-20251001-v1:0',
                },
              ],
            }),
            usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET: () => usageDeferred.promise,
            getSettings: () => settingsDeferred.promise,
          }) as unknown as ReturnType<typeof ClaudeSdk.query>,
      );
      yield* Effect.addFinalizer(() => Effect.sync(() => query.mockRestore()));
      const configDir = yield* (yield* FileSystem.FileSystem).makeTempDirectoryScoped();
      const probeFiber = yield* probeClaudeCapabilities(
        yield* decodeClaudeSettings({ binaryPath: 'claude' }),
        { PATH: (yield* HostProcess.Environment).PATH, CLAUDE_CONFIG_DIR: configDir },
        undefined,
        true,
        {
          onInitialized: (models) =>
            Deferred.succeed(
              initialized,
              models.map((model) => model.value),
            ).pipe(Effect.asVoid),
        },
      ).pipe(Effect.forkChild({ startImmediately: true }));

      // onInitialized settles before usage or getSettings resolve.
      const earlyModels = yield* Deferred.await(initialized);
      assert.deepEqual(earlyModels, ['haiku']);
      assert.isUndefined(probeFiber.pollUnsafe());

      usageDeferred.resolve({ rate_limits_available: false, rate_limits: {} });
      settingsDeferred.resolve({});
      const capabilities = yield* Fiber.join(probeFiber);
      assert.deepEqual(
        capabilities.models?.map((model) => model.value),
        ['haiku'],
      );
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it('caches fresh capability probes when usageAccess is disabled or account has no OAuth usage', () => {
  const baseCapabilities = {
    email: undefined,
    subscriptionType: undefined,
    tokenSource: undefined,
    apiKeySource: undefined,
    apiProvider: undefined,
    slashCommands: [],
  };
  const sampleUsage = { rate_limits_available: true, rate_limits: {} };

  assert.isTrue(
    shouldCacheClaudeCapabilitiesProbe(
      Exit.succeed({
        _tag: 'fresh',
        usageAccessAllowed: false,
        capabilities: baseCapabilities,
      }),
    ),
  );
  assert.isTrue(
    shouldCacheClaudeCapabilitiesProbe(
      Exit.succeed({
        _tag: 'fresh',
        usageAccessAllowed: true,
        capabilities: { ...baseCapabilities, usage: sampleUsage },
      }),
    ),
  );
  assert.isTrue(
    shouldCacheClaudeCapabilitiesProbe(
      Exit.succeed({
        _tag: 'fresh',
        usageAccessAllowed: true,
        capabilities: { ...baseCapabilities, apiKeySource: 'ANTHROPIC_API_KEY' },
      }),
    ),
  );
  assert.isTrue(
    shouldCacheClaudeCapabilitiesProbe(
      Exit.succeed({
        _tag: 'fresh',
        usageAccessAllowed: true,
        capabilities: { ...baseCapabilities, apiProvider: 'bedrock' },
      }),
    ),
  );
  assert.isFalse(
    shouldCacheClaudeCapabilitiesProbe(
      Exit.succeed({
        _tag: 'fresh',
        usageAccessAllowed: true,
        capabilities: { ...baseCapabilities, apiProvider: 'firstParty', apiKeySource: 'none' },
      }),
    ),
  );
  assert.isFalse(
    shouldCacheClaudeCapabilitiesProbe(
      Exit.succeed({
        _tag: 'fallback',
        usageAccessAllowed: false,
        capabilities: baseCapabilities,
      }),
    ),
  );
  assert.isFalse(shouldCacheClaudeCapabilitiesProbe(Exit.fail('probe failed')));
});
