// @effect-diagnostics nodeBuiltinImport:off - Build code: it reads the packages the bundle holds.
/**
 * Two checks on what the library build bundles, as Rolldown plugins:
 *
 * - `serverSdkGuard` fails the build, naming the importing file, on any import of the Cursor SDK
 *   or the Claude Agent SDK, subpaths included. Both are closed-source SDKs, which no browser
 *   bundle may hold (root `AGENTS.md`, "Licensing"), and both are server code, so a browser
 *   bundle holding one is a mistake. It holds the harness packages (`@consola/harness-<name>`) to an allow-list the same
 *   way: a browser reads only harness-core's contract side (its root, `client`, `modelShortName`
 *   and `shared/` entry points) and each other harness's client entry points
 *   (`HARNESS_CLIENT_ENTRIES`: `client` and `settings`), which their boundary tests hold to doing
 *   no I/O. Any other entry is a harness's Node side (`server…`, the `testing` of OpenCode, the
 *   ACP harnesses, Muse Code and Cursor, and every entry of `@consola/harness-testing`, the test
 *   kit), which may import Node's builtins and its SDK, and is refused by name. It also refuses a
 *   module the build resolved to a harness's file that none of those is or reaches
 *   (`refusedHarnessFile`, `clientFilesIn`), however it was reached: a relative or absolute path,
 *   or an alias. t3's orchestration (`@consola/orchestration`), Node code throughout, is refused
 *   whole: every entry by name and every file of `packages/orchestration` by where it is
 *   (`refusedOrchestrationFile`).
 *   It must be asked before Vite's
 *   resolver, which answers an installed package first: a top-level plugin with
 *   `enforce: 'pre'` (and in `worker.plugins`), never in `build.rolldownOptions.plugins`. CI's
 *   grep of `dist/` stays as a second check, on what the guard could not see (a string in a
 *   dependency, say).
 * - `thirdPartyNotices` writes `dist/THIRD-PARTY-NOTICES` from the modules the build actually
 *   bundled: one entry per package (t3code's copied `@t3tools/*` packages and the forks out of
 *   them, `@consola/conversation`, `@consola/harness-core` and the harnesses' client sides,
 *   `@consola/harness-acp-registry`, `-antigravity`, `-claude`, `-codex`, `-fx`, `-grok`, `-kiro`,
 *   `-opencode`, `-pi`, `-muse` and `-cursor`, included), t3code's
 *   own for its copied code, and one for each third-party file bundled from t3's copy
 *   (`COPIED_MATERIAL`), each with its licence and its licence text. MIT, ISC and BSD require
 *   the copyright and permission notice to go with every copy, Apache-2.0 a copy of the licence,
 *   LGPL and OFL their whole text: so the text is the package's own `LICENSE`, `COPYING` or
 *   `NOTICE` files (and `LICENSES/`), t3's `LICENSE` for its packages, or, for a package that
 *   ships none, its licence's SPDX text with the copyright its readme or `author` names
 *   (`spdxTexts.ts`). The build fails on an unknown licence, a package with no text to carry, and
 *   a file from t3's copy it cannot name. `build/checkNotices.ts` reads the file back, for CI.
 */
