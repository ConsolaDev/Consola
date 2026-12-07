// @effect-diagnostics nodeBuiltinImport:off - The checker reads the source tree from disk.
import { existsSync, readdirSync, readFileSync, realpathSync } from 'node:fs';
import { isBuiltin } from 'node:module';
import { dirname, join, relative, resolve } from 'node:path';
import * as ts from 'typescript';
import { describe, expect, it } from 'vite-plus/test';

/**
 * Keeps the package a view that loads in a browser and opens no connection: the desktop's
 * renderer and cloud-web's `ui` mount it, and cloud-web's `ui` may never touch a socket. Among
 * packages, a source file imports only:
 *
 * - `@consola/conversation`, the wire, any entry point (a contract that does no I/O);
 * - `@consola/conversation-client`'s entry points, but not those that reach a host
 *   (`REFUSED_CLIENT_ENTRIES`: the connection, the host's routes before the socket, the RPC
 *   session), nor its tests; and, of the rest, a value import only of an entry whose files never
 *   reach the socket client (`SOCKET_CODE`: `state/thread`, `state/conversation`,
 *   `state/mcp-apps` and `operations` do, so the view may name their types, `import type`, and
 *   nothing else);
 * - `@consola/harness-core`'s contract side (its root, `client`, `modelShortName` and
 *   `shared/…`), and each harness's client side (`client`, `settings`), never a `server` or
 *   `testing` entry, nor anything of `@consola/harness-testing`;
 * - the view libraries in `VIEW_LIBRARIES` (React, Radix Themes, the Markdown pipeline, the
 *   virtualizer, the highlighter).
 *
 * So nothing of `orchestration`, the host or the runner, no `node:` builtin and no SDK. A file
 * names no global that reaches the network, storage or another page (`MACHINE_GLOBALS`), never
 * sets HTML from a string (`HTML_SINKS`), but the clipboard, which one file writes to
 * (`CLIPBOARD_FILE`) and none reads, and a link that opens apart from the page says
 * `rel="noopener noreferrer"`.
 * What each entry point reaches keeps the rule and holds no test code (`*.test.*`, `testing/`).
 * Tests and `testing/` may reach the machine and the package's `devDependencies`.
 */

const SRC = import.meta.dirname;
const PACKAGE_DIR = dirname(SRC);
const manifest = JSON.parse(readFileSync(join(PACKAGE_DIR, 'package.json'), 'utf8')) as {
  license?: string;
  exports: Record<string, string | { import: string }>;
  dependencies?: Record<string, string>;
  peerDependencies?: Record<string, string>;
};

/** The libraries a view is made of. Each loads in a browser and does no I/O of its own. */
const VIEW_LIBRARIES = new Set([
  'react',
  '@radix-ui/themes',
  'react-markdown',
  'remark-gfm',
  'rehype-raw',
  'rehype-sanitize',
  '@tanstack/react-virtual',
  // Colours code: a tokenizer, its regex engine over the page's own RegExp, and the grammars.
  '@shikijs/primitive',
  '@shikijs/engine-javascript',
  '@shikijs/langs',
  // Types only: the Markdown tree's shapes.
  'hast',
]);

/** `conversation-client`'s entry points that reach a host. The view is handed what they give. */
const REFUSED_CLIENT_ENTRIES = new Set(['connection', 'authorization', 'rpc']);

/** `conversation-client`'s folders that hold the socket client: the host's routes, the socket, RPC. */
const SOCKET_CODE = /^src\/(connection|rpc|authorization)\//;
const CLIENT_DIR = realpathSync(
  join(PACKAGE_DIR, 'node_modules', '@consola', 'conversation-client'),
);
const clientExports = (
  JSON.parse(readFileSync(join(CLIENT_DIR, 'package.json'), 'utf8')) as {
    exports: Record<string, string | { import: string }>;
  }
).exports;

const HARNESS_CORE_CONTRACT = new Set(['', 'client', 'modelShortName']);
const HARNESS_CLIENT_ENTRIES = new Set(['client', 'settings']);

