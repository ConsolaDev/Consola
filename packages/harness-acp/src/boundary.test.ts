// @effect-diagnostics nodeBuiltinImport:off - The checker reads the source tree from disk.
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { isBuiltin } from 'node:module';
import { join, posix } from 'node:path';
import * as ts from 'typescript';
import { describe, expect, it } from 'vite-plus/test';

/**
 * Keeps the package the shared adapter the ACP harnesses build on, and nothing more.
 *
 * Its source files (every file outside `testing/` that is not a test) are Node code a harness
 * runs. Among workspace packages they import only what every ACP harness already builds on:
 * `@consola/harness-core` (the contract and the helpers harnesses share), `@consola/conversation`
 * (the wire) and `@consola/acp-protocol` (the protocol's generated client), each by its name or an
 * entry point it exports. Beyond those, `effect`, `diff` and Node's builtins by their `node:`
 * names: no `@t3tools/*` package, nothing from `vendor/t3code` (the lifted server included), no
 * harness (the ACP ones build on this package, never the other way), no SDK. So Grok, Kiro, FX,
 * the ACP registry and Antigravity, each held to harness-core, the wire, acp-protocol and this
 * package by its own test, reach nothing through it that they could not import themselves.
 *
 * Every Effect key it declares starts with the package's name. Tests (and `testing/`, their setup)
 * may also import the package's `devDependencies`, and of the workspace's test kits only
 * `@consola/harness-testing` (the setup's `gitEnv.ts` reads its `gitRepositoryEnv`); no file,
 * tests included, leaves `src/`, and no source file imports test code.
 */

const SRC = import.meta.dirname;
const PACKAGE = '@consola/harness-acp';

/** The workspace packages any file may import, by their names or their entry points. */
const WORKSPACE_ALLOWED = [
  '@consola/acp-protocol',
  '@consola/conversation',
  '@consola/harness-core',
];
/** The workspace package tests and their setup may import besides, a devDependency. */
const WORKSPACE_ALLOWED_IN_TESTS = ['@consola/harness-testing'];
/** The other packages a source file may import, by their names or any module of theirs. */
const PACKAGES_ALLOWED = ['diff', 'effect'];
const WORKSPACE_PACKAGES = /^@(consola|t3tools)\//;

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
 * Whether a workspace specifier names a package in `allowed` by its name or an entry point it
 * exports (`@consola/harness-core/server/HostProcess`), never a path inside it.
 */
