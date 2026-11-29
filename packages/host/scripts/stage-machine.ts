// @effect-diagnostics nodeBuiltinImport:off - A build script: it lays the machine host out on disk.
/**
 * Lays the machine host out as the desktop installer carries it (42.34, CON-202), for one platform
 * and architecture, after `scripts/bundle-machine.ts`, from the repository root:
 *
 *   node packages/host/scripts/stage-machine.ts --out <dir> [--platform darwin] [--arch arm64|x64]
 *
 * The platform and architecture default to this machine's. The desktop's packaging runs it once
 * for each architecture it packs (`apps/desktop/scripts/machine-host-pack.mjs`), and
 * `machineBundle.test.ts` runs the bundle from what it writes. `<dir>` gets:
 *
 * - the two files `bundle-machine.ts` writes, `consola-machine-host.mjs` and Claude's
 *   `claude-history-worker.mjs`, and nothing else of `dist/machine/` (no metafile);
 * - `node_modules/`, holding the packages the bundle loads from beside it
 *   (`MACHINE_RUN_TIME_PACKAGES`) and everything they load, as real files in a flat layout, with
 *   no link into the workspace's store. Each is the version the workspace package that depends on
 *   it resolves (the lockfile's, with pnpm's patches applied), with its `dependencies` and those of
 *   its `optionalDependencies` whose `os`, `cpu` and `libc` fit the target (each native package is
 *   one). A package's peers are not carried: none of them loads one (the Claude Agent SDK's
 *   `sdk.mjs` holds its own copies), and `machineBundle.test.ts` runs a Claude turn from here;
 * - `package.json`, which names them as its dependencies, at the versions it holds.
 *
 * The Claude Agent SDK's own Claude Code executables (`@anthropic-ai/claude-agent-sdk-<platform>`)
 * are never among them: the workspace's overrides never install them, the SDK runs the person's own
 * `claude` (Claude's adapter always passes `pathToClaudeCodeExecutable`), and the stage refuses
 * one. The stage never downloads anything: an optional package the target needs that this
 * machine did not install (another architecture's native build) stops it, naming the install that
 * adds it. It fails closed: an optional package neither installed nor in the lockfile is skipped
 * only when the lockfile's overrides drop it with `'-'`, and stops the stage otherwise.
 */
