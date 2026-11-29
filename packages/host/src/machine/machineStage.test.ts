// @effect-diagnostics nodeBuiltinImport:off - It lays a fixture workspace out on disk and stages from it.
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, describe, expect, it } from 'vite-plus/test';
import {
  droppedByOverride,
  planMachineStage,
  runsOn,
  stageMachineHost,
} from '../../scripts/stage-machine.ts';
import type { StageTarget } from '../../scripts/stage-machine.ts';

/**
 * The stage the desktop installer carries (`scripts/stage-machine.ts`, 42.34), over a workspace of
 * the test's own: a host that depends on an orchestration, which depends on the Claude Agent SDK
 * and on a package with a native build for each platform, as pnpm lays them out.
 */
const SDK = '@anthropic-ai/claude-agent-sdk';
const RUN_TIME = [SDK, 'native'];
const DARWIN_ARM64: StageTarget = { platform: 'darwin', arch: 'arm64' };
const DARWIN_X64: StageTarget = { platform: 'darwin', arch: 'x64' };

/** A lockfile in pnpm's layout, in two YAML documents as pnpm 12 writes it. */
const LOCKFILE = [
  "lockfileVersion: '9.0'",
  '',
  'packages:',
  '',
  '  some-tool@1.0.0:',
  '    resolution: {integrity: sha512-tool}',
  '',
  '---',
  "lockfileVersion: '9.0'",
  '',
  'overrides:',
  "  '@hono/node-server@>=2.0.0 <2.1.6': 2.1.8",
  `  '${SDK}>${SDK}-darwin-arm64': '-'`,
  '',
  'importers:',
  '',
  '  packages/host: {}',
  '',
  'packages:',
  '',
  '  native-darwin-arm64@1.0.0:',
  '    resolution: {integrity: sha512-a}',
  '    cpu: [arm64]',
  '    os: [darwin]',
  '',
  '  native-darwin-x64@1.0.0:',
  '    resolution: {integrity: sha512-b}',
  '    cpu: [x64]',
  '    os: [darwin]',
  '',
  '  native-linux-x64-gnu@1.0.0:',
  '    resolution: {integrity: sha512-c}',
  '    cpu: [x64]',
  '    os: [linux]',
  '    libc: [glibc]',
  '',
  'snapshots:',
  '',
  '  native-darwin-arm64@1.0.0:',
  '    optional: true',
  '',
].join('\n');

const made: string[] = [];
afterEach(() => {
  for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true });
});
const folder = (prefix: string): string => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), prefix)));
  made.push(dir);
  return dir;
};

const write = (file: string, text: string): void => {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, text);
};
const manifest = (dir: string, fields: object): string => {
  write(join(dir, 'package.json'), JSON.stringify(fields));
  return dir;
};

/** The native package's build for each platform, as their manifests name it. */
const NATIVE_BUILDS = {
  'native-darwin-arm64': { os: ['darwin'], cpu: ['arm64'] },
  'native-darwin-x64': { os: ['darwin'], cpu: ['x64'] },
  'native-linux-x64-gnu': { os: ['linux'], cpu: ['x64'], libc: ['glibc'] },
} as const;

