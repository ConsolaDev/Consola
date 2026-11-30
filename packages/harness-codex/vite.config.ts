import * as NodeURL from 'node:url';
import { defineConfig } from 'vite-plus';

const setupFile = (name: string): string =>
  NodeURL.fileURLToPath(new URL(`./src/testing/${name}`, import.meta.url));

/**
 * Not run here: this case starts t3's CLI entry (`src/bin.ts` in t3's server) as a child process
 * to run the managed-ChatGPT token helper. t3's CLI is not in Consola (it pulls t3's whole server),
 * and Consola never signs a CLI in. The file's other three cases run. A test whose name matches is
 * skipped, as the lifted server's config skipped it before the fork.
 */
export const NOT_RUN_HERE = [
  'managed Codex primary account shares home state without routing owned tokens through ambient CLI overrides',
];

const escapeRegExp = (text: string): string =>
  text.replaceAll(/[.*+?^${}()|[\]\\]/g, String.raw`\$&`);

// The package's tests are plain files under src/. They ran under the lifted server's config
// (`vendor/t3code/apps/server/vitest.config.ts`, over t3's root config) before the fork, so this
// keeps its test settings, as harness-core's does: a node environment, its timeouts, the timers it
// fakes, no retries, and its setup files, copied into src/testing/ (a long temporary folder on
// Windows, no provider credential or Consola state from the shell that runs them, no inherited GIT_DIR).
export default defineConfig({
  test: {
    environment: 'node',
    env: { VP_REMOTE_CACHE: 'off', VP_REMOTE_CACHE_URL: '' },
    include: ['src/**/*.test.ts'],
    exclude: ['**/node_modules/**', '**/dist/**'],
    testNamePattern: `^(?!.*(?:${NOT_RUN_HERE.map(escapeRegExp).join('|')}))`,
    hookTimeout: 60_000,
    testTimeout: 60_000,
    allowOnly: !process.env.CI,
    retry: 0,
    fakeTimers: {
      toFake: [
        'setTimeout',
        'clearTimeout',
        'setInterval',
        'clearInterval',
        'setImmediate',
        'clearImmediate',
        'Date',
        'performance',
        'requestAnimationFrame',
        'cancelAnimationFrame',
        'requestIdleCallback',
        'cancelIdleCallback',
      ],
    },
    setupFiles: [setupFile('longTempDir.ts'), setupFile('providerEnv.ts'), setupFile('gitEnv.ts')],
  },
});
