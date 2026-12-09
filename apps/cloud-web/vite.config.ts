import { execFileSync } from 'node:child_process';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';
import type { Plugin } from 'vite';
import { browserBundleGuard } from '../../tools/closed-source-sdks.mjs';
import { commitOf } from './build/commit';
import { themeBeforePaint } from './build/themeBeforePaint';
import { thirdPartyNotices } from './build/thirdPartyNotices';
import { FRAME_REFUSAL_HEADERS, imageSourcePolicy } from './src/domain/contentSecurity';

/** Git's HEAD, or empty where there is no git to ask. */
function gitHead(): string {
  try {
    return execFileSync('git', ['rev-parse', 'HEAD'], { stdio: ['ignore', 'pipe', 'ignore'] })
      .toString()
      .trim();
  } catch {
    return '';
  }
}

/**
 * The page's content security policy for images (`domain/contentSecurity.ts`), written into
 * `index.html`: a wall behind the chat's own image policy.
 */
function imagePolicy(): Plugin {
  return {
    name: 'consola:image-policy',
    transformIndexHtml: () => [
      {
        tag: 'meta',
        attrs: { 'http-equiv': 'Content-Security-Policy', content: imageSourcePolicy() },
        injectTo: 'head-prepend',
      },
    ],
  };
}

/**
 * `@consola/factory-spec`, which the definition page checks a factory's files with, is linked
 * from the workspace and built as CommonJS (the API and the desktop `require` it). Vite reads a
 * linked package as ES modules unless told: so the dev server pre-bundles it, and the build
 * converts it as it does a package from `node_modules`.
 */
const COMMONJS_LINKED = ['@consola/factory-spec'];

export default defineConfig({
  // `browserBundleGuard` first: no closed-source agent SDK and no harness's Node side reaches the
  // page (tools/closed-source-sdks.mjs), checked before Vite's resolver answers an import.
  plugins: [browserBundleGuard(), react(), imagePolicy(), themeBeforePaint(), thirdPartyNotices()],
  worker: { plugins: () => [browserBundleGuard()] },
  optimizeDeps: { include: COMMONJS_LINKED },
  build: {
    commonjsOptions: { include: [/packages\/factory-spec\//, /node_modules/] },
  },
  server: {
    port: 5175,
    strictPort: true,
    host: 'localhost',
    // The page and the API share one origin: `/api` goes to `cloud-api`, so the session cookie
    // is first-party and the API needs no CORS. The forwarded headers tell it the page's host.
    proxy: { '/api': { target: 'http://127.0.0.1:3100', xfwd: true } },
    // No page may frame the app (`FRAME_REFUSAL_HEADERS`).
    headers: { ...FRAME_REFUSAL_HEADERS },
  },
  preview: { headers: { ...FRAME_REFUSAL_HEADERS } },
  define: {
    // The source link's commit (AGPL §13): `CONSOLA_COMMIT` when the build is handed one, as a
    // Docker build is, else git's HEAD (`build/commit.ts`).
    __CONSOLA_COMMIT__: JSON.stringify(commitOf(process.env, gitHead)),
  },
});