/** The fixture workspace; `installed` names the optional native builds this machine has. */
const workspace = (
  installed: ReadonlyArray<keyof typeof NATIVE_BUILDS> = ['native-darwin-arm64'],
) => {
  const root = folder('mh-stage-ws-');
  write(join(root, 'pnpm-lock.yaml'), LOCKFILE);
  const host = manifest(join(root, 'packages', 'host'), {
    name: '@consola/host',
    dependencies: { '@consola/orchestration': 'workspace:*', effect: '4.1.6' },
  });
  for (const file of ['consola-machine-host.mjs', 'claude-history-worker.mjs']) {
    write(join(host, 'dist', 'machine', file), `// ${file}\n`);
  }
  write(join(host, 'dist', 'machine', 'consola-machine-host.meta.json'), '{}');
  // The orchestration depends on the native package and, a workspace package further down, on the
  // harness that depends on the SDK; pnpm links each workspace package into its importer's
  // node_modules.
  const orchestration = manifest(join(root, 'packages', 'orchestration'), {
    name: '@consola/orchestration',
    dependencies: { native: '1.0.0', '@consola/harness-claude': 'workspace:*' },
  });
  const claude = manifest(join(root, 'packages', 'harness-claude'), {
    name: '@consola/harness-claude',
    dependencies: { [SDK]: '0.3.0' },
  });
  mkdirSync(join(host, 'node_modules', '@consola'), { recursive: true });
  symlinkSync(orchestration, join(host, 'node_modules', '@consola', 'orchestration'));
  manifest(join(host, 'node_modules', 'effect'), { name: 'effect', version: '4.1.6' });
  mkdirSync(join(orchestration, 'node_modules', '@consola'), { recursive: true });
  symlinkSync(claude, join(orchestration, 'node_modules', '@consola', 'harness-claude'));

  const store = join(root, 'node_modules', '.pnpm');
  const sdk = manifest(join(store, 'sdk', 'node_modules', SDK), {
    name: SDK,
    version: '0.3.0',
    peerDependencies: { zod: '^4.0.0' },
    optionalDependencies: { [`${SDK}-darwin-arm64`]: '0.3.0' },
  });
  write(join(sdk, 'sdk.mjs'), 'export {};\n');
  // pnpm's own folder inside a package, which no install carries.
  write(join(sdk, 'node_modules', '.bin', 'tool'), '#!/bin/sh\n');
  mkdirSync(join(claude, 'node_modules', '@anthropic-ai'), { recursive: true });
  symlinkSync(sdk, join(claude, 'node_modules', SDK));

  const native = manifest(join(store, 'native', 'node_modules', 'native'), {
    name: 'native',
    version: '1.0.0',
    dependencies: { helper: '^2.0.0' },
    optionalDependencies: {
      'native-darwin-arm64': '1.0.0',
      'native-darwin-x64': '1.0.0',
      'native-linux-x64-gnu': '1.0.0',
    },
  });
  manifest(join(store, 'native', 'node_modules', 'helper'), { name: 'helper', version: '2.1.0' });
  for (const name of installed) {
    const dir = manifest(join(store, 'native', 'node_modules', name), {
      name,
      version: '1.0.0',
      ...NATIVE_BUILDS[name],
    });
    write(join(dir, `${name}.node`), 'native');
  }
  mkdirSync(join(orchestration, 'node_modules'), { recursive: true });
  symlinkSync(native, join(orchestration, 'node_modules', 'native'));
  return { root, host, store, sdk };
};

const stage = (
  ws: ReturnType<typeof workspace>,
  target: StageTarget,
  out = join(folder('mh-stage-'), 'out'),
) => ({
  out,
  staged: stageMachineHost({
    out,
    target,
    hostDir: ws.host,
    lockfile: join(ws.root, 'pnpm-lock.yaml'),
    runTimePackages: RUN_TIME,
  }),
});

/** Every path under `dir`, relative to it, with whether each is a link. */
const tree = (dir: string, prefix = ''): Array<{ path: string; link: boolean }> =>
  readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    const relative = prefix === '' ? name : `${prefix}/${name}`;
    const stat = lstatSync(path);
    return [
      { path: relative, link: stat.isSymbolicLink() },
      ...(stat.isDirectory() ? tree(path, relative) : []),
    ];
  });

