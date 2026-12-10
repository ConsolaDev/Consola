// @effect-diagnostics nodeBuiltinImport:off - The checker reads the source tree from disk.
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { isBuiltin } from 'node:module';
import { join, posix } from 'node:path';
import * as ts from 'typescript';
import { describe, expect, it } from 'vite-plus/test';

/**
 * Keeps the package the Codex harness and nothing more.
 *
 * It imports what a harness builds on, `@consola/harness-core` and `@consola/conversation` (the
 * wire), and Codex's protocol client, `@consola/codex-protocol`, each by its name or an entry
 * point, never a path inside it: no other workspace package (`@consola/*`, `@t3tools/*`, so no
 * other harness, no orchestration), no file of t3's server (`t3/…`) or anything else outside
 * `src/`, no SDK. Its source files may also import `effect`, `proper-lockfile` (the ChatGPT
 * sign-in's lease) and Node's builtins by their `node:` names, and never test code.
 *
 * The client side (`client.ts` and `settings.ts`, the `./client` and `./settings` entries) is
 * what a browser reads: Codex's provider client entry and its settings schema. It imports
 * harness-core's contract side (its root, `client`, `modelShortName`, `shared/…`), the wire,
 * listed modules of `effect` (`CLIENT_EFFECT_MODULES`) and the other client-side file alone: no
 * Node builtin, nothing of `server/`, not Codex's protocol, and no global that reaches the machine.
 *
 * Test code is the tests, `testing/` (their setup), the test kits (`*.testkit.ts`) and the
 * `./testing` entry (`testing.ts`) that exports them: it may also import the package's
 * `devDependencies` (`@consola/harness-testing` among them), and no source file imports it.
 * Every Effect key the package declares starts with its name.
 */

const SRC = import.meta.dirname;
const PACKAGE = '@consola/harness-codex';
const HARNESS_CORE = '@consola/harness-core';
const CONVERSATION = '@consola/conversation';

/** The files a browser reads: the `client` and `settings` entry points. */
const CLIENT_FILES = ['client.ts', 'settings.ts'];
/**
 * The modules of `effect` the client side may import. Not "any module of `effect`": some do I/O
 * themselves (`effect/http/FetchHttpClient` calls `fetch`, `effect/process/ChildProcess`
 * spawns). Add a module only after reading what it reaches; the test fails on one the side no
 * longer uses. Codex's client side imports none today.
 */
const CLIENT_EFFECT_MODULES: string[] = [];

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

/** The workspace packages any file may import, by their names or their entry points. */
const WORKSPACE_ALLOWED = [HARNESS_CORE, CONVERSATION, '@consola/codex-protocol'];
/** The workspace packages only test code may import (its `devDependencies`). */
const WORKSPACE_TEST_ONLY = ['@consola/harness-testing'];
/** The other packages a source file may import, by their names or any module of theirs. */
const PACKAGES_ALLOWED = ['effect', 'proper-lockfile'];
const WORKSPACE_PACKAGES = /^@(consola|t3tools)\//;
/** harness-core's contract side: its root, `client`, `modelShortName` and `shared/` entries. */
const isHarnessCoreContract = (specifier: string): boolean =>
  specifier === HARNESS_CORE ||
  specifier === `${HARNESS_CORE}/client` ||
  specifier === `${HARNESS_CORE}/modelShortName` ||
  specifier.startsWith(`${HARNESS_CORE}/shared/`);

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
const isTestFile = (file: string): boolean => /\.test\.(?:[cm]?[jt]s|tsx)$/.test(file);
/** Test code: a test, the setup the tests run with, a test kit, and the entry exporting them. */
const isTestCode = (file: string): boolean =>
  isTestFile(file) ||
  file.startsWith('testing/') ||
  /\.testkit\.(?:[cm]?[jt]s|tsx)$/.test(file) ||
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

/**
 * Whether a workspace specifier names an allowed package by its name or an entry point it
 * exports (`@consola/harness-core/server/HostProcess`), never a path inside it.
 */
function isAllowedWorkspaceImport(specifier: string, test: boolean): boolean {
  const name = packageName(specifier);
  const allowed = test ? [...WORKSPACE_ALLOWED, ...WORKSPACE_TEST_ONLY] : WORKSPACE_ALLOWED;
  if (!allowed.includes(name)) return false;
  return !/\/(src|dist|node_modules)\/|\.[cm]?[jt]sx?$/.test(specifier);
}

/** Where a relative specifier leads, relative to `src/` and without its extension. */
const targetOf = (file: string, specifier: string): string =>
  posix.join(posix.dirname(file), specifier).replace(SOURCE_EXTENSION, '');

/**
 * Every way one file breaks the rule: `<file> imports <specifier>`, `<file> uses <global>` or
 * `<file> declares the key <key>`. `file` is relative to `src/`; nothing is read from disk, so a test can feed it any
 * source.
 */
