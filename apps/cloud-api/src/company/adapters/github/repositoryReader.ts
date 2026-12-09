import { createHash } from 'node:crypto';
import type { Hash } from 'node:crypto';
import { pipeline } from 'node:stream/promises';
import { createGunzip } from 'node:zlib';
import { PLUGIN_BYTES_MAX, PLUGIN_FILES_MAX } from '@consola/factory-spec';
import { z } from 'zod';
import type {
  FolderRead,
  RateLimited,
  RepositoryReader,
  WantedFolder,
} from '../../application/pluginPorts.js';
import type { Log } from '../../application/ports.js';
import { createTarReader, TarRefused, TarTooLarge } from './tar.js';
import type { TarSink } from './tar.js';

const API = 'https://api.github.com';
const API_VERSION = '2022-11-28';
/** Where archives come from. The API sends a private repository's download here too. */
const ARCHIVES = 'https://codeload.github.com';
/** Every host a call may reach, by https on its own port. Nothing else is ever asked. */
const ORIGINS = new Set([API, ARCHIVES]);
const REDIRECTS_MAX = 3;
/** How long one call about a repository may take, and a whole download. */
const CALL_TIMEOUT_MS = 10_000;
const DOWNLOAD_TIMEOUT_MS = 60_000;
/** The most of an answer that is not an archive. */
const ANSWER_MAX = 1024 * 1024;

/** What Consola reads of one repository. Its archive is streamed: only wanted folders are kept. */
const COMPRESSED_MAX = 100 * 1024 * 1024;
const UNCOMPRESSED_MAX = 500 * 1024 * 1024;
const ENTRIES_MAX = 100_000;
const PATH_MAX = 1024;
/** The longest path inside a folder that is kept: a database key holds it. */
const KEPT_PATH_MAX = 400;

const SHA = /^[0-9a-f]{40}$/;
const REPOSITORY = /^[A-Za-z0-9][A-Za-z0-9-]{0,38}\/(?!\.{1,2}$)[A-Za-z0-9._-]{1,100}$/;

/** Where a redirect may lead: an address's origin and path, nothing after them. */
type MayLeadTo = (address: string) => boolean;

/** For a call no redirect answers. */
const NOWHERE: MayLeadTo = () => false;

/** A repository renamed or moved: the API answers with it by its id, which is checked after. */
const REPOSITORY_BY_ID: MayLeadTo = (address) =>
  /^https:\/\/api\.github\.com\/repositories\/\d+$/.test(address);

/**
 * The addresses GitHub's archive of one repository at one commit has, and no other repository's.
 * Compared as whole strings: no pattern is built from a name someone else wrote.
 */
function archiveOfRepository(repository: string, sha: string): MayLeadTo {
  const at = (kind: string) => `${ARCHIVES}/${repository}/${kind}/${sha}`.toLowerCase();
  const archives = new Set([at('tar.gz'), at('legacy.tar.gz')]);
  return (address) => archives.has(address.toLowerCase());
}

type Fetch = (input: string, init: RequestInit) => Promise<Response>;

/** The longest wait GitHub's `retry-after` is read as, and the latest reset its `x-ratelimit-reset`. */
const RETRY_AFTER_MAX_SECONDS = 24 * 60 * 60;

/**
 * Whether an answer is GitHub's rate limit, and when it resets: a 429, or a 403 that says no
 * request is left (`x-ratelimit-remaining: 0`) or how long to wait (`retry-after`). Any other 403
 * is a refusal of its own. A reset GitHub writes in no form Consola reads is left unsaid.
 */
function rateLimitOf(response: Response, nowMs: number): RateLimited | null {
  const { status, headers } = response;
  const retryAfter = headers.get('retry-after');
  const remaining = headers.get('x-ratelimit-remaining');
  if (status !== 429 && !(status === 403 && (remaining === '0' || retryAfter !== null))) {
    return null;
  }
  const reset = headers.get('x-ratelimit-reset');
  let resetsAtMs: number | null = null;
  if (retryAfter !== null && /^\d{1,6}$/.test(retryAfter)) {
    resetsAtMs = nowMs + Math.min(Number(retryAfter), RETRY_AFTER_MAX_SECONDS) * 1000;
  } else if (reset !== null && /^\d{1,12}$/.test(reset)) {
    resetsAtMs = Math.min(Number(reset) * 1000, nowMs + RETRY_AFTER_MAX_SECONDS * 1000);
  }
  return {
    kind: 'rate-limited',
    resetsAt: resetsAtMs === null ? null : new Date(resetsAtMs).toISOString(),
  };
}

