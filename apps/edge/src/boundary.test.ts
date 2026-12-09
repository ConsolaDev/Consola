import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import * as ts from 'typescript';
import { describe, expect, it } from 'vitest';

/**
 * Keeps the edge a Worker: `AGENTS.md`, "Boundaries".
 *
 * - The Worker's source imports nothing but its own files. No package and no `node:` builtin
 *   reaches the bundle: no SDK, no `@consola/logging` (Node's), and none of another app's code.
 * - It refers to no global only Node has, since Node's types are in the program for the tests.
 * - Only `index.ts`, the entry, reaches the network and the clock (`fetch`, `Date`), so every
 *   route runs in the tests with the fakes `edge.ts` is handed. Only `log.ts` writes to the
 *   console.
 * - Tests import the Worker's files, `vitest`, `typescript`, Node's builtins and their own kit
 *   (`testing/`); the front door's test alone imports cloud-web's source, by path, for the rules
 *   it holds the Worker to.
 */

const SRC = import.meta.dirname;

const NODE_GLOBALS = [
  'process',
  'require',
  'module',
  'Buffer',
  'global',
  '__dirname',
  '__filename',
];
const ENTRY_ONLY = ['fetch', 'Date'];
const LOG_ONLY = ['console'];
const CLOUD_WEB_RULES = '../../cloud-web/src/domain/contentSecurity.ts';

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return sourceFiles(path);
    return entry.name.endsWith('.ts') ? [path] : [];
  });
}

type Facts = { imports: string[]; globals: Set<string> };

/**
 * Every module a file imports, and every identifier it writes that names a watched global: any
 * that is not a property's name. A file that names a local after one counts as using it, so none
 * does.
 */
function factsOf(path: string): Facts {
  const source = ts.createSourceFile(
    path,
    readFileSync(path, 'utf8'),
    ts.ScriptTarget.Latest,
    true,
  );
  const imports: string[] = [];
  const globals = new Set<string>();
  const watched = new Set([...NODE_GLOBALS, ...ENTRY_ONLY, ...LOG_ONLY]);
  const visit = (node: ts.Node) => {
    if (
      (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) &&
      node.moduleSpecifier !== undefined &&
      ts.isStringLiteral(node.moduleSpecifier)
    ) {
      imports.push(node.moduleSpecifier.text);
    }
    if (
      ts.isCallExpression(node) &&
      node.expression.kind === ts.SyntaxKind.ImportKeyword &&
      node.arguments[0] !== undefined &&
      ts.isStringLiteral(node.arguments[0])
    ) {
      imports.push(node.arguments[0].text);
    }
    if (ts.isIdentifier(node) && watched.has(node.text)) {
      const parent = node.parent;
      const isProperty =
        (ts.isPropertyAccessExpression(parent) && parent.name === node) ||
        (ts.isPropertyAssignment(parent) && parent.name === node) ||
        ts.isShorthandPropertyAssignment(parent) ||
        (ts.isPropertySignature(parent) && parent.name === node) ||
        (ts.isMethodDeclaration(parent) && parent.name === node) ||
        (ts.isMethodSignature(parent) && parent.name === node) ||
        (ts.isPropertyDeclaration(parent) && parent.name === node) ||
        ts.isTypeReferenceNode(parent);
      if (!isProperty) globals.add(node.text);
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return { imports, globals };
}

const files = sourceFiles(SRC).map((path) => ({
  path,
  name: relative(SRC, path),
  ...factsOf(path),
}));
const isTest = (name: string) => name.endsWith('.test.ts') || name.startsWith('testing/');
const worker = files.filter((file) => !isTest(file.name));
const tests = files.filter((file) => isTest(file.name));

describe("the edge's boundaries", () => {
  it('finds the files it holds', () => {
    expect(worker.map((file) => file.name).sort()).toEqual(
      ['edge.ts', 'googleToken.ts', 'index.ts', 'log.ts', 'settings.ts'].sort(),
    );
  });

  it("imports nothing into the Worker but the Worker's own files", () => {
    for (const file of worker) {
      for (const specifier of file.imports) {
        expect(specifier, `${file.name} imports ${specifier}`).toMatch(/^\.\/[\w.]+\.ts$/);
        expect(isTest(specifier.slice(2)), `${file.name} imports ${specifier}`).toBe(false);
      }
    }
  });

  it('refers to no global only Node has', () => {
    for (const file of worker) {
      for (const name of NODE_GLOBALS) {
        expect(file.globals.has(name), `${file.name} refers to ${name}`).toBe(false);
      }
    }
  });

  it('reaches the network and the clock only from its entry, and the console only from the log', () => {
    for (const file of worker) {
      for (const name of ENTRY_ONLY) {
        expect(file.globals.has(name) && file.name !== 'index.ts', `${file.name}: ${name}`).toBe(
          false,
        );
      }
      for (const name of LOG_ONLY) {
        expect(file.globals.has(name) && file.name !== 'log.ts', `${file.name}: ${name}`).toBe(
          false,
        );
      }
    }
    expect(files.find((file) => file.name === 'index.ts')?.globals.has('fetch')).toBe(true);
  });

  it("lets tests import their kit and tools, and cloud-web's rules in the front door's test alone", () => {
    for (const file of tests) {
      for (const specifier of file.imports) {
        const allowed =
          /^\.\.?\/[\w./]+\.ts$/.test(specifier) && !specifier.startsWith('../../')
            ? true
            : specifier === CLOUD_WEB_RULES
              ? file.name === 'frontDoor.test.ts'
              : ['vitest', 'typescript'].includes(specifier) || specifier.startsWith('node:');
        expect(allowed, `${file.name} imports ${specifier}`).toBe(true);
      }
    }
  });
});
