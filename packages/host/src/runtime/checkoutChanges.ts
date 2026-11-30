// @effect-diagnostics nodeBuiltinImport:off - A checkout's changes are read with git, run as a process in its folder.
/**
 * A session's checkout's uncommitted changes, read with git in its folder for
 * `consola_show_changes` (`core/consolaApps.ts`): the patch against `HEAD` (staged and unstaged
 * together; the empty tree in a repository with no commit yet), its counts per file, and the
 * untracked files git does not ignore.
 *
 * Read-only, and nothing in the folder chooses a program git runs for it: no external diff
 * (`--no-ext-diff`), no text conversion (`--no-textconv`), no filesystem monitor
 * (`core.fsmonitor=false`), no optional locks (`GIT_OPTIONAL_LOCKS=0`: the index is not
 * refreshed), no prompt, and no filter: every `filter.<name>` the folder's git config defines (the
 * only place a clean, smudge or process command can come from; a `.gitattributes` only names one)
 * is emptied for the read (`-c filter.<name>.clean=` and the rest), so a changed file is diffed as
 * it is on disk (a changed Git LFS file as its content, not a pointer). No fetch of a partial clone's missing objects either: `GIT_NO_LAZY_FETCH=1`,
 * which git 2.44 and later honour; an older git (Apple's is 2.39) would fetch them, running the
 * folder's `core.sshCommand` or credential helper, so a partial clone is not read with one
 * (`lazyFetchRefusal`). Each command has `GIT_TIMEOUT_MS`; what git cannot answer is said in
 * words, never thrown.
 */
import { execFile } from 'node:child_process';
import * as Effect from 'effect/Effect';
import type { CheckoutChanges } from '../core/consolaApps.ts';

/** How long one git command may run. */
export const GIT_TIMEOUT_MS = 10_000;
/** The most one git command may print; past it the changes are too large to read here. */
const OUTPUT_MAX_BYTES = 32 * 1024 * 1024;

/** What every command is given: settings that keep the folder from choosing what runs. */
const GIT_PREFIX = [
  '-c',
  'core.fsmonitor=false',
  '-c',
  'core.quotePath=false',
  '-c',
  'color.ui=false',
] as const;

/** Variables that would aim git at another repository than the folder's, dropped. */
const DROPPED = ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_OBJECT_DIRECTORY'];

const gitEnvironment = (): NodeJS.ProcessEnv => {
  const environment: NodeJS.ProcessEnv = {
    ...process.env,
    GIT_NO_LAZY_FETCH: '1',
    GIT_TERMINAL_PROMPT: '0',
    GIT_OPTIONAL_LOCKS: '0',
  };
  for (const name of DROPPED) delete environment[name];
  return environment;
};

type GitAnswer =
  | { readonly ok: true; readonly stdout: string }
  | { readonly ok: false; readonly reason: string };

/**
 * One git command in `folder`: what it printed, or why it did not answer. `-c` settings (`config`)
 * go before the command's own; `quietExit` names an exit status that is an empty answer (`git
 * config --get-regexp`'s `1`: nothing matched).
 */
const git = (
  folder: string,
  args: readonly string[],
  options: { readonly config?: readonly string[]; readonly quietExit?: number } = {},
): Effect.Effect<GitAnswer> =>
  Effect.callback<GitAnswer>((resume) => {
    const child = execFile(
      'git',
      [...GIT_PREFIX, ...(options.config ?? []), ...args],
      {
        cwd: folder,
        env: gitEnvironment(),
        timeout: GIT_TIMEOUT_MS,
        maxBuffer: OUTPUT_MAX_BYTES,
        encoding: 'utf8',
        windowsHide: true,
      },
      (error, stdout, stderr) => {
        if (error === null) {
          resume(Effect.succeed({ ok: true, stdout }));
          return;
        }
        const code = (error as NodeJS.ErrnoException).code;
        // A command that exits with a status has it as a number, beside Node's own string codes.
        const status: unknown = code;
        if (options.quietExit !== undefined && status === options.quietExit && stdout === '') {
          resume(Effect.succeed({ ok: true, stdout: '' }));
          return;
        }
        const reason =
          code === 'ENOENT'
            ? 'git is not installed here'
            : code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER'
              ? 'the changes are too large to read here'
              : error.killed
                ? `git did not answer within ${GIT_TIMEOUT_MS / 1000} seconds`
                : (stderr.trim().split('\n')[0] ?? '').slice(0, 300) || 'git failed';
        resume(Effect.succeed({ ok: false, reason }));
      },
    );
    return Effect.sync(() => {
      child.kill();
    });
  });

/** The first git that honours `GIT_NO_LAZY_FETCH`. */
const LAZY_FETCH_OFF_SINCE = [2, 44] as const;

/** The config keys that say which filters exist and whether the checkout is a partial clone. */
const CONFIG_KEYS = String.raw`^(filter\..*|extensions\.partialclone|remote\..*\.promisor)$`;

/** What the folder's git config defines that the read must turn off or refuse. */
export type FolderConfig = {
  /** Every `filter.<name>` defined, by name. */
  readonly filters: readonly string[];
  /** Whether a promisor remote is configured: a missing object would be fetched from it. */
  readonly partialClone: boolean;
};

