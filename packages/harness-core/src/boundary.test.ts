// @effect-diagnostics nodeBuiltinImport:off - The checker reads the source tree from disk.
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { isBuiltin } from 'node:module';
import { join, posix } from 'node:path';
import * as ts from 'typescript';
import { describe, expect, it } from 'vite-plus/test';

/**
 * Keeps the package what every harness can build on, in two sides.
 *
 * - **The contract side**: every source file outside `server/` and `testing/`. The provider and
 *   instance shapes, the harnesses' settings and their forms, model selection, usage limits, and
 *   the `client` entry point (labels, icons, the provider client registry), which a browser reads
 *   (`conversation-client`, 42.24). A file there imports only the modules of `effect` it lists
 *   (`CONTRACT_EFFECT_MODULES`), `@consola/conversation` (the wire, which does no I/O either) and
 *   other contract-side files, never a `node:` builtin, and refers to no global that reaches the
 *   machine. `index.ts`, the package's root, holds only `export … from` of contract-side files.
 * - **The server side**: `server/`, the Node half every harness runs on (sessions, turns, drivers,
 *   snapshots, the CLI helpers). It may also import Node's builtins and reach the machine.
 *
 * Neither side imports another package than `effect` and `@consola/conversation`: no other
 * workspace package (`@consola/*`, `@t3tools/*`), nothing from `vendor/t3code`, no SDK. Every
 * Effect key it declares starts with the package's name. Tests (and `testing/`, their setup)
 * may reach the machine and import the package's `devDependencies`, but no file, tests included,
 * imports another workspace package or leaves `src/`, and no source file imports test code.
 */

const SRC = import.meta.dirname;
const ENTRY = 'index.ts';
const CLIENT = 'client.ts';
const PACKAGE = '@consola/harness-core';

/** The packages a source file may import: effect (on the contract side, only the modules below). */
const EFFECT = 'effect';
const CONVERSATION = '@consola/conversation';
/**
 * The modules of `effect` the contract side may import. Not "any module of `effect`": some do
 * I/O themselves (`effect/http/FetchHttpClient` calls `fetch`, `effect/process/ChildProcess`
 * spawns), and the contract side would reach the machine through them while naming no global.
 * Add a module only after reading what it reaches; the test fails on one the side no longer
 * uses. The server side may import any. (`@consola/conversation`'s boundary test keeps the wire's
 * own list.)
 */
const CONTRACT_EFFECT_MODULES = [
  'effect/Cause',
  'effect/Duration',
  'effect/Effect',
  'effect/Exit',
  'effect/FiberSet',
  'effect/Option',
  'effect/Predicate',
  'effect/Ref',
  'effect/Result',
  'effect/Schema',
  'effect/SchemaGetter',
  'effect/SchemaTransformation',
  'effect/Scope',
  'effect/Semaphore',
];
/** The only workspace package any file may import. */
const WORKSPACE_PACKAGES = /^@(consola|t3tools)\//;

/**
 * Globals that reach the machine or the network without an import: the process and its module
 * system, the network, storage, other threads, output, the clock and the timers, and the ways to
 * run code this check cannot read (`eval`, `Function`) or reach the global object by another
 * name. It is a list, not every free name: globals that do no I/O (`Number`, `Object`, `JSON`,
 * `TextEncoder`) stay allowed. `@consola/conversation`'s boundary test keeps the same list.
 */
const MACHINE_GLOBALS = [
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
  // `Date` reads the clock; its static `parse` and `UTC` read none, and are allowed (`CLOCKLESS_DATE`).
  'Date',
  'performance',
  'eval',
  'Function',
  'globalThis',
  'global',
  'window',
  'self',
];

const packageJson = JSON.parse(readFileSync(join(SRC, '..', 'package.json'), 'utf8')) as {
  name: string;
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
  exports: Record<string, { types: string; import: string }>;
};
const DEV_DEPENDENCIES = Object.keys(packageJson.devDependencies ?? {});

const SOURCE_EXTENSION = /\.(?:[cm]?[jt]s|tsx)$/;
const isTestFile = (file: string): boolean => /\.test\.(?:[cm]?[jt]s|tsx)$/.test(file);
/** Test code: a test, or the setup the tests run with. */
const isTestCode = (file: string): boolean => isTestFile(file) || file.startsWith('testing/');
const isServerFile = (file: string): boolean => file.startsWith('server/');
const isContractFile = (file: string): boolean => !isServerFile(file) && !isTestCode(file);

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

