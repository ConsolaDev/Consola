// @effect-diagnostics nodeBuiltinImport:off - The machine host makes its state folder, its files' modes and its lock.
/**
 * The machine host's state folder (`--state-dir`), made ready before t3 opens anything in it:
 *
 * - the folder is the user's own and private: made `0700` when it is not there; one that is a
 *   link, is not a folder, is another user's, or that others may open refuses the start, and is
 *   never changed (`decidePrivateFolder`);
 * - t3's folder in it (`userdata/`) is made `0700`, and its record (`statev2.sqlite`) and settings
 *   (`settings.json`) `0600`, made empty, or `{"enableProviderUpdateChecks":false}`, when they are
 *   not there: SQLite makes the record's `-wal` and `-shm` files with the record's mode, and t3's
 *   settings writes keep the mode of the file they replace;
 * - a fresh settings file turns t3's update checks off, so the host asks no one online for a CLI's
 *   latest version or t3's model manifest (the person's CLIs are theirs to update);
 * - the folder is locked for as long as the caller's scope is open (`machine-host.lock`, an
 *   exclusive SQLite transaction, which the system lets go when the process ends however it ends),
 *   so a second host on the same folder, which would open the same record, refuses to start.
 */
import { DatabaseSync } from 'node:sqlite';
import { chmodSync, closeSync, existsSync, mkdirSync, openSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';
import type * as Scope from 'effect/Scope';
import { decidePrivateFolder, SOCKET_FOLDER_MODE } from '../../core/socketPath.ts';
import { lookAt, ownUid } from '../../adapters/socketPath.ts';

/** The state folder could not be used: why, in words. */
export class StateFolderRefused extends Schema.TaggedError<StateFolderRefused>()(
  'StateFolderRefused',
  { reason: Schema.String },
) {
  override get message(): string {
    return this.reason;
  }
}

/** The mode of the files the host keeps there. */
export const STATE_FILE_MODE = 0o600;

/** The lock file, in the state folder. */
export const STATE_LOCK_FILE = 'machine-host.lock';

/** What a fresh settings file holds: t3's update checks off. */
export const FRESH_SETTINGS = `${JSON.stringify({ enableProviderUpdateChecks: false })}\n`;

const refusal = (error: unknown): StateFolderRefused =>
  new StateFolderRefused({ reason: error instanceof Error ? error.message : String(error) });

/** A file made with `mode` (and `contents`) if absent, then set to `mode` whatever the umask. */
const keepFile = (path: string, contents: string | null) => {
  if (!existsSync(path)) {
    if (contents === null) closeSync(openSync(path, 'a', STATE_FILE_MODE));
    else writeFileSync(path, contents, { mode: STATE_FILE_MODE, flag: 'wx' });
  }
  chmodSync(path, STATE_FILE_MODE);
};

/** Takes the state folder's lock, or fails saying another host holds it. */
const takeLock = (stateDir: string) =>
  Effect.try({
    try: () => {
      const path = join(stateDir, STATE_LOCK_FILE);
      keepFile(path, null);
      const lock = new DatabaseSync(path, { timeout: 0 });
      try {
        lock.exec('PRAGMA locking_mode = EXCLUSIVE');
        lock.exec('BEGIN EXCLUSIVE');
      } catch (error) {
        lock.close();
        throw error;
      }
      return lock;
    },
    catch: (error) =>
      error instanceof Error && /locked|busy/i.test(error.message)
        ? new StateFolderRefused({
            reason: `Another machine host has the state folder ${stateDir} open.`,
          })
        : refusal(error),
  });

/**
 * Makes the state folder ready and locks it in the caller's scope, or fails with
 * `StateFolderRefused` saying why.
 */
export const prepareStateFolder = (
  stateDir: string,
): Effect.Effect<void, StateFolderRefused, Scope.Scope> =>
  Effect.gen(function* () {
    const uid = ownUid();
    if (uid === undefined) {
      return yield* new StateFolderRefused({ reason: 'The state folder needs a POSIX user id.' });
    }
    const found = yield* Effect.try({ try: () => lookAt(stateDir), catch: refusal });
    const decided = decidePrivateFolder('The state folder', stateDir, found, uid);
    if ('refused' in decided) return yield* new StateFolderRefused({ reason: decided.refused });
    yield* Effect.try({
      try: () => {
        if (decided.folder === 'make') {
          mkdirSync(stateDir, { recursive: true, mode: SOCKET_FOLDER_MODE });
          // `mkdir`'s mode is masked by the umask, so it is set again, on the folder it made.
          chmodSync(stateDir, SOCKET_FOLDER_MODE);
        }
      },
      catch: refusal,
    });
    yield* Effect.acquireRelease(takeLock(stateDir), (lock) =>
      Effect.sync(() => {
        // Closing the connection lets the lock go, its transaction rolled back with it.
        lock.close();
      }),
    );
    yield* Effect.try({
      try: () => {
        // t3's own folder in it, the host's to make private.
        const userdata = join(stateDir, 'userdata');
        mkdirSync(userdata, { recursive: true, mode: SOCKET_FOLDER_MODE });
        chmodSync(userdata, SOCKET_FOLDER_MODE);
        keepFile(join(userdata, 'statev2.sqlite'), null);
        for (const sibling of ['statev2.sqlite-wal', 'statev2.sqlite-shm']) {
          const path = join(userdata, sibling);
          if (existsSync(path)) chmodSync(path, STATE_FILE_MODE);
        }
        keepFile(join(userdata, 'settings.json'), FRESH_SETTINGS);
      },
      catch: refusal,
    });
  });
