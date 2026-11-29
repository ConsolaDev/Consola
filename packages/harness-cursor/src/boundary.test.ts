// @effect-diagnostics nodeBuiltinImport:off - The checker reads the source tree from disk.
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { isBuiltin } from 'node:module';
import { join, posix } from 'node:path';
import * as ts from 'typescript';
import { describe, expect, it } from 'vite-plus/test';

/**
 * Keeps the package one harness, Cursor's, over what every harness builds on, in two sides, with
 * the Cursor SDK loaded in one place.
 *
 * - **The client side**: `client.ts`, `settings.ts` and `usageWindows.ts` (`./client`,
 *   `./settings`), the label, icon, settings form and usage windows a browser reads
 *   (`conversation-client`, 42.24, and t3's chat through `client-runtime` and `shared` today). A
 *   file there imports only harness-core's contract side (its root, `client`, `modelShortName` and
 *   `shared/` entry points), the wire, the modules of `effect` it lists (`CLIENT_EFFECT_MODULES`)
 *   and other client-side files: never harness-core's `server/`, never the SDK, never a `node:`
 *   builtin, and it refers to no global that reaches the machine.
 * - **The server side**: every other source file (`server.ts`, `testing.ts`, `server/`), the Node
 *   half: the driver, the adapter, the SDK's worker and everything they reach. It may also import
 *   harness-core's `server/` entry points, any module of `effect`, the SDK, `jsonc-parser`, `yaml`
 *   and Node's builtins by their `node:` names.
 * - **The SDK loads in one place.** The Cursor SDK is closed source (root `AGENTS.md`,
 *   "Licensing"), and `server/sdk.ts` alone loads it, at run time, with the `require` it makes
 *   (`createRequire`), only `@cursor/sdk` and `@cursor/sdk/sqlite`, and only when Cursor is used
 *   (its test stands in for `createRequire`). Every other mention of the SDK in `src/`, tests
 *   included, is a type (`import type`, `typeof import()`), which loads nothing.
 *
 * No file, tests included, imports another workspace package than `@consola/harness-core` and
 * `@consola/conversation` (each by its name or an entry point it exports, never a path inside it),
 * but the tests and `testing/`, which may also import `@consola/harness-testing`'s entry points;
 * so no `@t3tools/*` (t3's contracts, shared, the lifted server), no other harness, nothing from
 * `vendor/t3code`, nothing outside `src/`. A source file imports no test code. Every Effect key it
 * declares starts with the package's name. Tests (and `testing/`, their setup) may reach the
 * machine and import the package's `devDependencies`.
 */

const SRC = import.meta.dirname;
const PACKAGE = '@consola/harness-cursor';
const SDK = '@cursor/sdk';
/** The one file that loads the SDK, and what it may load (`createRequire`). */
const SDK_LOADER = 'server/sdk.ts';
const SDK_LOADS = ['@cursor/sdk', '@cursor/sdk/sqlite'];
/**
 * The files that may name `createRequire`: the loader, whose loads are read
 * (`requiredThrough`), and its test, which stands in for `node:module`'s `createRequire` to see
 * what the loader asks for.
 */
const CREATE_REQUIRE_FILES = new Set([SDK_LOADER, 'server/sdk.test.ts']);
/** The client side's files: what `./client` and `./settings` load. */
const CLIENT_FILES = ['client.ts', 'settings.ts', 'usageWindows.ts'];

const HARNESS_CORE = '@consola/harness-core';
const CONVERSATION = '@consola/conversation';
const HARNESS_TESTING = '@consola/harness-testing';
const EFFECT = 'effect';
/** The workspace packages any file may import, by their names or their entry points. */
const WORKSPACE_ALLOWED = [HARNESS_CORE, CONVERSATION];
/** The packages a source file of the server side may import, by their names or any module. */
const SERVER_PACKAGES = [EFFECT, SDK, 'jsonc-parser', 'yaml'];
/**
 * The modules of `effect` the client side may import. Not "any module of `effect`": some do I/O
 * themselves (`effect/http/FetchHttpClient` calls `fetch`), and the client side would reach the
 * machine through them while naming no global. Add a module only after reading what it reaches;
 * the test fails on one the side no longer uses.
 */
