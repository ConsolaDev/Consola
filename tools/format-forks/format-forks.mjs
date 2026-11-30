// Brings fork code written before 42.52 (Linear CON-220) to the form the forks took then:
// Biome's formatting, and Oxlint's own fixes for the rules CON-220 applied by machine. A branch
// cut before CON-220 runs it after merging (README.md, beside this file). It reads the forks from
// `oxlint.config.mts` (`FORKS`) and what Oxlint leaves alone from the same file
// (`ignorePatterns`), so a new fork needs nothing here.
//
//   node tools/format-forks/format-forks.mjs [--type-aware] [packages/<fork> ...]
//
// With no folder it formats every fork. `--type-aware` also drops type assertions the types
// already say, which reads the workspace packages' `dist/` types: build them first
// (`pnpm run lint:oxlint` does).
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative } from 'node:path';
import { pathToFileURL } from 'node:url';

/**
 * The rules CON-220 fixed by machine, each with Oxlint's own fix, at the options the repository
 * runs them with.
 */
export const MECHANICAL_RULES = {
  'import/consistent-type-specifier-style': ['error', 'prefer-top-level'],
  'typescript/consistent-type-imports': ['error', { disallowTypeAnnotations: false }],
  'typescript/no-import-type-side-effects': 'error',
  'typescript/array-type': ['error', { default: 'array-simple' }],
  'unicorn/numeric-separators-style': 'error',
  curly: ['error', 'multi-line'],
  'unicorn/prefer-string-raw': 'error',
  'unicorn/prefer-string-replace-all': 'error',
  'prefer-arrow-callback': ['error', { allowNamedFunctions: true }],
};

/** The one fix that needs the types. */
export const TYPE_AWARE_RULES = {
  'typescript/no-unnecessary-type-assertion': 'error',
};

/** Oxlint's config for a fix pass: only the given rules, nothing from the preset. */
export function fixConfig(rules) {
  const off = ['correctness', 'suspicious', 'pedantic', 'perf', 'style', 'restriction', 'nursery'];
  return {
    plugins: ['typescript', 'import', 'unicorn', 'oxc', 'eslint'],
    categories: Object.fromEntries(off.map((category) => [category, 'off'])),
    rules,
  };
}

/**
 * The fork folders `FORKS` names (`packages/<name>/**`, the name possibly with a `*`), among the
 * folders under `packages/`, sorted.
 */
export function forkFolders(forks, packageNames) {
  const patterns = forks.map((glob) => {
    const match = /^packages\/([^/]+)\/\*\*$/.exec(glob);
    if (!match) throw new Error(`FORKS entry ${glob} is not packages/<name>/**`);
    const name = match[1].split('*').map(escapeRegExp).join('[^/]*');
    return new RegExp(`^${name}$`);
  });
  return packageNames
    .filter((name) => patterns.some((pattern) => pattern.test(name)))
    .map((name) => `packages/${name}`)
    .toSorted();
}

function escapeRegExp(text) {
  return text.replaceAll(/[.*+?^${}()|[\]\\]/g, String.raw`\$&`);
}

const TYPE_IMPORT = /^import type \{([^}]*)\} from '([^']+)';\n/gm;

/**
 * Joins the `import type { … } from 'x'` statements that name one module into the first of them,
 * which Oxlint's type-import fixes leave side by side. Only named type imports are joined.
 */
export function mergeTypeImports(text) {
  const byModule = new Map();
  for (const match of text.matchAll(TYPE_IMPORT)) {
    const matches = byModule.get(match[2]) ?? [];
    matches.push(match);
    byModule.set(match[2], matches);
  }
  const edits = [];
  for (const [module, matches] of byModule) {
    if (matches.length < 2) continue;
    const names = [];
    for (const match of matches) {
      for (const raw of match[1].split(',')) {
        const name = raw.trim();
        if (name && !names.includes(name)) names.push(name);
      }
    }
    const [first, ...rest] = matches;
    edits.push({ at: first.index, length: first[0].length, text: typeImport(names, module) });
    for (const match of rest) edits.push({ at: match.index, length: match[0].length, text: '' });
  }
  let merged = text;
  for (const edit of edits.toSorted((a, b) => b.at - a.at)) {
    merged = merged.slice(0, edit.at) + edit.text + merged.slice(edit.at + edit.length);
  }
  return merged;
}

