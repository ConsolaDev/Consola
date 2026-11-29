// @effect-diagnostics nodeBuiltinImport:off - The checker reads the source tree from disk.
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { isBuiltin } from 'node:module';
import { join, posix } from 'node:path';
import * as ts from 'typescript';
import { describe, expect, it } from 'vite-plus/test';

/**
 * Keeps Claude a harness: the code a host registers, over what every harness builds on, and
 * nothing of t3's server it came out of.
 *
 * - Its source files import only `@consola/harness-core` and `@consola/conversation` among
 *   workspace packages (each by its name or an entry point, never a path inside it), the Claude
 *   Agent SDK, what its files run (`effect`, the Node platform, `diff`, `yaml`), Node's builtins by
 *   their `node:` names, and its own files: no `@t3tools/*`, no `t3/…` (the lifted server), nothing
 *   under `vendor/t3code`, no other harness, no orchestration. Where it reached into the server,
 *   it asks harness-core's ports (`ProviderHost`) or reads harness-core's helpers.
 * - Its browser side (`client.ts`, `settings.ts`, `claudeCompaction.ts`) imports only
 *   harness-core's contract side, the wire, `effect`'s modules that do no I/O
 *   (`CLIENT_EFFECT_MODULES`) and its other browser-side files: no Node module, no SDK, nothing of
 *   `server/` or the replay kit. A view reads `./client`.
 * - No source file imports test code: the tests, their setup (`testing/`), and the replay kit
 *   (`*.testkit.ts`, `*.testFixtures.ts`, and `testing.ts`, its entry), which may also import the
 *   package's `devDependencies`, `@consola/harness-testing` among them.
 * - Every Effect key it declares starts with `@consola/harness-claude/`.
 * - `package.json` is private and MIT, depends on those packages alone, lists the replay harness
 *   in `devDependencies` only, and exports its four entry points.
 */

const SRC = import.meta.dirname;
const PACKAGE = '@consola/harness-claude';
const EFFECT = 'effect';
const HARNESS_TESTING = '@consola/harness-testing';

/** The workspace packages a source file may import, by their names or their entry points. */
const WORKSPACE_ALLOWED = ['@consola/harness-core', '@consola/conversation'];
/** The other packages a source file may import, by their names or any module of theirs. */
const PACKAGES_ALLOWED = [
  '@anthropic-ai/claude-agent-sdk',
  '@effect/platform-node',
  '@effect/platform-node-shared',
  'diff',
  EFFECT,
  'yaml',
];
const WORKSPACE_PACKAGES = /^@(consola|t3tools)\/|^t3(\/|$)/;

/** The browser side: what `./client` and `./settings` reach. */
const CLIENT_FILES = new Set(['client.ts', 'settings.ts', 'claudeCompaction.ts']);
const isClientFile = (file: string): boolean => CLIENT_FILES.has(file);
/** `effect`'s modules the browser side may use: none does I/O of its own. */
const CLIENT_EFFECT_MODULES = new Set(['effect/Schema']);
/** harness-core's and the wire's entry points a browser may read: never harness-core's `server/`. */
const isContractEntry = (specifier: string): boolean =>
  !specifier.startsWith('@consola/harness-core/server');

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
/** The replay kit Claude's `testing` entry hands other packages' tests. */
const isTestKit = (file: string): boolean =>
  file === 'testing.ts' || /\.(testkit|testFixtures)\.(?:[cm]?[jt]s|tsx)$/.test(file);
/** Test code: a test, the setup the tests run with, or the replay kit. */
const isTestCode = (file: string): boolean =>
  isTestFile(file) || file.startsWith('testing/') || isTestKit(file);
/** The test kit test code may import: the replay harness, by an entry point it exports. */
const isAllowedTestKit = (specifier: string): boolean =>
  specifier.startsWith(`${HARNESS_TESTING}/`) &&
  !/\/(src|dist|node_modules)\/|\.[cm]?[jt]sx?$/.test(specifier);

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
 * Whether a workspace specifier names an allowed package by its name or an entry point it
 * exports (`@consola/harness-core/server/HostProcess`), never a path inside it.
 */
function isAllowedWorkspaceImport(specifier: string): boolean {
  const name = packageName(specifier);
  if (!WORKSPACE_ALLOWED.includes(name)) return false;
  return !/\/(src|dist|node_modules)\/|\.[cm]?[jt]sx?$/.test(specifier);
}

