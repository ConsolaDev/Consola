// @effect-diagnostics nodeBuiltinImport:off - The checker reads the source tree from disk.
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { isBuiltin } from 'node:module';
import { join, posix } from 'node:path';
import * as ts from 'typescript';
import { describe, expect, it } from 'vite-plus/test';

/**
 * Keeps the package a client that loads in a browser: the desktop's renderer and cloud-web's
 * services draw their conversations over it, and `conversation-ui` with them. Among packages, a
 * source file imports only:
 *
 * - `@consola/conversation`, the wire, any of its entry points (a contract that does no I/O, by
 *   its own boundary test);
 * - `@consola/harness-core`'s contract side: its root, `client`, `modelShortName` and `shared/…`
 *   entry points, never `server/…` or `testing`;
 * - each harness's client side, `@consola/harness-<name>/client` and `/settings` (labels, icons,
 *   settings forms), which each harness's boundary test holds to doing no I/O, never its `server`
 *   or `testing` entries, and nothing of `@consola/harness-testing`;
 * - the modules of `effect` listed in `EFFECT_MODULES` (of a module that also reaches the
 *   machine, only the members it lists).
 *
 * No `@t3tools/*` package, no other workspace package, no `node:` builtin, no SDK, and no global
 * that reaches the machine (`MACHINE_GLOBALS`: `fetch`, `WebSocket`, the clock, the timers,
 * storage, `window`, and what else reaches the network or another page: `Image`,
 * `RTCPeerConnection`, `WebTransport`, `open`, `postMessage`, `BroadcastChannel`, `MessageChannel`,
 * `MessagePort`). The client does its I/O only through the services the app hands in:
 * `Socket.WebSocketConstructor` for its socket, `HttpClient.HttpClient` for the host's routes
 * before the socket, or a port the app relays to its host (the MessagePort driver's `PortProvider`,
 * read through its own `HostPort` type, never the global's name), `SecureRandom` for a command's
 * id, and Effect's own clock and random for its timers and its backoff, which a test replaces.
 * `TIMER_FILES` names the one file that keeps a page timer, and why.
 *
 * Every entry point is walked (`reachedFrom`): what each loads must keep the rule, and none may
 * load test code (`*.test.ts`, `testing/`). Every Effect key the package declares starts with its
 * name. Tests (and `testing/`, their setup) may reach the machine and import the package's
 * `devDependencies` (the host's replay session among them), but no `@t3tools/*` package and
 * nothing outside `src/`.
 */

const SRC = import.meta.dirname;
const PACKAGE = '@consola/conversation-client';

const EFFECT = 'effect';

/** Every member of a module. */
const ALL = '*';

/**
 * The modules of `effect` a source file may import, each with the members it may use: `ALL`, or
 * a list. Not "any module of `effect`": some do I/O themselves (`effect/http/FetchHttpClient`
 * calls `fetch`, `effect/process/ChildProcess` spawns), and the client would reach the machine
 * through them while naming no global. A module that also holds members that reach the machine
 * is listed with the members the client uses alone: `effect/socket/Socket`, whose
 * `layerWebSocketConstructorGlobal` calls `globalThis.WebSocket` (the client opens its socket
 * with the constructor it is handed, `WebSocketConstructor`, or makes one over the port it is
 * handed, with `make` and the socket's errors); `effect/crypto/SecureRandom`, whose
 * `layerWebCrypto` and synchronous ids read `globalThis.crypto`; `effect/DateTime`, whose `now`
 * and `nowUnsafe` read the clock; `effect/http/HttpClient`, the service alone; and
 * `effect/rpc/RpcClient`, whose HTTP and worker protocols reach the network and other threads.
 * `effect/Clock` and `effect/Random` are Effect's services, which the runtime or a test provides.
 * Add a module, or a member, only after reading what it reaches.
 */
