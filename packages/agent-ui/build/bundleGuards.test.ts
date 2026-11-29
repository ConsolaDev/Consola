// @effect-diagnostics nodeBuiltinImport:off - A build test: it writes a fixture and builds it.
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'vite-plus';
import { afterAll, describe, expect, it } from 'vite-plus/test';
import {
  copiedNoticesFor,
  ENTRY_MARK,
  HARNESS_CLIENT_ENTRIES,
  harnessImportAllowed,
  isCopiedT3Package,
  noticesFor,
  orchestrationImportAllowed,
  packageDirOf,
  refusedHarnessFile,
  refusedOrchestrationFile,
  clientFilesIn,
  renderNotices,
  sameTextAs,
  serverSdkGuard,
} from './bundleGuards.ts';
import { problemsIn } from './checkNotices.ts';
import { T3_APP_VERSION } from './t3Version.ts';

const root = mkdtempSync(join(tmpdir(), 'agent-ui-guards-'));
afterAll(() => rmSync(root, { recursive: true, force: true }));

/** The package's own Vite config: the guard is tested where the package's build puts it. */
const PACKAGE_CONFIG = fileURLToPath(new URL('../vite.config.ts', import.meta.url));

/** A marker in every fake SDK module, so a build that let one through shows it. */
const FAKE_SDK = 'FAKE_SERVER_SDK_MODULE';

/** Writes a package into the fixture's `node_modules`, with an MIT licence and its files. */
const fixturePackage = (name: string, files: Record<string, string>) => {
  const dir = join(root, 'node_modules', name);
  mkdirSync(dir, { recursive: true });
  writeFileSync(
    join(dir, 'package.json'),
    JSON.stringify({ name, version: '1.0.0', main: 'index.js', type: 'module', license: 'MIT' }),
  );
  writeFileSync(join(dir, 'LICENSE'), `MIT License\n\nCopyright (c) Sprocket\n`);
  for (const [file, text] of Object.entries(files)) writeFileSync(join(dir, file), text);
  return dir;
};

// Both SDKs are installed, so Vite's resolver finds them: a guard that runs after it is never
// asked, and the build bundles the fake (the guard's first placement, in
// `build.rolldownOptions.plugins`, did exactly that).
fixturePackage('@cursor/sdk', {
  'index.js': `export const sdk = '${FAKE_SDK}';\n`,
  'something.js': `export const sdk = '${FAKE_SDK}';\n`,
});
fixturePackage('@anthropic-ai/claude-agent-sdk', {
  'index.js': `export const sdk = '${FAKE_SDK}';\n`,
  'sdk.mjs': `export const sdk = '${FAKE_SDK}';\n`,
});
const sdkUser = fixturePackage('sdk-user', {
  'index.js': "export { sdk } from '@cursor/sdk';\n",
});

/** Builds `entry` as the package builds its library: its own config, with only the entry changed. */
const buildAsThePackage = (entry: string) =>
  build({
    configFile: PACKAGE_CONFIG,
    root,
    logLevel: 'silent',
    build: { write: false, lib: { entry } },
  });

/** Whatever a build that succeeded wrote, as text. */
const writtenText = (output: Awaited<ReturnType<typeof build>>): string =>
  (Array.isArray(output) ? output : [output])
    .flatMap((result) => ('output' in result ? result.output : []))
    .map((file) =>
      'code' in file ? file.code : typeof file.source === 'string' ? file.source : '',
    )
    .join('\n');

const escaped = (text: string) => text.replaceAll(/[.*+?^${}()|[\]\\]/g, String.raw`\$&`);

/** Fails unless the build is refused for `importer`'s import of `source`. */
const refusedNaming = async (entry: string, importer: string, source: string) => {
  let output: Awaited<ReturnType<typeof build>>;
  try {
    output = await buildAsThePackage(entry);
  } catch (error) {
    expect(String(error instanceof Error ? error.message : error)).toMatch(
      new RegExp(`${escaped(importer)} imports ${escaped(source)}`),
    );
    return;
  }
  throw new Error(
    `the build of ${entry} succeeded; the bundle ${
      writtenText(output).includes(FAKE_SDK) ? 'holds' : 'does not hold'
    } the fake ${source}`,
  );
};

