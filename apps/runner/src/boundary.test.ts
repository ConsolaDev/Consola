// @effect-diagnostics nodeBuiltinImport:off - The checker reads the source tree from disk.
import { readdirSync, readFileSync } from 'node:fs';
import { isBuiltin } from 'node:module';
import { join, posix } from 'node:path';
import * as ts from 'typescript';
import { describe, expect, it } from 'vite-plus/test';

/**
 * Keeps the runner's two rules. It loads no agent code: no file, tests included, imports t3's
 * packages, an agent SDK, the orchestration, a harness or a conversation package, and only a test
 * may reach `@consola/host` (`isAgentCode`, `HOST`). And imports point inward only: `core` holds
 * the pure decisions, `adapters` what touches the outside (the cell's routes, the sandboxes),
 * `bin.ts` is the one place they are wired together and `main.ts` the bin that loads it. `core`
 * also reaches no global that touches the machine (`process`, `fetch`, `WebSocket`, timers). Test
 * files are exempt from the layer rules, since they wire real pieces together the way the ring
 * does, never from the first.
 *
 * To add a ring, add a row to `LAYERS` and a case to the table of allowed imports below.
 */

const SRC = import.meta.dirname;
const PACKAGE = join(SRC, '..');

/** Every package and every `node:` builtin. */
const ANY_PACKAGE = '*';
/** Every `node:` builtin, however it is spelled. */
const NODE_BUILTINS = 'node:*';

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
   * `NEVER` refuses every other: the contract the runner speaks and the interface it runs
   * sandboxes through. A test file takes the list of the module it sits beside
   * (`adapters/x.test.ts`, `adapters`'s).
   */
  consola: string[];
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

/** What a runner, its cell and its session hosts say to each other (MIT). No I/O: every ring. */
const RUNNER_PROTOCOL = '@consola/runner-protocol';
/** The sandbox interface (`sandboxesFrom`) and its fake: the outer rings run sandboxes with it. */
const SANDBOX = '@consola/sandbox';
/**
 * The E2B provider, an entry point of its own so nothing else loads E2B's SDK: only the wiring
 * builds it, from the runner's key (`productionProvider`), and loads it only then (a dynamic
 * `import()`), so a runner on another provider (the tests' local sandboxes) never loads it.
 */
const SANDBOX_E2B = '@consola/sandbox/e2b';
/** The session's host, which the runner starts in each sandbox and never loads. */
const HOST = '@consola/host';
/**
 * How the cloud services log (`createLog`): the wiring makes the runner's one log with it, and
 * hands the adapters the runner's own port (`core/log.ts`), so no other ring names it.
 */
const LOGGING = '@consola/logging';
/** The logger tests read what was logged with (`memoryLog`): in tests alone. */
const LOGGING_TESTING = '@consola/logging/testing';

/**
 * Agent code, which no file of the runner imports, tests included: t3's packages (`@t3tools/*`, and
 * its server, `t3`), the closed-source agent SDKs, t3's protocol clients (as t3 names them and as
 * their forks do), and the agent packages the t3 fork makes (the orchestration, every harness, the
 * conversation packages, the chat view).
 */
const AGENT_PACKAGES = new Set([
  't3',
  '@anthropic-ai/claude-agent-sdk',
  '@cursor/sdk',
  'effect-acp',
  'effect-codex-app-server',
  '@consola/acp-protocol',
  '@consola/codex-protocol',
  '@consola/orchestration',
]);
const AGENT_PREFIXES = ['@t3tools/', '@consola/harness-', '@consola/conversation'];

function isAgentCode(specifier: string): boolean {
  const name = packageName(specifier);
  return AGENT_PACKAGES.has(name) || AGENT_PREFIXES.some((prefix) => name.startsWith(prefix));
}

const LAYERS: Layer[] = [
  {
    // Pure decisions: nothing that reaches the machine or the network.
    at: 'core',
    reaches: ['core'],
    refuses: [NODE_BUILTINS, 'effect/process', '@effect/platform-node', 'openapi-fetch'],
    noGlobals: MACHINE_GLOBALS,
    // The protocol's types and readers, never the sandboxes: starting one is the adapters'.
    consola: [RUNNER_PROTOCOL],
  },
  {
    at: 'adapters',
    reaches: ['core', 'adapters'],
    refuses: [],
    noGlobals: [],
    consola: [RUNNER_PROTOCOL, SANDBOX],
  },
  {
    // What tests share (local sandboxes, the stand-in host, the command over them). No other ring
    // reaches it, so only tests import it, or start it with node.
    at: 'testing',
    reaches: ['core', 'testing', 'bin'],
    refuses: [],
    noGlobals: [],
    consola: [RUNNER_PROTOCOL, SANDBOX],
  },
  // The bin: signal handlers first, then the program, loaded from `bin.ts` alone. No package,
  // so its handlers are in place before anything loads.
  {
    at: 'main',
    reaches: ['bin'],
    refuses: [ANY_PACKAGE],
    noGlobals: [],
    consola: [],
  },
  // The one wiring file, where everything meets, the one place a real provider is made, and the
  // one place the log is.
  {
    at: 'bin',
    reaches: ['core', 'adapters'],
    refuses: [],
    noGlobals: [],
    consola: [RUNNER_PROTOCOL, SANDBOX, SANDBOX_E2B, LOGGING],
  },
];

/**
 * What every file, tests included, may never import: another Consola package or an app, but the
 * ones its layer names in `consola` (and, for a test, the host).
 */
const NEVER = ['@consola/*'];

const SOURCE_EXTENSION = /\.(?:[cm]?[jt]s|tsx)$/;
const isTestFile = (file: string): boolean => /\.test\.(?:[cm]?[jt]s|tsx)$/.test(file);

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

/**
 * The module specifiers a source file loads as it loads: each `import` and `export … from` but one
 * of types alone (`import type`, `export type`), which compiling drops. A dynamic `import()` loads
 * only once it runs, and a `require()` (which the host's ESM does not use) is not looked for.
 */
function loadedWithModuleOf(source: string, fileName = 'x.ts'): string[] {
  const tree = ts.createSourceFile(fileName, source, ts.ScriptTarget.Latest, true);
  return tree.statements.flatMap((statement) => {
    if (ts.isImportDeclaration(statement)) {
      if (statement.importClause?.isTypeOnly) return [];
      return ts.isStringLiteralLike(statement.moduleSpecifier)
        ? [statement.moduleSpecifier.text]
        : [NON_LITERAL];
    }
    if (ts.isExportDeclaration(statement) && statement.moduleSpecifier !== undefined) {
      if (statement.isTypeOnly) return [];
      return ts.isStringLiteralLike(statement.moduleSpecifier)
        ? [statement.moduleSpecifier.text]
        : [NON_LITERAL];
    }
    return [];
  });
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
 * The Consola packages `file` may import: its layer's, or, for a test, the layer of the module it
 * sits beside (`bin.test.ts` is `bin`'s; `boundary.test.ts` beside no module takes none).
 */
function consolaAllowedIn(file: string): string[] {
  const module = file.replace(SOURCE_EXTENSION, '').replace(/\.test$/, '');
  return layerOf(module)?.consola ?? [];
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
    if (isAgentCode(specifier)) return true;
    // A test may reach the host's testing ring, by path; nothing else may name the host.
    if (packageName(specifier) === HOST) return !test;
    // Any test may read what was logged; nothing else may load the logger meant for tests.
    if (specifier === LOGGING_TESTING) return !test;
    if (specifier.startsWith('.')) {
      const target = posix.join(posix.dirname(file), specifier).replace(SOURCE_EXTENSION, '');
      if (target === '..' || target.startsWith('../')) return true; // leaves src/
      if (test) return false;
      if (isTestFile(`${target}.ts`)) return true; // test code would be compiled into the bundle
      const reached = layerOf(target);
      return !reached || !own?.reaches.includes(reached.at);
    }
    if (
      NEVER.some((pattern) => matches(pattern, specifier)) &&
      !consolaAllowedIn(file).includes(specifier)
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
  return [...imports, ...globals.map((name) => `${file} uses ${name}`)];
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
    expect(
      violationsOf('core/x.ts', "import { makeCellApi } from '../adapters/cellApi.js';"),
    ).toEqual(['core/x.ts imports ../adapters/cellApi.js']);
    expect(violationsOf('core/x.ts', "import createClient from 'openapi-fetch';")).toEqual([
      'core/x.ts imports openapi-fetch',
    ]);
  });

  it.each([
    ['import type', "import type { Client } from 'openapi-fetch';"],
    ['export … from', "export { default } from 'openapi-fetch';"],
    ['export * from', "export * from 'openapi-fetch';"],
    ['a side-effect import', "import 'openapi-fetch';"],
    ['dynamic import()', "const loaded = await import('openapi-fetch');"],
    ['typeof import()', "let loaded: typeof import('openapi-fetch');"],
    ['require()', "const loaded = require('openapi-fetch');"],
  ])('the checker reads %s', (_spelling, source) => {
    expect(violationsOf('core/x.ts', source)).toEqual(['core/x.ts imports openapi-fetch']);
  });

  // One case for each rule in LAYERS, NEVER, HOST and the agent code.
  it.each([
    ['core/x.ts', './runnerDecisions.ts', true],
    ['core/x.ts', 'effect', true],
    ['core/x.ts', 'node:crypto', false],
    ['core/x.ts', 'effect/process', false],
    ['core/x.ts', '@effect/platform-node/NodeRuntime', false],
    ['core/x.ts', 'openapi-fetch', false],
    ['adapters/x.ts', 'openapi-fetch', true],
    ['core/x.ts', '../adapters/cellApi.ts', false],
    ['core/x.ts', '../bin.ts', false],
    ['core/x.ts', './y.test.ts', false],
    ['core/x.ts', '../../../../packages/host/src/session/bin.ts', false],
    ['adapters/x.ts', '../core/runnerDecisions.ts', true],
    ['adapters/x.ts', './sandboxSessions.ts', true],
    ['adapters/x.ts', 'node:fs', true],
    ['adapters/x.ts', '../bin.ts', false],
    ['adapters/x.ts', '../testing/localProvider.ts', false],
    ['bin.ts', './core/runnerDecisions.ts', true],
    ['bin.ts', './adapters/cellApi.ts', true],
    ['bin.ts', '@effect/platform-node/NodeRuntime', true],
    ['bin.ts', './testing/localProvider.ts', false],
    ['testing/x.ts', '../core/runnerDecisions.ts', true],
    ['testing/x.ts', '../bin.ts', true],
    ['testing/x.ts', './localProvider.ts', true],
    ['testing/x.ts', '../adapters/cellApi.ts', false],
    ['main.ts', './bin.ts', true],
    ['main.ts', './core/runnerDecisions.ts', false],
    ['main.ts', './adapters/cellApi.ts', false],
    ['main.ts', 'effect', false],
    ['main.ts', 'node:process', false],
    ['main.ts', '@consola/runner-protocol', false],
    ['core/x.test.ts', '../adapters/cellApi.ts', true],
    // The two Consola packages the runner builds on: the runner protocol in every ring, the
    // sandbox interface outside `core`, each by its own name only.
    ['core/x.ts', '@consola/runner-protocol', true],
    ['adapters/x.ts', '@consola/runner-protocol', true],
    ['testing/x.ts', '@consola/runner-protocol', true],
    ['bin.ts', '@consola/runner-protocol', true],
    ['adapters/x.ts', '@consola/sandbox', true],
    ['testing/x.ts', '@consola/sandbox', true],
    ['bin.ts', '@consola/sandbox', true],
    ['core/x.ts', '@consola/sandbox', false],
    ['core/x.test.ts', '@consola/runner-protocol', true],
    ['adapters/x.test.ts', '@consola/sandbox', true],
    ['core/x.test.ts', '@consola/sandbox', false],
    ['x.test.ts', '@consola/runner-protocol', false],
    ['adapters/x.ts', '@consola/runner-protocol/dist/index.js', false],
    ['adapters/x.ts', '@consola/sandbox/dist/index.js', false],
    // The logger in the wiring alone, and the one for tests in tests alone.
    ['bin.ts', '@consola/logging', true],
    ['core/x.ts', '@consola/logging', false],
    ['adapters/x.ts', '@consola/logging', false],
    ['testing/x.ts', '@consola/logging', false],
    ['main.ts', '@consola/logging', false],
    ['bin.ts', '@consola/logging/testing', false],
    ['adapters/x.ts', '@consola/logging/testing', false],
    ['adapters/x.test.ts', '@consola/logging/testing', true],
    ['core/x.test.ts', '@consola/logging/testing', true],
    ['bin.test.ts', '@consola/logging/testing', true],
    ['adapters/x.test.ts', '@consola/logging', false],
    // E2B's provider is made in the wiring alone.
    ['bin.ts', '@consola/sandbox/e2b', true],
    ['bin.test.ts', '@consola/sandbox/e2b', true],
    ['core/x.ts', '@consola/sandbox/e2b', false],
    ['adapters/x.ts', '@consola/sandbox/e2b', false],
    ['testing/x.ts', '@consola/sandbox/e2b', false],
    ['adapters/x.test.ts', '@consola/sandbox/e2b', false],
    // The host: a test may reach its testing ring, nothing else may name it.
    ['bin.test.ts', '@consola/host/src/testing/replaySession.ts', true],
    ['adapters/x.test.ts', '@consola/host', true],
    ['bin.ts', '@consola/host', false],
    ['adapters/x.ts', '@consola/host/src/session/bin.ts', false],
    ['testing/x.ts', '@consola/host/src/testing/replaySession.ts', false],
    // Agent code, in no file, tests included.
    ...[
      'core/x.ts',
      'adapters/x.ts',
      'testing/x.ts',
      'bin.ts',
      'bin.test.ts',
      'adapters/x.test.ts',
    ].flatMap((file) =>
      [
        '@t3tools/contracts',
        '@t3tools/server-orchestration',
        '@consola/harness-claude/server',
        't3',
        '@consola/orchestration/orchestration-v2/Orchestrator.ts',
        '@anthropic-ai/claude-agent-sdk',
        '@cursor/sdk',
        'effect-acp',
        'effect-codex-app-server',
        '@consola/acp-protocol/client',
        '@consola/codex-protocol/replay',
        '@consola/orchestration',
        '@consola/harness-core',
        '@consola/harness-claude',
        '@consola/conversation',
        '@consola/conversation-client',
        '@consola/cloud-api',
      ].map((specifier): [string, string, boolean] => [file, specifier, false]),
    ),
  ])('%s importing %s is allowed: %s', (file, specifier, allowed) => {
    expect(violationsOf(file, `import x from '${specifier}';`)).toEqual(
      allowed ? [] : [`${file} imports ${specifier}`],
    );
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
    expect(violationsOf('bin.ts', 'setTimeout(() => {}, 1);')).toEqual([]);
  });

  it('a specifier that is not a plain string is refused', () => {
    expect(violationsOf('core/x.ts', 'const m = await import(name);')).toEqual([
      'core/x.ts imports <non-literal specifier>',
    ]);
  });

  it("bin.ts loads E2B's provider only when production asks for it, so a runner on another provider never loads E2B's SDK", () => {
    const bin = readFileSync(join(SRC, 'bin.ts'), 'utf8');
    expect(importsOf(bin, 'bin.ts')).toContain(SANDBOX_E2B);
    expect(loadedWithModuleOf(bin, 'bin.ts')).not.toContain(SANDBOX_E2B);
  });

  it('the checker tells what loads with a module from what loads once it runs', () => {
    expect(loadedWithModuleOf(`import { E2BProvider } from '${SANDBOX_E2B}';`)).toEqual([
      SANDBOX_E2B,
    ]);
    expect(loadedWithModuleOf(`export { E2BProvider } from '${SANDBOX_E2B}';`)).toEqual([
      SANDBOX_E2B,
    ]);
    expect(loadedWithModuleOf(`import '${SANDBOX_E2B}';`)).toEqual([SANDBOX_E2B]);
    expect(loadedWithModuleOf(`import type { E2BProvider } from '${SANDBOX_E2B}';`)).toEqual([]);
    expect(loadedWithModuleOf(`export type { E2BProvider } from '${SANDBOX_E2B}';`)).toEqual([]);
    expect(
      loadedWithModuleOf(`const load = async () => (await import('${SANDBOX_E2B}')).E2BProvider;`),
    ).toEqual([]);
  });
});

describe('the package', () => {
  type Manifest = Partial<Record<'dependencies' | 'devDependencies', Record<string, string>>>;
  const manifest = JSON.parse(readFileSync(join(PACKAGE, 'package.json'), 'utf8')) as Manifest;

  it('depends on no agent code, in any field', () => {
    for (const field of ['dependencies', 'devDependencies'] as const) {
      const named = Object.keys(manifest[field] ?? {});
      expect(named.filter(isAgentCode), field).toEqual([]);
    }
  });

  it('runs on the protocol, the sandbox interface, Effect, openapi-fetch and its log, and never on the host or a socket', () => {
    expect(Object.keys(manifest.dependencies ?? {}).sort()).toEqual([
      '@consola/logging',
      '@consola/runner-protocol',
      '@consola/sandbox',
      '@effect/platform-node',
      'effect',
      'openapi-fetch',
    ]);
  });
});
