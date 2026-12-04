// The first half of Vercel's install (`installCommand` in vercel.json): removes the workspace
// folders Vercel's checkout leaves with no package.json, so pnpm can install from the lockfile.
//
// Vercel clones the whole repository, then deletes the files `.vercelignore` leaves out, but keeps
// their folders, empty, and restores a cached node_modules into some of them. pnpm 12 reads a
// workspace folder with no package.json as a package whose manifest changed, and refuses a frozen
// install (ERR_PNPM_OUTDATED_LOCKFILE), while a folder that is not there at all is no package. So
// this removes every child folder of the workspace's folders (pnpm-workspace.yaml's `packages:`)
// that holds no package.json. Such a folder must hold nothing but folders and node_modules, as
// Vercel's checkout leaves it: one with a file of its own is someone's work, so this throws and
// removes nothing.
//
// CI's Website job runs it the same way, in a copy of the upload that keeps those folders
// (`tools/vercel-upload.mjs`).
import { existsSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';

/**
 * The folders whose children are the workspace's packages: each `<dir>/*` entry of
 * pnpm-workspace.yaml's `packages:` list. Any other kind of entry throws, so a new glob fails here
 * rather than leave its folders unpruned.
 *
 * @param {string} yaml
 * @returns {string[]}
 */
export function workspaceDirsOf(yaml) {
  const lines = yaml.split('\n');
  const start = lines.findIndex((line) => /^packages:\s*(#.*)?$/.test(line));
  const dirs = [];
  for (const line of start === -1 ? [] : lines.slice(start + 1)) {
    if (/^\s*(#.*)?$/.test(line)) continue;
    // The next top-level key ends the list.
    if (!/^[\s-]/.test(line)) break;
    const dir = /^\s*-\s+(['"]?)((?:[\w@-][\w@.-]*\/)*[\w@-][\w@.-]*)\/\*\1\s*(#.*)?$/.exec(
      line,
    )?.[2];
    if (!dir) {
      throw new Error(
        `pnpm-workspace.yaml's \`packages:\` has an entry this cannot read: \`${line.trim()}\``,
      );
    }
    dirs.push(dir);
  }
  if (dirs.length === 0) {
    throw new Error('pnpm-workspace.yaml has no `packages:` list of `<dir>/*` entries.');
  }
  return dirs;
}

/**
 * @typedef {{ path: string, folder: boolean, manifest: boolean, file: string | null }} Child
 *   A child of a workspace folder, by its path from the root: whether it is a folder, whether it
 *   holds a package.json and, when it is a folder that does not, the first file it holds outside a
 *   node_modules.
 */

/**
 * The first file under `folder`, outside any node_modules, or null when it holds none. A link
 * counts as a file and is not followed.
 *
 * @param {string} root
 * @param {string} folder from the root
 * @returns {string | null}
 */
function firstFileIn(root, folder) {
  for (const entry of readdirSync(join(root, folder), { withFileTypes: true })) {
    const path = `${folder}/${entry.name}`;
    if (!entry.isDirectory()) return path;
    if (entry.name === 'node_modules') continue;
    const file = firstFileIn(root, path);
    if (file) return file;
  }
  return null;
}

/**
 * The children of each of `dirs` under `root`, sorted by path. It reads and changes nothing. A
 * folder of `dirs` that is not there has no children.
 *
 * @param {string} root
 * @param {string[]} dirs
 * @returns {Child[]}
 */
export function childrenOf(root, dirs) {
  return dirs
    .filter((dir) => existsSync(join(root, dir)))
    .flatMap((dir) =>
      readdirSync(join(root, dir), { withFileTypes: true }).map((entry) => {
        const path = `${dir}/${entry.name}`;
        const folder = entry.isDirectory();
        const manifest = folder && existsSync(join(root, path, 'package.json'));
        return {
          path,
          folder,
          manifest,
          file: folder && !manifest ? firstFileIn(root, path) : null,
        };
      }),
    )
    .sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
}

/**
 * The children to remove: each folder that holds no package.json. A file is left alone, and so is
 * a folder with a package.json. A folder with no package.json that holds a file outside
 * node_modules throws, so nothing is removed.
 *
 * @param {Child[]} children
 * @returns {string[]}
 */
export function foldersToRemove(children) {
  const chosen = children.filter((child) => child.folder && !child.manifest);
  const held = chosen.filter((child) => child.file !== null);
  if (held.length > 0) {
    throw new Error(
      `These workspace folders have no package.json but hold files of their own, so this removes nothing: ${held.map((child) => child.file).join(', ')}`,
    );
  }
  return chosen.map((child) => child.path).sort();
}

const invokedDirectly = process.argv[1] === import.meta.filename;
if (invokedDirectly) {
  const root = dirname(import.meta.dirname);
  const dirs = workspaceDirsOf(readFileSync(join(root, 'pnpm-workspace.yaml'), 'utf8'));
  const folders = foldersToRemove(childrenOf(root, dirs));
  for (const folder of folders) rmSync(join(root, folder), { recursive: true, force: true });
  console.log(
    folders.length === 0
      ? 'Removed no workspace folder: each one holds a package.json.'
      : `Removed ${folders.length} workspace folders with no package.json, which pnpm would refuse to install: ${folders.join(', ')}.`,
  );
}
