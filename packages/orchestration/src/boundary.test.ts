// @effect-diagnostics nodeBuiltinImport:off - The checker reads the source tree from disk.
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { isBuiltin } from 'node:module';
import { dirname, join, posix, relative, resolve } from 'node:path';
import * as ts from 'typescript';
import { describe, expect, it } from 'vite-plus/test';

/**
 * Keeps the orchestration the orchestration: it names no harness (42.14, Linear CON-182).
 *
 * The host registers the harnesses and hands their drivers in, so no import of the orchestration
 * can reach a harness or a closed-source SDK by accident, through any chain. Every file of the
 * package is an entry point (`./*`), so every source file is walked: its own imports, and, through
 * each workspace package it imports, every file that package reaches in turn.
 *
 * - A source file imports, among packages, only what the orchestration builds on
 *   (`@consola/harness-core`, `@consola/conversation`, `effect` and its Node platform), the
 *   libraries its files use (`LIBRARIES`) and Node's builtins by their `node:` names: nothing of
 *   t3's copy (`vendor/t3code`), whose `contracts` and `shared` it holds what it uses of since
 *   42.54 (CON-222). Never a harness (`@consola/harness-*` but harness-core), the Claude Agent
 *   SDK or the Cursor SDK, and never test code.
 * - Test code (the tests, `testkit/`, `*.testkit.ts`, `src/testing/` and the `testing` entry) may
 *   also import the package's `devDependencies`, among them a harness's replay kit by its
 *   `testing` entry alone (`@consola/harness-claude/testing`), never its `server` or `client`.
 * - Through any chain from a source file, no file reached imports a harness or an SDK.
 * - Every Effect key starts with `@consola/orchestration/`.
 */

const SRC = import.meta.dirname;
const PACKAGE = resolve(SRC, '..');
const REPO = resolve(PACKAGE, '../..');
const KEY_PREFIX = '@consola/orchestration/';

/** What the orchestration builds on: the harness contract, the wire and Effect. */
const BUILDS_ON = [
  '@consola/harness-core',
  '@consola/conversation',
  'effect',
  '@effect/platform-node',
  '@effect/platform-node-shared',
];
/**
 * Libraries its files use: git's file finder (`@ff-labs/fff-node`), HTML entities for the
 * markdown it reads (`character-entities`, `-legacy`), Windows' process table (`ffi-rs`), and,
 * with what it holds of t3's `shared` (`src/shared/`), the markdown pipeline it reads a thread's
 * text with (`unified`, `remark-*`, `rehype-*`, `mdast-util-directive`, `micromark-*`,
 * `hast-util-sanitize`, `property-information`, and the syntax trees' types, `hast`, `mdast`
 * and `micromark-util-types`), a terminal's character widths (`get-east-asian-width`) and DPoP's
 * signatures (`@noble/curves`, `@noble/hashes`).
 */
const LIBRARIES = [
  '@ff-labs/fff-node',
  'character-entities',
  'character-entities-legacy',
  'ffi-rs',
  '@noble/curves',
  '@noble/hashes',
  'get-east-asian-width',
  'hast',
  'hast-util-sanitize',
  'mdast',
  'mdast-util-directive',
  'micromark-extension-directive',
  'micromark-util-character',
  'micromark-util-decode-string',
  'micromark-util-types',
  'property-information',
  'rehype-raw',
  'rehype-sanitize',
  'remark-breaks',
  'remark-cjk-friendly',
  'remark-cjk-friendly-gfm-strikethrough',
  'remark-gfm',
  'remark-parse',
  'remark-rehype',
  'unified',
];
/** What only test code may import besides: the test runners and the test-only workspace kits. */
const TEST_ONLY = [
  '@consola/harness-testing',
  'hast-util-to-html',
  '@consola/codex-protocol',
  '@effect/vitest',
  'vite-plus',
  'typescript',
];
/** Closed-source agent SDKs: never reached from the orchestration. */
const SDKS = new Set(['@anthropic-ai/claude-agent-sdk', '@cursor/sdk']);

const NON_LITERAL = '<non-literal specifier>';

const parse = (source: string, fileName: string): ts.SourceFile =>
  ts.createSourceFile(fileName, source, ts.ScriptTarget.Latest, true);