/** Globals that reach the network, storage, another page or another thread. */
const MACHINE_GLOBALS = new Set([
  'fetch',
  'XMLHttpRequest',
  'WebSocket',
  'EventSource',
  'WebTransport',
  'RTCPeerConnection',
  'Image',
  'Audio',
  'navigator',
  'open',
  'postMessage',
  'BroadcastChannel',
  'Worker',
  'SharedWorker',
  'localStorage',
  'sessionStorage',
  'indexedDB',
  'caches',
  'cookieStore',
  'document',
  'window',
  'globalThis',
  'self',
  'importScripts',
  'eval',
  'location',
  'history',
  'parent',
  'top',
  'opener',
  'FontFace',
]);

/** Ways to set HTML from a string, which would skip the allowlist. */
const HTML_SINKS = new Set([
  'dangerouslySetInnerHTML',
  'innerHTML',
  'outerHTML',
  'insertAdjacentHTML',
  'srcdoc',
  'createContextualFragment',
]);

/** The one file that reaches the clipboard, to write what a person pressed a button to copy. */
const CLIPBOARD_FILE = 'copy/useCopy.ts';

const isTest = (file: string) => /\.test\.tsx?$/.test(file) || file.split('/').includes('testing');

function walk(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return walk(path);
    return /\.tsx?$/.test(entry.name) ? [path] : [];
  });
}

const sourceFiles = walk(SRC)
  .map((file) => relative(SRC, file))
  .filter((file) => !isTest(file));

interface Import {
  readonly specifier: string;
  /** `import type` or `export type`: erased, it loads nothing. */
  readonly typeOnly: boolean;
}

interface Reading {
  readonly imports: readonly Import[];
  readonly specifiers: readonly string[];
  readonly globals: readonly string[];
  readonly sinks: readonly string[];
  readonly unsafeLinks: number;
}

