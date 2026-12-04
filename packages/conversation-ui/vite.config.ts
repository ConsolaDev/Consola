// @effect-diagnostics nodeBuiltinImport:off - Vite loads its config in Node, before any Effect runtime.
import { createServer } from 'node:http';
import type { Server } from 'node:http';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite-plus';
import { playwright } from 'vite-plus/test/browser-playwright';
import { registerAppDocument } from './src/testing/appDocumentRegistry.ts';
import type { AppDocument } from './src/testing/appDocumentRegistry.ts';
import { sendAppMessage } from './src/testing/appMessage.ts';

/** A one-pixel PNG, what the tests' image server answers every request with. */
const PIXEL = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
  'base64',
);

let imageServer: Promise<number> | undefined;
/** Every request the tests' image server answered, as `host path`. */
const imageRequests: string[] = [];
/** Every address the tests' page asked for, since `watchRequests` first saw it. */
const pageRequests: string[] = [];
const watchedPages = new WeakSet<object>();

/** Starts, once, the image server the image tests load from: loopback, any path, one PNG. */
const startImageServer = (): Promise<number> => {
  imageServer ??= new Promise<number>((resolve, reject) => {
    const server: Server = createServer((request, response) => {
      imageRequests.push(`${request.headers.host ?? ''} ${request.url ?? ''}`);
      response.writeHead(200, {
        'content-type': 'image/png',
        'cache-control': 'no-store',
        'access-control-allow-origin': '*',
      });
      response.end(PIXEL);
    });
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      if (address !== null && typeof address === 'object') resolve(address.port);
      else reject(new Error('The image server has no port.'));
    });
    server.unref();
  });
  return imageServer;
};

type MediaPage = {
  emulateMedia(media: { reducedMotion: 'reduce' | 'no-preference' }): Promise<void>;
};
type RequestPage = { on(event: 'request', listener: (request: { url(): string }) => void): void };

/**
 * Vitest's browser mode: Playwright's Chromium.
 * One object per project, as Vitest names a project's instances in place.
 *
 * Chromium is launched as a machine that asks for less motion, as the release's macOS runner is.
 * Playwright's page emulates `no-preference` over it, so a test sees motion unless it asks for
 * less (the `reduceMotion` command). A test that drops Playwright's emulation instead (clearing
 * CDP's emulated media) leaves every later test with no motion, here and in CI alike, rather than
 * on the release's runner alone.
 */
const browser = () => ({
  enabled: true,
  headless: true,
  provider: playwright({ launchOptions: { args: ['--force-prefers-reduced-motion'] } }),
  instances: [{ browser: 'chromium' as const }],
  screenshotFailures: false,
  commands: {
    /** The tests' image server's port (`127.0.0.1`), started on the first ask. */
    imageServerPort: () => startImageServer(),
    /** What the image server answered so far, as `host path`. */
    imageServerRequests: () => [...imageRequests],
    /** Starts recording every address the page asks for (Playwright's `request` event). */
    watchRequests: ({ page }: { page: RequestPage }) => {
      if (watchedPages.has(page)) return;
      watchedPages.add(page);
      page.on('request', (request) => pageRequests.push(request.url()));
    },
    /** Whether the page's person prefers less motion. */
    reduceMotion: ({ page }: { page: MediaPage }, reduce: boolean) =>
      page.emulateMedia({ reducedMotion: reduce ? 'reduce' : 'no-preference' }),
    /** Every address `watchRequests` recorded. */
    pageRequests: () => [...pageRequests],
    /**
     * Registers a test's own app with the global setup's server of app documents, and answers the
     * address that server chose for it (`src/testing/appDocuments.ts`).
     */
    appDocument: (_context: unknown, document: AppDocument) => registerAppDocument(document),
    /** Sends the MCP app host's fixture message, once (`src/testing/appMessage.ts`). */
    sendAppMessage: () => sendAppMessage(),
  },
});

export default defineConfig({
  plugins: [react()],
  resolve: { dedupe: ['react', 'react-dom'] },
  test: {
    projects: [
      {
        extends: true,
        test: {
          name: 'unit',
          include: ['src/**/*.test.ts', 'build/**/*.test.ts'],
          environment: 'node',
          testTimeout: 120_000,
        },
      },
      {
        extends: true,
        optimizeDeps: {
          // Every dependency the tests' page loads, optimised in one pass before it starts: one
          // found later is optimised on its own and gets a React of its own.
          include: [
            'vite-plus/test/browser',
            'react',
            'react/jsx-runtime',
            'react/jsx-dev-runtime',
            'react-dom',
            'react-dom/client',
            '@radix-ui/themes',
            '@tanstack/react-virtual',
            'react-markdown',
            'remark-gfm',
            'rehype-raw',
            'rehype-sanitize',
            '@shikijs/primitive',
            '@shikijs/engine-javascript',
          ],
          // Each grammar is a module of its own with no dependency, loaded as it is asked for.
          exclude: ['@shikijs/langs'],
        },
        test: {
          name: 'browser',
          include: ['src/**/*.browser.test.tsx'],
          fileParallelism: false,
          globalSetup: ['./src/testing/hostSession.ts'],
          hookTimeout: 60_000,
          testTimeout: 60_000,
          browser: browser(),
        },
      },
    ],
  },
});