const EFFECT_MODULES: Readonly<Record<string, typeof ALL | readonly string[]>> = {
  'effect/Array': ALL,
  'effect/Cause': ALL,
  'effect/Clock': ALL,
  'effect/Context': ALL,
  'effect/DateTime': [
    'DateTime',
    'Utc',
    'formatIso',
    'isLessThan',
    'make',
    'makeUnsafe',
    'toEpochMillis',
  ],
  'effect/Deferred': ALL,
  'effect/Duration': ALL,
  'effect/Effect': ALL,
  'effect/Exit': ALL,
  'effect/Fiber': ALL,
  'effect/Layer': ALL,
  'effect/Option': ALL,
  'effect/Predicate': ALL,
  'effect/PubSub': ALL,
  'effect/Queue': ALL,
  'effect/Random': ALL,
  'effect/Redacted': ALL,
  'effect/Ref': ALL,
  'effect/Result': ALL,
  'effect/Schedule': ALL,
  'effect/Schema': ALL,
  'effect/Scope': ALL,
  'effect/Stream': ALL,
  'effect/SubscriptionRef': ALL,
  'effect/crypto/SecureRandom': ['SecureRandom'],
  'effect/encoding/Base64': ALL,
  'effect/encoding/Base64Url': ALL,
  'effect/http/Headers': ['CurrentRedactedNames'],
  'effect/http/HttpClient': ['HttpClient'],
  'effect/http/HttpClientRequest': ALL,
  'effect/http/HttpClientResponse': ALL,
  'effect/rpc/Rpc': ALL,
  'effect/rpc/RpcClient': ['ConnectionHooks', 'Protocol', 'make', 'makeProtocolSocket'],
  'effect/rpc/RpcClientError': ALL,
  'effect/rpc/RpcGroup': ALL,
  'effect/rpc/RpcSerialization': ['layerJson'],
  'effect/socket/Socket': [
    'Socket',
    'SocketCloseError',
    'SocketError',
    'SocketErrorReason',
    'SocketReadError',
    'SocketUpgradeError',
    'SocketWriteError',
    'WebSocketConstructor',
    'Writer',
    'isCloseEvent',
    'layerWebSocket',
    'make',
  ],
};

/** The wire: every entry point of it. */
const CONVERSATION = '@consola/conversation';
/** harness-core's contract side: its root, `client` and `modelShortName`, and `shared/…`. */
const HARNESS_CORE = '@consola/harness-core';
const HARNESS_CORE_ENTRIES = new Set(['', 'client', 'modelShortName']);
const HARNESS_CORE_SHARED = 'shared/';
/** A harness package and the entry after its name. */
const HARNESS_PACKAGE = /^@consola\/(harness-[a-z0-9-]+)(?:\/(.*))?$/;
/** A harness's client side: the only entries of a harness package the client reads. */
const HARNESS_CLIENT_ENTRIES = new Set(['client', 'settings']);
/** The test kit: no entry of it is a client side. */
const HARNESS_TESTING = 'harness-testing';

/** Whether a source file may import the workspace package `specifier` names. */
function workspaceImportAllowed(specifier: string): boolean {
  if (specifier === CONVERSATION || specifier.startsWith(`${CONVERSATION}/`)) return true;
  const harness = HARNESS_PACKAGE.exec(specifier);
  if (harness === null) return false;
  const [, name, entry = ''] = harness;
  if (name === HARNESS_TESTING) return false;
  if (`@consola/${name}` === HARNESS_CORE) {
    return (
      HARNESS_CORE_ENTRIES.has(entry) ||
      (entry.startsWith(HARNESS_CORE_SHARED) && entry !== HARNESS_CORE_SHARED)
    );
  }
  return HARNESS_CLIENT_ENTRIES.has(entry);
}

/**
 * Globals that reach the machine or the network without an import: the process and its module
 * system, the network, storage, other threads, output, the clock and the timers, and the ways to
 * run code this check cannot read (`eval`, `Function`) or reach the global object by another
 * name. It is a list, not every free name: globals that do no I/O (`URL`, `JSON`, `TextEncoder`,
 * `Intl`) stay allowed. `@consola/conversation`'s boundary test keeps the same list.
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
  'open',
  'postMessage',
  'BroadcastChannel',
  'MessageChannel',
  'MessagePort',
  'Image',
  'RTCPeerConnection',
  'WebTransport',
]);

/**
 * The files that may use a timer, and only these timers. The MCP app bridge runs in the page,
 * outside any Effect runtime, beside the frame it talks to (t3's `mcpApps/host.ts`): it waits a
 * moment for an app to answer its teardown before the frame goes, and that wait is its one timer.
 */
const TIMER_FILES: Readonly<Record<string, readonly string[]>> = {
  'mcpApps/host.ts': ['setTimeout', 'clearTimeout'],
};

/** What every file, tests included, may never import: t3's own packages, by their scope. */
const T3_PACKAGES = '@t3tools/';
/** Every other workspace package starts with this. */
const WORKSPACE_PACKAGES = '@consola/';

const packageJson = JSON.parse(readFileSync(join(SRC, '..', 'package.json'), 'utf8')) as {
  name: string;
  license: string;
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
  exports: Record<string, { types: string; import: string }>;
};
const DEV_DEPENDENCIES = Object.keys(packageJson.devDependencies ?? {});