/**
 * Every module specifier a source file imports, however it spells it: `import`, `import type`,
 * `export … from`, `import x = require()`, `require()`, dynamic `import()`, `typeof import()` and
 * `new URL(…, import.meta.url)`. It reads the syntax tree, so comments and strings never count.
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
      if (callee.kind === ts.SyntaxKind.ImportKeyword || isRequire) {
        specifiers.push(literal(node.arguments[0]));
      }
    } else if (
      ts.isNewExpression(node) &&
      ts.isIdentifier(node.expression) &&
      node.expression.text === 'URL' &&
      node.arguments?.[1]?.getText(tree) === 'import.meta.url' &&
      node.arguments[0] !== undefined &&
      ts.isStringLiteralLike(node.arguments[0]) &&
      node.arguments[0].text.startsWith('.')
    ) {
      specifiers.push(node.arguments[0].text);
    }
    ts.forEachChild(node, visit);
  };
  visit(tree);
  return specifiers;
}

/**
 * The constructors whose first argument is an Effect key: a service, a reference, a tag, and the
 * middlewares of RPC and HTTP APIs. Spelled `X.Service<A>()("key", …)` (a class) or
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

const listed = (patterns: readonly string[], name: string): boolean =>
  patterns.some((pattern) =>
    pattern.endsWith('*') ? name.startsWith(pattern.slice(0, -1)) : pattern === name,
  );

/** A harness other than harness-core: what the orchestration never names in its source. */
const isHarness = (name: string): boolean =>
  name.startsWith('@consola/harness-') &&
  name !== '@consola/harness-core' &&
  name !== '@consola/harness-testing';

/** Whether `specifier` is one the orchestration's chains must never reach. */
const isRefusedEverywhere = (specifier: string): boolean => {
  const name = packageName(specifier);
  return SDKS.has(name) || isHarness(name);
};

/** Test code: the tests, the test kits, the setup files and the `testing` entry. */
function isTestCode(file: string): boolean {
  return (
    /\.test\.tsx?$/.test(file) ||
    /\.testkit\.ts$/.test(file) ||
    /(^|\/)testkit\//.test(file) ||
    file.startsWith('testing/') ||
    file === 'testing.ts'
  );
}

/**
 * Every way one file of the package (`file`, relative to `src/`) breaks the rule, as
 * `<file> imports <specifier>`. Nothing is read from disk, so a test can feed it any source.
 */
function violationsOf(file: string, source: string): string[] {
  const test = isTestCode(file);
  const broken = (specifier: string): boolean => {
    if (specifier === NON_LITERAL) return true;
    if (specifier.startsWith('.')) {
      if (test) return false;
      const target = posix.join(posix.dirname(file), specifier);
      return isTestCode(target);
    }
    if (isBuiltin(specifier)) return !specifier.startsWith('node:');
    const name = packageName(specifier);
    if (SDKS.has(name)) return true;
    if (isHarness(name)) {
      // A harness's replay kit, in test code alone; never its Node or client side.
      return !(test && specifier === `${name}/testing`);
    }
    if (listed([...BUILDS_ON, ...LIBRARIES], name)) return false;
    return !(test && listed(TEST_ONLY, name));
  };
  return importsOf(source, file)
    .filter(broken)
    .map((specifier) => `${file} imports ${specifier}`);
}

/** Every TypeScript file under `dir`, relative to it. */
function sourceFiles(dir: string, base = dir): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return entry.name === 'node_modules' ? [] : sourceFiles(path, base);
    return /\.tsx?$/.test(entry.name) && !entry.name.endsWith('.d.ts')
      ? [relative(base, path).split('\\').join('/')]
      : [];
  });
}

/** Each workspace package's folder, by its name. */
const WORKSPACE = new Map<string, string>(
  ['packages', 'apps'].flatMap((root) =>
    readdirSync(join(REPO, root), { withFileTypes: true }).flatMap((entry) => {
      const manifest = join(REPO, root, entry.name, 'package.json');
      if (!entry.isDirectory() || !existsSync(manifest)) return [];
      const { name } = JSON.parse(readFileSync(manifest, 'utf8')) as { name: string };
      return [[name, join(REPO, root, entry.name)] as const];
    }),
  ),
);

type ExportTarget = string | { readonly [condition: string]: ExportTarget } | null;

