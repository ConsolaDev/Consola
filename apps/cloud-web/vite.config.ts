import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';
import type { Plugin } from 'vite';
import { imageSourcePolicy } from './src/domain/contentSecurity';

function commit(): string {
  try {
    return execFileSync('git', ['rev-parse', 'HEAD'], { stdio: ['ignore', 'pipe', 'ignore'] })
      .toString()
      .trim();
  } catch {
    return '';
  }
}

/** The workspace's packages, which the build bundles from their source or their own builds. */
const PACKAGES = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'packages');

/** The folder under `packages/` a module of the bundle is in, or null for one outside it. */
function packageFolderOf(id: string): string | null {
  const inside = relative(PACKAGES, id.split('?')[0] ?? id);
  if (inside.startsWith('..') || isAbsolute(inside)) return null;
  return inside.split(sep)[0] || null;
}

/**
 * Ships the licence of every workspace package the build bundles that is not AGPL like this app,
 * as `notices/<package>/LICENSE`. The forks of t3's code the chat bundles
 * (`@consola/conversation`, `@consola/conversation-client`, `@consola/harness-core`) are MIT
 * under t3's notice, which goes with every copy of them, the page's included.
 */
function workspaceNotices(): Plugin {
  return {
    name: 'consola:workspace-notices',
    apply: 'build',
    generateBundle() {
      const folders = new Set<string>();
      for (const id of this.getModuleIds()) {
        const folder = packageFolderOf(id);
        if (folder) folders.add(folder);
      }
      for (const folder of [...folders].sort()) {
        const manifest = JSON.parse(
          readFileSync(join(PACKAGES, folder, 'package.json'), 'utf8'),
        ) as { name: string; license?: string };
        const licence = join(PACKAGES, folder, 'LICENSE');
        if (manifest.license?.startsWith('AGPL') || !existsSync(licence)) continue;
        this.emitFile({
          type: 'asset',
          fileName: `notices/${manifest.name}/LICENSE`,
          source: readFileSync(licence, 'utf8'),
        });
      }
    },
  };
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
  plugins: [react(), imagePolicy(), workspaceNotices()],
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
  },
  define: {
    __CONSOLA_COMMIT__: JSON.stringify(commit()),
  },
});