function typeImport(names, module) {
  return `import type { ${names.join(', ')} } from '${module}';\n`;
}

const SOURCE = /\.(?:ts|tsx|mts|cts)$/;
const SKIPPED_FOLDERS = new Set(['node_modules', 'dist', '_generated']);

function* sourceFiles(folder) {
  for (const entry of readdirSync(folder, { withFileTypes: true })) {
    const path = join(folder, entry.name);
    if (entry.isDirectory()) {
      if (!SKIPPED_FOLDERS.has(entry.name)) yield* sourceFiles(path);
    } else if (SOURCE.test(entry.name)) {
      yield path;
    }
  }
}

function run(root, command, args) {
  const bin = join(root, 'node_modules', '.bin');
  const env = { ...process.env, PATH: `${bin}:${process.env.PATH ?? ''}` };
  const result = spawnSync(command, args, { cwd: root, env, stdio: 'inherit' });
  if (result.error) throw result.error;
  return result.status ?? 1;
}

function oxlintFix(root, folders, ignorePatterns, rules, extra = []) {
  const scratch = mkdtempSync(join(tmpdir(), 'format-forks-'));
  try {
    const config = join(scratch, 'oxlintrc.json');
    writeFileSync(config, JSON.stringify(fixConfig(rules), null, 2));
    const ignores = ignorePatterns.flatMap((pattern) => ['--ignore-pattern', pattern]);
    // What no fix can clear stays reported, and is the person's to fix (README.md).
    run(root, 'oxlint', ['-c', config, ...ignores, ...extra, '--fix', ...folders]);
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

function biomeFormat(root, folders) {
  if (run(root, 'biome', ['format', '--write', ...folders]) !== 0) {
    throw new Error('Biome could not format every file: fix what it names, then run this again.');
  }
}

async function main(argv) {
  const root = dirname(dirname(import.meta.dirname));
  const typeAware = argv.includes('--type-aware');
  const asked = argv.filter((arg) => arg !== '--type-aware').map((arg) => arg.replace(/\/+$/, ''));
  const config = await import(pathToFileURL(join(root, 'oxlint.config.mts')).href);
  const packageNames = readdirSync(join(root, 'packages')).filter((name) =>
    statSync(join(root, 'packages', name)).isDirectory(),
  );
  const forks = forkFolders(config.FORKS, packageNames);
  const notForks = asked.filter((folder) => !forks.includes(folder));
  if (notForks.length > 0) {
    throw new Error(`Not a fork (oxlint.config.mts, FORKS): ${notForks.join(', ')}`);
  }
  const folders = asked.length > 0 ? asked : forks;
  const ignorePatterns = config.default.ignorePatterns ?? [];

  biomeFormat(root, folders);
  oxlintFix(root, folders, ignorePatterns, MECHANICAL_RULES);
  if (typeAware) oxlintFix(root, folders, ignorePatterns, TYPE_AWARE_RULES, ['--type-aware']);
  let joined = 0;
  for (const folder of folders) {
    for (const file of sourceFiles(join(root, folder))) {
      const text = readFileSync(file, 'utf8');
      const merged = mergeTypeImports(text);
      if (merged === text) continue;
      writeFileSync(file, merged);
      joined += 1;
      console.log(`joined type imports: ${relative(root, file)}`);
    }
  }
  biomeFormat(root, folders);
  console.log(
    `${folders.length} fork(s) formatted and fixed${joined > 0 ? `, type imports joined in ${joined} file(s)` : ''}. ` +
      'Now run `pnpm run lint` and fix what it still reports by hand (README.md).',
  );
}

const invokedDirectly = process.argv[1] === import.meta.filename;
if (invokedDirectly) {
  try {
    await main(process.argv.slice(2));
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  }
}
