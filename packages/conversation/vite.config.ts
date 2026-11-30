import { defineConfig } from 'vite-plus';

// The package's tests are plain files under src/.
export default defineConfig({
  test: {
    include: ['src/**/*.test.ts'],
    exclude: ['**/node_modules/**', '**/dist/**'],
  },
});
