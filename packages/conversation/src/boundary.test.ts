// @effect-diagnostics nodeBuiltinImport:off - The checker reads the source tree from disk.
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { isBuiltin } from 'node:module';
import { join, posix } from 'node:path';
import * as ts from 'typescript';
import { describe, expect, it } from 'vite-plus/test';

/**
 * Keeps the package a contract that loads anywhere, a browser included: everything that speaks
 * the wire imports it (the host, the orchestration, the clients), so it must carry nothing but
 * the wire. A source file imports only the modules of `effect` it is allowed (`EFFECT_MODULES`,
 * and of a module that also reaches the machine, only the members it lists), `@consola/runner-
 * protocol` (the record's frame, `RUNNER_PROTOCOL`) and other source files in `src/` (never
 * another package, never a `node:` builtin, never test code), and refers to no global that
 * reaches the machine (`process`, `fetch`, `console`, the clock and the timers). `index.ts` is
 * the entry point and holds only `export … from`. Every Effect key it declares (a service, a
 * reference, an RPC middleware) starts with the package's name. Tests may reach the machine and
 * import the package's `devDependencies`, but no file, tests included, imports another workspace
 * package or leaves `src/`.
 */

const SRC = import.meta.dirname;
const ENTRY = 'index.ts';
const PACKAGE = '@consola/conversation';

/** The one package a source file may import, and only the modules of it in `EFFECT_MODULES`. */
const EFFECT = 'effect';

/** Every member of a module. */
const ALL = '*';

/**
 * The modules of `effect` a source file may import, each with the members it may use: `ALL`, or
 * a list. Not "any module of `effect`": some do I/O themselves (`effect/http/FetchHttpClient`
 * calls `fetch`, `effect/process/ChildProcess` spawns), and the wire would reach the machine through
 * them while naming no global. So a module is here only when the wire needs it, and a module that
 * also holds members that reach the machine is listed with the members the wire uses alone:
 * `effect/socket/Socket`, whose `make` wraps a socket it is handed and whose errors are data
 * (a joined frame's refusal), and whose `layerWebSocketConstructorGlobal` calls
 * `globalThis.WebSocket`, and `effect/DateTime`, whose
 * `nowUnsafe` reads the clock. Add a module, or a member, only after reading what it reaches.
 */
const EFFECT_MODULES: Readonly<Record<string, typeof ALL | readonly string[]>> = {
  'effect/Array': ALL,
  'effect/DateTime': ['toEpochMillis'],
  'effect/Effect': ALL,
  'effect/Option': ALL,
  'effect/Predicate': ALL,
  // A success or a failure, as plain data: how `conversationRecord.ts` takes a schema's answer
  // without a throw. It imports only data modules of `effect` (`Equivalence`, `Function`,
  // `Predicate` and its own internals).
  'effect/Result': ALL,
  'effect/Schema': ALL,
  'effect/SchemaAST': ALL,
  'effect/SchemaGetter': ALL,
  'effect/SchemaIssue': ALL,
  'effect/SchemaTransformation': ALL,
  'effect/Struct': ALL,
  'effect/rpc/Rpc': ALL,
  'effect/rpc/RpcGroup': ALL,
  'effect/rpc/RpcMiddleware': ALL,
  'effect/socket/Socket': ['Socket', 'SocketCloseError', 'SocketError', 'make'],
};

/**
 * Globals that reach the machine or the network without an import: the process and its module
 * system, the network, storage, other threads, output, the clock and the timers, and the ways to
 * run code this check cannot read (`eval`, `Function`) or reach the global object by another
 * name. It is a list, not every free name: globals that do no I/O (`Number`, `Object`, `JSON`,
 * `TextEncoder`) stay allowed.
 */
const MACHINE_GLOBALS = [
  // The process, and the module system, which loads what an import would (`module.require`).
  'process',
  'require',
  'module',
  'exports',
  '__dirname',
  '__filename',
  'Buffer',
  'Deno',
  'Bun',
  // The network, storage, cryptography, other threads, the outside world.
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
  // The clock and the timers: the wire's code is handed the time (Effect's `DateTime`).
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
  // Code this check cannot read, and the global object by any name.
  'eval',
  'Function',
  'globalThis',
  'global',
  'window',
  'self',
];

/** What every file, tests included, may never import: another workspace package. */
const WORKSPACE_PACKAGES = '@consola/';

