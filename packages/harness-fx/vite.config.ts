import * as NodeURL from 'node:url';
import { defineConfig } from 'vite-plus';

const setupFile = (name: string): string =>
  NodeURL.fileURLToPath(new URL(`./src/testing/${name}`, import.meta.url));

// The package's tests are plain files under src/. They ran under t3's root config
// (`vendor/t3code/vite.config.ts`) before the fork, so this keeps its test settings, as
// harness-core's and harness-testing's do: a node environment, its timeouts, the timers it fakes,
// no retries, and its setup files, in src/testing/ (a long temporary folder on Windows, no
// provider credential or Consola state from the shell that runs them, no inherited GIT_DIR, unset by
// harness-testing's gitRepositoryEnv).
export default defineConfig({
  test: {
    environment: 'node',
    env: { VP_REMOTE_CACHE: 'off', VP_REMOTE_CACHE_URL: '' },
    include: ['src/**/*.test.ts'],
    exclude: ['**/node_modules/**', '**/dist/**'],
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