/** `Date`'s members that compute from their arguments alone and read no clock. */
const CLOCKLESS_DATE = new Set(['parse', 'UTC']);

/** Objects whose members are globals, so `globalThis.fetch` refers to `fetch`. */
const GLOBAL_OBJECTS = new Set(['globalThis', 'global', 'window', 'self']);

const isGlobalObject = (node: ts.Node): boolean =>
  ts.isIdentifier(node) && GLOBAL_OBJECTS.has(node.text);

/**
 * Every name a source file refers to, as a value or a type. A name is not a reference when it
 * is a property's or a member's own name (`request.process`, `{ fetch: 1 }`, a method, a type
 * member), when it is being declared (a variable, a parameter, a function, a class, an import),
 * or when it is `require` called as an import, which `importsOf` judges by what it loads. A
 * member of `globalThis` (or `global`, `window`, `self`) refers to the global it names. It does
 * not follow scopes, so a local that shares a global's name is reported where it is read.
 */
function referencesOf(source: string, fileName = 'x.ts'): string[] {
  const tree = parse(source, fileName);
  const found: string[] = [];

  const isOwnName = (node: ts.Identifier): boolean => {
    const parent = node.parent;
    if (ts.isPropertyAccessExpression(parent)) return parent.name === node;
    if (ts.isQualifiedName(parent)) return parent.right === node;
    if (ts.isBindingElement(parent) || ts.isImportSpecifier(parent)) {
      return parent.name === node || parent.propertyName === node;
    }
    if (ts.isExportSpecifier(parent)) {
      const reexport = parent.parent.parent.moduleSpecifier !== undefined;
      return reexport || (parent.propertyName !== undefined && parent.name === node);
    }
    if (
      ts.isPropertyAssignment(parent) ||
      ts.isPropertySignature(parent) ||
      ts.isPropertyDeclaration(parent) ||
      ts.isMethodDeclaration(parent) ||
      ts.isMethodSignature(parent) ||
      ts.isGetAccessorDeclaration(parent) ||
      ts.isSetAccessorDeclaration(parent) ||
      ts.isEnumMember(parent) ||
      ts.isVariableDeclaration(parent) ||
      ts.isParameter(parent) ||
      ts.isFunctionDeclaration(parent) ||
      ts.isFunctionExpression(parent) ||
      ts.isClassDeclaration(parent) ||
      ts.isClassExpression(parent) ||
      ts.isInterfaceDeclaration(parent) ||
      ts.isTypeAliasDeclaration(parent) ||
      ts.isTypeParameterDeclaration(parent) ||
      ts.isImportClause(parent) ||
      ts.isNamespaceImport(parent) ||
      ts.isImportEqualsDeclaration(parent)
    ) {
      return parent.name === node;
    }
    return false;
  };

  const isRequireImport = (node: ts.Identifier): boolean => {
    if (node.text !== 'require') return false;
    const parent = node.parent;
    if (ts.isCallExpression(parent) && parent.expression === node) return true;
    return (
      ts.isPropertyAccessExpression(parent) &&
      parent.expression === node &&
      parent.name.text === 'resolve'
    );
  };

  const visit = (node: ts.Node): void => {
    if (
      ts.isIdentifier(node) &&
      node.text === 'Date' &&
      ts.isPropertyAccessExpression(node.parent) &&
      node.parent.expression === node &&
      CLOCKLESS_DATE.has(node.parent.name.text)
    ) {
      return; // Date.parse(…), Date.UTC(…)
    }
    if (ts.isIdentifier(node)) {
      const parent = node.parent;
      const globalMember =
        ts.isPropertyAccessExpression(parent) &&
        parent.name === node &&
        isGlobalObject(parent.expression);
      if (globalMember || (!isOwnName(node) && !isRequireImport(node))) found.push(node.text);
    } else if (
      ts.isStringLiteralLike(node) &&
      ts.isElementAccessExpression(node.parent) &&
      node.parent.argumentExpression === node &&
      isGlobalObject(node.parent.expression)
    ) {
      found.push(node.text);
    }
    ts.forEachChild(node, visit);
  };
  visit(tree);
  return found;
}