import { existsSync, readdirSync, readFileSync, realpathSync } from 'node:fs';
import { dirname, isAbsolute, join, posix, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as ts from 'typescript';
import type { Plugin } from 'vite-plus';
import { SPDX_TEXTS } from './spdxTexts.ts';
import { T3_APP_VERSION } from './t3Version.ts';

/** This package's sources (`src/`), where t3's web app is copied (`src/t3/`, `src/t3-root/`). */
const OWN_SOURCES = fileURLToPath(new URL('../src/', import.meta.url));
/** t3code's copy in the repository: its packages (`@t3tools/*`) and its `LICENSE`. */
const T3_TREE = fileURLToPath(new URL('../../../vendor/t3code/', import.meta.url));
/** A module of one of t3code's copied packages: `vendor/t3code/packages/<name>/…`. */
const VENDORED_PACKAGE = /^(.*[\\/]vendor[\\/]t3code[\\/]packages[\\/][^\\/]+)[\\/]/;
/**
 * The repository's own packages (`packages/<name>`), the forks out of t3code's copy among them
 * (`@consola/conversation`, `@consola/harness-core`, `@consola/harness-claude`,
 * `@consola/harness-codex`, `@consola/harness-opencode`, `@consola/harness-pi`, the ACP harnesses,
 * `@consola/harness-antigravity`, `@consola/harness-muse` and `@consola/harness-cursor`), which a
 * build reaches by their real path, not through a `node_modules`: so a harness's files are found
 * there (`refusedHarnessFile`).
 */
const WORKSPACE_PACKAGES = fileURLToPath(new URL('../../', import.meta.url));
const OWN_PACKAGE = fileURLToPath(new URL('../', import.meta.url));

const SERVER_SDK = /^(@cursor\/sdk|@anthropic-ai\/claude-agent-sdk)(\/|$)/;

/**
 * t3's orchestration (`@consola/orchestration`): what turns a harness's events into a thread's
 * record, over SQLite, git and the provider registry, run by a session's host. It is Node code
 * throughout, with no client side, so every entry of it is refused, and so is every file of its
 * folder (`packages/orchestration`), however a build reached it.
 */
const ORCHESTRATION_PACKAGE = /^@consola\/orchestration(\/|$)/;
const ORCHESTRATION_FOLDER = 'orchestration';

/** Whether a browser bundle may import `source`: never the orchestration, by any entry. */
export const orchestrationImportAllowed = (source: string): boolean =>
  !ORCHESTRATION_PACKAGE.test(source);

/** A file of the orchestration's folder (`packages/orchestration/…`), its manifest included. */
export const refusedOrchestrationFile = (id: string): boolean => {
  const clean = id.split('?')[0] ?? id;
  if (!clean.startsWith(WORKSPACE_PACKAGES)) return false;
  const [name, ...rest] = clean.slice(WORKSPACE_PACKAGES.length).split(sep);
  return name === ORCHESTRATION_FOLDER && rest.length > 0;
};

/** A harness package by name, `@consola/harness-<name>`, and the entry point after it. */
const HARNESS_PACKAGE = /^@consola\/(harness-[a-z0-9-]+)(?:\/(.*))?$/;
const HARNESS_CORE = 'harness-core';
/** harness-core's contract side: its root, `client` and `modelShortName`, and `shared/…`. */
const HARNESS_CORE_CONTRACT_ENTRIES = new Set(['', 'client', 'modelShortName']);
const HARNESS_CORE_CONTRACT_PREFIX = 'shared/';
/**
 * The entry points of a harness package (any but harness-core and the test kit) that a browser may
 * import: its client side, a label, an icon and a settings form, which the harness's boundary test
 * holds to doing no I/O. Every other entry of a harness is Node code.
 */
export const HARNESS_CLIENT_ENTRIES = ['client', 'settings'];
/**
 * What harness tests run against (`@consola/harness-testing`: fake CLIs, a provider host, replays,
 * fixture helpers), Node code for tests whatever an entry's name: no entry of it reaches a browser.
 */
const HARNESS_TESTING = 'harness-testing';

/**
 * Whether a browser bundle may import `source`: true for anything but a harness package, and for
 * a harness package only what the allow-list names (harness-core's contract side, any other
 * harness's `HARNESS_CLIENT_ENTRIES`, and nothing of the test kit's).
 */
export const harnessImportAllowed = (source: string): boolean => {
  const match = HARNESS_PACKAGE.exec(source);
  if (match === null) return true;
  const [, name, entry = ''] = match;
  if (name === HARNESS_TESTING) return false;
  if (name === HARNESS_CORE) {
    return (
      HARNESS_CORE_CONTRACT_ENTRIES.has(entry) ||
      (entry.startsWith(HARNESS_CORE_CONTRACT_PREFIX) && entry !== HARNESS_CORE_CONTRACT_PREFIX)
    );
  }
  return HARNESS_CLIENT_ENTRIES.includes(entry);
};

/** The message of a refused import. */
export const refusedImport = (source: string, importer: string | undefined): string =>
  SERVER_SDK.test(source)
    ? `${importer ?? '(an entry)'} imports ${source}. A server SDK must not reach the browser ` +
      `bundle (@consola/agent-ui AGENTS.md, "Build").`
    : !orchestrationImportAllowed(source) || refusedOrchestrationFile(source)
      ? `${importer ?? '(an entry)'} imports ${source}. t3's orchestration ` +
        `(@consola/orchestration) is Node code and must not reach the browser bundle ` +
        `(@consola/agent-ui AGENTS.md, "Build").`
      : `${importer ?? '(an entry)'} imports ${source}. A harness's Node side must not reach the ` +
        `browser bundle, only harness-core's contract side and a harness's client entry points ` +
        `(@consola/agent-ui AGENTS.md, "Build").`;

/** A source file's path without its extension, so `./client` and `./client.ts` are one file. */
const withoutExtension = (file: string): string => file.replace(/\.[cm]?[jt]sx?$/, '');

/** The extensions a relative import may leave out, in the order a file is looked for. */
const SOURCE_EXTENSIONS = ['.ts', '.tsx', '.mts', '.js', '.mjs'];

/**
 * The relative specifiers a source file loads code from: its `import` and `export … from`
 * declarations and dynamic `import()`s whose specifier starts with `./` or `../`, but not those
 * that name types alone (`import type`, `export type … from`), which load nothing.
 */
const relativeValueImportsOf = (source: string, fileName: string): string[] => {
  const tree = ts.createSourceFile(fileName, source, ts.ScriptTarget.Latest, true);
  const found: string[] = [];
  const add = (node: ts.Node | undefined): void => {
    if (node === undefined || !ts.isStringLiteralLike(node)) return;
    if (node.text.startsWith('./') || node.text.startsWith('../')) found.push(node.text);
  };
  const visit = (node: ts.Node): void => {
    if (ts.isImportDeclaration(node)) {
      if (!node.importClause?.isTypeOnly) add(node.moduleSpecifier);
    } else if (ts.isExportDeclaration(node)) {
      if (!node.isTypeOnly) add(node.moduleSpecifier);
    } else if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword) {
      add(node.arguments[0]);
    }
    ts.forEachChild(node, visit);
  };
  visit(tree);
  return found;
};

