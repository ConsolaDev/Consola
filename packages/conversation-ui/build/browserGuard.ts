// @effect-diagnostics nodeBuiltinImport:off - A bundler plugin, run in Node as the bundle builds.
/**
 * What a browser bundle of the view may hold, checked as the bundle builds: the boundary test
 * (`src/boundary.test.ts`) reads this package's own imports, and this reads every module the
 * build reaches through them, other packages' included, as `@consola/agent-ui`'s
 * `serverSdkGuard` does for its bundle (`packages/agent-ui/build/bundleGuards.ts`).
 *
 * The build fails, naming the importing file, on an import of:
 *
 * - a Node builtin, or a closed-source agent SDK (`@anthropic-ai/claude-agent-sdk`,
 *   `@cursor/sdk`), subpaths included;
 * - a program or a server (`@consola/host`, `@consola/runner`, `@consola/orchestration`,
 *   `@consola/sandbox`), the copy of t3 (`@t3tools/*`) or `@consola/agent-ui`;
 * - a harness's Node side: anything of `@consola/harness-testing`, harness-core's entries other
 *   than its root, `client`, `modelShortName` and `shared/…`, and any other harness's entries
 *   other than `client` and `settings`;
 * - `conversation-client`'s entries that reach a host (`connection`, `authorization`, `rpc`).
 *
 * And, however a file was named, the build fails as it loads one from under a harness's
 * `server`/`testing` folders or files, `harness-testing`, `vendor/t3code`, `agent-ui`, `host`,
 * `orchestration`, `runner`, an SDK's folder, or `conversation-client`'s socket client (its
 * `connection`, `rpc` and `authorization` folders), which `state/thread`, `state/conversation`,
 * `state/mcp-apps` and `operations` load: a value import of those fails here, while
 * `import type`, erased before bundling, loads nothing.
 */
import { isBuiltin } from 'node:module';
import type { Plugin } from 'vite-plus';

const SERVER_SDK = /^(@cursor\/sdk|@anthropic-ai\/claude-agent-sdk)(\/|$)/;
const PROGRAMS = /^(@consola\/(host|runner|orchestration|sandbox|agent-ui)|@t3tools\/[^/]+)(\/|$)/;
const HARNESS = /^@consola\/(harness-[a-z0-9-]+)(?:\/(.*))?$/;
const CLIENT = /^@consola\/conversation-client\/(connection|authorization|rpc)(\/|$)/;

const HARNESS_CORE_CONTRACT = new Set(['', 'client', 'modelShortName']);
const HARNESS_CLIENT_ENTRIES = new Set(['client', 'settings']);

/** Why the bundle may not import `source`, or null when it may. */
export function refusedImport(source: string): string | null {
  if (source.startsWith('\0') || source.startsWith('.') || source.startsWith('/')) return null;
  if (isBuiltin(source)) return 'a Node builtin';
  if (SERVER_SDK.test(source)) return 'a closed-source agent SDK';
  if (PROGRAMS.test(source)) return 'a program, a server or the copy of t3';
  if (CLIENT.test(source)) return "conversation-client's way to a host";
  const harness = HARNESS.exec(source);
  if (harness !== null) {
    const [, name = '', entry = ''] = harness;
    if (name === 'harness-testing') return 'test code';
    if (name === 'harness-core') {
      return HARNESS_CORE_CONTRACT.has(entry) || entry.startsWith('shared/')
        ? null
        : "harness-core's Node side";
    }
    return HARNESS_CLIENT_ENTRIES.has(entry) ? null : "a harness's Node side";
  }
  return null;
}

const REFUSED_FILES = [
  /[\\/]packages[\\/]harness-[a-z0-9-]+[\\/]src[\\/](server|testing)([\\/]|\.ts$)/,
  /[\\/]packages[\\/]harness-testing[\\/]/,
  // The orchestration was t3's lifted server under `vendor/t3code` until 42.14 moved it.
  /[\\/]packages[\\/](agent-ui|host|orchestration|runner)[\\/]/,
  /[\\/]vendor[\\/]t3code[\\/]/,
  /[\\/]node_modules[\\/](@cursor[\\/]sdk|@anthropic-ai[\\/]claude-agent-sdk)[\\/]/,
  /[\\/]packages[\\/]conversation-client[\\/]src[\\/](connection|rpc|authorization)[\\/]/,
];

/** Whether the bundle may not hold the file at `id`, whatever imported it. */
export const refusedFile = (id: string): boolean =>
  REFUSED_FILES.some((pattern) => pattern.test(id.split('?')[0] ?? id));

/** The plugin: first among the resolvers, so an installed package is checked before it resolves. */
export const browserBundleGuard = (): Plugin => ({
  name: 'consola-conversation-ui-browser-guard',
  enforce: 'pre',
  resolveId(source, importer) {
    const why = refusedImport(source);
    if (why !== null) {
      this.error(
        `${importer ?? 'the entry'} imports ${source}, ${why}, which no browser bundle may hold.`,
      );
    }
    return null;
  },
  load(id) {
    if (refusedFile(id)) this.error(`The bundle reached ${id}, which no browser bundle may hold.`);
    return null;
  },
});
