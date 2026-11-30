// @effect-diagnostics nodeBuiltinImport:off - The checker reads the source tree from disk.
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { isBuiltin } from 'node:module';
import { join, posix } from 'node:path';
import * as ts from 'typescript';
import { describe, expect, it } from 'vite-plus/test';

/**
 * Keeps the package one harness, Antigravity's, built on the shared ACP adapter, in two sides.
 *
 * - **The client side**: `client.ts` and `settings.ts`, the `client` and `settings` entry points
 *   (Antigravity's label and settings form), which a browser reads (`conversation-client`, 42.24,
 *   and today t3's `client-runtime`, in `@consola/agent-ui`'s bundle). A file there imports only
 *   `@consola/conversation`, harness-core's contract side (its root, `client`, `modelShortName`
 *   and `shared/` entry points, never `server/`), the modules of `effect` it lists
 *   (`CLIENT_EFFECT_MODULES`) and the other client-side file: no `node:` builtin, no other
 *   package, and no global that reaches the machine.
 * - **The server side**: every other source file, the Node half (the driver, the run adapter
 *   over `agy acp`, sign-in, the managed runtime's install, the status probe, skills, the usage
 *   reader and text generation). Among workspace packages it may import `@consola/harness-acp`
 *   (the adapter it builds on) and `@consola/acp-protocol` too, and beyond them any module of
 *   `effect`, Node's builtins by their `node:` names and the three libraries it lists
 *   (`SERVER_LIBRARIES`). Antigravity has no SDK: it speaks ACP to the `agy` CLI.
 *
 * No file, tests included, imports another workspace package than those four, each by its name
 * or an entry point, never a path inside it: no `@t3tools/*` package (t3's contracts or shared),
 * no file of the lifted server (`t3`, or a path into `vendor/t3code`), no other harness. Tests
 * and their kits (`*.test.ts`, `*.testkit.ts`, `testing/`) may also import
 * `@consola/harness-testing`, the package's `devDependencies` and Node's builtins by any name;
 * no file leaves `src/`, and no source file imports test code. Every Effect key it declares
 * starts with the package's name.
 */

const SRC = import.meta.dirname;
const PACKAGE = '@consola/harness-antigravity';

const HARNESS_CORE = '@consola/harness-core';
const CONVERSATION = '@consola/conversation';
const HARNESS_ACP = '@consola/harness-acp';
const ACP_PROTOCOL = '@consola/acp-protocol';
const HARNESS_TESTING = '@consola/harness-testing';
const EFFECT = 'effect';
/** The workspace packages any file may import, by their names or their entry points. */
const WORKSPACE_ALLOWED = [HARNESS_CORE, CONVERSATION, HARNESS_ACP, ACP_PROTOCOL];
/** The workspace packages only the server side (and tests) may import. */
const SERVER_ONLY_WORKSPACE = new Set([HARNESS_ACP, ACP_PROTOCOL]);
/**
 * The libraries the server side imports: `diff` (an edit's location in its file), `proper-lockfile`
 * (the managed runtime's install lock) and `yaml` (a skill's front matter).
 */
const SERVER_LIBRARIES = ['diff', 'proper-lockfile', 'yaml'];
const WORKSPACE_PACKAGES = /^@(consola|t3tools)\//;

/** The files a browser reads: the `client` and `settings` entry points. */
const CLIENT_FILES = ['client.ts', 'settings.ts'];
/**
 * The modules of `effect` the client side may import. Not "any module of `effect`": some do I/O
 * themselves (`effect/http/FetchHttpClient` calls `fetch`, `effect/process/ChildProcess`
 * spawns). Add a module only after reading what it reaches; the test fails on one the side no
 * longer uses.
 */
const CLIENT_EFFECT_MODULES = ['effect/Effect', 'effect/Schema'];

/**
 * Globals that reach the machine or the network without an import, as harness-core's boundary
 * test lists them for its contract side.
 */
