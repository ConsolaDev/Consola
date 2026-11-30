/**
 * electron-builder's hooks that put the machine host into the app (42.34, CON-202), named in
 * `electron-builder.yml`, which loads this file for each:
 *
 * - `beforePack`, once for each architecture packed: stages the machine host for it with
 *   `@consola/host`'s `scripts/stage-machine.ts` (its bundle, which `pnpm run build:machine-host`
 *   builds first, and the packages it loads, the Claude Agent SDK's JavaScript among them) in
 *   `prod-resources/machine-host/<arch>/`. `electron-builder.yml`'s `extraResources` copies that
 *   folder to `Contents/Resources/machine-host/`, outside the asar archive, since Node must load
 *   the bundle, its native modules and Claude's history worker from real paths.
 * - `afterPack`, once the app is laid out and before it is signed: fails the build on Claude Code
 *   anywhere in the app, inside the asar archive too (the Claude Agent SDK's own executables,
 *   `@anthropic-ai/claude-agent-sdk-<platform>`, `@anthropic-ai/claude-code`, at any folder name,
 *   or a `cli.js` in the SDK's folder), since the SDK runs the person's own `claude` and Consola
 *   never ships Claude Code; on a closed-source SDK anywhere but the machine host's own
 *   `node_modules` (in the archive, nested in another package, or under another folder name),
 *   since main reaches one only through the machine host (`tools/closed-source-sdks.mjs`); on a
 *   machine host that is not there whole (every package the stage plans for the architecture,
 *   `planMachineStage`, the native builds among them); and on a native build in it for another
 *   architecture.
 */
