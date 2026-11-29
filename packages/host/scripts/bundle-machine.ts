// @effect-diagnostics nodeBuiltinImport:off - A build script: it reads the source tree and writes the bundle.
/**
 * Builds the machine host as the desktop app will run it (42.37, CON-205: desktop main starts it
 * with Electron's Node), for Node 26, from the repository root:
 *
 *   pnpm --filter @consola/host bundle:machine
 *
 * - `dist/machine/consola-machine-host.mjs`: the machine host, one ESM file from its bin
 *   (`src/machine/main.ts`), which listens for SIGTERM and SIGINT before it loads the program.
 * - `dist/machine/claude-history-worker.mjs`: Claude's history worker, which Claude's adapter runs
 *   as a process of its own from beside the file it runs in, as in the session host's bundle.
 * - `dist/machine/consola-machine-host.meta.json`: esbuild's metafile (`machineBundle.test.ts`).
 *
 * It holds neither the session program (`src/session/`, `src/bin.ts`) nor the runner, and no
 * harness the host does not register (`refuseCursor`, as `bundle.ts`). Unlike the session host's
 * bundle, which lives only in Consola's private sandbox template, this one is handed to people in
 * the desktop installer, so the closed-source SDK stays out of it: `@anthropic-ai/claude-agent-sdk`
 * is external, loaded from the `node_modules` beside the bundle, where the installer carries its
 * JavaScript as an ordinary production dependency (42.34, CON-202), without the SDK's own Claude
 * Code executables (the workspace's overrides never install them). The SDK runs the person's own
 * `claude`: Claude's adapter always passes `pathToClaudeCodeExecutable`, the harness record's
 * binary or the one on the `PATH`. `@ff-labs/fff-node` and `ffi-rs` are external too, as in the
 * session host's bundle (t3 requires them at run time from beside the bundle).
 */
import { mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import * as esbuild from 'esbuild';

const PACKAGE = join(import.meta.dirname, '..');
const DIST = join(PACKAGE, 'dist', 'machine');
const ENTRIES: Readonly<Record<string, string>> = {
  'consola-machine-host': join(PACKAGE, 'src', 'machine', 'main.ts'),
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
const METAFILE = join(DIST, 'consola-machine-host.meta.json');
/**
 * What the bundle loads from the `node_modules` beside it: the Claude Agent SDK's JavaScript,
 * which the installer carries, and t3's run-time packages.
 */
export const MACHINE_RUN_TIME_PACKAGES = [
  '@anthropic-ai/claude-agent-sdk',
  '@ff-labs/fff-node',
  'ffi-rs',
];

const CURSOR_SDK = '@cursor/sdk';
const CURSOR_HARNESS = /^@consola\/harness-cursor(?:\/.*)?$/;

/** An import of Cursor's harness fails the build, naming what imported it (as `bundle.ts`). */
const refuseCursor: esbuild.Plugin = {
  name: 'consola-refuse-cursor',
  setup(build) {
    build.onResolve({ filter: CURSOR_HARNESS }, (args) => ({
      errors: [
        {
          text: `${args.path} is Cursor's harness, which is never in the machine host's bundle (imported from ${relative(PACKAGE, args.importer)}).`,
        },
      ],
    }));
  },
};

/** CommonJS modules in an ESM bundle reach `require`, `__filename` and `__dirname`. */
const BANNER = [
  "import { createRequire as __consolaCreateRequire } from 'node:module';",
  "import { fileURLToPath as __consolaFileURLToPath } from 'node:url';",
  "import { dirname as __consolaDirname } from 'node:path';",
  'const require = __consolaCreateRequire(import.meta.url);',
  'const __filename = __consolaFileURLToPath(import.meta.url);',
  'const __dirname = __consolaDirname(__filename);',
].join('\n');

mkdirSync(DIST, { recursive: true });
const built = await esbuild.build({
  absWorkingDir: PACKAGE,
  entryPoints: ENTRIES,
  outdir: DIST,
  outExtension: { '.js': '.mjs' },
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node26',
  external: MACHINE_RUN_TIME_PACKAGES,
  plugins: [refuseCursor],
  banner: { js: BANNER },
  keepNames: true,
  logLevel: 'warning',
  metafile: true,
});
writeFileSync(METAFILE, JSON.stringify(built.metafile));

for (const name of Object.keys(ENTRIES)) {
  const file = join(DIST, `${name}.mjs`);
  if (readFileSync(file, 'utf8').includes(CURSOR_SDK)) {
    throw new Error(
      `${relative(PACKAGE, file)} names ${CURSOR_SDK}, which is never bundled: find what reaches it, and cut it.`,
    );
  }
  const megabytes = (statSync(file).size / 1024 / 1024).toFixed(1);
  process.stdout.write(`Wrote ${relative(PACKAGE, file)} (${megabytes} MB).\n`);
}
