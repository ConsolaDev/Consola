// Where the closed-source agent SDKs may go (root `AGENTS.md`, "Licensing"), and every check that
// keeps them there, in one list. The Claude Agent SDK and the Cursor SDK are ordinary npm
// dependencies of their harness packages (`SDK_HARNESSES`), which only those harnesses' Node
// sides import. A new closed-source SDK joins `SDK_HARNESSES` here, `CLOSED_SOURCE_SDKS` in
// `.github/scripts/check-licenses.mjs` and `LICENSE-EXCEPTION`'s list in the same commit, which
// `.github/scripts/check-closed-source-sdks.test.mjs` holds together.
//
// Where each may go, and what checks it:
//
// - Browser bundles: never. `browserBundleGuard` (below) runs in every one Consola builds:
//   cloud-web's (`apps/cloud-web/vite.config.ts`), the desktop renderer's, its lazy chunks
//   included (`apps/desktop/vite.config.ts`), the website's, whose demo is that renderer
//   (`apps/website/vite.config.mjs`), and `@consola/conversation-ui`'s as an embedder builds it
//   (`packages/conversation-ui/build/browserGuard.ts`, which adds its own refusals). The build
//   fails, naming the importing file, on an import of an SDK, a harness's Node side or the
//   programs that run the harnesses, on a module it loads from one however it was named, and on
//   an SDK's name in what it writes. Then CI runs this file on what each build wrote
//   (`check:browser-bundle`), a second check that does not depend on the build's config.
//   `tools/closed-source-sdks.test.mjs` builds fixtures through each app's own config.
// - Package manifests: an SDK is a `dependencies` entry of its own harness and of no other
//   package, in no field, so nothing bundles or inlines a copy of it by its manifest
//   (`.github/scripts/check-closed-source-sdks.mjs`, CI's lint job). Every workspace package is
//   private today; a published one would declare the SDK the same way.
// - Source: only the SDK's own harness imports it. Every other harness's boundary test refuses
//   both SDKs (`packages/harness-*/src/boundary.test.ts`), and so do the orchestration's, along
//   every chain (`packages/orchestration/src/boundary.test.ts`), the runner's, with the modules
//   it loads (`packages/runner/src/boundary.test.ts`), and cloud-api's
//   (`apps/cloud-api/src/boundary.test.ts`): the runner and cloud-api never load agent code.
// - The desktop installer: the Claude Agent SDK's JavaScript, beside the machine host's bundle
//   (`Contents/Resources/machine-host/node_modules`), never its own Claude Code executables
//   (`@anthropic-ai/claude-agent-sdk-<platform>`) and never anywhere else in the app.
//   electron-builder's `afterPack` fails the build otherwise
//   (`apps/desktop/scripts/machine-host-pack.mjs`, `packedAppProblems`).
// - Desktop main: only through that stage, which it starts as a process. Main, the preload and
//   their shared code import no SDK, harness, orchestration or host, and the desktop's
//   `dependencies` name none (`apps/desktop/src/main/agentCode.boundary.test.ts`).
// - The machine host's bundle keeps the Claude Agent SDK external, loaded from the stage beside
//   it (`packages/host/scripts/bundle-machine.ts`, `MACHINE_RUN_TIME_PACKAGES`), and refuses
//   Cursor's harness and SDK.
// - The session host's bundle may hold the Claude Agent SDK's JavaScript: it lives only in
//   Consola's own `consola-session` template (`packages/host/src/session/bundle.test.ts` asserts
//   it is there, and that the SDK's executables and Cursor are not).
//
// This file has no dependency, so the website's deploy can carry it (`.vercelignore`), and a
// change to it checks every build that reads it (`.github/scripts/ci-scope.mjs`).
//
//   node tools/closed-source-sdks.mjs <folder>...
//
// reads every file under each folder, a build's output, and fails naming each one that names an
// SDK, and on a folder that is missing or empty, so a build that wrote nothing is not a pass.

import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';

/** Each closed-source agent SDK, by its npm name, and the harness package that drives it. */
export const SDK_HARNESSES = Object.freeze({
  '@anthropic-ai/claude-agent-sdk': '@consola/harness-claude',
  '@cursor/sdk': '@consola/harness-cursor',
});

const SDK_NAMES = Object.keys(SDK_HARNESSES);
const escaped = (text) => text.replaceAll(/[.*+?^${}()|[\]\\/]/g, String.raw`\$&`);
const SDK_ALTERNATIVES = SDK_NAMES.map(escaped).join('|');