/** The file a path under `src/` names (`client`, `./settings.ts`), with its extension, or none. */
const sourceFileIn = (src: string, path: string): string | undefined => {
  const candidates = /\.[cm]?[jt]sx?$/.test(path)
    ? [path]
    : [...SOURCE_EXTENSIONS.map((extension) => `${path}${extension}`), `${path}/index.ts`];
  return candidates.find((candidate) => existsSync(join(src, candidate)));
};

/**
 * A harness package's client files, each as a path under its `src/` without its extension: the
 * targets of its client entry points (`HARNESS_CLIENT_ENTRIES`, from its `exports`) and every
 * file they reach through relative imports that load code (`relativeValueImportsOf`), followed
 * until no new file appears. A client side that grows a file of its own (Cursor's usage windows
 * beside its `client.ts`) is then let in, and nothing a client file does not reach is. An import
 * that leaves `src/`, or names no file, is not followed: the build fails on it by itself.
 */
export const clientFilesIn = (packageDir: string): ReadonlySet<string> => {
  const src = join(packageDir, 'src');
  const manifest = JSON.parse(readFileSync(join(packageDir, 'package.json'), 'utf8')) as {
    exports?: Record<string, { import?: string } | string>;
  };
  const files = new Set<string>();
  const walk = (path: string): void => {
    const file = sourceFileIn(src, path);
    if (file === undefined || files.has(withoutExtension(file))) return;
    files.add(withoutExtension(file));
    const source = readFileSync(join(src, file), 'utf8');
    for (const specifier of relativeValueImportsOf(source, file)) {
      const target = posix.join(posix.dirname(file), specifier);
      if (target === '..' || target.startsWith('../')) continue;
      walk(target);
    }
  };
  for (const entry of HARNESS_CLIENT_ENTRIES) {
    const target = manifest.exports?.[`./${entry}`];
    const file = typeof target === 'string' ? target : target?.import;
    if (file?.startsWith('./src/')) walk(file.slice('./src/'.length));
  }
  return files;
};

/** Each harness's client files (`clientFilesIn`), read once per build. */
const clientFiles = new Map<string, ReadonlySet<string>>();
const clientFilesOf = (name: string): ReadonlySet<string> => {
  const known = clientFiles.get(name);
  if (known !== undefined) return known;
  const files = clientFilesIn(join(WORKSPACE_PACKAGES, name));
  clientFiles.set(name, files);
  return files;
};

/**
 * Whether a path (an absolute module id, or where a relative or absolute import leads) is a
 * harness's file a browser may not hold: under `packages/harness-<name>/src/`, for harness-core a
 * file of its Node side or its tests (`server/`, `testing/`, `*.test.*`), for the test kit every
 * file, for any other harness a file that is not one of its client files (`clientFilesIn`: its
 * client entry points' targets and what they import). A file outside the harness packages is
 * never one.
 */
