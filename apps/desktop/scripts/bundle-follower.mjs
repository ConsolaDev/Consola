/**
 * Bundles main's conversation follower (42.38, CON-206): `src/main/machineHost/follower/` runs
 * `@consola/conversation-client` headless in main, but main is CommonJS compiled by `tsc`, which
 * cannot read the client's TypeScript source. So the follower is one CommonJS file of its own,
 * beside main's compiled `machineHost/`, which main `require`s at run time
 * (`loadFollowerModule`, `followerModule.ts`, through `followerContract.ts`).
 *
 * The bundle holds the client, the wire and `effect`, and nothing main ships as a dependency, so
 * it needs no `node_modules` of its own; it names no SDK and no Node builtin but what the client's
 * MessagePort transport and `effect` reach for.
 *
 *   node scripts/bundle-follower.mjs           (run by `build:main`)
 *   node scripts/bundle-follower.mjs --watch   (run by `dev`: rebuilt whenever the follower or
 *                                               what it bundles changes, which restarts Electron)
 *   node scripts/bundle-follower.mjs --out <file>   (written elsewhere: `followerBundle.test.ts`)
 */
import { mkdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import * as esbuild from 'esbuild';

const APP = join(import.meta.dirname, '..');
const ENTRY = join(APP, 'src', 'main', 'machineHost', 'follower', 'conversationFollower.ts');
const outAt = process.argv.indexOf('--out');
const OUT =
  outAt === -1
    ? join(APP, 'dist', 'main', 'main', 'machineHost', 'conversation-follower.cjs')
    : resolve(process.argv[outAt + 1] ?? '');

/** Closed-source SDKs never reach main's bundle: the follower reads a thread, it runs no agent. */
const REFUSED = ['@anthropic-ai/claude-agent-sdk', '@cursor/sdk'];

const watch = process.argv.includes('--watch');

/** Holds the bundle to what main may load, and says what was written. */
function check() {
  const text = readFileSync(OUT, 'utf8');
  for (const name of REFUSED) {
    if (text.includes(name)) {
      throw new Error(`${relative(APP, OUT)} names ${name}, which main's follower never holds.`);
    }
  }
  const megabytes = (statSync(OUT).size / 1024 / 1024).toFixed(1);
  process.stdout.write(`Wrote ${relative(APP, OUT)} (${megabytes} MB).\n`);
}

/** Checks each rebuild in watch mode; a refused bundle is reported, and the watch goes on. */
const checkEachBuild = {
  name: 'check-follower-bundle',
  setup(build) {
    build.onEnd((result) => {
      if (result.errors.length > 0) return;
      try {
        check();
      } catch (error) {
        process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
      }
    });
  },
};

mkdirSync(dirname(OUT), { recursive: true });
const options = {
  absWorkingDir: APP,
  entryPoints: [ENTRY],
  outfile: OUT,
  bundle: true,
  platform: 'node',
  format: 'cjs',
  target: 'node22',
  keepNames: true,
  logLevel: 'warning',
};
if (watch) {
  const context = await esbuild.context({ ...options, plugins: [checkEachBuild] });
  await context.watch();
  process.stdout.write('Watching the conversation follower for changes.\n');
} else {
  await esbuild.build(options);
  check();
}
