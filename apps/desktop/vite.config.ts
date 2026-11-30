import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import path from 'node:path';
import { browserBundleGuard } from '../../tools/closed-source-sdks.mjs';

export default defineConfig({
  // `browserBundleGuard` first: no closed-source agent SDK and no harness's Node side reaches the
  // renderer, its lazy chunks (a conversation's pane) included (tools/closed-source-sdks.mjs).
  plugins: [browserBundleGuard(), react()],
  worker: { plugins: () => [browserBundleGuard()] },
  root: './src/renderer',
  base: './',
  build: {
    outDir: '../../dist/renderer',
    emptyOutDir: true,
  },
  resolve: {
    // A conversation's view (`@consola/conversation-ui`) names React and Radix Themes as peers:
    // one copy of each, the page's, or its components miss the page's `<Theme>`.
    dedupe: ['react', 'react-dom', '@radix-ui/themes'],
    alias: {
      '@': path.resolve(__dirname, './src/renderer'),
    },
  },
  server: {
    port: 5173,
  },
});