/**
 * The one workspace package every file may import, by its name alone: the frame of an ended
 * session's record lives there (`conversationRecord.ts` builds on it), so the sides that never
 * open an item read it without this package. It keeps this package's rule itself: no dependency,
 * no I/O, loads anywhere (its own `boundary.test.ts`).
 */
const RUNNER_PROTOCOL = '@consola/runner-protocol';

const packageJson = JSON.parse(readFileSync(join(SRC, '..', 'package.json'), 'utf8')) as {
  name: string;
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
  exports: Record<string, { types: string; import: string }>;
};
const DEV_DEPENDENCIES = Object.keys(packageJson.devDependencies ?? {});

const SOURCE_EXTENSION = /\.(?:[cm]?[jt]s|tsx)$/;
const isTestFile = (file: string): boolean => /\.test\.(?:[cm]?[jt]s|tsx)$/.test(file);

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

const isGlobalObject = (node: ts.Node): boolean =>
  ts.isIdentifier(node) && GLOBAL_OBJECTS.has(node.text);

/**
 * Whether an identifier is a property's or a member's own name (`request.process`,
 * `{ fetch: 1 }`, a method, a type member) or a name being declared (a variable, a parameter, a
 * function, a class, an import), rather than a reference to something in scope.
 */
function isOwnName(node: ts.Identifier): boolean {
  const parent = node.parent;
  if (ts.isPropertyAccessExpression(parent)) return parent.name === node;
  if (ts.isQualifiedName(parent)) return parent.right === node;
  if (ts.isBindingElement(parent) || ts.isImportSpecifier(parent)) {
    return parent.name === node || parent.propertyName === node;
  }
  if (ts.isExportSpecifier(parent)) {
    // `export { a } from './y'` names another module's export; `export { a as b }` declares `b`.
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
}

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
      found.push(node.text); // globalThis['fetch']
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

/** Whether an identifier names a member of a module in an `import('…').X.Y` type. */
function inImportTypeQualifier(node: ts.Identifier): boolean {
  let at: ts.Node = node;
  while (ts.isQualifiedName(at.parent)) at = at.parent;
  return ts.isImportTypeNode(at.parent) && at.parent.qualifier === at;
}

/** The members a module of `effect` is listed with, or undefined when it may use them all. */
function listedMembersOf(specifier: string): readonly string[] | undefined {
  const members = EFFECT_MODULES[specifier];
  return members === undefined || members === ALL ? undefined : members;
}

/**
 * Every member of a module listed with its members (`EFFECT_MODULES`) that a source file uses
 * and the list does not name, as `<module>#<member>`: by a named import or re-export, by a type
 * import (`import('…').X`), or through a namespace import, in a value or a type
 * (`Socket.layerWebSocketConstructorGlobal`, `Socket.Socket`). What cannot be read member by
 * member counts as `<module>#*`: a default import, `export *`, a dynamic `import()`,
 * `typeof import('…')`, and the namespace used whole (passed on, spread). It does not follow
 * scopes, so a local that shares a namespace's name is judged as the namespace.
 */
function unlistedMembersOf(source: string, fileName = 'x.ts'): string[] {
  const tree = parse(source, fileName);
  const found: string[] = [];
  const namespaces = new Map<string, { specifier: string; members: readonly string[] }>();
  const check = (specifier: string, members: readonly string[], member: string): void => {
    if (!members.includes(member)) found.push(`${specifier}#${member}`);
  };

  for (const statement of tree.statements) {
    if (
      (ts.isImportDeclaration(statement) || ts.isExportDeclaration(statement)) &&
      statement.moduleSpecifier !== undefined &&
      ts.isStringLiteralLike(statement.moduleSpecifier)
    ) {
      const specifier = statement.moduleSpecifier.text;
      const members = listedMembersOf(specifier);
      if (members === undefined) continue;
      if (ts.isExportDeclaration(statement)) {
        const clause = statement.exportClause;
        if (clause === undefined || !ts.isNamedExports(clause)) found.push(`${specifier}#*`);
        else {
          for (const element of clause.elements) {
            check(specifier, members, (element.propertyName ?? element.name).text);
          }
        }
        continue;
      }
      const clause = statement.importClause;
      if (clause === undefined) continue; // `import '…'` loads the module and uses nothing of it
      if (clause.name !== undefined) found.push(`${specifier}#*`);
      const bindings = clause.namedBindings;
      if (bindings !== undefined && ts.isNamespaceImport(bindings)) {
        namespaces.set(bindings.name.text, { specifier, members });
      } else if (bindings !== undefined) {
        for (const element of bindings.elements) {
          check(specifier, members, (element.propertyName ?? element.name).text);
        }
      }
    }
  }

  const visit = (node: ts.Node): void => {
    if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword) {
      const first = node.arguments[0];
      if (first !== undefined && ts.isStringLiteralLike(first)) {
        if (listedMembersOf(first.text) !== undefined) found.push(`${first.text}#*`);
      }
    } else if (
      ts.isImportTypeNode(node) &&
      ts.isLiteralTypeNode(node.argument) &&
      ts.isStringLiteralLike(node.argument.literal)
    ) {
      const specifier = node.argument.literal.text;
      const members = listedMembersOf(specifier);
      if (members !== undefined) {
        const qualifier = node.qualifier;
        if (node.isTypeOf || qualifier === undefined) found.push(`${specifier}#*`);
        else {
          const first = ts.isIdentifier(qualifier) ? qualifier : qualifier.left;
          check(specifier, members, ts.isIdentifier(first) ? first.text : first.getText(tree));
        }
      }
    } else if (
      ts.isIdentifier(node) &&
      namespaces.has(node.text) &&
      !isOwnName(node) &&
      !inImportTypeQualifier(node)
    ) {
      const { specifier, members } = namespaces.get(node.text)!;
      const parent = node.parent;
      if (ts.isPropertyAccessExpression(parent) && parent.expression === node) {
        check(specifier, members, parent.name.text);
      } else if (ts.isQualifiedName(parent) && parent.left === node) {
        check(specifier, members, parent.right.text);
      } else {
        found.push(`${specifier}#*`);
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(tree);
  return [...new Set(found)];
}

function packageName(specifier: string): string {
  const parts = specifier.split('/');
  return specifier.startsWith('@') ? parts.slice(0, 2).join('/') : (parts[0] ?? specifier);
}

/**
 * Every way one file breaks the rule: `<file> imports <specifier>`, `<file> uses <global>`,
 * `<file> uses <module>#<member>`, `<file> declares the key <key>`, or `<file> holds <statement>`
 * for the entry point. `file` is relative to `src/`; nothing is read from disk, so a test can
 * feed it any source.
 */
function violationsOf(file: string, source: string): string[] {
  const test = isTestFile(file);

  const broken = (specifier: string): boolean => {
    if (specifier === NON_LITERAL || specifier === CREATE_REQUIRE) return true;
    if (specifier.startsWith('.')) {
      const target = posix.join(posix.dirname(file), specifier).replace(SOURCE_EXTENSION, '');
      if (target === '..' || target.startsWith('../')) return true; // leaves src/
      return !test && isTestFile(`${target}.ts`); // test code would ship with the wire
    }
    if (specifier === RUNNER_PROTOCOL) return false;
    if (specifier.startsWith(WORKSPACE_PACKAGES)) return true;
    // Tests may reach the machine, through any module of effect; the wire, only through its list.
    if (packageName(specifier) === EFFECT) {
      return !test && !Object.hasOwn(EFFECT_MODULES, specifier);
    }
    if (!test) return true; // the wire itself imports no other package and no builtin
    return !isBuiltin(specifier) && !DEV_DEPENDENCIES.includes(packageName(specifier));
  };

  const imports = importsOf(source, file)
    .filter(broken)
    .map((specifier) => `${file} imports ${specifier}`);
  const members = test ? [] : unlistedMembersOf(source, file).map((use) => `${file} uses ${use}`);
  const globals = test
    ? []
    : [...new Set(referencesOf(source, file).filter((name) => MACHINE_GLOBALS.includes(name)))];
  const keys = effectKeysOf(source, file)
    .filter((key) => !key.startsWith(`${PACKAGE}/`))
    .map((key) => `${file} declares the key ${key}`);
  const statements =
    file === ENTRY
      ? entryStatementsOf(source, file).map((statement) => `${file} holds ${statement}`)
      : [];
  return [
    ...imports,
    ...members,
    ...globals.map((name) => `${file} uses ${name}`),
    ...keys,
    ...statements,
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

describe('the package is a contract: it does no I/O and imports only effect and runner-protocol', () => {
  it('every source file keeps the rule', () => {
    const violations = sourceFiles().flatMap((file) =>
      violationsOf(file, readFileSync(join(SRC, file), 'utf8')),
    );
    expect(violations).toEqual([]);
  });

  it('the checker sees the source tree, and the key the thread group declares', () => {
    const files = sourceFiles().filter((file) => !isTestFile(file));
    expect(files).toContain(ENTRY);
    expect(files.length).toBeGreaterThan(20);
    expect(effectKeysOf(readFileSync(join(SRC, 'rpc.ts'), 'utf8'), 'rpc.ts')).toEqual([
      `${PACKAGE}/rpc/RpcScopeAuthorization`,
    ]);
  });

  it('depends on effect and runner-protocol alone', () => {
    expect(packageJson.name).toBe(PACKAGE);
    expect(Object.keys(packageJson.dependencies ?? {}).sort()).toEqual(
      [EFFECT, RUNNER_PROTOCOL].sort(),
    );
  });

  it('exports only files under src/ that exist, each its own entry point', () => {
    for (const [entry, target] of Object.entries(packageJson.exports)) {
      expect(target.types, entry).toBe(target.import);
      expect(target.import, entry).toMatch(/^\.\/src\/[^/]+\.ts$/);
      expect(isTestFile(target.import), entry).toBe(false);
      expect(existsSync(join(SRC, '..', target.import)), entry).toBe(true);
    }
    expect(packageJson.exports['.']?.import).toBe(`./src/${ENTRY}`);
  });

  it.each([
    ['import type', "import type { JWTPayload } from 'jose';"],
    ['export … from', "export { SignJWT } from 'jose';"],
    ['export * from', "export * from 'jose';"],
    ['a side-effect import', "import 'jose';"],
    ['dynamic import()', "const loaded = await import('jose');"],
    ['typeof import()', "let loaded: typeof import('jose');"],
    ['require()', "const loaded = require('jose');"],
    ['require.resolve()', "const where = require.resolve('jose');"],
    ['import = require()', "import loaded = require('jose');"],
  ])('the checker reads %s', (_spelling, source) => {
    expect(violationsOf('orchestrationV2.ts', source)).toEqual(['orchestrationV2.ts imports jose']);
  });

  it('the checker ignores imports in comments and strings', () => {
    const source = "// import x from 'jose';\nconst a = \"import x from 'jose'\";";
    expect(violationsOf('orchestrationV2.ts', source)).toEqual([]);
  });

  it.each([
    ['rpc.ts', './orchestrationV2.ts', true],
    ['rpc.ts', 'effect/Schema', true],
    ['rpc.ts', 'effect/rpc/RpcGroup', true],
    ['rpc.ts', 'effect/socket/Socket', true],
    ['rpc.ts', 'effect', false],
    ['rpc.ts', 'effect/http/FetchHttpClient', false],
    ['rpc.ts', 'effect/http/HttpClient', false],
    ['rpc.ts', 'effect/process/ChildProcess', false],
    ['rpc.ts', 'effect/FileSystem', false],
    ['rpc.ts', 'effect/Console', false],
    ['rpc.ts', 'effect/Clock', false],
    ['rpc.ts', 'effect-acp', false],
    ['rpc.ts', '@effect/platform-node/NodeSocket', false],
    ['rpc.ts', '@effect/vitest', false],
    ['rpc.ts', 'vite-plus/test', false],
    ['rpc.ts', 'node:crypto', false],
    ['rpc.ts', 'crypto', false],
    ['rpc.ts', '@t3tools/contracts', false],
    ['rpc.ts', '@t3tools/shared/mcpApp', false],
    ['rpc.ts', '@consola/runner-protocol', true],
    ['rpc.ts', '@consola/runner-protocol/dist/index.js', false],
    ['rpc.ts', '@consola/sandbox', false],
    ['rpc.ts', './orchestrationV2.test.ts', false],
    ['rpc.ts', '../package.json', false],
    ['rpc.ts', '../../../vendor/t3code/packages/contracts/src/index.ts', false],
    ['rpc.test.ts', 'vite-plus/test', true],
    ['rpc.test.ts', '@effect/vitest', true],
    ['rpc.test.ts', 'node:vm', true],
    ['rpc.test.ts', 'typescript', true],
    ['rpc.test.ts', './rpc.ts', true],
    ['rpc.test.ts', 'effect', true],
    ['rpc.test.ts', 'effect/http/FetchHttpClient', true],
    ['rpc.test.ts', 'jose', false],
    ['rpc.test.ts', '@t3tools/contracts', false],
    ['rpc.test.ts', '@consola/host', false],
    ['rpc.test.ts', '../../host/src/testing/hostClient.ts', false],
  ])('%s importing %s is allowed: %s', (file, specifier, allowed) => {
    expect(violationsOf(file, `import * as x from '${specifier}';`)).toEqual(
      allowed ? [] : [`${file} imports ${specifier}`],
    );
  });

  it("the list of effect's modules holds what the wire uses, and no more", () => {
    const sources = sourceFiles()
      .filter((file) => !isTestFile(file))
      .map((file) => [file, readFileSync(join(SRC, file), 'utf8')] as const);
    const imported = new Set(sources.flatMap(([file, source]) => importsOf(source, file)));
    expect(Object.keys(EFFECT_MODULES).filter((module) => !imported.has(module))).toEqual([]);
    for (const [module, members] of Object.entries(EFFECT_MODULES)) {
      if (members === ALL) continue;
      const namespace = new RegExp(`import \\* as (\\w+) from ["']${module}["']`);
      const used = sources.flatMap(([, source]) => {
        const name = namespace.exec(source)?.[1];
        if (name === undefined) return [];
        return [...source.matchAll(new RegExp(`\\b${name}\\.(\\w+)`, 'g'))].map((m) => m[1]);
      });
      // oxlint-disable-next-line typescript/require-array-sort-compare -- strings in code-unit order; only the types allow undefined
      expect([...new Set(used)].sort(), module).toEqual([...members].sort());
    }
  });

  it.each([
    [
      'a namespace member',
      "import * as Socket from 'effect/socket/Socket';\nconst layer = Socket.layerWebSocketConstructorGlobal;",
      'effect/socket/Socket#layerWebSocketConstructorGlobal',
    ],
    [
      'a named import',
      "import { layerWebSocketConstructorGlobal } from 'effect/socket/Socket';",
      'effect/socket/Socket#layerWebSocketConstructorGlobal',
    ],
    [
      'a renamed import',
      "import { makeWebSocket as connect } from 'effect/socket/Socket';",
      'effect/socket/Socket#makeWebSocket',
    ],
    [
      'a type member',
      "import * as Socket from 'effect/socket/Socket';\nlet c: Socket.WebSocketConstructor;",
      'effect/socket/Socket#WebSocketConstructor',
    ],
    [
      'a re-export',
      "export { layerWebSocketConstructorGlobal } from 'effect/socket/Socket';",
      'effect/socket/Socket#layerWebSocketConstructorGlobal',
    ],
    ['export *', "export * from 'effect/socket/Socket';", 'effect/socket/Socket#*'],
    ['a default import', "import Socket from 'effect/socket/Socket';", 'effect/socket/Socket#*'],
    [
      'the namespace used whole',
      "import * as Socket from 'effect/socket/Socket';\nconst all = Socket;",
      'effect/socket/Socket#*',
    ],
    [
      'a dynamic import()',
      "const Socket = await import('effect/socket/Socket');",
      'effect/socket/Socket#*',
    ],
    ['typeof import()', "let S: typeof import('effect/socket/Socket');", 'effect/socket/Socket#*'],
    [
      'an import() type',
      "let c: import('effect/socket/Socket').WebSocketConstructor;",
      'effect/socket/Socket#WebSocketConstructor',
    ],
    [
      'the clock, through DateTime',
      "import * as DateTime from 'effect/DateTime';\nconst now = DateTime.nowUnsafe();",
      'effect/DateTime#nowUnsafe',
    ],
  ])(
    'the checker refuses a member of a listed module the list leaves out: %s',
    (_name, source, use) => {
      expect(violationsOf('socketFrameParts.ts', source)).toEqual([
        `socketFrameParts.ts uses ${use}`,
      ]);
    },
  );

  it('the checker allows the members a listed module is listed with, and every member of the rest', () => {
    const source = [
      "import * as Socket from 'effect/socket/Socket';",
      "import { make } from 'effect/socket/Socket';",
      "import * as DateTime from 'effect/DateTime';",
      "import * as Effect from 'effect/Effect';",
      'export function wrap(socket: Socket.Socket): Socket.Socket {',
      '  return Socket.make({ reader: socket.reader, writer: socket.writer });',
      '}',
      'const at = (time: number) => DateTime.toEpochMillis(time);',
      "let c: import('effect/socket/Socket').Socket;",
      'const sleeps = Effect.sleep(1);',
      'const other = { Socket: 1, DateTime: 2 };',
    ].join('\n');
    expect(violationsOf('socketFrameParts.ts', source)).toEqual([]);
  });

  it('the checker lets tests use any member of any module of effect', () => {
    const source =
      "import * as Socket from 'effect/socket/Socket';\nconst layer = Socket.layerWebSocketConstructorGlobal;";
    expect(violationsOf('socketFrameParts.test.ts', source)).toEqual([]);
  });

  it('the checker refuses every global that reaches the machine', () => {
    for (const name of MACHINE_GLOBALS) {
      expect(violationsOf('mcpApp.ts', `const reached = ${name};`)).toEqual([
        `mcpApp.ts uses ${name}`,
      ]);
    }
  });

  it.each([
    ['Date', 'const now = Date.now();'],
    ['crypto', 'const id = crypto.randomUUID();'],
    ['console', "console.log('reached');"],
    ['process', 'let here: typeof process;'],
    ['window', "window.addEventListener('message', () => {});"],
    ['module', "module.require('node:fs');"],
    ['eval', "(0, eval)('this');"],
    ['Function', "new Function('return this')();"],
  ])('the checker reports %s: %s', (name, source) => {
    expect(violationsOf('mcpApp.ts', source)).toEqual([`mcpApp.ts uses ${name}`]);
  });

  it('the checker reads a global reached through globalThis as that global', () => {
    expect(violationsOf('mcpApp.ts', "void globalThis['fetch']('/');")).toEqual([
      'mcpApp.ts uses globalThis',
      'mcpApp.ts uses fetch',
    ]);
  });

  it.each([
    ['a property read', 'const a = request.process;'],
    ['a method call', 'const a = client.fetch(1);'],
    ['an object key', 'const a = { process: 1, Date: 2 };'],
    ['a type member', 'type A = { crypto: string; fetch(): void };'],
    ['a destructured property', 'function a({ console }: { console: number }) {}'],
    ['a string or a comment', "// Date.now()\nconst a = 'window.parent.postMessage(1)';"],
    ['a global that does no I/O', 'const a = Number.isSafeInteger(JSON.parse(b).n);'],
  ])('the checker does not report %s', (_name, source) => {
    expect(violationsOf('mcpApp.ts', source)).toEqual([]);
  });

  it('the checker lets tests reach the machine', () => {
    expect(violationsOf('mcpApp.test.ts', 'const now = Date.now();')).toEqual([]);
  });

  it.each([
    [
      'an RPC middleware',
      'class A extends RpcMiddleware.Service<A>()("t3/contracts/RpcScopeAuthorization", {}) {}',
    ],
    ['a service', 'class B extends Context.Service<B, number>()("B") {}'],
    ['a reference', 'const C = Context.Reference<string>("@t3tools/shared/C", { defaultValue });'],
    ['an HTTP API middleware', 'class D extends HttpApiMiddleware.Service<D>()("x/D") {}'],
  ])('the checker refuses a key outside the package: %s', (_name, source) => {
    expect(violationsOf('rpc.ts', source)).toHaveLength(1);
    expect(violationsOf('rpc.ts', source)[0]).toMatch(/^rpc\.ts declares the key /);
  });

  it('the checker allows a key under the package, and refuses one it cannot read', () => {
    expect(
      violationsOf(
        'rpc.ts',
        `class A extends RpcMiddleware.Service<A>()("${PACKAGE}/rpc/A", {}) {}`,
      ),
    ).toEqual([]);
    expect(violationsOf('rpc.ts', 'class A extends Context.Service<A, 1>()(key) {}')).toEqual([
      `rpc.ts declares the key ${NON_LITERAL}`,
    ]);
  });

  it.each([
    ['code', "export * from './baseSchemas.ts';\nconst x = 1;"],
    ['a local export', 'export const x = 1;'],
    ['a plain import', "import { ThreadId } from './baseSchemas.ts';"],
    ['a default export', 'export default {};'],
  ])('the checker refuses an entry point holding %s', (_name, source) => {
    expect(violationsOf(ENTRY, source).length).toBeGreaterThan(0);
  });

  it('the checker allows an entry point of exports and comments', () => {
    const source =
      "/** doc */\nexport * from './baseSchemas.ts';\nexport { a, type B } from './rpc.ts';";
    expect(violationsOf(ENTRY, source)).toEqual([]);
  });

  it('the checker refuses an import it cannot read', () => {
    expect(violationsOf('rpc.ts', 'const loaded = await import(name);')).toEqual([
      `rpc.ts imports ${NON_LITERAL}`,
    ]);
    expect(violationsOf('rpc.ts', "const load = createRequire('/');\nload('jose');")).toContain(
      `rpc.ts imports ${CREATE_REQUIRE}`,
    );
  });
});