const MACHINE_GLOBALS = new Set([
  'process',
  'require',
  'module',
  'exports',
  '__dirname',
  '__filename',
  'Buffer',
  'Deno',
  'Bun',
  'fetch',
  'XMLHttpRequest',
  'WebSocket',
  'EventSource',
  'Worker',
  'SharedWorker',
  'localStorage',
  'sessionStorage',
  'indexedDB',
  'navigator',
  'document',
  'location',
  'crypto',
  'console',
  'setTimeout',
  'setInterval',
  'setImmediate',
  'clearTimeout',
  'clearInterval',
  'clearImmediate',
  'queueMicrotask',
  'requestAnimationFrame',
  'AbortSignal',
  'Date',
  'performance',
  'eval',
  'Function',
  'globalThis',
  'global',
  'window',
  'self',
]);

/** The two services the package declares, under its own name. */
const KEYS = {
  'server/AntigravityInstallation.ts': [`${PACKAGE}/server/AntigravityInstallation`],
  'server/AntigravityUsage.ts': [`${PACKAGE}/server/AntigravityUsage`],
};

const packageJson = JSON.parse(readFileSync(join(SRC, '..', 'package.json'), 'utf8')) as {
  name: string;
  private?: boolean;
  license?: string;
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
  exports: Record<string, { types: string; import: string }>;
};
const DEV_DEPENDENCIES = Object.keys(packageJson.devDependencies ?? {});

const SOURCE_EXTENSION = /\.(?:[cm]?[jt]s|tsx)$/;
/** Test code: a test, a test kit tests import, or what the tests run (`testing/`). */
const isTestCode = (file: string): boolean =>
  /\.(?:test|testkit)\.(?:[cm]?[jt]s|tsx)$/.test(file) ||
  file.startsWith('testing/') ||
  file === 'testing.ts';
const isClientFile = (file: string): boolean => CLIENT_FILES.includes(file);

/** Stand-in for an import whose specifier is not a plain string, which nothing can check. */
const NON_LITERAL = '<non-literal specifier>';
/** Stand-in for `createRequire`, which loads modules this check cannot see. */
const CREATE_REQUIRE = '<createRequire>';

const parse = (source: string, fileName: string): ts.SourceFile =>
  ts.createSourceFile(fileName, source, ts.ScriptTarget.Latest, true);

/**
 * Every module specifier a source file imports, however it spells it: `import`, `import type`,
 * `export … from`, `import x = require()`, `require()`, `require.resolve()`, dynamic `import()`
 * and `typeof import()`. It reads the syntax tree, so comments and strings never count.
 */
function importsOf(source: string, fileName = 'x.ts'): string[] {
  const tree = parse(source, fileName);
  const specifiers: string[] = [];
  const literal = (node: ts.Node | undefined): string =>
    node && ts.isStringLiteralLike(node) ? node.text : NON_LITERAL;

  const visit = (node: ts.Node): void => {
    if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) {
      if (node.moduleSpecifier) specifiers.push(literal(node.moduleSpecifier));
    } else if (ts.isExternalModuleReference(node)) {
      specifiers.push(literal(node.expression));
    } else if (ts.isImportTypeNode(node)) {
      specifiers.push(
        ts.isLiteralTypeNode(node.argument) ? literal(node.argument.literal) : NON_LITERAL,
      );
    } else if (ts.isCallExpression(node)) {
      const callee = node.expression;
      const isRequire = ts.isIdentifier(callee) && callee.text === 'require';
      const isResolve =
        ts.isPropertyAccessExpression(callee) &&
        ts.isIdentifier(callee.expression) &&
        callee.expression.text === 'require' &&
        callee.name.text === 'resolve';
      if (callee.kind === ts.SyntaxKind.ImportKeyword || isRequire || isResolve) {
        specifiers.push(literal(node.arguments[0]));
      }
    } else if (ts.isIdentifier(node) && node.text === 'createRequire') {
      specifiers.push(CREATE_REQUIRE);
    }
    ts.forEachChild(node, visit);
  };
  visit(tree);
  return specifiers;
}

