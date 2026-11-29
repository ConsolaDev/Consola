// @effect-diagnostics nodeBuiltinImport:off - The checker reads the source tree from disk.
import { readdirSync, readFileSync } from 'node:fs';
import { isBuiltin } from 'node:module';
import { join, posix } from 'node:path';
import * as ts from 'typescript';
import { describe, expect, it } from 'vite-plus/test';

/**
 * Keeps the dependency rule: imports point inward only. The host is one package with two programs
 * over a shared core. The core is three rings: `core` holds the pure decisions and the types they
 * speak of, `runtime` the Effect services over Consola's packages (the thread runtime, its
 * composition, the harnesses it registers), `adapters` what touches the outside (the RPC server,
 * t3's HTTP calls, the shell). Each program is a folder of its own with the same three rings over
 * the core's (`session/`, the session host: the pass, the stdout lines, the idle exit, agent runs;
 * `machine/`, the machine host, to come), and the core reaches neither. A program's entry
 * (`session/main.ts`, the session host's bin and its bundle's entry) and its wiring
 * (`session/bin.ts`) sit in its folder, and none of its rings reaches them. Every `core` ring also reaches no global that touches the machine (`process`,
 * `fetch`, `WebSocket`, timers). Test files are exempt from the layer rules, since they wire real
 * pieces together the way the ring does.
 *
 * To add a ring, add a row to `LAYERS` and a case to the table of allowed imports below.
 */

const SRC = import.meta.dirname;

/** Every package and every `node:` builtin. */
const ANY_PACKAGE = '*';
/** Every `node:` builtin, however it is spelled. */
const NODE_BUILTINS = 'node:*';
/**
 * The test kits: `@consola/harness-testing` (t3's `provider-testing`, forked out of the copy), any
 * package's `testing` entry (`@consola/harness-claude/testing`), and any `testkit` module of the
 * orchestration (`@consola/orchestration/orchestration-v2/testkit/…`, `….testkit.ts`, and its
 * `testing` entry). Replays and fakes are for tests
 * only. A kit is known by those names alone: a package that exports one under another name (a
 * harness's `fixtures` entry, say) extends `matches`'s `TEST_KITS` case in the same change.
 * Codex's app-server replay was one too until it left the copy with its package: as
 * `@consola/codex-protocol/replay` it is a Consola package's, which no ring names (`NEVER`).
 */
const TEST_KITS = 'test-kits';

type Layer = {
  /** A folder under `src/`, or a file there without its extension. */
  at: string;
  /** The layers its relative imports may reach. */
  reaches: string[];
  /** Packages it may not import: a name, a scope (`@scope/*`), `node:*` or `*`. */
  refuses: string[];
  /** Globals it may not refer to. */
  noGlobals: string[];
  /**
   * The Consola packages it may import, each by its exact name (never a path inside it), though
   * `NEVER` refuses every other: the contract the host speaks with its runner and its cell. A test
   * file takes the list of the module it sits beside (`adapters/x.test.ts`, `adapters`'s).
   */
  consola: string[];
  /**
   * Whether it may use a test seam (a name ending in `ForTests`) as tests do: only for a ring
   * that nothing but tests reaches, so a seam it uses still never reaches the host's own code.
   */
  testSeams?: true;
};

/** Globals that reach the machine or the network without an import, timers included. */
const MACHINE_GLOBALS = [
  'process',
  'fetch',
  'require',
  'XMLHttpRequest',
  'WebSocket',
  'setTimeout',
  'setInterval',
  'setImmediate',
  'globalThis',
  'global',
];

/**
 * What a runner, its cell and the session hosts it starts say to each other (MIT). It does no
 * I/O, so every ring may name it.
 */
const RUNNER_PROTOCOL = '@consola/runner-protocol';
/**
 * A conversation's wire (MIT): the thread's ids, items, commands and RPC methods, forked out of
 * t3's contracts and shared. It does no I/O, so every ring may name it: the package and each of
 * its entry points (`@consola/conversation/socketFrameParts`), read from its `exports`.
 */
const CONVERSATION = '@consola/conversation';
const CONVERSATION_ENTRIES = Object.keys(
  (
    JSON.parse(readFileSync(join(SRC, '../../conversation/package.json'), 'utf8')) as {
      exports: Record<string, unknown>;
    }
  ).exports,
).map((entry) => (entry === '.' ? CONVERSATION : `${CONVERSATION}/${entry.slice(2)}`));
/**
 * What every harness builds on (MIT), forked out of t3's provider-core and the harness parts of
 * its contracts and shared, in two sides read from its `exports`. Its contract side (the root,
 * `client` and `modelShortName`: the provider and instance shapes, settings, model selection,
 * labels) does no I/O, so every ring may name it. Its server side (`@consola/harness-core/server/…`:
 * the adapter contract, drivers, the host's port, the CLI helpers) is Node code, which the rings
 * that run t3's runtime may name, never `core`.
 */
const HARNESS_CORE = '@consola/harness-core';
const HARNESS_CORE_ENTRIES = Object.keys(
  (
    JSON.parse(readFileSync(join(SRC, '../../harness-core/package.json'), 'utf8')) as {
      exports: Record<string, unknown>;
    }
  ).exports,
).map((entry) => (entry === '.' ? HARNESS_CORE : `${HARNESS_CORE}/${entry.slice(2)}`));
const HARNESS_CORE_CONTRACT = HARNESS_CORE_ENTRIES.filter(
  (entry) => !entry.startsWith(`${HARNESS_CORE}/server/`),
);
/**
 * What harness tests run against (MIT), forked out of t3's provider-testing: replays of recorded
 * transcripts, fake CLIs, a provider host for tests. A test kit (`TEST_KITS`), so only `testing`
 * and the tests may name it, each of its entry points read from its `exports` (it has no root).
 */
const HARNESS_TESTING = '@consola/harness-testing';
const HARNESS_TESTING_ENTRIES = Object.keys(
  (
    JSON.parse(readFileSync(join(SRC, '../../harness-testing/package.json'), 'utf8')) as {
      exports: Record<string, unknown>;
    }
  ).exports,
).map((entry) => `${HARNESS_TESTING}/${entry.slice(2)}`);
/**
 * The harnesses the host registers that have left the copy (MIT, forked out of t3's provider
 * packages, and Claude and Codex out of its lifted server): their drivers and run adapters, Node
 * code, each entry point read from its `exports` (none has a root). The rings that run t3's
 * runtime may name them, as they name
 * harness-core's Node side, never `core`; an entry named `testing` stays a test kit
 * (`TEST_KITS`), refused outside `testing` and the tests.
 */
