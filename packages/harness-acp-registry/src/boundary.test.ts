// @effect-diagnostics nodeBuiltinImport:off - The checker reads the source tree from disk.
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { isBuiltin } from 'node:module';
import { join, posix } from 'node:path';
import * as ts from 'typescript';
import { describe, expect, it } from 'vite-plus/test';

/**
 * Keeps the package one harness, the ACP registry's harness, built on the shared ACP adapter,
 * in two sides.
 *
 * - **The client side**: `client.ts` and `settings.ts`, the `client` and `settings` entry points
 *   (its label, icon and settings form), which a browser reads (`conversation-client`, 42.24,
 *   and today t3's `client-runtime`, in `@consola/agent-ui`'s bundle). A file there imports only
 *   `@consola/conversation`, harness-core's contract side (its root, `client`, `modelShortName`
 *   and `shared/` entry points, never `server/`), the modules of `effect` it lists
 *   (`CLIENT_EFFECT_MODULES`) and the other client-side file: no `node:` builtin, no other
 *   package, nothing of the ACP adapter or the protocol, and no global that reaches the machine.
 * - **The server side**: every other source file, the Node half:
 *   the driver, the registry's catalog and installs, its runtime coordinator, the run
 *   adapter over the shared ACP adapter with each agent's own quirks (Claude ACP, Copilot,
 *   Devin, Droid, Kimi, OMP, OpenCode), sign-in, the probe and text generation,
 *   and `testing.ts`, the internals t3's replay tests drive. It may also import
 *   `@consola/harness-acp` and `@consola/acp-protocol`, by their entry points, any module of
 *   `effect`, `@noble/hashes` and Node's builtins by their `node:` names. It speaks ACP to its CLI,
 *   so it has no SDK.
 *
 * No file, tests included, imports another workspace package than `@consola/harness-core`,
 * `@consola/conversation`, `@consola/acp-protocol` and `@consola/harness-acp`, each by its name or
 * an entry point, never a path inside it: no `@t3tools/*` package (t3's contracts or shared), no
 * lifted server (`t3`), no other harness, nothing from `vendor/t3code`. Tests and their kits
 * (`*.test.ts`, `*.testkit.ts`, `*.fixture.ts`, a `testing/` or `testFixtures/` folder) may also
 * import `@consola/harness-testing`, the package's `devDependencies` and Node's builtins by any
 * name; no file leaves `src/`, and no source file imports test code. Every Effect key it declares
 * starts with the package's name.
 */

const SRC = import.meta.dirname;
const PACKAGE = '@consola/harness-acp-registry';

const HARNESS_CORE = '@consola/harness-core';
const CONVERSATION = '@consola/conversation';
const ACP_PROTOCOL = '@consola/acp-protocol';
const HARNESS_ACP = '@consola/harness-acp';
const HARNESS_TESTING = '@consola/harness-testing';
const EFFECT = 'effect';
/** The workspace packages any file may import, by their names or their entry points. */
const WORKSPACE_ALLOWED = [HARNESS_CORE, CONVERSATION, ACP_PROTOCOL, HARNESS_ACP];
/** Of those, the ones the client side may import too. */
const CLIENT_WORKSPACE_ALLOWED = new Set([HARNESS_CORE, CONVERSATION]);
/** The other packages the server side may import, by their names or any module of theirs. */
const SERVER_PACKAGES: string[] = ['@noble/hashes'];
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
/**
 * Test code: a test, a test kit or fixture tests import, a fake agent tests start (under a
 * `testFixtures/` folder), or the setup the tests run with (under a `testing/` folder).
 */
const isTestCode = (file: string): boolean =>
  /\.(?:test|testkit|fixture)\.(?:[cm]?[jt]s|tsx)$/.test(file) ||
  /(?:^|\/)(?:testing|testFixtures)\//.test(file);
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

/** The file a relative specifier leads to, relative to `src/`, keeping an extension it names. */
const fileOf = (file: string, specifier: string): string => {
  const target = posix.join(posix.dirname(file), specifier);
  return SOURCE_EXTENSION.test(target) ? target : `${target}.ts`;
};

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
      if (isTestCode(fileOf(file, specifier))) return true; // test code would ship with the package
      return client && !isClientFile(`${target}.ts`); // a browser reaches no Node code
    }
    const name = packageName(specifier);
    if (WORKSPACE_PACKAGES.test(specifier)) {
      if (!isEntryPoint(specifier)) return true;
      if (name === HARNESS_TESTING) return !test;
      if (client) {
        if (!CLIENT_WORKSPACE_ALLOWED.has(name)) return true;
        return name === HARNESS_CORE && !isHarnessCoreContract(specifier);
      }
      return !WORKSPACE_ALLOWED.includes(name);
    }
    if (name === EFFECT) return client && !CLIENT_EFFECT_MODULES.includes(specifier);
    if (test) return !isBuiltin(specifier) && !DEV_DEPENDENCIES.includes(name);
    if (client) return true; // no builtin, no other package
    if (SERVER_PACKAGES.includes(name)) return false;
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
      if (specifier.startsWith('.')) walk(fileOf(file, specifier));
      else packages.add(specifier);
    }
  };
  walk(entry);
  return { files, packages };
}

