/**
 * What each harness's CLI says of a folder, for the folder-trust rule (`machine/core/folderTrust.ts`):
 * whether its own record trusts the folder, and what of the folder it would load. Claude's is read
 * from its config folder's `.claude.json` (`readClaudeFolderTrust`, which answers "untrusted"
 * wherever it is not sure). A harness whose CLI keeps folders out itself (`folderGate: 'cli'`,
 * Codex) is never asked: its answer changes nothing.
 */
import { readClaudeFolderFiles, readClaudeFolderTrust } from '@consola/harness-claude/server';
import * as HostProcess from '@consola/harness-core/server/HostProcess';
import * as Effect from 'effect/Effect';
import type * as FileSystem from 'effect/FileSystem';
import type * as Path from 'effect/Path';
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
    if (record.driverId !== 'claude') return false;
    const trust = yield* readClaudeFolderTrust({
      settings: { homePath: record.configDir ?? '' },
      cwd,
      environment: yield* HostProcess.Environment,
    });
    return trust === 'trusted';
  });

/** What of `cwd` the record's CLI would load, relative to it, for the person's question. */
export const folderLoads = (
  record: HarnessRecord,
  cwd: string,
): Effect.Effect<readonly string[], never, FileSystem.FileSystem | Path.Path> =>
  record.driverId === 'claude' ? readClaudeFolderFiles(cwd) : Effect.succeed([]);