/** Builds through the whole package config, several times over on a loaded machine. */
const BUILD_TIMEOUT = 120_000;

describe('serverSdkGuard, in the package build', () => {
  for (const source of [
    '@cursor/sdk',
    '@cursor/sdk/something',
    '@anthropic-ai/claude-agent-sdk',
    '@anthropic-ai/claude-agent-sdk/sdk.mjs',
  ]) {
    it(`fails a build whose file imports ${source}, naming the file`, {
      timeout: BUILD_TIMEOUT,
    }, async () => {
      const entry = join(root, `import-${source.replaceAll(/\W/g, '-')}.ts`);
      writeFileSync(entry, `import * as sdk from '${source}';\nexport default sdk;\n`);
      await refusedNaming(entry, entry, source);
    });
  }

  it('fails a build whose dependency imports the SDK, naming the dependency', {
    timeout: BUILD_TIMEOUT,
  }, async () => {
    const entry = join(root, 'via-dependency.ts');
    writeFileSync(entry, "export { sdk } from 'sdk-user';\n");
    await refusedNaming(entry, join(sdkUser, 'index.js'), '@cursor/sdk');
  });

  it('fails a build whose file imports the SDK dynamically', {
    timeout: BUILD_TIMEOUT,
  }, async () => {
    const entry = join(root, 'dynamic.ts');
    writeFileSync(entry, "export const load = () => import('@anthropic-ai/claude-agent-sdk');\n");
    await refusedNaming(entry, entry, '@anthropic-ai/claude-agent-sdk');
  });

  it('fails a build whose worker imports the SDK, naming the worker', {
    timeout: BUILD_TIMEOUT,
  }, async () => {
    const worker = join(root, 'sdk.worker.ts');
    writeFileSync(worker, "import { sdk } from '@cursor/sdk';\nself.postMessage(sdk);\n");
    const entry = join(root, 'with-worker.ts');
    writeFileSync(
      entry,
      "export const start = () => new Worker(new URL('./sdk.worker.ts', import.meta.url), { type: 'module' });\n",
    );
    await refusedNaming(entry, worker, '@cursor/sdk');
  });

  // Every entry of a harness package but its client side (harness-core's contract side, any other
  // harness's `client` and `settings`): its `server` entries, and the others, a test kit included.
  for (const source of [
    '@consola/harness-core/server/HostProcess',
    '@consola/harness-core/server/shell',
    '@consola/harness-cursor/server',
    '@consola/harness-muse/testing',
    '@consola/harness-opencode/server',
    '@consola/harness-opencode/server/OpenCodeRuntime',
    '@consola/harness-opencode/testing',
    '@consola/harness-pi/server/usage',
    '@consola/harness-testing/fakeCli',
    '@consola/harness-testing/TestProviderHost',
    '@consola/harness-testing/symlinks',
  ]) {
    it(`fails a build whose file imports a harness's Node side (${source})`, {
      timeout: BUILD_TIMEOUT,
    }, async () => {
      const entry = join(root, `import-${source.replaceAll(/\W/g, '-')}.ts`);
      writeFileSync(entry, `import * as node from '${source}';\nexport default node;\n`);
      await refusedNaming(entry, entry, source);
    });
  }

  // The same files reached by a path, which no package name shows: refused as the build loads them.
  const packages = fileURLToPath(new URL('../../', import.meta.url));
  for (const [spelling, file] of [
    ['an absolute path', join(packages, 'harness-pi', 'src', 'server', 'usage.ts')],
    ['an absolute path', join(packages, 'harness-opencode', 'src', 'testing.ts')],
    ['a relative path', join(packages, 'harness-core', 'src', 'server', 'HostProcess.ts')],
    ['an absolute path', join(packages, 'harness-testing', 'src', 'replayGate.ts')],
    // A sibling of a client file that no client file reaches: Cursor's usage limits read its usage
    // windows, which its client re-exports, but are its Node side.
    ['an absolute path', join(packages, 'harness-cursor', 'src', 'server', 'usageLimits.ts')],
    // A sibling of Claude's client files that no client entry reaches.
    ['a relative path', join(packages, 'harness-claude', 'src', 'server.ts')],
  ] as const) {
    it(`fails a build whose file imports a harness's Node side by ${spelling} (${file})`, {
      timeout: BUILD_TIMEOUT,
    }, async () => {
      const entry = join(root, `path-${file.replaceAll(/\W/g, '-')}.ts`);
      // From where the build sees the entry: the temporary folder's real path (macOS's `/var` is
      // `/private/var`).
      const specifier =
        spelling === 'a relative path'
          ? relative(realpathSync(root), file).split(sep).join('/')
          : file;
      writeFileSync(entry, `import * as node from '${specifier}';\nexport default node;\n`);
      await refusedNaming(entry, entry, file);
    });
  }

  // t3's orchestration is Node code throughout: refused by any entry, and by a path into it.
  for (const [spelling, source] of [
    ['its name', '@consola/orchestration/orchestration-v2/Orchestrator.ts'],
    ['its name', '@consola/orchestration/testing'],
    ['an absolute path', join(packages, 'orchestration', 'src', 'serverSettings.ts')],
  ] as const) {
    it(`fails a build whose file imports t3's orchestration by ${spelling} (${source})`, {
      timeout: BUILD_TIMEOUT,
    }, async () => {
      const entry = join(root, `orchestration-${source.replaceAll(/\W/g, '-')}.ts`);
      writeFileSync(entry, `import * as node from '${source}';\nexport default node;\n`);
      await refusedNaming(entry, entry, source);
    });
  }

  it('refuses the orchestration by every entry and every file, and nothing beside it', () => {
    for (const source of [
      '@consola/orchestration',
      '@consola/orchestration/testing',
      '@consola/orchestration/provider/ProviderSettingsCatalog.ts',
    ]) {
      expect(orchestrationImportAllowed(source), source).toBe(false);
    }
    for (const source of ['@consola/orchestration-ui', '@consola/conversation', 'orchestration']) {
      expect(orchestrationImportAllowed(source), source).toBe(true);
    }
    for (const id of [
      join(packages, 'orchestration', 'src', 'orchestration-v2', 'Orchestrator.ts'),
      `${join(packages, 'orchestration', 'src', 'config.ts')}?v=1`,
      join(packages, 'orchestration', 'package.json'),
    ]) {
      expect(refusedOrchestrationFile(id), id).toBe(true);
    }
    for (const id of [
      join(packages, 'conversation', 'src', 'orchestrationV2.ts'),
      join(packages, 'orchestration-ui', 'src', 'index.ts'),
      join(packages, 'orchestration'),
      '\0virtual:module',
    ]) {
      expect(refusedOrchestrationFile(id), id).toBe(false);
    }
    const resolveId = serverSdkGuard().resolveId as (source: string, importer?: string) => null;
    expect(() => resolveId('@consola/orchestration/config.ts', 'entry.ts')).toThrow(
      "entry.ts imports @consola/orchestration/config.ts. t3's orchestration",
    );
  });

  it("lets a build reach, by a path too, a file a client entry reaches (Cursor's usage windows)", {
    timeout: BUILD_TIMEOUT,
  }, async () => {
    const file = join(packages, 'harness-cursor', 'src', 'usageWindows.ts');
    const entry = join(root, 'path-to-usage-windows.ts');
    writeFileSync(entry, `export { CURSOR_USAGE_WINDOWS } from '${file}';\n`);
    expect(writtenText(await buildAsThePackage(entry))).toContain('Cursor Models');
  });

  it("counts as a harness's client files its client entries' targets and what they import", () => {
    const dir = join(root, 'harness-sprocket');
    const files = {
      'package.json': JSON.stringify({
        name: '@consola/harness-sprocket',
        exports: {
          './client': { types: './src/client.ts', import: './src/client.ts' },
          './settings': './src/settings.ts',
          './server': { import: './src/server.ts' },
        },
      }),
      'src/client.ts': [
        "export { WINDOWS } from './windows.ts';",
        "import { Settings } from './settings.ts';",
        "import type { OnlyAType } from './server/types.ts';",
        "export const later = () => import('./lazy');",
        "export * from './missing.ts';",
      ].join('\n'),
      'src/windows.ts': "import { deep } from './nested/deep.ts';\nexport const WINDOWS = [deep];",
      'src/nested/deep.ts': 'export const deep = 1;',
      'src/lazy.ts': 'export const lazy = 1;',
      'src/settings.ts': [
        "export type { Other } from './server/other.ts';",
        "import '../outside.ts';",
        'export const Settings = 1;',
      ].join('\n'),
      'src/server.ts': "export * from './server/types.ts';",
      'src/server/types.ts': 'export type OnlyAType = 1;',
      'src/server/other.ts': 'export type Other = 1;',
      'src/unreached.ts': 'export const unreached = 1;',
    } satisfies Record<string, string>;
    for (const [file, text] of Object.entries(files)) {
      mkdirSync(join(dir, file, '..'), { recursive: true });
      writeFileSync(join(dir, file), text);
    }
    // A sibling a client file re-exports or loads is in; a type-only import, the Node side, a
    // file nothing reaches, an import that leaves `src/` and one that names no file are not.
    expect([...clientFilesIn(dir)].sort()).toEqual([
      'client',
      'lazy',
      'nested/deep',
      'settings',
      'windows',
    ]);
  });

  it("lets a browser import harness-core's contract side and a harness's client entries alone", () => {
    expect(HARNESS_CLIENT_ENTRIES).toEqual(['client', 'settings']);
    for (const source of [
      '@consola/harness-core',
      '@consola/harness-core/client',
      '@consola/harness-core/modelShortName',
      '@consola/harness-core/shared/model',
      '@consola/harness-codex/client',
      '@consola/harness-codex/settings',
      '@consola/harness-opencode/client',
      '@consola/harness-opencode/settings',
      '@consola/harness-pi/client',
      '@consola/harness-pi/settings',
      '@consola/harness-claude/client',
      '@consola/harness-claude/settings',
      '@consola/harness-grok/client',
      '@consola/harness-acp-registry/settings',
      '@consola/conversation/mcpApp',
      // The headless client (42.24) is no harness package: a browser may hold it whole.
      '@consola/conversation-client/connection',
      '@consola/conversation-client/work-log/presentation',
      'effect/Schema',
    ]) {
      expect(harnessImportAllowed(source), source).toBe(true);
    }
    for (const source of [
      '@consola/harness-core/server/driver',
      '@consola/harness-core/shared/',
      '@consola/harness-core/settings',
      '@consola/harness-codex/server',
      '@consola/harness-codex/testing',
      '@consola/harness-opencode',
      '@consola/harness-opencode/testing',
      '@consola/harness-opencode/server/v2/OpenCode2Client',
      '@consola/harness-pi/server',
      '@consola/harness-pi/src/client.ts',
      '@consola/harness-grok/server/usage',
      '@consola/harness-kiro/testing',
      '@consola/harness-claude/server',
      '@consola/harness-claude/testing',
      '@consola/harness-claude/claudeCompaction',
      '@consola/harness-acp-registry/server/AcpRegistrySupport',
      '@consola/harness-acp/server/adapter',
      '@consola/harness-testing/replayWorkspace',
      '@consola/harness-testing/gitRepositoryEnv',
      // The test kit has no client side: a client-named entry of it would be Node code too.
      '@consola/harness-testing/client',
      '@consola/harness-testing/settings',
      '@consola/harness-acp/client/x',
    ]) {
      expect(harnessImportAllowed(source), source).toBe(false);
    }
  });

  it("refuses a harness's file by where it is: a file of a client entry is the only one let in", () => {
    const at = (name: string, ...file: string[]) => join(packages, name, 'src', ...file);
    for (const id of [
      at('harness-core', 'client.ts'),
      at('harness-core', 'shared', 'model.ts'),
      at('harness-codex', 'client.ts'),
      at('harness-codex', 'settings.ts'),
      at('harness-opencode', 'client.ts'),
      `${at('harness-opencode', 'settings.ts')}?v=1`,
      at('harness-pi', 'client.ts'),
      at('harness-pi', 'settings.ts'),
      at('harness-fx', 'client.ts'),
      at('harness-acp-registry', 'settings.ts'),
      // Cursor's client re-exports its usage windows, a file of their own.
      at('harness-cursor', 'client.ts'),
      at('harness-cursor', 'usageWindows.ts'),
      at('harness-cursor', 'settings.ts'),
      at('harness-muse', 'client.ts'),
      // Claude's client reads its compaction words, a file of their own.
      at('harness-claude', 'client.ts'),
      at('harness-claude', 'claudeCompaction.ts'),
      at('harness-claude', 'settings.ts'),
      join(packages, 'conversation', 'src', 'orchestrationV2.ts'),
      join(packages, 'conversation-client', 'src', 'connection', 'supervisor.ts'),
      join(packages, 'conversation-client', 'src', 'providerClients.ts'),
      join(packages, 'harness-pi', 'package.json'),
      '\0virtual:module',
    ]) {
      expect(refusedHarnessFile(id), id).toBe(false);
    }
    for (const id of [
      at('harness-core', 'server', 'HostProcess.ts'),
      at('harness-core', 'testing', 'gitEnv.ts'),
      at('harness-core', 'model.test.ts'),
      at('harness-codex', 'server', 'CodexAdapterV2.ts'),
      at('harness-codex', 'testing.ts'),
      at('harness-opencode', 'server.ts'),
      at('harness-opencode', 'testing.ts'),
      at('harness-opencode', 'server', 'v2', 'adapter.ts'),
      at('harness-pi', 'server', 'usage.ts'),
      at('harness-grok', 'server', 'xaiAcpExtension.ts'),
      at('harness-kiro', 'testing.ts'),
      at('harness-acp', 'server', 'adapter.ts'),
      at('harness-cursor', 'server', 'sdk.ts'),
      at('harness-cursor', 'server', 'usageLimits.ts'),
      at('harness-cursor', 'server.ts'),
      at('harness-cursor', 'testing.ts'),
      at('harness-muse', 'server', 'adapter.ts'),
      at('harness-claude', 'server.ts'),
      at('harness-claude', 'testing.ts'),
      at('harness-claude', 'server', 'ClaudeAdapterV2.ts'),
      at('harness-claude', 'server', 'ClaudeAdapterV2.testkit.ts'),
      at('harness-claude', 'boundary.test.ts'),
      at('harness-testing', 'fakeCli.ts'),
      at('harness-testing', 'client.ts'),
      at('harness-testing', 'symlinks.ts'),
    ]) {
      expect(refusedHarnessFile(id), id).toBe(true);
    }
  });

  it("lets every harness's contract side through, and refuses its Node side, as it resolves", () => {
    const resolveId = serverSdkGuard().resolveId as (source: string, importer?: string) => null;
    for (const source of [
      '@consola/harness-core',
      '@consola/harness-core/client',
      '@consola/harness-core/shared/model',
      '@consola/harness-cursor/client',
      '@consola/harness-cursor/settings',
      '@consola/harness-muse/client',
    ]) {
      expect(resolveId(source), source).toBeNull();
    }
    for (const source of [
      '@consola/harness-core/server',
      '@consola/harness-cursor/server/CursorSdk',
      '@consola/harness-cursor/testing',
      '@consola/harness-muse/server/usage',
    ]) {
      expect(() => resolveId(source, 'entry.ts'), source).toThrow(`entry.ts imports ${source}`);
    }
  });

  it('lets a build with no such import through', { timeout: BUILD_TIMEOUT }, async () => {
    const entry = join(root, 'fine.ts');
    writeFileSync(entry, "export const fine = '@cursor/sdk-is-only-text';\n");
    expect(writtenText(await buildAsThePackage(entry))).toContain('@cursor/sdk-is-only-text');
  });
});

