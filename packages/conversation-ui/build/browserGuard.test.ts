// @effect-diagnostics nodeBuiltinImport:off - It builds bundles from files on disk.
/**
 * The view's browser bundle, built as an embedder's bundler builds it (`src/index.ts`, React,
 * React DOM and Radix Themes left to the page), holds nothing a browser may not: the build
 * passes `browserBundleGuard`, and its output holds no closed-source SDK, by name or by its code
 * (`sdksIn`). Then fixtures show the guard refuses each kind of import, and a file reached by its
 * path.
 */
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import react from '@vitejs/plugin-react';
import { build } from 'vite-plus';
import { afterAll, describe, expect, it } from 'vite-plus/test';

import { sdksIn } from '../../../tools/closed-source-sdks.mjs';
import { browserBundleGuard, refusedFile, refusedImport } from './browserGuard.ts';

const PACKAGE_DIR = join(import.meta.dirname, '..');
const FIXTURES = join(import.meta.dirname, `.fixtures-${process.pid}`);
const BUILD_TIMEOUT = 180_000;

afterAll(() => rmSync(FIXTURES, { recursive: true, force: true }));

const bundle = (entry: string) =>
  build({
    configFile: false,
    root: PACKAGE_DIR,
    logLevel: 'silent',
    plugins: [browserBundleGuard(), react()],
    build: {
      write: false,
      lib: { entry, formats: ['es'], fileName: 'conversation-ui' },
      rolldownOptions: {
        external: [/^react($|\/)/, /^react-dom($|\/)/, /^@radix-ui\/themes($|\/)/],
      },
    },
  });

const textOf = (output: Awaited<ReturnType<typeof build>>): string =>
  (Array.isArray(output) ? output : [output])
    .flatMap((result) => ('output' in result ? result.output : []))
    .map((file) =>
      'code' in file ? file.code : typeof file.source === 'string' ? file.source : '',
    )
    .join('\n');

const fixture = (name: string, text: string): string => {
  mkdirSync(FIXTURES, { recursive: true });
  const file = join(FIXTURES, `${name}.ts`);
  writeFileSync(file, text);
  return file;
};

describe('the browser bundle', () => {
  it(
    'builds from the package entry, with no SDK in it',
    async () => {
      const text = textOf(await bundle(join(PACKAGE_DIR, 'src/index.ts')));
      expect(text).toContain('Image not loaded');
      expect(sdksIn(text)).toEqual([]);
    },
    BUILD_TIMEOUT,
  );

  for (const [name, source] of [
    ['node-builtin', 'node:fs'],
    ['harness-server', '@consola/harness-claude/server'],
    ['harness-core-server', '@consola/harness-core/server/AgentScope'],
    ['harness-testing', '@consola/harness-testing'],
    ['client-connection', '@consola/conversation-client/connection'],
    ['host', '@consola/host'],
  ] as const) {
    it(
      `fails a build that imports ${source}, naming the file`,
      async () => {
        const entry = fixture(name, `import '${source}';\nexport const x = 1;\n`);
        await expect(bundle(entry)).rejects.toThrow(`${entry} imports ${source}`);
      },
      BUILD_TIMEOUT,
    );
  }

  it(
    "fails a build that reaches a harness's Node side by its path",
    async () => {
      const entry = fixture(
        'harness-server-path',
        "import '../../../harness-claude/src/server.ts';\nexport const x = 1;\n",
      );
      await expect(bundle(entry)).rejects.toThrow(/harness-claude[\\/]src[\\/]server\.ts/);
    },
    BUILD_TIMEOUT,
  );
});

describe("conversation-client's entries that load its socket client", () => {
  for (const [entry, member] of [
    ['state/thread', 'followThread'],
    ['state/mcp-apps', 'callTool'],
    ['operations', 'startThreadTurn'],
  ] as const) {
    it(
      `fail a build with a value import of ${entry}, and pass one of its types`,
      async () => {
        const valued = fixture(
          `value-${entry.replaceAll('/', '-')}`,
          `import * as client from '@consola/conversation-client/${entry}';\nexport const used = client;\n`,
        );
        await expect(bundle(valued)).rejects.toThrow(
          /conversation-client[\\/]src[\\/](connection|rpc|authorization)[\\/]/,
        );
        const typed = fixture(
          `type-${entry.replaceAll('/', '-')}`,
          `import type * as client from '@consola/conversation-client/${entry}';\nexport type Used = typeof client.${member};\nexport const x = 1;\n`,
        );
        await expect(bundle(typed)).resolves.toBeDefined();
      },
      BUILD_TIMEOUT,
    );
  }
});

describe('refusedImport and refusedFile', () => {
  it("allow the wire, the client's view helpers and the harnesses' client sides", () => {
    for (const source of [
      '@consola/conversation',
      '@consola/conversation/orchestrationV2Timeline',
      '@consola/conversation-client/work-log/item-detail',
      '@consola/harness-core',
      '@consola/harness-core/shared/toolOutput',
      '@consola/harness-claude/client',
      '@consola/harness-cursor/settings',
      'react-markdown',
    ]) {
      expect(refusedImport(source), source).toBeNull();
    }
  });

  it('refuse the SDKs, the programs and the copy of t3, subpaths included', () => {
    for (const source of [
      '@anthropic-ai/claude-agent-sdk/sdk.mjs',
      '@anthropic-ai/claude-agent-sdk/browser',
      '@cursor/sdk',
      '@cursor/sdk-darwin-arm64',
      '@consola/orchestration',
      '@consola/runner/bin',
      '@consola/agent-ui',
      '@t3tools/shared/markdownHast',
      'child_process',
    ]) {
      expect(refusedImport(source), source).not.toBeNull();
    }
    expect(refusedFile('/r/packages/harness-codex/src/server/CodexAdapterV2.ts')).toBe(true);
    expect(refusedFile('/r/packages/harness-codex/src/testing.ts')).toBe(true);
    expect(refusedFile('/r/vendor/t3code/packages/shared/src/x.ts')).toBe(true);
    expect(refusedFile('/r/packages/orchestration/src/serverSettings.ts')).toBe(true);
    expect(refusedFile('/r/packages/host/src/testing/replay.ts')).toBe(true);
    expect(refusedFile('/r/node_modules/@cursor/sdk-darwin-arm64/index.js')).toBe(true);
    expect(refusedFile('/r/packages/runner/src/bin.ts')).toBe(true);
    expect(refusedFile('/r/packages/harness-codex/src/client.ts')).toBe(false);
  });
});