import {
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
} from 'node:fs';
import { writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { parseArgs } from 'node:util';

const PACKAGE = join(import.meta.dirname, '..');

/**
 * What the machine host's bundle loads from the `node_modules` beside it: the Claude Agent SDK's
 * JavaScript, and t3's run-time packages (`@ff-labs/fff-node` and the native bridge it loads,
 * `ffi-rs`, which t3 requires with `createRequire(import.meta.url)`). `bundle-machine.ts` keeps
 * them external, and this script carries each.
 */
export const MACHINE_RUN_TIME_PACKAGES = [
  '@anthropic-ai/claude-agent-sdk',
  '@ff-labs/fff-node',
  'ffi-rs',
];

/** The files of `dist/machine/` the installer carries. */
export const MACHINE_STAGE_FILES = ['consola-machine-host.mjs', 'claude-history-worker.mjs'];

/** The Claude Agent SDK's own Claude Code executables, which nothing Consola builds carries. */
export const CLAUDE_CODE_EXECUTABLES = /^@anthropic-ai\/claude-agent-sdk-/;

/** The `name` a staged folder's `package.json` carries, which a later stage may replace. */
const STAGE_NAME = 'consola-machine-host';

/** The machine a stage is for, as npm reads a package's `os`, `cpu` and `libc`. */
export type StageTarget = {
  readonly platform: string;
  readonly arch: string;
  /** Read only on Linux. */
  readonly libc?: string;
};

type Manifest = {
  readonly name?: string;
  readonly version?: string;
  readonly dependencies?: Readonly<Record<string, string>>;
  readonly optionalDependencies?: Readonly<Record<string, string>>;
  readonly os?: readonly string[];
  readonly cpu?: readonly string[];
  readonly libc?: readonly string[];
};

type Platform = Pick<Manifest, 'os' | 'cpu' | 'libc'>;

/** One package a stage carries: its name, its version and the folder it is copied from. */
export type StagedPackage = {
  readonly name: string;
  readonly version: string;
  readonly dir: string;
};

const readManifest = (dir: string): Manifest =>
  JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')) as Manifest;

/** Where Node finds `name` from `from`: the first `node_modules/<name>` up the tree, as a real path. */
export function installedFrom(from: string, name: string): string | undefined {
  for (let dir = from; ; dir = dirname(dir)) {
    const candidate = join(dir, 'node_modules', name);
    if (existsSync(join(candidate, 'package.json'))) return realpathSync(candidate);
    if (dirname(dir) === dir) return undefined;
  }
}

/** Whether one of a package's `os`, `cpu` or `libc` lists lets in `value`, as npm reads them. */
const lets = (list: readonly string[] | undefined, value: string | undefined): boolean => {
  if (list === undefined || list.length === 0 || value === undefined) return true;
  if (list.includes(`!${value}`)) return false;
  const wanted = list.filter((entry) => !entry.startsWith('!'));
  return wanted.length === 0 || wanted.includes(value);
};

/** Whether a package with these `os`, `cpu` and `libc` runs on `target`. */
export const runsOn = (platform: Platform, target: StageTarget): boolean =>
  lets(platform.os, target.platform) &&
  lets(platform.cpu, target.arch) &&
  (target.platform !== 'linux' || lets(platform.libc, target.libc));

const EXACT_VERSION = /^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?$/;

/**
 * Every line of the lockfile's top-level `field:` blocks: pnpm's lockfile can hold more than one
 * YAML document.
 */
const lockfileBlock = (lockfile: string, field: string): string[] => {
  const block: string[] = [];
  let inside = false;
  for (const line of lockfile.split('\n')) {
    if (line !== '' && !line.startsWith(' ')) inside = line === `${field}:`;
    else if (inside) block.push(line);
  }
  return block;
};

/**
 * The `os`, `cpu` and `libc` the lockfile records for a package of `name` that `spec` names, or
 * `undefined` when the lockfile holds no such package (`droppedByOverride` says whether that is
 * because the workspace's overrides drop it).
 */
export function lockedPlatform(lockfile: string, name: string, spec: string): Platform | undefined {
  const section = lockfileBlock(lockfile, 'packages');
  const keys = new Set(
    EXACT_VERSION.test(spec)
      ? [`  ${name}@${spec}:`, `  '${name}@${spec}':`]
      : section.filter((line) => line.startsWith(`  ${name}@`) || line.startsWith(`  '${name}@`)),
  );
  const at = section.findIndex((line) => keys.has(line));
  if (at === -1) return undefined;
  const fields: Record<string, string[]> = {};
  for (const line of section.slice(at + 1)) {
    if (!line.startsWith('    ')) break;
    const field = /^ {4}(os|cpu|libc): \[(.*)\]$/.exec(line);
    if (field?.[1] !== undefined && field[2] !== undefined) {
      fields[field[1]] = field[2].split(',').map((value) => value.trim().replaceAll("'", ''));
    }
  }
  return fields;
}

/** A package selector's name and version range: `name`, `name@range`, `@scope/name@range`. */
const selectorName = (selector: string): { name: string; range?: string } => {
  const at = selector.indexOf('@', 1);
  return at === -1
    ? { name: selector }
    : { name: selector.slice(0, at), range: selector.slice(at + 1) };
};

/**
 * Whether the lockfile's `overrides:` drop `dependency` of `parent` with `'-'`, as the workspace's
 * drop the Claude Agent SDK's native executables (`parent>dependency: '-'`, or `dependency: '-'`
 * for every parent), so no install has it. A selector with a version range is read as no drop:
 * the stage cannot tell which versions it covers, so it stops rather than guess.
 */
export function droppedByOverride(lockfile: string, parent: string, dependency: string): boolean {
  return lockfileBlock(lockfile, 'overrides').some((line) => {
    const entry = /^ {2}(?:'([^']+)'|([^\s'][^:]*)): (?:'-'|-)$/.exec(line);
    const key = entry?.[1] ?? entry?.[2];
    if (key === undefined) return false;
    // pnpm's own split: a `>` that follows no space, `|` or `@` (`>=` in a range is not one).
    const split = /[^ |@]>/.exec(key);
    const [parentSelector, childSelector] =
      split === null
        ? [undefined, key]
        : [key.slice(0, split.index + 1), key.slice(split.index + 2)];
    const child = selectorName(childSelector);
    if (child.name !== dependency || child.range !== undefined) return false;
    if (parentSelector === undefined) return true;
    const of = selectorName(parentSelector);
    return of.name === parent && of.range === undefined;
  });
}

/**
 * The workspace packages the host runs as it is installed: the host and, through their
 * `dependencies` alone, every workspace package they depend on, as real folders.
 */
export function workspacePackagesOf(hostDir: string): string[] {
  const seen = new Set<string>();
  const queue = [realpathSync(hostDir)];
  for (let dir = queue.shift(); dir !== undefined; dir = queue.shift()) {
    if (seen.has(dir)) continue;
    seen.add(dir);
    for (const [name, spec] of Object.entries(readManifest(dir).dependencies ?? {})) {
      if (!spec.startsWith('workspace:')) continue;
      const found = installedFrom(dir, name);
      if (found === undefined) {
        throw new Error(`${name}, which ${dir} depends on, is not installed.`);
      }
      queue.push(found);
    }
  }
  return [...seen];
}

