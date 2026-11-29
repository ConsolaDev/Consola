import * as NodeServices from '@effect/platform-node/NodeServices';
import { describe, expect, it } from '@effect/vitest';
import * as Effect from 'effect/Effect';
import * as FileSystem from 'effect/FileSystem';
import * as Path from 'effect/Path';

import * as HostProcess from '@consola/harness-core/server/HostProcess';

import { readClaudeFolderFiles, readClaudeFolderTrust } from './ClaudeFolderTrust.ts';

/** A home, a config folder and a folder tree under a fresh temporary folder, by real paths. */
const layout = Effect.gen(function* () {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const root = yield* fileSystem.realPath(yield* fileSystem.makeTempDirectoryScoped());
  const home = path.join(root, 'home');
  const config = path.join(root, 'config');
  const work = path.join(root, 'work');
  const repo = path.join(work, 'catalog-portal');
  const folder = path.join(repo, 'packages', 'web');
  for (const dir of [home, config, folder]) {
    yield* fileSystem.makeDirectory(dir, { recursive: true });
  }
  const record = (file: string, trusted: Record<string, boolean>) =>
    fileSystem.writeFileString(
      file,
      JSON.stringify({
        projects: Object.fromEntries(
          Object.entries(trusted).map(([key, value]) => [key, { hasTrustDialogAccepted: value }]),
        ),
      }),
    );
  return { fileSystem, path, root, home, config, work, repo, folder, record };
});

const trustOf = (cwd: string, environment: NodeJS.ProcessEnv, homePath = '') =>
  readClaudeFolderTrust({ settings: { homePath }, cwd, environment });