/** The file a condition map points at, for an import. */
function targetOf(value: ExportTarget): string | undefined {
  if (value === null) return undefined;
  if (typeof value === 'string') return value;
  return targetOf(value.import ?? value.default ?? value.types ?? null);
}

/** The file a workspace package's entry point names, read from its `exports`. */
function resolveWorkspace(specifier: string): string | undefined {
  const name = packageName(specifier);
  const folder = WORKSPACE.get(name);
  if (folder === undefined) return undefined;
  const manifest = JSON.parse(readFileSync(join(folder, 'package.json'), 'utf8')) as {
    exports?: Record<string, ExportTarget>;
    main?: string;
  };
  const subpath = specifier === name ? '.' : `.${specifier.slice(name.length)}`;
  const exports = manifest.exports ?? {};
  const exact = exports[subpath];
  if (exact !== undefined) {
    const target = targetOf(exact);
    return target === undefined ? undefined : join(folder, target);
  }
  for (const [pattern, value] of Object.entries(exports)) {
    const star = pattern.indexOf('*');
    if (star < 0) continue;
    const before = pattern.slice(0, star);
    const after = pattern.slice(star + 1);
    if (subpath.startsWith(before) && subpath.endsWith(after)) {
      const target = targetOf(value);
      if (target === undefined) return undefined;
      const middle = subpath.slice(before.length, subpath.length - after.length);
      return join(folder, target.replace('*', middle));
    }
  }
  return subpath === '.' && manifest.main !== undefined ? join(folder, manifest.main) : undefined;
}

function resolveRelative(from: string, specifier: string): string | undefined {
  const target = resolve(dirname(from), specifier);
  for (const candidate of [target, `${target}.ts`, `${target}.tsx`, join(target, 'index.ts')]) {
    if (existsSync(candidate) && statSync(candidate).isFile()) return candidate;
  }
  return undefined;
}

/**
 * Every chain from `start` that reaches an import the orchestration must never reach, as
 * `a → b → … imports <specifier>`: through its own files and every workspace package it imports,
 * each file once.
 */
function refusedChainsFrom(starts: readonly string[]): string[] {
  const parent = new Map<string, string | null>();
  const queue: string[] = [];
  for (const start of starts) {
    parent.set(start, null);
    queue.push(start);
  }
  const found: string[] = [];
  const chainOf = (file: string): string => {
    const chain: string[] = [];
    for (let at: string | null | undefined = file; at; at = parent.get(at)) {
      chain.unshift(relative(REPO, at));
    }
    return chain.join(' → ');
  };
  while (queue.length > 0) {
    const file = queue.shift() as string;
    if (!/\.[cm]?tsx?$/.test(file)) continue;
    for (const specifier of importsOf(readFileSync(file, 'utf8'), file)) {
      if (specifier === NON_LITERAL || isBuiltin(specifier)) continue;
      if (isRefusedEverywhere(specifier)) {
        found.push(`${chainOf(file)} imports ${specifier}`);
        continue;
      }
      const next = specifier.startsWith('.')
        ? resolveRelative(file, specifier)
        : resolveWorkspace(specifier);
      if (next !== undefined && !parent.has(next)) {
        parent.set(next, file);
        queue.push(next);
      }
    }
  }
  return found;
}

const FILES = sourceFiles(SRC);

