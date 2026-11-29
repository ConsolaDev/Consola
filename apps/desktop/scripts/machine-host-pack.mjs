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
 * - `afterPack`, once the app is laid out and before it is signed: fails the build on any of the
 *   Claude Agent SDK's own Claude Code executables (`@anthropic-ai/claude-agent-sdk-<platform>`)
 *   anywhere in the app, inside the asar archive too, since the SDK runs the person's own `claude`
 *   and Consola never ships Claude Code; and on a machine host that is not there whole.
 */
import { spawnSync } from 'node:child_process';
import { existsSync, lstatSync, readdirSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { listPackage } from '@electron/asar';

const DESKTOP = join(import.meta.dirname, '..');
const HOST_STAGE = join(DESKTOP, '..', '..', 'packages', 'host', 'scripts', 'stage-machine.ts');

/** Where `beforePack` stages the machine host, one folder per architecture. */
export const MACHINE_HOST_STAGE = join(DESKTOP, 'prod-resources', 'machine-host');

/** The machine host's folder in the app's resources (`extraResources` in `electron-builder.yml`). */
export const MACHINE_HOST_RESOURCE = 'machine-host';

/** What the packed machine host must hold, relative to its folder. */
export const MACHINE_HOST_FILES = [
  'consola-machine-host.mjs',
  'claude-history-worker.mjs',
  'package.json',
  'node_modules/@anthropic-ai/claude-agent-sdk/package.json',
  'node_modules/@anthropic-ai/claude-agent-sdk/sdk.mjs',
];

/** A path that is, or is inside, one of the Claude Agent SDK's own Claude Code executables. */
const CLAUDE_CODE_EXECUTABLE = /(?:^|\/)@anthropic-ai\/claude-agent-sdk-[^/]+(?:\/|$)/;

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

export function afterPack(context) {
  const problems = packedAppProblems(context.appOutDir);
  if (problems.length > 0) {
    throw new Error(`The packed app is not one Consola ships:\n- ${problems.join('\n- ')}`);
  }
}

/** Every path under `dir` (links not followed), relative to it with `/`, and whether each is a link. */
function walk(dir, prefix = '') {
  return readdirSync(dir).flatMap((name) => {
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

/** The `.app` electron-builder lays out in `appOutDir`. */
function appBundleIn(appOutDir) {
  return readdirSync(appOutDir).find((name) => name.endsWith('.app'));
}

/**
 * What is wrong with an app laid out in `appOutDir`, in words: any of the Claude Agent SDK's own
 * Claude Code executables in it (on disk or in an asar archive), and a machine host in its
 * resources that is missing a file or holds a link. Empty when nothing is.
 */
export function packedAppProblems(appOutDir) {
  const problems = [];
  const entries = walk(appOutDir);
  for (const entry of entries) {
    if (CLAUDE_CODE_EXECUTABLE.test(entry.path)) {
      problems.push(
        `${entry.path} is one of the Claude Agent SDK's own Claude Code executables, which Consola never ships: the SDK runs the person's own claude.`,
      );
    }
    if (entry.path.endsWith('.asar') && !entry.directory && !entry.link) {
      for (const inside of listPackage(entry.file, { isPack: false })) {
        const path = inside.split(sep).join('/').replace(/^\//, '');
        if (CLAUDE_CODE_EXECUTABLE.test(path)) {
          problems.push(
            `${entry.path}/${path} is one of the Claude Agent SDK's own Claude Code executables, which Consola never ships: the SDK runs the person's own claude.`,
          );
        }
      }
    }
  }
  const app = appBundleIn(appOutDir);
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
  for (const file of MACHINE_HOST_FILES) {
    const path = join(host, ...file.split('/'));
    if (!existsSync(path) || !lstatSync(path).isFile()) {
      problems.push(`The machine host has no ${file}.`);
    }
  }
  for (const entry of entries) {
    const inHost = relative(host, entry.file);
    if (entry.link && !inHost.startsWith('..')) {
      problems.push(
        `The machine host holds a link, ${inHost.split(sep).join('/')}, which may lead off the app: it carries real files only.`,
      );
    }
  }
  return [...new Set(problems)];
}
