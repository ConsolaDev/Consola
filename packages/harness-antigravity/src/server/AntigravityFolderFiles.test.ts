import * as NodeServices from '@effect/platform-node/NodeServices';
import { expect, it } from '@effect/vitest';
import * as HostProcess from '@consola/harness-core/server/HostProcess';
import * as Effect from 'effect/Effect';
import * as FileSystem from 'effect/FileSystem';
import * as Path from 'effect/Path';

import { readAntigravityFolderFiles } from './AntigravityFolderFiles.ts';

it.layer(NodeServices.layer)('readAntigravityFolderFiles', (it) => {
  it.effect(
    'lists workspace hooks, plugins, rules, skills, and ancestor files up to the git root, skipping ~/.gemini',
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const home = yield* fs.makeTempDirectoryScoped({ prefix: 'consola-agy-folder-' });
        const repo = path.join(home, 'repo');
        const sub = path.join(repo, 'packages', 'app');

        yield* fs.makeDirectory(path.join(home, '.gemini', 'skills'), { recursive: true });
        yield* fs.makeDirectory(path.join(home, '.agents', 'rules'), { recursive: true });
        yield* fs.makeDirectory(path.join(repo, '.git'), { recursive: true });
        yield* fs.makeDirectory(path.join(repo, '.agents', 'plugins', 'sprocket'), {
          recursive: true,
        });
        yield* fs.writeFileString(path.join(repo, '.agents', 'hooks.json'), '{}');
        yield* fs.writeFileString(path.join(repo, 'AGENTS.md'), '# Repo rules\n');
        yield* fs.makeDirectory(path.join(sub, '.agents', 'skills'), { recursive: true });
        yield* fs.makeDirectory(path.join(sub, '.gemini', 'skills'), { recursive: true });
        yield* fs.writeFileString(path.join(sub, 'GEMINI.md'), '# App rules\n');

        const loads = yield* readAntigravityFolderFiles(sub).pipe(
          Effect.provideService(HostProcess.HomeDirectory, home),
        );

        expect(loads).toEqual([
          '.agents/skills',
          '.gemini/skills',
          'GEMINI.md',
          '../../.agents/hooks.json',
          '../../.agents/plugins',
          '../../AGENTS.md',
        ]);

        // Inside $HOME itself, ~/.gemini is user scope and never listed as a folder file.
        const homeLoads = yield* readAntigravityFolderFiles(home).pipe(
          Effect.provideService(HostProcess.HomeDirectory, home),
        );
        expect(homeLoads).toEqual(['.agents/rules']);
      }),
  );
});