describe('the orchestration names no harness', () => {
  it('every file keeps the rule', () => {
    const violations = FILES.flatMap((file) =>
      violationsOf(file, readFileSync(join(SRC, file), 'utf8')),
    );
    expect(violations).toEqual([]);
  });

  it('no chain from its source reaches a harness or an agent SDK', () => {
    const sources = FILES.filter((file) => !isTestCode(file)).map((file) => join(SRC, file));
    expect(sources.length).toBeGreaterThan(300);
    expect(refusedChainsFrom(sources)).toEqual([]);
  });

  it('walks a chain through a workspace package', () => {
    // harness-core's own Node side, which the orchestration imports, reaches no harness; a
    // harness's server entry is refused at once.
    expect(
      refusedChainsFrom([resolveWorkspace('@consola/harness-core/server/driver') as string]),
    ).toEqual([]);
    const claude = resolveWorkspace('@consola/harness-claude/server') as string;
    expect(refusedChainsFrom([claude]).some((chain) => chain.includes('claude-agent-sdk'))).toBe(
      true,
    );
  });

  it.each([
    ['provider/x.ts', '@consola/harness-core/server/driver', true],
    ['provider/x.ts', '@consola/conversation', true],
    ['provider/x.ts', '@t3tools/source-control-github/server/driver', false],
    ['provider/x.ts', 'node:path', true],
    ['provider/x.ts', 'path', false],
    ['provider/x.ts', '@consola/harness-claude/server', false],
    ['provider/x.ts', '@consola/harness-codex/client', false],
    ['provider/x.ts', '@consola/harness-claude/testing', false],
    ['provider/x.ts', '@consola/harness-cursor/server/CursorSdk', false],
    ['provider/x.ts', '@anthropic-ai/claude-agent-sdk', false],
    ['provider/x.ts', '@cursor/sdk', false],
    ['provider/x.ts', '@consola/harness-testing/replayGate', false],
    ['provider/x.ts', '@consola/acp-protocol/errors', false],
    ['provider/x.ts', '@consola/conversation-client/state/thread-stream', false],
    ['provider/x.ts', '@consola/host', false],
    ['provider/x.ts', './y.testkit.ts', false],
    ['provider/x.ts', '../orchestration-v2/testkit/ProviderReplayHarness.ts', false],
    ['provider/x.test.ts', '@consola/harness-claude/testing', true],
    ['provider/x.test.ts', '@consola/harness-claude/server', false],
    ['orchestration-v2/testkit/x.ts', '@consola/harness-codex/testing', true],
    ['orchestration-v2/testkit/x.ts', '@consola/harness-codex/server', false],
    ['orchestration-v2/testkit/x.ts', '@consola/harness-testing/replayGate', true],
    ['orchestration-v2/testkit/x.ts', '@cursor/sdk', false],
    ['orchestration-v2/x.test.ts', '@consola/conversation/orchestrationV2Projection', true],
    ['orchestration-v2/x.test.ts', '@consola/conversation-client/state/thread-stream', false],
  ])('%s importing %s is allowed: %s', (file, specifier, allowed) => {
    expect(violationsOf(file, `import x from '${specifier}';`)).toEqual(
      allowed ? [] : [`${file} imports ${specifier}`],
    );
  });

  it('reads every way a file imports', () => {
    const source = [
      "import a from 'a';",
      "import type { B } from 'b';",
      "export * from 'c';",
      "const d = await import('d');",
      "type E = typeof import('e');",
      "const f = require('f');",
      'const g = new URL("./g.ts", import.meta.url);',
      "// import h from 'h';",
    ].join('\n');
    expect(importsOf(source)).toEqual(['a', 'b', 'c', 'd', 'e', 'f', './g.ts']);
  });
});

describe('the package', () => {
  const manifest = JSON.parse(readFileSync(join(PACKAGE, 'package.json'), 'utf8')) as {
    name: string;
    private: boolean;
    license: string;
    dependencies: Record<string, string>;
    devDependencies: Record<string, string>;
  };

  it('is private, MIT, with t3 LICENSE', () => {
    expect(manifest.name).toBe('@consola/orchestration');
    expect(manifest.private).toBe(true);
    expect(manifest.license).toBe('MIT');
    expect(readFileSync(join(PACKAGE, 'LICENSE'), 'utf8')).toBe(
      readFileSync(join(REPO, 'vendor/t3code/LICENSE'), 'utf8'),
    );
  });

  it('depends on no harness but harness-core and on no agent SDK; replay kits only for tests', () => {
    const runtime = Object.keys(manifest.dependencies);
    expect(runtime.filter((name) => isHarness(name) || SDKS.has(name))).toEqual([]);
    expect(
      runtime.filter((name) => !listed([...BUILDS_ON, ...LIBRARIES], name)),
    ).toEqual([]);
    expect(Object.keys(manifest.devDependencies).filter((name) => SDKS.has(name))).toEqual([]);
  });

  it('declares every Effect key under its own name', () => {
    const keys = FILES.flatMap((file) =>
      effectKeysOf(readFileSync(join(SRC, file), 'utf8'), file).map((key) => `${file}: ${key}`),
    );
    expect(keys.length).toBeGreaterThan(100);
    expect(keys.filter((entry) => !entry.split(': ')[1]?.startsWith(KEY_PREFIX))).toEqual([]);
  });
});