/** What an entry point holds besides `export … from`, each as its first line. */
function entryStatementsOf(source: string, fileName = 'x.ts'): string[] {
  const tree = parse(source, fileName);
  return tree.statements
    .filter((statement) => !(ts.isExportDeclaration(statement) && statement.moduleSpecifier))
    .map((statement) => statement.getText(tree).split('\n')[0] ?? '');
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

/** Where a relative specifier leads, relative to `src/` and without its extension. */
const targetOf = (file: string, specifier: string): string =>
  posix.join(posix.dirname(file), specifier).replace(SOURCE_EXTENSION, '');

/**
 * Every way one file breaks the rule: `<file> imports <specifier>`, `<file> uses <global>`,
 * `<file> declares the key <key>`, or `<file> holds <statement>` for the entry point. `file` is
 * relative to `src/`; nothing is read from disk, so a test can feed it any source.
 */
function violationsOf(file: string, source: string): string[] {
  const test = isTestCode(file);
  const contract = isContractFile(file);

  const broken = (specifier: string): boolean => {
    if (specifier === NON_LITERAL || specifier === CREATE_REQUIRE) return true;
    if (specifier.startsWith('.')) {
      const target = targetOf(file, specifier);
      if (target === '..' || target.startsWith('../')) return true; // leaves src/
      if (test) return false;
      if (isTestCode(`${target}.ts`)) return true; // test code would ship with the package
      return contract && isServerFile(`${target}.ts`); // the contract side reaches no Node code
    }
    const name = packageName(specifier);
    if (name === CONVERSATION) return false;
    if (WORKSPACE_PACKAGES.test(specifier)) return true;
    if (name === EFFECT) return contract && !CONTRACT_EFFECT_MODULES.includes(specifier);
    if (test) return !isBuiltin(specifier) && !DEV_DEPENDENCIES.includes(name);
    if (contract) return true; // no builtin, no other package
    return !(specifier.startsWith('node:') && isBuiltin(specifier)); // the server side: Node's own
  };

  const imports = importsOf(source, file)
    .filter(broken)
    .map((specifier) => `${file} imports ${specifier}`);
  const globals = contract
    ? [...new Set(referencesOf(source, file).filter((name) => MACHINE_GLOBALS.includes(name)))]
    : [];
  const keys = effectKeysOf(source, file)
    .filter((key) => !key.startsWith(`${PACKAGE}/`))
    .map((key) => `${file} declares the key ${key}`);
  const statements =
    file === ENTRY
      ? entryStatementsOf(source, file).map((statement) => `${file} holds ${statement}`)
      : [];
  return [...imports, ...globals.map((name) => `${file} uses ${name}`), ...keys, ...statements];
}

/** Every source file under `src/`, relative to it. */
function sourceFiles(dir = ''): string[] {
  return readdirSync(join(SRC, dir), { withFileTypes: true }).flatMap((entry) => {
    const relative = dir === '' ? entry.name : `${dir}/${entry.name}`;
    if (entry.isDirectory()) return sourceFiles(relative);
    return SOURCE_EXTENSION.test(entry.name) && !entry.name.endsWith('.d.ts') ? [relative] : [];
  });
}

/** The source files an entry point loads, through relative imports, with every module outside. */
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

describe('the package is what a harness builds on: a contract side and a Node side', () => {
  it('every source file keeps the rule', () => {
    const violations = sourceFiles().flatMap((file) =>
      violationsOf(file, readFileSync(join(SRC, file), 'utf8')),
    );
    expect(violations).toEqual([]);
  });

  it('the checker sees both sides, and the keys the services declare', () => {
    const files = sourceFiles().filter((file) => !isTestCode(file));
    expect(files).toContain(ENTRY);
    expect(files).toContain(CLIENT);
    expect(files.filter(isContractFile).length).toBeGreaterThan(40);
    expect(files.filter(isServerFile).length).toBeGreaterThan(50);
    expect(
      effectKeysOf(readFileSync(join(SRC, 'server/ProviderHost.ts'), 'utf8'), 'ProviderHost.ts'),
    ).toEqual([`${PACKAGE}/server/ProviderHost`]);
  });

  it('the client entry point, and the root, load only the contract side, effect and the wire', () => {
    for (const entry of [CLIENT, ENTRY, 'modelShortName.ts']) {
      const { files, packages } = reachedFrom(entry);
      expect(
        [...files].filter((file) => !isContractFile(file)),
        entry,
      ).toEqual([]);
      expect(
        [...packages].filter(
          (specifier) =>
            !CONTRACT_EFFECT_MODULES.includes(specifier) && packageName(specifier) !== CONVERSATION,
        ),
        entry,
      ).toEqual([]);
    }
    // The root reaches every contract-side file the provider packages read through it.
    expect(reachedFrom(ENTRY).files.size).toBeGreaterThan(15);
  });

  it("the list of effect's modules holds what the contract side uses, and no more", () => {
    const imported = new Set(
      sourceFiles()
        .filter(isContractFile)
        .flatMap((file) => importsOf(readFileSync(join(SRC, file), 'utf8'), file)),
    );
    expect(CONTRACT_EFFECT_MODULES.filter((module) => !imported.has(module))).toEqual([]);
  });

  it('depends on effect and the wire alone', () => {
    expect(packageJson.name).toBe(PACKAGE);
    expect(Object.keys(packageJson.dependencies ?? {}).sort()).toEqual([CONVERSATION, EFFECT]);
  });

  it('exports only source files that exist: the root and client on the contract side', () => {
    for (const [entry, target] of Object.entries(packageJson.exports)) {
      expect(target.types, entry).toBe(target.import);
      expect(target.import, entry).toMatch(/^\.\/src\/.+\.ts$/);
      const file = target.import.slice('./src/'.length);
      expect(isTestCode(file), entry).toBe(false);
      expect(existsSync(join(SRC, file)), entry).toBe(true);
      expect(isServerFile(file), entry).toBe(entry.startsWith('./server/'));
    }
    expect(packageJson.exports['.']?.import).toBe(`./src/${ENTRY}`);
    expect(packageJson.exports['./client']?.import).toBe(`./src/${CLIENT}`);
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
  ])('the checker reads %s, on either side', (_spelling, source) => {
    const specifier = importsOf(source)[0];
    for (const file of ['settings.ts', 'server/driver.ts']) {
      expect(violationsOf(file, source)).toEqual([`${file} imports ${specifier}`]);
    }
  });

  it('the checker ignores imports in comments and strings', () => {
    const source = "// import x from 'jose';\nconst a = \"import x from 'jose'\";";
    expect(violationsOf('settings.ts', source)).toEqual([]);
  });

  it.each([
    // The contract side: effect, the wire and its own files.
    ['settings.ts', './providerInstance.ts', true],
    ['client.ts', './model.ts', true],
    ['settings.ts', 'effect/Schema', true],
    ['settings.ts', 'effect/http/FetchHttpClient', false],
    ['client.ts', 'effect/process/ChildProcess', false],
    ['settings.ts', 'effect', false],
    ['settings.ts', '@consola/conversation', true],
    ['settings.ts', '@consola/conversation/mcpApp', true],
    ['settings.ts', './server/ProviderHost.ts', false],
    ['client.ts', './server/driver.ts', false],
    ['settings.ts', 'node:path', false],
    ['settings.ts', 'path', false],
    ['settings.ts', '@effect/platform-node/NodeServices', false],
    // The server side: Node's builtins too.
    ['server/driver.ts', './ProviderHost.ts', true],
    ['server/driver.ts', '../serverProvider.ts', true],
    ['server/driver.ts', '@consola/conversation', true],
    ['server/driver.ts', 'effect/process/ChildProcess', true],
    ['server/shell.ts', 'node:child_process', true],
    ['server/shell.ts', 'child_process', false],
    ['server/driver.ts', '@effect/platform-node/NodeServices', false],
    ['server/driver.ts', '@anthropic-ai/claude-agent-sdk', false],
    ['server/driver.ts', '@cursor/sdk', false],
    ['server/driver.ts', 'effect-acp', false],
    // No side reaches another workspace package, t3's copy, test code or out of src/.
    ['server/driver.ts', '@t3tools/contracts', false],
    ['server/driver.ts', '@t3tools/shared/HostProcess', false],
    ['settings.ts', '@t3tools/provider-core/client', false],
    ['server/driver.ts', '@consola/runner-protocol', false],
    ['server/driver.ts', '@consola/harness-testing', false],
    ['server/driver.ts', './driver.test.ts', false],
    ['server/driver.ts', '../testing/symlinks.ts', false],
    ['settings.ts', '../package.json', false],
    ['server/driver.ts', '../../../conversation/src/index.ts', false],
    // Tests and their setup: the package's devDependencies and Node's builtins too.
    ['server/driver.test.ts', '@effect/platform-node/NodeServices', true],
    ['server/driver.test.ts', 'vite-plus/test', true],
    ['server/driver.test.ts', 'node:os', true],
    ['server/driver.test.ts', '../testing/symlinks.ts', true],
    ['testing/gitEnv.ts', '../server/HostProcess.ts', true],
    ['settings.test.ts', 'jose', false],
    ['settings.test.ts', '@t3tools/contracts', false],
    ['settings.test.ts', '@consola/host', false],
    ['server/driver.test.ts', '../../../host/src/testing/machine.ts', false],
  ])('%s importing %s is allowed: %s', (file, specifier, allowed) => {
    expect(violationsOf(file, `import x from '${specifier}';`)).toEqual(
      allowed ? [] : [`${file} imports ${specifier}`],
    );
  });

  it('the checker refuses, on the contract side, every global that reaches the machine', () => {
    for (const name of MACHINE_GLOBALS) {
      expect(violationsOf('client.ts', `const reached = ${name};`)).toEqual([
        `client.ts uses ${name}`,
      ]);
    }
  });

  it.each([
    ['Date.now()', 'const now = Date.now();', ['client.ts uses Date']],
    ['new Date()', 'const now = new Date();', ['client.ts uses Date']],
    ['Date itself', 'const make = Date;', ['client.ts uses Date']],
    ['Date.parse()', "const at = Date.parse('2026-11-29T00:00:00Z');", []],
    ['Date.UTC()', 'const at = Date.UTC(2026, 10, 29);', []],
  ])('the checker reads %s on the contract side', (_name, source, expected) => {
    expect(violationsOf('client.ts', source)).toEqual(expected);
  });

  it('the checker lets the server side and tests reach the machine', () => {
    for (const file of ['server/processGroup.ts', 'client.test.ts', 'testing/providerEnv.ts']) {
      expect(violationsOf(file, 'const now = Date.now(); process.exit(0);')).toEqual([]);
    }
  });

  it.each([
    ['a property read', 'const a = request.process;'],
    ['an object key', 'const a = { process: 1, Date: 2 };'],
    ['a type member', 'type A = { crypto: string; fetch(): void };'],
    ['a string or a comment', "// Date.now()\nconst a = 'performance';"],
    ['a global that does no I/O', 'const a = Number.isSafeInteger(JSON.parse(b).n);'],
  ])('the checker does not report %s', (_name, source) => {
    expect(violationsOf('settings.ts', source)).toEqual([]);
  });

  it.each([
    [
      'a t3 service',
      'class B extends Context.Service<B, 1>()("@t3tools/provider-core/server/B") {}',
    ],
    ['a t3 reference', 'const C = Context.Reference<boolean>("t3/provider/C", { defaultValue });'],
    [
      'a shared reference',
      'const D = Context.Reference<string>("@t3tools/shared/HostProcess/D", {});',
    ],
  ])('the checker refuses a key outside the package: %s', (_name, source) => {
    expect(violationsOf('server/managedProvider.ts', source)).toHaveLength(1);
    expect(violationsOf('server/managedProvider.ts', source)[0]).toMatch(/declares the key /);
  });

  it('the checker allows a key under the package, and refuses one it cannot read', () => {
    const file = 'server/ProviderHost.ts';
    expect(
      violationsOf(file, `class A extends Context.Service<A, 1>()("${PACKAGE}/server/A") {}`),
    ).toEqual([]);
    expect(violationsOf(file, 'class A extends Context.Service<A, 1>()(key) {}')).toEqual([
      `${file} declares the key ${NON_LITERAL}`,
    ]);
  });

  it.each([
    ['code', "export * from './settings.ts';\nconst x = 1;"],
    ['a local export', 'export const x = 1;'],
    ['a server file', "export * from './server/driver.ts';"],
  ])('the checker refuses an entry point holding %s', (_name, source) => {
    expect(violationsOf(ENTRY, source).length).toBeGreaterThan(0);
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
