import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { isBuiltin } from 'node:module';
import { join, posix } from 'node:path';
import * as ts from 'typescript';
import { describe, expect, it } from 'vitest';

/**
 * Keeps the three parts apart and the dependency rule inside each.
 *
 * - **The parts.** `accounts/` (people, sign-in, sessions, workspaces, membership), `company/`
 *   (what a workspace holds, GitHub included) and `catalog/` (the public plugin catalog, every
 *   workspace's, read with no credential). None imports another, tests included, and only
 *   `accounts` imports Better Auth (`better-auth`, `@better-auth/*`). All may import `shared/`,
 *   which imports nothing but itself and does no I/O. Only the composition ring (`compose.ts`,
 *   `main.ts`, `startupError.ts`, `seed.ts`, `http/`, `persistence/` and the suites' `testing/`)
 *   imports more than one part.
 * - **Inside each part, imports point inward only.** `domain` holds rules and types,
 *   `application` the use cases and the ports they need, `adapters/*` what implements those ports
 *   with a library. `config.ts` is shared configuration that any adapter may read. `domain`,
 *   `application` and `shared` reach no global that touches the machine (`process`, `fetch`,
 *   timers).
 * - **Workspace packages.** Only `@consola/runner-protocol` and `@consola/factory-spec`, by their
 *   entry points, and only from `company` (and the ring's tests, which drive it), and the latter
 *   from `catalog`, which reads plugins with it; and the logger, `@consola/logging`, in the ring
 *   and the adapters, with its `testing` entry in test code alone.
 * - **Tests** are exempt from the layer rules, since they wire real pieces together the way the
 *   ring does, except that a part's files, tests or not, leave their part only for what the parts
 *   share (`PART_MAY_REACH`: `shared/` and `config.ts`): never another part, and never the ring
 *   (`compose.ts`, `persistence/`, `http/`, `testing/`…), which brings the other parts and Better
 *   Auth in. So company's tests use a fake `MembershipReader`. Nothing but a test imports
 *   `testing/`.
 * - **Test code** is a test (`*.test.ts`) or a test's helpers (`*.test-helpers.ts`), held alike.
 *   The build leaves it out of `dist`, so nothing else imports it, and nothing else imports a
 *   development dependency.
 */

const SRC = import.meta.dirname;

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

const DATABASE_LIBRARIES = ['drizzle-orm', '@electric-sql/pglite', 'pg'];
const HTTP_LIBRARIES = ['hono', '@hono/*'];
const AUTH_LIBRARIES = ['better-auth', '@better-auth/*'];
/** What signs a session's pass, which only `company/adapters/token` may hold. */
const TOKEN_LIBRARIES = ['jose'];

const ACCOUNTS_ADAPTERS = [
  'accounts/adapters/persistence',
  'accounts/adapters/auth',
  'accounts/adapters/http',
  'accounts/adapters/tokens',
  'accounts/adapters/email',
];
const COMPANY_ADAPTERS = [
  'company/adapters/persistence',
  'company/adapters/http',
  'company/adapters/github',
  'company/adapters/token',
  'company/adapters/clock',
  'company/adapters/runner',
  'company/adapters/slack',
  'company/adapters/sealing',
  'company/adapters/host',
  'company/adapters/relay',
];
/** The catalog asks GitHub and the workspaces' use of it through ports alone: it has one adapter. */
const CATALOG_ADAPTERS = ['catalog/adapters/persistence'];
const ACCOUNTS = ['accounts/domain', 'accounts/application', ...ACCOUNTS_ADAPTERS];
const COMPANY = ['company/domain', 'company/application', ...COMPANY_ADAPTERS];
const CATALOG = ['catalog/domain', 'catalog/application', ...CATALOG_ADAPTERS];

/** The ring's files and folders, where the parts meet. `testing/` is apart: tests alone use it. */
const RING = ['compose', 'main', 'startupError', 'seed', 'http', 'persistence'];

/**
 * All a part's files may reach outside their part, tests included, each with why. Everything
 * else outside a part is the other part or the ring, and the ring (`compose.ts`, `persistence/`,
 * `http/`, `testing/`…) brings the other part and Better Auth in. A non-test file is held to its
 * layer too, so of these only an adapter reads `config`.
 */
const PART_MAY_REACH: Record<string, string> = {
  shared:
    'the regions and the workspace roles, which both parts use, and how a plugin marketplace ' +
    'syncs, which company and the catalog use, with no I/O',
  config:
    "shared configuration, which adapters read: Better Auth's, the GitHub App's and the pass key's",
};

/** Whether a path under `src/` (no extension) is one a part's file may reach outside its part. */
const partMayReach = (path: string): boolean =>
  Object.keys(PART_MAY_REACH).some((at) => path === at || path.startsWith(`${at}/`));

/** An adapter of one part: its part's inner layers, its own folder, `shared` and `config`. */
const adapter = (
  part: 'accounts' | 'company' | 'catalog',
  at: string,
  refuses: string[],
  alsoReaches: string[] = [],
): Layer => ({
  at,
  reaches: [`${part}/domain`, `${part}/application`, at, ...alsoReaches, 'shared', 'config'],
  refuses,
  noGlobals: [],
});

