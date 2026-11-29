// @effect-diagnostics nodeBuiltinImport:off - It finds the host's setup file on disk.
import { createRequire } from 'node:module';
import { defineConfig } from 'vite-plus';

/**
 * The host's own setup file (`@consola/host`'s `src/testing/setup.ts`): before a test file loads,
 * the test process gets a temporary home, no CLI variable, and a `PATH` of fake CLIs, so the
 * replay hosts the tests start (`src/testing/replayHost.ts`) can reach none of the developer's.
 */
const HOST_SETUP = createRequire(import.meta.url).resolve('@consola/host/src/testing/setup.ts');

// The package's tests are plain files under src/, run in Node. The vendored root config is t3's,
// with its task cache and package list, so the package keeps its own.
export default defineConfig({
  test: {
    include: ['src/**/*.test.ts'],
    exclude: ['**/node_modules/**', '**/dist/**'],
    setupFiles: [HOST_SETUP],
  },
});