/** What the file at `path` imports, and what it names. */
function readAt(path: string): Reading {
  const text = readFileSync(path, 'utf8');
  const source = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const imports: Import[] = [];
  const globals: string[] = [];
  const sinks: string[] = [];
  let unsafeLinks = 0;
  const visit = (node: ts.Node): void => {
    if (
      (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) &&
      node.moduleSpecifier !== undefined &&
      ts.isStringLiteral(node.moduleSpecifier)
    ) {
      // Only a whole declaration marked `type` is erased; `import { type A }` may still load.
      const typeOnly = ts.isImportDeclaration(node)
        ? node.importClause?.isTypeOnly === true
        : node.isTypeOnly;
      imports.push({ specifier: node.moduleSpecifier.text, typeOnly });
    }
    if (
      ts.isCallExpression(node) &&
      (node.expression.kind === ts.SyntaxKind.ImportKeyword ||
        (ts.isIdentifier(node.expression) && node.expression.text === 'require'))
    ) {
      const [argument] = node.arguments;
      imports.push({
        specifier:
          argument !== undefined && ts.isStringLiteral(argument) ? argument.text : '<dynamic>',
        typeOnly: false,
      });
    }
    if (ts.isIdentifier(node)) {
      const { parent } = node;
      const isPropertyName =
        (ts.isPropertyAccessExpression(parent) && parent.name === node) ||
        (ts.isPropertyAssignment(parent) && parent.name === node) ||
        ts.isJsxAttribute(parent) ||
        (ts.isPropertySignature(parent) && parent.name === node) ||
        (ts.isBindingElement(parent) && parent.propertyName === node);
      if (MACHINE_GLOBALS.has(node.text) && !isPropertyName) globals.push(node.text);
      if (HTML_SINKS.has(node.text)) sinks.push(node.text);
    }
    if (ts.isJsxAttribute(node) && ts.isIdentifier(node.name) && HTML_SINKS.has(node.name.text)) {
      sinks.push(node.name.text);
    }
    if (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) {
      const attributes = new Map<string, string | true>();
      for (const attribute of node.attributes.properties) {
        if (!ts.isJsxAttribute(attribute) || !ts.isIdentifier(attribute.name)) continue;
        const { initializer } = attribute;
        attributes.set(
          attribute.name.text,
          initializer !== undefined && ts.isStringLiteral(initializer) ? initializer.text : true,
        );
      }
      if (attributes.has('target')) {
        const rel = attributes.get('rel');
        if (typeof rel !== 'string' || !rel.includes('noopener') || !rel.includes('noreferrer')) {
          unsafeLinks += 1;
        }
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return {
    imports,
    specifiers: imports.map((each) => each.specifier),
    globals,
    sinks,
    unsafeLinks,
  };
}

const read = (file: string): Reading => readAt(join(SRC, file));

/**
 * The first file of `conversation-client`'s socket client that its entry `entry` loads, through
 * value imports, or null when it loads none.
 */
function socketCodeReachedFrom(entry: string): string | null {
  const target = clientExports[`./${entry}`];
  if (target === undefined) return `no entry ./${entry}`;
  const pending = [
    relative(CLIENT_DIR, join(CLIENT_DIR, typeof target === 'string' ? target : target.import)),
  ];
  const seen = new Set<string>();
  while (pending.length > 0) {
    const file = pending.pop() ?? '';
    if (seen.has(file)) continue;
    seen.add(file);
    if (SOCKET_CODE.test(file)) return file;
    for (const { specifier, typeOnly } of readAt(join(CLIENT_DIR, file)).imports) {
      if (typeOnly || !specifier.startsWith('.')) continue;
      pending.push(relative(CLIENT_DIR, resolve(CLIENT_DIR, dirname(file), specifier)));
    }
  }
  return null;
}

/**
 * Why `specifier`, imported by source file `file` (by `import type` when `typeOnly`), breaks the
 * rule, or null when it keeps it.
 */
function refusal(file: string, specifier: string, typeOnly = false): string | null {
  if (specifier.startsWith('.')) {
    const target = relative(SRC, resolve(SRC, dirname(file), specifier));
    if (target.startsWith('..')) return 'leaves src/';
    if (isTest(target)) return 'reaches test code';
    return null;
  }
  if (isBuiltin(specifier)) return 'is a Node builtin';
  if (specifier === '@consola/conversation' || specifier.startsWith('@consola/conversation/')) {
    return null;
  }
  const client = /^@consola\/conversation-client\/(.+)$/.exec(specifier);
  if (client !== null) {
    const entry = client[1] ?? '';
    if (REFUSED_CLIENT_ENTRIES.has(entry.split('/')[0] ?? '')) return 'reaches a host';
    if (entry.includes('testing')) return 'is test code';
    if (typeOnly) return null;
    const reached = socketCodeReachedFrom(entry);
    return reached === null ? null : `loads the socket client (${reached}); import its types only`;
  }
  const harness = /^@consola\/(harness-[a-z0-9-]+)(?:\/(.*))?$/.exec(specifier);
  if (harness !== null) {
    const [, name = '', entry = ''] = harness;
    if (name === 'harness-core') {
      return HARNESS_CORE_CONTRACT.has(entry) || entry.startsWith('shared/')
        ? null
        : "is harness-core's Node side";
    }
    if (name === 'harness-testing') return 'is test code';
    return HARNESS_CLIENT_ENTRIES.has(entry) ? null : "is a harness's Node side";
  }
  const packageName = specifier.startsWith('@')
    ? specifier.split('/').slice(0, 2).join('/')
    : (specifier.split('/')[0] ?? specifier);
  if (VIEW_LIBRARIES.has(packageName)) return null;
  return 'is not one of the packages a view may import';
}

describe("conversation-ui's boundary", () => {
  it('has source files to check', () => {
    expect(sourceFiles).toContain('index.ts');
    expect(sourceFiles.length).toBeGreaterThan(8);
  });

  it('imports only the wire, the client side of the client and harnesses, and view libraries', () => {
    const problems = sourceFiles.flatMap((file) =>
      read(file).imports.flatMap(({ specifier, typeOnly }) => {
        const why = refusal(file, specifier, typeOnly);
        return why === null ? [] : [`${file} imports ${specifier}: it ${why}`];
      }),
    );
    expect(problems).toEqual([]);
  });

  it("refuses a value import of the client's entries that load its socket client, not their types", () => {
    for (const entry of ['state/thread', 'state/conversation', 'state/mcp-apps', 'operations']) {
      const specifier = `@consola/conversation-client/${entry}`;
      expect(refusal('index.ts', specifier), specifier).toMatch(/loads the socket client/);
      expect(refusal('index.ts', specifier, true), specifier).toBeNull();
    }
    for (const entry of ['work-log/item-detail', 'work-log/presentation', 'state/thread-stream']) {
      expect(refusal('index.ts', `@consola/conversation-client/${entry}`), entry).toBeNull();
    }
  });

  it('refuses what would reach a server or a host', () => {
    for (const specifier of [
      '@consola/orchestration',
      '@consola/host',
      '@consola/runner',
      '@consola/harness-claude/server',
      '@consola/harness-codex/testing',
      '@consola/harness-core/server/AgentScope',
      '@consola/harness-testing',
      '@consola/conversation-client/connection',
      '@consola/conversation-client/rpc',
      '@anthropic-ai/claude-agent-sdk',
      '@cursor/sdk',
      'node:fs',
      'fs',
      'effect/socket/Socket',
      '../../../apps/runner/src/index.ts',
    ]) {
      expect(refusal('index.ts', specifier), specifier).not.toBeNull();
    }
  });

  it('names no global that reaches the network, storage or another page', () => {
    const problems = sourceFiles.flatMap((file) =>
      read(file)
        .globals.filter((name) => !(file === CLIPBOARD_FILE && name === 'navigator'))
        .map((name) => `${file} names ${name}`),
    );
    expect(problems).toEqual([]);
  });

  it('writes to the clipboard from one file, and reads it nowhere', () => {
    const text = readFileSync(join(SRC, CLIPBOARD_FILE), 'utf8');
    const uses = text.match(/\bnavigator\b[\w.?]*/g) ?? [];
    expect(uses).toEqual(['navigator.clipboard.writeText']);
    const readers = sourceFiles.filter((file) =>
      /\.(readText|read)\(\)|ClipboardItem|execCommand/.test(readFileSync(join(SRC, file), 'utf8')),
    );
    expect(readers).toEqual([]);
  });

  // An MCP app's frame is the one place the view reaches another page: its window, to hear the
  // messages its own document sends (`apps/McpAppFrame.tsx`, through `conversation-client`'s
  // document link, which answers over the document's port alone). Nothing else names a frame's
  // window or document, or the page's window through an element.
  it("reaches another page's window only from an MCP app's frame", () => {
    const FRAME_FILES = new Set(['apps/McpAppFrame.tsx']);
    const FRAME_MEMBERS = /\b(contentWindow|contentDocument|defaultView)\b/;
    const problems = sourceFiles.flatMap((file) =>
      !FRAME_FILES.has(file) && FRAME_MEMBERS.test(readFileSync(join(SRC, file), 'utf8'))
        ? [`${file} reaches another page's window`]
        : [],
    );
    expect(problems).toEqual([]);
  });

  it('never sets HTML from a string', () => {
    const problems = sourceFiles.flatMap((file) =>
      read(file).sinks.map((name) => `${file} uses ${name}`),
    );
    expect(problems).toEqual([]);
  });

  it('opens every link apart from the page with rel="noopener noreferrer"', () => {
    const problems = sourceFiles.flatMap((file) => {
      const count = read(file).unsafeLinks;
      return count === 0 ? [] : [`${file}: ${count} link(s) with a target and no rel`];
    });
    expect(problems).toEqual([]);
  });

  it('points every entry point at a source file, and walks only source files from each', () => {
    const reached = new Set<string>();
    const pending: string[] = [];
    for (const [entry, target] of Object.entries(manifest.exports)) {
      const path = typeof target === 'string' ? target : target.import;
      expect(existsSync(join(PACKAGE_DIR, path)), entry).toBe(true);
      if (/\.tsx?$/.test(path)) pending.push(relative(SRC, join(PACKAGE_DIR, path)));
    }
    while (pending.length > 0) {
      const file = pending.pop() ?? '';
      if (reached.has(file)) continue;
      reached.add(file);
      expect(isTest(file), file).toBe(false);
      for (const specifier of read(file).specifiers) {
        if (!specifier.startsWith('.')) continue;
        pending.push(relative(SRC, resolve(SRC, dirname(file), specifier)));
      }
    }
    expect(reached.size).toBeGreaterThan(8);
  });

  it('is AGPL, and depends on the wire, the client, harness-core and view libraries alone', () => {
    expect(manifest.license).toBe('AGPL-3.0-only');
    const allowed = (name: string) =>
      name === '@consola/conversation' ||
      name === '@consola/conversation-client' ||
      /^@consola\/harness-(?!testing$)[a-z0-9-]+$/.test(name) ||
      VIEW_LIBRARIES.has(name);
    expect(Object.keys(manifest.dependencies ?? {}).filter((name) => !allowed(name))).toEqual([]);
    expect(Object.keys(manifest.peerDependencies ?? {}).sort()).toEqual([
      '@radix-ui/themes',
      'react',
      'react-dom',
    ]);
  });
});
