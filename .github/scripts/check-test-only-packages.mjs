// Checks that the packages made for tests stay in tests: no workspace package
// (the root, Consola's own and the copied t3code packages) lists one in a field
// whose packages install with it or ship beside it. Only `devDependencies` may
// name one, so nothing that ships can reach it: pnpm links a package only for
// the packages that list it. A listing counts however it points at the
// package: by its name, under an alias (`"kit": "npm:<name>@*"`,
// `workspace:<name>@*`), or by a path to its folder (`link:`, `file:`,
// `portal:`, a `workspace:` path, a bare relative or absolute path).
//
// Where in a package a test-only package may be imported (its tests, and a
// ring that only tests reach) is each package's own boundary test's to say
// (`packages/host/src/boundary.test.ts`).

import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join, posix, relative } from 'node:path';

/** The packages made for tests alone, keyed by name, with what each holds. */
export const TEST_ONLY = {
  '@consola/harness-testing':
    "What harness tests run against: replays of recorded transcripts, fake CLIs and a provider host for tests, forked out of t3's provider-testing (`packages/harness-testing/AGENTS.md`).",
};

/**
 * The fields of a `package.json` whose packages install with the package that
 * lists them, or ship inside it. Everything but `devDependencies`.
 */
export const SHIPPED_FIELDS = [
  'dependencies',
  'optionalDependencies',
  'peerDependencies',
  'bundleDependencies',
  'bundledDependencies',
];

/** The protocols pnpm reads a path after: always for these three, for `workspace:` when it is one. */
const PATH_PROTOCOLS = new Set(['link', 'file', 'portal']);

/**
 * The test-only package a dependency's specifier points at, or null: by its
 * name under an alias (`npm:<name>@<range>`, `workspace:<name>@<range>`), or by
 * a path to its folder, relative to the folder of the manifest that lists it or
 * absolute.
 *
 * @param {unknown} specifier the dependency's value
 * @param {string} manifestFolder the listing manifest's folder, absolute
 * @param {Record<string, string>} folders each test-only package's folder, absolute
 * @returns {string | null}
 */
export function pointsAt(specifier, manifestFolder, folders) {
  if (typeof specifier !== 'string') return null;
  const value = specifier.trim();
  const match = /^([a-z]+):(.*)$/s.exec(value);
  const protocol = match ? match[1] : null;
  const rest = match ? match[2] : value;
  for (const name of Object.keys(TEST_ONLY)) {
    if (rest === name || rest.startsWith(`${name}@`)) return name;
  }
  const isPath =
    rest !== '' &&
    (PATH_PROTOCOLS.has(protocol ?? '') ||
      ((protocol === null || protocol === 'workspace') && /^\.{1,2}(\/|$)|^\//.test(rest)));
  if (!isPath) return null;
  const target = posix.resolve(manifestFolder, rest);
  for (const [name, folder] of Object.entries(folders)) {
    if (target === posix.resolve(folder)) return name;
  }
  return null;
}

/**
 * Every place a manifest lists a test-only package outside `devDependencies`,
 * as `{ path, field, key, name }` (`key` the dependency's own name, `name` the
 * test-only package it points at), sorted by path, then field, then key.
 *
 * @param {Array<{ path: string, manifest: Record<string, unknown> }>} manifests
 *   each `path` the manifest's, relative to `root`
 * @param {{ root: string, folders: Record<string, string> }} where
 *   `root` the repository's folder, absolute; `folders` each test-only
 *   package's folder, relative to it
 */
export function misplaced(manifests, { root, folders }) {
  const absoluteFolders = Object.fromEntries(
    Object.entries(folders).map(([name, folder]) => [name, posix.resolve(root, folder)]),
  );
  const found = [];
  for (const { path, manifest } of manifests) {
    const manifestFolder = posix.resolve(root, posix.dirname(path));
    for (const field of SHIPPED_FIELDS) {
      const value = manifest[field];
      // `bundleDependencies` is a list of names, or `true` for every dependency
      // (which `dependencies` already answers for).
      const entries = Array.isArray(value)
        ? value.map((key) => [key, undefined])
        : value && typeof value === 'object'
          ? Object.entries(value)
          : [];
      for (const [key, specifier] of entries) {
        const name = Object.hasOwn(TEST_ONLY, key)
          ? key
          : pointsAt(specifier, manifestFolder, absoluteFolders);
        if (name !== null) found.push({ path, field, key, name });
      }
    }
  }
  return found.sort(
    (a, b) =>
      a.path.localeCompare(b.path) || a.field.localeCompare(b.field) || a.key.localeCompare(b.key),
  );
}

function main() {
  const root = process.cwd();
  const workspace = JSON.parse(
    execFileSync('pnpm', ['ls', '--recursive', '--depth', '-1', '--json'], {
      encoding: 'utf8',
      maxBuffer: 64 * 1024 * 1024,
      stdio: ['ignore', 'pipe', 'inherit'],
    }),
  );
  const manifests = workspace.map((pkg) => {
    const file = join(pkg.path, 'package.json');
    return {
      path: relative(root, file) || 'package.json',
      manifest: JSON.parse(readFileSync(file, 'utf8')),
    };
  });
  const folders = Object.fromEntries(
    workspace
      .filter((pkg) => Object.hasOwn(TEST_ONLY, pkg.name))
      .map((pkg) => [pkg.name, relative(root, pkg.path)]),
  );
  const missing = Object.keys(TEST_ONLY).filter((name) => !Object.hasOwn(folders, name));
  if (missing.length > 0) {
    // A renamed or removed package would otherwise leave this check guarding nothing.
    for (const name of missing) {
      console.log(
        `::error title=Test-only package not in the workspace::${name} is in TEST_ONLY but no workspace package has that name. Update TEST_ONLY in .github/scripts/check-test-only-packages.mjs.`,
      );
    }
    process.exitCode = 1;
    return;
  }
  const found = misplaced(manifests, { root, folders });
  if (found.length === 0) {
    console.log(
      `None of the ${manifests.length} workspace packages lists a test-only package (${Object.keys(TEST_ONLY).join(', ')}) outside devDependencies.`,
    );
    return;
  }
  for (const { path, field, key, name } of found) {
    const as = key === name ? '' : ` (as ${key})`;
    console.log(
      `::error file=${path},title=Test-only package outside devDependencies::${path} lists ${name}${as} in ${field}. It is for tests only: move it to devDependencies.`,
    );
  }
  console.log(
    [
      '',
      `${found.length} listing(s) of a test-only package outside devDependencies.`,
      'A package made for tests (TEST_ONLY in .github/scripts/check-test-only-packages.mjs)',
      'never installs with what ships: list it in devDependencies alone.',
    ].join('\n'),
  );
  process.exitCode = 1;
}

if (import.meta.main) main();
