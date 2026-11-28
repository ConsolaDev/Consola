// Checks that the packages made for tests stay in tests: no workspace package
// (the root, Consola's own and the copied t3code packages) lists one in a field
// whose packages install with it or ship beside it. Only `devDependencies` may
// name one, so nothing that ships can reach it: pnpm links a package only for
// the packages that list it.
//
// Where in a package a test-only package may be imported (its tests, and a
// ring that only tests reach) is each package's own boundary test's to say
// (`packages/host/src/boundary.test.ts`).

import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join, relative } from 'node:path';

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

/**
 * Every place a manifest lists a test-only package outside `devDependencies`,
 * as `{ path, field, name }`, sorted by path, then field, then name.
 *
 * @param {Array<{ path: string, manifest: Record<string, unknown> }>} manifests
 */
export function misplaced(manifests) {
  const found = [];
  for (const { path, manifest } of manifests) {
    for (const field of SHIPPED_FIELDS) {
      const value = manifest[field];
      // `bundleDependencies` is a list of names, or `true` for every dependency
      // (which `dependencies` already answers for).
      const names = Array.isArray(value)
        ? value
        : value && typeof value === 'object'
          ? Object.keys(value)
          : [];
      for (const name of names) {
        if (Object.hasOwn(TEST_ONLY, name)) found.push({ path, field, name });
      }
    }
  }
  return found.sort(
    (a, b) =>
      a.path.localeCompare(b.path) ||
      a.field.localeCompare(b.field) ||
      a.name.localeCompare(b.name),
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
  const found = misplaced(manifests);
  if (found.length === 0) {
    console.log(
      `None of the ${manifests.length} workspace packages lists a test-only package (${Object.keys(TEST_ONLY).join(', ')}) outside devDependencies.`,
    );
    return;
  }
  for (const { path, field, name } of found) {
    console.log(
      `::error file=${path},title=Test-only package outside devDependencies::${path} lists ${name} in ${field}. It is for tests only: move it to devDependencies.`,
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