export const refusedHarnessFile = (id: string): boolean => {
  const clean = id.split('?')[0] ?? id;
  if (!clean.startsWith(WORKSPACE_PACKAGES)) return false;
  const [name, folder, ...rest] = clean.slice(WORKSPACE_PACKAGES.length).split(sep);
  if (name === undefined || !name.startsWith('harness-') || folder !== 'src') return false;
  const file = rest.join('/');
  if (name === HARNESS_TESTING) return true;
  if (name === HARNESS_CORE) {
    return (
      file.startsWith('server/') ||
      file.startsWith('testing/') ||
      /\.test\.[cm]?[jt]sx?$/.test(file)
    );
  }
  return !clientFilesOf(name).has(withoutExtension(file));
};

/** Where a relative or absolute import leads, before any resolver; undefined for a bare name. */
const pathTarget = (source: string, importer: string | undefined): string | undefined => {
  if (isAbsolute(source)) return source;
  if (!source.startsWith('./') && !source.startsWith('../')) return undefined;
  if (importer === undefined || !isAbsolute(importer)) return undefined;
  return resolve(dirname(importer.split('?')[0] ?? importer), source);
};

/** The message of a module the build loaded from a harness's Node side, whoever named it. */
export const refusedLoad = (id: string): string =>
  refusedOrchestrationFile(id)
    ? `The bundle loads ${id}. t3's orchestration (@consola/orchestration) is Node code and ` +
      `must not reach the browser bundle (@consola/agent-ui AGENTS.md, "Build").`
    : `The bundle loads ${id}. A harness's Node side must not reach the browser bundle, only ` +
      `harness-core's contract side and a harness's client entry points (@consola/agent-ui ` +
      `AGENTS.md, "Build").`;

export const serverSdkGuard = (): Plugin => ({
  name: 'consola-agent-ui:server-sdk-guard',
  enforce: 'pre',
  resolveId(source, importer) {
    if (
      SERVER_SDK.test(source) ||
      !orchestrationImportAllowed(source) ||
      !harnessImportAllowed(source)
    ) {
      throw new Error(refusedImport(source, importer));
    }
    // A path into a harness's Node side or the orchestration, named by the file that imports it.
    const target = pathTarget(source, importer);
    if (target !== undefined && (refusedHarnessFile(target) || refusedOrchestrationFile(target))) {
      throw new Error(refusedImport(target, importer));
    }
    return null;
  },
  // What a module resolved to, however it was reached (an alias, a resolver's own path): a file of
  // a harness's Node side or of the orchestration is refused as the build loads it, which knows no
  // importer.
  load(id) {
    if (refusedHarnessFile(id) || refusedOrchestrationFile(id)) throw new Error(refusedLoad(id));
    return null;
  },
});

/**
 * The package an absolute module id lives in: a folder in a `node_modules`, one of t3code's
 * packages, copied into `vendor/t3code/packages`, or another of the repository's own packages.
 * Null for this package's own and copied sources.
 */
export const packageDirOf = (id: string): string | null => {
  const clean = id.split('?')[0] ?? id;
  if (clean.startsWith('\0')) return null;
  const marker = `${sep}node_modules${sep}`;
  const at = clean.lastIndexOf(marker);
  if (at === -1) {
    const vendored = VENDORED_PACKAGE.exec(clean)?.[1];
    if (vendored !== undefined) return vendored;
    if (!clean.startsWith(WORKSPACE_PACKAGES) || clean.startsWith(OWN_PACKAGE)) return null;
    const name = clean.slice(WORKSPACE_PACKAGES.length).split(sep)[0];
    return name === undefined || name === '' ? null : join(WORKSPACE_PACKAGES, name);
  }
  const rest = clean.slice(at + marker.length).split(sep);
  const length = rest[0]?.startsWith('@') ? 2 : 1;
  if (rest.length <= length) return null;
  return clean.slice(0, at + marker.length) + rest.slice(0, length).join(sep);
};

export type Notice = {
  readonly name: string;
  /** The package's version; none for a file copied into t3's tree. */
  readonly version: string | undefined;
  /** Where it is from, for a file copied into t3's tree. */
  readonly about?: string;
  readonly license: string;
  /** The licence text: the copyright notice and the licence's terms, as its authors wrote them. */
  readonly text: string;
};

