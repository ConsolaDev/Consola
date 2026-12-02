import type { FolderRead, RateLimited, RepositoryReader, WantedFolder } from './pluginPorts.js';
import type { Clock } from './ports.js';

/*
 * Reads of GitHub with no credential share one quota for the whole server (GitHub's limit for
 * anyone, by address), whichever workspace asks. So what such a read returned is kept (what a
 * repository holds at a commit never changes), GitHub's rate limit is honoured until it resets,
 * and a workspace's members may spend only so many of these reads a minute. A read with a token is
 * never kept, never served from what was kept, and never counted: it has a quota of its own.
 */

/** How much of what credential-free reads returned is kept, as the memory its texts take. */
export const PUBLIC_READS_KEPT_BYTES = 64 * 1024 * 1024;
/** How many credential-free reads a workspace's members may have made a minute. */
export const MEMBER_PUBLIC_READS_PER_MINUTE = 20;
/** How long a repository anyone could not read is taken as not there before it is asked again. */
export const NOT_FOUND_KEPT_SECONDS = 5 * 60;
/** How long a rate limit holds when GitHub did not say when it resets. */
export const UNSAID_RESET_SECONDS = 60;

const MINUTE = 60;
/** What a kept refusal is counted as weighing. */
const REFUSAL_BYTES = 256;
/** What any kept read weighs beyond its texts. */
const ENTRY_BYTES = 128;

type Kept =
  | { kind: 'folder'; keep: WantedFolder['keep']; read: FolderRead; bytes: number }
  | { kind: 'not-found'; until: number; bytes: number }
  | { kind: 'too-large'; message: string; bytes: number };

/** The memory a folder's read takes: JavaScript holds each character in two bytes. */
function weightOf(read: FolderRead): number {
  if (!read.ok) return ENTRY_BYTES + read.message.length * 2;
  let characters = read.digest.length;
  for (const { path, content } of read.files.texts) characters += path.length + content.length;
  for (const path of read.files.binaries) characters += path.length;
  for (const { path, message } of read.leftOut) characters += path.length + message.length;
  return ENTRY_BYTES + characters * 2;
}

const iso = (seconds: number) => new Date(seconds * 1000).toISOString();

export type PublicReadLimits = {
  keptBytes?: number;
  memberReadsPerMinute?: number;
};

/**
 * The server's credential-free reads, for every workspace: what they returned, least recently
 * used first out once past `keptBytes`; until when GitHub's rate limit holds; and how many reads
 * each workspace's members made this minute. Made once, as the use cases are.
 */
