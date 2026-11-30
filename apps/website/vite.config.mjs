import { defineConfig } from 'vite';
import { fileURLToPath } from 'node:url';
import { browserBundleGuard } from '../../tools/closed-source-sdks.mjs';

const path = (value) => fileURLToPath(new URL(value, import.meta.url));

/** The renderer's connection to a session's conversation on the machine host. */
const LIVE_CONVERSATION = path('../desktop/src/renderer/services/sessionConversation.ts');
/** The demo's stand-in for it: recorded threads, with no host and no socket. */
const DEMO_CONVERSATION = path('./demo/conversation/sessionConversation.ts');

/** The renderer's conversation pane, which the stand-in feeds: by its file, wherever it moves. */
const CONVERSATION_PANE = /\/ConversationPane\.tsx$/;

/**
 * The demo has no machine host, so a conversation session's pane draws a recorded thread: every
 * import of the renderer's `services/sessionConversation.ts` resolves to the demo's stand-in,
 * which hands the same pane (`ConversationPane`, conversation-ui's timeline and composer) a
 * projection it holds in memory. The rest of the renderer is the app's own. A bundle that holds
 * the pane when no import was replaced fails, so a renderer that moves the module cannot ship a
 * demo that opens a connection; one whose pane imports something the stand-in does not export
 * fails to bundle. The check waits for the bundle, so a build of something else (another plugin's
 * test, through this config) is not this plugin's to fail, and a guard placed first fails first.
 */
function demoConversations() {
  let replaced = false;
  return {
    name: 'consola-demo-conversations',
    enforce: 'pre',
    async resolveId(source, importer, options) {
      if (importer === undefined || !/\/sessionConversation(\.ts)?$/.test(source)) return null;
      const resolved = await this.resolve(source, importer, { ...options, skipSelf: true });
      if (resolved?.id !== LIVE_CONVERSATION) return null;
      replaced = true;
      return DEMO_CONVERSATION;
    },
    generateBundle(_options, bundle) {
      if (replaced) return;
      for (const chunk of Object.values(bundle)) {
        if (chunk.type !== 'chunk') continue;
        if (Object.keys(chunk.modules).some((id) => CONVERSATION_PANE.test(id))) {
          this.error(
            `${chunk.fileName} holds the conversation pane, and the demo replaced no import of ${LIVE_CONVERSATION}: its conversations would try to reach a machine host.`,
          );
        }
      }
    },
  };
}

/**
 * What no page of the site may hold: an agent SDK, a Node module (Vite swaps one a browser build
 * reaches for an empty stand-in), or the renderer's connection to the machine host, with the
 * client's connection and RPC it alone loads.
 */
const REFUSED_MODULES = [
  [(id) => /\/node_modules\/@anthropic-ai\/claude-agent-sdk\//.test(id), 'the Claude Agent SDK'],
  [(id) => /\/node_modules\/@cursor\/sdk\//.test(id), 'the Cursor SDK'],
  [(id) => id.startsWith('__vite-browser-external'), 'a Node module'],
  [
    (id) => /\/packages\/conversation-client\/src\/(connection|rpc)\//.test(id),
    "conversation-client's connection",
  ],
  [(id) => id === LIVE_CONVERSATION, 'the connection to the machine host'],
];

/** Fails a build whose bundle holds a module of `REFUSED_MODULES`, naming it and its chunk. */
function refuseModules() {
  return {
    name: 'consola-website-refused-modules',
    apply: 'build',
    generateBundle(_options, bundle) {
      for (const chunk of Object.values(bundle)) {
        if (chunk.type !== 'chunk') continue;
        for (const id of Object.keys(chunk.modules)) {
          const refused = REFUSED_MODULES.find(([refuses]) => refuses(id));
          if (refused) this.error(`${chunk.fileName} holds ${refused[1]}: ${id}`);
        }
      }
    },
  };
}

export default defineConfig({
  root: path('./'),
  publicDir: 'public',
  // The demo is the desktop's renderer: no closed-source agent SDK and no harness's Node side
  // reaches it (tools/closed-source-sdks.mjs), checked before Vite's resolver answers an import,
  // so the guard comes first, ahead of the demo's own `pre` plugin.
  plugins: [browserBundleGuard(), demoConversations(), refuseModules()],
  worker: { plugins: () => [browserBundleGuard()] },
  // One copy of each, shared with conversation-ui, whose Theme it reads.
  resolve: { dedupe: ['react', 'react-dom', '@radix-ui/themes'] },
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
