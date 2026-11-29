// The rules of where the closed-source agent SDKs may go (closed-source-sdks.mjs), and that each
// browser build Consola makes runs its guard where it bites: fixtures built through each app's own
// Vite config, with the app's own Vite, fail on an SDK, a harness's Node side and an SDK's name in
// what they would write, naming the file.
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, test } from 'node:test';
import { pathToFileURL } from 'node:url';

import {
  browserBundleGuard,
  browserFileRefusal,
  browserImportRefusal,
  builtOutputProblems,
  SDK_HARNESSES,
  sdkNamesIn,
  sdkOfPackage,
  sdkOfSpecifier,
} from './closed-source-sdks.mjs';

const ROOT = join(import.meta.dirname, '..');
const CLAUDE_SDK = '@anthropic-ai/claude-agent-sdk';
const CURSOR_SDK = '@cursor/sdk';

const made = [];
after(() => {
  for (const folder of made) rmSync(folder, { recursive: true, force: true });
});
const folder = () => {
  const path = mkdtempSync(join(tmpdir(), 'consola-sdks-'));
  made.push(path);
  return path;
};
const write = (file, text) => {
  mkdirSync(join(file, '..'), { recursive: true });
  writeFileSync(file, text);
  return file;
};

describe('which SDK a name is', () => {
  test('an SDK, its subpaths and its platform packages are the SDK', () => {
    assert.deepEqual(Object.keys(SDK_HARNESSES), [CLAUDE_SDK, CURSOR_SDK]);
    for (const [specifier, sdk] of [
      [CLAUDE_SDK, CLAUDE_SDK],
      [`${CLAUDE_SDK}/browser`, CLAUDE_SDK],
      [`${CLAUDE_SDK}-darwin-arm64`, CLAUDE_SDK],
      [CURSOR_SDK, CURSOR_SDK],
      [`${CURSOR_SDK}/sqlite`, CURSOR_SDK],
      [`${CURSOR_SDK}-linux-x64`, CURSOR_SDK],
    ]) {
      assert.equal(sdkOfSpecifier(specifier), sdk, specifier);
    }
    assert.equal(sdkOfPackage(`${CURSOR_SDK}-win32-x64`), CURSOR_SDK);
  });

  test('another package, a relative or absolute path and a virtual module are none', () => {
    for (const specifier of [
      '@cursor/sdkish',
      '@anthropic-ai/sdk',
      '@anthropic-ai/claude-code',
      'claude-agent-sdk',
      './@cursor/sdk',
      '/repo/node_modules/@cursor/sdk/index.js',
      '\0@cursor/sdk',
      '',
    ]) {
      assert.equal(sdkOfSpecifier(specifier), null, specifier);
    }
  });
});

describe('what a browser bundle may import', () => {
  test("the wire, harness-core's contract side and each harness's client side", () => {
    for (const source of [
      'react',
      '@consola/conversation',
      '@consola/conversation-client/state/thread',
      '@consola/harness-core',
      '@consola/harness-core/client',
      '@consola/harness-core/modelShortName',
      '@consola/harness-core/shared/toolOutput',
      '@consola/harness-claude/client',
      '@consola/harness-cursor/settings',
      './local.ts',
    ]) {
      assert.equal(browserImportRefusal(source), null, source);
    }
  });

  test("never an SDK, a harness's Node side, the test kit or what runs the harnesses", () => {
    for (const [source, why] of [
      [`${CLAUDE_SDK}/browser`, `a closed-source agent SDK (${CLAUDE_SDK})`],
      [`${CURSOR_SDK}-darwin-arm64`, `a closed-source agent SDK (${CURSOR_SDK})`],
      ['@consola/harness-claude', "a harness's Node side"],
      ['@consola/harness-claude/server', "a harness's Node side"],
      ['@consola/harness-codex/testing', "a harness's Node side"],
      ['@consola/harness-acp/server/adapter', "a harness's Node side"],
      ['@consola/harness-core/server/AgentScope', "harness-core's Node side"],
      ['@consola/harness-core/shared/', "harness-core's Node side"],
      ['@consola/harness-testing/replayWorkspace', 'test code'],
      ['@consola/orchestration/serverSettings.ts', 'a program that runs the harnesses'],
      ['@consola/host', 'a program that runs the harnesses'],
    ]) {
      assert.equal(browserImportRefusal(source), why, source);
    }
  });

  test('nor a file of one, however it was reached', () => {
    for (const [id, why] of [
      [`/r/node_modules/.pnpm/x/node_modules/${CLAUDE_SDK}/sdk.mjs`, 'a closed-source agent SDK'],
      [String.raw`C:\r\node_modules\@cursor\sdk-win32-x64\index.js`, 'a closed-source agent SDK'],
      ['/r/packages/harness-claude/src/server/ClaudeAdapterV2.ts', "a harness's Node side"],
      ['/r/packages/harness-claude/src/server.ts?import', "a harness's Node side"],
      ['/r/packages/harness-codex/src/testing.ts', "a harness's Node side"],
      ['/r/packages/harness-testing/src/fakeCli.ts', 'test code'],
      ['/r/packages/orchestration/src/serverSettings.ts', 'a program that runs the harnesses'],
      ['/r/packages/host/src/runtime/drivers.ts', 'a program that runs the harnesses'],
    ]) {
      assert.equal(browserFileRefusal(id), why, id);
    }
    for (const id of [
      '/r/packages/harness-claude/src/client.ts',
      '/r/packages/harness-claude/src/claudeCompaction.ts',
      '/r/packages/harness-core/src/index.ts',
      '/r/node_modules/@anthropic-ai/sdk/index.mjs',
    ]) {
      assert.equal(browserFileRefusal(id), null, id);
    }
  });
});