/** How an entry names what it is about (`checkNotices.ts` reads it back). */
export const titleOf = ({ name, version, about }: Notice): string =>
  `${version === undefined ? name : `${name}@${version}`}${about === undefined ? '' : ` (${about})`}`;

/** Below this, a file is not a licence's text but a pointer to one ("MIT, see README"). */
export const MIN_LICENSE_TEXT = 200;

/** Starts each entry (kept plain text: a NUL would make the file binary to every tool). */
export const ENTRY_MARK = `${'='.repeat(72)}\n`;

/** What an entry says instead of a text an entry above it already carries. */
export const sameTextAs = (title: string): string =>
  `(The same licence text as for ${title}, above.)`;

const LICENSE_FILE = /^(licen[sc]e|copying|notice)([.-].*)?$/i;

/** The licence texts a package ships: its own `LICENSE*` files, and a `LICENSES/` folder. */
const licenseTexts = (dir: string): string[] => {
  const texts: string[] = [];
  for (const entry of readdirSync(dir).sort()) {
    if (LICENSE_FILE.test(entry)) texts.push(readFileSync(join(dir, entry), 'utf8').trim());
  }
  const folder = join(dir, 'LICENSES');
  if (existsSync(folder)) {
    for (const entry of readdirSync(folder).sort()) {
      texts.push(readFileSync(join(folder, entry), 'utf8').trim());
    }
  }
  return texts.filter((text) => text !== '');
};

type Manifest = {
  name?: string;
  version?: string;
  license?: unknown;
  licenses?: unknown;
  author?: unknown;
};

const licenseOf = (manifest: Manifest): string | undefined => {
  if (typeof manifest.license === 'string') return manifest.license;
  if (Array.isArray(manifest.licenses)) {
    const types = manifest.licenses
      .map((entry: { type?: unknown }) => entry.type)
      .filter((type): type is string => typeof type === 'string');
    if (types.length > 0) return `(${types.join(' OR ')})`;
  }
  return undefined;
};

/** A copyright line the package's readme starts, else one naming its `author`. */
const COPYRIGHT_LINE = /^[ \t]*Copyright[ \t]+(\(c\)|©)[ \t]+\S.*$/im;
const copyrightOf = (dir: string, manifest: Manifest): string | undefined => {
  for (const entry of readdirSync(dir).sort()) {
    if (!/^readme(\..*)?$/i.test(entry)) continue;
    const line = COPYRIGHT_LINE.exec(readFileSync(join(dir, entry), 'utf8'))?.[0];
    if (line !== undefined) return line.trim();
  }
  const { author } = manifest;
  const name =
    typeof author === 'string'
      ? author
      : typeof author === 'object' && author !== null && 'name' in author
        ? String(author.name)
        : undefined;
  return name === undefined || name.trim() === '' ? undefined : `Copyright (c) ${name.trim()}`;
};

/** t3code's own notice (`vendor/t3code/LICENSE`), which its copied packages and code carry. */
const t3Notice = () => readFileSync(join(T3_TREE, 'LICENSE'), 'utf8').trim();

/**
 * Whether a package folder is one of t3code's copied packages (`vendor/t3code/packages/<name>`),
 * under t3's notice: not a package one of them installs, which has its own.
 */
export const isCopiedT3Package = (dir: string): boolean =>
  VENDORED_PACKAGE.exec(`${dir}${sep}`)?.[1] === dir;

/** The notice of one package folder, or what keeps it from being written. */
const packageNotice = (dir: string, problems: string[]): Notice | undefined => {
  const manifest = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')) as Manifest;
  const fromT3 = isCopiedT3Package(dir);
  const name = manifest.name ?? dir;
  // t3's packages carry no version of their own but `contracts`'; t3 releases them together.
  const version = manifest.version ?? (fromT3 ? T3_APP_VERSION : '0.0.0');
  const id = `${name}@${version}`;
  const license = licenseOf(manifest);
  if (license === undefined || /^(unknown|unlicensed|see license)/i.test(license)) {
    problems.push(`${id} declares no known licence (${license ?? 'none'}).`);
    return undefined;
  }
  const texts = licenseTexts(dir);
  if (texts.length > 0) return { name, version, license, text: texts.join('\n\n') };
  if (fromT3) return { name, version, license, text: t3Notice() };
  const spdx = SPDX_TEXTS[license];
  const copyright = copyrightOf(dir, manifest);
  if (spdx === undefined) {
    problems.push(
      `${id} is ${license}, ships no licence text, and build/spdxTexts.ts has no ${license} ` +
        'text to write instead.',
    );
    return undefined;
  }
  if (copyright === undefined) {
    problems.push(
      `${id} ships no licence text and names no copyright holder (no copyright line in its ` +
        'readme, no author).',
    );
    return undefined;
  }
  const text =
    `(${name} ships no licence file: the SPDX ${license} text, with the copyright its readme or ` +
    `package.json names.)\n\n${spdx(copyright)}`;
  return { name, version, license, text };
};