const HARNESSES = [
  '@consola/harness-acp-registry',
  '@consola/harness-claude',
  '@consola/harness-codex',
  '@consola/harness-opencode',
  '@consola/harness-pi',
];
const HARNESS_ENTRIES = HARNESSES.flatMap((name) =>
  Object.keys(
    (
      JSON.parse(
        readFileSync(join(SRC, `../../${name.slice('@consola/'.length)}/package.json`), 'utf8'),
      ) as { exports: Record<string, unknown> }
    ).exports,
  ).map((entry) => (entry === '.' ? name : `${name}/${entry.slice(2)}`)),
);

/**
 * t3's orchestration, forked out of its lifted server (`packages/orchestration/AGENTS.md`): every
 * module by its path (`@consola/orchestration/orchestration-v2/Orchestrator.ts`), as the host
 * named the lifted files (`t3/<path>`) before it. Node code, so the rings that run t3's runtime may
 * name it, never `core`; its test kits (`testkit/`, `….testkit.ts`, its `testing` entry) stay
 * `TEST_KITS`.
 */
const ORCHESTRATION = '@consola/orchestration/*';

/** What a pure ring refuses: anything that reaches the machine or the network. */
const PURE_REFUSES = [NODE_BUILTINS, 'effect/process', 'ws', 'jose'];
/** What a pure ring may name: the protocol's and the wire's, and the harnesses' shapes. */
const PURE_CONSOLA = [RUNNER_PROTOCOL, ...CONVERSATION_ENTRIES, ...HARNESS_CORE_CONTRACT];
/** What a ring that runs the runtime may name: the pure ring's, and the Node side of the rest. */
const RUNTIME_CONSOLA = [
  RUNNER_PROTOCOL,
  ...CONVERSATION_ENTRIES,
  ...HARNESS_CORE_ENTRIES,
  ...HARNESS_ENTRIES,
  ORCHESTRATION,
];

/**
 * The shared core's rings, which both programs build on and which know neither: none reaches a
 * program's folder (`session/`, `machine/`).
 */
const CORE_RINGS = ['core', 'runtime', 'adapters'];

const LAYERS: Layer[] = [
  // The shared core.
  {
    // Pure decisions, and the types they speak of (`SessionSpec`, the command policy).
    at: 'core',
    reaches: ['core'],
    refuses: PURE_REFUSES,
    noGlobals: MACHINE_GLOBALS,
    // The protocol's and the wire's types and readers, and the harnesses' shapes, never the
    // harnesses' Node side.
    consola: PURE_CONSOLA,
  },
  {
    // Effect services over Consola's packages: the thread runtime, its composition, the
    // harnesses. Free to use them and `core`, never the adapters that sit outside it, and never
    // a test kit outside a test.
    at: 'runtime',
    reaches: ['core', 'runtime'],
    refuses: [TEST_KITS],
    noGlobals: [],
    consola: RUNTIME_CONSOLA,
  },
  {
    // The RPC server, t3's HTTP calls before the socket and the shell, behind a program's access.
    at: 'adapters',
    reaches: ['core', 'runtime', 'adapters'],
    refuses: [TEST_KITS],
    noGlobals: [],
    consola: RUNTIME_CONSOLA,
  },
  // The session host: one session in a sandbox. Its rings build on the core's, as each of the
  // core's on the one inside it: the pass, the idle exit and an agent run's decisions; its agent
  // run; its server behind a pass, the socket's tickets, the dev pass, the stdout lines, and an
  // agent run's `/mcp` and follow-ups.
  {
    at: 'session/core',
    reaches: ['core', 'session/core'],
    refuses: PURE_REFUSES,
    noGlobals: MACHINE_GLOBALS,
    consola: PURE_CONSOLA,
  },
  {
    at: 'session/runtime',
    reaches: ['core', 'runtime', 'session/core', 'session/runtime'],
    refuses: [TEST_KITS],
    noGlobals: [],
    consola: RUNTIME_CONSOLA,
  },
  {
    at: 'session/adapters',
    reaches: ['core', 'runtime', 'adapters', 'session/core', 'session/runtime', 'session/adapters'],
    refuses: [TEST_KITS],
    noGlobals: [],
    consola: RUNTIME_CONSOLA,
  },
  // The machine host: many sessions on a Mac, over the core: its harness records and its
  // requests; its sessions on one composition; its server on a Unix socket. Then its bin, which
  // loads its wiring alone, and its wiring, where the core and the machine program meet.
  {
    at: 'machine/core',
    reaches: ['core', 'machine/core'],
    refuses: PURE_REFUSES,
    noGlobals: MACHINE_GLOBALS,
    consola: PURE_CONSOLA,
  },
  {
    at: 'machine/runtime',
    reaches: ['core', 'runtime', 'machine/core', 'machine/runtime'],
    refuses: [TEST_KITS],
    noGlobals: [],
    consola: RUNTIME_CONSOLA,
  },
  {
    at: 'machine/adapters',
    reaches: ['core', 'runtime', 'adapters', 'machine/core', 'machine/runtime', 'machine/adapters'],
    refuses: [TEST_KITS],
    noGlobals: [],
    consola: RUNTIME_CONSOLA,
  },
  {
    at: 'machine/main',
    reaches: ['machine/bin'],
    refuses: [ANY_PACKAGE],
    noGlobals: [],
    consola: [],
  },
  {
    at: 'machine/bin',
    reaches: [...CORE_RINGS, 'machine/core', 'machine/runtime', 'machine/adapters'],
    refuses: [TEST_KITS],
    noGlobals: [],
    consola: RUNTIME_CONSOLA,
  },
  {
    // What tests share (an isolated machine, fake CLIs, the command over a replay). No other ring
    // reaches it, so only tests import it, or start it with node; it may use the test runner,
    // t3's test kits and test seams, and run the commands `session/bin.ts` and `machine/bin.ts`
    // wire.
    at: 'testing',
    reaches: ['core', 'runtime', 'testing', 'session/bin', 'machine/runtime', 'machine/bin'],
    refuses: [],
    noGlobals: [],
    testSeams: true,
    consola: [...RUNTIME_CONSOLA, ...HARNESS_TESTING_ENTRIES],
  },
  // The session host's entry, the package's bin and its bundle's: signal handlers first, then
  // the program, loaded from its wiring (`session/bin.ts`) alone. No package, so its handlers
  // are in place before anything loads.
  {
    at: 'session/main',
    reaches: ['session/bin'],
    refuses: [ANY_PACKAGE],
    noGlobals: [],
    consola: [],
  },
  // The session host's wiring, where the core and the session program meet.
  {
    at: 'session/bin',
    reaches: [...CORE_RINGS, 'session/core', 'session/runtime', 'session/adapters'],
    refuses: [TEST_KITS],
    noGlobals: [],
    consola: RUNTIME_CONSOLA,
  },
];

