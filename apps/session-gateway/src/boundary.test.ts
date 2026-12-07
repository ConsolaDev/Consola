import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { isBuiltin } from 'node:module';
import { join, posix, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as ts from 'typescript';
import { describe, expect, it } from 'vitest';

/**
 * Keeps the gateway in its rings, so its core can move to another runtime (a Cloudflare Worker)
 * with no change: `AGENTS.md`, "The rings".
 *
 * - `domain` holds the rules and the values they speak of; `application` the use cases and the
 *   ports they need. Both use web-standard values alone (`Request`, `Response`, `Headers`, `URL`,
 *   streams): no package but `@consola/runner-protocol` (MIT, no I/O), no `node:` builtin, and no
 *   global that reaches the machine, the clock or the network (`MACHINE_GLOBALS`).
 * - `adapters/api`, `adapters/pass` and `adapters/upstream` implement ports with what every
 *   web-standard runtime has (`fetch`, timers, WebCrypto through `jose`): no `node:` builtin and no
 *   Node global (`NODE_GLOBALS`). `adapters/node` is the one place that is Node's: its HTTP server
 *   and `ws`.
 * - The ring: `config.ts`, a pure parser; `compose.ts`, the one place adapters are built; `main.ts`,
 *   the Node entry, which makes the one logger.
 * - `testing/` is the tests' own (stand-ins for a host and the API), reached only by a test.
 * - No file imports another app, or a workspace package but `@consola/runner-protocol`, and, in
 *   `application` alone (and tests), `@consola/conversation/mcpApp` by that entry point
 *   (`MCP_APP`): the one answer every server of saved MCP app documents gives
 *   (`mcpAppDocumentResponse`, 42.45, CON-213), whose own imports are held to `MCP_APP_IMPORTS`
 *   below, so the core stays web-standard.
 * - `@consola/logging` (pino, the request's id in `node:async_hooks`) only in `adapters/node`,
 *   `compose.ts` and `main.ts` (`LOGGING`), and `@consola/logging/testing` only in tests
 *   (`LOGGING_TESTING`): the core logs through its own `Log` port.
 */

const SRC = import.meta.dirname;

type Layer = {
  at: string;
  /** The layers its relative imports may reach. */
  reaches: string[];
  /** The packages it may import, by name, or `node:*` for Node's builtins. */
  allows: string[];
  /** Globals it may not refer to. */
  noGlobals: string[];
};

/** Globals that reach the machine, the network or the clock without an import. */
const MACHINE_GLOBALS = [
  'process',
  'require',
  'module',
  'Buffer',
  'fetch',
  'WebSocket',
  'XMLHttpRequest',
  'setTimeout',
  'setInterval',
  'setImmediate',
  'clearTimeout',
  'clearInterval',
  'queueMicrotask',
  'Date',
  'AbortSignal',
  'crypto',
  'performance',
  'console',
  'globalThis',
  'global',
  'window',
  'self',
];

/** Globals only Node has: a web-standard adapter refers to none. */
const NODE_GLOBALS = [
  'process',
  'require',
  'module',
  'Buffer',
  'global',
  '__dirname',
  '__filename',
];

const PROTOCOL = '@consola/runner-protocol';
/**
 * The MCP app documents' answer (`mcpAppDocumentResponse`), which every server of saved documents
 * gives, so the bootstraps a frame's bridge needs and the policy's headers are written once. Only
 * this entry point of `@consola/conversation`, and only in `application`.
 */
const MCP_APP = '@consola/conversation/mcpApp';
/** What that module itself imports: one pure module of `effect`, and nothing that does I/O. */
const MCP_APP_IMPORTS = ['effect/Predicate'];
const NODE = 'node:*';
/** How the cloud services log: the ring makes the logger, the Node adapter keeps request ids. */
const LOGGING = '@consola/logging';
/** A logger that writes into memory through the same redaction, for tests alone. */
const LOGGING_TESTING = '@consola/logging/testing';

const LAYERS: Layer[] = [
  { at: 'domain', reaches: ['domain'], allows: [PROTOCOL], noGlobals: MACHINE_GLOBALS },
  {
    at: 'application',
    reaches: ['domain', 'application'],
    allows: [PROTOCOL, MCP_APP],
    noGlobals: MACHINE_GLOBALS,
  },
  {
    at: 'adapters/api',
    reaches: ['domain', 'application', 'adapters/api'],
    // The API's client, typed by its generated contract (`apiContract.ts`).
    allows: [PROTOCOL, 'openapi-fetch'],
    noGlobals: NODE_GLOBALS,
  },
  {
    at: 'adapters/pass',
    reaches: ['domain', 'application', 'adapters/pass'],
    allows: ['jose'],
    noGlobals: NODE_GLOBALS,
  },
  {
    at: 'adapters/address',
    reaches: ['domain', 'application', 'adapters/address'],
    allows: [],
    noGlobals: NODE_GLOBALS,
  },
  {
    // The gateway's own cookie on a sandbox link's origin (42.49, CON-217): WebCrypto alone.
    at: 'adapters/cookie',
    reaches: ['domain', 'application', 'adapters/cookie'],
    allows: [],
    noGlobals: NODE_GLOBALS,
  },
  {
    at: 'adapters/upstream',
    reaches: ['domain', 'application', 'adapters/upstream'],
    allows: [],
    noGlobals: NODE_GLOBALS,
  },
  {
    at: 'adapters/node',
    reaches: ['domain', 'application', 'adapters/node'],
    allows: [NODE, 'ws', LOGGING],
    noGlobals: [],
  },
  { at: 'config', reaches: ['domain'], allows: [], noGlobals: MACHINE_GLOBALS },
  {
    at: 'compose',
    reaches: ['domain', 'application', 'adapters', 'config'],
    allows: [LOGGING],
    noGlobals: [],
  },
  {
    at: 'main',
    reaches: ['compose', 'config', 'adapters/pass'],
    allows: [NODE, LOGGING],
    noGlobals: [],
  },
  {
    at: 'testing',
    reaches: ['domain', 'application', 'adapters', 'config', 'compose', 'testing'],
    allows: [NODE, 'ws', 'jose', PROTOCOL],
    noGlobals: [],
  },
];

const SOURCE_EXTENSION = /\.(?:[cm]?[jt]s|tsx)$/;
const isTestFile = (file: string): boolean => /\.test(?:-helpers)?\.(?:[cm]?[jt]s)$/.test(file);
const NON_LITERAL = '<non-literal specifier>';

/** Every module specifier a file imports, read from its syntax tree. */
function importsOf(source: string): string[] {
  const tree = ts.createSourceFile('x.ts', source, ts.ScriptTarget.Latest, true);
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
      if (
        callee.kind === ts.SyntaxKind.ImportKeyword ||
        (ts.isIdentifier(callee) && callee.text === 'require')
      ) {
        specifiers.push(literal(node.arguments[0]));
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(tree);
  return specifiers;
}

const GLOBAL_OBJECTS = new Set(['globalThis', 'global', 'window', 'self']);

/**
 * Every name a file refers to: not a property's or a member's own name, nor one being declared. A
 * member of `globalThis` (or `global`, `window`, `self`) refers to the global it names.
 */
function referencesOf(source: string): string[] {
  const tree = ts.createSourceFile('x.ts', source, ts.ScriptTarget.Latest, true);
  const found: string[] = [];
  const isOwnName = (node: ts.Identifier): boolean => {
    const parent = node.parent;
    if (ts.isPropertyAccessExpression(parent)) return parent.name === node;
    if (ts.isQualifiedName(parent)) return parent.right === node;
    if (ts.isBindingElement(parent) || ts.isImportSpecifier(parent)) {
      return parent.name === node || parent.propertyName === node;
    }
    if (ts.isExportSpecifier(parent)) return true;
    if (
      ts.isPropertyAssignment(parent) ||
      ts.isPropertySignature(parent) ||
      ts.isPropertyDeclaration(parent) ||
      ts.isMethodDeclaration(parent) ||
      ts.isMethodSignature(parent) ||
      ts.isVariableDeclaration(parent) ||
      ts.isParameter(parent) ||
      ts.isFunctionDeclaration(parent) ||
      ts.isFunctionExpression(parent) ||
      ts.isClassDeclaration(parent) ||
      ts.isInterfaceDeclaration(parent) ||
      ts.isTypeAliasDeclaration(parent) ||
      ts.isTypeParameterDeclaration(parent) ||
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

const packageName = (specifier: string): string => {
  const parts = specifier.split('/');
  return specifier.startsWith('@') ? parts.slice(0, 2).join('/') : (parts[0] ?? specifier);
};

const layerOf = (path: string): Layer | null =>
  LAYERS.find((layer) => path === layer.at || path.startsWith(`${layer.at}/`)) ?? null;

const reachesLayer = (own: Layer, target: string): boolean =>
  own.reaches.some((at) => target === at || target.startsWith(`${at}/`));

/** Every way one file (relative to `src/`) breaks the rules. Nothing is read from disk. */
function violationsOf(file: string, source: string): string[] {
  const test = isTestFile(file);
  const own = layerOf(file.replace(SOURCE_EXTENSION, ''));
  if (!test && !own) return [`${file} is in no layer`];
  const broken = (specifier: string): boolean => {
    if (specifier === NON_LITERAL) return true;
    if (specifier.startsWith('.')) {
      const target = posix.join(posix.dirname(file), specifier).replace(SOURCE_EXTENSION, '');
      if (target === '..' || target.startsWith('../')) return true;
      if (test) return false;
      if (target === 'testing' || target.startsWith('testing/')) return own?.at !== 'testing';
      if (isTestFile(`${target}.ts`)) return true;
      return own === null || !reachesLayer(own, target);
    }
    // No other app, and of the workspace's packages only the protocol, by its entry point alone,
    // and the MCP app documents' answer where a layer allows it, by its own.
    if (specifier === MCP_APP) return !test && !(own?.allows.includes(MCP_APP) ?? false);
    if (specifier === LOGGING_TESTING) return !test;
    if (specifier === LOGGING) return test || !(own?.allows.includes(LOGGING) ?? false);
    if ((specifier.startsWith('@consola/') || specifier === 'consola') && specifier !== PROTOCOL) {
      return true;
    }
    if (test) return false;
    if (isBuiltin(specifier)) return !(own?.allows.includes(NODE) ?? false);
    return !(own?.allows.includes(packageName(specifier)) ?? false);
  };
  const imports = importsOf(source)
    .filter(broken)
    .map((specifier) => `${file} imports ${specifier}`);
  const globals =
    test || !own
      ? []
      : [...new Set(referencesOf(source).filter((name) => own.noGlobals.includes(name)))];
  return [...imports, ...globals.map((name) => `${file} uses ${name}`)];
}

function sourceFiles(folder: string): string[] {
  return readdirSync(folder).flatMap((name) => {
    const path = join(folder, name);
    if (statSync(path).isDirectory()) return sourceFiles(path);
    return SOURCE_EXTENSION.test(name) && !name.endsWith('.d.ts') ? [path] : [];
  });
}

describe('the rings', () => {
  it('hold for every file', () => {
    const violations = sourceFiles(SRC).flatMap((path) =>
      violationsOf(relative(SRC, path).split('\\').join('/'), readFileSync(path, 'utf8')),
    );
    expect(violations).toEqual([]);
  });

  it.each([
    ['domain/x.ts', "import { readFileSync } from 'node:fs';", 'imports node:fs'],
    ['domain/x.ts', "import { compactVerify } from 'jose';", 'imports jose'],
    ['domain/x.ts', "import { createGateway } from '../application/gateway.js';", 'imports'],
    ['domain/x.ts', 'export const now = () => Date.now();', 'uses Date'],
    ['application/x.ts', 'export const go = () => fetch("https://x");', 'uses fetch'],
    ['application/x.ts', 'export const later = () => setTimeout(() => {}, 1);', 'uses setTimeout'],
    ['application/x.ts', 'export const env = globalThis.process;', 'uses process'],
    ['application/x.ts', "import { serveGateway } from '../adapters/node/server.js';", 'imports'],
    ['adapters/api/x.ts', "import { Buffer } from 'node:buffer';", 'imports node:buffer'],
    ['adapters/api/x.ts', 'export const b = Buffer.from("x");', 'uses Buffer'],
    ['adapters/pass/x.ts', "import WebSocket from 'ws';", 'imports ws'],
    ['adapters/node/x.ts', "import { createSessionApi } from '../api/sessionApi.js';", 'imports'],
    ['config.ts', 'export const env = process.env;', 'uses process'],
    ['compose.ts', "import { x } from '@consola/host';", 'imports @consola/host'],
    ['compose.ts', "import { x } from './testing/fakeHost.js';", 'imports'],
    ['domain/x.test.ts', "import { x } from '@consola/cloud-api';", 'imports @consola/cloud-api'],
    [
      'application/x.ts',
      "import { createLog } from '@consola/logging';",
      'imports @consola/logging',
    ],
    ['domain/x.ts', "import type { Log } from '@consola/logging';", 'imports @consola/logging'],
    ['adapters/api/x.ts', "import { inRequest } from '@consola/logging';", 'imports'],
    ['application/x.ts', "import pino from 'pino';", 'imports pino'],
    ['application/x.ts', "import { AsyncLocalStorage } from 'node:async_hooks';", 'imports node:'],
    ['compose.ts', "import { memoryLog } from '@consola/logging/testing';", 'imports'],
    ['x.test.ts', "import { createLog } from '@consola/logging';", 'imports @consola/logging'],
    ['adapters/node/x.ts', "import '@consola/logging/instrument';", 'imports'],
    ['elsewhere.ts', 'export {};', 'is in no layer'],
  ])('refuse %s with %s', (file, source, problem) => {
    expect(violationsOf(file, source)).toEqual(
      expect.arrayContaining([expect.stringContaining(problem)]),
    );
  });

  it("hold the MCP app documents' answer to its one entry point, in application alone", () => {
    const using = "import { mcpAppDocumentResponse } from '@consola/conversation/mcpApp';";
    expect(violationsOf('application/x.ts', using)).toEqual([]);
    for (const file of ['domain/x.ts', 'adapters/api/x.ts', 'compose.ts']) {
      expect(violationsOf(file, using)).toEqual([`${file} imports ${MCP_APP}`]);
    }
    // A test compares an answer with it.
    expect(violationsOf('x.test.ts', using)).toEqual([]);
    expect(
      violationsOf('application/x.ts', "import { ThreadId } from '@consola/conversation';"),
    ).toEqual(['application/x.ts imports @consola/conversation']);
  });

  it('take of @consola/conversation a module that loads nothing but one pure module of effect', () => {
    const module = fileURLToPath(import.meta.resolve(MCP_APP));
    expect(module.endsWith('.ts')).toBe(true);
    expect(importsOf(readFileSync(module, 'utf8'))).toEqual(MCP_APP_IMPORTS);
  });

  it('take what each layer may hold', () => {
    expect(
      violationsOf(
        'domain/x.ts',
        "import { readPassClaims } from '@consola/runner-protocol';\nexport const u = new URL('https://x');",
      ),
    ).toEqual([]);
    expect(violationsOf('adapters/pass/x.ts', "import { importJWK } from 'jose';")).toEqual([]);
    expect(
      violationsOf('adapters/api/x.ts', 'export const go = () => fetch("https://x");'),
    ).toEqual([]);
    expect(violationsOf('adapters/node/x.ts', "import { createServer } from 'node:http';")).toEqual(
      [],
    );
    expect(violationsOf('x.test.ts', "import { createServer } from 'node:http';")).toEqual([]);
    for (const file of ['adapters/node/x.ts', 'compose.ts', 'main.ts']) {
      expect(violationsOf(file, "import { inRequest } from '@consola/logging';")).toEqual([]);
    }
    expect(
      violationsOf('x.test.ts', "import { memoryLog } from '@consola/logging/testing';"),
    ).toEqual([]);
  });

  it('cover every layer the source has, and the build leaves test code out', () => {
    const build = JSON.parse(readFileSync(join(SRC, '..', 'tsconfig.build.json'), 'utf8')) as {
      exclude: string[];
    };
    expect(build.exclude).toEqual(
      expect.arrayContaining(['src/**/*.test.ts', 'src/**/*.test-helpers.ts', 'src/testing/**']),
    );
    for (const layer of LAYERS) {
      const at = join(SRC, layer.at);
      expect([layer.at, existsSync(at) || existsSync(`${at}.ts`)]).toEqual([layer.at, true]);
    }
  });
});
