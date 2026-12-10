// @effect-diagnostics nodeBuiltinImport:off - A build script: it reads the source tree and writes the bundle.
/**
 * Builds the session host as the `consola-session` sandbox template runs it (`sandbox-template/`),
 * for Node 26, from the repository root:
 *
 *   pnpm --filter @consola/host bundle
 *
 * It writes the session host's bundle, `dist/session/`, the folder whose two files the template
 * copies into `/opt/consola`:
 *
 * - `consola-host.mjs`: the session host, one ESM file from its own entry (`src/session/main.ts`),
 *   which listens for SIGTERM and SIGINT before it loads the program (`AGENTS.md`, "Signals").
 * - `claude-history-worker.mjs`: Claude's history worker (`@consola/harness-claude`'s
 *   `src/server/claude-history-worker.ts`), which Claude's adapter runs as a process of its own,
 *   from beside the file it runs in (`./claude-history-worker.mjs`), to read a Claude conversation
 *   it resumes.
 * - `consola-host.meta.json`: esbuild's metafile, what went into each (`bundle.test.ts` reads it).
 *
 * Of the host's own code it holds the shared core (`src/core/`, `src/runtime/`, `src/adapters/`)
 * and the session program (`src/session/`), and nothing else: no machine program (`src/machine/`,
 * which has an entry and a bundle of its own), no test kit (`src/testing/`) and no test. The build
 * fails on any other file of the host's `src/` in what it built, naming it (`SESSION_HOST_CODE`).
 * It writes nothing until every check has passed, and a refused build leaves no `dist/session/`.
 *
 * Each holds everything it runs but Node's own modules, so the two run from a folder of their own
 * (`/opt/consola` in the template), with these exceptions:
 *
 * - `@ff-labs/fff-node` (t3's workspace file search) and `ffi-rs` (the native bridge it, and t3 on
 *   demand, load), which t3 loads with a `require` it makes at run time
 *   (`createRequire(import.meta.url)`), so from beside the bundle: the host loads `fff-node` as it
 *   starts. Both are external, and the template installs them under `/opt/consola/node_modules`,
 *   with their `linux-x64-gnu` builds and t3's patch to `fff-node` (`patches/`).
 * - `ws`'s optional `bufferutil` and `utf-8-validate`, required inside a `try`, which the
 *   template leaves out. `bundle.test.ts` fails on a run-time require it does not name.
 * - The Cursor SDK (`@cursor/sdk`), which is never in the bundle. Nothing the host bundles reaches
 *   Cursor's harness since the orchestration names no harness (42.14): the host's own driver list
 *   never names Cursor. The build refuses any import of `@consola/harness-cursor` (`refuseCursor`)
 *   and fails should `@cursor/sdk` still appear in what it built.
 *
 * The Claude Agent SDK's JavaScript (`@anthropic-ai/claude-agent-sdk`, which `@consola/harness-claude`
 * depends on) is bundled, at the version the lockfile resolves: neither file is published, and they
 * live only in Consola's private template (`AGENTS.md`, "Licensing"). Its native Claude Code
 * executables never are: the workspace never installs them (`pnpm-workspace.yaml`'s overrides),
 * and the adapter runs the template's own `claude`.
 */
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import * as esbuild from 'esbuild';

const PACKAGE = join(import.meta.dirname, '..');
/** The session host's bundle: the folder the template's two files come from. */
const DIST = join(PACKAGE, 'dist', 'session');
/** Each file written, by name, from its entry. */
const ENTRIES: Readonly<Record<string, string>> = {
  // The session host's own entry: no other program's is in this bundle.
  'consola-host': join(PACKAGE, 'src', 'session', 'main.ts'),
  // Claude's worker, a file of its package (not an entry point: nothing imports it).
  'claude-history-worker': join(
    PACKAGE,
    'node_modules',
    '@consola',
    'harness-claude',
    'src',
    'server',
    'claude-history-worker.ts',
  ),
};
/** What esbuild says went into each file, and what each imports (`bundle.test.ts` reads it). */
const METAFILE = join(DIST, 'consola-host.meta.json');
/** The packages t3 requires at run time from beside the bundle, which the template installs. */
const RUN_TIME_PACKAGES = ['@ff-labs/fff-node', 'ffi-rs'];

