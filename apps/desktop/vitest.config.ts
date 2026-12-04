import * as path from 'node:path';
import { playwright } from '@vitest/browser-playwright';
import { defineConfig } from 'vitest/config';

/**
 * Tests read the workspace packages from source, so `pnpm test` works on a
 * fresh clone without building them first. The app itself loads its dist.
 */
const WORKSPACE_SOURCES = {
  '@consola/automation-engine': path.resolve(
    __dirname,
    '../../packages/automation-engine/src/index.ts',
  ),
  '@consola/factory-spec': path.resolve(__dirname, '../../packages/factory-spec/src/index.ts'),
  '@consola/runner-protocol': path.resolve(
    __dirname,
    '../../packages/runner-protocol/src/index.ts',
  ),
};

/** What the key commands use of Playwright's page (the provider's command context). */
interface KeyboardPage {
  page: { keyboard: { down(key: string): Promise<void>; up(key: string): Promise<void> } };
}

// Two projects (AGENTS.md, "Testing"). `unit` deliberately does not extend
// vite.config.ts: that config roots itself at src/renderer, which would make
// main-process and shared tests invisible. `browser` does, so a renderer test
// is transformed exactly as the renderer's build is: the bundle guard first,
// React's plugin, one React and one Radix Themes.
export default defineConfig({
  // A component's JSX as the renderer builds it (`tsconfig.renderer.json`'s `react-jsx`), for the few
  // tests that render one to markup (`WritesBlock.test.ts`).
  esbuild: { jsx: 'automatic' },
  resolve: { alias: WORKSPACE_SOURCES },
  test: {
    projects: [
      {
        extends: true,
        test: {
          name: 'unit',
          environment: 'node',
          include: ['src/**/*.test.ts'],
          exclude: ['**/node_modules/**', 'src/**/*.browser.test.*'],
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
      },
      {
        // The renderer's own Vite config, rooted at `src/renderer`.
        extends: './vite.config.ts',
        resolve: { alias: WORKSPACE_SOURCES },
        optimizeDeps: {
          // Every dependency the renderer loads, its lazy chunks included,
          // found from the app's own entry and the tests before the first
          // test runs: one found later is optimised on its own, which reloads
          // the page mid-run and fails the file. Globs are from the root.
          entries: ['main.tsx', 'testing/**/*.{ts,tsx}', '**/*.browser.test.tsx'],
        },
        test: {
          name: 'browser',
          include: ['**/*.browser.test.tsx'],
          setupFiles: [path.resolve(__dirname, 'src/renderer/testing/setup.ts')],
          // One file at a time: a test that checks where the keyboard is needs
          // the one focused page to itself.
          fileParallelism: false,
          browser: {
            enabled: true,
            headless: true,
            provider: playwright(),
            instances: [{ browser: 'chromium' }],
            // A desktop window's size, not Vitest's default phone.
            viewport: { width: 1280, height: 800 },
            screenshotFailures: false,
            // Playwright's own keyboard, which Vitest's `userEvent` releases
            // a key before pressing it again: a key pressed while held is a
            // repeat (`event.repeat`), as a key held down is (`testing/keys.ts`).
            commands: {
              keyDown: async ({ page }: KeyboardPage, key: string) => page.keyboard.down(key),
              keyUp: async ({ page }: KeyboardPage, key: string) => page.keyboard.up(key),
              /**
               * What this server's plugins say to the renderer importing
               * `specifier` (or loading a file by path): the bundle guard's
               * refusal, or null when they let it through. A browser test
               * proves the guard runs here as it does in the build.
               */
              importRefusal: async ({ project }, specifier: string) => {
                const server = project.browser?.vite ?? project.vite;
                const importer = path.resolve(__dirname, 'src/renderer/main.tsx');
                try {
                  if (path.isAbsolute(specifier)) await server.pluginContainer.load(specifier);
                  else await server.pluginContainer.resolveId(specifier, importer);
                  return null;
                } catch (error) {
                  return error instanceof Error ? error.message : String(error);
                }
              },
            },
          },
        },
      },
    ],
  },
});
