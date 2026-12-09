import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { isBuiltin } from 'node:module';
import { join, posix, relative } from 'node:path';
import * as ts from 'typescript';
import { describe, expect, it } from 'vitest';

/**
 * Keeps the relay in its rings: `AGENTS.md`, "The rings".
 *
 * - `domain` holds the rules and the values they speak of; `application` the use cases and the
 *   ports they need. Both are pure: no package, no `node:` builtin, and no global that reaches the
 *   machine, the clock or the network (`MACHINE_GLOBALS`).
 * - Each adapter holds one thing the relay speaks to, with the one library that speaks it:
 *   `adapters/api` the API (`openapi-fetch`), `adapters/net` every connection out (`node:dns`,
 *   `node:net`, `undici`: the guard), `adapters/mcp` the MCP servers and the agents' CLIs (the MCP
 *   SDK), `adapters/node` the listeners (`node:http`, by name, never its client).
 * - Only the guard reaches the network: a builtin that connects (`NETWORK_BUILTINS`) is imported
 *   only where a layer names it, and no layer refers to a global that connects
 *   (`NETWORK_GLOBALS`) but `adapters/api`, whose client calls the API with `fetch`.
 * - The ring: `config.ts`, a pure parser; `compose.ts`, the one place adapters are built; `main.ts`,
 *   the Node entry.
 * - `testing/` is the tests' own, reached only by a test: stub servers on loopback (`node:http`,
 *   `node:net`). Tests, and it, are never built.
 * - No file, a test's included, imports another app, a workspace package, `jose`, a database
 *   client or a sandbox provider's SDK (`NEVER`): the relay holds no key, no data and no sandbox.
 *   One workspace package is the exception: `@consola/logging`, how the cloud services log, whose
 *   entry the ring and the listeners import (`LOGGING`), and whose test kit only tests import
 *   (`LOGGING_TESTING`). The core keeps its own `Log` port.
 */

const SRC = import.meta.dirname;

type Layer = {
  at: string;
  /** The layers its relative imports may reach. */
  reaches: string[];
  /**
   * The packages it may import, by name, and the builtins: `node:*` for every builtin but those
   * that connect (`NETWORK_BUILTINS`), which a layer names one by one.
   */
  allows: string[];
  /** Globals it may not refer to. */
  noGlobals: string[];
  /** Modules it may import only by name, with the names it may not take. */
  byNameOnly?: Record<string, string[]>;
  /** Modules it may import only by name, with the only names it may take. */
  onlyNames?: Record<string, string[]>;
};