/** What the bundle may never hold. */
const CURSOR_SDK = '@cursor/sdk';

/**
 * The folders of the host's own `src/` the session host is built from, as the metafile names them:
 * the shared core and the session program. Any other file of `src/` (the machine program's, the
 * test kit's, a test) means something reaches it, and the build fails.
 */
const SESSION_HOST_CODE = ['src/core/', 'src/runtime/', 'src/adapters/', 'src/session/'];
const TEST_FILE = /\.test\.ts$/;

/** Cursor's harness, which no harness of the host's is: nothing bundled may import it. */
const CURSOR_HARNESS = /^@consola\/harness-cursor(?:\/.*)?$/;

/**
 * The bundle's guard: an import of Cursor's harness fails the build, naming what imported it. The
 * orchestration names no harness and the host registers Cursor nowhere, so nothing reaches it;
 * should something again, it is cut where it starts, never stubbed.
 */
const refuseCursor: esbuild.Plugin = {
  name: 'consola-refuse-cursor',
  setup(build) {
    build.onResolve({ filter: CURSOR_HARNESS }, (args) => ({
      errors: [
        {
          text: `${args.path} is Cursor's harness, which is never in the host's bundle (imported from ${relative(PACKAGE, args.importer)}).`,
        },
      ],
    }));
  },
};

/**
 * CommonJS modules in an ESM bundle reach `require`, `__filename` and `__dirname`, which ESM
 * does not have: the bundle makes them, for its own file.
 */
const BANNER = [
  "import { createRequire as __consolaCreateRequire } from 'node:module';",
  "import { fileURLToPath as __consolaFileURLToPath } from 'node:url';",
  "import { dirname as __consolaDirname } from 'node:path';",
  'const require = __consolaCreateRequire(import.meta.url);',
  'const __filename = __consolaFileURLToPath(import.meta.url);',
  'const __dirname = __consolaDirname(__filename);',
].join('\n');

// A build refused below leaves no bundle behind, not even an earlier one: the template stages
// only what this run checked.
rmSync(DIST, { recursive: true, force: true });

const built = await esbuild.build({
  // Paths in the metafile are the package's, wherever the script runs from.
  absWorkingDir: PACKAGE,
  // Nothing is written until every check below has passed.
  write: false,
  entryPoints: ENTRIES,
  outdir: DIST,
  outExtension: { '.js': '.mjs' },
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node26',
  external: RUN_TIME_PACKAGES,
  plugins: [refuseCursor],
  banner: { js: BANNER },
  // Minify syntax and whitespace while preserving identifiers (`__require` and readable stacks).
  minifySyntax: true,
  minifyWhitespace: true,
  keepNames: true,
  logLevel: 'warning',
  metafile: true,
});

// Of the host's own code, the shared core and the session program alone.
const strays = Object.keys(built.metafile.inputs).filter(
  (input) =>
    input.startsWith('src/') &&
    (!SESSION_HOST_CODE.some((folder) => input.startsWith(folder)) || TEST_FILE.test(input)),
);
if (strays.length > 0) {
  throw new Error(
    `The session host's bundle holds code that is neither the session program's nor the shared core's (${strays.join(', ')}): find what reaches it, and cut it.`,
  );
}

for (const output of built.outputFiles) {
  if (output.text.includes(CURSOR_SDK)) {
    throw new Error(
      `${relative(PACKAGE, output.path)} names ${CURSOR_SDK}, which is never bundled: find what reaches it, and cut it.`,
    );
  }
}

// Every check passed: the bundle is written, then its metafile.
mkdirSync(DIST, { recursive: true });
for (const output of built.outputFiles) {
  writeFileSync(output.path, output.contents);
  const megabytes = (output.contents.byteLength / 1024 / 1024).toFixed(1);
  process.stdout.write(`Wrote ${relative(PACKAGE, output.path)} (${megabytes} MB).\n`);
}
writeFileSync(METAFILE, JSON.stringify(built.metafile));
