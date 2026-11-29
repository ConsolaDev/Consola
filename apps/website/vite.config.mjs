import { defineConfig } from 'vite';
import { fileURLToPath } from 'node:url';
import { browserBundleGuard } from '../../tools/closed-source-sdks.mjs';

const path = (value) => fileURLToPath(new URL(value, import.meta.url));

export default defineConfig({
  root: path('./'),
  publicDir: 'public',
  // The demo is the desktop's renderer: no closed-source agent SDK and no harness's Node side
  // reaches it (tools/closed-source-sdks.mjs), checked before Vite's resolver answers an import.
  plugins: [browserBundleGuard()],
  worker: { plugins: () => [browserBundleGuard()] },
  resolve: { dedupe: ['react', 'react-dom'] },
  esbuild: { jsx: 'automatic' },
  build: {
    outDir: 'dist',
    rollupOptions: {
      input: {
        website: path('./index.html'),
        download: path('./download/index.html'),
        demo: path('./demo/index.html'),
      },
    },
  },
  server: { port: 5174, host: '127.0.0.1' },
});