function isAllowedWorkspaceImport(specifier: string, allowed: readonly string[]): boolean {
  if (!allowed.includes(packageName(specifier))) return false;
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

  const broken = (specifier: string): boolean => {
    if (specifier === NON_LITERAL || specifier === CREATE_REQUIRE) return true;
    if (specifier.startsWith('.')) {
      const target = targetOf(file, specifier);
      if (target === '..' || target.startsWith('../')) return true; // leaves src/
      if (test) return false;
      return isTestCode(`${target}.ts`); // test code would load with what a harness runs
    }
    if (WORKSPACE_PACKAGES.test(specifier)) {
      const allowed = test
        ? [...WORKSPACE_ALLOWED, ...WORKSPACE_ALLOWED_IN_TESTS]
        : WORKSPACE_ALLOWED;
      return !isAllowedWorkspaceImport(specifier, allowed);
    }
    if (PACKAGES_ALLOWED.includes(packageName(specifier))) return false;
    if (specifier.startsWith('node:') && isBuiltin(specifier)) return false;
    if (test) return !isBuiltin(specifier) && !DEV_DEPENDENCIES.includes(packageName(specifier));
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

describe('the package is the shared ACP adapter, over harness-core, the wire and acp-protocol', () => {
  it('every source file keeps the rule', () => {
    const violations = sourceFiles().flatMap((file) =>
      violationsOf(file, readFileSync(join(SRC, file), 'utf8')),
    );
    expect(violations).toEqual([]);
  });

  it('the checker sees the sources, and the key the session runtime declares', () => {
    const files = sourceFiles().filter((file) => !isTestCode(file));
    expect(files).toEqual(
      expect.arrayContaining([
        'server/AcpSessionRuntime.ts',
        'server/adapter.ts',
        'server/clientPolicy.ts',
        'server/clientTerminals.ts',
        'server/elicitationForm.ts',
        'server/mcpOverAcpBridge.ts',
        'server/mcpResponsePayloads.ts',
        'server/nativeLogging.ts',
        'server/runtimeModel.ts',
        'server/sessionConfig.ts',
        'server/stderr.ts',
      ]),
    );
    const runtime = 'server/AcpSessionRuntime.ts';
    expect(effectKeysOf(readFileSync(join(SRC, runtime), 'utf8'), runtime)).toEqual([
      `${PACKAGE}/server/AcpSessionRuntime`,
    ]);
  });

  it('is private, MIT with t3 notice, and depends on harness-core, the wire, acp-protocol, effect and diff alone', () => {
    expect(packageJson.name).toBe(PACKAGE);
    expect(packageJson.private).toBe(true);
    expect(packageJson.license).toBe('MIT');
    expect(readFileSync(join(SRC, '..', 'LICENSE'), 'utf8')).toMatch(
      /^MIT License\n\nCopyright \(c\) 2026 T3 Tools Inc\.\n/,
    );
    expect(Object.keys(packageJson.dependencies ?? {}).sort()).toEqual(
      [...WORKSPACE_ALLOWED, ...PACKAGES_ALLOWED].sort(),
    );
  });

  it('exports only server source files that exist, none of them test code, and no root', () => {
    expect(Object.keys(packageJson.exports)).not.toContain('.');
    for (const [entry, target] of Object.entries(packageJson.exports)) {
      expect(target.types, entry).toBe(target.import);
      expect(target.import, entry).toMatch(/^\.\/src\/server\/.+\.ts$/);
      const file = target.import.slice('./src/'.length);
      expect(isTestCode(file), entry).toBe(false);
      expect(existsSync(join(SRC, file)), entry).toBe(true);
      expect(entry, entry).toBe(`./${file.replace(SOURCE_EXTENSION, '')}`);
    }
  });

  it.each([
    ['import type', "import type { Query } from '@anthropic-ai/claude-agent-sdk';"],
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
    expect(violationsOf('server/adapter.ts', source)).toEqual([
      `server/adapter.ts imports ${specifier}`,
    ]);
  });

  it('the checker ignores imports in comments and strings', () => {
    const source = "// import x from 'jose';\nconst a = \"import x from 'jose'\";";
    expect(violationsOf('server/adapter.ts', source)).toEqual([]);
  });

  it.each([
    // Source files: what every ACP harness builds on, effect, diff and Node's builtins.
    ['server/adapter.ts', '@consola/harness-core', true],
    ['server/adapter.ts', '@consola/harness-core/server/ProviderAdapter', true],
    ['server/adapter.ts', '@consola/harness-core/shared/toolActivity', true],
    ['server/adapter.ts', '@consola/conversation', true],
    ['server/AcpSessionRuntime.ts', '@consola/acp-protocol/client', true],
    ['server/runtimeModel.ts', '@consola/acp-protocol/schema-v1', true],
    ['server/adapter.ts', 'effect/Effect', true],
    ['server/adapter.ts', 'diff', true],
    ['server/clientPolicy.ts', 'node:fs', true],
    ['server/clientPolicy.ts', 'fs', false],
    ['server/mcpOverAcpBridge.ts', './mcpResponsePayloads.ts', true],
    // Never t3's copy, the lifted server, a harness, another workspace package, a path inside an
    // allowed one, a package only tests use, or an SDK.
    ['server/adapter.ts', '@t3tools/contracts', false],
    ['server/mcpOverAcpBridge.ts', '@t3tools/shared/mcpResponsePayloads', false],
    ['server/adapter.ts', '@t3tools/provider-acp-registry/server', false],
    ['server/adapter.ts', '@consola/harness-grok/server', false],
    ['server/adapter.ts', '@consola/harness-antigravity/server', false],
    ['server/adapter.ts', '@consola/codex-protocol/client', false],
    ['server/adapter.ts', '@consola/host', false],
    ['server/adapter.ts', '@consola/harness-testing/fakeCli', false],
    ['server/adapter.ts', '@consola/harness-core/src/index.ts', false],
    ['server/adapter.ts', '@consola/acp-protocol/src/client.ts', false],
    [
      'server/adapter.ts',
      '../../../vendor/t3code/apps/server/src/provider/acp/AntigravityProtocol.ts',
      false,
    ],
    ['server/adapter.ts', '@effect/platform-node/NodeServices', false],
    ['server/adapter.ts', '@anthropic-ai/claude-agent-sdk', false],
    ['server/adapter.ts', 'vite-plus/test', false],
    // No source file loads test code.
    ['server/adapter.ts', './adapter.test.ts', false],
    ['server/adapter.ts', '../testing/providerEnv.ts', false],
    // Tests and their setup: the package's devDependencies too, and harness-testing.
    ['server/adapter.test.ts', 'vite-plus/test', true],
    ['server/clientPolicy.test.ts', '@effect/vitest', true],
    ['server/clientPolicy.test.ts', '@effect/platform-node/NodeServices', true],
    ['server/clientTerminals.test.ts', 'node:os', true],
    ['server/clientTerminals.test.ts', '@consola/harness-testing/fakeCli', true],
    ['testing/longTempDir.ts', '@consola/harness-core/server/HostProcess', true],
    ['testing/gitEnv.ts', '@consola/harness-testing/gitRepositoryEnv', true],
    ['testing/gitEnv.ts', '@consola/harness-testing/src/gitRepositoryEnv.ts', false],
    ['testing/gitEnv.ts', '@t3tools/shared/testing/gitRepositoryEnv', false],
    ['server/adapter.test.ts', 'jose', false],
    ['server/adapter.test.ts', '@t3tools/shared', false],
    ['server/adapter.test.ts', '@consola/harness-grok/server', false],
    ['server/adapter.test.ts', '../../../host/src/testing/machine.ts', false],
  ])('%s importing %s is allowed: %s', (file, specifier, allowed) => {
    expect(violationsOf(file, `import x from '${specifier}';`)).toEqual(
      allowed ? [] : [`${file} imports ${specifier}`],
    );
  });

  it('the checker refuses a key outside the package, and one it cannot read', () => {
    const file = 'server/AcpSessionRuntime.ts';
    expect(
      violationsOf(
        file,
        'class S extends Context.Service<S, 1>()("@t3tools/provider-acp/server/AcpSessionRuntime") {}',
      ),
    ).toEqual([`${file} declares the key @t3tools/provider-acp/server/AcpSessionRuntime`]);
    expect(
      violationsOf(file, `class S extends Context.Service<S, 1>()("${PACKAGE}/server/S") {}`),
    ).toEqual([]);
    expect(violationsOf(file, 'class S extends Context.Service<S, 1>()(key) {}')).toEqual([
      `${file} declares the key ${NON_LITERAL}`,
    ]);
  });

  it('the checker refuses an import it cannot read', () => {
    expect(violationsOf('server/adapter.ts', 'const loaded = await import(name);')).toEqual([
      `server/adapter.ts imports ${NON_LITERAL}`,
    ]);
    expect(
      violationsOf('server/adapter.ts', "const load = createRequire('/');\nload('jose');"),
    ).toContain(`server/adapter.ts imports ${CREATE_REQUIRE}`);
  });
});