const SOURCE_EXTENSION = /\.(?:[cm]?[jt]s|tsx)$/;
const isTestFile = (file: string): boolean => /\.test\.(?:[cm]?[jt]s|tsx)$/.test(file);
/** Test code: a test, or the setup the tests run with. */
const isTestCode = (file: string): boolean => isTestFile(file) || file.startsWith('testing/');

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

/** Where a relative specifier leads, relative to `src/` and without its extension. */
const targetOf = (file: string, specifier: string): string =>
  posix.join(posix.dirname(file), specifier).replace(SOURCE_EXTENSION, '');

/**
 * Every way one file breaks the rule: `<file> imports <specifier>`, `<file> uses <global>`,
 * `<file> uses <module>#<member>` or `<file> declares the key <key>`. `file` is relative to
 * `src/`; nothing is read from disk, so a test can feed it any source.
 */
function violationsOf(file: string, source: string): string[] {
  const test = isTestCode(file);

  const broken = (specifier: string): boolean => {
    if (specifier === NON_LITERAL) return true;
    // A test finds the host's files on disk (`testing/replayHost.ts`); the client loads no module it cannot name.
    if (specifier === CREATE_REQUIRE) return !test;
    if (specifier.startsWith('.')) {
      const target = targetOf(file, specifier);
      if (target === '..' || target.startsWith('../')) return true; // leaves src/
      return !test && isTestCode(`${target}.ts`); // test code would ship with the client
    }
    if (specifier.startsWith(T3_PACKAGES)) return true; // t3's own packages, tests included
    if (specifier.startsWith(WORKSPACE_PACKAGES)) {
      if (workspaceImportAllowed(specifier)) return false;
      return !test || !DEV_DEPENDENCIES.includes(packageName(specifier));
    }
    // Tests may reach the machine, through any module of effect; the client, through its list.
    if (packageName(specifier) === EFFECT) {
      return !test && !Object.hasOwn(EFFECT_MODULES, specifier);
    }
    if (!test) return true; // the client imports no other package and no builtin
    return !isBuiltin(specifier) && !DEV_DEPENDENCIES.includes(packageName(specifier));
  };

  const imports = importsOf(source, file)
    .filter(broken)
    .map((specifier) => `${file} imports ${specifier}`);
  const members = test ? [] : unlistedMembersOf(source, file).map((use) => `${file} uses ${use}`);
  const allowedTimers = TIMER_FILES[file] ?? [];
  const globals = test
    ? []
    : [
        ...new Set(
          referencesOf(source, file).filter(
            (name) => MACHINE_GLOBALS.has(name) && !allowedTimers.includes(name),
          ),
        ),
      ];
  const keys = effectKeysOf(source, file)
    .filter((key) => !key.startsWith(`${PACKAGE}/`))
    .map((key) => `${file} declares the key ${key}`);
  return [...imports, ...members, ...globals.map((name) => `${file} uses ${name}`), ...keys];
}

/**
 * What each source file on disk imports, and how it breaks the rule, each read once: every entry
 * point's walk reaches most of the same files, and parsing them again for each one is what made
 * the walk slow (45 entry points).
 */
const importsOnDisk = new Map<string, readonly string[]>();
const violationsOnDisk = new Map<string, readonly string[]>();

function importsOfFile(file: string): readonly string[] {
  let found = importsOnDisk.get(file);
  if (found === undefined) {
    found = importsOf(readFileSync(join(SRC, file), 'utf8'), file);
    importsOnDisk.set(file, found);
  }
  return found;
}

function violationsOfFile(file: string): readonly string[] {
  let found = violationsOnDisk.get(file);
  if (found === undefined) {
    found = violationsOf(file, readFileSync(join(SRC, file), 'utf8'));
    violationsOnDisk.set(file, found);
  }
  return found;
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
    for (const specifier of importsOfFile(file)) {
      if (specifier.startsWith('.')) walk(`${targetOf(file, specifier)}.ts`);
      else packages.add(specifier);
    }
  };
  walk(entry);
  return { files, packages };
}

/** Every entry point's file, relative to `src/`. */
const entryFiles = Object.values(packageJson.exports).map((target) =>
  target.import.slice('./src/'.length),
);