const CLIENT_EFFECT_MODULES = ['effect/Effect', 'effect/Schema'];
const WORKSPACE_PACKAGES = /^@(consola|t3tools)\//;

/**
 * Globals that reach the machine or the network without an import, which the client side never
 * names: harness-core's list (`packages/harness-core/src/boundary.test.ts`), the one
 * `@consola/conversation`'s test keeps too.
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
  private?: boolean;
  license?: string;
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
  exports: Record<string, { types: string; import: string }>;
};
const DEV_DEPENDENCIES = Object.keys(packageJson.devDependencies ?? {});

const SOURCE_EXTENSION = /\.(?:[cm]?[jt]s|tsx)$/;
const isTestFile = (file: string): boolean => /\.test\.(?:[cm]?[jt]s|tsx)$/.test(file);
/** Test code: a test, or the setup the tests run with. */
const isTestCode = (file: string): boolean => isTestFile(file) || file.startsWith('testing/');
const isClientFile = (file: string): boolean => CLIENT_FILES.includes(file);
const isServerFile = (file: string): boolean => !isClientFile(file) && !isTestCode(file);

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

/**
 * The module specifiers a source file loads code from: every import `importsOf` reads but those
 * that name types alone (`import type`, `export type … from`, `typeof import()`). An
 * `import { type A } from` still loads its module, as `verbatimModuleSyntax` keeps it.
 */
function valueImportsOf(source: string, fileName = 'x.ts'): string[] {
  const tree = parse(source, fileName);
  const specifiers: string[] = [];
  const literal = (node: ts.Node | undefined): string =>
    node && ts.isStringLiteralLike(node) ? node.text : NON_LITERAL;

  const visit = (node: ts.Node): void => {
    if (ts.isImportDeclaration(node)) {
      if (!node.importClause?.isTypeOnly) specifiers.push(literal(node.moduleSpecifier));
    } else if (ts.isExportDeclaration(node)) {
      if (node.moduleSpecifier && !node.isTypeOnly) specifiers.push(literal(node.moduleSpecifier));
    } else if (ts.isExternalModuleReference(node)) {
      specifiers.push(literal(node.expression));
    } else if (ts.isCallExpression(node)) {
      const callee = node.expression;
      const isRequire = ts.isIdentifier(callee) && callee.text === 'require';
      if (callee.kind === ts.SyntaxKind.ImportKeyword || isRequire) {
        specifiers.push(literal(node.arguments[0]));
      }
    }
    if (!ts.isImportTypeNode(node)) ts.forEachChild(node, visit);
  };
  visit(tree);
  return specifiers;
}

const isCreateRequireCall = (node: ts.Node): node is ts.CallExpression => {
  if (!ts.isCallExpression(node)) return false;
  const callee = node.expression;
  const name = ts.isPropertyAccessExpression(callee)
    ? callee.name.text
    : ts.isIdentifier(callee)
      ? callee.text
      : '';
  return name === 'createRequire';
};

/**
 * What a file loads through `createRequire`: the first argument of each call of a variable that
 * holds what `createRequire(…)` returned. A `createRequire` whose result no variable holds, a use
 * of such a variable that is not a call, and a call whose argument is not a plain string are each
 * `NON_LITERAL`, which nothing can check.
 */