import { spawnSync } from 'node:child_process';
import {
  closeSync,
  existsSync,
  lstatSync,
  openSync,
  readdirSync,
  readFileSync,
  readSync,
} from 'node:fs';
import { join, relative, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import { extractFile, listPackage } from '@electron/asar';
import { sdkOfPackage } from '../../../tools/closed-source-sdks.mjs';

const DESKTOP = join(import.meta.dirname, '..');
const HOST_STAGE = join(DESKTOP, '..', '..', 'packages', 'host', 'scripts', 'stage-machine.ts');

/** Where `beforePack` stages the machine host, one folder per architecture. */
export const MACHINE_HOST_STAGE = join(DESKTOP, 'prod-resources', 'machine-host');

/** The machine host's folder in the app's resources (`extraResources` in `electron-builder.yml`). */
export const MACHINE_HOST_RESOURCE = 'machine-host';

/** What the packed machine host must hold, relative to its folder, beside each planned package. */
export const MACHINE_HOST_FILES = [
  'consola-machine-host.mjs',
  'claude-history-worker.mjs',
  'package.json',
  'node_modules/@anthropic-ai/claude-agent-sdk/package.json',
  'node_modules/@anthropic-ai/claude-agent-sdk/sdk.mjs',
];

/** Claude Code's packages: the CLI itself, and the Claude Agent SDK's own executables. */
const CLAUDE_CODE_PACKAGE = /^@anthropic-ai\/(?:claude-code|claude-agent-sdk-[^/]+)$/;

/** A folder of one of Claude Code's packages, at its own name. */
const CLAUDE_CODE_FOLDER = /(?:^|\/)(@anthropic-ai\/(?:claude-code|claude-agent-sdk-[^/]+))$/;

/** Claude Code as the SDK once carried it, inside its own folder. */
const CLAUDE_CODE_IN_SDK = /(?:^|\/)@anthropic-ai\/claude-agent-sdk\/cli\.js$/;

const NEVER_SHIPPED = "which Consola never ships: the SDK runs the person's own claude.";

/** The Mach-O CPU types of the architectures a Mac build packs, by electron-builder's names. */
const CPU_TYPES = { arm64: 0x01_00_00_0c, x64: 0x01_00_00_07 };
const CPU_NAMES = new Map([
  ...Object.entries(CPU_TYPES).map(([name, type]) => [type, name]),
  [7, 'i386'],
  [12, 'arm'],
]);

/** electron-builder's `Arch` values for the architectures a Mac build packs. */
const ARCH_NAMES = { 1: 'x64', 3: 'arm64' };

/** The architecture electron-builder is packing, by name. */
export function archName(arch) {
  const name = ARCH_NAMES[arch];
  if (name === undefined) {
    throw new Error(
      `The machine host is staged for arm64 or x64, one at a time; electron-builder is packing architecture ${arch}.`,
    );
  }
  return name;
}

export function beforePack(context) {
  if (context.electronPlatformName !== 'darwin') {
    throw new Error(
      `The machine host is packed for a Mac only; this build is for ${context.electronPlatformName}.`,
    );
  }
  const arch = archName(context.arch);
  const staged = spawnSync(
    process.execPath,
    [HOST_STAGE, '--platform', 'darwin', '--arch', arch, '--out', join(MACHINE_HOST_STAGE, arch)],
    { stdio: 'inherit' },
  );
  if (staged.status !== 0) {
    throw new Error(`Staging the machine host for darwin-${arch} failed (above).`);
  }
}

export async function afterPack(context) {
  const arch = archName(context.arch);
  const { planMachineStage } = await import(pathToFileURL(HOST_STAGE).href);
  const packages = planMachineStage({ target: { platform: 'darwin', arch } }).map(
    ({ name }) => name,
  );
  const problems = packedAppProblems(context.appOutDir, { arch, packages });
  if (problems.length > 0) {
    throw new Error(`The packed app is not one Consola ships:\n- ${problems.join('\n- ')}`);
  }
}

/**
 * Every path under `dir` (links not followed), relative to it with `/`, in order, and whether each
 * is a link.
 */
function walk(dir, prefix = '') {
  return readdirSync(dir)
    .sort()
    .flatMap((name) => {
      const path = join(dir, name);
      const relativePath = prefix === '' ? name : `${prefix}/${name}`;
      const stat = lstatSync(path);
      return [
        {
          path: relativePath,
          file: path,
          link: stat.isSymbolicLink(),
          directory: stat.isDirectory(),
        },
        ...(stat.isDirectory() && !stat.isSymbolicLink() ? walk(path, relativePath) : []),
      ];
    });
}

/**
 * The CPU types a Mach-O file's header names (one for a thin file, each slice's for a universal
 * one), or `undefined` for a file that is no Mach-O. `head` is the file's first bytes.
 */
export function machOCpuTypes(head) {
  if (head.length < 8) return undefined;
  const big = head.readUInt32BE(0);
  const little = head.readUInt32LE(0);
  // MH_MAGIC and MH_MAGIC_64, in the file's own byte order.
  if (little === 0xfe_ed_fa_ce || little === 0xfe_ed_fa_cf) return [head.readUInt32LE(4)];
  if (big === 0xfe_ed_fa_ce || big === 0xfe_ed_fa_cf) return [head.readUInt32BE(4)];
  // FAT_MAGIC and FAT_MAGIC_64, always big-endian. A Java class file shares FAT_MAGIC, and its
  // version (45 or more) sits where a universal file's count of slices does.
  if (big === 0xca_fe_ba_be || big === 0xca_fe_ba_bf) {
    const count = head.readUInt32BE(4);
    const size = big === 0xca_fe_ba_be ? 20 : 32;
    if (count === 0 || count >= 45 || head.length < 8 + count * size) return undefined;
    return Array.from({ length: count }, (_, slice) => head.readUInt32BE(8 + slice * size));
  }
  return undefined;
}

/** A file's first bytes, enough for any Mach-O header `machOCpuTypes` reads. */
function headOf(file) {
  const head = Buffer.alloc(4096);
  const fd = openSync(file, 'r');
  try {
    return head.subarray(0, readSync(fd, head, 0, head.length, 0));
  } finally {
    closeSync(fd);
  }
}

const ELF = Buffer.from([0x7f, 0x45, 0x4c, 0x46]);

/** What is wrong with a native build in the machine host for `arch`, or `undefined`. */
function nativeBuildProblem(path, head, arch) {
  if (head.subarray(0, 4).equals(ELF)) {
    return `The machine host's ${path} is a Linux (ELF) build, which a Mac cannot load.`;
  }
  const types = machOCpuTypes(head);
  if (types === undefined || types.includes(CPU_TYPES[arch])) return undefined;
  const names = types.map((type) => CPU_NAMES.get(type) ?? `CPU type 0x${type.toString(16)}`);
  return `The machine host's ${path} is built for ${names.join(' and ')}, not ${arch}, the architecture this app is packed for: the stage took another Mac's native build.`;
}

/** What is wrong with a path in the app (`readName` reads a `package.json`'s `name`), or `undefined`. */
function claudeCodeProblem(path, readName) {
  const folder = CLAUDE_CODE_FOLDER.exec(path);
  if (folder !== null) return `${path} is Claude Code (${folder[1]}), ${NEVER_SHIPPED}`;
  if (CLAUDE_CODE_IN_SDK.test(path)) {
    return `${path} is Claude Code inside the Claude Agent SDK's folder, ${NEVER_SHIPPED}`;
  }
  if (path !== 'package.json' && !path.endsWith('/package.json')) return undefined;
  const name = readName();
  const at = path.slice(0, -'/package.json'.length);
  // At its own folder name the folder already says so; elsewhere it is an alias (`npm:`).
  if (typeof name !== 'string' || !CLAUDE_CODE_PACKAGE.test(name) || at.endsWith(name)) {
    return undefined;
  }
  return `${at} is Claude Code (its package.json names ${name}), ${NEVER_SHIPPED}`;
}

/** The last two folders of a path, as a scoped package's name (`@cursor/sdk`), or `undefined`. */
function scopedNameAt(path) {
  const parts = path.split('/');
  return parts.length >= 2 && parts.at(-2).startsWith('@') ? parts.slice(-2).join('/') : undefined;
}

/**
 * What is wrong with a path in the app when it holds a closed-source SDK, or `undefined`: an SDK's
 * folder (or one of its platform packages') anywhere but the machine host's own `node_modules`
 * (`allowedAt`, the folder's path there), or a `package.json` naming one at another folder name
 * (an alias). Claude Code's own packages are `claudeCodeProblem`'s.
 */
function sdkProblem(path, readName, allowedAt) {
  const folderName = scopedNameAt(path);
  if (
    folderName !== undefined &&
    sdkOfPackage(folderName) !== null &&
    !CLAUDE_CODE_PACKAGE.test(folderName) &&
    path !== `${allowedAt}/${folderName}`
  ) {
    return `${path} is ${folderName}, a closed-source SDK, outside the machine host's node_modules: desktop main reaches it only through the machine host.`;
  }
  if (path !== 'package.json' && !path.endsWith('/package.json')) return undefined;
  const name = readName();
  const at = path.slice(0, -'/package.json'.length);
  if (
    typeof name !== 'string' ||
    sdkOfPackage(name) === null ||
    CLAUDE_CODE_PACKAGE.test(name) ||
    at.endsWith(`/${name}`)
  ) {
    return undefined;
  }
  return `${at} is ${name} (its package.json names it), a closed-source SDK under another name: desktop main reaches it only through the machine host.`;
}

/** A `package.json`'s `name`, or `undefined` when it holds none it can read. */
function nameIn(text) {
  try {
    return JSON.parse(text).name;
  } catch {
    return undefined;
  }
}

/** The `.app` electron-builder lays out in `appOutDir`. */
function appBundleIn(appOutDir) {
  return readdirSync(appOutDir).find((name) => name.endsWith('.app'));
}

/**
 * What is wrong with an app laid out in `appOutDir` and packed for `arch` (`arm64` or `x64`), in
 * words: Claude Code anywhere in it (on disk or in an asar archive, by folder or by its
 * `package.json`'s `name`); a closed-source SDK anywhere but the machine host's `node_modules`,
 * found the same ways; a machine host in its resources that is missing a file or one of
 * `packages` (what the stage plans for `arch`), or holds a link; and a native build in the
 * machine host for another architecture. Empty when nothing is.
 */
export function packedAppProblems(appOutDir, { arch, packages }) {
  if (!(arch in CPU_TYPES)) throw new Error(`An app is packed for arm64 or x64, not ${arch}.`);
  const problems = [];
  const app = appBundleIn(appOutDir);
  const sdksAt = `${app}/Contents/Resources/${MACHINE_HOST_RESOURCE}/node_modules`;
  const check = (path, readName) => {
    for (const problem of [claudeCodeProblem(path, readName), sdkProblem(path, readName, sdksAt)]) {
      if (problem !== undefined) problems.push(problem);
    }
  };
  const entries = walk(appOutDir);
  for (const entry of entries) {
    const file = !entry.directory && !entry.link;
    check(entry.path, () => (file ? nameIn(readFileSync(entry.file, 'utf8')) : undefined));
    if (entry.path.endsWith('.asar') && file) {
      for (const inside of listPackage(entry.file, { isPack: false }).sort()) {
        const path = inside.split(sep).join('/').replace(/^\//, '');
        check(`${entry.path}/${path}`, () => {
          try {
            return nameIn(extractFile(entry.file, path.split('/').join(sep)).toString('utf8'));
          } catch {
            // A folder that happens to be called package.json.
            return undefined;
          }
        });
      }
    }
  }
  const host =
    app === undefined
      ? undefined
      : join(appOutDir, app, 'Contents', 'Resources', MACHINE_HOST_RESOURCE);
  if (host === undefined || !existsSync(host)) {
    problems.push(
      `The app holds no machine host (Contents/Resources/${MACHINE_HOST_RESOURCE}): electron-builder.yml's extraResources copies it from prod-resources/machine-host/<arch>, which beforePack stages.`,
    );
    return [...new Set(problems)];
  }
  const required = [
    ...MACHINE_HOST_FILES,
    ...packages.map((name) => `node_modules/${name}/package.json`),
  ];
  for (const file of new Set(required)) {
    const path = join(host, ...file.split('/'));
    if (!existsSync(path) || !lstatSync(path).isFile()) {
      problems.push(`The machine host has no ${file}.`);
    }
  }
  for (const entry of entries) {
    const inHost = relative(host, entry.file);
    if (inHost.startsWith('..')) continue;
    const path = inHost.split(sep).join('/');
    if (entry.link) {
      problems.push(
        `The machine host holds a link, ${path}, which may lead off the app: it carries real files only.`,
      );
    } else if (!entry.directory) {
      const problem = nativeBuildProblem(path, headOf(entry.file), arch);
      if (problem !== undefined) problems.push(problem);
    }
  }
  return [...new Set(problems)];
}
