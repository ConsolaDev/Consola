// Checks that each closed-source agent SDK is an ordinary dependency of its own harness and of
// nothing else (root `AGENTS.md`, "Licensing"; `tools/closed-source-sdks.mjs` lists every place an
// SDK may go and what checks it). In every workspace package's `package.json` (the root, Consola's
// own and the copied t3code packages):
//
// - the harness that drives an SDK (`SDK_HARNESSES`) lists it in `dependencies`, so whatever
//   installs the harness installs the SDK from npm, at the version the lockfile resolves;
// - no other package names an SDK, or one of its platform packages, in any field, by its name or
//   under an alias (`"x": "npm:@cursor/sdk@*"`): the others reach it only through the harness, as
//   the boundary tests hold their sources to;
// - no package bundles one (`bundleDependencies`), which would put a copy inside the package npm
//   publishes. Every workspace package is private today; a published one is held the same way.
//
// It also holds the SDKs' three lists together: `SDK_HARNESSES`, `CLOSED_SOURCE_SDKS`
// (`check-licenses.mjs`, which names their platform packages too) and `LICENSE-EXCEPTION`'s list
// of libraries (`listsOfSdks`, in this file's test).

import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { SDK_HARNESSES, sdkOfPackage } from '../../tools/closed-source-sdks.mjs';

/** Every field of a `package.json` that names packages to install or ship with it. */
export const DEPENDENCY_FIELDS = [
  'dependencies',
  'devDependencies',
  'peerDependencies',
  'optionalDependencies',
  'bundleDependencies',
  'bundledDependencies',
];

/**
 * The SDK a dependency names, by its key or by an alias in its specifier (`npm:<name>@<range>`),
 * or null.
 *
 * @param {string} key
 * @param {unknown} specifier
 * @returns {string | null}
 */
export function sdkNamed(key, specifier) {
  const byKey = sdkOfPackage(key);
  if (byKey !== null) return byKey;
  if (typeof specifier !== 'string') return null;
  const alias = /^npm:((?:@[^/@\s]+\/)?[^@\s]+)/.exec(specifier.trim());
  return alias === null ? null : sdkOfPackage(alias[1]);
}

/**
 * Every place a manifest names a closed-source SDK where it may not, and every harness that does
 * not declare its SDK, in words, sorted.
 *
 * @param {Array<{ path: string, manifest: Record<string, unknown> }>} manifests
 *   each `path` the manifest's, relative to the repository
 * @returns {string[]}
 */
export function sdkListingProblems(manifests) {
  const problems = [];
  for (const { path, manifest } of manifests) {
    const name = typeof manifest.name === 'string' ? manifest.name : path;
    for (const field of DEPENDENCY_FIELDS) {
      const value = manifest[field];
      // `bundleDependencies` is a list of names, or `true` for every dependency.
      const entries = Array.isArray(value)
        ? value.map((key) => [key, undefined])
        : value && typeof value === 'object'
          ? Object.entries(value)
          : value === true
            ? Object.keys(manifest.dependencies ?? {}).map((key) => [key, undefined])
            : [];
      for (const [key, specifier] of entries) {
        const sdk = sdkNamed(key, specifier);
        if (sdk === null) continue;
        const own = SDK_HARNESSES[sdk] === name;
        if (own && field === 'dependencies' && key === sdk) continue;
        const as = key === sdk ? '' : ` (as ${key})`;
        problems.push(
          own
            ? `${path} lists ${sdk}${as} in ${field}. ${name} drives it: list it under its own name in dependencies alone, so nothing bundles a copy of it.`
            : `${path} lists ${sdk}${as} in ${field}. Only ${SDK_HARNESSES[sdk]} depends on it: reach it through that harness.`,
        );
      }
    }
  }
  for (const [sdk, harness] of Object.entries(SDK_HARNESSES)) {
    const found = manifests.find(({ manifest }) => manifest.name === harness);
    if (found === undefined) {
      problems.push(
        `${harness}, which drives ${sdk}, is not in the workspace: update SDK_HARNESSES in tools/closed-source-sdks.mjs.`,
      );
    } else if (typeof found.manifest.dependencies?.[sdk] !== 'string') {
      problems.push(
        `${found.path} does not list ${sdk} in dependencies, though ${harness} drives it: declare it, so it installs with the harness.`,
      );
    }
  }
  return problems.sort();
}

/**
 * The npm names the `LICENSE-EXCEPTION`'s list of libraries gives, without the
 * `-<platform>` packages each one installs.
 *
 * @param {string} text
 * @returns {string[]}
 */
export function namesInLicenseException(text) {
  const list = text.slice(text.indexOf('The libraries:'), text.indexOf('This permission does not'));
  return [...new Set(list.match(/@[a-z0-9-]+\/[a-z0-9-]*[a-z0-9]/g) ?? [])].sort();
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
  const problems = sdkListingProblems(manifests);
  if (problems.length === 0) {
    console.log(
      `Of the ${manifests.length} workspace packages, only each SDK's own harness depends on it (${Object.entries(
        SDK_HARNESSES,
      )
        .map(([sdk, harness]) => `${sdk} by ${harness}`)
        .join(', ')}).`,
    );
    return;
  }
  for (const problem of problems) {
    console.log(`::error title=Closed-source SDK out of place::${problem}`);
  }
  console.log(
    [
      '',
      `${problems.length} listing(s) of a closed-source agent SDK out of place.`,
      'Each is an ordinary dependency of its own harness and of no other package',
      '(tools/closed-source-sdks.mjs).',
    ].join('\n'),
  );
  process.exitCode = 1;
}

if (import.meta.main) main();