/**
 * Where the workspace installs `name` for the packages that depend on it: each one that lists it
 * in its `dependencies` must resolve it to the same folder, so the installer carries the version
 * the harness that loads it was tested with.
 */
export function declaredFolder(name: string, packages: readonly string[]): string {
  const folders = new Set<string>();
  for (const dir of packages) {
    if (readManifest(dir).dependencies?.[name] === undefined) continue;
    const found = installedFrom(dir, name);
    if (found === undefined) throw new Error(`${name}, which ${dir} depends on, is not installed.`);
    folders.add(found);
  }
  const [only, ...others] = folders;
  if (only === undefined) {
    throw new Error(`No package the machine host runs depends on ${name}, which its bundle loads.`);
  }
  if (others.length > 0) {
    throw new Error(
      `The machine host's packages install two copies of ${name}: ${[...folders].join(', ')}.`,
    );
  }
  return only;
}

const describeTarget = (target: StageTarget): string =>
  [
    target.platform,
    target.arch,
    ...(target.platform === 'linux' && target.libc ? [target.libc] : []),
  ].join('-');

/** The install that adds `target`'s optional packages to this machine's own. */
const installFor = (target: StageTarget): string => {
  const both = (mine: string, theirs: string) => [...new Set([mine, theirs])].join(',');
  return `pnpm install --frozen-lockfile --os=${both(process.platform, target.platform)} --cpu=${both(process.arch, target.arch)}`;
};

/**
 * Every package a stage for `target` carries: the run-time packages (`roots`), their
 * `dependencies`, and their `optionalDependencies` that run on `target`, each once.
 */
export function runTimeClosure(input: {
  readonly roots: ReadonlyArray<{ readonly name: string; readonly dir: string }>;
  readonly target: StageTarget;
  readonly lockfile: string;
}): StagedPackage[] {
  const staged = new Map<string, StagedPackage>();
  const queue = [...input.roots];
  for (let next = queue.shift(); next !== undefined; next = queue.shift()) {
    const { name, dir } = next;
    if (CLAUDE_CODE_EXECUTABLES.test(name)) {
      throw new Error(
        `${name} is one of the Claude Agent SDK's own Claude Code executables, which the installer never carries: the SDK runs the person's own claude. pnpm-workspace.yaml's overrides keep it out; install again with them.`,
      );
    }
    const known = staged.get(name);
    if (known !== undefined) {
      if (known.dir !== dir) {
        throw new Error(`The machine host loads two copies of ${name}: ${known.dir} and ${dir}.`);
      }
      continue;
    }
    const manifest = readManifest(dir);
    staged.set(name, { name, version: manifest.version ?? '', dir });
    for (const dependency of Object.keys(manifest.dependencies ?? {})) {
      const found = installedFrom(dir, dependency);
      if (found === undefined) {
        throw new Error(`${dependency}, which ${name} depends on, is not installed.`);
      }
      queue.push({ name: dependency, dir: found });
    }
    for (const [dependency, spec] of Object.entries(manifest.optionalDependencies ?? {})) {
      const found = installedFrom(dir, dependency);
      if (found !== undefined) {
        if (runsOn(readManifest(found), input.target)) queue.push({ name: dependency, dir: found });
        continue;
      }
      const locked = lockedPlatform(input.lockfile, dependency, spec);
      if (locked === undefined) {
        // Only what the overrides drop is in no install; anything else missing is a lockfile the
        // stage cannot read, and a native build it might need.
        if (droppedByOverride(input.lockfile, name, dependency)) continue;
        throw new Error(
          `${dependency}@${spec}, an optional dependency of ${name}, is neither installed on this machine nor in the workspace's lockfile, and no override there drops it ('-'), so the stage cannot tell whether ${describeTarget(input.target)} needs it. Install from the lockfile (${installFor(input.target)}), then stage again.`,
        );
      }
      if (!runsOn(locked, input.target)) continue;
      throw new Error(
        `${dependency}@${spec}, which ${name} needs on ${describeTarget(input.target)}, is not installed on this machine. Install it from the workspace's lockfile first (${installFor(input.target)}), then stage again.`,
      );
    }
  }
  return [...staged.values()];
}

/** A package's own files, without the `node_modules` pnpm makes inside it. */
const ownFiles = (dir: string) => (source: string) =>
  relative(dir, source).split(sep)[0] !== 'node_modules';

/** Refuses to clear a folder that holds anything but an earlier stage. */
const clearStage = (out: string): void => {
  if (existsSync(out) && readdirSync(out).length > 0) {
    const manifest = existsSync(join(out, 'package.json')) ? readManifest(out) : undefined;
    if (manifest?.name !== STAGE_NAME) {
      throw new Error(
        `${out} holds something other than a staged machine host; choose an empty folder.`,
      );
    }
  }
  rmSync(out, { recursive: true, force: true });
  mkdirSync(out, { recursive: true });
};

