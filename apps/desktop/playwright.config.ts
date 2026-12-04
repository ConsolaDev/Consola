import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: './tests/e2e',
  // Every test launches its own app, so tests, not files, are what workers
  // and `--shard` split: shards then hold about as many tests each, where by
  // file one big spec made one shard much longer than the others. A describe
  // whose tests share one app says so with `test.describe.configure`.
  fullyParallel: true,
  // How many apps run side by side: `CONSOLA_E2E_WORKERS` when set (CI's
  // workflow sets it), else Playwright's default, half the cores.
  workers: process.env.CONSOLA_E2E_WORKERS ? Number(process.env.CONSOLA_E2E_WORKERS) : undefined,
  timeout: 30_000,
  retries: 1,
  // In CI a stray `test.only` would pass the run on one test.
  forbidOnly: !!process.env.CI,
  // CI annotates each failure on the pull request and keeps the HTML report.
  reporter: process.env.CI ? [['list'], ['github'], ['html', { open: 'never' }]] : 'list',
  use: {
    trace: 'on-first-retry',
    screenshot: 'only-on-failure',
  },
  projects: [
    {
      name: 'electron',
      use: {},
    },
  ],
});