const LAYERS: Layer[] = [
  // What more than one part uses: plain TypeScript, no I/O.
  { at: 'shared', reaches: ['shared'], refuses: [ANY_PACKAGE], noGlobals: MACHINE_GLOBALS },

  // accounts.
  {
    at: 'accounts/domain',
    reaches: ['accounts/domain', 'shared'],
    refuses: [ANY_PACKAGE],
    noGlobals: MACHINE_GLOBALS,
  },
  {
    at: 'accounts/application',
    reaches: ['accounts/domain', 'accounts/application', 'shared'],
    refuses: [ANY_PACKAGE],
    noGlobals: MACHINE_GLOBALS,
  },
  adapter('accounts', 'accounts/adapters/persistence', [
    ...HTTP_LIBRARIES,
    ...AUTH_LIBRARIES,
    ...TOKEN_LIBRARIES,
  ]),
  // No database library: its hooks call use cases, and the stores run the queries. It may reach
  // `persistence`, since Better Auth's Drizzle adapter needs the database and its schema.
  adapter(
    'accounts',
    'accounts/adapters/auth',
    [...HTTP_LIBRARIES, ...DATABASE_LIBRARIES, ...TOKEN_LIBRARIES],
    ['accounts/adapters/persistence'],
  ),
  // An invitation's token, with `node:crypto`.
  adapter('accounts', 'accounts/adapters/tokens', [
    ...HTTP_LIBRARIES,
    ...DATABASE_LIBRARIES,
    ...AUTH_LIBRARIES,
    ...TOKEN_LIBRARIES,
  ]),
  // Resend's HTTP API, with `fetch`: no HTTP framework, no database, no token library.
  adapter('accounts', 'accounts/adapters/email', [
    ...HTTP_LIBRARIES,
    ...DATABASE_LIBRARIES,
    ...AUTH_LIBRARIES,
    ...TOKEN_LIBRARIES,
  ]),
  // Not `adapters/auth` either: that would bring Better Auth in through the side door.
  adapter('accounts', 'accounts/adapters/http', [
    ...AUTH_LIBRARIES,
    ...DATABASE_LIBRARIES,
    ...TOKEN_LIBRARIES,
  ]),

  // company.
  {
    at: 'company/domain',
    reaches: ['company/domain', 'shared'],
    refuses: [ANY_PACKAGE],
    noGlobals: MACHINE_GLOBALS,
  },
  {
    at: 'company/application',
    reaches: ['company/domain', 'company/application', 'shared'],
    refuses: [ANY_PACKAGE],
    noGlobals: MACHINE_GLOBALS,
  },
  adapter('company', 'company/adapters/persistence', [
    ...HTTP_LIBRARIES,
    ...AUTH_LIBRARIES,
    ...TOKEN_LIBRARIES,
  ]),
  adapter('company', 'company/adapters/http', [
    ...DATABASE_LIBRARIES,
    ...AUTH_LIBRARIES,
    ...TOKEN_LIBRARIES,
  ]),
  // GitHub's REST API, with `fetch` and `node:crypto`: the only place that holds the GitHub App's
  // private key and client secret. No HTTP framework, no database, and not `jose`.
  adapter('company', 'company/adapters/github', [
    ...HTTP_LIBRARIES,
    ...DATABASE_LIBRARIES,
    ...AUTH_LIBRARIES,
    ...TOKEN_LIBRARIES,
  ]),
  // The pass is signed with jose here, and only here.
  adapter('company', 'company/adapters/token', [
    ...DATABASE_LIBRARIES,
    ...HTTP_LIBRARIES,
    ...AUTH_LIBRARIES,
  ]),
  // The machine's clock needs no library at all.
  adapter('company', 'company/adapters/clock', [ANY_PACKAGE]),
  // Slack's Web API, with `fetch`, and an "Add to Slack" state signed with `node:crypto`. No HTTP
  // framework, no database, and not `jose`.
  adapter('company', 'company/adapters/slack', [
    ...HTTP_LIBRARIES,
    ...DATABASE_LIBRARIES,
    ...AUTH_LIBRARIES,
    ...TOKEN_LIBRARIES,
  ]),
  // Seals and opens the secrets kept for connections, with `node:crypto`: the one place that does
  // (`SEALING`, below).
  adapter('company', 'company/adapters/sealing', [
    ...HTTP_LIBRARIES,
    ...DATABASE_LIBRARIES,
    ...AUTH_LIBRARIES,
    ...TOKEN_LIBRARIES,
  ]),
  // The shared pool's `SessionPool`, over its use cases: no HTTP framework, no database, and no
  // token library, since the pass is signed in `adapters/token`.
  adapter('company', 'company/adapters/runner', [
    ...HTTP_LIBRARIES,
    ...DATABASE_LIBRARIES,
    ...AUTH_LIBRARIES,
    ...TOKEN_LIBRARIES,
  ]),

  // The sessions' hosts over `fetch`, at the address a runner reported: no HTTP framework, no
  // database, and no token library, since the pass is signed in `adapters/token`.
  adapter('company', 'company/adapters/host', [
    ...HTTP_LIBRARIES,
    ...DATABASE_LIBRARIES,
    ...AUTH_LIBRARIES,
    ...TOKEN_LIBRARIES,
  ]),

  // The relay's internal door over `fetch`, at the configured address alone, and a run's relay
  // tokens with `node:crypto`: no HTTP framework, no database, and no token library.
  adapter('company', 'company/adapters/relay', [
    ...HTTP_LIBRARIES,
    ...DATABASE_LIBRARIES,
    ...AUTH_LIBRARIES,
    ...TOKEN_LIBRARIES,
  ]),

  // catalog. It holds no credential and reaches no network: the ring hands it a reader of GitHub
  // that takes none.
  {
    at: 'catalog/domain',
    reaches: ['catalog/domain', 'shared'],
    refuses: [ANY_PACKAGE],
    noGlobals: MACHINE_GLOBALS,
  },
  {
    at: 'catalog/application',
    reaches: ['catalog/domain', 'catalog/application', 'shared'],
    refuses: [ANY_PACKAGE],
    noGlobals: MACHINE_GLOBALS,
  },
  adapter('catalog', 'catalog/adapters/persistence', [
    ...HTTP_LIBRARIES,
    ...AUTH_LIBRARIES,
    ...TOKEN_LIBRARIES,
  ]),

  // A pure parser of the environment: no I/O, and nothing but `shared`, whose regions it checks.
  { at: 'config', reaches: ['shared'], refuses: [NODE_BUILTINS], noGlobals: [] },

  // The ring. The front door and the health check know neither part: they are handed probes.
  {
    at: 'http',
    reaches: ['http', 'shared'],
    refuses: [...DATABASE_LIBRARIES, ...AUTH_LIBRARIES, ...TOKEN_LIBRARIES],
    noGlobals: [],
  },
  // The one database: every part's tables and the hand-over of a workspace's transaction.
  {
    at: 'persistence',
    reaches: [
      'persistence',
      'accounts/adapters/persistence',
      'company/adapters/persistence',
      'catalog/adapters/persistence',
      'shared',
    ],
    refuses: [...HTTP_LIBRARIES, ...AUTH_LIBRARIES, ...TOKEN_LIBRARIES],
    noGlobals: [],
  },
  // Where everything meets.
  ...['compose', 'main', 'startupError', 'seed'].map((at) => ({
    at,
    reaches: [...ACCOUNTS, ...COMPANY, ...CATALOG, 'shared', 'config', ...RING],
    refuses: [],
    noGlobals: [],
  })),
  // The HTTP suites' helpers: they build the app as the ring does. Only a test reaches them.
  {
    at: 'testing',
    reaches: [...ACCOUNTS, ...COMPANY, ...CATALOG, 'shared', 'config', ...RING, 'testing'],
    refuses: [],
    noGlobals: [],
  },
];

/**
 * The workspace packages `company` may import, from any layer, by their entry point alone:
 * `@consola/runner-protocol`, what the app and its runners say to each other, and
 * `@consola/factory-spec`, the factory files' schema. Each does no I/O, which its own boundary
 * test proves. The ring's tests may import them too, to drive company as a runner would. The
 * catalog reads marketplaces and plugins with `@consola/factory-spec`, and imports nothing else.
 */
const RUNNER_PROTOCOL = '@consola/runner-protocol';
const FACTORY_SPEC = '@consola/factory-spec';
const SHARED_PACKAGES = new Set([RUNNER_PROTOCOL, FACTORY_SPEC]);

/**
 * The cloud services' logger (`@consola/logging`), by two entry points. Its main one makes the
 * one logger and holds a request's id (`createLog`, `inRequest`, `requestIdFrom`): the ring and
 * the adapters may import it, never `domain`, `application`, `shared` or `config`, which keep
 * their part's own `Log` port. Its `testing` entry, the logger that writes into memory, is for test
 * code and `testing/` alone. Nothing imports `instrument`, which `node --import` loads.
 */
const LOGGING = '@consola/logging';
const LOGGING_TESTING = '@consola/logging/testing';
const LOGGING_LAYERS = new Set([...RING, 'testing', ...ACCOUNTS_ADAPTERS, ...COMPANY_ADAPTERS]);

