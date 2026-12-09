import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['src/**/*.test.ts', 'scripts/**/*.test.mjs'],
    // The deploy's test runs wrangler's dry run, which bundles the Worker: seconds on a busy
    // machine, past Vitest's default of five for a test.
    testTimeout: 60_000,
  },
});