describe('the package is a client a browser loads: the wire, harness client sides and effect', () => {
  it('every source file keeps the rule', () => {
    const violations = sourceFiles().flatMap((file) => violationsOfFile(file));
    expect(violations).toEqual([]);
  });

  it('every entry point reaches only source files that keep the rule, and no test code', () => {
    for (const entry of entryFiles) {
      const { files, packages } = reachedFrom(entry);
      for (const file of files) {
        expect(existsSync(join(SRC, file)), `${entry} reaches ${file}`).toBe(true);
        expect(isTestCode(file), `${entry} reaches ${file}`).toBe(false);
        expect(violationsOfFile(file), file).toEqual([]);
      }
      for (const specifier of packages) {
        const allowed =
          workspaceImportAllowed(specifier) ||
          (packageName(specifier) === EFFECT && Object.hasOwn(EFFECT_MODULES, specifier));
        expect(allowed, `${entry} reaches ${specifier}`).toBe(true);
      }
    }
  });

  it('the walk sees the thread path: the supervisor, the session, the follower, the MCP app host', () => {
    const reached = new Set(entryFiles.flatMap((entry) => [...reachedFrom(entry).files]));
    for (const file of [
      'connection/supervisor.ts',
      'connection/host.ts',
      'rpc/session.ts',
      'authorization/remote.ts',
      'state/thread.ts',
      'state/conversation.ts',
      'operations/commands.ts',
      'work-log/presentation.ts',
      'mcpApps/host.ts',
      'providerClients.ts',
    ]) {
      expect(reached.has(file), file).toBe(true);
    }
    const packages = new Set(entryFiles.flatMap((entry) => [...reachedFrom(entry).packages]));
    expect(packages).toContain('@consola/harness-claude/client');
    expect(packages).toContain('@consola/conversation');
  });

  it('the checker sees the keys the package declares, each under its name', () => {
    const keys = sourceFiles()
      .filter((file) => !isTestCode(file))
      .flatMap((file) => effectKeysOf(readFileSync(join(SRC, file), 'utf8'), file));
    expect(keys).toContain(`${PACKAGE}/connection/supervisor/EnvironmentSupervisor`);
    expect(keys).toContain(`${PACKAGE}/rpc/session/RpcSessionFactory`);
    for (const key of keys) expect(key.startsWith(`${PACKAGE}/`), key).toBe(true);
  });

  it('is MIT, and depends on the wire, harness-core, the harnesses and effect alone', () => {
    expect(packageJson.name).toBe(PACKAGE);
    expect(packageJson.license).toBe('MIT');
    for (const name of Object.keys(packageJson.dependencies ?? {})) {
      const allowed =
        name === EFFECT ||
        name === CONVERSATION ||
        name === HARNESS_CORE ||
        (HARNESS_PACKAGE.test(name) && name !== `@consola/${HARNESS_TESTING}`);
      expect(allowed, name).toBe(true);
    }
    expect(packageJson.devDependencies ?? {}).not.toHaveProperty(`@consola/${HARNESS_TESTING}`);
  });

  it('exports only files under src/ that exist, none of them test code', () => {
    for (const [entry, target] of Object.entries(packageJson.exports)) {
      expect(target.types, entry).toBe(target.import);
      expect(target.import, entry).toMatch(/^\.\/src\/.+\.ts$/);
      expect(isTestCode(target.import.slice('./src/'.length)), entry).toBe(false);
      expect(existsSync(join(SRC, '..', target.import)), entry).toBe(true);
    }
  });

  it.each([
    ['import type', "import type { ServerConfig } from '@t3tools/contracts';"],
    ['export … from', "export { WsRpcGroup } from '@t3tools/contracts';"],
    ['export * from', "export * from '@t3tools/contracts';"],
    ['a side-effect import', "import '@t3tools/contracts';"],
    ['dynamic import()', "const loaded = await import('@t3tools/contracts');"],
    ['typeof import()', "let loaded: typeof import('@t3tools/contracts');"],
    ['require()', "const loaded = require('@t3tools/contracts');"],
  ])('the checker reads %s', (_spelling, source) => {
    expect(violationsOf('rpc/session.ts', source)).toEqual([
      'rpc/session.ts imports @t3tools/contracts',
    ]);
  });

  it.each([
    ['@consola/conversation', true],
    ['@consola/conversation/socketFrameParts', true],
    ['@consola/harness-core', true],
    ['@consola/harness-core/client', true],
    ['@consola/harness-core/modelShortName', true],
    ['@consola/harness-core/shared/toolOutput', true],
    ['@consola/harness-claude/client', true],
    ['@consola/harness-pi/settings', true],
    ['effect/Schema', true],
    ['effect/socket/Socket', true],
    ['../rpc/client.ts', true],
    ['@consola/harness-core/server/driver', false],
    ['@consola/harness-core/shared/', false],
    ['@consola/harness-core/testing', false],
    ['@consola/harness-claude/server', false],
    ['@consola/harness-claude/testing', false],
    ['@consola/harness-codex', false],
    ['@consola/harness-testing/replayTranscript', false],
    ['@consola/harness-testing/client', false],
    ['@consola/host', false],
    ['@consola/runner-protocol', false],
    ['@t3tools/client-runtime/rpc', false],
    ['@t3tools/shared/mcpApp', false],
    ['effect', false],
    ['effect/http/FetchHttpClient', false],
    ['effect/process/ChildProcess', false],
    ['effect/FileSystem', false],
    ['@effect/platform-node/NodeSocket', false],
    ['@anthropic-ai/claude-agent-sdk', false],
    ['@cursor/sdk', false],
    ['gt-i18n', false],
    ['node:crypto', false],
    ['crypto', false],
    ['vite-plus/test', false],
    ['../../package.json', false],
    ['../testing/replayHost.ts', false],
    ['../conversation.test.ts', false],
  ])('a source file may import %s: %s', (specifier, allowed) => {
    const violations = violationsOf('connection/host.ts', `import * as x from '${specifier}';`);
    expect(violations.length === 0, specifier).toBe(allowed);
  });

  it("refuses a listed module's other members, by name or through its namespace", () => {
    expect(
      violationsOf(
        'connection/host.ts',
        "import * as Socket from 'effect/socket/Socket';\nconst l = Socket.layerWebSocketConstructorGlobal;",
      ),
    ).toEqual(['connection/host.ts uses effect/socket/Socket#layerWebSocketConstructorGlobal']);
    expect(
      violationsOf(
        'connection/host.ts',
        "import { layerWebCrypto } from 'effect/crypto/SecureRandom';",
      ),
    ).toEqual(['connection/host.ts uses effect/crypto/SecureRandom#layerWebCrypto']);
    expect(
      violationsOf(
        'connection/host.ts',
        "import * as Socket from 'effect/socket/Socket';\nconst s: Socket.Socket = Socket.make(x);",
      ),
    ).toEqual([]);
  });

  it('refuses every global that reaches the machine, and lets the MCP app host keep its timer', () => {
    for (const name of ['fetch', 'WebSocket', 'localStorage', 'window', 'console', 'setTimeout']) {
      expect(violationsOf('state/thread.ts', `${name}(1);`), name).toEqual([
        `state/thread.ts uses ${name}`,
      ]);
    }
    expect(violationsOf('state/thread.ts', 'globalThis.fetch(url);')).toContain(
      'state/thread.ts uses fetch',
    );
    expect(violationsOf('state/thread.ts', 'const u = new URL(x); JSON.parse(y);')).toEqual([]);
    expect(violationsOf('state/thread.ts', 'const t = Date.now();')).toEqual([
      'state/thread.ts uses Date',
    ]);
    expect(violationsOf('mcpApps/host.ts', 'setTimeout(f, 1); clearTimeout(t);')).toEqual([]);
    expect(violationsOf('mcpApps/host.ts', 'fetch(url);')).toEqual(['mcpApps/host.ts uses fetch']);
  });

  it("lets tests reach the machine and their devDependencies, never t3's packages", () => {
    expect(
      violationsOf(
        'conversation.test.ts',
        "import { spawn } from 'node:child_process';\nimport { loadReplay } from '@consola/host/src/testing/replay.ts';\nfetch(url);",
      ),
    ).toEqual([]);
    expect(
      violationsOf('testing/replayHost.ts', "import { x } from '@t3tools/contracts';"),
    ).toEqual(['testing/replayHost.ts imports @t3tools/contracts']);
    expect(violationsOf('conversation.test.ts', "import { x } from '@consola/runner';")).toEqual([
      'conversation.test.ts imports @consola/runner',
    ]);
  });

  it('refuses a key outside the package, and one it cannot read', () => {
    expect(
      violationsOf(
        'rpc/session.ts',
        'export class S extends Context.Service<S, {}>()("@t3tools/client-runtime/rpc/session/S") {}',
      ),
    ).toEqual(['rpc/session.ts declares the key @t3tools/client-runtime/rpc/session/S']);
    expect(
      violationsOf('rpc/session.ts', 'export class S extends Context.Service<S, {}>()(KEY) {}'),
    ).toEqual([`rpc/session.ts declares the key ${NON_LITERAL}`]);
  });
});