/**
 * What every file, tests included, may never import: another Consola package or an app, but the
 * ones its layer names in `consola`.
 */
const NEVER = ['@consola/*'];

/**
 * t3's copy (`vendor/t3code`: its packages and its lifted server, `t3`), which no file imports:
 * what the host runs is Consola's packages, and what they still take from the copy is theirs to
 * cut (42.54). One exception until 42.33: t3's client (`@t3tools/client-runtime`), which
 * `testing/t3Client.ts` and the tests connect with, as `@consola/agent-ui`'s chat does.
 */
const T3_COPY = ['@t3tools/*', 't3'];
const T3_CLIENT = '@t3tools/client-runtime';

/** Whether `file` (a test, or in the `testing` ring) may import t3's client. */
const mayUseT3Client = (file: string): boolean =>
  isTestFile(file) || layerOf(file.replace(SOURCE_EXTENSION, ''))?.at === 'testing';

const SOURCE_EXTENSION = /\.(?:[cm]?[jt]s|tsx)$/;
const isTestFile = (file: string): boolean => /\.test\.(?:[cm]?[jt]s|tsx)$/.test(file);

/**
 * A name ending in `ForTests` is a seam only tests may use (`layerForTests`). A module may declare
 * one, and one seam may be built from another inside its own body: a seam that is a function,
 * so that code runs only when a test calls it, never as the module loads. Anywhere else, a file
 * that is not a test may not refer to one: not call it, not reach it through a namespace, not
 * import it under another name. A plain import is judged by those uses.
 */
const TEST_ONLY_NAME = /ForTests$/;

const isTestOnlyName = (name: ts.Node | undefined): boolean =>
  name !== undefined && ts.isIdentifier(name) && TEST_ONLY_NAME.test(name.text);

/**
 * Whether `node` sits in the body of a seam that is a function: `function xForTests() {…}`, or
 * `const xForTests = (…) => …` / `= function (…) {…}`.
 */
function insideSeam(node: ts.Node): boolean {
  let child: ts.Node = node;
  for (let current = node.parent; current !== undefined; current = current.parent) {
    if (ts.isFunctionDeclaration(current) && isTestOnlyName(current.name)) return true;
    if (
      ts.isVariableDeclaration(current) &&
      isTestOnlyName(current.name) &&
      current.initializer === child &&
      (ts.isArrowFunction(child) || ts.isFunctionExpression(child))
    ) {
      return true;
    }
    child = current;
  }
  return false;
}

/** Every use of a test-only name in `source` that is not a seam's own definition. */
function testOnlyReferencesOf(source: string, fileName = 'x.ts'): string[] {
  const tree = ts.createSourceFile(fileName, source, ts.ScriptTarget.Latest, true);
  const found: string[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isIdentifier(node) && TEST_ONLY_NAME.test(node.text)) {
      const parent = node.parent;
      const declared =
        (ts.isVariableDeclaration(parent) || ts.isFunctionDeclaration(parent)) &&
        parent.name === node;
      const imported = ts.isImportSpecifier(parent);
      const renamed =
        imported && parent.propertyName === node && !TEST_ONLY_NAME.test(parent.name.text);
      if (renamed || (!declared && !imported && !insideSeam(node))) found.push(node.text);
    }
    ts.forEachChild(node, visit);
  };
  visit(tree);
  return found;
}

/** Stand-in for an import whose specifier is not a plain string, which nothing can check. */
const NON_LITERAL = '<non-literal specifier>';

/**
 * Every module specifier a source file imports, however it spells it: `import`, `import type`,
 * `export … from`, `import x = require()`, `require()`, dynamic `import()` and `typeof
 * import()`. It reads the syntax tree, so comments and strings never count.
 */