describe('the built output', () => {
  test("names each SDK a file's text names, once", () => {
    assert.deepEqual(sdkNamesIn(`import "${CURSOR_SDK}"; "${CLAUDE_SDK}"; "${CURSOR_SDK}"`), [
      CLAUDE_SDK,
      CURSOR_SDK,
    ]);
    assert.deepEqual(sdkNamesIn('@anthropic-ai/sdk @cursor/sdx claude-agent-sdk'), []);
  });

  test('passes a folder with no SDK, and fails on each file that names one, a worker included', () => {
    const dist = folder();
    write(join(dist, 'index.html'), '<script src="assets/index.js"></script>');
    write(join(dist, 'assets', 'index.js'), 'export const ok = 1;');
    assert.deepEqual(builtOutputProblems([dist]), []);
    write(join(dist, 'assets', 'worker.js'), `const sdk = "${CLAUDE_SDK}";`);
    write(join(dist, 'assets', 'blob.wasm'), Buffer.from(`\0\x01${CURSOR_SDK}\xff`, 'latin1'));
    assert.deepEqual(builtOutputProblems([dist]), [
      `${join(dist, 'assets', 'blob.wasm')} names ${CURSOR_SDK}, which no browser bundle may hold (root AGENTS.md, "Licensing").`,
      `${join(dist, 'assets', 'worker.js')} names ${CLAUDE_SDK}, which no browser bundle may hold (root AGENTS.md, "Licensing").`,
    ]);
  });

  test('fails on a folder that is missing or holds no file, so no build is no pass', () => {
    const empty = folder();
    mkdirSync(join(empty, 'assets'));
    const missing = join(empty, 'dist');
    assert.deepEqual(builtOutputProblems([empty, missing]), [
      `${empty} holds no built output to check: build it first.`,
      `${missing} holds no built output to check: build it first.`,
    ]);
  });
});

/**
 * Each browser build Consola makes, by its app's folder and config. The website's demo is the
 * desktop's renderer, built again with the website's own config.
 */
const BROWSER_BUILDS = [
  { app: 'apps/cloud-web', config: 'vite.config.ts' },
  { app: 'apps/desktop', config: 'vite.config.ts', root: 'src/renderer' },
  { app: 'apps/website', config: 'vite.config.mjs' },
];

/** The app's own Vite, so its config loads as `vite build` loads it there. */
const viteOf = async (app) =>
  import(pathToFileURL(createRequire(join(ROOT, app, 'package.json')).resolve('vite')).href);

/** Builds `entry` through the app's own config, writing nothing. */
const buildThrough = async ({ app, config, root }, entry) => {
  const { build } = await viteOf(app);
  return build({
    configFile: join(ROOT, app, config),
    root: join(ROOT, app, root ?? ''),
    logLevel: 'silent',
    build: { write: false, rollupOptions: { input: entry } },
  });
};

/** A file of the Claude Agent SDK as it is installed, reached by its path and no name. */
const CLAUDE_SDK_FILE = realpathSync(
  join(ROOT, 'packages', 'harness-claude', 'node_modules', ...CLAUDE_SDK.split('/'), 'sdk.mjs'),
);

for (const target of BROWSER_BUILDS) {
  describe(`${target.app}'s build`, () => {
    const fixtures = folder();
    const cases = [
      [
        'an SDK, a subpath of it',
        `import { query } from '${CLAUDE_SDK}/browser';\nexport const q = query;\n`,
        (entry) => `${entry} imports ${CLAUDE_SDK}/browser, a closed-source agent SDK`,
      ],
      [
        'an SDK loaded lazily, as a chunk of its own',
        `export const load = () => import('${CURSOR_SDK}');\n`,
        (entry) => `${entry} imports ${CURSOR_SDK}, a closed-source agent SDK`,
      ],
      [
        "a harness's Node side",
        "export * from '@consola/harness-claude/server';\n",
        (entry) => `${entry} imports @consola/harness-claude/server, a harness's Node side`,
      ],
      [
        "an SDK's file, by its path",
        `export * from ${JSON.stringify(CLAUDE_SDK_FILE)};\n`,
        () => `The bundle reached ${CLAUDE_SDK_FILE}, a closed-source agent SDK`,
      ],
      [
        "an SDK's name in what it would write",
        // A side effect, so the string stays in the chunk an app's build writes.
        `globalThis.sdkName = '${CURSOR_SDK}';\n`,
        () => `names ${CURSOR_SDK}, which no browser bundle may hold`,
      ],
    ];
    for (const [what, text, message] of cases) {
      test(`fails on ${what}, naming the file`, async () => {
        const entry = write(join(fixtures, `${what.replaceAll(/[^a-z]+/g, '-')}.js`), text);
        await assert.rejects(buildThrough(target, entry), (error) => {
          assert.match(String(error?.message), new RegExp(escapeRegExp(message(entry))));
          return true;
        });
      });
    }

    test('runs the guard first among its plugins, its workers included', async () => {
      const { resolveConfig } = await viteOf(target.app);
      const config = await resolveConfig(
        {
          configFile: join(ROOT, target.app, target.config),
          root: join(ROOT, target.app, target.root ?? ''),
          logLevel: 'silent',
        },
        'build',
      );
      const guard = browserBundleGuard().name;
      assert.equal(config.plugins.find((plugin) => plugin.enforce === 'pre')?.name, guard);
      // A worker's build resolves its own plugins (Vite's `ResolvedWorkerOptions.plugins`).
      const worker = await config.worker.plugins([]);
      assert.equal(worker.plugins.find((plugin) => plugin.enforce === 'pre')?.name, guard);
    });
  });
}

function escapeRegExp(text) {
  return text.replaceAll(/[.*+?^${}()|[\]\\]/g, String.raw`\$&`);
}