/** Whether `file` may import `specifier`, one of `@consola/logging`'s. */
function mayImportLogging(file: string, specifier: string): boolean {
  const path = file.replace(SOURCE_EXTENSION, '');
  if (specifier === LOGGING_TESTING) return isTestFile(file) || path.startsWith('testing/');
  const layer = layerOf(path);
  return specifier === LOGGING && layer !== null && LOGGING_LAYERS.has(layer.at);
}

/**
 * What every file, tests included, may never import: another app or a workspace package but the
 * shared ones and the logger where it may go (`consola` is the desktop app's name), and t3's own
 * packages (`@t3tools/*`, and
 * `t3`, its server).
 */
const NEVER = ['@consola/*', 'consola', '@t3tools/*', 't3'];

const SOURCE_EXTENSION = /\.(?:[cm]?[jt]s|tsx)$/;

/**
 * Test code: a test (`*.test.ts`), or a test's helpers (`*.test-helpers.ts`, beside the module
 * they help test). `tsconfig.build.json` leaves both out of `dist`, so a file that is not test
 * code never imports one, and a helper is held to what a test is.
 */
const isTestFile = (file: string): boolean => /\.test(?:-helpers)?\.(?:[cm]?[jt]s|tsx)$/.test(file);

/** What `tsconfig.build.json` must leave out of `dist`: all the test code above, and `testing/`. */
const BUILD_LEAVES_OUT = ['src/**/*.test.ts', 'src/**/*.test-helpers.ts', 'src/testing/**'];

/**
 * The app's development dependencies, which `dist` never has, so only what it leaves out (test
 * code and `testing/`) imports them: a helper that imports `drizzle-kit` and is not named as test
 * code would ship, and break.
 */
const DEV_DEPENDENCIES = (() => {
  const manifest = JSON.parse(readFileSync(join(SRC, '..', 'package.json'), 'utf8')) as {
    dependencies?: Record<string, string>;
    devDependencies?: Record<string, string>;
  };
  const shipped = new Set(Object.keys(manifest.dependencies ?? {}));
  return Object.keys(manifest.devDependencies ?? {}).filter((name) => !shipped.has(name));
})();

/** Stand-in for an import whose specifier is not a plain string, which nothing can check. */
const NON_LITERAL = '<non-literal specifier>';

/**
 * Every module specifier a source file imports, however it spells it: `import`, `import type`,
 * `export … from`, `import x = require()`, `require()`, dynamic `import()` and `typeof
 * import()`. It reads the syntax tree, so comments and strings never count. The file name picks
 * the parser, so `.tsx` is read as TSX.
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
 * Every name a source file refers to, as a value or a type, in the order it appears. A name is
 * not a reference when it is a property's or a member's own name (`request.process`,
 * `{ fetch: 1 }`, a method, a type member, a JSX attribute), when it is being declared (a
 * variable, a parameter, a destructured property, a function, a class, an import), or when it is
 * `require` called as an import, which `importsOf` judges by what it loads. A member of
 * `globalThis` (or `global`, `window`, `self`) refers to the global it names. It does not follow
 * scopes, so a local that shares a global's name is reported where it is read.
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
      ts.isJsxAttribute(parent) ||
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
  if (pattern.endsWith('/*')) return packageName(specifier).startsWith(pattern.slice(0, -1));
  return packageName(specifier) === pattern;
}

/** The layer a path under `src/` (no extension) belongs to, or null when it is in none. */
function layerOf(path: string): Layer | null {
  return LAYERS.find((layer) => path === layer.at || path.startsWith(`${layer.at}/`)) ?? null;
}

/** Which part a path under `src/` is in, or null for `shared` and the ring. */
function partOf(path: string): 'accounts' | 'company' | 'catalog' | null {
  for (const part of ['accounts', 'company', 'catalog'] as const) {
    if (path.startsWith(`${part}/`)) return part;
  }
  return null;
}

/**
 * Every way one file breaks the rules, as `<file> imports <specifier>`, `<file> uses <global>`
 * (or `<file> is in no layer`). `file` is relative to `src/`; nothing is read from disk, so a
 * test can feed it any source.
 */
