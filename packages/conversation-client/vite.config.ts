import { defineConfig } from 'vite-plus';

// The package's tests are plain files under src/, run in Node. The vendored root config is t3's,
// with its task cache and package list, so the package keeps its own.
export default defineConfig({
  test: {
    include: ['src/**/*.test.ts'],
    exclude: ['**/node_modules/**', '**/dist/**'],
  },
});