describe('third-party notices', () => {
  const dependency = (name: string, files: Record<string, string>) => {
    const dir = join(root, 'proj', 'node_modules', name);
    mkdirSync(dir, { recursive: true });
    for (const [file, text] of Object.entries(files)) {
      mkdirSync(join(dir, file, '..'), { recursive: true });
      writeFileSync(join(dir, file), text);
    }
    return dir;
  };
  const manifest = (name: string, license?: string, extra: Record<string, unknown> = {}) =>
    JSON.stringify({
      name,
      version: '1.2.3',
      ...(license === undefined ? {} : { license }),
      ...extra,
    });

  /** t3code's packages, copied into `vendor/t3code`, and t3's own notice there. */
  const T3_TREE = fileURLToPath(new URL('../../../vendor/t3code/', import.meta.url));
  const T3_LICENSE = readFileSync(join(T3_TREE, 'LICENSE'), 'utf8').trim();
  /** This package's own sources, where t3's web app is copied (`src/t3/`). */
  const OWN_SOURCES = fileURLToPath(new URL('../src/', import.meta.url));

  it('finds the package a module belongs to, scoped, pnpm-nested and copied from t3code', () => {
    expect(packageDirOf('/a/node_modules/.pnpm/x@1/node_modules/@s/pkg/dist/i.js?v=1')).toBe(
      '/a/node_modules/.pnpm/x@1/node_modules/@s/pkg',
    );
    expect(packageDirOf('/a/node_modules/pkg/index.js')).toBe('/a/node_modules/pkg');
    expect(packageDirOf('/r/vendor/t3code/packages/contracts/src/index.ts')).toBe(
      '/r/vendor/t3code/packages/contracts',
    );
    expect(packageDirOf('/r/vendor/t3code/packages/shared/node_modules/effect/dist/index.js')).toBe(
      '/r/vendor/t3code/packages/shared/node_modules/effect',
    );
    expect(packageDirOf('/a/src/own.ts')).toBeNull();
    expect(packageDirOf('\0virtual')).toBeNull();
  });

  it("finds the repository's own packages by their real path, never this one", () => {
    const packages = fileURLToPath(new URL('../../', import.meta.url));
    expect(packageDirOf(join(packages, 'conversation', 'src', 'orchestrationV2.ts'))).toBe(
      join(packages, 'conversation'),
    );
    expect(packageDirOf(join(OWN_SOURCES, 'AgentChat.tsx'))).toBeNull();
    expect(packageDirOf(join(OWN_SOURCES, 't3', 'components', 'ChatView.tsx'))).toBeNull();
  });

  it("gives a fork of t3code's code its own entry, under t3's notice", () => {
    const packages = fileURLToPath(new URL('../../', import.meta.url));
    const [conversation, harnessCore, harnessOpenCode, harnessPi] = noticesFor([
      join(packages, 'conversation'),
      join(packages, 'harness-core'),
      join(packages, 'harness-opencode'),
      join(packages, 'harness-pi'),
    ]);
    expect([conversation?.name, conversation?.license, conversation?.text]).toEqual([
      '@consola/conversation',
      'MIT',
      T3_LICENSE,
    ]);
    expect([harnessCore?.name, harnessCore?.license, harnessCore?.text]).toEqual([
      '@consola/harness-core',
      'MIT',
      T3_LICENSE,
    ]);
    expect([harnessOpenCode?.name, harnessOpenCode?.license, harnessOpenCode?.text]).toEqual([
      '@consola/harness-opencode',
      'MIT',
      T3_LICENSE,
    ]);
    expect([harnessPi?.name, harnessPi?.license, harnessPi?.text]).toEqual([
      '@consola/harness-pi',
      'MIT',
      T3_LICENSE,
    ]);
  });

  /** A licence's terms, long enough to be one (`MIN_LICENSE_TEXT`). */
  const terms = 'Permission is hereby granted, free of charge. '.repeat(6);

  it("carries every package's own licence text, permissive or not", () => {
    const mitText = `MIT License\n\nCopyright (c) 2020 Acme\n\n${terms}`;
    const lgplText = `GNU LESSER GENERAL PUBLIC LICENSE\n\n${terms}`;
    const mit = dependency('mit-pkg', {
      'package.json': manifest('mit-pkg', 'MIT'),
      LICENSE: mitText,
    });
    const lgpl = dependency('lgpl-pkg', {
      'package.json': manifest('lgpl-pkg', 'LGPL-3.0'),
      'COPYING.LESSER': lgplText,
    });
    const notices = noticesFor([mit, lgpl]);
    expect(notices.map((n) => [n.name, n.license, n.text])).toEqual([
      ['lgpl-pkg', 'LGPL-3.0', lgplText.trim()],
      ['mit-pkg', 'MIT', mitText.trim()],
    ]);
    expect(renderNotices(notices)).toContain('Copyright (c) 2020 Acme');
  });

  it('fails on a licence file too short to be a licence', () => {
    const pointer = dependency('pointer-pkg', {
      'package.json': manifest('pointer-pkg', 'MIT'),
      LICENSE: 'MIT, see the readme.',
    });
    expect(() => noticesFor([pointer])).toThrow(
      /pointer-pkg@1.2.3's licence text is 20 characters, too short to be one/,
    );
  });

  it("falls back to the licence's SPDX text, with the copyright its readme or author names", () => {
    const readme = dependency('readme-mit', {
      'package.json': manifest('readme-mit', 'MIT', { author: 'Someone Else' }),
      'README.md': '# readme-mit\n\n## License\n\nCopyright (c) 2010-2016 Sprocket Works\n',
    });
    const author = dependency('author-isc', {
      'package.json': manifest('author-isc', 'ISC', { author: { name: 'Acme Tools' } }),
    });
    const [isc, mit] = noticesFor([readme, author]);
    expect(mit?.text).toContain('Copyright (c) 2010-2016 Sprocket Works');
    expect(mit?.text).toContain('Permission is hereby granted, free of charge');
    expect(isc?.text).toContain('Copyright (c) Acme Tools');
    expect(isc?.text).toContain('Permission to use, copy, modify, and/or distribute');
  });

  it('fails on a package with no licence text and no SPDX text to fall back to, or no holder', () => {
    const apache = dependency('bare-apache', {
      'package.json': manifest('bare-apache', 'Apache-2.0', { author: 'Acme' }),
    });
    const anonymous = dependency('bare-mit', { 'package.json': manifest('bare-mit', 'MIT') });
    expect(() => noticesFor([apache])).toThrow(
      /bare-apache@1.2.3 is Apache-2.0, ships no licence text/,
    );
    expect(() => noticesFor([anonymous])).toThrow(
      /bare-mit@1.2.3 ships no licence text and names no copyright holder/,
    );
  });

  it("takes only t3code's package folders as its copied packages, not what they install", () => {
    expect(isCopiedT3Package('/r/vendor/t3code/packages/contracts')).toBe(true);
    expect(isCopiedT3Package('/r/vendor/t3code/packages/shared/node_modules/effect')).toBe(false);
    expect(isCopiedT3Package('/r/vendor/t3code/node_modules/.pnpm/x@1/node_modules/x')).toBe(false);
    expect(isCopiedT3Package('/r/node_modules/react')).toBe(false);
  });

  it("gives t3code's copied packages t3's notice and version", () => {
    const notices = noticesFor([
      join(T3_TREE, 'packages', 'client-runtime'),
      join(T3_TREE, 'packages', 'contracts'),
    ]);
    const runtime = notices.find((n) => n.name === '@t3tools/client-runtime');
    const contracts = notices.find((n) => n.name === '@t3tools/contracts');
    expect([contracts?.name, contracts?.license, contracts?.text]).toEqual([
      '@t3tools/contracts',
      'MIT',
      T3_LICENSE,
    ]);
    expect([runtime?.name, runtime?.version, runtime?.text]).toEqual([
      '@t3tools/client-runtime',
      T3_APP_VERSION,
      T3_LICENSE,
    ]);
  });

  it("lists t3's copied code and the third-party files bundled from its copy", () => {
    const notices = copiedNoticesFor([
      join(OWN_SOURCES, 't3/components/ChatView.tsx'),
      `${join(OWN_SOURCES, 't3/terminal/ghostty/vendor/ghostty-vt.wasm')}?url`,
      `${join(OWN_SOURCES, 't3/terminal/ghostty/fonts/SymbolsNerdFontMono-Regular.woff2')}?url`,
      join(OWN_SOURCES, 'AgentChat.tsx'),
    ]);
    expect(notices.map((n) => [n.name, n.license])).toEqual([
      ["Ghostty's libghostty-vt", 'MIT'],
      ['Symbols Nerd Font Mono', 'MIT'],
      ['t3code', 'MIT'],
    ]);
    const [ghostty, font, t3] = notices;
    expect(ghostty?.text).toContain('Copyright (c) 2024 Mitchell Hashimoto, Ghostty contributors');
    expect(font?.text).toContain('Copyright (c) 2014 Ryan L McIntyre');
    expect(t3?.text).toBe(T3_LICENSE);
  });

  it("fails on a file from t3's copy that is neither t3's code nor a known third-party file", () => {
    expect(() =>
      copiedNoticesFor([`${join(OWN_SOURCES, 't3/terminal/sprocket.wasm')}?url`]),
    ).toThrow(
      /t3\/terminal\/sprocket\.wasm is bundled from t3's copy, and its licence is not known/,
    );
  });

  it('fails on an unknown licence', () => {
    const none = dependency('no-license', { 'package.json': manifest('no-license') });
    expect(() => noticesFor([none])).toThrow(/no-license@1.2.3 declares no known licence/);
  });

  it("includes an OFL package's LICENSES folder", () => {
    const fonts = dependency('fonts-pkg', {
      'package.json': manifest('fonts-pkg', '(Apache-2.0 AND OFL-1.1)'),
      LICENSE: `Apache License\n\n${terms}`,
      'LICENSES/OFL-A.txt': 'SIL OPEN FONT LICENSE A',
    });
    const [notice] = noticesFor([fonts]);
    expect(notice?.text).toContain('SIL OPEN FONT LICENSE A');
  });

  it('writes a text shared by several packages once, and points the others at it', () => {
    const text = `Apache License\n${'Version 2.0 '.repeat(30)}`.trim();
    const notices = noticesFor([
      dependency('apache-a', { 'package.json': manifest('apache-a', 'Apache-2.0'), LICENSE: text }),
      dependency('apache-b', { 'package.json': manifest('apache-b', 'Apache-2.0'), LICENSE: text }),
    ]);
    const rendered = renderNotices(notices);
    expect(rendered.split(text)).toHaveLength(2);
    expect(rendered).toContain(sameTextAs('apache-a@1.2.3'));
  });
});