/** Objects whose members are globals, so `globalThis.fetch` refers to `fetch`. */
const GLOBAL_OBJECTS = new Set(['globalThis', 'global', 'window', 'self']);

/**
 * Every name a source file refers to as a value or a type, but a property's or member's own name
 * and a name being declared; a member of `globalThis` (or `global`, `window`, `self`) refers to
 * the global it names. It does not follow scopes. (A shorter form of harness-core's: the client
 * side declares no classes or functions of its own.)
 */
function referencesOf(source: string, fileName = 'x.ts'): string[] {
  const tree = parse(source, fileName);
  const found: string[] = [];
  const isOwnName = (node: ts.Identifier): boolean => {
    const parent = node.parent;
    if (ts.isPropertyAccessExpression(parent)) return parent.name === node;
    if (ts.isQualifiedName(parent)) return parent.right === node;
    if (ts.isImportSpecifier(parent) || ts.isBindingElement(parent)) {
      return parent.name === node || parent.propertyName === node;
    }
    if (
      ts.isPropertyAssignment(parent) ||
      ts.isPropertySignature(parent) ||
      ts.isVariableDeclaration(parent) ||
      ts.isParameter(parent) ||
      ts.isFunctionDeclaration(parent) ||
      ts.isTypeAliasDeclaration(parent) ||
      ts.isImportClause(parent) ||
      ts.isNamespaceImport(parent)
    ) {
      return parent.name === node;
    }
    return false;
  };
  const visit = (node: ts.Node): void => {
    if (ts.isIdentifier(node)) {
      const parent = node.parent;
      const globalMember =
        ts.isPropertyAccessExpression(parent) &&
        parent.name === node &&
        ts.isIdentifier(parent.expression) &&
        GLOBAL_OBJECTS.has(parent.expression.text);
      if (globalMember || !isOwnName(node)) found.push(node.text);
    }
    ts.forEachChild(node, visit);
  };
  visit(tree);
  return found;
}

/**
 * The constructors whose first argument is an Effect key: a service, a reference, a tag, and
 * the middlewares of RPC and HTTP APIs. Spelled `X.Service<A>()("key", …)` (a class) or
 * `X.Reference<A>("key", …)`.
 */
const KEYED =
  /^(Context|ServiceMap|Effect|RpcMiddleware|HttpApiMiddleware)\.(Service|Reference|Tag|Key)$/;