/** Globals that reach the machine, the network or the clock without an import. */
const MACHINE_GLOBALS = [
  'process',
  'require',
  'module',
  'Buffer',
  'fetch',
  'WebSocket',
  'EventSource',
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

/** Globals only Node has. */
const NODE_GLOBALS = [
  'process',
  'require',
  'module',
  'Buffer',
  'global',
  '__dirname',
  '__filename',
];

/** What reads the environment or loads code by hand: only `main.ts` reads the environment. */
const ENVIRONMENT_GLOBALS = ['process', 'require', 'module'];

/** Globals that connect to the network. */
const NETWORK_GLOBALS = ['fetch', 'WebSocket', 'EventSource', 'XMLHttpRequest'];

/**
 * Builtins that connect to the network, or start a program that could. `node:*` allows none of
 * them: a layer names each it may import.
 */
const NETWORK_BUILTINS = new Set([
  'node:child_process',
  'node:dgram',
  'node:dns',
  'node:http',
  'node:http2',
  'node:https',
  'node:net',
  'node:tls',
]);

/** What of `node:http` makes requests, not listeners. */
const HTTP_CLIENT = ['Agent', 'ClientRequest', 'get', 'globalAgent', 'request'];

/**
 * What of `node:crypto` the listeners use: the hash, the HMAC of a run token's tag, and the
 * comparison of two digests. Nothing that makes a key or a token.
 */
const CRYPTO_USED = ['createHash', 'createHmac', 'timingSafeEqual'];

const SDK = '@modelcontextprotocol/sdk';
const NODE = 'node:*';

/** Packages no file may import, a test's included. */
const NEVER = new Set([
  // Keys: the relay signs and checks no token; it compares a secret and nothing more.
  'jose',
  // Data: the relay keeps none.
  '@electric-sql/pglite',
  'better-sqlite3',
  'drizzle-orm',
  'ioredis',
  'kysely',
  'mysql2',
  'pg',
  'postgres',
  'redis',
  'sqlite3',
  // Sandboxes: the relay starts none and holds no provider's key.
  'e2b',
]);
const NEVER_SCOPES = ['@consola/', '@e2b/'];

/** The logger, which the ring makes and the listeners use for a request's id. */
const LOGGING = '@consola/logging';
/** Its test kit (`memoryLog`), for tests alone. */
const LOGGING_TESTING = '@consola/logging/testing';

const LAYERS: Layer[] = [
  { at: 'domain', reaches: ['domain'], allows: [], noGlobals: MACHINE_GLOBALS },
  {
    at: 'application',
    reaches: ['domain', 'application'],
    allows: [],
    noGlobals: MACHINE_GLOBALS,
  },
  {
    at: 'adapters/api',
    reaches: ['domain', 'application', 'adapters/api'],
    // The API's client, typed by its generated contract (`apiContract.ts`). It calls the API, at
    // `API_URL`, with the global `fetch`: the one connection out that is not the guard's.
    allows: ['openapi-fetch'],
    noGlobals: [...NODE_GLOBALS, ...NETWORK_GLOBALS.filter((name) => name !== 'fetch')],
  },
  {
    at: 'adapters/net',
    reaches: ['domain', 'application', 'adapters/net'],
    allows: ['node:dns', 'node:net', 'undici'],
    noGlobals: [...ENVIRONMENT_GLOBALS, ...NETWORK_GLOBALS],
  },
  {
    at: 'adapters/mcp',
    reaches: ['domain', 'application', 'adapters/mcp'],
    allows: [SDK],
    noGlobals: [...ENVIRONMENT_GLOBALS, ...NETWORK_GLOBALS],
  },
  {
    at: 'adapters/node',
    reaches: ['domain', 'application', 'adapters/node'],
    // The listeners, and the hash and comparison of the secret and the tools (`hasher.ts`); the
    // logger, for each request's id.
    allows: ['node:http', 'node:crypto', LOGGING],
    noGlobals: [...ENVIRONMENT_GLOBALS, ...NETWORK_GLOBALS],
    byNameOnly: { 'node:http': HTTP_CLIENT },
    onlyNames: { 'node:crypto': CRYPTO_USED },
  },
  { at: 'config', reaches: ['domain'], allows: [], noGlobals: MACHINE_GLOBALS },
  {
    at: 'compose',
    reaches: ['domain', 'application', 'adapters', 'config'],
    allows: [LOGGING],
    noGlobals: [...ENVIRONMENT_GLOBALS, ...NETWORK_GLOBALS],
  },
  {
    at: 'main',
    reaches: ['compose', 'config'],
    allows: [NODE, LOGGING],
    noGlobals: NETWORK_GLOBALS,
  },
  {
    at: 'testing',
    reaches: ['domain', 'application', 'adapters', 'config', 'compose', 'testing'],
    allows: [NODE, SDK, 'node:http', 'node:net'],
    noGlobals: [],
  },
];

const SOURCE_EXTENSION = /\.(?:[cm]?[jt]s|tsx)$/;
const isTestFile = (file: string): boolean => /\.test(?:-helpers)?\.(?:[cm]?[jt]s)$/.test(file);
const NON_LITERAL = '<non-literal specifier>';

/** A module a file imports, and which of its names: `whole` when it can reach any of them. */
type Binding = { specifier: string; names: string[] | 'whole' };

/** Every module a file imports, and what of it, read from its syntax tree. */
function bindingsOf(source: string): Binding[] {
  const tree = ts.createSourceFile('x.ts', source, ts.ScriptTarget.Latest, true);
  const bindings: Binding[] = [];
  const literal = (node: ts.Node | undefined): string =>
    node && ts.isStringLiteralLike(node) ? node.text : NON_LITERAL;
  const named = (elements: ts.NodeArray<ts.ImportSpecifier | ts.ExportSpecifier>): string[] =>
    elements.map((element) => (element.propertyName ?? element.name).text);
  const visit = (node: ts.Node): void => {
    if (ts.isImportDeclaration(node)) {
      const clause = node.importClause;
      const bindingsOfClause = clause?.namedBindings;
      const names: Binding['names'] =
        clause === undefined
          ? []
          : clause.name !== undefined ||
              (bindingsOfClause !== undefined && ts.isNamespaceImport(bindingsOfClause))
            ? 'whole'
            : bindingsOfClause === undefined
              ? []
              : named(bindingsOfClause.elements);
      bindings.push({ specifier: literal(node.moduleSpecifier), names });
    } else if (ts.isExportDeclaration(node)) {
      if (node.moduleSpecifier) {
        const clause = node.exportClause;
        bindings.push({
          specifier: literal(node.moduleSpecifier),
          names:
            clause !== undefined && ts.isNamedExports(clause) ? named(clause.elements) : 'whole',
        });
      }
    } else if (ts.isExternalModuleReference(node)) {
      bindings.push({ specifier: literal(node.expression), names: 'whole' });
    } else if (ts.isImportTypeNode(node)) {
      // A type reaches nothing at run time.
      bindings.push({
        specifier: ts.isLiteralTypeNode(node.argument)
          ? literal(node.argument.literal)
          : NON_LITERAL,
        names: [],
      });
    } else if (ts.isCallExpression(node)) {
      const callee = node.expression;
      if (
        callee.kind === ts.SyntaxKind.ImportKeyword ||
        (ts.isIdentifier(callee) && callee.text === 'require')
      ) {
        bindings.push({ specifier: literal(node.arguments[0]), names: 'whole' });
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(tree);
  return bindings;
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
    // A type (`typeof fetch`) refers to nothing at run time; a class's `extends` does.
    if (ts.isTypeNode(node) && !ts.isExpressionWithTypeArguments(node)) return;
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

const isNever = (specifier: string): boolean =>
  specifier === 'consola' ||
  NEVER.has(packageName(specifier)) ||
  NEVER_SCOPES.some((scope) => specifier.startsWith(scope));

const layerOf = (path: string): Layer | null =>
  LAYERS.find((layer) => path === layer.at || path.startsWith(`${layer.at}/`)) ?? null;

const reachesLayer = (own: Layer, target: string): boolean =>
  own.reaches.some((at) => target === at || target.startsWith(`${at}/`));

/** A builtin's name as layers name it: `node:` and its module, `node:dns/promises` as `node:dns`. */
const builtinOf = (specifier: string): string =>
  `node:${specifier.replace(/^node:/, '').split('/')[0] ?? specifier}`;

const allowsBuiltin = (own: Layer | null, specifier: string): boolean => {
  const name = builtinOf(specifier);
  if (own === null) return false;
  if (NETWORK_BUILTINS.has(name)) return own.allows.includes(name);
  return own.allows.includes(NODE) || own.allows.includes(name);
};

/** What a layer takes of a module it may import by name only, past what it may take. */
function byNameProblems(own: Layer | null, file: string, binding: Binding): string[] {
  const key = isBuiltin(binding.specifier) ? builtinOf(binding.specifier) : binding.specifier;
  const only = own?.onlyNames?.[key];
  if (only !== undefined) {
    if (binding.names === 'whole') return [`${file} imports ${binding.specifier} whole`];
    return binding.names
      .filter((name) => !only.includes(name))
      .map((name) => `${file} imports ${binding.specifier}'s ${name}`);
  }
  const refused = own?.byNameOnly?.[key];
  if (refused === undefined) return [];
  if (binding.names === 'whole') return [`${file} imports ${binding.specifier} whole`];
  return binding.names
    .filter((name) => refused.includes(name))
    .map((name) => `${file} imports ${binding.specifier}'s ${name}`);
}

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
    // The logger's entry where a layer allows it, and its test kit in tests, by their whole names.
    if (specifier === LOGGING) return test || !(own?.allows.includes(LOGGING) ?? false);
    if (specifier === LOGGING_TESTING) return !test;
    if (isNever(specifier)) return true;
    if (test) return false;
    if (isBuiltin(specifier)) return !allowsBuiltin(own, specifier);
    return !(own?.allows.includes(packageName(specifier)) ?? false);
  };
  const bindings = bindingsOf(source);
  const imports = bindings
    .map((binding) => binding.specifier)
    .filter(broken)
    .map((specifier) => `${file} imports ${specifier}`);
  const byName = test ? [] : bindings.flatMap((binding) => byNameProblems(own, file, binding));
  const globals =
    test || !own
      ? []
      : [...new Set(referencesOf(source).filter((name) => own.noGlobals.includes(name)))];
  return [...imports, ...byName, ...globals.map((name) => `${file} uses ${name}`)];
}

function sourceFiles(folder: string): string[] {
  return readdirSync(folder).flatMap((name) => {
    const path = join(folder, name);
    if (statSync(path).isDirectory()) return sourceFiles(path);
    return SOURCE_EXTENSION.test(name) && !name.endsWith('.d.ts') ? [path] : [];
  });
}

const exists = (at: string): boolean =>
  existsSync(join(SRC, at)) || existsSync(join(SRC, `${at}.ts`));

describe('the rings', () => {
  it('hold for every file', () => {
    const violations = sourceFiles(SRC).flatMap((path) =>
      violationsOf(relative(SRC, path).split('\\').join('/'), readFileSync(path, 'utf8')),
    );
    expect(violations).toEqual([]);
  });

  it.each([
    ['domain/x.ts', "import { readFileSync } from 'node:fs';", 'imports node:fs'],
    ['domain/x.ts', "import { Agent } from 'undici';", 'imports undici'],
    ['domain/x.ts', 'export const now = () => Date.now();', 'uses Date'],
    ['application/x.ts', 'export const go = () => fetch("https://x");', 'uses fetch'],
    ['application/x.ts', 'export const later = () => setTimeout(() => {}, 1);', 'uses setTimeout'],
    ['application/x.ts', 'export const env = globalThis.process;', 'uses process'],
    [
      'application/x.ts',
      "import { guardedFetch } from '../adapters/net/guardedFetch.js';",
      'imports',
    ],
    ['adapters/api/x.ts', "import { Agent } from 'undici';", 'imports undici'],
    ['adapters/api/x.ts', "import { lookup } from 'node:dns';", 'imports node:dns'],
    ['adapters/api/x.ts', 'export const b = Buffer.from("x");', 'uses Buffer'],
    ['adapters/net/x.ts', "import { createServer } from 'node:http';", 'imports node:http'],
    ['adapters/net/x.ts', "import { request } from 'node:https';", 'imports node:https'],
    [
      'adapters/net/x.ts',
      "import { Client } from '@modelcontextprotocol/sdk/client/index.js';",
      'imports @modelcontextprotocol/sdk',
    ],
    [
      'adapters/net/x.ts',
      'export const loopback = process.env.RELAY_ALLOW_LOOPBACK;',
      'uses process',
    ],
    ['adapters/mcp/x.ts', "import { lookup } from 'node:dns';", 'imports node:dns'],
    ['adapters/mcp/x.ts', "import { connect } from 'node:net';", 'imports node:net'],
    ['adapters/mcp/x.ts', "import { guardedFetch } from '../net/guardedFetch.js';", 'imports'],
    ['adapters/node/x.ts', "import { Agent } from 'undici';", 'imports undici'],
    ['adapters/node/x.ts', "import { connect } from 'node:net';", 'imports node:net'],
    ['config.ts', 'export const env = process.env;', 'uses process'],
    ['compose.ts', "import { SignJWT } from 'jose';", 'imports jose'],
    [
      'compose.ts',
      "import { x } from '@consola/runner-protocol';",
      'imports @consola/runner-protocol',
    ],
    ['compose.ts', "import { x } from './testing/stub.js';", 'imports'],
    ['compose.ts', "import { drizzle } from 'drizzle-orm/node-postgres';", 'imports drizzle-orm'],
    ['compose.ts', "import { Sandbox } from 'e2b';", 'imports e2b'],
    ['x.test.ts', "import { SignJWT } from 'jose';", 'imports jose'],
    ['x.test.ts', "import { PGlite } from '@electric-sql/pglite';", 'imports @electric-sql/pglite'],
    ['x.test.ts', "import { x } from '@consola/cloud-api';", 'imports @consola/cloud-api'],
    ['adapters/net/x.test.ts', "import { x } from '../../../../cloud-api/src/x.js';", 'imports'],
    // Only the guard reaches the network: no other layer imports a builtin that connects…
    ['main.ts', "import { connect } from 'node:net';", 'imports node:net'],
    ['main.ts', "import { lookup } from 'node:dns/promises';", 'imports node:dns/promises'],
    ['main.ts', "import { spawn } from 'node:child_process';", 'imports node:child_process'],
    ['compose.ts', "import { createSocket } from 'node:dgram';", 'imports node:dgram'],
    ['adapters/node/x.ts', "import { connect } from 'node:tls';", 'imports node:tls'],
    ['adapters/node/x.ts', "import { connect } from 'node:http2';", 'imports node:http2'],
    ['adapters/mcp/x.ts', "import { createServer } from 'node:http';", 'imports node:http'],
    ['testing/x.ts', "import { connect } from 'node:tls';", 'imports node:tls'],
    ['testing/x.ts', "import { Agent } from 'undici';", 'imports undici'],
    // …nor the http client, though the listeners use node:http…
    ['adapters/node/x.ts', "import { request } from 'node:http';", "node:http's request"],
    ['adapters/node/x.ts', "import { get as fetchIt } from 'http';", "http's get"],
    ['adapters/node/x.ts', "import { Agent } from 'node:http';", "node:http's Agent"],
    ['adapters/node/x.ts', "import * as http from 'node:http';", 'node:http whole'],
    ['adapters/node/x.ts', "import http from 'node:http';", 'node:http whole'],
    ['adapters/node/x.ts', "export * from 'node:http';", 'node:http whole'],
    ['adapters/node/x.ts', "export const h = () => import('node:http');", 'node:http whole'],
    // …and of node:crypto only the hash and the comparison: nothing that makes a key or a token.
    [
      'adapters/node/x.ts',
      "import { randomBytes } from 'node:crypto';",
      "node:crypto's randomBytes",
    ],
    ['adapters/node/x.ts', "import { createSign } from 'crypto';", "crypto's createSign"],
    ['adapters/node/x.ts', "import * as crypto from 'node:crypto';", 'node:crypto whole'],
    ['adapters/mcp/x.ts', "import { createHash } from 'node:crypto';", 'imports node:crypto'],
    ['application/x.ts', "import { createHash } from 'node:crypto';", 'imports node:crypto'],
    // …nor a global that connects.
    ['adapters/mcp/x.ts', 'export const go = () => fetch("https://x");', 'uses fetch'],
    ['adapters/mcp/x.ts', 'export const s = new EventSource("https://x");', 'uses EventSource'],
    ['adapters/node/x.ts', 'export const s = new WebSocket("wss://x");', 'uses WebSocket'],
    ['adapters/net/x.ts', 'export const go = () => fetch("https://x");', 'uses fetch'],
    ['compose.ts', 'export const x = new XMLHttpRequest();', 'uses XMLHttpRequest'],
    ['compose.ts', 'export const go = () => globalThis.fetch("https://x");', 'uses fetch'],
    ['main.ts', 'export const go = () => fetch("https://x");', 'uses fetch'],
    ['adapters/api/x.ts', 'export const s = new WebSocket("wss://x");', 'uses WebSocket'],
    ['domain/x.ts', 'export const s = new EventSource("https://x");', 'uses EventSource'],
    ['elsewhere.ts', 'export {};', 'is in no layer'],
    // The logger in the ring and the listeners alone, its test kit in tests alone.
    [
      'application/x.ts',
      "import type { Log } from '@consola/logging';",
      'imports @consola/logging',
    ],
    ['domain/x.ts', "import { createLog } from '@consola/logging';", 'imports @consola/logging'],
    [
      'adapters/mcp/x.ts',
      "import { inRequest } from '@consola/logging';",
      'imports @consola/logging',
    ],
    [
      'adapters/net/x.ts',
      "import { createLog } from '@consola/logging';",
      'imports @consola/logging',
    ],
    [
      'main.ts',
      "import { memoryLog } from '@consola/logging/testing';",
      'imports @consola/logging/',
    ],
    ['main.ts', "import '@consola/logging/instrument';", 'imports @consola/logging/instrument'],
    ['compose.ts', "import { x } from '@consola/logging/src/log.ts';", 'imports @consola/logging/'],
    ['x.test.ts', "import { createLog } from '@consola/logging';", 'imports @consola/logging'],
  ])('refuse %s with %s', (file, source, problem) => {
    expect(violationsOf(file, source)).toEqual(
      expect.arrayContaining([expect.stringContaining(problem)]),
    );
  });

  it('take what each layer may hold', () => {
    expect(violationsOf('domain/x.ts', "export const u = new URL('https://x');")).toEqual([]);
    expect(
      violationsOf(
        'adapters/net/x.ts',
        "import { lookup } from 'node:dns';\nimport { BlockList } from 'node:net';\nimport { Agent } from 'undici';\nimport { Refused } from '../../domain/refused.js';",
      ),
    ).toEqual([]);
    expect(
      violationsOf(
        'adapters/mcp/x.ts',
        "import { Client } from '@modelcontextprotocol/sdk/client/index.js';",
      ),
    ).toEqual([]);
    expect(violationsOf('adapters/api/x.ts', "import createClient from 'openapi-fetch';")).toEqual(
      [],
    );
    expect(violationsOf('adapters/node/x.ts', "import { createServer } from 'node:http';")).toEqual(
      [],
    );
    expect(violationsOf('x.test.ts', "import { createServer } from 'node:http';")).toEqual([]);
    // The API's client reaches the API through the global fetch: the one exception.
    expect(
      violationsOf('adapters/api/x.ts', 'export const go = () => fetch("https://api");'),
    ).toEqual([]);
    // A type is no use of a global, and the guard's fetch is passed under a name of its own.
    expect(
      violationsOf(
        'adapters/net/x.ts',
        "import { resolve4 } from 'node:dns/promises';\nexport type Fetch = typeof fetch;",
      ),
    ).toEqual([]);
    expect(
      violationsOf(
        'adapters/mcp/x.ts',
        'export const open = (guarded: typeof fetch) => ({ fetch: guarded });',
      ),
    ).toEqual([]);
    expect(
      violationsOf(
        'adapters/node/x.ts',
        "import { createServer } from 'node:http';\nimport type { IncomingMessage, ServerResponse } from 'node:http';",
      ),
    ).toEqual([]);
    expect(violationsOf('main.ts', "import { readFileSync } from 'node:fs';")).toEqual([]);
    expect(
      violationsOf(
        'adapters/node/x.ts',
        "import { createHash, timingSafeEqual } from 'node:crypto';",
      ),
    ).toEqual([]);
    expect(
      violationsOf(
        'testing/x.ts',
        "import { createServer } from 'node:http';\nimport { createServer as tcp } from 'node:net';",
      ),
    ).toEqual([]);
    expect(violationsOf('main.ts', "import { createLog } from '@consola/logging';")).toEqual([]);
    expect(
      violationsOf(
        'adapters/node/x.ts',
        "import { REQUEST_ID_HEADER, inRequest, requestIdFrom } from '@consola/logging';",
      ),
    ).toEqual([]);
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
      expect([layer.at, exists(layer.at)]).toEqual([layer.at, true]);
    }
  });
});