/** Where a relative specifier leads, relative to `src/` and without its extension. */
const targetOf = (file: string, specifier: string): string =>
  posix.join(posix.dirname(file), specifier).replace(SOURCE_EXTENSION, '');

/**
 * Every way one file breaks the rule: `<file> imports <specifier>` or `<file> declares the key
 * <key>`. `file` is relative to `src/`; nothing is read from disk, so a test can feed it any
 * source.
 */
function violationsOf(file: string, source: string): string[] {
  const test = isTestCode(file);
  const client = isClientFile(file);

  const broken = (specifier: string): boolean => {
    if (specifier === NON_LITERAL || specifier === CREATE_REQUIRE) return true;
    if (specifier.startsWith('.')) {
      const target = targetOf(file, specifier);
      if (target === '..' || target.startsWith('../')) return true; // leaves src/
      if (test) return false;
      if (isTestCode(`${target}.ts`)) return true; // test code would ship with Claude
      return client && !isClientFile(`${target}.ts`); // the browser side reaches no Node code
    }
    if (WORKSPACE_PACKAGES.test(specifier)) {
      if (test && isAllowedTestKit(specifier)) return false;
      if (!isAllowedWorkspaceImport(specifier)) return true;
      return client && !isContractEntry(specifier);
    }
    const name = packageName(specifier);
    if (client) return !(name === EFFECT && CLIENT_EFFECT_MODULES.has(specifier));
    if (PACKAGES_ALLOWED.includes(name)) return false;
    if (specifier.startsWith('node:') && isBuiltin(specifier)) return false;
    if (test) return !isBuiltin(specifier) && !DEV_DEPENDENCIES.includes(name);
    return true;
  };

  const imports = importsOf(source, file)
    .filter(broken)
    .map((specifier) => `${file} imports ${specifier}`);
  const keys = effectKeysOf(source, file)
    .filter((key) => !key.startsWith(`${PACKAGE}/`))
    .map((key) => `${file} declares the key ${key}`);
  return [...imports, ...keys];
}

/** Every source file under `src/`, relative to it. */
function sourceFiles(dir = ''): string[] {
  return readdirSync(join(SRC, dir), { withFileTypes: true }).flatMap((entry) => {
    const relative = dir === '' ? entry.name : `${dir}/${entry.name}`;
    if (entry.isDirectory()) return sourceFiles(relative);
    return SOURCE_EXTENSION.test(entry.name) && !entry.name.endsWith('.d.ts') ? [relative] : [];
  });
}

/** The files a module reaches by its relative imports, itself included. */
function reachedFrom(entry: string): string[] {
  const seen = new Set<string>();
  const visit = (file: string): void => {
    if (seen.has(file)) return;
    seen.add(file);
    for (const specifier of importsOf(readFileSync(join(SRC, file), 'utf8'), file)) {
      if (specifier.startsWith('.')) visit(`${targetOf(file, specifier)}.ts`);
    }
  };
  visit(entry);
  return [...seen].sort();
}