describe('checkNotices', () => {
  const long = 'x'.repeat(300);
  const entry = (name: string, license: string, text = '') =>
    `${ENTRY_MARK}${name}\nLicense: ${license}\n${text}\n`;
  const whole =
    entry('heic-to@1.0.0', 'LGPL-3.0', `GNU LESSER GENERAL PUBLIC LICENSE ${long}`) +
    entry(
      '@betteroffice/fonts@1.0.0',
      '(Apache-2.0 AND OFL-1.1)',
      `SIL OPEN FONT LICENSE ${long}`,
    ) +
    entry('t3code@0.1.11', 'MIT', `MIT License ${long}`) +
    entry('lru_map@0.4.1', 'MIT', `MIT License ${long}`);

  it('accepts a whole file', () => {
    expect(problemsIn(whole)).toEqual([]);
  });

  it('fails an LGPL entry without its text', () => {
    const broken = whole.replace(`GNU LESSER GENERAL PUBLIC LICENSE ${long}`, '');
    expect(problemsIn(broken)).toContain(
      'heic-to@1.0.0 is LGPL-3.0 and its entry has no licence text.',
    );
  });

  it('fails a permissive entry without its text, or with only its name', () => {
    expect(problemsIn(whole + entry('saxes@6.0.0', 'ISC'))).toContain(
      'saxes@6.0.0 is ISC and its entry has no licence text.',
    );
    expect(problemsIn(whole + entry('tiny@1.0.0', 'MIT', 'MIT'))).toContain(
      'tiny@1.0.0 is MIT and its entry has no licence text.',
    );
  });

  it('accepts an entry that points at an earlier one with the same text, and only then', () => {
    expect(problemsIn(whole + entry('same@1.0.0', 'MIT', sameTextAs('lru_map@0.4.1')))).toEqual([]);
    expect(problemsIn(whole + entry('lost@1.0.0', 'MIT', sameTextAs('nowhere@1.0.0')))).toContain(
      'lost@1.0.0 is MIT and its entry has no licence text.',
    );
  });

  it('fails an unknown licence', () => {
    expect(problemsIn(whole + entry('mystery@1.0.0', 'UNKNOWN'))).toContain(
      'mystery@1.0.0 has no known licence.',
    );
  });

  it("fails when heic-to or t3code's own notice is not listed", () => {
    expect(
      problemsIn(
        entry('@betteroffice/fonts@1.0.0', 'OFL-1.1', `SIL OPEN FONT LICENSE ${long}`) +
          entry('t3code@0.1.11', 'MIT', `MIT License ${long}`),
      ),
    ).toContain('heic-to is bundled but not listed.');
    expect(problemsIn(whole.replace(/t3code@0\.1\.11/, 'other@1.0.0'))).toContain(
      't3code is bundled but not listed.',
    );
  });
});
