// @effect-diagnostics nodeBuiltinImport:off - A local sandbox's record is a file of this machine.
/**
 * A local sandbox's record (`localProvider.ts`): what a provider needs to reach the sandbox, and
 * what it started there. With a root (`LocalProviderOptions.root`) it is `SANDBOX_RECORD_FILE` in
 * the sandbox's folder, `<root>/<id>/`, so a provider in another process (another runner's, taking
 * the session over) attaches to the sandbox, starts commands in it and stops it by its id. Without
 * one it is held in the provider's memory alone, and nothing of it is written.
 */
import { randomBytes } from 'node:crypto';
import { readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * Where, in a local sandbox's folder under a root, its record is: JSON, readable by this user
 * alone (`0600`, in a folder made `0700`), gone with the sandbox. It holds the variables the
 * sandbox was made with, the workspace's model key among them, as the sandbox's own processes do.
 */
export const SANDBOX_RECORD_FILE = 'sandbox.json';

export type LocalSandboxRecord = {
  readonly id: string;
  /** Its folder: its files, and its commands' working folder. */
  readonly folder: string;
  /** The variables it was made with, which every command in it gets. */
  readonly env: Readonly<Record<string, string>>;
  /** Where its session's host listens for a follower: `--follow-socket`, `follow --socket`. */
  readonly followSocket: string;
  /** Set as its stop begins, before anything in it is signalled. */
  readonly stopped: boolean;
  /**
   * The processes started in it that have not been seen to end, each the leader of a process
   * group of its own: a stop, from any process, signals each group.
   */
  readonly pids: readonly number[];
  /** The session's host, which the finish script signals; null before one starts, or once it ends. */
  readonly hostPid: number | null;
  /** The finish script asked the host to finish: a stop sends its group nothing more. */
  readonly finishing: boolean;
};

/** Where a sandbox's record is kept: a file under a root, or this provider's memory. */
export interface LocalSandboxStore {
  /** The record as it is now; undefined once it went with its sandbox's folder. */
  read(): LocalSandboxRecord | undefined;
  /**
   * Keeps what `change` makes of the record as it is now, and answers it; undefined once it went
   * with its folder. A change that answers the record it was given writes nothing.
   */
  update(
    change: (record: LocalSandboxRecord) => LocalSandboxRecord,
  ): LocalSandboxRecord | undefined;
}

const isMissing = (error: unknown): boolean =>
  error instanceof Error && 'code' in error && error.code === 'ENOENT';

/**
 * Writes the record into `folder` whole: a temporary file of this user's alone, then renamed over
 * the record, so a provider in another process never reads half of one.
 */
export const writeRecord = (folder: string, record: LocalSandboxRecord): void => {
  const temporary = join(folder, `.${SANDBOX_RECORD_FILE}.${randomBytes(4).toString('hex')}`);
  writeFileSync(temporary, `${JSON.stringify(record)}\n`, { mode: 0o600 });
  renameSync(temporary, join(folder, SANDBOX_RECORD_FILE));
};

/**
 * The record in `folder`, read afresh at every call, since another process may change it. It is
 * only ever written whole, by `writeRecord`.
 */
export const fileStore = (folder: string): LocalSandboxStore => {
  const read = (): LocalSandboxRecord | undefined => {
    try {
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- Only `writeRecord` writes it, whole.
      return JSON.parse(
        readFileSync(join(folder, SANDBOX_RECORD_FILE), 'utf8'),
      ) as LocalSandboxRecord;
    } catch (error) {
      if (isMissing(error)) return undefined;
      throw error;
    }
  };
  return {
    read,
    update: (change) => {
      const record = read();
      if (record === undefined) return undefined;
      const next = change(record);
      if (next === record) return record;
      try {
        writeRecord(folder, next);
      } catch (error) {
        if (isMissing(error)) return undefined;
        throw error;
      }
      return next;
    },
  };
};

/** The record in this provider's memory alone: a sandbox no other process reaches. */
export const memoryStore = (first: LocalSandboxRecord): LocalSandboxStore => {
  let record = first;
  return {
    read: () => record,
    update: (change) => {
      record = change(record);
      return record;
    },
  };
};
