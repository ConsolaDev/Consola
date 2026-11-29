/**
 * What each harness's CLI says of a folder, for the folder-trust rule (`machine/core/folderTrust.ts`):
 * whether its own record trusts the folder, what of the folder it would load, and, for a CLI that
 * keeps folders out itself, its version. Claude's trust is read from its config folder's
 * `.claude.json` (`readClaudeFolderTrust`), Codex's from its `config.toml`
 * (`readCodexFolderTrust`); each answers "untrusted" wherever it is not sure.
 */
import { readClaudeFolderFiles, readClaudeFolderTrust } from '@consola/harness-claude/server';
import { probeCodexCliVersion, readCodexFolderTrust } from '@consola/harness-codex/server';
import * as HostProcess from '@consola/harness-core/server/HostProcess';
import * as Effect from 'effect/Effect';
import type * as FileSystem from 'effect/FileSystem';
import type * as Path from 'effect/Path';
import type * as ChildProcessSpawner from 'effect/process/ChildProcessSpawner';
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
      const trust = yield* readClaudeFolderTrust({
        settings: { homePath: record.configDir ?? '' },
        cwd,
        environment,
      });
      return trust === 'trusted';
    }
    if (record.driverId === 'codex') {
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
    return yield* probeCodexCliVersion({
      binaryPath: record.binaryPath ?? 'codex',
      homePath: record.configDir,
      cwd: yield* HostProcess.HomeDirectory,
      environment: yield* HostProcess.Environment,
    });
  });

/** What of `cwd` the record's CLI would load, relative to it, for the person's question. */
export const folderLoads = (
  record: HarnessRecord,
  cwd: string,
): Effect.Effect<readonly string[], never, FileSystem.FileSystem | Path.Path> =>
  record.driverId === 'claude' ? readClaudeFolderFiles(cwd) : Effect.succeed([]);