const REPOSITORY_ANSWER = z.object({
  id: z.number().int(),
  full_name: z.string().regex(REPOSITORY),
  private: z.boolean(),
  default_branch: z.string().min(1),
});

/** A call GitHub did not answer as it says it does. Its message says which, and nothing of ours. */
class Unanswered extends Error {}

/** A redirect to something else than was asked for: what was asked for is not there. */
class LedElsewhere extends Unanswered {}

/** Past a limit of one repository, in words a person reads. */
class TooLarge extends Error {}

/** One wanted folder, as its files arrive. */
type Gathering = {
  wanted: WantedFolder;
  /** Each file by its path in the folder: its content's digest, and its text when kept. */
  files: Map<string, { digest: string; text: string | null }>;
  leftOut: Array<{ path: string; message: string }>;
  bytes: number;
  refused: string | null;
};

/** A path inside `folder`, relative to it, or null when it is not inside. */
function inside(folder: string, path: string): string | null {
  if (folder === '') return path;
  return path.startsWith(`${folder}/`) ? path.slice(folder.length + 1) : null;
}

/** The text these bytes are, or null when they are not text: valid UTF-8 with no NUL. */
function textOf(bytes: Uint8Array): string | null {
  if (bytes.includes(0)) return null;
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return null;
  }
}

function refuse(gathering: Gathering, message: string) {
  gathering.refused = message;
  gathering.files.clear();
  gathering.leftOut = [];
}

/** Notes a path that is not kept, and why. Its path is cut, since one too long may be why. */
function leaveOut(gathering: Gathering, path: string, message: string) {
  gathering.leftOut.push({ path: path.slice(0, KEPT_PATH_MAX), message });
  if (gathering.leftOut.length > PLUGIN_FILES_MAX) {
    refuse(gathering, `It holds more than ${PLUGIN_FILES_MAX} links.`);
  }
}

/** The sink for one file, wanted by one or more folders. Its bytes are kept only when it is a text. */
function fileSink(
  size: number,
  wantedBy: ReadonlyArray<{ gathering: Gathering; path: string }>,
): TarSink {
  const hash: Hash = createHash('sha256');
  // A file this long is no text of a plugin's: its content is only digested.
  const keep =
    size <= PLUGIN_BYTES_MAX &&
    wantedBy.some(({ gathering }) => gathering.wanted.keep === 'files' && !gathering.refused);
  const chunks: Uint8Array[] = [];
  return {
    write(chunk) {
      hash.update(chunk);
      // A copy: the chunk is a view of a buffer the download goes on with.
      if (keep) chunks.push(Uint8Array.from(chunk));
    },
    end() {
      const digest = hash.digest('hex');
      const text = keep ? textOf(Buffer.concat(chunks)) : null;
      for (const { gathering, path } of wantedBy) {
        if (gathering.refused) continue;
        const kept = gathering.wanted.keep === 'files' ? text : null;
        if (kept !== null) gathering.bytes += size;
        gathering.files.set(path, { digest, text: kept });
        if (gathering.files.size > PLUGIN_FILES_MAX) {
          refuse(gathering, `It holds more than ${PLUGIN_FILES_MAX} files.`);
        } else if (gathering.bytes > PLUGIN_BYTES_MAX) {
          refuse(gathering, `Its texts are over ${PLUGIN_BYTES_MAX / (1024 * 1024)} MiB.`);
        }
      }
    },
  };
}