/**
 * Third-party files in t3's copy (`src/t3/`) that the bundle can hold, with their notices: they
 * are not packages, so nothing else would name them. `file` is matched against the path below
 * `src/`. Ghostty's notice is its repository's `LICENSE` (github.com/ghostty-org/ghostty), which
 * t3's copy does not carry, verbatim in `build/licenses/ghostty.txt`; the font's is t3's copy of
 * it, beside the font.
 */
export const COPIED_MATERIAL: ReadonlyArray<{
  readonly file: RegExp;
  readonly name: string;
  readonly about: string;
  readonly license: string;
  readonly textFile: string;
}> = [
  {
    file: /^t3\/terminal\/ghostty\/vendor\/[^/]+\.wasm$/,
    name: "Ghostty's libghostty-vt",
    about: "t3's terminal/ghostty/vendor/*.wasm",
    license: 'MIT',
    textFile: fileURLToPath(new URL('./licenses/ghostty.txt', import.meta.url)),
  },
  {
    file: /^t3\/terminal\/ghostty\/fonts\/SymbolsNerdFontMono-Regular\.woff2$/,
    name: 'Symbols Nerd Font Mono',
    about: "t3's terminal/ghostty/fonts/",
    license: 'MIT',
    textFile: join(OWN_SOURCES, 't3', 'terminal', 'ghostty', 'fonts', 'LICENSE'),
  },
];

/** t3's own code and files in its copy: its sources, and its repository's assets. */
const T3_OWN = /^(t3|t3-root)\/.*\.(ts|tsx|js|mjs|css|json)$|^t3-root\/assets\//;