function violationsOf(file: string, source: string): string[] {
  const test = isTestCode(file);
  const client = isClientFile(file);

  const broken = (specifier: string): boolean => {
    if (specifier === NON_LITERAL) return true;
    // A test may resolve a dependency's file to stub it (the session lock's test does).
    if (specifier === CREATE_REQUIRE) return !test;
    if (specifier.startsWith('.')) {
      const target = targetOf(file, specifier);
      if (target === '..' || target.startsWith('../')) return true; // leaves src/
      if (test) return false;
      if (isTestCode(`${target}.ts`)) return true; // test code would load with what ships
      return client && !isClientFile(`${target}.ts`); // a browser reaches no Node code
    }
    if (WORKSPACE_PACKAGES.test(specifier)) {
      if (!isAllowedWorkspaceImport(specifier, test)) return true;
      if (!client) return false;
      const name = packageName(specifier);
      if (name === HARNESS_CORE) return !isHarnessCoreContract(specifier);
      return name !== CONVERSATION; // not Codex's protocol
    }
    if (client) return !CLIENT_EFFECT_MODULES.includes(specifier); // no builtin, no other package
    if (PACKAGES_ALLOWED.includes(packageName(specifier))) return false;
    if (specifier.startsWith('node:') && isBuiltin(specifier)) return false;
    if (test) return !isBuiltin(specifier) && !DEV_DEPENDENCIES.includes(packageName(specifier));
    return true;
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

describe('the package is the Codex harness, over harness-core, the wire and its protocol', () => {
  it('every source file keeps the rule', () => {
    const violations = sourceFiles().flatMap((file) =>
      violationsOf(file, readFileSync(join(SRC, file), 'utf8')),
    );
    expect(violations).toEqual([]);
  });

  it('the checker sees the sources, and the keys of the services the harness declares', () => {
    const files = sourceFiles().filter((file) => !isTestCode(file));
    expect(files).toEqual(
      expect.arrayContaining([
        'client.ts',
        'server.ts',
        'settings.ts',
        'server/CodexAdapterV2.ts',
        'server/CodexDriver.ts',
        'server/CodexInstallation.ts',
      ]),
    );
    const keys = files.flatMap((file) => effectKeysOf(readFileSync(join(SRC, file), 'utf8'), file));
    expect(keys.sort()).toEqual([
      `${PACKAGE}/server/CodexAdapterV2/CodexAppServerClientFactory`,
      `${PACKAGE}/server/CodexInstallation`,
      `${PACKAGE}/server/CodexManagedTokenBroker`,
      `${PACKAGE}/server/CodexProvider/CodexCliVersionCache`,
      `${PACKAGE}/server/CodexUsageHistory`,
    ]);
  });

  it('the client entry points load only the client side, the wire and harness-core’s contract side', () => {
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

  it('is private, MIT, and depends on harness-core, the wire, its protocol, effect and the lease alone', () => {
    expect(packageJson.name).toBe(PACKAGE);
    expect(packageJson.private).toBe(true);
    expect(packageJson.license).toBe('MIT');
    expect(Object.keys(packageJson.dependencies ?? {}).sort()).toEqual(
      [...WORKSPACE_ALLOWED, ...PACKAGES_ALLOWED].sort(),
    );
    expect(DEV_DEPENDENCIES).toEqual(expect.arrayContaining(WORKSPACE_TEST_ONLY));
  });

  it('exports its client, server, settings and test kit, each a source file that exists', () => {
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
      expect(existsSync(join(SRC, file)), entry).toBe(true);
      expect(entry, entry).toBe(`./${file.replace(SOURCE_EXTENSION, '')}`);
      expect(isTestCode(file), entry).toBe(entry === './testing');
      expect(isClientFile(file), entry).toBe(entry === './client' || entry === './settings');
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
    expect(violationsOf('server/CodexDriver.ts', source)).toEqual([
      `server/CodexDriver.ts imports ${specifier}`,
    ]);
  });

  it('the checker ignores imports in comments and strings', () => {
    const source = "// import x from 'jose';\nconst a = \"import x from 'jose'\";";
    expect(violationsOf('server/CodexDriver.ts', source)).toEqual([]);
  });

  it.each([
    // Source files: what a harness builds on, the wire, Codex's protocol, effect, the lease.
    ['server/CodexDriver.ts', '@consola/harness-core', true],
    ['server/CodexDriver.ts', '@consola/harness-core/server/ProviderHost', true],
    ['server/CodexAdapterV2.ts', '@consola/conversation/mcpApp', true],
    ['server/CodexAdapterV2.ts', '@consola/codex-protocol/client', true],
    ['server/CodexAdapterV2.ts', 'effect/process', true],
    ['server/CodexChatGptSessionLock.ts', 'proper-lockfile', true],
    ['server/CodexChatGptAuth.ts', 'node:http', true],
    ['server/CodexChatGptAuth.ts', 'http', false],
    ['server/CodexDriver.ts', './CodexAdapterV2.ts', true],
    // Never another workspace package, t3's server, a path inside an allowed one, or an SDK.
    ['server/CodexDriver.ts', '@t3tools/contracts', false],
    ['server/CodexDriver.ts', '@t3tools/shared/generatedImageMarkdown', false],
    ['server/CodexDriver.ts', '@consola/orchestration/config.ts', false],
    ['server/CodexDriver.ts', '@consola/harness-claude/server', false],
    ['server/CodexDriver.ts', '@consola/orchestration', false],
    ['server/CodexDriver.ts', '@consola/harness-testing/TestProviderHost', false],
    ['server/CodexDriver.ts', '@consola/harness-core/src/index.ts', false],
    ['server/CodexDriver.ts', '../../harness-core/src/server/ProviderHost.ts', false],
    ['server/CodexDriver.ts', '../../../orchestration/src/config.ts', false],
    ['server/CodexAdapterV2.ts', '@anthropic-ai/claude-agent-sdk', false],
    ['server/CodexAdapterV2.ts', '@cursor/sdk', false],
    ['server/CodexAdapterV2.ts', 'vite-plus/test', false],
    // No source file loads test code.
    ['server/CodexDriver.ts', './CodexDriver.test.ts', false],
    ['server/CodexDriver.ts', './CodexAdapterV2.testkit.ts', false],
    ['server.ts', './testing/providerEnv.ts', false],
    // The client side: harness-core's contract side, the wire and the other client-side file,
    // nothing of the Node side, and only the listed modules of effect.
    ['client.ts', '@consola/harness-core', true],
    ['client.ts', '@consola/harness-core/client', true],
    ['client.ts', '@consola/harness-core/modelShortName', true],
    ['client.ts', '@consola/harness-core/shared/model', true],
    ['client.ts', '@consola/conversation', true],
    ['client.ts', './settings.ts', true],
    ['settings.ts', '@consola/harness-core', true],
    ['client.ts', '@consola/harness-core/server/ProviderHost', false],
    ['client.ts', '@consola/harness-core/testing/gitEnv', false],
    ['settings.ts', '@consola/harness-core/server/driver', false],
    ['client.ts', '@consola/codex-protocol/schema', false],
    ['settings.ts', '@consola/codex-protocol', false],
    ['client.ts', './server/CodexDriver.ts', false],
    ['settings.ts', './server.ts', false],
    ['client.ts', 'node:path', false],
    ['settings.ts', 'node:fs', false],
    ['client.ts', 'proper-lockfile', false],
    ['client.ts', 'effect/http/FetchHttpClient', false],
    ['settings.ts', 'effect/process/ChildProcess', false],
    ['client.ts', 'effect', false],
    // Test code: the package's devDependencies too, harness-testing among them.
    ['server/CodexAdapterV2.test.ts', '@consola/harness-testing/TestProviderHost', true],
    ['server/CodexAdapterV2.testkit.ts', '@consola/harness-testing/replayGate', true],
    ['testing.ts', './server/CodexAdapterV2.testkit.ts', true],
    ['testing/gitEnv.ts', '@consola/harness-testing/gitRepositoryEnv', true],
    ['server/CodexAdapterV2.test.ts', '@effect/vitest', true],
    ['server/CodexAdapterV2.test.ts', '@effect/platform-node/NodeServices', true],
    ['server/CodexAdapterV2.test.ts', 'jose', false],
    ['server/CodexAdapterV2.test.ts', '@t3tools/shared/testing/symlinks', false],
    [
      'server/CodexAdapterV2.test.ts',
      '@consola/orchestration/orchestration-v2/Orchestrator.ts',
      false,
    ],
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
    expect(violationsOf('server/CodexDriver.ts', 'const at = Date.now();')).toEqual([]);
  });

  it('the checker refuses a key outside the package, and one it cannot read', () => {
    const file = 'server/CodexInstallation.ts';
    expect(
      violationsOf(
        file,
        'class S extends Context.Service<S, 1>()("t3/provider/CodexInstallation") {}',
      ),
    ).toEqual([`${file} declares the key t3/provider/CodexInstallation`]);
    expect(
      violationsOf(
        file,
        `class S extends Context.Service<S, 1>()("${PACKAGE}/server/CodexInstallation") {}`,
      ),
    ).toEqual([]);
    expect(violationsOf(file, 'class S extends Context.Service<S, 1>()(key) {}')).toEqual([
      `${file} declares the key ${NON_LITERAL}`,
    ]);
  });

  it('the checker refuses an import it cannot read', () => {
    expect(violationsOf('server/CodexDriver.ts', 'const loaded = await import(name);')).toEqual([
      `server/CodexDriver.ts imports ${NON_LITERAL}`,
    ]);
    expect(
      violationsOf('server/CodexDriver.ts', "const load = createRequire('/');\nload('jose');"),
    ).toContain(`server/CodexDriver.ts imports ${CREATE_REQUIRE}`);
    expect(
      violationsOf(
        'server/CodexChatGptSessionLock.test.ts',
        "const where = NodeModule.createRequire(import.meta.url).resolve('proper-lockfile');",
      ),
    ).toEqual([]);
  });
});
