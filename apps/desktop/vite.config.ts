import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import path from 'node:path';

export default defineConfig({
  plugins: [react()],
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