/** An SDK's package, or one of its platform packages (`@cursor/sdk-darwin-arm64`). */
const SDK_PACKAGE = new RegExp(`^(${SDK_ALTERNATIVES})(?:-[^/]+)?$`);

/**
 * The closed-source SDK a package name is, or is a platform package of, or null.
 *
 * @param {string} name
 * @returns {string | null}
 */
export function sdkOfPackage(name) {
  return SDK_PACKAGE.exec(name)?.[1] ?? null;
}

/**
 * The package a bare import specifier names (`@scope/name/sub` → `@scope/name`), or null for a
 * relative, absolute or virtual one, which names a file.
 *
 * @param {string} specifier
 * @returns {string | null}
 */
export function packageOf(specifier) {
  if (/^(\0|\.|\/|[a-zA-Z]:[\\/])/.test(specifier) || specifier === '') return null;
  const parts = specifier.split('/');
  return specifier.startsWith('@') ? parts.slice(0, 2).join('/') : (parts[0] ?? null);
}

/**
 * The closed-source SDK an import specifier reaches, subpaths and platform packages included
 * (`@anthropic-ai/claude-agent-sdk/browser`), or null.
 *
 * @param {string} specifier
 * @returns {string | null}
 */
export function sdkOfSpecifier(specifier) {
  const name = packageOf(specifier);
  return name === null ? null : sdkOfPackage(name);
}

/** A harness package by name, `@consola/harness-<name>`, and the entry point after it. */
const HARNESS = /^@consola\/(harness-[a-z0-9-]+)(?:\/(.*))?$/;
/** harness-core's contract side: its root, `client` and `modelShortName`, and `shared/…`. */
const HARNESS_CORE_CONTRACT = new Set(['', 'client', 'modelShortName']);
/**
 * The entry points of a harness package (any but harness-core and the test kit) a browser may
 * import: its label, icon and settings form, which the harness's boundary test holds to no I/O.
 */
export const HARNESS_CLIENT_ENTRIES = Object.freeze(['client', 'settings']);
/** The programs that run the harnesses, Node code throughout, which reach every SDK they load. */
const HARNESS_PROGRAMS = /^@consola\/(orchestration|host)(\/|$)/;

/**
 * Why a browser bundle may not import `source`, or null when it may: a closed-source SDK (any
 * subpath, its platform packages too), the test kit (`@consola/harness-testing`), a harness's Node
 * side (harness-core's entries but its contract side, any other harness's entries but
 * `HARNESS_CLIENT_ENTRIES`), or a program that runs the harnesses.
 *
 * @param {string} source
 * @returns {string | null}
 */
export function browserImportRefusal(source) {
  const sdk = sdkOfSpecifier(source);
  if (sdk !== null) return `a closed-source agent SDK (${sdk})`;
  if (HARNESS_PROGRAMS.test(source)) return 'a program that runs the harnesses';
  const harness = HARNESS.exec(source);
  if (harness === null) return null;
  const [, name = '', entry = ''] = harness;
  if (name === 'harness-testing') return 'test code';
  if (name === 'harness-core') {
    return HARNESS_CORE_CONTRACT.has(entry) || (entry.startsWith('shared/') && entry !== 'shared/')
      ? null
      : "harness-core's Node side";
  }
  return HARNESS_CLIENT_ENTRIES.includes(entry) ? null : "a harness's Node side";
}

/** A file of an SDK's folder, or a platform package's, in any `node_modules`, on any platform. */
const SEPARATOR = String.raw`[\\/]`;
const NAME_PART = String.raw`[^\\/]+`;
const SDK_FOLDER = new RegExp(
  `${SEPARATOR}node_modules${SEPARATOR}(?:${SDK_NAMES.map((name) => name.split('/').map(escaped).join(SEPARATOR)).join('|')})(?:-${NAME_PART})?${SEPARATOR}`,
);

/** The files a browser bundle may not hold, however a build reached them, and why. */
const REFUSED_FILES = [
  [SDK_FOLDER, 'a closed-source agent SDK'],
  [/[\\/]packages[\\/]harness-testing[\\/]/, 'test code'],
  [
    /[\\/]packages[\\/]harness-[a-z0-9-]+[\\/]src[\\/](server|testing)([\\/]|\.[cm]?[jt]sx?$)/,
    "a harness's Node side",
  ],
  [/[\\/]packages[\\/](orchestration|host)[\\/]/, 'a program that runs the harnesses'],
];