it.layer(NodeServices.layer)('ClaudeFolderTrust', (it) => {
  describe('readClaudeFolderTrust', () => {
    it.effect("reads the instance's config folder's record, the folder and those above it", () =>
      Effect.gen(function* () {
        const { config, folder, repo, work, record } = yield* layout;
        const environment = { CLAUDE_CONFIG_DIR: config };
        expect(yield* trustOf(folder, environment)).toBe('untrusted');

        yield* record(`${config}/.claude.json`, { [folder]: true });
        expect(yield* trustOf(folder, environment)).toBe('trusted');

        yield* record(`${config}/.claude.json`, { [folder]: false });
        expect(yield* trustOf(folder, environment)).toBe('untrusted');

        // No repository on the way up: every folder above counts, as Claude Code walks it.
        yield* record(`${config}/.claude.json`, { [work]: true });
        expect(yield* trustOf(folder, environment)).toBe('trusted');
        expect(yield* trustOf(repo, environment)).toBe('trusted');
      }),
    );

    it.effect('looks no further up than the repository that holds the folder', () =>
      Effect.gen(function* () {
        const { fileSystem, config, folder, repo, work, record } = yield* layout;
        const environment = { CLAUDE_CONFIG_DIR: config };
        // A worktree's `.git` is a file; any `.git` ends the walk.
        yield* fileSystem.writeFileString(
          `${repo}/.git`,
          'gitdir: /elsewhere/.git/worktrees/web\n',
        );
        yield* record(`${config}/.claude.json`, { [work]: true });
        expect(yield* trustOf(folder, environment)).toBe('untrusted');

        yield* record(`${config}/.claude.json`, { [repo]: true });
        expect(yield* trustOf(folder, environment)).toBe('trusted');
      }),
    );

    it.effect("keys the record by the folder's real path", () =>
      Effect.gen(function* () {
        const { fileSystem, root, config, folder, record } = yield* layout;
        const environment = { CLAUDE_CONFIG_DIR: config };
        const link = `${root}/web-link`;
        yield* fileSystem.symlink(folder, link);
        yield* record(`${config}/.claude.json`, { [link]: true });
        expect(yield* trustOf(link, environment)).toBe('untrusted');

        yield* record(`${config}/.claude.json`, { [folder]: true });
        expect(yield* trustOf(link, environment)).toBe('trusted');
      }),
    );

    it.effect("reads the instance's own config folder before the environment's", () =>
      Effect.gen(function* () {
        const { fileSystem, root, config, folder, record } = yield* layout;
        const own = `${root}/own-config`;
        yield* fileSystem.makeDirectory(own);
        yield* record(`${config}/.claude.json`, { [folder]: true });
        expect(yield* trustOf(folder, { CLAUDE_CONFIG_DIR: config }, own)).toBe('untrusted');

        yield* record(`${own}/.claude.json`, { [folder]: true });
        expect(yield* trustOf(folder, { CLAUDE_CONFIG_DIR: config }, own)).toBe('trusted');
      }),
    );

    it.effect('reads ~/.claude.json when nothing names a config folder', () =>
      Effect.gen(function* () {
        const { home, config, folder, record } = yield* layout;
        yield* record(`${config}/.claude.json`, { [folder]: true });
        const ambient = trustOf(folder, {}).pipe(
          Effect.provideService(HostProcess.HomeDirectory, home),
        );
        expect(yield* ambient).toBe('untrusted');

        yield* record(`${home}/.claude.json`, { [folder]: true });
        expect(yield* ambient).toBe('trusted');
      }),
    );

    it.effect(
      'trusts nothing where Claude Code counts no record, or the record is unreadable',
      () =>
        Effect.gen(function* () {
          const { fileSystem, config, folder, record } = yield* layout;
          yield* record(`${config}/.claude.json`, { [folder]: true });
          expect(
            yield* trustOf(folder, {
              CLAUDE_CONFIG_DIR: config,
              CLAUDE_CODE_IGNORE_PERSISTED_TRUST: '1',
            }),
          ).toBe('untrusted');

          yield* fileSystem.writeFileString(`${config}/.claude.json`, '{ not json');
          expect(yield* trustOf(folder, { CLAUDE_CONFIG_DIR: config })).toBe('untrusted');
          expect(yield* trustOf(`${folder}/missing`, { CLAUDE_CONFIG_DIR: config })).toBe(
            'untrusted',
          );
        }),
    );
  });

  describe('readClaudeFolderFiles', () => {
    it.effect('lists what of the folder Claude Code would load, in a fixed order', () =>
      Effect.gen(function* () {
        const { fileSystem, folder } = yield* layout;
        expect(yield* readClaudeFolderFiles(folder)).toEqual([]);
        yield* fileSystem.makeDirectory(`${folder}/.claude/agents`, { recursive: true });
        yield* fileSystem.writeFileString(`${folder}/.mcp.json`, '{}');
        yield* fileSystem.writeFileString(`${folder}/.claude/settings.json`, '{}');
        yield* fileSystem.writeFileString(`${folder}/CLAUDE.md`, '# catalog-portal\n');
        expect(yield* readClaudeFolderFiles(folder)).toEqual([
          '.claude/settings.json',
          '.mcp.json',
          '.claude/agents',
          'CLAUDE.md',
        ]);
      }),
    );

    it.effect(
      "lists what Claude Code reads above the folder: memory up to /, skills up to the repository, a worktree's main local settings",
      () =>
        Effect.gen(function* () {
          const { fileSystem, home, work, repo, folder } = yield* layout;
          // A worktree of the repository: its `.git` names the main checkout's worktree folder.
          const main = `${work}/catalog-portal-main`;
          yield* fileSystem.makeDirectory(`${main}/.git/worktrees/catalog-portal`, {
            recursive: true,
          });
          yield* fileSystem.writeFileString(
            `${main}/.git/worktrees/catalog-portal/commondir`,
            '../..\n',
          );
          yield* fileSystem.writeFileString(
            `${repo}/.git`,
            `gitdir: ${main}/.git/worktrees/catalog-portal\n`,
          );
          yield* fileSystem.makeDirectory(`${main}/.claude`, { recursive: true });
          yield* fileSystem.writeFileString(`${main}/.claude/settings.local.json`, '{}');
          yield* fileSystem.makeDirectory(`${repo}/.claude/skills/review`, { recursive: true });
          yield* fileSystem.writeFileString(`${repo}/CLAUDE.md`, '# catalog-portal\n');
          yield* fileSystem.writeFileString(`${repo}/packages/CLAUDE.local.md`, '# packages\n');
          // Above the repository: its memory counts, its skills do not.
          yield* fileSystem.writeFileString(`${work}/CLAUDE.md`, '# work\n');
          yield* fileSystem.makeDirectory(`${work}/.claude/skills/other`, { recursive: true });
          // The home folder's own `.claude` is the user's, loaded whatever is answered.
          const inHome = `${home}/catalog-portal`;
          yield* fileSystem.makeDirectory(`${home}/.claude/skills/mine`, { recursive: true });
          yield* fileSystem.writeFileString(`${home}/.claude/CLAUDE.md`, '# mine\n');
          yield* fileSystem.writeFileString(`${home}/CLAUDE.md`, '# home\n');
          yield* fileSystem.makeDirectory(inHome, { recursive: true });

          const listed = (cwd: string) =>
            readClaudeFolderFiles(cwd).pipe(Effect.provideService(HostProcess.HomeDirectory, home));
          expect(yield* listed(folder)).toEqual([
            '../../../catalog-portal-main/.claude/settings.local.json',
            '../CLAUDE.local.md',
            '../../CLAUDE.md',
            '../../.claude/skills',
            '../../../CLAUDE.md',
          ]);
          expect(yield* listed(inHome)).toEqual(['../CLAUDE.md']);
        }),
    );
  });
});
