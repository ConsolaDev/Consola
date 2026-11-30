// The rules of where the closed-source agent SDKs may go (closed-source-sdks.mjs), and that each
// browser build Consola makes runs its guard where it bites: fixtures built through each app's own
// Vite config, with the app's own Vite, fail on an SDK, a harness's Node side and an SDK's name or
// code in what they would write, naming the file. Then that the output checks find an SDK by its
// code where its name is gone: each installed SDK's entry points hold a fingerprint, and the
// Claude Agent SDK's browser entry, bundled and minified with no guard, is found.
import assert from 'node:assert/strict';
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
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
  SDK_FINGERPRINTS,
  SDK_HARNESSES,
  sdkOfPackage,
  sdkOfSpecifier,
  sdksIn,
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
  test("finds each SDK a file's text names, once", () => {
    assert.deepEqual(sdksIn(`import "${CURSOR_SDK}"; "${CLAUDE_SDK}"; "${CURSOR_SDK}"`), [
      CLAUDE_SDK,
      CURSOR_SDK,
    ]);
    assert.deepEqual(sdksIn('@anthropic-ai/sdk @cursor/sdx claude-agent-sdk'), []);
  });

  test('finds each SDK by any string of its code, where its name is gone', () => {
    assert.deepEqual(Object.keys(SDK_FINGERPRINTS), Object.keys(SDK_HARNESSES));
    for (const [sdk, prints] of Object.entries(SDK_FINGERPRINTS)) {
      assert.ok(prints.length > 0, sdk);
      for (const print of prints) {
        assert.deepEqual(sdksIn(`throw Error(${JSON.stringify(print)})`), [sdk], print);
      }
    }
  });

  test('passes a folder with no SDK, and fails on each file that names one, a worker included', () => {
    const dist = folder();
    write(join(dist, 'index.html'), '<script src="assets/index.js"></script>');
    write(join(dist, 'assets', 'index.js'), 'export const ok = 1;');
    assert.deepEqual(builtOutputProblems([dist]), []);
    write(join(dist, 'assets', 'worker.js'), `const sdk = "${CLAUDE_SDK}";`);
    write(join(dist, 'assets', 'blob.wasm'), Buffer.from(`\0\x01${CURSOR_SDK}\xff`, 'latin1'));
    assert.deepEqual(builtOutputProblems([dist]), [
      `${join(dist, 'assets', 'blob.wasm')} holds ${CURSOR_SDK} (its name or its code), which no browser bundle may hold (root AGENTS.md, "Licensing").`,
      `${join(dist, 'assets', 'worker.js')} holds ${CLAUDE_SDK} (its name or its code), which no browser bundle may hold (root AGENTS.md, "Licensing").`,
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
        () => `holds ${CURSOR_SDK} (its name or its code), which no browser bundle may hold`,
      ],
      [
        "an SDK's code in what it would write, with no name",
        `globalThis.sdkCode = ${JSON.stringify(SDK_FINGERPRINTS[CLAUDE_SDK][0])};\n`,
        () => `holds ${CLAUDE_SDK} (its name or its code), which no browser bundle may hold`,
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

/** An SDK's folder, as its own harness has it installed. */
const installedSdk = (sdk) =>
  realpathSync(
    join(
      ROOT,
      'packages',
      SDK_HARNESSES[sdk].replace('@consola/', ''),
      'node_modules',
      ...sdk.split('/'),
    ),
  );

/** The `exports` map of an installed SDK's `package.json`. */
const exportsOf = (sdk) =>
  JSON.parse(readFileSync(join(installedSdk(sdk), 'package.json'), 'utf8')).exports;

/** Every file an `exports` map names, through every condition. */
const exportedFiles = (exports) =>
  typeof exports === 'string' ? [exports] : Object.values(exports ?? {}).flatMap(exportedFiles);

/** The Claude Agent SDK's browser entry, which never writes the SDK's name. */
const CLAUDE_BROWSER_FILE = join(
  installedSdk(CLAUDE_SDK),
  exportsOf(CLAUDE_SDK)['./browser'].default,
);

/** Every file under `folder`, recursively, by its full path. */
const filesIn = (folder) =>
  readdirSync(folder, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => join(entry.parentPath, entry.name));

describe('an SDK whose name is gone', () => {
  test('each JavaScript entry point of each installed SDK holds one of its fingerprints', () => {
    for (const [sdk, prints] of Object.entries(SDK_FINGERPRINTS)) {
      const files = [...new Set(exportedFiles(exportsOf(sdk)))].filter((file) =>
        /\.[cm]?js$/.test(file),
      );
      assert.ok(files.length > 0, sdk);
      for (const file of files) {
        const text = readFileSync(join(installedSdk(sdk), file), 'latin1');
        assert.ok(
          prints.some((print) => text.includes(print)),
          `${sdk}'s ${file} holds none of SDK_FINGERPRINTS: add a string literal its code holds.`,
        );
      }
    }
  });

  test("a copy of an SDK's file under another name, as in public/, is found by its code", () => {
    const dist = folder();
    write(join(dist, 'index.html'), '<script type="module" src="vendor/agent.js"></script>');
    const copy = write(join(dist, 'vendor', 'agent.js'), '');
    copyFileSync(CLAUDE_BROWSER_FILE, copy);
    assert.equal(readFileSync(copy, 'latin1').includes(CLAUDE_SDK), false);
    assert.deepEqual(builtOutputProblems([dist]), [
      `${copy} holds ${CLAUDE_SDK} (its name or its code), which no browser bundle may hold (root AGENTS.md, "Licensing").`,
    ]);
  });

  test("the Claude Agent SDK's browser entry, bundled and minified with no guard, is found by its code", async () => {
    const out = folder();
    const entry = write(
      join(out, 'entry.js'),
      `import { query } from ${JSON.stringify(CLAUDE_BROWSER_FILE)};\nglobalThis.query = query;\n`,
    );
    const { build } = await viteOf('apps/cloud-web');
    const settings = { configFile: false, root: out, logLevel: 'silent' };
    const options = { minify: true, rollupOptions: { input: entry } };
    const found = new RegExp(`holds ${escapeRegExp(CLAUDE_SDK)} \\(its name or its code\\)`);

    // The guard's check of what a build writes fails it, naming the chunk.
    const outputCheck = {
      name: 'output-check',
      generateBundle: browserBundleGuard().generateBundle,
    };
    await assert.rejects(
      build({ ...settings, plugins: [outputCheck], build: { ...options, write: false } }),
      (error) => {
        assert.match(String(error?.message), found);
        return true;
      },
    );

    // Written with no check at all, no file names the SDK, and CI's reading of the folder finds it.
    const dist = join(out, 'dist');
    await build({ ...settings, build: { ...options, outDir: dist } });
    for (const file of filesIn(dist)) {
      assert.equal(readFileSync(file, 'latin1').includes(CLAUDE_SDK), false, file);
    }
    const problems = builtOutputProblems([dist]);
    assert.ok(problems.length > 0, 'the bundle was not found');
    for (const problem of problems) assert.match(problem, found);
  });
});

function escapeRegExp(text) {
  return text.replaceAll(/[.*+?^${}()|[\]\\]/g, String.raw`\$&`);
}