/** `git config --null --get-regexp` output read as `FolderConfig`. */
export const readFolderConfig = (output: string): FolderConfig => {
  const filters = new Set<string>();
  let partialClone = false;
  for (const entry of output.split('\0')) {
    if (entry === '') continue;
    const newline = entry.indexOf('\n');
    const key = newline === -1 ? entry : entry.slice(0, newline);
    const value = newline === -1 ? '' : entry.slice(newline + 1);
    if (key.startsWith('filter.')) {
      // The name is everything between `filter.` and the last dot: a name may hold dots.
      const name = key.slice('filter.'.length, key.lastIndexOf('.'));
      if (name !== '') filters.add(name);
    } else if (key === 'extensions.partialclone') {
      partialClone ||= value !== '';
    } else if (key.startsWith('remote.') && key.endsWith('.promisor')) {
      partialClone ||= ['true', 'yes', 'on', '1', ''].includes(value.toLowerCase());
    }
  }
  return { filters: [...filters], partialClone };
};

/** `-c` settings that empty every filter `config` defines, or why one cannot be emptied. */
export const filtersOff = (
  config: FolderConfig,
): { readonly ok: true; readonly args: readonly string[] } | { readonly ok: false } => {
  const args: string[] = [];
  for (const name of config.filters) {
    // `-c` splits at the first `=`; a name holding one, or a newline, cannot be named there.
    if (name.includes('=') || name.includes('\n')) return { ok: false };
    for (const setting of ['clean=', 'smudge=', 'process=', 'required=false']) {
      args.push('-c', `filter.${name}.${setting}`);
    }
  }
  return { ok: true, args };
};

/**
 * Why a checkout is not read with this git, or null: a partial clone with a git older than 2.44,
 * which ignores `GIT_NO_LAZY_FETCH` and would fetch what the clone lacks.
 */
export const lazyFetchRefusal = (versionLine: string, config: FolderConfig): string | null => {
  if (!config.partialClone) return null;
  const version = /^git version (\d+)\.(\d+)/.exec(versionLine.trim());
  const major = Number(version?.[1] ?? 0);
  const minor = Number(version?.[2] ?? 0);
  const [needMajor, needMinor] = LAZY_FETCH_OFF_SINCE;
  if (major > needMajor || (major === needMajor && minor >= needMinor)) return null;
  return `This checkout is a partial clone, and the git here (${versionLine.trim().slice(0, 80) || 'of unknown version'}) would fetch what it lacks to show the changes, running the commands the folder's git config names; git 2.44 or later reads it without fetching.`;
};

/**
 * The checkout's changes in `folder`, or why they cannot be read (not a repository, no git, a
 * timeout, a partial clone with an old git, a filter whose name `-c` cannot hold), in words for
 * the agent.
 */
export const readCheckoutChanges = (
  folder: string,
): Effect.Effect<
  | { readonly ok: true; readonly changes: CheckoutChanges }
  | { readonly ok: false; readonly reason: string }
> =>
  Effect.gen(function* () {
    const inside = yield* git(folder, ['rev-parse', '--is-inside-work-tree']);
    if (!inside.ok || inside.stdout.trim() !== 'true') {
      return {
        ok: false,
        reason: inside.ok
          ? `The session's folder (${folder}) is not inside a git checkout.`
          : `The session's folder (${folder}) is not a git checkout git can read: ${inside.reason}.`,
      } as const;
    }
    const [version, configured] = yield* Effect.all(
      [
        git(folder, ['version']),
        git(folder, ['config', '--null', '--get-regexp', CONFIG_KEYS], { quietExit: 1 }),
      ],
      { concurrency: 'unbounded' },
    );
    if (!version.ok || !configured.ok) {
      const reason = !version.ok ? version.reason : !configured.ok ? configured.reason : '';
      return { ok: false, reason: `git could not read the checkout's config: ${reason}.` } as const;
    }
    const config = readFolderConfig(configured.stdout);
    const refusal = lazyFetchRefusal(version.stdout, config);
    if (refusal !== null) return { ok: false, reason: refusal } as const;
    const off = filtersOff(config);
    if (!off.ok) {
      return {
        ok: false,
        reason:
          "The checkout's git config defines a filter whose name holds an `=` or a line break, which cannot be turned off for the read, so the changes are not read.",
      } as const;
    }
    const filters = { config: off.args };
    const head = yield* git(folder, ['rev-parse', '--verify', '--quiet', 'HEAD^{commit}']);
    let base: string;
    if (head.ok) {
      base = 'HEAD';
    } else {
      // No commit yet: the diff is against the empty tree, in the repository's own hash.
      const empty = yield* git(folder, ['hash-object', '-t', 'tree', '/dev/null']);
      if (!empty.ok) {
        return { ok: false, reason: `git could not read the checkout: ${empty.reason}.` } as const;
      }
      base = empty.stdout.trim();
    }
    const diffArgs = [
      'diff',
      base,
      '--no-ext-diff',
      '--no-textconv',
      '--find-renames',
      '--no-color',
    ];
    const [diff, numstat, untracked] = yield* Effect.all(
      [
        git(folder, diffArgs, filters),
        git(folder, [...diffArgs, '--numstat', '-z'], filters),
        git(folder, ['ls-files', '--others', '--exclude-standard', '-z'], filters),
      ],
      { concurrency: 'unbounded' },
    );
    if (!diff.ok || !numstat.ok || !untracked.ok) {
      const failed = [diff, numstat, untracked].find((answer) => !answer.ok);
      const reason = failed !== undefined && !failed.ok ? failed.reason : 'git failed';
      return { ok: false, reason: `git could not read the changes: ${reason}.` } as const;
    }
    return {
      ok: true,
      changes: {
        diff: diff.stdout,
        numstat: numstat.stdout,
        untracked: untracked.stdout,
        base: base === 'HEAD' ? 'HEAD' : 'no commit',
      },
    } as const;
  });