type PlanInput = {
  readonly target: StageTarget;
  /** Defaults to the host's own. */
  readonly hostDir?: string;
  /** Defaults to the repository's `pnpm-lock.yaml`. */
  readonly lockfile?: string;
  /** Defaults to `MACHINE_RUN_TIME_PACKAGES`. */
  readonly runTimePackages?: readonly string[];
};

/**
 * Every package a stage for `target` carries, from the workspace's install and lockfile, without
 * writing anything: what `stageMachineHost` copies, and what the desktop's `afterPack` requires in
 * the packed app (`apps/desktop/scripts/machine-host-pack.mjs`).
 */
export function planMachineStage(input: PlanInput): StagedPackage[] {
  const hostDir = input.hostDir ?? PACKAGE;
  const lockfile = readFileSync(
    input.lockfile ?? join(hostDir, '..', '..', 'pnpm-lock.yaml'),
    'utf8',
  );
  const packages = workspacePackagesOf(hostDir);
  const roots = (input.runTimePackages ?? MACHINE_RUN_TIME_PACKAGES).map((name) => ({
    name,
    dir: declaredFolder(name, packages),
  }));
  return runTimeClosure({ roots, target: input.target, lockfile });
}

/** Writes the stage for `target` into `out`, replacing an earlier one, and returns what it holds. */
export function stageMachineHost(
  input: PlanInput & {
    readonly out: string;
    /** Where `bundle-machine.ts` wrote the bundle; defaults to the host's `dist/machine`. */
    readonly dist?: string;
  },
): StagedPackage[] {
  const dist = input.dist ?? join(input.hostDir ?? PACKAGE, 'dist', 'machine');
  for (const file of MACHINE_STAGE_FILES) {
    if (!existsSync(join(dist, file))) {
      throw new Error(
        `${join(dist, file)} is missing: build the machine host's bundle first (pnpm --filter @consola/host bundle:machine).`,
      );
    }
  }
  const roots = input.runTimePackages ?? MACHINE_RUN_TIME_PACKAGES;
  const staged = planMachineStage(input);

  const out = resolve(input.out);
  clearStage(out);
  for (const file of MACHINE_STAGE_FILES) cpSync(join(dist, file), join(out, file));
  for (const { name, dir } of staged) {
    cpSync(dir, join(out, 'node_modules', name), {
      recursive: true,
      dereference: true,
      filter: ownFiles(dir),
    });
  }
  const versions = new Map(staged.map((entry) => [entry.name, entry.version]));
  const manifest = {
    name: STAGE_NAME,
    private: true,
    description:
      "Consola's machine host as the desktop installer carries it: its bundle and the packages it loads from beside it (packages/host/scripts/stage-machine.ts).",
    license: 'AGPL-3.0-only',
    dependencies: Object.fromEntries(roots.map((name) => [name, versions.get(name) ?? ''])),
  };
  writeFileSync(join(out, 'package.json'), `${JSON.stringify(manifest, null, 2)}\n`);
  return staged;
}

/** This machine's libc, which npm reads only on Linux. */
const currentLibc = (): string => {
  const header = (process.report.getReport() as { header?: { glibcVersionRuntime?: string } })
    .header;
  return header?.glibcVersionRuntime === undefined ? 'musl' : 'glibc';
};

/** A target on `platform` and `arch`; on Linux, with `libc` (else this machine's). */
const targetOf = (platform: string, arch: string, libc?: string): StageTarget =>
  platform === 'linux' ? { platform, arch, libc: libc ?? currentLibc() } : { platform, arch };

/** This machine, as a stage's target. */
export const currentTarget = (): StageTarget => targetOf(process.platform, process.arch);

if (import.meta.main) {
  const { values } = parseArgs({
    options: {
      out: { type: 'string' },
      platform: { type: 'string', default: process.platform },
      arch: { type: 'string', default: process.arch },
      libc: { type: 'string' },
    },
  });
  if (values.out === undefined) {
    process.stderr.write(
      'Usage: stage-machine.ts --out <dir> [--platform <os>] [--arch <cpu>] [--libc <libc>]\n',
    );
    process.exit(2);
  }
  const target = targetOf(values.platform, values.arch, values.libc);
  try {
    const staged = stageMachineHost({ out: values.out, target });
    process.stdout.write(
      `Staged the machine host for ${describeTarget(target)} in ${relative(process.cwd(), resolve(values.out)) || '.'}: ${staged.map(({ name, version }) => `${name}@${version}`).join(', ')}.\n`,
    );
  } catch (error) {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    process.exit(1);
  }
}
