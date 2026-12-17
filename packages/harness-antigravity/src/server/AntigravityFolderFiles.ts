/**
 * What Antigravity (`agy acp`) loads from a workspace folder and its ancestors up to the
 * repository root: lifecycle hooks, plugins (with their hooks and MCP servers), rules, and skills.
 * `agy acp` loads these without a folder-trust prompt and offers no flag to suppress workspace
 * hooks or plugins, so a host enforcing folder trust lists what is present for the person's
 * question before opening a session there.
 */
import * as HostProcess from '@consola/harness-core/server/HostProcess';
import * as Effect from 'effect/Effect';
import * as FileSystem from 'effect/FileSystem';
import * as Path from 'effect/Path';

const CUSTOMIZATION_DIRS = ['.agents', '.agent', '_agents', '_agent'] as const;

const CUSTOMIZATION_ENTRIES = [
  'hooks.json',
  'plugins',
  'plugins.json',
  'rules',
  'rules.json',
  'skills',
  'skills.json',
] as const;

/** What Antigravity loads from a workspace folder itself, relative to it. */
export const ANTIGRAVITY_FOLDER_FILES: readonly string[] = [
  ...CUSTOMIZATION_DIRS.flatMap((dir) => CUSTOMIZATION_ENTRIES.map((entry) => `${dir}/${entry}`)),
  '.gemini/skills',
  'AGENTS.md',
  'GEMINI.md',
];

/** What Antigravity loads from ancestor folders up to the repository root. */
const ANTIGRAVITY_ANCESTOR_FILES: readonly string[] = [
  ...CUSTOMIZATION_DIRS.flatMap((dir) => CUSTOMIZATION_ENTRIES.map((entry) => `${dir}/${entry}`)),
  'AGENTS.md',
  'GEMINI.md',
];

/**
 * What Antigravity would load from `cwd` (and ancestor directories up to the first directory
 * holding `.git`, stopping before `/` and excluding the user's own `~/.gemini`), each relative to
 * `cwd`. Only entries that exist on disk are listed.
 */
export const readAntigravityFolderFiles = Effect.fn('readAntigravityFolderFiles')(function* (
  cwd: string,
) {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const held: string[] = [];
  const hold = (file: string) =>
    fileSystem.exists(file).pipe(
      Effect.orElseSucceed(() => false),
      Effect.flatMap((exists) =>
        Effect.sync(() => {
          const relative = path.relative(cwd, file);
          if (exists && !held.includes(relative)) held.push(relative);
        }),
      ),
    );
  const home = yield* HostProcess.HomeDirectory;
  for (const file of ANTIGRAVITY_FOLDER_FILES) {
    if (cwd === home && file.startsWith('.gemini/')) continue;
    yield* hold(path.join(cwd, file));
  }
  let folder = cwd;
  while (true) {
    const isRoot = yield* fileSystem
      .exists(path.join(folder, '.git'))
      .pipe(Effect.orElseSucceed(() => false));
    if (isRoot) break;
    const parent = path.dirname(folder);
    if (parent === folder || path.dirname(parent) === parent) break;
    folder = parent;
    if (folder === home) break;
    for (const file of ANTIGRAVITY_ANCESTOR_FILES) {
      yield* hold(path.join(folder, file));
    }
  }
  return held;
});
