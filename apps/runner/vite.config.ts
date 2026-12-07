import { defineConfig } from 'vite-plus';

// The runner's tests are plain files under src/. They need no isolated machine: the runner and
// its stand-in host load no agent code and start no CLI, and a test gives every process it starts
// its environment whole (`bin.test.ts`).
export default defineConfig({
  test: {
    include: ['src/**/*.test.ts'],
    exclude: ['**/node_modules/**', '**/dist/**'],
  },
});
