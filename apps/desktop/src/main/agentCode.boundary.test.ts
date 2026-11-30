import * as fs from 'node:fs';
import * as path from 'node:path';
import { pathToFileURL } from 'node:url';
import * as ts from 'typescript';
import { describe, expect, it } from 'vitest';

/**
 * Desktop main reaches the closed-source agent SDKs only through the machine host, which it starts
 * as a process from the stage the installer carries beside it (`tools/closed-source-sdks.mjs`
 * lists every place an SDK may go). So nothing main, the preload or their shared code hold imports
 * an SDK, a harness, the orchestration or the host (a test may read the host's pure request rules),
 * and the desktop's `dependencies`, which electron-builder packs into the app, name none of them.
 * The renderer, a browser bundle, imports nothing its build's guard would refuse
 * (`browserImportRefusal`), which says the same before any build runs.
 */

const DESKTOP = path.resolve(__dirname, '../..');
const RULES = path.resolve(DESKTOP, '../../tools/closed-source-sdks.mjs');

type Rules = {
  sdkOfSpecifier(specifier: string): string | null;
  sdkOfPackage(name: string): string | null;
  browserImportRefusal(source: string): string | null;
};
const rules = async (): Promise<Rules> => (await import(pathToFileURL(RULES).href)) as Rules;

/** Agent code main never imports: every harness, the orchestration and the host. */
const AGENT_PACKAGE = /^@consola\/(harness-[a-z0-9-]+|orchestration|host)(\/|$)/;
/** The host's pure rules for main's requests, which main's tests check their own words against. */
const HOST_RULES_FOR_TESTS = /^@consola\/host\/src\/machine\/core\//;

const isTest = (file: string): boolean => /\.test\.tsx?$/.test(file) || file.includes('/testing/');

/** Every module specifier a file loads or names: imports, exports, `import()` and `require()`. */
function specifiersOf(file: string, source: string): string[] {
  const tree = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true);
  const found: string[] = [];
  const add = (node: ts.Node | undefined): void => {
    if (node !== undefined && ts.isStringLiteralLike(node)) found.push(node.text);
  };
  const visit = (node: ts.Node): void => {
    if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) add(node.moduleSpecifier);
    else if (
      ts.isImportEqualsDeclaration(node) &&
      ts.isExternalModuleReference(node.moduleReference)
    ) {
      add(node.moduleReference.expression);
    } else if (
      ts.isCallExpression(node) &&
      (node.expression.kind === ts.SyntaxKind.ImportKeyword ||
        (ts.isIdentifier(node.expression) && node.expression.text === 'require'))
    ) {
      add(node.arguments[0]);
    } else if (ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument)) {
      add(node.argument.literal);
    }
    ts.forEachChild(node, visit);
  };
  visit(tree);
  return found;
}

function sourcesUnder(folder: string): string[] {
  return fs
    .readdirSync(path.join(DESKTOP, folder), { recursive: true, encoding: 'utf8' })
    .filter((file) => /\.(c|m)?[jt]sx?$/.test(file) && !file.endsWith('.d.ts'))
    .map((file) => path.join(folder, file).split(path.sep).join('/'));
}

/** What a file of main, the preload or their shared code imports that it may not. */
async function mainRefusals(file: string, source: string): Promise<string[]> {
  const { sdkOfSpecifier } = await rules();
  return specifiersOf(file, source).flatMap((specifier) => {
    if (sdkOfSpecifier(specifier) !== null) return [`${file} imports ${specifier}`];
    if (!AGENT_PACKAGE.test(specifier)) return [];
    if (isTest(file) && HOST_RULES_FOR_TESTS.test(specifier)) return [];
    return [`${file} imports ${specifier}`];
  });
}

describe('desktop main and the agent code it runs', () => {
  it('imports no SDK, harness, orchestration or host from main, the preload or their shared code', async () => {
    const files = ['src/main', 'src/preload', 'src/shared'].flatMap(sourcesUnder);
    expect(files.length).toBeGreaterThan(100);
    const refused: string[] = [];
    for (const file of files) {
      refused.push(
        ...(await mainRefusals(file, fs.readFileSync(path.join(DESKTOP, file), 'utf8'))),
      );
    }
    expect(refused).toEqual([]);
  });

  it('packs none of them: the desktop depends on no SDK, harness, orchestration or host', async () => {
    const { sdkOfPackage } = await rules();
    const manifest = JSON.parse(
      fs.readFileSync(path.join(DESKTOP, 'package.json'), 'utf8'),
    ) as Record<string, Record<string, string> | undefined>;
    const packed = ['dependencies', 'optionalDependencies', 'peerDependencies'].flatMap((field) =>
      Object.keys(manifest[field] ?? {}).map((name) => `${field}: ${name}`),
    );
    expect(packed.length).toBeGreaterThan(0);
    expect(
      packed.filter((entry) => {
        const name = entry.slice(entry.indexOf(': ') + 2);
        return sdkOfPackage(name) !== null || AGENT_PACKAGE.test(name);
      }),
    ).toEqual([]);
  });

  it('imports nothing into the renderer that its build would refuse', async () => {
    const { browserImportRefusal } = await rules();
    const files = sourcesUnder('src/renderer').filter((file) => !isTest(file));
    expect(files.length).toBeGreaterThan(100);
    const refused = files.flatMap((file) =>
      specifiersOf(file, fs.readFileSync(path.join(DESKTOP, file), 'utf8'))
        .map((specifier) => [specifier, browserImportRefusal(specifier)] as const)
        .filter(([, why]) => why !== null)
        .map(([specifier, why]) => `${file} imports ${specifier}, ${why}`),
    );
    expect(refused).toEqual([]);
  });

  it.each([
    ["import { query } from '@anthropic-ai/claude-agent-sdk';", 'src/main/x.ts'],
    ["const sdk = require('@cursor/sdk-darwin-arm64');", 'src/main/x.ts'],
    ["type Q = typeof import('@anthropic-ai/claude-agent-sdk/sdk.mjs');", 'src/shared/x.ts'],
    ["export { ClaudeDriver } from '@consola/harness-claude/server';", 'src/main/x.ts'],
    ["import { CLAUDE_LABEL } from '@consola/harness-claude/client';", 'src/preload/x.ts'],
    ["const o = await import('@consola/orchestration/serverSettings.ts');", 'src/main/x.ts'],
    [
      "import { readOpenRequest } from '@consola/host/src/machine/core/requests.ts';",
      'src/main/x.ts',
    ],
  ])('refuses %s in %s', async (source, file) => {
    expect(await mainRefusals(file, source)).toHaveLength(1);
  });

  it("lets a test read the host's pure rules for main's requests, and nothing else of the host", async () => {
    const rulesImport =
      "import { readOpenRequest } from '@consola/host/src/machine/core/requests.ts';";
    expect(await mainRefusals('src/main/x.test.ts', rulesImport)).toEqual([]);
    expect(
      await mainRefusals(
        'src/main/x.test.ts',
        "import { replay } from '@consola/host/src/testing/replay.ts';",
      ),
    ).toHaveLength(1);
  });
});