/** The notices of what a bundle holds from t3's copy: t3code's own, and its third-party files. */
const copiedNotices = (moduleIds: Iterable<string>, problems: string[]): Notice[] => {
  const notices = new Map<string, Notice>();
  for (const id of moduleIds) {
    const clean = id.split('?')[0] ?? id;
    if (clean.startsWith('\0') || !clean.startsWith(OWN_SOURCES)) continue;
    const path = relative(OWN_SOURCES, clean).split(sep).join('/');
    if (!/^t3(-root)?\//.test(path)) continue;
    const material = COPIED_MATERIAL.find(({ file }) => file.test(path));
    if (material !== undefined) {
      const { name, about, license, textFile } = material;
      const text = readFileSync(textFile, 'utf8').trim();
      notices.set(name, { name, version: undefined, about, license, text });
    } else if (T3_OWN.test(path)) {
      notices.set('t3code', {
        name: 't3code',
        version: T3_APP_VERSION,
        about: "its web app's chat view, copied into src/t3/",
        license: 'MIT',
        text: t3Notice(),
      });
    } else {
      problems.push(
        `${path} is bundled from t3's copy, and its licence is not known: add it to ` +
          'COPIED_MATERIAL (build/bundleGuards.ts) with its notice.',
      );
    }
  }
  return [...notices.values()];
};

const checked = (notices: Notice[], problems: string[]): Notice[] => {
  for (const notice of notices) {
    if (notice.text.length < MIN_LICENSE_TEXT) {
      problems.push(
        `${titleOf(notice)}'s licence text is ${notice.text.length} characters, too short to be ` +
          'one: look at what it ships by hand.',
      );
    } else if (notice.text.includes(ENTRY_MARK)) {
      problems.push(`${titleOf(notice)}'s licence text holds the notices' entry mark.`);
    }
  }
  if (problems.length > 0) {
    throw new Error(`Third-party notices cannot be written:\n${problems.join('\n')}`);
  }
  return notices.sort((a, b) => titleOf(a).localeCompare(titleOf(b)));
};

/** One notice per package folder (a folder twice, or two of one version, gives one). */
const packageNotices = (packageDirs: Iterable<string>, problems: string[]): Notice[] => {
  const notices = new Map<string, Notice>();
  for (const dir of packageDirs) {
    const notice = packageNotice(dir, problems);
    if (notice !== undefined) notices.set(titleOf(notice), notice);
  }
  return [...notices.values()];
};

/** One notice per bundled package; throws when a licence is unknown or has no text to carry. */
export const noticesFor = (packageDirs: Iterable<string>): Notice[] => {
  const problems: string[] = [];
  return checked(packageNotices(packageDirs, problems), problems);
};

/** The notices of t3's copied code and the third-party files bundled from its copy. */
export const copiedNoticesFor = (moduleIds: Iterable<string>): Notice[] => {
  const problems: string[] = [];
  return checked(copiedNotices(moduleIds, problems), problems);
};

/**
 * Packages whose code reaches the bundle only through the stylesheet, which Tailwind's compiler
 * inlines (so no module of theirs is bundled): Tailwind's preflight and theme, in
 * `dist/agent-ui.css` whenever the chat's stylesheet (`src/styles.css`) is.
 */
const STYLESHEET_PACKAGES = ['tailwindcss'];
const CHAT_STYLESHEET = join(OWN_SOURCES, 'styles.css');

/** Every notice a bundle of these modules needs. */
export const bundleNotices = (moduleIds: Iterable<string>): Notice[] => {
  const ids = [...moduleIds];
  const dirs = new Set(ids.map(packageDirOf).filter((dir): dir is string => dir !== null));
  if (ids.some((id) => (id.split('?')[0] ?? id) === CHAT_STYLESHEET)) {
    for (const name of STYLESHEET_PACKAGES) {
      dirs.add(realpathSync(join(OWN_SOURCES, '..', 'node_modules', name)));
    }
  }
  const problems: string[] = [];
  return checked([...packageNotices(dirs, problems), ...copiedNotices(ids, problems)], problems);
};

export const renderNotices = (notices: readonly Notice[]): string => {
  const header =
    'THIRD-PARTY NOTICES\n\n' +
    "@consola/agent-ui's bundle holds the code and files below, each under the licence named, " +
    'with its licence text: the copyright notice and the terms its authors ship. A text an ' +
    "entry above already carries is not repeated. The package's own sources are MIT (its " +
    'LICENSE); t3code\'s, copied into it, have their own entry ("t3code").\n';
  const written = new Map<string, string>();
  const entries = notices.map((notice) => {
    const title = titleOf(notice);
    const lines = [ENTRY_MARK.trimEnd(), title, `License: ${notice.license}`, ''];
    const first = written.get(notice.text);
    if (first === undefined) {
      written.set(notice.text, title);
      lines.push(notice.text);
    } else lines.push(sameTextAs(first));
    return lines.join('\n');
  });
  return `${[header, ...entries].join('\n')}\n`;
};

/** The module ids every chunk of a bundle renders. */
const moduleIdsOf = (bundle: Record<string, { type: string; modules?: object }>): string[] =>
  Object.values(bundle)
    .filter((output) => output.type === 'chunk')
    .flatMap((output) => Object.keys(output.modules ?? {}));

/**
 * `main` goes in the library build's plugins and writes the file; `workers` goes in `worker.plugins`.
 * t3's office, PDF and image workers are bundles of their own, built while the library's modules
 * load (that is where `@betteroffice/fonts` is bundled), so each tells `main` what it holds.
 */
export const thirdPartyNotices = (): { main: Plugin; workers: Plugin } => {
  const ids = new Set<string>();
  return {
    workers: {
      name: 'consola-agent-ui:third-party-notices-workers',
      generateBundle(_options, bundle) {
        for (const id of moduleIdsOf(bundle)) ids.add(id);
      },
    },
    main: {
      name: 'consola-agent-ui:third-party-notices',
      generateBundle(_options, bundle) {
        for (const id of moduleIdsOf(bundle)) ids.add(id);
        this.emitFile({
          type: 'asset',
          fileName: 'THIRD-PARTY-NOTICES',
          source: renderNotices(bundleNotices(ids)),
        });
      },
    },
  };
};

/**
 * The plugins of the library's worker bundles (`worker.plugins`): t3's office, PDF and image
 * workers are bundles of their own, which the main build's plugins never see, so they carry the
 * SDK guard and the notices' collector too.
 */
export const workerPlugins = (notices: { workers: Plugin }): Plugin[] => [
  serverSdkGuard(),
  notices.workers,
];