function folderRead(gathering: Gathering): FolderRead {
  if (gathering.refused) return { ok: false, message: gathering.refused };
  const files = [...gathering.files].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  const leftOut = gathering.leftOut.sort((a, b) => (a.path < b.path ? -1 : 1));
  const digest = createHash('sha256');
  // Each part ends with a newline no path holds, so no two folders digest alike.
  for (const [path, file] of files) digest.update(`${file.digest} ${path}\n`);
  for (const { path } of leftOut) digest.update(`link ${path}\n`);
  const texts: Array<{ path: string; content: string }> = [];
  const binaries: string[] = [];
  for (const [path, { text }] of files) {
    if (text === null) binaries.push(path);
    else texts.push({ path, content: text });
  }
  return { ok: true, files: { texts, binaries }, digest: digest.digest('hex'), leftOut };
}

/** A GitHub archive's entry, without the folder of its own that GitHub puts everything in. */
function inRepository(path: string): string | null {
  const slash = path.indexOf('/');
  return slash === -1 ? null : path.slice(slash + 1);
}

/**
 * Reads GitHub repositories over GitHub's REST API and its archive downloads, with `fetch`
 * (CON-268). Every address it asks is one of GitHub's two (`ORIGINS`), redirects included, which
 * it follows itself, a few times, and only there. An archive's redirect is followed only to the same
 * repository's, so a name never leads to another repository's files. A token goes to the API alone:
 * GitHub answers a private repository's download with an address that carries its own short-lived
 * leave.
 *
 * A folder is read from the repository's archive at a commit, streamed, gunzipped and read in
 * memory (`createTarReader`): nothing is written to a disk and no link is followed. What is kept is
 * the wanted folders' texts, up to a plugin's limits. A failure logs what was asked and how GitHub
 * answered, never a repository's name, an address, a token or a file's text, at `warn`: a caught
 * error by its kind alone, since a download's own words can quote an address that carries a
 * short-lived leave no scrub knows.
 */