function importsOf(source: string, fileName = 'x.ts'): string[] {
  const tree = ts.createSourceFile(fileName, source, ts.ScriptTarget.Latest, true);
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
      if (callee.kind === ts.SyntaxKind.ImportKeyword || isRequire) {
        specifiers.push(literal(node.arguments[0]));
      }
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
 * Every name a source file refers to, as a value or a type. A name is not a reference when it is
 * a property's or a member's own name (`request.process`, `{ fetch: 1 }`), when it is being
 * declared (a variable, a parameter, a function, a class, an import), or when it is `require`
 * called as an import, which `importsOf` judges by what it loads. A member of `globalThis` (or
 * `global`, `window`, `self`) refers to the global it names. It does not follow scopes, so a
 * local that shares a global's name is reported where it is read.
 */
function referencesOf(source: string, fileName = 'x.ts'): string[] {
  const tree = ts.createSourceFile(fileName, source, ts.ScriptTarget.Latest, true);
  const found: string[] = [];

  const isOwnName = (node: ts.Identifier): boolean => {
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

function packageName(specifier: string): string {
  const parts = specifier.split('/');
  return specifier.startsWith('@') ? parts.slice(0, 2).join('/') : (parts[0] ?? specifier);
}

function matches(pattern: string, specifier: string): boolean {
  if (pattern === ANY_PACKAGE) return true;
  if (pattern === NODE_BUILTINS) return isBuiltin(specifier);
  if (pattern === TEST_KITS) {
    return (
      packageName(specifier) === HARNESS_TESTING ||
      /\/testing$/.test(specifier) ||
      /(^|\/)testkit\//.test(specifier) ||
      /\.testkit\.ts$/.test(specifier)
    );
  }
  // A subpath pattern (`effect/process`) names that entry point and anything below it.
  if (pattern.includes('/') && !pattern.endsWith('/*') && !pattern.startsWith('@')) {
    return specifier === pattern || specifier.startsWith(`${pattern}/`);
  }
  if (pattern.endsWith('/*')) return packageName(specifier).startsWith(pattern.slice(0, -1));
  return packageName(specifier) === pattern;
}

/** The layer a path under `src/` (no extension) belongs to, or null when it is in none. */
function layerOf(path: string): Layer | null {
  return LAYERS.find((layer) => path === layer.at || path.startsWith(`${layer.at}/`)) ?? null;
}

/**
 * Tests that sit beside no module of their own, and the module each tests:
 * `session/bundle.test.ts` tests the session host's wiring as `scripts/bundle.ts` bundles it from
 * the entry, and reads what it prints as the runner does; `machine/machineBundle.test.ts` and
 * `machine/machineStage.test.ts` test the machine host's as `scripts/bundle-machine.ts` bundles it
 * and `scripts/stage-machine.ts` lays it out for the installer.
 */
const TESTED_MODULE: Readonly<Record<string, string>> = {
  'session/bundle.test.ts': 'session/bin',
  'machine/machineBundle.test.ts': 'machine/bin',
  'machine/machineStage.test.ts': 'machine/bin',
};

/**
 * The Consola packages `file` may import: its layer's, or, for a test, the layer of the module it
 * sits beside or tests (`session/bin.test.ts` and `session/bundle.test.ts` are `session/bin`'s;
 * `boundary.test.ts` beside no module takes none), and the test kit, `@consola/harness-testing`, as every test could name
 * t3's `provider-testing` before it left the copy. A harness's own kit (its `testing` entry) is
 * in its layer's list, where `TEST_KITS` refuses it to all but tests and `testing`.
 */
function consolaAllowedIn(file: string): string[] {
  const module = TESTED_MODULE[file] ?? file.replace(SOURCE_EXTENSION, '').replace(/\.test$/, '');
  const layer = layerOf(module);
  if (!layer) return [];
  return isTestFile(file) ? [...layer.consola, ...HARNESS_TESTING_ENTRIES] : layer.consola;
}

/**
 * Every way one file breaks the rule, as `<file> imports <specifier>`, `<file> uses <global>`
 * (or `<file> is in no layer`). `file` is relative to `src/`; nothing is read from disk, so a
 * test can feed it any source.
 */
function violationsOf(file: string, source: string): string[] {
  const test = isTestFile(file);
  const own = layerOf(file.replace(SOURCE_EXTENSION, ''));
  if (!test && !own) return [`${file} is in no layer`];

  const broken = (specifier: string): boolean => {
    if (specifier === NON_LITERAL) return true;
    if (specifier.startsWith('.')) {
      const target = posix.join(posix.dirname(file), specifier).replace(SOURCE_EXTENSION, '');
      // Leaves src/: only a test may, and only for the package's build scripts (`scripts/`,
      // outside the rings and in no bundle), which it runs.
      if (target === '..' || target.startsWith('../')) {
        return !(test && target.startsWith('../scripts/'));
      }
      if (test) return false;
      if (isTestFile(`${target}.ts`)) return true; // test code would be compiled into the bundle
      const reached = layerOf(target);
      return !reached || !own?.reaches.includes(reached.at);
    }
    if (T3_COPY.some((pattern) => matches(pattern, specifier))) {
      return !(packageName(specifier) === T3_CLIENT && mayUseT3Client(file));
    }
    if (
      NEVER.some((pattern) => matches(pattern, specifier)) &&
      !consolaAllowedIn(file).some((entry) =>
        entry.endsWith('/*') ? specifier.startsWith(entry.slice(0, -1)) : entry === specifier,
      )
    ) {
      return true;
    }
    if (test) return false;
    return own?.refuses.some((pattern) => matches(pattern, specifier)) ?? false;
  };

  const imports = importsOf(source, file)
    .filter(broken)
    .map((specifier) => `${file} imports ${specifier}`);
  const globals =
    test || !own
      ? []
      : [...new Set(referencesOf(source, file).filter((name) => own.noGlobals.includes(name)))];
  const seams = test || own?.testSeams ? [] : [...new Set(testOnlyReferencesOf(source, file))];
  return [
    ...imports,
    ...globals.map((name) => `${file} uses ${name}`),
    ...seams.map((name) => `${file} uses ${name}`),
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

describe('the dependency rule', () => {
  it('every source file keeps the dependency rule', () => {
    const violations = sourceFiles().flatMap((file) =>
      violationsOf(file, readFileSync(join(SRC, file), 'utf8')),
    );
    expect(violations).toEqual([]);
  });

  it('the checker sees the source tree', () => {
    expect(sourceFiles().filter((file) => !isTestFile(file)).length).toBeGreaterThanOrEqual(4);
  });

  it('the checker reports an outward import', () => {
    expect(violationsOf('core/x.ts', "import { serve } from '../adapters/ws.js';")).toEqual([
      'core/x.ts imports ../adapters/ws.js',
    ]);
    expect(violationsOf('core/x.ts', "import { SignJWT } from 'jose';")).toEqual([
      'core/x.ts imports jose',
    ]);
  });

  it.each([
    ['import type', "import type { WebSocket } from 'ws';"],
    ['export … from', "export { WebSocket } from 'ws';"],
    ['export * from', "export * from 'ws';"],
    ['a side-effect import', "import 'ws';"],
    ['dynamic import()', "const loaded = await import('ws');"],
    ['typeof import()', "let loaded: typeof import('ws');"],
    ['require()', "const loaded = require('ws');"],
  ])('the checker reads %s', (_spelling, source) => {
    expect(violationsOf('core/x.ts', source)).toEqual(['core/x.ts imports ws']);
  });

  // One case for each rule in LAYERS and NEVER, spelled as a plain import.
  it.each([
    ['core/x.ts', './commandPolicy.ts', true],
    ['core/x.ts', '@t3tools/contracts', false],
    ['core/x.ts', 'node:crypto', false],
    ['core/x.ts', 'node:fs', false],
    ['core/x.ts', 'effect/process', false],
    ['core/x.ts', 'ws', false],
    ['core/x.ts', 'jose', false],
    ['core/x.ts', '../runtime/threads.ts', false],
    ['core/x.ts', '../adapters/ws.ts', false],
    ['core/x.ts', '../session/bin.ts', false],
    ['core/x.ts', './y.test.ts', false],
    ['core/x.ts', '../../../desktop/src/x.ts', false],
    // The package's build scripts: a test may run them, no ring may import them.
    ['machine/x.test.ts', '../../scripts/stage-machine.ts', true],
    ['machine/runtime/x.test.ts', '../../../scripts/stage-machine.ts', true],
    ['machine/runtime/x.ts', '../../../scripts/stage-machine.ts', false],
    ['core/x.test.ts', '../../../desktop/src/x.ts', false],
    ['runtime/x.ts', '../core/commandPolicy.ts', true],
    ['runtime/x.ts', '@t3tools/contracts', false],
    // t3's copy: no ring names it, tests included, but t3's client in `testing` and the tests;
    // what the host took from it comes from the orchestration (`serverWire.ts`, `config.ts`).
    ['runtime/x.ts', '@t3tools/shared/FeatureFlags', false],
    ['runtime/x.ts', '@t3tools/source-control-core/server/SourceControlRateLimit', false],
    ['adapters/x.ts', '@t3tools/contracts', false],
    ['session/bin.ts', 't3/orchestration-v2/Orchestrator.ts', false],
    ['runtime/x.test.ts', '@t3tools/contracts', false],
    ['testing/x.ts', '@t3tools/shared/testing/symlinks', false],
    ['testing/x.ts', '@t3tools/client-runtime/rpc', true],
    ['adapters/x.test.ts', '@t3tools/client-runtime/authorization', true],
    ['adapters/x.ts', '@t3tools/client-runtime/rpc', false],
    ['session/bin.ts', '@t3tools/client-runtime/rpc', false],
    ['adapters/x.ts', '@consola/orchestration/serverWire.ts', true],
    // The shared core reaches no program: not the session host's pass, stdout lines, idle exit or
    // agent runs, and nothing of the machine host's.
    ['core/x.ts', '../session/core/pass.ts', false],
    ['core/x.ts', '../session/core/idle.ts', false],
    ['core/x.ts', '../session/core/agentRun.ts', false],
    ['runtime/x.ts', '../session/runtime/agentRun.ts', false],
    ['runtime/x.ts', '../session/runtime/agentRunSession.ts', false],
    ['adapters/x.ts', '../session/adapters/passVerifier.ts', false],
    ['adapters/x.ts', '../session/adapters/socketTickets.ts', false],
    ['adapters/x.ts', '../session/adapters/stdoutEvents.ts', false],
    ['adapters/x.ts', '../session/adapters/mcpHttp.ts', false],
    ['core/x.ts', '../machine/core/sessions.ts', false],
    ['runtime/x.ts', '../machine/runtime/records.ts', false],
    ['adapters/x.ts', '../machine/adapters/unixSocket.ts', false],
    // The session host builds on the core, ring by ring, and its pure ring stays pure.
    ['session/core/x.ts', './pass.ts', true],
    ['session/core/x.ts', '../../core/sessionSpec.ts', true],
    ['session/core/x.ts', '../../runtime/threadRuntime.ts', false],
    ['session/core/x.ts', '../runtime/agentRun.ts', false],
    ['session/core/x.ts', 'node:crypto', false],
    ['session/core/x.ts', 'jose', false],
    ['session/core/x.ts', '@consola/runner-protocol', true],
    ['session/core/x.ts', '@consola/harness-core/server/driver', false],
    ['session/runtime/x.ts', '../../runtime/threadRuntime.ts', true],
    ['session/runtime/x.ts', '../core/agentRun.ts', true],
    ['session/runtime/x.ts', '../../adapters/rpcServer.ts', false],
    ['session/runtime/x.ts', '../adapters/mcpHttp.ts', false],
    ['session/runtime/x.ts', '@consola/orchestration/orchestration-v2/Orchestrator.ts', true],
    ['session/runtime/x.ts', '@consola/harness-claude/testing', false],
    ['session/adapters/x.ts', '../../adapters/rpcServer.ts', true],
    ['session/adapters/x.ts', '../runtime/agentRunSession.ts', true],
    ['session/adapters/x.ts', 'jose', true],
    ['session/adapters/x.ts', '../bin.ts', false],
    ['session/adapters/x.ts', '../../testing/machine.ts', false],
    ['session/adapters/x.ts', '@t3tools/contracts', false],
    ['session/adapters/x.test.ts', '../../testing/machine.ts', true],
    ['session/adapters/x.test.ts', '@consola/harness-testing/fakeCli', true],
    ['session/core/x.test.ts', '@consola/harness-core/server/driver', false],
    ['session/bin.ts', './adapters/sessionServer.ts', true],
    ['session/bin.ts', './runtime/agentRunSession.ts', true],
    ['session/bin.ts', '../machine/adapters/machineServer.ts', false],
    ['session/bin.ts', '../machine/adapters/unixSocket.ts', false],
    // The machine host builds on the core the same way, and the two programs reach neither.
    ['machine/core/x.ts', '../../core/sessionSpec.ts', true],
    ['machine/core/x.ts', '../../runtime/threadRuntime.ts', false],
    ['machine/core/x.ts', 'node:fs', false],
    ['machine/core/x.ts', '@consola/harness-core/server/driver', false],
    ['machine/core/x.ts', '../../session/core/pass.ts', false],
    ['machine/runtime/x.ts', '../../runtime/threadRuntime.ts', true],
    ['machine/runtime/x.ts', '../core/harnessRecord.ts', true],
    ['machine/runtime/x.ts', '../../adapters/rpcServer.ts', false],
    ['machine/runtime/x.ts', '../adapters/machineServer.ts', false],
    ['machine/runtime/x.ts', '@consola/orchestration/serverSettings.ts', true],
    ['machine/runtime/x.ts', '../../session/runtime/agentRun.ts', false],
    ['machine/adapters/x.ts', '../../adapters/rpcServer.ts', true],
    ['machine/adapters/x.ts', '../runtime/machineSessions.ts', true],
    ['machine/adapters/x.ts', '../../session/adapters/sessionServer.ts', false],
    ['machine/adapters/x.ts', '../bin.ts', false],
    ['machine/adapters/x.ts', '@consola/harness-testing/fakeCli', false],
    ['machine/main.ts', './bin.ts', true],
    ['machine/main.ts', 'effect/Effect', false],
    ['machine/bin.ts', './adapters/machineServer.ts', true],
    ['machine/bin.ts', '../runtime/orchestration.ts', true],
    ['machine/bin.ts', '../session/bin.ts', false],
    ['machine/bin.ts', '../session/adapters/sessionServer.ts', false],
    ['session/adapters/x.ts', '../../machine/adapters/machineServer.ts', false],
    ['testing/x.ts', '../machine/bin.ts', true],
    ['testing/x.ts', '../machine/runtime/machineSessions.ts', true],
    ['testing/x.ts', '../machine/adapters/machineServer.ts', false],
    ['testing/x.ts', '../session/adapters/stdoutEvents.ts', false],
    ['runtime/x.ts', 'effect', true],
    ['runtime/x.ts', '@consola/harness-claude/server', true],
    ['runtime/x.ts', '@consola/orchestration/orchestration-v2/Orchestrator.ts', true],
    ['core/x.ts', '@consola/orchestration/orchestration-v2/Orchestrator.ts', false],
    ['runtime/x.ts', '@consola/orchestration', false],
    ['runtime/x.ts', 'node:path', true],
    ['runtime/x.ts', './drivers.ts', true],
    ['runtime/x.ts', '@consola/harness-testing/replayWorkspace', false],
    ['runtime/x.ts', '@consola/harness-claude/testing', false],
    ['runtime/x.ts', '@consola/orchestration/testing', false],
    [
      'runtime/x.ts',
      '@consola/orchestration/orchestration-v2/testkit/ProviderReplayHarness.ts',
      false,
    ],
    ['runtime/x.ts', '@consola/orchestration/mcp/McpSessionRegistry.testkit.ts', false],
    // The protocol clients forked out of the copy are Consola packages, which no ring names: the
    // harnesses that speak them will import them, not the host.
    ['runtime/x.ts', '@consola/codex-protocol/client', false],
    ['runtime/x.ts', '@consola/acp-protocol/client', false],
    ['runtime/x.ts', '@consola/codex-protocol/replay', false],
    ['runtime/x.test.ts', '@consola/codex-protocol/replay', false],
    ['runtime/x.test.ts', '@consola/harness-claude/testing', true],
    ['adapters/x.ts', '@consola/harness-claude/testing', false],
    ['session/bin.ts', '@consola/harness-testing/replayGate', false],
    ['runtime/x.ts', '../testing/machine.ts', false],
    ['adapters/x.ts', '../testing/machine.ts', false],
    ['session/bin.ts', '../testing/machine.ts', false],
    ['testing/x.ts', '@consola/harness-claude/testing', true],
    ['testing/x.ts', 'vite-plus/test', true],
    ['testing/x.ts', '../adapters/ws.ts', false],
    ['testing/x.ts', '../session/bin.ts', true],
    ['runtime/x.test.ts', '../testing/machine.ts', true],
    ['runtime/x.ts', '../adapters/ws.ts', false],
    ['runtime/x.ts', '../session/bin.ts', false],
    ['adapters/x.ts', '../core/commandPolicy.ts', true],
    ['adapters/x.ts', '../runtime/threads.ts', true],
    ['adapters/x.ts', 'ws', true],
    ['adapters/x.ts', 'jose', true],
    ['adapters/x.ts', 'node:fs', true],
    ['adapters/x.ts', '../session/bin.ts', false],
    ['session/bin.ts', '../core/commandPolicy.ts', true],
    ['session/bin.ts', '../runtime/threads.ts', true],
    ['session/bin.ts', '../adapters/ws.ts', true],
    ['session/bin.ts', '@consola/factory-spec', false],
    ['session/main.ts', './bin.ts', true],
    ['session/main.ts', './adapters/sessionServer.ts', false],
    ['session/core/x.ts', '../bin.ts', false],
    ['session/runtime/x.ts', '../bin.ts', false],
    ['session/runtime/x.ts', '../main.ts', false],
    ['session/adapters/x.ts', '../main.ts', false],
    ['core/x.ts', '../session/main.ts', false],
    ['adapters/x.ts', '../session/main.ts', false],
    ['testing/x.ts', '../session/main.ts', false],
    ['session/bin.ts', './main.ts', false],
    ['session/bin.ts', '../machine/bin.ts', false],
    ['session/main.ts', '../core/commandPolicy.ts', false],
    ['session/main.ts', '../adapters/ws.ts', false],
    ['session/main.ts', 'effect', false],
    ['session/main.ts', 'node:process', false],
    ['session/main.ts', '@consola/runner-protocol', false],
    ['adapters/x.ts', '@consola/automation-engine', false],
    ['core/x.test.ts', '../adapters/ws.ts', true],
    ['x.test.ts', '@consola/factory-spec', false],
    // The Consola packages the host builds on: the runner protocol and the conversation's wire
    // in every ring, each by its own name (or an entry point it exports) only. The sandboxes and
    // the runner are the runner's (`@consola/runner`): no file of the host's names them.
    ['core/x.ts', '@consola/runner-protocol', true],
    ['runtime/x.ts', '@consola/runner-protocol', true],
    ['adapters/x.ts', '@consola/runner-protocol', true],
    ['testing/x.ts', '@consola/runner-protocol', true],
    ['session/bin.ts', '@consola/runner-protocol', true],
    ['core/x.test.ts', '@consola/runner-protocol', true],
    ['x.test.ts', '@consola/runner-protocol', false],
    ['session/bundle.test.ts', '@consola/runner-protocol', true],
    ['session/bundle.test.ts', '@consola/sandbox', false],
    ['core/x.ts', '@consola/conversation', true],
    ['runtime/x.ts', '@consola/conversation', true],
    ['adapters/x.ts', '@consola/conversation', true],
    ['testing/x.ts', '@consola/conversation', true],
    ['session/bin.ts', '@consola/conversation', true],
    ['adapters/x.ts', '@consola/conversation/socketFrameParts', true],
    ['core/x.ts', '@consola/conversation/orchestrationV2ThreadError', true],
    ['adapters/x.test.ts', '@consola/conversation', true],
    ['session/main.ts', '@consola/conversation', false],
    ['x.test.ts', '@consola/conversation', false],
    ['adapters/x.ts', '@consola/conversation/src/index.ts', false],
    ['adapters/x.ts', '@consola/conversation/rpc', false],
    // What every harness builds on: its contract side in every ring, its Node side where t3's
    // runtime runs, never in `core`.
    ['core/x.ts', '@consola/harness-core', true],
    ['core/x.ts', '@consola/harness-core/client', true],
    ['runtime/x.ts', '@consola/harness-core', true],
    ['runtime/x.ts', '@consola/harness-core/server/driver', true],
    ['adapters/x.ts', '@consola/harness-core/server/ProviderHost', true],
    ['testing/x.ts', '@consola/harness-core/server/textGeneration', true],
    ['session/bin.ts', '@consola/harness-core', true],
    ['runtime/x.test.ts', '@consola/harness-core/server/HostProcess', true],
    ['core/x.ts', '@consola/harness-core/server/driver', false],
    ['core/x.test.ts', '@consola/harness-core/server/driver', false],
    ['session/main.ts', '@consola/harness-core', false],
    ['x.test.ts', '@consola/harness-core', false],
    ['runtime/x.ts', '@consola/harness-core/src/index.ts', false],
    ['runtime/x.ts', '@consola/harness-core/server', false],
    // The harnesses forked out of the copy: where t3's runtime runs, never in `core`, each entry
    // point by its own name, and a `testing` entry only where a test kit may be.
    ['runtime/x.ts', '@consola/harness-opencode/server', true],
    ['runtime/x.ts', '@consola/harness-opencode/server/OpenCodeRuntime', true],
    ['runtime/x.ts', '@consola/harness-pi/server', true],
    ['adapters/x.ts', '@consola/harness-pi/client', true],
    ['testing/x.ts', '@consola/harness-opencode/testing', true],
    ['session/bin.ts', '@consola/harness-pi/server', true],
    ['runtime/x.test.ts', '@consola/harness-opencode/server', true],
    ['runtime/x.test.ts', '@consola/harness-opencode/testing', true],
    ['core/x.ts', '@consola/harness-opencode/server', false],
    ['core/x.ts', '@consola/harness-pi/client', false],
    ['session/main.ts', '@consola/harness-pi/server', false],
    ['x.test.ts', '@consola/harness-opencode/server', false],
    ['runtime/x.ts', '@consola/harness-opencode/testing', false],
    ['runtime/x.ts', '@consola/harness-opencode', false],
    ['runtime/x.ts', '@consola/harness-pi/src/server.ts', false],
    ['runtime/x.ts', '@consola/harness-opencode/server/usage', false],
    ['runtime/x.ts', '@consola/harness-acp-registry/server', true],
    ['runtime/x.ts', '@consola/harness-acp-registry/server/AcpRegistrySupport', true],
    ['adapters/x.ts', '@consola/harness-acp-registry/client', true],
    ['testing/x.ts', '@consola/harness-acp-registry/testing', true],
    ['session/bin.ts', '@consola/harness-acp-registry/server', true],
    ['runtime/x.test.ts', '@consola/harness-acp-registry/server', true],
    ['runtime/x.test.ts', '@consola/harness-acp-registry/testing', true],
    ['core/x.ts', '@consola/harness-acp-registry/server', false],
    ['core/x.ts', '@consola/harness-acp-registry/client', false],
    ['session/main.ts', '@consola/harness-acp-registry/server', false],
    ['x.test.ts', '@consola/harness-acp-registry/server', false],
    ['runtime/x.ts', '@consola/harness-acp-registry/testing', false],
    ['runtime/x.ts', '@consola/harness-acp-registry', false],
    ['runtime/x.ts', '@consola/harness-acp-registry/src/server.ts', false],
    ['runtime/x.ts', '@consola/harness-acp-registry/server/probe', false],
    // Grok, Kiro and FX left the copy too, but the host registers none of them.
    ['runtime/x.ts', '@consola/harness-grok/server', false],
    ['runtime/x.ts', '@consola/harness-kiro/server', false],
    ['runtime/x.ts', '@consola/harness-fx/server', false],
    ['runtime/x.ts', '@consola/harness-acp/server/adapter', false],
    ['runtime/x.ts', '@consola/harness-codex/server', true],
    ['runtime/x.test.ts', '@consola/harness-codex/server', true],
    ['testing/x.ts', '@consola/harness-codex/testing', true],
    ['core/x.ts', '@consola/harness-codex/server', false],
    ['runtime/x.ts', '@consola/harness-codex/testing', false],
    ['runtime/x.ts', '@consola/harness-codex/src/server.ts', false],
    // Codex's protocol stays a Consola package no ring names, the harness that speaks it aside.
    ['runtime/x.ts', '@consola/codex-protocol/schema', false],
    // The test kit harness tests run against: in `testing` and the tests, never anywhere else,
    // each entry point by its own name (it has no root).
    ['testing/x.ts', '@consola/harness-testing/replayWorkspace', true],
    ['testing/x.ts', '@consola/harness-testing/fakeCli', true],
    ['runtime/x.test.ts', '@consola/harness-testing/TestProviderHost', true],
    ['session/bin.test.ts', '@consola/harness-testing/fakeCli', true],
    ['core/x.ts', '@consola/harness-testing/replayGate', false],
    ['adapters/x.ts', '@consola/harness-testing/replayTranscript', false],
    ['session/main.ts', '@consola/harness-testing/fakeCli', false],
    ['x.test.ts', '@consola/harness-testing/fakeCli', false],
    ['testing/x.ts', '@consola/harness-testing', false],
    ['testing/x.ts', '@consola/harness-testing/src/fakeCli.ts', false],
    ...[
      'core/x.ts',
      'runtime/x.ts',
      'adapters/x.ts',
      'testing/x.ts',
      'session/bin.ts',
      'session/bin.test.ts',
      'adapters/x.test.ts',
    ].flatMap((file) =>
      [
        '@consola/agent-ui',
        '@consola/cloud-api',
        '@consola/runner',
        '@consola/runner/src/core/runnerDecisions.ts',
        '@consola/sandbox',
        '@consola/sandbox/e2b',
        '@consola/sandbox/dist/index.js',
      ].map((specifier): [string, string, boolean] => [file, specifier, false]),
    ),
    ['adapters/x.ts', '@consola/runner-protocol/dist/index.js', false],
    // Claude as a harness, like the others: where t3's runtime runs, never in `core`, its replay
    // kit in `testing` and the tests, each entry point by its own name.
    ['core/x.ts', '@consola/harness-claude/client', false],
    ['core/x.ts', '@consola/harness-claude/server', false],
    ['adapters/x.ts', '@consola/harness-claude/server', true],
    ['session/bin.ts', '@consola/harness-claude/server', true],
    ['session/bin.ts', '@consola/harness-claude/testing', false],
    ['testing/x.ts', '@consola/harness-claude/server', true],
    ['runtime/x.test.ts', '@consola/harness-claude/server', true],
    ['adapters/x.ts', '@consola/harness-claude/client', true],
    ['session/main.ts', '@consola/harness-claude/server', false],
    ['runtime/x.ts', '@consola/harness-claude', false],
    ['runtime/x.ts', '@consola/harness-claude/src/server.ts', false],
  ])('%s importing %s is allowed: %s', (file, specifier, allowed) => {
    expect(violationsOf(file, `import x from '${specifier}';`)).toEqual(
      allowed ? [] : [`${file} imports ${specifier}`],
    );
  });

  it.each([
    [
      'a call',
      "import { layerForTests } from '../runtime/threadRuntime.ts';\nlayerForTests({}, {});",
    ],
    [
      'a namespace member',
      "import * as T from '../runtime/threadRuntime.ts';\nT.layerForTests({}, {});",
    ],
    ['a renamed import', "import { layerForTests as layer } from '../runtime/threadRuntime.ts';"],
  ])('the checker refuses a test-only seam outside tests: %s', (_spelling, source) => {
    expect(violationsOf('session/bin.ts', source)).toContain('session/bin.ts uses layerForTests');
  });

  it('only the testing ring, which only tests reach, may use a seam outside a test', () => {
    const source =
      "import { layerForTests } from '../runtime/threadRuntime.ts';\nlayerForTests({}, {});";
    expect(violationsOf('testing/x.ts', source)).toEqual([]);
    expect(violationsOf('adapters/x.ts', source)).toContain('adapters/x.ts uses layerForTests');
    expect(violationsOf('runtime/x.ts', source)).toContain('runtime/x.ts uses layerForTests');
  });

  it('a module may declare a test-only seam, build one from another, and a test may use it', () => {
    expect(violationsOf('runtime/x.ts', 'export const layerForTests = () => 1;')).toEqual([]);
    expect(
      violationsOf(
        'runtime/x.ts',
        "import { innerForTests } from './y.ts';\nexport const layerForTests = () => innerForTests();",
      ),
    ).toEqual([]);
    expect(
      violationsOf(
        'runtime/x.ts',
        "import { innerForTests } from './y.ts';\nexport const layer = () => innerForTests();",
      ),
    ).toEqual(['runtime/x.ts uses innerForTests']);
    // A seam that is not a function would run its body as the module loads, test or not.
    expect(
      violationsOf(
        'runtime/x.ts',
        "import { innerForTests } from './y.ts';\nexport const layerForTests = innerForTests();",
      ),
    ).toEqual(['runtime/x.ts uses innerForTests']);
    expect(
      violationsOf(
        'runtime/x.ts',
        "import { innerForTests } from './y.ts';\nexport function layerForTests() {\n  return innerForTests();\n}",
      ),
    ).toEqual([]);
    expect(
      violationsOf(
        'runtime/x.test.ts',
        "import { layerForTests } from './x.ts';\nlayerForTests();",
      ),
    ).toEqual([]);
  });

  it('the shared core imports nothing of a program, and its rings reach none', () => {
    const programs = ['session', 'machine'];
    const ofProgram = (path: string) => programs.some((program) => path.startsWith(`${program}/`));
    const reached = sourceFiles()
      .filter((file) => !isTestFile(file) && CORE_RINGS.some((ring) => file.startsWith(`${ring}/`)))
      .flatMap((file) =>
        importsOf(readFileSync(join(SRC, file), 'utf8'), file)
          .filter((specifier) => specifier.startsWith('.'))
          .map((specifier) => posix.join(posix.dirname(file), specifier))
          .filter(ofProgram)
          .map((target) => `${file} imports ${target}`),
      );
    expect(reached).toEqual([]);
    const rings = LAYERS.filter((layer) => CORE_RINGS.includes(layer.at));
    expect(rings.map((layer) => layer.at)).toEqual(CORE_RINGS);
    expect(rings.flatMap((layer) => layer.reaches.filter(ofProgram))).toEqual([]);
  });

  it('the checker reports a file in no layer', () => {
    expect(violationsOf('stray.ts', 'export const a = 1;')).toEqual(['stray.ts is in no layer']);
  });

  // One case for each global `core` refuses.
  it.each([
    ['process', 'const home = process.env.HOME;'],
    ['fetch', "void fetch('/');"],
    ['require', 'const load = require;'],
    ['XMLHttpRequest', 'const request = new XMLHttpRequest();'],
    ['WebSocket', "const socket = new WebSocket('ws://sprocket.test');"],
    ['setTimeout', 'setTimeout(() => {}, 1);'],
    ['setInterval', 'setInterval(() => {}, 1);'],
    ['setImmediate', 'setImmediate(() => {});'],
    ['globalThis', 'const here = globalThis;'],
    ['global', 'const here = global;'],
    ['process', 'let here: typeof process;'],
    ['process', 'const reached = { process };'],
    ['fetch', "await globalThis.fetch('/');"],
    ['fetch', "await globalThis['fetch']('/');"],
  ])('the checker reports %s in core: %s', (name, source) => {
    expect(violationsOf('core/x.ts', source)).toContain(`core/x.ts uses ${name}`);
  });

  it('the checker does not take a member or a declaration for a global', () => {
    const source =
      'const request = { process: 1, fetch: 2 };\nexport const a = request.process + request.fetch;\nconst ws = 1;\nexport const b = ws;';
    expect(violationsOf('core/x.ts', source)).toEqual([]);
  });

  it('the outer rings may use globals', () => {
    expect(violationsOf('adapters/x.ts', 'const home = process.env.HOME;')).toEqual([]);
    expect(violationsOf('runtime/x.ts', 'setTimeout(() => {}, 1);')).toEqual([]);
  });

  it('a specifier that is not a plain string is refused', () => {
    expect(violationsOf('core/x.ts', 'const m = await import(name);')).toEqual([
      'core/x.ts imports <non-literal specifier>',
    ]);
  });
});

describe('the package', () => {
  const manifest = JSON.parse(readFileSync(join(SRC, '../package.json'), 'utf8')) as {
    dependencies: Record<string, string>;
    devDependencies: Record<string, string>;
  };

  it('depends on nothing of t3’s copy, and develops against t3’s client alone', () => {
    const fromCopy = (names: Record<string, string>) =>
      Object.keys(names).filter((name) => T3_COPY.some((pattern) => matches(pattern, name)));
    expect(fromCopy(manifest.dependencies)).toEqual([]);
    expect(fromCopy(manifest.devDependencies)).toEqual([T3_CLIENT]);
  });
});
