import { defineConfig } from 'vite-plus';

// The test options of t3's root `vite.config.ts`, which this package borrowed
// (`--config ../../vite.config.ts`) while it was
// t3's `effect-codex-app-server`, copied into Consola. Left out: t3's task cache, its
// package list and its three setup files (`@t3tools/shared`'s long temporary folder
// on Windows, provider variables and git variables), which nothing here reads: the
// tests start only this package's own mock peer and never a real `codex`.
export default defineConfig({
  test: {
    environment: 'node',
    include: ['src/**/*.test.ts', 'test/**/*.test.ts'],
    exclude: ['**/node_modules/**', '**/dist/**'],
    hookTimeout: 60_000,
    testTimeout: 60_000,
    allowOnly: !process.env.CI,
    // Flaky tests are fixed, not retried.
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
  },
});