function violationsOf(file: string, source: string): string[] {
  const test = isTestFile(file);
  const own = layerOf(file.replace(SOURCE_EXTENSION, ''));
  if (!test && !own) return [`${file} is in no layer`];
  const part = partOf(file);

  const broken = (specifier: string): boolean => {
    if (specifier === NON_LITERAL) return true;
    if (specifier.startsWith('.')) {
      const target = posix.join(posix.dirname(file), specifier).replace(SOURCE_EXTENSION, '');
      if (target === '..' || target.startsWith('../')) return true; // leaves src/
      // A part's file, a test included, leaves its part only for what both parts share: never for
      // the other part, nor for the ring, which brings it in.
      if (part !== null && partOf(target) !== part && !partMayReach(target)) return true;
      if (test) return false;
      if (isTestFile(`${target}.ts`)) return true; // test code, which dist leaves out
      const reached = layerOf(target);
      return !reached || !own?.reaches.includes(reached.at);
    }
    if (SHARED_PACKAGES.has(specifier)) {
      if (part === 'catalog') return specifier !== FACTORY_SPEC;
      return !(part === 'company' || (test && part === null));
    }
    if (packageName(specifier) === LOGGING) return !mayImportLogging(file, specifier);
    if (NEVER.some((pattern) => matches(pattern, specifier))) return true;
    // Only accounts holds accounts: not even another part's tests bring Better Auth in.
    if (
      part !== null &&
      part !== 'accounts' &&
      AUTH_LIBRARIES.some((pattern) => matches(pattern, specifier))
    ) {
      return true;
    }
    if (test) return false;
    // Not among dist's packages, unless dist leaves the file out too, as it does `testing/`.
    const shipped = own?.at !== 'testing';
    if (shipped && DEV_DEPENDENCIES.includes(packageName(specifier))) return true;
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

/** The name of every package in the workspace: each folder in `apps/` and `packages/`. */
function workspacePackages(): string[] {
  const root = join(SRC, '..', '..', '..');
  return ['apps', 'packages'].flatMap((group) =>
    readdirSync(join(root, group), { withFileTypes: true })
      .map((entry) => join(root, group, entry.name, 'package.json'))
      .filter((manifest) => existsSync(manifest))
      .map((manifest) => (JSON.parse(readFileSync(manifest, 'utf8')) as { name: string }).name),
  );
}

/** Every source file under `src/`, relative to it. */
function sourceFiles(dir = ''): string[] {
  return readdirSync(join(SRC, dir), { withFileTypes: true }).flatMap((entry) => {
    const relative = dir === '' ? entry.name : `${dir}/${entry.name}`;
    if (entry.isDirectory()) return sourceFiles(relative);
    return SOURCE_EXTENSION.test(entry.name) && !entry.name.endsWith('.d.ts') ? [relative] : [];
  });
}

/**
 * The one adapter that seals and opens the secrets Consola keeps for its connections (Slack's
 * client and signing secrets and bot tokens), with `CONNECTION_SECRETS_KEY`. No other code names a
 * cipher, so a secret is never sealed, or opened, two ways.
 */
const SEALING = 'company/adapters/sealing';
const CIPHERS = new Set(['createCipheriv', 'createDecipheriv', 'createCipher', 'createDecipher']);

/** Every identifier a source file holds, property names included: `crypto.createCipheriv` too. */
function identifiersOf(source: string, fileName = 'x.ts'): string[] {
  const tree = ts.createSourceFile(fileName, source, ts.ScriptTarget.Latest, true);
  const found: string[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isIdentifier(node) || ts.isPrivateIdentifier(node)) found.push(node.text);
    else if (ts.isStringLiteralLike(node) && ts.isElementAccessExpression(node.parent)) {
      found.push(node.text); // crypto['createCipheriv']
    }
    ts.forEachChild(node, visit);
  };
  visit(tree);
  return found;
}

/** Whether a file that is not test code names a cipher outside `SEALING`. */
function sealsOutsideSealing(file: string, source: string): boolean {
  if (isTestFile(file) || file.startsWith(`${SEALING}/`)) return false;
  return identifiersOf(source, file).some((name) => CIPHERS.has(name));
}

describe('the dependency rule', () => {
  it('every source file keeps the dependency rule and the boundary', () => {
    const violations = sourceFiles().flatMap((file) =>
      violationsOf(file, readFileSync(join(SRC, file), 'utf8')),
    );
    expect(violations).toEqual([]);
  });

  it('leaves out of dist all the test code it reads as test code', () => {
    const build = JSON.parse(readFileSync(join(SRC, '..', 'tsconfig.build.json'), 'utf8')) as {
      exclude: string[];
    };
    expect(build.exclude).toEqual(expect.arrayContaining(BUILD_LEAVES_OUT));
    expect(DEV_DEPENDENCIES).toEqual(expect.arrayContaining(['drizzle-kit', 'vitest']));
    const helpers = sourceFiles().filter((file) => file.includes('.test-helpers.'));
    expect(helpers).toEqual(
      expect.arrayContaining([
        'company/application/membership.test-helpers.ts',
        'company/adapters/persistence/database.test-helpers.ts',
        'accounts/adapters/persistence/database.test-helpers.ts',
      ]),
    );
    expect(helpers.filter((file) => !isTestFile(file))).toEqual([]);
  });

  it('only the sealing adapter seals or opens a secret', () => {
    const sealers = sourceFiles().filter((file) =>
      identifiersOf(readFileSync(join(SRC, file), 'utf8'), file).some((name) => CIPHERS.has(name)),
    );
    expect(sealers.filter((file) => !isTestFile(file))).toEqual([`${SEALING}/secretSealer.ts`]);
    expect(
      sourceFiles().filter((file) =>
        sealsOutsideSealing(file, readFileSync(join(SRC, file), 'utf8')),
      ),
    ).toEqual([]);
  });

  it.each([
    ['a named import', "import { createCipheriv } from 'node:crypto';"],
    ['a member', "import * as crypto from 'node:crypto'; crypto.createDecipheriv('x');"],
    ['an element', "import * as crypto from 'node:crypto'; crypto['createCipheriv'];"],
  ])('the sealing check finds a cipher named through %s', (_spelling, source) => {
    expect(sealsOutsideSealing('company/adapters/slack/x.ts', source)).toBe(true);
    expect(sealsOutsideSealing(`${SEALING}/x.ts`, source)).toBe(false);
    expect(sealsOutsideSealing('company/adapters/slack/x.test.ts', source)).toBe(false);
  });

  it('names only layers that exist as what a part may reach outside itself', () => {
    expect(Object.keys(PART_MAY_REACH).filter((at) => layerOf(at)?.at !== at)).toEqual([]);
  });

  it('the checker sees every part and the ring', () => {
    const files = sourceFiles().filter((file) => !isTestFile(file));
    expect(files.filter((file) => file.startsWith('accounts/')).length).toBeGreaterThan(15);
    expect(files.filter((file) => file.startsWith('company/')).length).toBeGreaterThan(30);
    expect(files.filter((file) => file.startsWith('catalog/')).length).toBeGreaterThan(5);
    expect(files).toEqual(expect.arrayContaining(['compose.ts', 'main.ts', 'config.ts']));
  });

  it('the checker reports an outward import', () => {
    expect(
      violationsOf('company/domain/x.ts', "import { createApp } from '../adapters/http/app.js';"),
    ).toEqual(['company/domain/x.ts imports ../adapters/http/app.js']);
    expect(violationsOf('accounts/domain/x.ts', "import { sql } from 'drizzle-orm';")).toEqual([
      'accounts/domain/x.ts imports drizzle-orm',
    ]);
  });

  it.each([
    ['import type', "import type { Hono } from 'hono';"],
    ['export … from', "export { Hono } from 'hono';"],
    ['export * from', "export * from 'hono';"],
    ['a side-effect import', "import 'hono';"],
    ['dynamic import()', "const loaded = await import('hono');"],
    ['typeof import()', "let loaded: typeof import('hono');"],
    ['require()', "const loaded = require('hono');"],
  ])('the checker reads %s', (_spelling, source) => {
    expect(violationsOf('company/application/x.ts', source)).toEqual([
      'company/application/x.ts imports hono',
    ]);
  });

  it('the checker reads a .tsx file', () => {
    const source = "import { Hono } from 'hono';\nexport const view = <div />;";
    expect(violationsOf('accounts/domain/x.tsx', source)).toEqual([
      'accounts/domain/x.tsx imports hono',
    ]);
  });

  // The boundary between the parts, and who may cross it.
  it.each([
    ['company/domain/x.ts', '../../accounts/domain/person.js', false],
    ['company/adapters/http/x.ts', '../../../accounts/adapters/auth/betterAuth.js', false],
    [
      'company/adapters/persistence/x.ts',
      '../../../accounts/adapters/persistence/schema.js',
      false,
    ],
    ['accounts/domain/x.ts', '../../company/domain/caller.js', false],
    ['accounts/adapters/persistence/x.ts', '../../../company/adapters/persistence/teams.js', false],
    ['company/domain/x.ts', '../../shared/workspaceRole.js', true],
    ['accounts/application/x.ts', '../../shared/region.js', true],
    ['shared/x.ts', './region.js', true],
    ['shared/x.ts', '../accounts/domain/person.js', false],
    ['shared/x.ts', '../company/domain/caller.js', false],
    ['shared/x.ts', '../config.js', false],
    ['shared/x.ts', 'zod', false],
    // Tests keep their exemption, but not across the parts.
    [
      'company/application/x.test.ts',
      '../../accounts/adapters/persistence/membershipReader.js',
      false,
    ],
    ['company/adapters/http/x.test.ts', '../../../accounts/domain/person.js', false],
    ['accounts/adapters/persistence/x.test.ts', '../../../company/application/ports.js', false],
    ['company/application/x.test.ts', '../adapters/persistence/database.test-helpers.js', true],
    // Nor out of their part at all, but for what both parts share: the ring brings the other
    // part and Better Auth in.
    ['company/application/x.test.ts', '../../compose.js', false],
    ['company/application/x.test.ts', '../../persistence/database.js', false],
    ['company/application/x.test.ts', '../../shared/region.js', true],
    ['company/adapters/github/x.test.ts', '../../../config.js', true],
    ['company/adapters/persistence/x.test.ts', '../../../seed.js', false],
    ['company/x.test.ts', '../compose.js', false],
    ['accounts/adapters/http/x.test.ts', '../../../http/frontDoor.js', false],
    ['accounts/adapters/auth/x.test.ts', '../../../startupError.js', false],
    ['accounts/domain/x.test.ts', '../../main.js', false],
    ['accounts/domain/x.test.ts', '../../shared/workspaceRole.js', true],
    ['company/application/x.test.ts', 'better-auth', false],
    ['company/adapters/http/x.test.ts', 'better-auth/plugins', false],
    ['company/adapters/http/x.test.ts', '@better-auth/drizzle-adapter', false],
    ['accounts/adapters/auth/x.test.ts', 'better-auth/plugins', true],
    // The catalog is a part of its own: nothing in it, and nothing of another part, crosses.
    ['catalog/application/x.ts', '../../company/application/pluginPorts.js', false],
    ['catalog/domain/x.ts', '../../accounts/domain/person.js', false],
    ['catalog/adapters/persistence/x.ts', '../../../company/adapters/github/tar.js', false],
    ['company/application/x.ts', '../../catalog/application/catalog.js', false],
    ['company/adapters/http/x.ts', '../../../catalog/application/ports.js', false],
    [
      'company/adapters/persistence/x.ts',
      '../../../catalog/adapters/persistence/catalogTables.js',
      false,
    ],
    ['accounts/application/x.ts', '../../catalog/domain/catalog.js', false],
    ['catalog/application/x.test.ts', '../../company/application/plugins.test-helpers.js', false],
    ['company/application/x.test.ts', '../../catalog/application/catalog.js', false],
    ['catalog/application/x.test.ts', '../../compose.js', false],
    ['catalog/application/x.test.ts', 'better-auth', false],
    ['catalog/application/x.ts', '../../shared/pluginSync.js', true],
    ['catalog/application/x.ts', '@consola/factory-spec', true],
    ['catalog/application/x.ts', '@consola/runner-protocol', false],
    ['catalog/application/x.ts', '../adapters/persistence/catalogStore.js', false],
    ['catalog/application/x.ts', 'drizzle-orm', false],
    ['catalog/adapters/persistence/x.ts', 'drizzle-orm', true],
    ['catalog/adapters/persistence/x.ts', 'hono', false],
    ['compose.ts', './catalog/application/catalog.js', true],
    ['persistence/x.ts', '../catalog/adapters/persistence/schema.js', true],
    ['persistence/x.ts', '../catalog/application/catalog.js', false],
    ['http/x.ts', '../catalog/application/catalog.js', false],
    // Only the ring meets the parts.
    ['compose.ts', './accounts/adapters/http/app.js', true],
    ['compose.ts', './company/adapters/http/app.js', true],
    ['main.ts', './persistence/database.js', true],
    ['persistence/x.ts', '../accounts/adapters/persistence/schema.js', true],
    ['persistence/x.ts', '../company/adapters/persistence/teams.js', true],
    ['persistence/x.ts', '../company/adapters/http/app.js', false],
    ['persistence/x.ts', '../accounts/adapters/auth/betterAuth.js', false],
    ['persistence/x.ts', 'hono', false],
    ['persistence/x.ts', 'drizzle-orm', true],
    ['http/x.ts', '@hono/zod-openapi', true],
    ['http/x.ts', '../accounts/adapters/http/app.js', false],
    ['http/x.ts', '../company/adapters/http/app.js', false],
    ['http/x.ts', 'drizzle-orm', false],
    ['http/x.ts', 'better-auth', false],
    ['x.test.ts', './accounts/adapters/http/app.js', true],
    ['x.test.ts', './company/adapters/http/app.js', true],
    // Only a test reaches the suites' helpers.
    ['x.test.ts', './testing/harness.js', true],
    ['company/adapters/http/x.test.ts', '../../../testing/harness.js', false],
    ['accounts/domain/x.test.ts', '../../testing/harness.js', false],
    ['compose.ts', './testing/harness.js', false],
    ['company/domain/x.ts', '../../testing/harness.js', false],
    ['testing/x.ts', '../compose.js', true],
    ['testing/x.ts', '../accounts/adapters/persistence/schema.js', true],
    ['testing/x.ts', 'better-auth/plugins', true],
  ])('%s importing %s is allowed: %s', (file, specifier, allowed) => {
    expect(violationsOf(file, `import x from '${specifier}';`)).toEqual(
      allowed ? [] : [`${file} imports ${specifier}`],
    );
  });

  // One case for each rule in LAYERS and NEVER, spelled as a plain import.
  it.each([
    // accounts.
    ['accounts/domain/x.ts', './joinRule.js', true],
    ['accounts/domain/x.ts', '../application/ports.js', false],
    ['accounts/domain/x.ts', 'node:crypto', false],
    ['accounts/application/x.ts', '../domain/joinRule.js', true],
    ['accounts/application/x.ts', '../adapters/auth/betterAuth.js', false],
    ['accounts/application/x.ts', 'zod', false],
    ['accounts/adapters/persistence/x.ts', 'drizzle-orm', true],
    ['accounts/adapters/persistence/x.ts', '../../../config.js', true],
    ['accounts/adapters/persistence/x.ts', 'hono', false],
    ['accounts/adapters/persistence/x.ts', 'better-auth', false],
    ['accounts/adapters/persistence/x.ts', '@better-auth/drizzle-adapter', false],
    ['accounts/adapters/persistence/x.ts', '../auth/betterAuth.js', false],
    ['accounts/adapters/persistence/x.ts', '../../../startupError.js', false],
    ['accounts/adapters/persistence/x.ts', '../../../persistence/database.js', false],
    ['accounts/adapters/persistence/x.ts', 'jose', false],
    ['accounts/adapters/auth/x.ts', 'better-auth', true],
    ['accounts/adapters/auth/x.ts', '../persistence/database.js', true],
    ['accounts/adapters/auth/x.ts', '../../../config.js', true],
    ['accounts/adapters/auth/x.ts', 'hono', false],
    ['accounts/adapters/auth/x.ts', 'drizzle-orm', false],
    ['accounts/adapters/auth/x.ts', 'pg', false],
    ['accounts/adapters/auth/x.ts', '@electric-sql/pglite', false],
    ['accounts/adapters/auth/x.ts', '../http/app.js', false],
    ['accounts/adapters/auth/x.ts', '../../../compose.js', false],
    ['accounts/adapters/auth/x.ts', 'jose', false],
    ['accounts/adapters/http/x.ts', 'hono', true],
    ['accounts/adapters/http/x.ts', '../../../shared/workspaceRole.js', true],
    ['accounts/adapters/http/x.ts', 'better-auth/plugins', false],
    ['accounts/adapters/http/x.ts', 'drizzle-orm', false],
    ['accounts/adapters/http/x.ts', '@electric-sql/pglite', false],
    ['accounts/adapters/http/x.ts', 'pg', false],
    ['accounts/adapters/http/x.ts', '../persistence/database.js', false],
    ['accounts/adapters/http/x.ts', '../auth/betterAuth.js', false],
    ['accounts/adapters/http/x.ts', '../../../main.js', false],
    ['accounts/adapters/http/x.ts', 'jose', false],
    // company.
    ['company/domain/x.ts', './team.js', true],
    ['company/domain/x.ts', '../application/ports.js', false],
    ['company/domain/x.ts', 'node:crypto', false],
    ['company/domain/x.ts', 'jose', false],
    ['company/application/x.ts', '../domain/team.js', true],
    ['company/application/x.ts', '../adapters/http/app.js', false],
    ['company/application/x.ts', 'zod', false],
    ['company/application/x.ts', 'jose', false],
    ['company/adapters/persistence/x.ts', 'drizzle-orm', true],
    ['company/adapters/persistence/x.ts', 'node:crypto', true],
    ['company/adapters/persistence/x.ts', '../../../config.js', true],
    ['company/adapters/persistence/x.ts', 'hono', false],
    ['company/adapters/persistence/x.ts', '@hono/node-server', false],
    ['company/adapters/persistence/x.ts', '../http/app.js', false],
    ['company/adapters/persistence/x.ts', '../../../startupError.js', false],
    ['company/adapters/persistence/x.ts', 'jose', false],
    ['company/adapters/http/x.ts', 'hono', true],
    ['company/adapters/http/x.ts', '@hono/zod-openapi', true],
    ['company/adapters/http/x.ts', '../../domain/caller.js', true],
    ['company/adapters/http/x.ts', 'drizzle-orm', false],
    ['company/adapters/http/x.ts', '@electric-sql/pglite', false],
    ['company/adapters/http/x.ts', 'pg', false],
    ['company/adapters/http/x.ts', '../persistence/database.js', false],
    ['company/adapters/http/x.ts', '../../../main.js', false],
    ['company/adapters/http/x.ts', 'jose', false],
    ['company/adapters/http/x.ts', '../token/passSigner.js', false],
    ['company/adapters/http/x.ts', '../runner/leasedPool.js', false],
    ['company/adapters/github/x.ts', 'node:crypto', true],
    ['company/adapters/github/x.ts', '../../../config.js', true],
    ['company/adapters/github/x.ts', '../../application/gitHubPorts.js', true],
    ['company/adapters/github/x.ts', 'hono', false],
    ['company/adapters/github/x.ts', 'drizzle-orm', false],
    ['company/adapters/github/x.ts', 'jose', false],
    ['company/adapters/github/x.ts', '../persistence/installationStore.js', false],
    ['company/adapters/token/x.ts', 'jose', true],
    ['company/adapters/token/x.ts', '../../application/ports.js', true],
    ['company/adapters/token/x.ts', '../../../config.js', true],
    ['company/adapters/token/x.ts', 'hono', false],
    ['company/adapters/token/x.ts', 'drizzle-orm', false],
    ['company/adapters/token/x.ts', '../http/app.js', false],
    ['company/adapters/token/x.ts', '../runner/leasedPool.js', false],
    ['company/adapters/token/x.ts', '../../../compose.js', false],
    ['company/adapters/clock/x.ts', '../../application/ports.js', true],
    ['company/adapters/clock/x.ts', 'jose', false],
    ['company/adapters/clock/x.ts', 'node:perf_hooks', false],
    ['company/adapters/clock/x.ts', '../token/passSigner.js', false],
    ['company/adapters/runner/x.ts', '../../application/ports.js', true],
    ['company/adapters/runner/x.ts', '../../application/runnerPool.js', true],
    ['company/adapters/runner/x.ts', 'hono', false],
    ['company/adapters/runner/x.ts', '@hono/zod-openapi', false],
    ['company/adapters/runner/x.ts', '../../../config.js', true],
    ['company/adapters/runner/x.ts', 'node:crypto', true],
    ['company/adapters/runner/x.ts', 'drizzle-orm', false],
    ['company/adapters/runner/x.ts', '@electric-sql/pglite', false],
    ['company/adapters/runner/x.ts', 'jose', false],
    ['company/adapters/runner/x.ts', '../http/app.js', false],
    ['company/adapters/runner/x.ts', '../token/passSigner.js', false],
    ['company/adapters/runner/x.ts', '../persistence/cloudSessions.js', false],
    ['company/adapters/runner/x.ts', '../../../compose.js', false],
    // config and the ring.
    ['config.ts', 'zod', true],
    ['config.ts', './shared/region.js', true],
    ['config.ts', 'node:fs', false],
    ['config.ts', './company/application/ports.js', false],
    ['config.ts', './accounts/domain/person.js', false],
    ['config.ts', './compose.js', false],
    ['compose.ts', './company/adapters/token/passSigner.js', true],
    ['compose.ts', './company/adapters/runner/leasedPool.js', true],
    ['compose.ts', './company/adapters/clock/systemClock.js', true],
    ['compose.ts', './accounts/adapters/auth/betterAuth.js', true],
    ['compose.ts', './http/frontDoor.js', true],
    ['compose.ts', 'jose', true],
    ['compose.ts', 'better-auth', true],
    ['seed.ts', './company/application/seedDemoRuns.js', true],
    ['seed.ts', './accounts/adapters/persistence/membershipReader.js', true],
    ['company/domain/x.ts', './y.test.js', false],
    ['company/domain/x.test.ts', '../adapters/http/app.js', true],
    // A test's helpers are test code: only test code imports them, and they are held to what a
    // test is.
    ['company/adapters/persistence/x.ts', './database.test-helpers.js', false],
    ['company/application/x.ts', './membership.test-helpers.js', false],
    ['accounts/adapters/persistence/x.ts', './database.test-helpers.js', false],
    ['compose.ts', './company/adapters/persistence/database.test-helpers.js', false],
    ['company/application/x.test.ts', './membership.test-helpers.js', true],
    ['company/application/x.test.ts', '../adapters/persistence/database.test-helpers.js', true],
    ['company/adapters/persistence/x.test-helpers.ts', '../../application/ports.js', true],
    ['company/adapters/persistence/x.test-helpers.ts', 'drizzle-kit/api', true],
    [
      'company/adapters/persistence/x.test-helpers.ts',
      '../../../accounts/adapters/persistence/database.test-helpers.js',
      false,
    ],
    ['company/adapters/persistence/x.test-helpers.ts', '../../../compose.js', false],
    ['company/application/x.test-helpers.ts', 'better-auth', false],
    ['accounts/adapters/persistence/x.test-helpers.ts', '../../../testing/harness.js', false],
    // A development dependency is not in dist, so only test code imports one.
    ['company/adapters/persistence/x.ts', 'drizzle-kit/api', false],
    ['accounts/adapters/persistence/x.ts', 'drizzle-kit', false],
    ['compose.ts', 'vitest', false],
    ['main.ts', 'drizzle-kit', false],
    ['x.test.ts', 'drizzle-kit', true],
    ['testing/x.ts', 'vitest', true],
    ['company/domain/x.ts', '../../../desktop/src/x.js', false],
    ['x.test.ts', '../../desktop/src/x.js', false],
    ['compose.ts', 'consola', false],
  ])('%s importing %s is allowed: %s', (file, specifier, allowed) => {
    expect(violationsOf(file, `import x from '${specifier}';`)).toEqual(
      allowed ? [] : [`${file} imports ${specifier}`],
    );
  });

  // The two workspace packages, from company alone.
  it.each([
    ['company/domain/x.ts', RUNNER_PROTOCOL, true],
    ['company/application/x.ts', RUNNER_PROTOCOL, true],
    ['company/adapters/persistence/x.ts', RUNNER_PROTOCOL, true],
    ['company/adapters/http/x.ts', RUNNER_PROTOCOL, true],
    ['company/adapters/runner/x.ts', RUNNER_PROTOCOL, true],
    ['company/adapters/token/x.ts', RUNNER_PROTOCOL, true],
    ['company/domain/x.ts', FACTORY_SPEC, true],
    ['company/application/x.ts', FACTORY_SPEC, true],
    ['company/adapters/http/x.ts', FACTORY_SPEC, true],
    ['company/application/x.test.ts', FACTORY_SPEC, true],
    ['x.test.ts', RUNNER_PROTOCOL, true],
    ['x.test.ts', FACTORY_SPEC, true],
    ['accounts/domain/x.ts', RUNNER_PROTOCOL, false],
    ['accounts/adapters/http/x.ts', FACTORY_SPEC, false],
    ['accounts/application/x.test.ts', FACTORY_SPEC, false],
    ['shared/x.ts', FACTORY_SPEC, false],
    ['config.ts', RUNNER_PROTOCOL, false],
    ['compose.ts', RUNNER_PROTOCOL, false],
    ['compose.ts', FACTORY_SPEC, false],
    ['company/domain/x.ts', '@consola/runner-protocol/dist/messages.js', false],
    ['company/domain/x.ts', '../../../../packages/runner-protocol/src/messages.js', false],
    ['company/domain/x.ts', '@consola/factory-spec/dist/factory.js', false],
    ['compose.ts', '@consola/runner-protocols', false],
    ['company/domain/x.ts', '@consola/cloud-contract', false],
    ['x.test.ts', '@consola/cloud-contract', false],
  ])('%s importing %s is allowed: %s', (file, specifier, allowed) => {
    expect(violationsOf(file, `import x from '${specifier}';`)).toEqual(
      allowed ? [] : [`${file} imports ${specifier}`],
    );
  });

  it('the checker refuses every workspace package but the shared ones, wherever it is imported', () => {
    const packages = workspacePackages();
    expect(packages).toContain(RUNNER_PROTOCOL);
    expect(packages).toContain(FACTORY_SPEC);
    expect(packages).toContain('@consola/cloud-api');
    expect(packages.length).toBeGreaterThan(5);
    // The ring refuses no package of its own and tests are exempt from the layer rules, so only
    // NEVER stands between them and a workspace package.
    for (const file of [
      'compose.ts',
      'company/adapters/http/x.ts',
      'company/domain/x.ts',
      'accounts/domain/x.ts',
      'x.test.ts',
      'company/domain/x.test.ts',
    ]) {
      for (const name of packages.filter((p) => !SHARED_PACKAGES.has(p) && p !== LOGGING)) {
        expect(violationsOf(file, `import x from '${name}';`)).toEqual([`${file} imports ${name}`]);
      }
    }
    expect(packages).toContain(LOGGING);
  });

  // The logger: its main entry in the ring and the adapters, its memory logger in test code.
  it.each([
    ['compose.ts', LOGGING, true],
    ['main.ts', LOGGING, true],
    ['seed.ts', LOGGING, true],
    ['http/frontDoor.ts', LOGGING, true],
    ['persistence/database.ts', LOGGING, true],
    ['testing/harness.ts', LOGGING, true],
    ['company/adapters/http/x.ts', LOGGING, true],
    ['accounts/adapters/auth/x.ts', LOGGING, true],
    ['company/adapters/http/x.test.ts', LOGGING, true],
    ['company/domain/x.ts', LOGGING, false],
    ['company/application/x.ts', LOGGING, false],
    ['company/application/x.test.ts', LOGGING, false],
    ['accounts/application/x.ts', LOGGING, false],
    ['shared/x.ts', LOGGING, false],
    ['config.ts', LOGGING, false],
    ['x.test.ts', LOGGING_TESTING, true],
    ['company/application/x.test.ts', LOGGING_TESTING, true],
    ['accounts/adapters/auth/x.test.ts', LOGGING_TESTING, true],
    ['testing/harness.ts', LOGGING_TESTING, true],
    ['compose.ts', LOGGING_TESTING, false],
    ['company/adapters/http/x.ts', LOGGING_TESTING, false],
    ['compose.ts', '@consola/logging/instrument', false],
    ['x.test.ts', '@consola/logging/instrument', false],
    ['compose.ts', '@consola/logging/dist/log.js', false],
    ['compose.ts', '@consola/loggings', false],
  ])('%s importing %s is allowed: %s', (file, specifier, allowed) => {
    expect(violationsOf(file, `import x from '${specifier}';`)).toEqual(
      allowed ? [] : [`${file} imports ${specifier}`],
    );
  });

  it('the checker reports a global that reaches the machine', () => {
    expect(violationsOf('accounts/domain/x.ts', 'const home = process.env.HOME;')).toEqual([
      'accounts/domain/x.ts uses process',
    ]);
    expect(
      violationsOf('company/application/x.ts', "await fetch('https://sprocket.test');"),
    ).toEqual(['company/application/x.ts uses fetch']);
  });

  // One case for each global the inner layers refuse.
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
  ])('the checker reports %s in the inner layers: %s', (name, source) => {
    for (const file of [
      'shared/x.ts',
      'accounts/domain/x.ts',
      'accounts/application/x.ts',
      'company/domain/x.ts',
      'company/application/x.ts',
    ]) {
      expect(violationsOf(file, source)).toEqual([`${file} uses ${name}`]);
    }
  });

  it('the checker reads a global reached through globalThis as that global', () => {
    expect(violationsOf('company/domain/x.ts', "void globalThis.fetch('/');")).toEqual([
      'company/domain/x.ts uses globalThis',
      'company/domain/x.ts uses fetch',
    ]);
  });

  it.each([
    ['a property read', 'const a = request.process;'],
    ['a method call', 'const a = client.fetch(1);'],
    ['an object key', 'const a = { process: 1, fetch: 2 };'],
    ['a method', 'class A { fetch() {} }'],
    ['a type member', 'type A = { process: string; fetch(): void };'],
    ['a destructured property', 'function a({ fetch }: { fetch: number }) {}'],
    ['a string or a comment', "// process.env\nconst a = 'fetch(require)';"],
    ['require called as an import', "const a = require('./y.js');"],
  ])('the checker does not report %s', (_name, source) => {
    expect(violationsOf('accounts/domain/x.ts', source)).toEqual([]);
  });

  it('the checker lets adapters, the ring and tests reach the machine', () => {
    expect(
      violationsOf('company/adapters/persistence/x.ts', 'const a = process.env.HOME;'),
    ).toEqual([]);
    expect(violationsOf('main.ts', 'process.exit(1);')).toEqual([]);
    expect(violationsOf('company/domain/x.test.ts', "process.env.X = '1';")).toEqual([]);
  });

  it('the checker refuses a file in no layer, and an import it cannot read', () => {
    expect(violationsOf('company/adapters/x.ts', '')).toEqual([
      'company/adapters/x.ts is in no layer',
    ]);
    expect(violationsOf('accounts/x.ts', '')).toEqual(['accounts/x.ts is in no layer']);
    expect(violationsOf('compose.ts', 'const loaded = await import(name);')).toEqual([
      `compose.ts imports ${NON_LITERAL}`,
    ]);
  });
});