/**
 * Why a browser bundle may not hold the module at `id` (a resolved path, maybe with a query),
 * whoever imported it and however, or null: a file of an SDK's folder in a `node_modules`, any
 * file of the test kit, a file of a harness's `server` or `testing` side, or of the orchestration
 * or the host.
 *
 * @param {string} id
 * @returns {string | null}
 */
export function browserFileRefusal(id) {
  const path = id.split('?')[0] ?? id;
  return REFUSED_FILES.find(([pattern]) => pattern.test(path))?.[1] ?? null;
}

/** An SDK's name, as a bundle that holds or imports one carries it. */
const SDK_NAME = new RegExp(SDK_ALTERNATIVES, 'g');

/**
 * The closed-source SDKs a built file's text names, each once, in the order `SDK_HARNESSES` lists
 * them.
 *
 * @param {string} text
 * @returns {string[]}
 */
export function sdkNamesIn(text) {
  const found = new Set(text.match(SDK_NAME) ?? []);
  return SDK_NAMES.filter((name) => found.has(name));
}

const LICENSING = 'which no browser bundle may hold (root AGENTS.md, "Licensing")';

/**
 * The guard every browser build runs, as a Vite (Rollup or Rolldown) plugin. It must come first
 * among the resolvers, ahead of Vite's own, which answers an installed package first: so it is
 * `enforce: 'pre'`, a top-level plugin, and in `worker.plugins` for a build's workers.
 *
 * @returns {import('./closed-source-sdks.d.mts').BrowserBundleGuard}
 */
export function browserBundleGuard() {
  return {
    name: 'consola:browser-bundle-guard',
    enforce: 'pre',
    resolveId(source, importer) {
      const why = browserImportRefusal(source);
      if (why !== null) {
        this.error(`${importer ?? 'An entry'} imports ${source}, ${why}, ${LICENSING}.`);
      }
      return null;
    },
    load(id) {
      const why = browserFileRefusal(id);
      if (why !== null) this.error(`The bundle reached ${id}, ${why}, ${LICENSING}.`);
      return null;
    },
    generateBundle(_options, bundle) {
      for (const [fileName, output] of Object.entries(bundle)) {
        const text =
          output.type === 'chunk'
            ? output.code
            : typeof output.source === 'string'
              ? output.source
              : Buffer.from(output.source).toString('latin1');
        const names = sdkNamesIn(text);
        if (names.length > 0) this.error(`${fileName} names ${names.join(' and ')}, ${LICENSING}.`);
      }
    },
  };
}

/**
 * Every file under `folder`, recursively, as paths relative to it.
 *
 * @param {string} folder
 * @returns {string[]}
 */
function filesUnder(folder) {
  return readdirSync(folder, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => relative(folder, join(entry.parentPath, entry.name)))
    .sort();
}

/**
 * What is wrong with the built output in each of `folders`, in words: a folder that is missing or
 * holds no file, and each file that names a closed-source SDK. Empty when nothing is.
 *
 * @param {string[]} folders
 * @returns {string[]}
 */
export function builtOutputProblems(folders) {
  const problems = [];
  for (const folder of folders) {
    let files;
    try {
      files = statSync(folder).isDirectory() ? filesUnder(folder) : [];
    } catch {
      files = [];
    }
    if (files.length === 0) {
      problems.push(`${folder} holds no built output to check: build it first.`);
      continue;
    }
    for (const file of files) {
      const names = sdkNamesIn(readFileSync(join(folder, file), 'latin1'));
      if (names.length > 0) {
        problems.push(`${join(folder, file)} names ${names.join(' and ')}, ${LICENSING}.`);
      }
    }
  }
  return problems;
}

function main() {
  const folders = process.argv.slice(2);
  if (folders.length === 0) {
    console.error('Usage: node tools/closed-source-sdks.mjs <built output folder>...');
    process.exitCode = 2;
    return;
  }
  const problems = builtOutputProblems(folders);
  if (problems.length === 0) {
    console.log(`No closed-source agent SDK (${SDK_NAMES.join(', ')}) in ${folders.join(', ')}.`);
    return;
  }
  for (const problem of problems) console.error(problem);
  process.exitCode = 1;
}

if (import.meta.main) main();
