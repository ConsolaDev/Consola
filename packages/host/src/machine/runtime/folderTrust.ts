/**
 * What each harness's CLI says of a folder, for the folder-trust rule (`machine/core/folderTrust.ts`):
 * whether its own record trusts the folder, what of the folder it would load, and, for a CLI that
 * keeps folders out itself, its version. Claude's trust is read from its config folder's
 * `.claude.json` (`readClaudeFolderTrust`), Codex's from its `config.toml`
 * (`readCodexFolderTrust`); each answers "untrusted" wherever it is not sure.
 */
import type { ClaudeLaunchArgPath } from '@consola/harness-claude/server';
import * as HostProcess from '@consola/harness-core/server/HostProcess';
import * as Effect from 'effect/Effect';
import type * as FileSystem from 'effect/FileSystem';
import type * as Path from 'effect/Path';
import type * as ChildProcessSpawner from 'effect/process/ChildProcessSpawner';
import { launchArgsOf } from '../core/harnessRecord.ts';
import type { HarnessRecord } from '../core/harnessRecord.ts';

/**
 * Whether the record's CLI already trusts `cwd`, as its own record says: as the CLI starts, with
 * the record's config folder, else the one the machine host's environment names.
 */
export const cliTrustsFolder = (
  record: HarnessRecord,
  cwd: string,
): Effect.Effect<boolean, never, FileSystem.FileSystem | Path.Path> =>
  Effect.gen(function* () {
    const environment = yield* HostProcess.Environment;
    if (record.driverId === 'claude') {
      const { readClaudeFolderTrust } = yield* Effect.promise(
        () => import('@consola/harness-claude/server'),
      );
      const trust = yield* readClaudeFolderTrust({
        settings: { homePath: record.configDir ?? '' },
        cwd,
        environment,
      });
      return trust === 'trusted';
    }
    if (record.driverId === 'codex') {
      const { readCodexFolderTrust } = yield* Effect.promise(
        () => import('@consola/harness-codex/server'),
      );
      const trust = yield* readCodexFolderTrust({
        homePath: record.configDir ?? '',
        cwd,
        environment,
      });
      return trust === 'trusted';
    }
    return false;
  });

/**
 * The version the record's CLI reports (`--version`), run as its sessions run it (its binary, its
 * config folder) from the person's home, never from the folder; null where it cannot be read.
 */
export const cliVersion = (
  record: HarnessRecord,
): Effect.Effect<string | null, never, ChildProcessSpawner.ChildProcessSpawner> =>
  Effect.gen(function* () {
    if (record.driverId !== 'codex') return null;
    const { probeCodexCliVersion } = yield* Effect.promise(
      () => import('@consola/harness-codex/server'),
    );
    return yield* probeCodexCliVersion({
      binaryPath: record.binaryPath ?? 'codex',
      homePath: record.configDir,
      cwd: yield* HostProcess.HomeDirectory,
      environment: yield* HostProcess.Environment,
    });
  });

/**
 * The files and folders the record's extra arguments make its CLI read or write inside the
 * session's folder, parsed as its harness parses its launch arguments (Claude's:
 * `claudeLaunchArgPathsInFolder`); none for a CLI that keeps folders out itself.
 */
export const argumentsIntoFolder = (
  record: HarnessRecord,
): Effect.Effect<readonly ClaudeLaunchArgPath[]> =>
  record.driverId !== 'claude'
    ? Effect.succeed([])
    : Effect.promise(async () => {
        const { claudeLaunchArgPathsInFolder } = await import('@consola/harness-claude/server');
        return claudeLaunchArgPathsInFolder(launchArgsOf(record.extraArgs));
      });

/** What of `cwd` the record's CLI would load, relative to it, for the person's question. */
export const folderLoads = (
  record: HarnessRecord,
  cwd: string,
): Effect.Effect<readonly string[], never, FileSystem.FileSystem | Path.Path> =>
  record.driverId !== 'claude'
    ? Effect.succeed([])
    : Effect.gen(function* () {
        const { readClaudeFolderFiles } = yield* Effect.promise(
          () => import('@consola/harness-claude/server'),
        );
        return yield* readClaudeFolderFiles(cwd);
      });