export function createRepositoryReader(deps: {
  fetch?: Fetch;
  log: Log;
  nowMs?: () => number;
}): RepositoryReader {
  const call: Fetch = deps.fetch ?? ((input, init) => fetch(input, init));
  const log = (line: string, fields?: { kind: string }): void => deps.log.warn(line, fields);
  const nowMs = deps.nowMs ?? (() => Date.now());

  async function request(
    what: string,
    url: string,
    asked: {
      token?: string | undefined;
      accept?: string;
      signal: AbortSignal;
      /** The paths a redirect may lead to, on either of GitHub's hosts. */
      mayLeadTo: MayLeadTo;
    },
  ): Promise<Response> {
    let address = url;
    for (let hops = 0; hops <= REDIRECTS_MAX; hops++) {
      const parsed = URL.canParse(address) ? new URL(address) : null;
      // Compared by origin, never by prefix, which pins the scheme, the host and the port; and an
      // address that carries credentials is not one GitHub gives.
      if (
        !parsed ||
        !ORIGINS.has(parsed.origin) ||
        parsed.username !== '' ||
        parsed.password !== ''
      ) {
        log(`GitHub sent ${what} somewhere that is not GitHub.`);
        throw new Unanswered();
      }
      if (hops > 0 && !asked.mayLeadTo(`${parsed.origin}${parsed.pathname}`)) {
        log(`GitHub sent ${what} to something else than was asked for.`);
        throw new LedElsewhere();
      }
      const toApi = parsed.origin === API;
      const headers: Record<string, string> = {
        accept: toApi ? (asked.accept ?? 'application/vnd.github+json') : '*/*',
        'user-agent': 'Consola Cloud',
      };
      if (toApi) {
        headers['x-github-api-version'] = API_VERSION;
        if (asked.token !== undefined) headers.authorization = `Bearer ${asked.token}`;
      }
      let response: Response;
      try {
        response = await call(parsed.href, { headers, redirect: 'manual', signal: asked.signal });
      } catch (error) {
        log(`GitHub did not answer ${what}.`, {
          kind: error instanceof Error ? error.name : 'error',
        });
        throw new Unanswered();
      }
      if (response.status < 300 || response.status >= 400) return response;
      const location = response.headers.get('location');
      await response.body?.cancel().catch(() => {});
      if (location === null || !URL.canParse(location, parsed)) {
        log(`GitHub sent ${what} nowhere (HTTP ${response.status}).`);
        throw new Unanswered();
      }
      address = new URL(location, parsed).href;
    }
    log(`GitHub sent ${what} on too many times.`);
    throw new Unanswered();
  }

  /** An answer's whole text, if it is no longer than an answer Consola reads. */
  async function textAnswered(what: string, response: Response): Promise<string> {
    const chunks: Uint8Array[] = [];
    let size = 0;
    try {
      for await (const chunk of response.body ?? []) {
        size += chunk.length;
        if (size > ANSWER_MAX) throw new Unanswered();
        chunks.push(chunk);
      }
    } catch {
      log(`GitHub's answer to ${what} could not be read.`);
      throw new Unanswered();
    }
    return new TextDecoder().decode(Buffer.concat(chunks));
  }

  /**
   * What a status that is not the answer says: none of that name, GitHub's rate limit, or GitHub not
   * answering now. A rate limit is said once and never asked again here: nothing retries.
   */
  function refusal(
    what: string,
    response: Response,
  ): { kind: 'not-found' } | RateLimited | { kind: 'unavailable' } {
    void response.body?.cancel().catch(() => {});
    // 451: a repository GitHub took down. Like one that is not there, it cannot be read.
    if (response.status === 404 || response.status === 451) return { kind: 'not-found' };
    const limited = rateLimitOf(response, nowMs());
    if (limited) {
      log(`GitHub's rate limit was reached for ${what} (HTTP ${response.status}).`);
      return limited;
    }
    log(`GitHub refused ${what} (HTTP ${response.status}).`);
    return { kind: 'unavailable' };
  }

  /** What GitHub says a repository is. Throws when it does not answer. */
  async function describe(repository: string, token: string | undefined) {
    const about = 'what a repository is';
    const found = await request(about, `${API}/repos/${repository}`, {
      token,
      signal: AbortSignal.timeout(CALL_TIMEOUT_MS),
      mayLeadTo: REPOSITORY_BY_ID,
    });
    if (found.status !== 200) return refusal(about, found);
    let answer: unknown;
    try {
      answer = JSON.parse(await textAnswered(about, found));
    } catch (error) {
      if (error instanceof Unanswered) throw error;
      answer = undefined;
    }
    const parsed = REPOSITORY_ANSWER.safeParse(answer);
    if (parsed.success) return { kind: 'described', repository: parsed.data } as const;
    log(`GitHub answered ${about} with a body Consola does not know.`);
    return { kind: 'unavailable' } as const;
  }

  return {
    async isPublic(repository) {
      if (!REPOSITORY.test(repository)) return { kind: 'not-found' };
      try {
        const described = await describe(repository, undefined);
        if (described.kind !== 'described') return described;
        const { private: isPrivate, id } = described.repository;
        return isPrivate ? { kind: 'not-found' } : { kind: 'public', id };
      } catch (error) {
        if (error instanceof Unanswered) return { kind: 'unavailable' };
        throw error;
      }
    },

    async resolve(repository, { ref, token }) {
      if (!REPOSITORY.test(repository)) return { kind: 'not-found' };
      try {
        const described = await describe(repository, token);
        if (described.kind !== 'described') return described;
        const { id, full_name, private: isPrivate, default_branch } = described.repository;

        const at = 'which commit a ref names';
        const asked = encodeURIComponent(ref ?? default_branch);
        // `.` and `..` would name another address; neither is a ref.
        if (asked === '.' || asked === '..') return { kind: 'no-such-ref' };
        const named = await request(at, `${API}/repos/${full_name}/commits/${asked}`, {
          token,
          accept: 'application/vnd.github.sha',
          signal: AbortSignal.timeout(CALL_TIMEOUT_MS),
          mayLeadTo: NOWHERE,
        });
        // 422: no commit has that name. 409: the repository is empty.
        if ([404, 409, 422].includes(named.status)) {
          void named.body?.cancel().catch(() => {});
          return { kind: 'no-such-ref' };
        }
        if (named.status !== 200) return refusal(at, named);
        const sha = (await textAnswered(at, named)).trim();
        if (!SHA.test(sha)) {
          log(`GitHub answered ${at} with no commit.`);
          return { kind: 'unavailable' };
        }
        return {
          kind: 'resolved',
          resolved: {
            id,
            repository: full_name,
            private: isPrivate,
            defaultBranch: default_branch,
            sha,
          },
        };
      } catch (error) {
        if (error instanceof Unanswered) return { kind: 'unavailable' };
        throw error;
      }
    },

    async readFolders(repository, sha, folders, token) {
      if (!REPOSITORY.test(repository) || !SHA.test(sha)) return { kind: 'not-found' };
      const what = "a repository's files";
      const signal = AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS);
      const gatherings = folders.map(
        (wanted): Gathering => ({
          wanted,
          files: new Map(),
          leftOut: [],
          bytes: 0,
          refused: null,
        }),
      );
      try {
        const url =
          token === undefined
            ? `${ARCHIVES}/${repository}/tar.gz/${sha}`
            : `${API}/repos/${repository}/tarball/${sha}`;
        const response = await request(what, url, {
          token,
          signal,
          mayLeadTo: archiveOfRepository(repository, sha),
        });
        if (response.status !== 200) return refusal(what, response);
        if (!response.body) throw new Unanswered();

        const tar = createTarReader(
          { bytes: UNCOMPRESSED_MAX, entries: ENTRIES_MAX, path: PATH_MAX },
          (entry) => {
            const path = inRepository(entry.path);
            if (path === null || entry.kind === 'folder') return null;
            const wantedBy = gatherings.flatMap((gathering) => {
              const relative = inside(gathering.wanted.path, path);
              return relative === null || gathering.refused ? [] : [{ gathering, path: relative }];
            });
            if (wantedBy.length === 0) return null;
            const kept = wantedBy.filter(({ gathering, path: relative }) => {
              if (entry.kind === 'file' && relative.length <= KEPT_PATH_MAX) return true;
              leaveOut(
                gathering,
                relative,
                entry.kind === 'file'
                  ? 'Its path is too long: it was left out.'
                  : 'It is a link, which Consola does not follow: it was left out.',
              );
              return false;
            });
            return kept.length === 0 ? null : fileSink(entry.size, kept);
          },
          (comment) => {
            // GitHub writes the commit into its archive: another's is not what was asked for.
            if (SHA.test(comment) && comment !== sha) {
              throw new TarRefused('it is of another commit');
            }
          },
        );

        const { body } = response;
        await pipeline(
          async function* compressed() {
            let size = 0;
            for await (const chunk of body) {
              size += chunk.length;
              if (size > COMPRESSED_MAX) {
                throw new TooLarge(
                  `The repository is over ${COMPRESSED_MAX / (1024 * 1024)} MB to download.`,
                );
              }
              yield chunk;
            }
          },
          createGunzip(),
          async (uncompressed: AsyncIterable<Buffer>) => {
            for await (const chunk of uncompressed) tar.push(chunk);
            tar.end();
          },
          { signal },
        );
        return { kind: 'read', folders: gatherings.map(folderRead) };
      } catch (error) {
        if (error instanceof LedElsewhere) return { kind: 'not-found' };
        if (error instanceof Unanswered) return { kind: 'unavailable' };
        if (error instanceof TooLarge) return { kind: 'too-large', message: error.message };
        if (error instanceof TarTooLarge) {
          return {
            kind: 'too-large',
            message: `The repository is more than Consola reads: ${error.message}.`,
          };
        }
        if (error instanceof TarRefused) {
          log(`GitHub's archive of ${what} was refused: ${error.message}.`);
          return { kind: 'unavailable' };
        }
        // A download cut off, timed out or not gzip. Its own words may quote an address.
        log(`GitHub's archive of ${what} could not be read.`, {
          kind: error instanceof Error ? error.name : 'error',
        });
        return { kind: 'unavailable' };
      }
    },
  };
}