describe("the package is the ACP registry's harness, over the shared ACP adapter, harness-core and the wire", () => {
  it('every source file keeps the rule', () => {
    const violations = sourceFiles().flatMap((file) =>
      violationsOf(file, readFileSync(join(SRC, file), 'utf8')),
    );
    expect(violations).toEqual([]);
  });

  it('the checker sees both sides, and the keys it declares', () => {
    const files = sourceFiles().filter((file) => !isTestCode(file));
    expect(files).toEqual(
      expect.arrayContaining([
        ...CLIENT_FILES,
        'server.ts',
        'testing.ts',
        'server/driver.ts',
        'server/adapter.ts',
        'server/AcpRegistrySupport.ts',
        'server/AcpRegistryRuntimeCoordinator.ts',
        'server/probe.ts',
      ]),
    );
    expect(files.filter((file) => !isClientFile(file)).length).toBeGreaterThan(6);
    const keys = Object.fromEntries(
      files.map((file) => [file, effectKeysOf(readFileSync(join(SRC, file), 'utf8'), file)]),
    );
    expect(
      Object.fromEntries(Object.entries(keys).filter(([, found]) => found.length > 0)),
    ).toEqual({
      'server/AcpRegistrySupport.ts': [
        '@consola/harness-acp-registry/server/AcpRegistrySupport/AcpRegistryCatalog',
      ],
      'server/AcpRegistryRuntimeCoordinator.ts': [
        '@consola/harness-acp-registry/server/AcpRegistryRuntimeCoordinator',
      ],
    });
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

  it('is private, MIT with t3 notice, and depends on the ACP adapter, its protocol, harness-core, the wire and effect, @noble/hashes alone', () => {
    expect(packageJson.name).toBe(PACKAGE);
    expect(packageJson.private).toBe(true);
    expect(packageJson.license).toBe('MIT');
    expect(readFileSync(join(SRC, '..', 'LICENSE'), 'utf8')).toMatch(
      /^MIT License\n\nCopyright \(c\) 2026 T3 Tools Inc\.\n/,
    );
    expect(Object.keys(packageJson.dependencies ?? {}).sort()).toEqual(
      [...WORKSPACE_ALLOWED, EFFECT, ...SERVER_PACKAGES].sort(),
    );
    // The test kit is for tests only (`.github/scripts/check-test-only-packages.mjs`).
    expect(DEV_DEPENDENCIES).toContain(HARNESS_TESTING);
  });

  it('exports only source files that exist, none of them test code, with the client side apart', () => {
    expect(Object.keys(packageJson.exports)).not.toContain('.');
    for (const [entry, target] of Object.entries(packageJson.exports)) {
      expect(target.types, entry).toBe(target.import);
      expect(target.import, entry).toMatch(/^\.\/src\/.+\.ts$/);
      const file = target.import.slice('./src/'.length);
      expect(isTestCode(file), entry).toBe(false);
      expect(existsSync(join(SRC, file)), entry).toBe(true);
      expect(entry, entry).toBe(`./${file.replace(SOURCE_EXTENSION, '')}`);
    }
    expect(packageJson.exports['./client']?.import).toBe('./src/client.ts');
    expect(packageJson.exports['./settings']?.import).toBe('./src/settings.ts');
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
    expect(violationsOf('server/driver.ts', source)).toEqual([
      `server/driver.ts imports ${specifier}`,
    ]);
  });

  it('the checker ignores imports in comments and strings', () => {
    const source = "// import x from 'jose';\nconst a = \"import x from 'jose'\";";
    expect(violationsOf('server/driver.ts', source)).toEqual([]);
  });

  it.each([
    // The server side: the ACP adapter, its protocol, harness-core, the wire, effect and Node's
    // builtins.
    ['server/adapter.ts', '@consola/harness-acp/server/adapter', true],
    ['server/adapter.ts', '@consola/harness-acp/server/AcpSessionRuntime', true],
    ['server/adapter.ts', '@consola/acp-protocol/errors', true],
    ['server/driver.ts', '@consola/harness-core', true],
    ['server/driver.ts', '@consola/harness-core/server/snapshotProbe', true],
    ['server/adapter.ts', '@consola/conversation', true],
    ['server/driver.ts', 'effect/process/ChildProcessSpawner', true],
    ['server/driver.ts', 'node:fs', true],
    ['server/driver.ts', 'fs', false],
    ['server.ts', './server/driver.ts', true],
    ['testing.ts', './server/adapter.ts', true],
    ['server/driver.ts', '@noble/hashes/sha2', true],
    // Never another workspace package, a path inside an allowed one, t3's copy or an SDK.
    ['server/driver.ts', '@t3tools/contracts', false],
    ['server/driver.ts', '@t3tools/shared/serverSettings', false],
    ['server/driver.ts', '@t3tools/provider-acp/server/adapter', false],
    ['server/driver.ts', '@consola/orchestration/provider/builtInDrivers.ts', false],
    ['server/driver.ts', '@consola/harness-grok/server', false],
    ['server/driver.ts', '@consola/harness-kiro/server', false],
    ['server/driver.ts', '@consola/harness-fx/server', false],
    ['server/driver.ts', '@consola/harness-opencode/server', false],
    ['server/driver.ts', '@consola/codex-protocol/client', false],
    ['server/driver.ts', '@consola/host', false],
    ['server/driver.ts', '@consola/harness-core/src/index.ts', false],
    ['server/adapter.ts', '@consola/harness-acp/src/server/adapter.ts', false],
    ['server/adapter.ts', '@consola/acp-protocol/dist/errors.js', false],
    ['server/adapter.ts', '../../harness-acp/src/server/adapter.ts', false],
    ['server/driver.ts', '@anthropic-ai/claude-agent-sdk', false],
    ['server/driver.ts', '@cursor/sdk', false],
    ['server/driver.ts', 'vite-plus/test', false],
    ['server/driver.ts', '@effect/platform-node/NodeServices', false],
    // No source file loads test code, the test kit and the fake agents included.
    ['server/driver.ts', './driver.test.ts', false],
    ['server/adapter.ts', './testFixtures/agent.mjs', false],
    ['server/driver.ts', '../testing/gitEnv.ts', false],
    ['server/driver.ts', '@consola/harness-testing/TestProviderHost', false],
    // The client side: what a browser can load, and nothing of the server side.
    ['client.ts', './settings.ts', true],
    ['client.ts', '@consola/harness-core/client', true],
    ['settings.ts', '@consola/harness-core', true],
    ['settings.ts', '@consola/harness-core/shared/model', true],
    ['settings.ts', '@consola/conversation', true],
    ['settings.ts', 'effect/Schema', true],
    ['client.ts', './server/driver.ts', false],
    ['client.ts', './server.ts', false],
    ['client.ts', './testing.ts', false],
    ['settings.ts', '@consola/harness-core/server/HostProcess', false],
    ['settings.ts', '@consola/harness-acp/server/sessionConfig', false],
    ['settings.ts', '@consola/acp-protocol/schema', false],
    ['settings.ts', 'effect/http/FetchHttpClient', false],
    ['settings.ts', 'effect', false],
    ['settings.ts', 'node:path', false],
    ['client.ts', '@noble/hashes/sha2', false],
    ['client.ts', '@effect/platform-node/NodeServices', false],
    // Tests, their kits, fake agents and setup: the test kit and devDependencies too.
    ['server/driver.test.ts', '@consola/harness-testing/TestProviderHost', true],
    ['server/adapter.test.ts', '@consola/acp-protocol/client', true],
    ['server/adapter.test.ts', './testFixtures/agent.mjs', true],
    ['server/testFixtures/agent.mjs', 'node:readline', true],
    ['server/driver.test.ts', '@effect/vitest', true],
    ['server/driver.test.ts', '@effect/platform-node/NodeServices', true],
    ['testing/gitEnv.ts', '@consola/harness-core/server/HostProcess', true],
    ['testing/gitEnv.ts', '@consola/harness-testing/gitRepositoryEnv', true],
    ['server/driver.test.ts', '@consola/harness-testing/src/TestProviderHost.ts', false],
    ['server/driver.test.ts', '@t3tools/contracts', false],
    ['server/driver.test.ts', 'jose', false],
    ['server/driver.test.ts', '../../../host/src/testing/machine.ts', false],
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
    expect(violationsOf('server/driver.ts', 'const at = Date.now();')).toEqual([]);
  });

  it('the checker refuses a key outside the package, and one it cannot read', () => {
    const file = 'server/driver.ts';
    expect(
      violationsOf(
        file,
        'class S extends Context.Service<S, 1>()("@t3tools/provider-acp-registry/server/S") {}',
      ),
    ).toEqual([`${file} declares the key @t3tools/provider-acp-registry/server/S`]);
    expect(
      violationsOf(file, `class S extends Context.Service<S, 1>()("${PACKAGE}/server/S") {}`),
    ).toEqual([]);
    expect(violationsOf(file, 'class S extends Context.Service<S, 1>()(key) {}')).toEqual([
      `${file} declares the key ${NON_LITERAL}`,
    ]);
  });

  it('the checker refuses an import it cannot read', () => {
    expect(violationsOf('server/driver.ts', 'const loaded = await import(name);')).toEqual([
      `server/driver.ts imports ${NON_LITERAL}`,
    ]);
    expect(
      violationsOf('server/driver.ts', "const load = createRequire('/');\nload('jose');"),
    ).toContain(`server/driver.ts imports ${CREATE_REQUIRE}`);
  });
});