export function createPublicReads(clock: Clock, limits: PublicReadLimits = {}) {
  const keptMax = limits.keptBytes ?? PUBLIC_READS_KEPT_BYTES;
  const memberMax = limits.memberReadsPerMinute ?? MEMBER_PUBLIC_READS_PER_MINUTE;
  const kept = new Map<string, Kept>();
  let keptBytes = 0;
  /** Until when, in seconds, GitHub said reading as anyone is limited. */
  let limitedUntil = 0;
  const memberReads = new Map<string, { from: number; count: number }>();

  const now = () => clock.nowSeconds();

  function forget(key: string) {
    const entry = kept.get(key);
    if (!entry) return;
    kept.delete(key);
    keptBytes -= entry.bytes;
  }

  /** Keeps an entry as the most recently used, and lets the least recently used go past the cap. */
  function keep(key: string, entry: Kept) {
    forget(key);
    if (entry.bytes > keptMax) return;
    kept.set(key, entry);
    keptBytes += entry.bytes;
    for (const oldest of kept.keys()) {
      if (keptBytes <= keptMax) break;
      forget(oldest);
    }
  }

  /** An entry, now the most recently used; a refusal past its time is gone. */
  function lookUp(key: string): Kept | undefined {
    const entry = kept.get(key);
    if (!entry) return undefined;
    if (entry.kind === 'not-found' && entry.until <= now()) {
      forget(key);
      return undefined;
    }
    kept.delete(key);
    kept.set(key, entry);
    return entry;
  }

  function refusalKept(
    keys: readonly string[],
  ): { kind: 'not-found' } | { kind: 'too-large'; message: string } | null {
    for (const key of keys) {
      const entry = lookUp(key);
      if (entry?.kind === 'not-found') return { kind: 'not-found' };
      if (entry?.kind === 'too-large') return { kind: 'too-large', message: entry.message };
    }
    return null;
  }

  function folderKept(repository: string, sha: string, wanted: WantedFolder): FolderRead | null {
    const entry = lookUp(`folder ${repository} ${sha} ${wanted.path}`);
    if (entry?.kind !== 'folder') return null;
    // A read of its digest alone answers no ask for its files.
    return wanted.keep === 'files' && entry.keep !== 'files' ? null : entry.read;
  }

  function keepFolder(repository: string, sha: string, wanted: WantedFolder, read: FolderRead) {
    const key = `folder ${repository} ${sha} ${wanted.path}`;
    const known = kept.get(key);
    // Its files are kept already: a read of its digest alone adds nothing.
    if (known?.kind === 'folder' && known.keep === 'files' && wanted.keep === 'digest') return;
    keep(key, { kind: 'folder', keep: wanted.keep, read, bytes: weightOf(read) });
  }

  /**
   * Whether one more read may reach GitHub: not while GitHub's limit holds, and, for a member's
   * request, not past the workspace's reads this minute. A read that may is counted.
   */
  function mayRead(asker: Asker): RateLimited | null {
    const at = now();
    if (at < limitedUntil) {
      return { kind: 'rate-limited', resetsAt: iso(limitedUntil), by: 'github' };
    }
    if (!asker.limited) return null;
    for (const [workspaceId, reads] of memberReads) {
      if (at - reads.from >= MINUTE) memberReads.delete(workspaceId);
    }
    const reads = memberReads.get(asker.workspaceId) ?? { from: at, count: 0 };
    if (reads.count >= memberMax) {
      return { kind: 'rate-limited', resetsAt: iso(reads.from + MINUTE), by: 'workspace' };
    }
    reads.count += 1;
    memberReads.set(asker.workspaceId, reads);
    return null;
  }

  /** GitHub said its limit was reached: no read as anyone is made until it resets. */
  function limited(answer: RateLimited) {
    const resets = answer.resetsAt === null ? Number.NaN : Date.parse(answer.resetsAt) / 1000;
    limitedUntil = Number.isFinite(resets) ? Math.ceil(resets) : now() + UNSAID_RESET_SECONDS;
  }

  return {
    /**
     * The reader one request reads with. Its reads with no token are served from what was kept
     * when they can be, and otherwise reach GitHub only as `mayRead` allows; its reads with a
     * token go straight to `reader`.
     */
    readerFor(reader: RepositoryReader, asker: Asker): RepositoryReader {
      return {
        async resolve(repository, asked) {
          if (asked.token !== undefined) return reader.resolve(repository, asked);
          const name = repository.toLowerCase();
          const refusal = refusalKept([`not-found ${name}`]);
          if (refusal) return { kind: 'not-found' };
          const stopped = mayRead(asker);
          if (stopped) return stopped;
          const found = await reader.resolve(repository, asked);
          if (found.kind === 'not-found') {
            keep(`not-found ${name}`, {
              kind: 'not-found',
              until: now() + NOT_FOUND_KEPT_SECONDS,
              bytes: REFUSAL_BYTES,
            });
          }
          if (found.kind === 'rate-limited') limited(found);
          return found;
        },

        async readFolders(repository, sha, folders, token) {
          if (token !== undefined) return reader.readFolders(repository, sha, folders, token);
          const name = repository.toLowerCase();
          const refusal = refusalKept([
            `not-found ${name}`,
            `not-found ${name} ${sha}`,
            `too-large ${name} ${sha}`,
          ]);
          if (refusal) return refusal;
          const known = folders.map((wanted) => folderKept(name, sha, wanted));
          const missing = folders.filter((_, index) => known[index] === null);
          if (missing.length === 0) {
            return { kind: 'read', folders: known.filter((read) => read !== null) };
          }
          const stopped = mayRead(asker);
          if (stopped) return stopped;
          const read = await reader.readFolders(repository, sha, missing);
          switch (read.kind) {
            case 'read': {
              const fresh = new Map<WantedFolder, FolderRead>();
              for (const [index, wanted] of missing.entries()) {
                const folder = read.folders[index];
                if (!folder) continue;
                fresh.set(wanted, folder);
                keepFolder(name, sha, wanted, folder);
              }
              const all = folders.map((wanted, index) => known[index] ?? fresh.get(wanted));
              if (all.some((folder) => folder === undefined)) return { kind: 'unavailable' };
              return { kind: 'read', folders: all.filter((folder) => folder !== undefined) };
            }
            case 'not-found':
              keep(`not-found ${name} ${sha}`, {
                kind: 'not-found',
                until: now() + NOT_FOUND_KEPT_SECONDS,
                bytes: REFUSAL_BYTES,
              });
              return read;
            case 'too-large':
              keep(`too-large ${name} ${sha}`, {
                kind: 'too-large',
                message: read.message,
                bytes: REFUSAL_BYTES + read.message.length * 2,
              });
              return read;
            case 'rate-limited':
              limited(read);
              return read;
            case 'unavailable':
              return read;
          }
        },
      };
    },

    /** How much is kept, for tests. */
    keptBytes: () => keptBytes,
  };
}

/** Who a request's reads are for: a member's are counted against their workspace's minute. */
export type Asker = { workspaceId: string; limited: boolean };

export type PublicReads = ReturnType<typeof createPublicReads>;