/**
 * The packages that read or drive a conversation's items: the conversation's own
 * (`@consola/conversation`, `@consola/conversation-client`, `@consola/conversation-ui`…), t3's
 * orchestration, every harness (`@consola/harness-*`), the agent CLIs' own protocols and the chat a
 * page mounts, and t3's own packages they came from (`@t3tools/*`, `t3`). The app keeps an ended
 * session's record as opaque JSON and reads only its frame, with `@consola/runner-protocol`
 * (`company/domain/sessionRecord.ts`), so a new kind of item needs no deploy of the app. None may
 * be imported from any file, tests included, by any spelling, nor be a dependency of the app or of
 * a workspace package it depends on. A name ending in `-*` names every package whose name starts
 * so.
 */
const CONVERSATION_PACKAGES = [
  '@consola/conversation',
  '@consola/conversation-*',
  '@consola/orchestration',
  '@consola/orchestration-*',
  '@consola/harness-*',
  '@consola/acp-protocol',
  '@consola/codex-protocol',
  '@t3tools/*',
  't3',
  // The closed-source agent SDKs the harnesses drive, and their platform packages: the app loads
  // no agent code (tools/closed-source-sdks.mjs).
  '@anthropic-ai/claude-agent-sdk',
  '@anthropic-ai/claude-agent-sdk-*',
  '@cursor/sdk',
  '@cursor/sdk-*',
];