describe('Claude is a harness: harness-core, the wire and its SDK, never the server', () => {
  it('every source file keeps the rule', () => {
    const violations = sourceFiles().flatMap((file) =>
      violationsOf(file, readFileSync(join(SRC, file), 'utf8')),
    );
    expect(violations).toEqual([]);
  });

  it('the checker sees the sources, and the keys they declare', () => {
    const files = sourceFiles().filter((file) => !isTestCode(file));
    expect(files).toEqual(
      expect.arrayContaining([
        'client.ts',
        'server.ts',
        'settings.ts',
        'server/ClaudeAdapterV2.ts',
        'server/ClaudeDriver.ts',
        'server/claude-history-worker.ts',
      ]),
    );
    expect(
      effectKeysOf(
        readFileSync(join(SRC, 'server/ClaudeAdapterV2.ts'), 'utf8'),
        'server/ClaudeAdapterV2.ts',
      ),
    ).toEqual([`${PACKAGE}/server/ClaudeAdapterV2/ClaudeAgentSdkQueryRunner`]);
  });

  it('the client entry reaches only browser-safe files: no Node module, no SDK, no server file', () => {
    const reached = reachedFrom('client.ts');
    expect(reached).toEqual(['claudeCompaction.ts', 'client.ts']);
    for (const file of reached) expect(isClientFile(file), file).toBe(true);
  });

  it('is private, MIT, depends on harness-core, the wire, its SDK and what it runs alone, and lists the replay kit in devDependencies only', () => {
    expect(packageJson.name).toBe(PACKAGE);
    expect(packageJson.private).toBe(true);
    expect(packageJson.license).toBe('MIT');
    expect(Object.keys(packageJson.dependencies ?? {}).sort()).toEqual(
      [...WORKSPACE_ALLOWED, ...PACKAGES_ALLOWED].sort(),
    );
    expect(DEV_DEPENDENCIES).toContain(HARNESS_TESTING);
  });

  it('exports its four entry points, each a source file that exists', () => {
    expect(Object.keys(packageJson.exports).sort()).toEqual([
      './client',
      './server',
      './settings',
      './testing',
    ]);
    for (const [entry, target] of Object.entries(packageJson.exports)) {
      expect(target.types, entry).toBe(target.import);
      expect(target.import, entry).toBe(`./src/${entry.slice(2)}.ts`);
      expect(existsSync(join(SRC, `${entry.slice(2)}.ts`)), entry).toBe(true);
    }
  });

  it.each([
    ['import type', "import type { Query } from 'jose';"],
    ['export … from', "export { Agent } from '@cursor/sdk';"],
    ['export * from', "export * from 'jose';"],
    ['a side-effect import', "import 'jose';"],
    ['dynamic import()', "const loaded = await import('jose');"],
    ['typeof import()', "let loaded: typeof import('jose');"],
    ['require()', "const loaded = require('jose');"],
    ['require.resolve()', "const where = require.resolve('jose');"],
    ['import = require()', "import loaded = require('jose');"],
  ])('the checker reads %s', (_spelling, source) => {
    const specifier = importsOf(source)[0];
    expect(violationsOf('server/ClaudeHome.ts', source)).toEqual([
      `server/ClaudeHome.ts imports ${specifier}`,
    ]);
  });

  it('the checker ignores imports in comments and strings', () => {
    const source = "// import x from 'jose';\nconst a = \"import x from 'jose'\";";
    expect(violationsOf('server/ClaudeHome.ts', source)).toEqual([]);
  });

  it.each([
    // The server side: harness-core, the wire, the Agent SDK, what it runs, Node's builtins.
    ['server/ClaudeAdapterV2.ts', '@consola/harness-core', true],
    ['server/ClaudeAdapterV2.ts', '@consola/harness-core/server/ProviderHost', true],
    ['server/ClaudeAdapterV2.ts', '@consola/conversation/mcpApp', true],
    ['server/ClaudeAdapterV2.ts', '@anthropic-ai/claude-agent-sdk', true],
    ['server/ClaudeAdapterV2.ts', '@anthropic-ai/claude-agent-sdk/sdk-tools', true],
    ['server/ClaudeAdapterV2.ts', 'diff', true],
    ['server/ClaudeSkills.ts', 'yaml', true],
    ['server/SpawnWorker.ts', '@effect/platform-node-shared/NodeChildProcessSpawner', true],
    ['server/ClaudeAdapterV2.ts', 'node:child_process', true],
    ['server/ClaudeAdapterV2.ts', 'child_process', false],
    ['server/ClaudeAdapterV2.ts', '../claudeCompaction.ts', true],
    // Never t3's server or its copied packages, another harness, the orchestration or a path
    // inside an allowed package.
    ['server/ClaudeAdapterV2.ts', '@consola/orchestration/config.ts', false],
    ['server/ClaudeAdapterV2.ts', '../../../vendor/t3code/apps/server/src/config.ts', false],
    ['server/ClaudeAdapterV2.ts', '@t3tools/contracts', false],
    ['server/ClaudeAdapterV2.ts', '@t3tools/shared/claudeCompaction', false],
    ['server/ClaudeAdapterV2.ts', '@t3tools/provider-acp/server/AcpSessionRuntime', false],
    ['server/ClaudeAdapterV2.ts', '@consola/harness-acp', false],
    ['server/ClaudeAdapterV2.ts', '@consola/harness-codex/server', false],
    ['server/ClaudeAdapterV2.ts', '@consola/orchestration', false],
    ['server/ClaudeAdapterV2.ts', '@consola/codex-protocol/schema', false],
    ['server/ClaudeAdapterV2.ts', '@consola/host', false],
    ['server/ClaudeAdapterV2.ts', '@consola/harness-core/src/index.ts', false],
    ['server/ClaudeAdapterV2.ts', '@cursor/sdk', false],
    // No source file loads test code: the replay kit, the tests' setup, a test.
    ['server/ClaudeAdapterV2.ts', '@consola/harness-testing/replayGate', false],
    ['server/ClaudeAdapterV2.ts', './ClaudeAdapterV2.testkit.ts', false],
    ['server.ts', './testing.ts', false],
    ['server/ClaudeModelCatalog.ts', './ClaudeModelCatalog.testFixtures.ts', false],
    ['server/ClaudeAdapterV2.ts', '../testing/gitEnv.ts', false],
    // The browser side: harness-core's contract side and the wire, nothing that runs on Node.
    ['client.ts', '@consola/harness-core', true],
    ['client.ts', '@consola/harness-core/client', true],
    ['client.ts', '@consola/harness-core/shared/model', true],
    ['client.ts', '@consola/conversation', true],
    ['client.ts', './claudeCompaction.ts', true],
    ['client.ts', 'effect/Schema', true],
    ['client.ts', '@consola/harness-core/server/ProviderHost', false],
    ['client.ts', './server/ClaudeAdapterV2.ts', false],
    ['client.ts', './server.ts', false],
    ['client.ts', './testing.ts', false],
    ['client.ts', '@anthropic-ai/claude-agent-sdk', false],
    ['claudeCompaction.ts', 'node:path', false],
    ['settings.ts', 'diff', false],
    ['client.ts', 'effect/FileSystem', false],
    // Test code: the replay kit and the package's devDependencies too.
    ['server/ClaudeAdapterV2.testkit.ts', '@consola/harness-testing/replayGate', true],
    ['testing.ts', './server/ClaudeAdapterV2.testkit.ts', true],
    ['server/ClaudeAdapterV2.test.ts', '@consola/harness-testing/TestProviderHost', true],
    ['server/ClaudeAdapterV2.test.ts', 'vite-plus/test', true],
    ['server/ClaudeAdapterV2.test.ts', '@effect/vitest', true],
    ['testing/gitEnv.ts', '@consola/harness-testing/gitRepositoryEnv', true],
    ['server/ClaudeAdapterV2.test.ts', '@consola/harness-testing/src/fakeCli.ts', false],
    [
      'server/ClaudeAdapterV2.test.ts',
      '@consola/orchestration/orchestration-v2/testkit/OrchestratorScenario.ts',
      false,
    ],
    [
      'server/ClaudeAdapterV2.test.ts',
      '../../../../vendor/t3code/apps/server/src/config.ts',
      false,
    ],
    ['server/ClaudeAdapterV2.test.ts', '@t3tools/contracts', false],
    ['server/ClaudeAdapterV2.test.ts', 'jose', false],
  ])('%s importing %s is allowed: %s', (file, specifier, allowed) => {
    expect(violationsOf(file, `import x from '${specifier}';`)).toEqual(
      allowed ? [] : [`${file} imports ${specifier}`],
    );
  });

  it('the checker refuses a key outside the package, and one it cannot read', () => {
    const file = 'server/ClaudeAdapterV2.ts';
    expect(
      violationsOf(
        file,
        'class S extends Context.Service<S, 1>()("t3/orchestration-v2/Adapters/ClaudeAdapterV2/S") {}',
      ),
    ).toEqual([`${file} declares the key t3/orchestration-v2/Adapters/ClaudeAdapterV2/S`]);
    expect(
      violationsOf(file, `class S extends Context.Service<S, 1>()("${PACKAGE}/server/S") {}`),
    ).toEqual([]);
    expect(violationsOf(file, 'class S extends Context.Service<S, 1>()(key) {}')).toEqual([
      `${file} declares the key ${NON_LITERAL}`,
    ]);
  });

  it('the checker refuses an import it cannot read', () => {
    expect(violationsOf('server/ClaudeHome.ts', 'const loaded = await import(name);')).toEqual([
      `server/ClaudeHome.ts imports ${NON_LITERAL}`,
    ]);
    expect(
      violationsOf('server/ClaudeHome.ts', "const load = createRequire('/');\nload('jose');"),
    ).toContain(`server/ClaudeHome.ts imports ${CREATE_REQUIRE}`);
  });
});
