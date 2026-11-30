// @effect-diagnostics nodeBuiltinImport:off - A bundler plugin, run in Node as the bundle builds.
/**
 * What a browser bundle of the view may hold, checked as the bundle builds: the boundary test
 * (`src/boundary.test.ts`) reads this package's own imports, and this reads every module the
 * build reaches through them, other packages' included.
 *
 * Where the closed-source agent SDKs may go is one rule for every browser bundle Consola builds
 * (`tools/closed-source-sdks.mjs`, whose `browserBundleGuard` cloud-web's, the desktop
 * renderer's and the website's builds run): no SDK, no harness's Node side, nothing that runs the
 * harnesses. This guard asks that rule first (`browserImportRefusal`, `browserFileRefusal`), then
 * holds the view to more, since it reaches no host itself.
 *
 * The build fails, naming the importing file, on an import of:
 *
 * - what no browser bundle may hold: a closed-source agent SDK (`@anthropic-ai/claude-agent-sdk`,
 *   `@cursor/sdk`, subpaths and platform packages included), anything of
 *   `@consola/harness-testing`, harness-core's entries other than its root, `client`,
 *   `modelShortName` and `shared/…`, any other harness's entries other than `client` and
 *   `settings`, and `@consola/orchestration` or `@consola/host`;
 * - a Node builtin;
 * - another program or server (`@consola/runner`, `@consola/sandbox`), the copy of t3
 *   (`@t3tools/*`) or `@consola/agent-ui`;
 * - `conversation-client`'s entries that reach a host (`connection`, `authorization`, `rpc`).
 *
 * And, however a file was named, the build fails as it loads one from an SDK's folder, under a
 * harness's `server`/`testing` folders or files, `harness-testing`, `host` or `orchestration`
 * (the shared rule), or from `vendor/t3code`, `agent-ui`, `runner`, or `conversation-client`'s
 * socket client (its `connection`, `rpc` and `authorization` folders), which `state/thread`,
 * `state/conversation`, `state/mcp-apps` and `operations` load: a value import of those fails
 * here, while `import type`, erased before bundling, loads nothing.
 */
import { isBuiltin } from 'node:module';
import type { Plugin } from 'vite-plus';

import { browserFileRefusal, browserImportRefusal } from '../../../tools/closed-source-sdks.mjs';

const PROGRAMS = /^(@consola\/(runner|sandbox|agent-ui)|@t3tools\/[^/]+)(\/|$)/;
const CLIENT = /^@consola\/conversation-client\/(connection|authorization|rpc)(\/|$)/;

/** Why the bundle may not import `source`, or null when it may. */
export function refusedImport(source: string): string | null {
  if (source.startsWith('\0') || source.startsWith('.') || source.startsWith('/')) return null;
  if (isBuiltin(source)) return 'a Node builtin';
  const everywhere = browserImportRefusal(source);
  if (everywhere !== null) return everywhere;
  if (PROGRAMS.test(source)) return 'a program, a server or the copy of t3';
  if (CLIENT.test(source)) return "conversation-client's way to a host";
  return null;
}

/** What only the view's bundle refuses, beside what every browser bundle does. */
const REFUSED_FILES = [
  /[\\/]packages[\\/](agent-ui|runner)[\\/]/,
  /[\\/]vendor[\\/]t3code[\\/]/,
  /[\\/]packages[\\/]conversation-client[\\/]src[\\/](connection|rpc|authorization)[\\/]/,
];

/** Whether the bundle may not hold the file at `id`, whatever imported it. */
export const refusedFile = (id: string): boolean =>
  browserFileRefusal(id) !== null ||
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