function requiredThrough(source: string, fileName = 'x.ts'): string[] {
  const tree = parse(source, fileName);
  const requirers = new Set<string>();
  const loads: string[] = [];
  const find = (node: ts.Node): void => {
    if (isCreateRequireCall(node)) {
      const holder = node.parent;
      if (
        ts.isVariableDeclaration(holder) &&
        holder.initializer === node &&
        ts.isIdentifier(holder.name)
      ) {
        requirers.add(holder.name.text);
      } else {
        loads.push(NON_LITERAL);
      }
    }
    ts.forEachChild(node, find);
  };
  find(tree);
  const visit = (node: ts.Node): void => {
    if (ts.isIdentifier(node) && requirers.has(node.text)) {
      const parent = node.parent;
      if (ts.isVariableDeclaration(parent) && parent.name === node) {
        // the declaration itself
      } else if (ts.isCallExpression(parent) && parent.expression === node) {
        const first = parent.arguments[0];
        loads.push(first && ts.isStringLiteralLike(first) ? first.text : NON_LITERAL);
      } else {
        loads.push(NON_LITERAL);
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(tree);
  return loads;
}

/** `Date`'s members that compute from their arguments alone and read no clock. */
const CLOCKLESS_DATE = new Set(['parse', 'UTC']);

/** Objects whose members are globals, so `globalThis.fetch` refers to `fetch`. */
const GLOBAL_OBJECTS = new Set(['globalThis', 'global', 'window', 'self']);

const isGlobalObject = (node: ts.Node): boolean =>
  ts.isIdentifier(node) && GLOBAL_OBJECTS.has(node.text);

/**
 * Every name a source file refers to, as a value or a type, as harness-core's test reads it: a
 * property's or a member's own name is no reference, nor is a name being declared, nor `require`
 * called as an import; a member of `globalThis` (or `global`, `window`, `self`) refers to the
 * global it names. It does not follow scopes, so a local that shares a global's name is reported.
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
 * Whether a workspace specifier names one of `allowed` by its name or an entry point it exports
 * (`@consola/harness-core/server/HostProcess`), never a path inside it.
 */
function namesWorkspaceEntry(specifier: string, allowed: readonly string[]): boolean {
  if (!allowed.includes(packageName(specifier))) return false;
  return !/\/(src|dist|node_modules)\/|\.[cm]?[jt]sx?$/.test(specifier);
}

/** harness-core's Node side: its `server/` entry points, which the client side never reaches. */
const isHarnessCoreServer = (specifier: string): boolean =>
  specifier === `${HARNESS_CORE}/server` || specifier.startsWith(`${HARNESS_CORE}/server/`);

/** Where a relative specifier leads, relative to `src/` and without its extension. */
const targetOf = (file: string, specifier: string): string =>
  posix.join(posix.dirname(file), specifier).replace(SOURCE_EXTENSION, '');

/**
 * Every way one file breaks the rule: `<file> imports <specifier>`, `<file> loads <specifier>`
 * (the SDK's code, anywhere but the loader), `<file> requires <specifier>` (through the loader's
 * `createRequire`), `<file> uses <global>` or `<file> declares the key <key>`. `file` is relative
 * to `src/`; nothing is read from disk, so a test can feed it any source.
 */
function violationsOf(file: string, source: string): string[] {
  const test = isTestCode(file);
  const client = isClientFile(file);
  const loader = file === SDK_LOADER;

  const broken = (specifier: string): boolean => {
    if (specifier === CREATE_REQUIRE) return !CREATE_REQUIRE_FILES.has(file); // read below
    if (specifier === NON_LITERAL) return true;
    if (specifier.startsWith('.')) {
      const target = targetOf(file, specifier);
      if (target === '..' || target.startsWith('../')) return true; // leaves src/
      if (test) return false;
      if (isTestCode(`${target}.ts`)) return true; // test code would ship with the package
      return client && !isClientFile(`${target}.ts`); // the client side reaches no Node code
    }
    if (WORKSPACE_PACKAGES.test(specifier)) {
      const allowed = test ? [...WORKSPACE_ALLOWED, HARNESS_TESTING] : WORKSPACE_ALLOWED;
      if (!namesWorkspaceEntry(specifier, allowed)) return true;
      return client && isHarnessCoreServer(specifier);
    }
    const name = packageName(specifier);
    if (client) return !CLIENT_EFFECT_MODULES.includes(specifier); // no builtin, SDK or other
    if (SERVER_PACKAGES.includes(name)) return false;
    if (specifier.startsWith('node:') && isBuiltin(specifier)) return false;
    if (test) return !isBuiltin(specifier) && !DEV_DEPENDENCIES.includes(name);
    return true;
  };

  const imports = importsOf(source, file)
    .filter(broken)
    .map((specifier) => `${file} imports ${specifier}`);
  // The SDK's code: never through an import (only its types), and through the loader's
  // `createRequire` alone, which loads nothing else.
  const sdkLoads = valueImportsOf(source, file)
    .filter((specifier) => packageName(specifier) === SDK)
    .map((specifier) => `${file} loads ${specifier}`);
  const requires = (loader ? requiredThrough(source, file) : [])
    .filter((specifier) => !SDK_LOADS.includes(specifier))
    .map((specifier) => `${file} requires ${specifier}`);
  const globals = client
    ? [...new Set(referencesOf(source, file).filter((name) => MACHINE_GLOBALS.includes(name)))]
    : [];
  const keys = effectKeysOf(source, file)
    .filter((key) => !key.startsWith(`${PACKAGE}/`))
    .map((key) => `${file} declares the key ${key}`);
  return [
    ...imports,
    ...sdkLoads,
    ...requires,
    ...globals.map((name) => `${file} uses ${name}`),
    ...keys,
  ];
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

describe("the package is Cursor's harness, a client side and a Node side, with the SDK loaded in one place", () => {
  it('every source file keeps the rule', () => {
    const violations = sourceFiles().flatMap((file) =>
      violationsOf(file, readFileSync(join(SRC, file), 'utf8')),
    );
    expect(violations).toEqual([]);
  });

  it('the checker sees both sides, the SDK loader and the key the SDK service declares', () => {
    const files = sourceFiles().filter((file) => !isTestCode(file));
    expect(files.filter(isClientFile).sort()).toEqual([...CLIENT_FILES].sort());
    expect(files).toEqual(
      expect.arrayContaining(['server.ts', 'testing.ts', 'server/adapter.ts', SDK_LOADER]),
    );
    expect(files.filter(isServerFile).length).toBeGreaterThan(20);
    expect(
      effectKeysOf(readFileSync(join(SRC, 'server/CursorSdk.ts'), 'utf8'), 'CursorSdk.ts'),
    ).toEqual([`${PACKAGE}/server/CursorSdk`]);
    expect(requiredThrough(readFileSync(join(SRC, SDK_LOADER), 'utf8'), SDK_LOADER)).toEqual(
      SDK_LOADS,
    );
  });

  it("the client entry points load only the client side, harness-core's contract side, the wire and effect's listed modules", () => {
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
            !(namesWorkspaceEntry(specifier, WORKSPACE_ALLOWED) && !isHarnessCoreServer(specifier)),
        ),
        entry,
      ).toEqual([]);
    }
    // The usage windows are the client's: a view names and orders them from `./client`.
    expect(reachedFrom('client.ts').files).toContain('usageWindows.ts');
  });

  it("the list of effect's modules holds what the client side uses, and no more", () => {
    const imported = new Set(
      CLIENT_FILES.flatMap((file) => importsOf(readFileSync(join(SRC, file), 'utf8'), file)),
    );
    expect(CLIENT_EFFECT_MODULES.filter((module) => !imported.has(module))).toEqual([]);
  });

  it('is private, MIT, and depends on harness-core, the wire, effect, the Cursor SDK and its two parsers alone', () => {
    expect(packageJson.name).toBe(PACKAGE);
    expect(packageJson.private).toBe(true);
    expect(packageJson.license).toBe('MIT');
    expect(Object.keys(packageJson.dependencies ?? {}).sort()).toEqual(
      [...WORKSPACE_ALLOWED, ...SERVER_PACKAGES].sort(),
    );
    // What harness tests run against is a test kit: listed in devDependencies alone.
    expect(Object.keys(packageJson.devDependencies ?? {})).toContain(HARNESS_TESTING);
  });

  it('exports only source files that exist, none of them test code: `./client` and `./settings` on the client side', () => {
    expect(Object.keys(packageJson.exports).sort()).toEqual([
      './client',
      './server',
      './server/CursorAccountReader',
      './server/CursorAgentSdk',
      './server/CursorAgentSdkProcessRunner',
      './server/CursorSdk',
      './server/CursorUsageAccounts',
      './server/accountUsage',
      './server/worker',
      './settings',
      './testing',
    ]);
    for (const [entry, target] of Object.entries(packageJson.exports)) {
      expect(target.types, entry).toBe(target.import);
      expect(target.import, entry).toMatch(/^\.\/src\/.+\.ts$/);
      const file = target.import.slice('./src/'.length);
      expect(isTestCode(file), entry).toBe(false);
      expect(existsSync(join(SRC, file)), entry).toBe(true);
      expect(isClientFile(file), entry).toBe(entry === './client' || entry === './settings');
    }
  });

  it.each([
    ['import type', "import type { Query } from '@anthropic-ai/claude-agent-sdk';"],
    ['export … from', "export { query } from '@anthropic-ai/claude-agent-sdk';"],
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
    // The client side: harness-core's contract side, the wire, effect's listed modules, its own.
    ['client.ts', './settings.ts', true],
    ['client.ts', './usageWindows.ts', true],
    ['client.ts', '@consola/harness-core/client', true],
    ['settings.ts', '@consola/harness-core', true],
    ['settings.ts', '@consola/harness-core/shared/model', true],
    ['settings.ts', '@consola/conversation', true],
    ['settings.ts', 'effect/Schema', true],
    ['settings.ts', 'effect/http/FetchHttpClient', false],
    ['settings.ts', 'effect', false],
    ['client.ts', '@consola/harness-core/server/HostProcess', false],
    ['client.ts', './server/driver.ts', false],
    ['usageWindows.ts', './server/usageLimits.ts', false],
    ['client.ts', './server.ts', false],
    ['client.ts', 'yaml', false],
    ['settings.ts', 'node:path', false],
    // The server side: harness-core's Node side, any module of effect, its parsers, Node's builtins.
    ['server/driver.ts', './adapter.ts', true],
    ['server/usageLimits.ts', '../usageWindows.ts', true],
    ['server/driver.ts', '@consola/harness-core/server/driver', true],
    ['server/driver.ts', '@consola/conversation', true],
    ['server/adapter.ts', 'effect/process/ChildProcess', true],
    ['server/skills.ts', 'yaml', true],
    ['server/workspaceMcpServers.ts', 'jsonc-parser', true],
    ['server/CursorAgentSdk.ts', 'node:async_hooks', true],
    ['server/CursorAgentSdk.ts', 'async_hooks', false],
    ['server/driver.ts', '@effect/platform-node/NodeServices', false],
    ['server/driver.ts', '@muse-code/sdk', false],
    ['server/driver.ts', 'jose', false],
    // No side reaches another workspace package, t3's copy, test code or out of src/.
    ['server/usageLimits.ts', '@t3tools/shared/usageLimits', false],
    ['server/adapter.ts', '@t3tools/contracts', false],
    ['server/driver.ts', '@consola/harness-muse/server', false],
    ['server/driver.ts', '@consola/harness-acp', false],
    ['server/driver.ts', '@consola/host', false],
    ['server/driver.ts', '@consola/harness-testing/TestProviderHost', false],
    ['server/driver.ts', '@consola/harness-core/src/server/driver.ts', false],
    ['server/driver.ts', './driver.test.ts', false],
    ['server/driver.ts', '../testing/gitEnv.ts', false],
    ['server/driver.ts', '../../../harness-core/src/index.ts', false],
    // Tests and their setup: harness-testing's entry points, devDependencies and Node's builtins.
    ['server/skills.test.ts', '@consola/harness-testing/symlinks', true],
    ['server/driver.test.ts', '@consola/harness-testing/TestProviderHost', true],
    ['server/driver.test.ts', '@effect/platform-node/NodeServices', true],
    ['server/driver.test.ts', 'vite-plus/test', true],
    ['server/adapter.test.ts', 'node:net', true],
    ['testing/gitEnv.ts', '@consola/harness-testing/gitRepositoryEnv', true],
    ['server/skills.test.ts', '@t3tools/shared/testing/symlinks', false],
    ['server/driver.test.ts', '@consola/harness-testing/src/fakeCli.ts', false],
    ['server/driver.test.ts', 'jose', false],
    ['server/driver.test.ts', '../../../host/src/testing/machine.ts', false],
  ])('%s importing %s is allowed: %s', (file, specifier, allowed) => {
    expect(violationsOf(file, `import x from '${specifier}';`)).toEqual(
      allowed ? [] : [`${file} imports ${specifier}`],
    );
  });

  it.each([
    ['import type', "import type { SDKModel } from '@cursor/sdk';", []],
    ['export type … from', "export type { SDKModel } from '@cursor/sdk';", []],
    ['typeof import()', "let sdk: typeof import('@cursor/sdk/sqlite');", []],
    ['import', "import { Agent } from '@cursor/sdk';", ['loads @cursor/sdk']],
    ['import { type … }', "import { type SDKModel } from '@cursor/sdk';", ['loads @cursor/sdk']],
    ['a side-effect import', "import '@cursor/sdk';", ['loads @cursor/sdk']],
    ['export … from', "export { Agent } from '@cursor/sdk';", ['loads @cursor/sdk']],
    [
      'dynamic import()',
      "const sdk = await import('@cursor/sdk/sqlite');",
      ['loads @cursor/sdk/sqlite'],
    ],
    ['require()', "const sdk = require('@cursor/sdk');", ['loads @cursor/sdk']],
  ])('the checker lets the SDK in as types alone: %s', (_spelling, source, expected) => {
    for (const file of ['server/adapter.ts', 'server/adapter.test.ts', SDK_LOADER]) {
      expect(violationsOf(file, source)).toEqual(expected.map((what) => `${file} ${what}`));
    }
    // On the client side, not even as types.
    expect(violationsOf('settings.ts', source)).toEqual(
      expect.arrayContaining([`settings.ts imports ${importsOf(source)[0]}`]),
    );
  });

  it('the checker lets the loader alone load the SDK, and nothing else, through createRequire', () => {
    const loads = [
      "import * as NodeModule from 'node:module';",
      'const load = NodeModule.createRequire(import.meta.url);',
      "export const sdk = () => load('@cursor/sdk');",
      "export const sqlite = () => load('@cursor/sdk/sqlite');",
    ].join('\n');
    expect(violationsOf(SDK_LOADER, loads)).toEqual([]);
    for (const file of ['server/adapter.ts', 'server/adapter.test.ts']) {
      expect(violationsOf(file, loads)).toEqual(
        expect.arrayContaining([`${file} imports ${CREATE_REQUIRE}`]),
      );
    }
    const other = (body: string) =>
      violationsOf(
        SDK_LOADER,
        `import * as NodeModule from 'node:module';\nconst load = NodeModule.createRequire(import.meta.url);\n${body}`,
      );
    expect(other("load('jose');")).toEqual([`${SDK_LOADER} requires jose`]);
    expect(other('load(name);')).toEqual([`${SDK_LOADER} requires ${NON_LITERAL}`]);
    expect(other('export const loader = load;')).toEqual([`${SDK_LOADER} requires ${NON_LITERAL}`]);
    expect(
      violationsOf(
        SDK_LOADER,
        "import { createRequire } from 'node:module';\ncreateRequire('/')('jose');",
      ),
    ).toEqual([`${SDK_LOADER} requires ${NON_LITERAL}`]);
  });

  it('the checker refuses, on the client side, every global that reaches the machine', () => {
    for (const name of MACHINE_GLOBALS) {
      expect(violationsOf('client.ts', `const reached = ${name};`)).toEqual([
        `client.ts uses ${name}`,
      ]);
    }
    expect(violationsOf('client.ts', "const at = Date.parse('2026-11-29T00:00:00Z');")).toEqual([]);
  });

  it('the checker lets the server side and tests reach the machine', () => {
    for (const file of ['server/auth.ts', 'client.test.ts', 'testing/providerEnv.ts']) {
      expect(violationsOf(file, 'const now = Date.now(); process.exit(0);')).toEqual([]);
    }
  });

  it('the checker refuses a key outside the package, and one it cannot read', () => {
    const file = 'server/CursorSdk.ts';
    expect(
      violationsOf(
        file,
        'class S extends Context.Service<S, 1>()("@t3tools/provider-cursor/server/CursorSdk") {}',
      ),
    ).toEqual([`${file} declares the key @t3tools/provider-cursor/server/CursorSdk`]);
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
