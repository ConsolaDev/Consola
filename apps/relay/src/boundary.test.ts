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
 *   SDK), `adapters/node` the listeners (`node:http`). So the guard is the one place that may
 *   resolve a name or open a socket.
 * - The ring: `config.ts`, a pure parser; `compose.ts`, the one place adapters are built; `main.ts`,
 *   the Node entry.
 * - `testing/` is the tests' own, reached only by a test.
 * - No file, a test's included, imports another app, a workspace package, `jose`, a database
 *   client or a sandbox provider's SDK (`NEVER`): the relay holds no key, no data and no sandbox.
 */

const SRC = import.meta.dirname;

type Layer = {
  at: string;
  /** The layers its relative imports may reach. */
  reaches: string[];
  /** The packages it may import, by name; `node:*` for every builtin, or one builtin by name. */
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

const SDK = '@modelcontextprotocol/sdk';
const NODE = 'node:*';

/** Packages no file may import, a test's included. */
const NEVER = [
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
];
const NEVER_SCOPES = ['@consola/', '@e2b/'];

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
    // The API's client, typed by its generated contract (`apiContract.ts`).
    allows: ['openapi-fetch'],
    noGlobals: NODE_GLOBALS,
  },
  {
    at: 'adapters/net',
    reaches: ['domain', 'application', 'adapters/net'],
    allows: ['node:dns', 'node:net', 'undici'],
    noGlobals: ENVIRONMENT_GLOBALS,
  },
  {
    at: 'adapters/mcp',
    reaches: ['domain', 'application', 'adapters/mcp'],
    allows: [SDK],
    noGlobals: ENVIRONMENT_GLOBALS,
  },
  {
    at: 'adapters/node',
    reaches: ['domain', 'application', 'adapters/node'],
    allows: ['node:http'],
    noGlobals: ENVIRONMENT_GLOBALS,
  },
  { at: 'config', reaches: ['domain'], allows: [], noGlobals: MACHINE_GLOBALS },
  {
    at: 'compose',
    reaches: ['domain', 'application', 'adapters', 'config'],
    allows: [],
    noGlobals: ENVIRONMENT_GLOBALS,
  },
  {
    at: 'main',
    reaches: ['compose', 'config'],
    allows: [NODE],
    noGlobals: [],
  },
  {
    at: 'testing',
    reaches: ['domain', 'application', 'adapters', 'config', 'compose', 'testing'],
    allows: [NODE, SDK, 'undici'],
    noGlobals: [],
  },
];

/**
 * The layers whose first file is still to come (the relay is built in steps). The test below
 * fails once one of them exists, so a name leaves this list as its folder arrives.
 */
const TO_COME = [
  'domain',
  'application',
  'adapters/api',
  'adapters/net',
  'adapters/mcp',
  'adapters/node',
  'config',
  'compose',
  'main',
  'testing',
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

const isNever = (specifier: string): boolean =>
  specifier === 'consola' ||
  NEVER.includes(packageName(specifier)) ||
  NEVER_SCOPES.some((scope) => specifier.startsWith(scope));

const layerOf = (path: string): Layer | null =>
  LAYERS.find((layer) => path === layer.at || path.startsWith(`${layer.at}/`)) ?? null;

const reachesLayer = (own: Layer, target: string): boolean =>
  own.reaches.some((at) => target === at || target.startsWith(`${at}/`));

const allowsBuiltin = (own: Layer | null, specifier: string): boolean => {
  const name = specifier.startsWith('node:') ? specifier : `node:${specifier}`;
  return own !== null && (own.allows.includes(NODE) || own.allows.includes(name));
};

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
    if (isNever(specifier)) return true;
    if (test) return false;
    if (isBuiltin(specifier)) return !allowsBuiltin(own, specifier);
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
    ['elsewhere.ts', 'export {};', 'is in no layer'],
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
  });

  it('cover every layer the source has, and the build leaves test code out', () => {
    const build = JSON.parse(readFileSync(join(SRC, '..', 'tsconfig.build.json'), 'utf8')) as {
      exclude: string[];
    };
    expect(build.exclude).toEqual(
      expect.arrayContaining(['src/**/*.test.ts', 'src/**/*.test-helpers.ts', 'src/testing/**']),
    );
    for (const layer of LAYERS) {
      if (TO_COME.includes(layer.at)) continue;
      expect([layer.at, exists(layer.at)]).toEqual([layer.at, true]);
    }
    expect(TO_COME.filter(exists)).toEqual([]);
  });
});
