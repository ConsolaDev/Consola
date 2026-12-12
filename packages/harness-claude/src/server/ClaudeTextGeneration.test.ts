import * as NodeServices from '@effect/platform-node/NodeServices';
import { describe, expect, it } from '@effect/vitest';
import { ProviderInstanceId } from '@consola/conversation';
import { ClaudeSettings } from '@consola/harness-core';
import { writeFakeCli } from '@consola/harness-testing/fakeCli';
import * as TestProviderHost from '@consola/harness-testing/TestProviderHost';
import * as Context from 'effect/Context';
import * as Effect from 'effect/Effect';
import * as FileSystem from 'effect/FileSystem';
import * as Layer from 'effect/Layer';
import * as Path from 'effect/Path';
import * as Schema from 'effect/Schema';

import { makeClaudeTextGeneration } from './ClaudeTextGeneration.ts';

const DEFAULT_CLAUDE_SETTINGS = Schema.decodeSync(ClaudeSettings)({});

/** A fake `claude` that writes its arguments to `argsFile` and answers a title. */
const fakeClaude = (directory: string, argsFile: string) =>
  writeFakeCli({
    directory,
    name: 'claude',
    source: [
      'import { writeFileSync } from "node:fs";',
      `writeFileSync(${JSON.stringify(argsFile)}, JSON.stringify(process.argv.slice(2)));`,
      'process.stdin.resume();',
      'process.stdin.on("end", () => process.stdout.write(JSON.stringify({ structured_output: { title: "Sprocket catalog" } })));',
    ].join('\n'),
  });

const argumentsFor = (settings: Partial<ClaudeSettings>) =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const directory = yield* fileSystem.realPath(yield* fileSystem.makeTempDirectoryScoped());
    const argsFile = path.join(directory, 'args.json');
    const generation = yield* makeClaudeTextGeneration({
      ...DEFAULT_CLAUDE_SETTINGS,
      ...settings,
      binaryPath: fakeClaude(directory, argsFile),
    });
    const { title } = yield* generation.generateThreadTitle({
      cwd: directory,
      message: 'Fix the catalog-portal search.',
      modelSelection: {
        instanceId: ProviderInstanceId.make('claudeAgent'),
        model: 'claude-haiku-4-5',
      },
    });
    expect(title).toBe('Sprocket catalog');
    return JSON.parse(yield* fileSystem.readFileString(argsFile)) as string[];
  });

/** A fake `claude` that answers a branch name, whatever it is asked. */
const fakeClaudeBranch = (directory: string) =>
  writeFakeCli({
    directory,
    name: 'claude',
    source: [
      'process.stdin.resume();',
      'process.stdin.on("end", () => process.stdout.write(JSON.stringify({ structured_output: { branch: "fix catalog search" } })));',
    ].join('\n'),
  });

const sourcesOf = (args: readonly string[]) => {
  const at = args.indexOf('--setting-sources');
  return at === -1 ? undefined : args[at + 1];
};

it.layer(Layer.provideMerge(TestProviderHost.layer(), NodeServices.layer))(
  'ClaudeTextGeneration',
  (it) => {
    describe('setting sources', () => {
      it.effect('names none for an instance that names none, so the CLI loads them all', () =>
        Effect.gen(function* () {
          expect(sourcesOf(yield* argumentsFor({}))).toBeUndefined();
        }),
      );

      it.effect("names the instance's own, so a folder it was told to leave loads nothing", () =>
        Effect.gen(function* () {
          expect(sourcesOf(yield* argumentsFor({ settingSources: ['user'] }))).toBe('user');
          expect(sourcesOf(yield* argumentsFor({ settingSources: [] }))).toBe('');
        }),
      );
    });

    // Its operations carry what they need from where it was made: a caller that runs one with no
    // services of its own (the machine host naming a conversation's worktree branch) gets an
    // answer, never `Service not found`.
    it.effect('names a branch for a caller that provides no services', () =>
      Effect.gen(function* () {
        const fileSystem = yield* FileSystem.FileSystem;
        const directory = yield* fileSystem.realPath(yield* fileSystem.makeTempDirectoryScoped());
        const generation = yield* makeClaudeTextGeneration({
          ...DEFAULT_CLAUDE_SETTINGS,
          binaryPath: fakeClaudeBranch(directory),
        });
        // Run with no service at all, as a caller that provides none.
        const exit = yield* Effect.promise(() =>
          Effect.runPromiseExitWith(Context.empty())(
            generation.generateBranchName({
              cwd: directory,
              message: 'Fix the catalog-portal search.',
              modelSelection: {
                instanceId: ProviderInstanceId.make('claudeAgent'),
                model: 'claude-haiku-4-5',
              },
              naming: { mode: 'static', prefix: 'consola', instructions: '' },
            }),
          ),
        );
        expect(exit).toMatchObject({
          _tag: 'Success',
          value: { branch: 'consola/fix-catalog-search' },
        });
      }),
    );
  },
);
