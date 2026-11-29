import * as path from 'node:path';
import { defineConfig } from 'vitest/config';

// Deliberately not extending vite.config.ts: that config roots itself at
// src/renderer, which would make main-process and shared tests invisible.
export default defineConfig({
  // A component's JSX as the renderer builds it (`tsconfig.renderer.json`'s `react-jsx`), for the few
  // tests that render one to markup (`WritesBlock.test.ts`).
  esbuild: { jsx: 'automatic' },
  resolve: {
    // Tests read the workspace packages from source, so `pnpm test` works on a
    // fresh clone without building them first. The app itself loads its dist.
    alias: {
      '@consola/automation-engine': path.resolve(
        __dirname,
        '../../packages/automation-engine/src/index.ts',
      ),
      '@consola/factory-spec': path.resolve(__dirname, '../../packages/factory-spec/src/index.ts'),
      '@consola/runner-protocol': path.resolve(
        __dirname,
        '../../packages/runner-protocol/src/index.ts',
      ),
    },
  },
  test: {
    environment: 'node',
    include: ['src/**/*.test.ts'],
    // No unit test can find or start the person's own agent CLI: each test
    // process gets a home, config dirs and a PATH of its own first. It sets
    // the process's environment, which only a forked worker owns (a thread's
    // `process.env` is a copy `os.homedir()` never reads): hence `forks`.
    setupFiles: ['./src/main/drivers/realCliIsolation.setup.ts'],
    pool: 'forks',
    // Node 25+ defines a global `localStorage` that reads as undefined unless
    // `--localstorage-file` is given. zustand's persist storage then wraps
    // undefined and throws on the first write, where a missing global made it
    // a quiet no-op, as it is on Node 22. Off, the stores see no storage again.
    execArgv: ['--no-experimental-webstorage'],
  },
});
