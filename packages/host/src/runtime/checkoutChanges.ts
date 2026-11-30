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
 * refreshed), no fetch of a partial clone's missing objects (`GIT_NO_LAZY_FETCH=1`, git 2.44 and
 * later) and no prompt. A clean filter a `.gitattributes` names still runs on a changed file, as it
 * does for `git status`. Each command has `GIT_TIMEOUT_MS`; what git cannot answer is said in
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

/** One git command in `folder`: what it printed, or why it did not answer. */
const git = (folder: string, args: readonly string[]): Effect.Effect<GitAnswer> =>
  Effect.callback<GitAnswer>((resume) => {
    const child = execFile(
      'git',
      [...GIT_PREFIX, ...args],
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

/**
 * The checkout's changes in `folder`, or why they cannot be read (not a repository, no git, a
 * timeout), in words for the agent.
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
        git(folder, diffArgs),
        git(folder, [...diffArgs, '--numstat', '-z']),
        git(folder, ['ls-files', '--others', '--exclude-standard', '-z']),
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