/** Their folders in the workspace, so a path into one is refused as the package is. */
const CONVERSATION_FOLDERS = [
  /(?:^|\/)packages\/(?:conversation(?:-[^/]+)?|orchestration(?:-[^/]+)?|harness-[^/]+|acp-protocol|codex-protocol)(?:\/|$)/,
];

/** Whether `specifier` names one of `CONVERSATION_PACKAGES`, or a path into one's folder. */
function readsConversations(specifier: string): boolean {
  if (CONVERSATION_FOLDERS.some((folder) => folder.test(specifier))) return true;
  const name = packageName(specifier);
  return CONVERSATION_PACKAGES.some((pattern) => {
    if (pattern.endsWith('/*')) return name.startsWith(pattern.slice(0, -1));
    if (pattern.endsWith('-*')) return name.startsWith(pattern.slice(0, -1));
    return name === pattern;
  });
}

type Manifest = { dependencies?: Record<string, string>; devDependencies?: Record<string, string> };

/**
 * Every workspace package's manifest, by its name: each folder in `apps/` and `packages/`.
 */
function workspaceManifests(): Map<string, Manifest> {
  const root = join(SRC, '..', '..', '..');
  const manifests = new Map<string, Manifest>();
  const add = (path: string): void => {
    if (!existsSync(path)) return;
    const manifest = JSON.parse(readFileSync(path, 'utf8')) as Manifest & { name: string };
    manifests.set(manifest.name, manifest);
  };
  for (const group of ['apps', 'packages']) {
    if (!existsSync(join(root, group))) continue;
    for (const entry of readdirSync(join(root, group), { withFileTypes: true })) {
      add(join(root, group, entry.name, 'package.json'));
    }
  }
  return manifests;
}