describe('the machine host stage', () => {
  it('carries the bundle and, as real files, what it loads with the native build for its target', () => {
    const ws = workspace();
    const { out, staged } = stage(ws, DARWIN_ARM64);
    expect(staged.map(({ name, version }) => `${name}@${version}`).sort()).toEqual([
      `${SDK}@0.3.0`,
      'helper@2.1.0',
      'native-darwin-arm64@1.0.0',
      'native@1.0.0',
    ]);
    const paths = tree(out);
    expect(paths.filter(({ link }) => link)).toEqual([]);
    expect(paths.map(({ path }) => path).sort()).toEqual(
      [
        'claude-history-worker.mjs',
        'consola-machine-host.mjs',
        'node_modules',
        'node_modules/@anthropic-ai',
        `node_modules/${SDK}`,
        `node_modules/${SDK}/package.json`,
        `node_modules/${SDK}/sdk.mjs`,
        'node_modules/helper',
        'node_modules/helper/package.json',
        'node_modules/native',
        'node_modules/native-darwin-arm64',
        'node_modules/native-darwin-arm64/native-darwin-arm64.node',
        'node_modules/native-darwin-arm64/package.json',
        'node_modules/native/package.json',
        'package.json',
      ].sort(),
    );
    // It names what it carries as its dependencies, at the versions it holds; no peer comes along.
    expect(JSON.parse(readFileSync(join(out, 'package.json'), 'utf8'))).toMatchObject({
      name: 'consola-machine-host',
      private: true,
      dependencies: { [SDK]: '0.3.0', native: '1.0.0' },
    });
  });

  it('refuses a target whose native build this machine did not install, naming the install that adds it', () => {
    const ws = workspace();
    expect(() => stage(ws, DARWIN_X64)).toThrow(
      /^native-darwin-x64@1\.0\.0, which native needs on darwin-x64, is not installed on this machine\. Install it from the workspace's lockfile first \(pnpm install --frozen-lockfile --os=[\w,]+ --cpu=[\w,]*x64[\w,]*\), then stage again\.$/,
    );
    // Installed, it is carried, and the other architecture's is not.
    const both = workspace(['native-darwin-arm64', 'native-darwin-x64']);
    const names = stage(both, DARWIN_X64).staged.map(({ name }) => name);
    expect(names).toContain('native-darwin-x64');
    expect(names).not.toContain('native-darwin-arm64');
  });

  it("never carries the Claude Agent SDK's own Claude Code executables", () => {
    // The workspace's overrides drop them: the lockfile lists none, and the stage skips them.
    const ws = workspace();
    expect(stage(ws, DARWIN_ARM64).staged.map(({ name }) => name)).not.toContain(
      `${SDK}-darwin-arm64`,
    );
    // Installed all the same, one stops the stage.
    manifest(join(ws.store, 'sdk', 'node_modules', `${SDK}-darwin-arm64`), {
      name: `${SDK}-darwin-arm64`,
      version: '0.3.0',
      os: ['darwin'],
      cpu: ['arm64'],
    });
    expect(() => stage(ws, DARWIN_ARM64)).toThrow(/own Claude Code executables/);
  });

  it('fails closed on an optional package in no install and not in the lockfile, unless an override drops it', () => {
    const lockfile = (ws: ReturnType<typeof workspace>) => join(ws.root, 'pnpm-lock.yaml');
    // Another Mac's native build the lockfile does not list: the stage cannot tell whether the
    // target needs it, so it stops rather than ship a host without it.
    const unlisted = workspace();
    write(
      lockfile(unlisted),
      LOCKFILE.replace(
        '  native-darwin-x64@1.0.0:\n    resolution: {integrity: sha512-b}\n    cpu: [x64]\n    os: [darwin]\n\n',
        '',
      ),
    );
    for (const target of [DARWIN_ARM64, DARWIN_X64]) {
      expect(() => stage(unlisted, target)).toThrow(
        /^native-darwin-x64@1\.0\.0, an optional dependency of native, is neither installed on this machine nor in the workspace's lockfile, and no override there drops it \('-'\), so the stage cannot tell whether darwin-(arm64|x64) needs it\. Install from the lockfile \(pnpm install --frozen-lockfile [^)]+\), then stage again\.$/,
      );
    }
    // The SDK's own Claude Code executable is skipped only because the overrides drop it.
    const noOverrides = workspace();
    write(
      lockfile(noOverrides),
      LOCKFILE.replace(/^overrides:\n(?: {2}.*\n)*\n/m, ''),
    );
    expect(() => stage(noOverrides, DARWIN_ARM64)).toThrow(
      new RegExp(`^${SDK}-darwin-arm64@0\\.3\\.0, an optional dependency of ${SDK}, is neither installed`),
    );
  });

  it("reads the lockfile's overrides as pnpm does, and a drop only from '-'", () => {
    const lockfile = [
      '---',
      "lockfileVersion: '9.0'",
      '',
      'overrides:',
      "  'parent>dropped': '-'",
      '  everywhere: -',
      "  '@scope/parent>@scope/dropped': '-'",
      "  'ranged@<2>child': '-'",
      "  'parent>ranged-child@<2': '-'",
      "  'kept@>=1.0.0 <1.0.1': 1.0.1",
      "  'parent>replaced': 2.0.0",
      '',
      'importers: {}',
      '',
    ].join('\n');
    expect(droppedByOverride(lockfile, 'parent', 'dropped')).toBe(true);
    expect(droppedByOverride(lockfile, 'other', 'dropped')).toBe(false);
    expect(droppedByOverride(lockfile, 'anyone', 'everywhere')).toBe(true);
    expect(droppedByOverride(lockfile, '@scope/parent', '@scope/dropped')).toBe(true);
    // A range the stage cannot evaluate is no drop, so it stops rather than guess.
    expect(droppedByOverride(lockfile, 'ranged', 'child')).toBe(false);
    expect(droppedByOverride(lockfile, 'parent', 'ranged-child')).toBe(false);
    expect(droppedByOverride(lockfile, 'anyone', 'kept')).toBe(false);
    expect(droppedByOverride(lockfile, 'parent', 'replaced')).toBe(false);
    // The workspace's own overrides drop the SDK's Claude Code executables for the SDK alone.
    const workspaceLockfile = readFileSync(
      join(import.meta.dirname, '..', '..', '..', '..', 'pnpm-lock.yaml'),
      'utf8',
    );
    for (const target of ['darwin-arm64', 'darwin-x64', 'linux-x64', 'win32-x64']) {
      expect(droppedByOverride(workspaceLockfile, SDK, `${SDK}-${target}`)).toBe(true);
    }
    expect(droppedByOverride(workspaceLockfile, SDK, '@ff-labs/fff-bin-darwin-x64')).toBe(false);
  });

  it('plans what it stages without writing anything', () => {
    const ws = workspace();
    const planned = planMachineStage({
      target: DARWIN_ARM64,
      hostDir: ws.host,
      lockfile: join(ws.root, 'pnpm-lock.yaml'),
      runTimePackages: RUN_TIME,
    });
    expect(planned).toEqual(stage(ws, DARWIN_ARM64).staged);
  });

  it('replaces an earlier stage, and refuses to clear a folder that holds anything else', () => {
    const ws = workspace();
    const { out } = stage(ws, DARWIN_ARM64);
    write(join(out, 'left-over.txt'), 'old');
    stage(ws, DARWIN_ARM64, out);
    expect(existsSync(join(out, 'left-over.txt'))).toBe(false);
    const other = folder('mh-stage-other-');
    write(join(other, 'notes.txt'), 'mine');
    expect(() => stage(ws, DARWIN_ARM64, other)).toThrow(/holds something other than a staged/);
    expect(readFileSync(join(other, 'notes.txt'), 'utf8')).toBe('mine');
  });

  it('refuses without the bundle, or a run-time package no package of the host depends on', () => {
    const ws = workspace();
    rmSync(join(ws.host, 'dist'), { recursive: true });
    expect(() => stage(ws, DARWIN_ARM64)).toThrow(/pnpm --filter @consola\/host bundle:machine/);
    const again = workspace();
    expect(() =>
      stageMachineHost({
        out: join(folder('mh-stage-'), 'out'),
        target: DARWIN_ARM64,
        hostDir: again.host,
        lockfile: join(again.root, 'pnpm-lock.yaml'),
        runTimePackages: [...RUN_TIME, 'unknown-package'],
      }),
    ).toThrow(/No package the machine host runs depends on unknown-package/);
  });

  it('reads os, cpu and libc as npm does', () => {
    expect(runsOn({}, DARWIN_ARM64)).toBe(true);
    expect(runsOn({ os: ['darwin'], cpu: ['arm64'] }, DARWIN_ARM64)).toBe(true);
    expect(runsOn({ os: ['darwin'], cpu: ['arm64'] }, DARWIN_X64)).toBe(false);
    expect(runsOn({ os: ['!win32'] }, DARWIN_ARM64)).toBe(true);
    expect(runsOn({ os: ['!darwin'] }, DARWIN_ARM64)).toBe(false);
    const glibc: StageTarget = { platform: 'linux', arch: 'x64', libc: 'glibc' };
    expect(runsOn({ os: ['linux'], libc: ['glibc'] }, glibc)).toBe(true);
    expect(runsOn({ os: ['linux'], libc: ['musl'] }, glibc)).toBe(false);
    // libc counts on Linux alone.
    expect(runsOn({ libc: ['musl'] }, DARWIN_ARM64)).toBe(true);
  });
});