/** Every Effect key a source file declares, as written. */
function effectKeysOf(source: string, fileName = 'x.ts'): string[] {
  const tree = parse(source, fileName);
  const keys: string[] = [];
  const keyed = (callee: ts.Expression): boolean =>
    ts.isPropertyAccessExpression(callee) && KEYED.test(callee.getText(tree));
  const visit = (node: ts.Node): void => {
    if (ts.isCallExpression(node)) {
      const callee = node.expression;
      const declares = keyed(callee) || (ts.isCallExpression(callee) && keyed(callee.expression));
      const first = node.arguments[0];
      if (declares && first !== undefined) {
        keys.push(ts.isStringLiteralLike(first) ? first.text : NON_LITERAL);
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(tree);
  return keys;
}

function packageName(specifier: string): string {
  const parts = specifier.split('/');
  return specifier.startsWith('@') ? parts.slice(0, 2).join('/') : (parts[0] ?? specifier);
}

/** Whether a specifier names a package by its name or an entry point, never a path inside it. */
const isEntryPoint = (specifier: string): boolean =>
  !/\/(src|dist|node_modules)\/|\.[cm]?[jt]sx?$/.test(specifier);

/** harness-core's contract side: its root, `client`, `modelShortName` and `shared/` entries. */
const isHarnessCoreContract = (specifier: string): boolean =>
  specifier === HARNESS_CORE ||
  specifier === `${HARNESS_CORE}/client` ||
  specifier === `${HARNESS_CORE}/modelShortName` ||
  specifier.startsWith(`${HARNESS_CORE}/shared/`);

/** Where a relative specifier leads, relative to `src/` and without its extension. */
const targetOf = (file: string, specifier: string): string =>
  posix.join(posix.dirname(file), specifier).replace(SOURCE_EXTENSION, '');

/**
 * Every way one file breaks the rule: `<file> imports <specifier>`, `<file> uses <global>` or
 * `<file> declares the key <key>`. `file` is relative to `src/`; nothing is read from disk, so a
 * test can feed it any source.
 */
function violationsOf(file: string, source: string): string[] {
  const test = isTestCode(file);
  const client = isClientFile(file);

  const broken = (specifier: string): boolean => {
    if (specifier === NON_LITERAL || specifier === CREATE_REQUIRE) return true;
    if (specifier.startsWith('.')) {
      const target = targetOf(file, specifier);
      if (target === '..' || target.startsWith('../')) return true; // leaves src/
      if (test) return false;
      if (isTestCode(`${target}.ts`)) return true; // test code would ship with the package
      return client && !isClientFile(`${target}.ts`); // a browser reaches no Node code
    }
    const name = packageName(specifier);
    if (WORKSPACE_PACKAGES.test(specifier)) {
      if (!isEntryPoint(specifier)) return true;
      if (name === HARNESS_TESTING) return !test;
      if (!WORKSPACE_ALLOWED.includes(name)) return true;
      if (!client) return false;
      if (SERVER_ONLY_WORKSPACE.has(name)) return true;
      return name === HARNESS_CORE && !isHarnessCoreContract(specifier);
    }
    if (name === EFFECT) return client && !CLIENT_EFFECT_MODULES.includes(specifier);
    if (test) return !isBuiltin(specifier) && !DEV_DEPENDENCIES.includes(name);
    if (client) return true; // no builtin, no other package
    if (SERVER_LIBRARIES.includes(name)) return false;
    return !(specifier.startsWith('node:') && isBuiltin(specifier)); // the server side: Node's own
  };

  const imports = importsOf(source, file)
    .filter(broken)
    .map((specifier) => `${file} imports ${specifier}`);
  const globals = client
    ? [...new Set(referencesOf(source, file).filter((name) => MACHINE_GLOBALS.has(name)))]
    : [];
  const keys = effectKeysOf(source, file)
    .filter((key) => !key.startsWith(`${PACKAGE}/`))
    .map((key) => `${file} declares the key ${key}`);
  return [...imports, ...globals.map((name) => `${file} uses ${name}`), ...keys];
}

/** Every source file under `src/`, relative to it. */
function sourceFiles(dir = ''): string[] {
  return readdirSync(join(SRC, dir), { withFileTypes: true }).flatMap((entry) => {
    const relative = dir === '' ? entry.name : `${dir}/${entry.name}`;
    if (entry.isDirectory()) return sourceFiles(relative);
    return SOURCE_EXTENSION.test(entry.name) && !entry.name.endsWith('.d.ts') ? [relative] : [];
  });
}

/** The source files an entry point loads through relative imports, and every module outside. */
function reachedFrom(entry: string): { files: Set<string>; packages: Set<string> } {
  const files = new Set<string>();
  const packages = new Set<string>();
  const walk = (file: string): void => {
    if (files.has(file)) return;
    files.add(file);
    for (const specifier of importsOf(readFileSync(join(SRC, file), 'utf8'), file)) {
      if (specifier.startsWith('.')) walk(`${targetOf(file, specifier)}.ts`);
      else packages.add(specifier);
    }
  };
  walk(entry);
  return { files, packages };
}

describe("the package is Antigravity's harness, over the shared ACP adapter", () => {
  it('every source file keeps the rule', () => {
    const violations = sourceFiles().flatMap((file) =>
      violationsOf(file, readFileSync(join(SRC, file), 'utf8')),
    );
    expect(violations).toEqual([]);
  });

  it('the checker sees both sides, and the keys the package declares', () => {
    const files = sourceFiles().filter((file) => !isTestCode(file));
    expect(files).toEqual(
      expect.arrayContaining([
        ...CLIENT_FILES,
        'server.ts',
        'server/AntigravityAdapterV2.ts',
        'server/AntigravityDriver.ts',
        'server/AntigravityAcpSupport.ts',
      ]),
    );
    expect(files.filter((file) => !isClientFile(file)).length).toBeGreaterThan(20);
    const keys = Object.fromEntries(
      files
        .map((file) => [file, effectKeysOf(readFileSync(join(SRC, file), 'utf8'), file)] as const)
        .filter(([, declared]) => declared.length > 0),
    );
    expect(keys).toEqual(KEYS);
  });

  it('the server entry point only re-exports the server side', () => {
    const tree = parse(readFileSync(join(SRC, 'server.ts'), 'utf8'), 'server.ts');
    for (const statement of tree.statements) {
      expect(ts.isExportDeclaration(statement), statement.getText(tree)).toBe(true);
      const specifier = (statement as ts.ExportDeclaration).moduleSpecifier;
      expect(specifier && ts.isStringLiteral(specifier) && specifier.text).toMatch(
        /^\.\/server\/[A-Za-z0-9]+\.ts$/,
      );
    }
  });

  it('the client entry points load only the client side, effect, the wire and harness-core’s contract side', () => {
    for (const entry of CLIENT_FILES) {
      const { files, packages } = reachedFrom(entry);
      expect(
        [...files].filter((file) => !isClientFile(file)),
        entry,
      ).toEqual([]);
      expect(
        [...packages].filter(
          (specifier) =>
            !CLIENT_EFFECT_MODULES.includes(specifier) &&
            packageName(specifier) !== CONVERSATION &&
            !isHarnessCoreContract(specifier),
        ),
        entry,
      ).toEqual([]);
    }
  });

  it("the list of effect's modules holds what the client side uses, and no more", () => {
    const imported = new Set(
      CLIENT_FILES.flatMap((file) => importsOf(readFileSync(join(SRC, file), 'utf8'), file)),
    );
    expect(CLIENT_EFFECT_MODULES.filter((module) => !imported.has(module))).toEqual([]);
  });

  it('is private, MIT with t3 notice, and depends on the four workspace packages, effect and its libraries alone', () => {
    expect(packageJson.name).toBe(PACKAGE);
    expect(packageJson.private).toBe(true);
    expect(packageJson.license).toBe('MIT');
    expect(readFileSync(join(SRC, '..', 'LICENSE'), 'utf8')).toMatch(
      /^MIT License\n\nCopyright \(c\) 2026 T3 Tools Inc\.\n/,
    );
    expect(Object.keys(packageJson.dependencies ?? {}).sort()).toEqual(
      [...WORKSPACE_ALLOWED, EFFECT, ...SERVER_LIBRARIES].sort(),
    );
    // The test kit is for tests only (`.github/scripts/check-test-only-packages.mjs`).
    expect(DEV_DEPENDENCIES).toContain(HARNESS_TESTING);
  });

  it('exports its client, settings, server and testing entry points, source files that exist, and no root', () => {
    expect(Object.keys(packageJson.exports).sort()).toEqual([
      './client',
      './server',
      './settings',
      './testing',
    ]);
    for (const [entry, target] of Object.entries(packageJson.exports)) {
      expect(target.types, entry).toBe(target.import);
      expect(target.import, entry).toMatch(/^\.\/src\/.+\.ts$/);
      const file = target.import.slice('./src/'.length);
      // The testing entry is the test kit, for tests only; every other entry is source.
      expect(isTestCode(file), entry).toBe(entry === './testing');
      expect(existsSync(join(SRC, file)), entry).toBe(true);
      expect(entry, entry).toBe(`./${file.replace(SOURCE_EXTENSION, '')}`);
    }
  });

  it.each([
    ['import type', "import type { Query } from '@anthropic-ai/claude-agent-sdk';"],
    ['export … from', "export { Agent } from '@cursor/sdk';"],
    ['export * from', "export * from 'jose';"],
    ['a side-effect import', "import 'jose';"],
    ['dynamic import()', "const loaded = await import('jose');"],
    ['typeof import()', "let loaded: typeof import('jose');"],
    ['require()', "const loaded = require('jose');"],
    ['require.resolve()', "const where = require.resolve('jose');"],
    ['import = require()', "import loaded = require('jose');"],
  ])('the checker reads %s', (_spelling, source) => {
    const specifier = importsOf(source)[0];
    expect(violationsOf('server/AntigravityDriver.ts', source)).toEqual([
      `server/AntigravityDriver.ts imports ${specifier}`,
    ]);
  });

  it('the checker ignores imports in comments and strings', () => {
    const source = "// import x from 'jose';\nconst a = \"import x from 'jose'\";";
    expect(violationsOf('server/AntigravityDriver.ts', source)).toEqual([]);
  });

  it.each([
    // The server side: the four workspace packages, effect, its libraries and Node's builtins.
    ['server/AntigravityDriver.ts', '@consola/harness-core', true],
    ['server/AntigravityDriver.ts', '@consola/harness-core/server/driver', true],
    ['server/AntigravityAdapterV2.ts', '@consola/conversation', true],
    ['server/AntigravityAdapterV2.ts', '@consola/harness-acp/server/adapter', true],
    ['server/AntigravityProtocol.ts', '@consola/acp-protocol/schema-v1', true],
    ['server/AntigravityInstallation.ts', 'effect/process/ChildProcess', true],
    ['server/AntigravityInstallation.ts', 'proper-lockfile', true],
    ['server/AntigravitySkills.ts', 'yaml', true],
    ['server/AntigravityEditLocation.ts', 'diff', true],
    ['server/AntigravityTurnOutcome.ts', 'node:sqlite', true],
    ['server/AntigravityTurnOutcome.ts', 'sqlite', false],
    ['server/AntigravityDriver.ts', '../settings.ts', true],
    ['server.ts', './server/AntigravityDriver.ts', true],
    // Never t3's copy, the lifted server, another harness or workspace package, a path inside
    // an allowed one, or an SDK.
    ['server/AntigravityAcpSupport.ts', '@t3tools/contracts', false],
    ['server/AntigravityDriver.ts', '@t3tools/shared/HostProcess', false],
    [
      'server/AntigravityInstallation.ts',
      '@consola/orchestration/provider/ModelManifest.ts',
      false,
    ],
    ['server/AntigravityInstallation.ts', '@consola/orchestration/config.ts', false],
    [
      'server/AntigravityAcpSupport.ts',
      '../../../../vendor/t3code/apps/server/src/mcp/McpToolExposure.ts',
      false,
    ],
    ['server/AntigravityDriver.ts', '@t3tools/provider-acp-registry/server', false],
    ['server/AntigravityDriver.ts', '@consola/harness-grok/server', false],
    ['server/AntigravityDriver.ts', '@consola/codex-protocol/client', false],
    ['server/AntigravityDriver.ts', '@consola/host', false],
    ['server/AntigravityDriver.ts', '@consola/harness-acp/src/server/adapter.ts', false],
    ['server/AntigravityDriver.ts', '@consola/harness-core/server/driver.ts', false],
    ['server/AntigravityDriver.ts', '../../../harness-core/src/index.ts', false],
    ['server/AntigravityDriver.ts', '@anthropic-ai/claude-agent-sdk', false],
    ['server/AntigravityDriver.ts', '@napi-rs/keyring', false],
    ['server/AntigravityDriver.ts', 'vite-plus/test', false],
    // No source file loads test code, the test kits included.
    ['server/AntigravityDriver.ts', './AntigravityDriver.test.ts', false],
    ['server/AntigravityAdapterV2.ts', './AcpAdapterV2.testkit.ts', false],
    ['server/AntigravityDriver.ts', '../testing/bundledManifest.ts', false],
    ['server/AntigravityDriver.ts', '@consola/harness-testing/TestProviderHost', false],
    // The client side: what a browser can load, and nothing of the server side.
    ['client.ts', './settings.ts', true],
    ['client.ts', '@consola/harness-core/client', true],
    ['settings.ts', '@consola/harness-core', true],
    ['settings.ts', '@consola/harness-core/shared/model', true],
    ['settings.ts', '@consola/conversation', true],
    ['settings.ts', 'effect/Schema', true],
    ['client.ts', './server/AntigravityDriver.ts', false],
    ['client.ts', './server.ts', false],
    ['settings.ts', '@consola/harness-core/server/HostProcess', false],
    ['settings.ts', '@consola/harness-acp/server/adapter', false],
    ['settings.ts', '@consola/acp-protocol/schema', false],
    ['settings.ts', 'effect/http/FetchHttpClient', false],
    ['settings.ts', 'effect', false],
    ['settings.ts', 'node:path', false],
    ['settings.ts', 'yaml', false],
    ['client.ts', '@effect/platform-node/NodeServices', false],
    // Tests, their kits and what they run: the test kit and devDependencies too.
    ['server/AntigravityDriver.test.ts', '@consola/harness-testing/TestProviderHost', true],
    ['server/AntigravityDriver.test.ts', '../testing/bundledManifest.ts', true],
    ['server/AntigravityAdapterV2.test.ts', './AcpAdapterV2.testkit.ts', true],
    ['server/AntigravityDriver.test.ts', '@effect/vitest', true],
    ['server/AntigravityDriver.test.ts', '@effect/platform-node/NodeServices', true],
    ['testing/acp-mock-agent.ts', '@consola/acp-protocol/agent', true],
    ['testing/acp-mock-agent.ts', '@effect/platform-node/NodeRuntime', true],
    ['testing/gitEnv.ts', '@consola/harness-testing/gitRepositoryEnv', true],
    [
      'server/AntigravityDriver.test.ts',
      '@consola/orchestration/provider/ProviderHostLive.ts',
      false,
    ],
    ['server/AntigravityProvider.test.ts', '@t3tools/contracts', false],
    ['server/AntigravityDriver.test.ts', '@consola/harness-testing/src/TestProviderHost.ts', false],
    ['server/AntigravityDriver.test.ts', 'jose', false],
    ['server/AntigravityDriver.test.ts', '../../../host/src/testing/machine.ts', false],
  ])('%s importing %s is allowed: %s', (file, specifier, allowed) => {
    expect(violationsOf(file, `import x from '${specifier}';`)).toEqual(
      allowed ? [] : [`${file} imports ${specifier}`],
    );
  });

  it('the client side reaches no global that touches the machine', () => {
    expect(violationsOf('client.ts', 'const x = globalThis.fetch;')).toEqual([
      'client.ts uses globalThis',
      'client.ts uses fetch',
    ]);
    expect(violationsOf('settings.ts', 'const at = Date.now();')).toEqual([
      'settings.ts uses Date',
    ]);
    expect(violationsOf('server/AntigravityDriver.ts', 'const at = Date.now();')).toEqual([]);
  });

  it('the checker refuses a key outside the package, and one it cannot read', () => {
    const file = 'server/AntigravityInstallation.ts';
    expect(
      violationsOf(
        file,
        'class S extends Context.Service<S, 1>()("t3/provider/AntigravityInstallation") {}',
      ),
    ).toEqual([`${file} declares the key t3/provider/AntigravityInstallation`]);
    expect(
      violationsOf(file, `class S extends Context.Service<S, 1>()("${PACKAGE}/server/S") {}`),
    ).toEqual([]);
    expect(violationsOf(file, 'class S extends Context.Service<S, 1>()(key) {}')).toEqual([
      `${file} declares the key ${NON_LITERAL}`,
    ]);
  });

  it('the checker refuses an import it cannot read', () => {
    expect(
      violationsOf('server/AntigravityDriver.ts', 'const loaded = await import(name);'),
    ).toEqual([`server/AntigravityDriver.ts imports ${NON_LITERAL}`]);
    expect(
      violationsOf(
        'server/AntigravityDriver.ts',
        "const load = createRequire('/');\nload('jose');",
      ),
    ).toContain(`server/AntigravityDriver.ts imports ${CREATE_REQUIRE}`);
  });
});