/**
 * Every package the app depends on, its development dependencies included, and every package a
 * workspace package among them depends on in turn, at runtime.
 */
function dependencyClosure(): Set<string> {
  const manifests = workspaceManifests();
  const app = manifests.get('@consola/cloud-api');
  if (!app) throw new Error('the app has no manifest');
  const seen = new Set<string>();
  const visit = (names: string[]): void => {
    for (const name of names) {
      if (seen.has(name)) continue;
      seen.add(name);
      visit(Object.keys(manifests.get(name)?.dependencies ?? {}));
    }
  };
  visit([...Object.keys(app.dependencies ?? {}), ...Object.keys(app.devDependencies ?? {})]);
  return seen;
}

describe('no conversation package', () => {
  it('is imported by any file, tests included', () => {
    const imports = sourceFiles().flatMap((file) =>
      importsOf(readFileSync(join(SRC, file), 'utf8'), file)
        .filter(readsConversations)
        .map((specifier) => `${file} imports ${specifier}`),
    );
    expect(imports).toEqual([]);
  });

  it('is a dependency of the app, or of a workspace package it depends on', () => {
    const closure = dependencyClosure();
    expect(closure).toContain('@consola/runner-protocol');
    expect(closure).toContain('@consola/factory-spec');
    expect([...closure].filter(readsConversations)).toEqual([]);
  });

  it('is among the packages the app may import', () => {
    expect([...SHARED_PACKAGES].filter(readsConversations)).toEqual([]);
  });

  it('is missed among the packages the workspace holds', () => {
    const packages = [...workspaceManifests().keys()].filter(readsConversations);
    expect(packages).toEqual(
      expect.arrayContaining([
        '@consola/conversation',
        '@consola/harness-core',
        '@consola/harness-testing',
        '@consola/orchestration',
      ]),
    );
    expect(packages).not.toContain('@consola/runner-protocol');
  });

  it.each([
    '@consola/conversation',
    '@consola/conversation/conversationRecord',
    '@consola/conversation-client',
    '@consola/conversation-ui/styles.css',
    '@consola/orchestration',
    '@consola/harness-core',
    '@consola/harness-claude',
    '@consola/harness-testing/replay',
    '@consola/codex-protocol',
    '../../../../packages/conversation/src/conversationRecord.js',
    '../../../packages/harness-codex/src/index.js',
    '@t3tools/contracts',
    '@t3tools/shared/serverSettings',
    't3',
  ])('escapes the check, nor the dependency rule anywhere, as %s', (specifier) => {
    expect(readsConversations(specifier)).toBe(true);
    for (const file of ['compose.ts', 'company/domain/x.ts', 'company/adapters/http/x.test.ts']) {
      expect(violationsOf(file, `import x from '${specifier}';`)).toEqual([
        `${file} imports ${specifier}`,
      ]);
    }
  });

  // An npm package, which the layer rules leave to each layer: the first test refuses it in every
  // file, tests included.
  it.each([
    '@anthropic-ai/claude-agent-sdk',
    '@anthropic-ai/claude-agent-sdk/browser',
    '@anthropic-ai/claude-agent-sdk-darwin-arm64',
    '@cursor/sdk',
    '@cursor/sdk-darwin-arm64',
  ])('is %s, a closed-source agent SDK', (specifier) => {
    expect(readsConversations(specifier)).toBe(true);
  });

  it.each([
    '@consola/runner-protocol',
    '@consola/factory-spec',
    'conversation',
    './conversationRecords.js',
    '../persistence/conversationRecords.js',
    '@t3tools-like/contracts',
    't3code',
    '@anthropic-ai/sdk',
  ])('is %s', (specifier) => {
    expect(readsConversations(specifier)).toBe(false);
  });
});
