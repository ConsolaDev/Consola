import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { pathToFileURL } from 'node:url';
import { createPackage } from '@electron/asar';
import { afterEach, describe, expect, it } from 'vitest';

/**
 * electron-builder's hooks for the machine host (`scripts/machine-host-pack.mjs`, 42.34): the
 * check `afterPack` runs on the packed app, over apps laid out as electron-builder lays a Mac's out.
 */
const HOOKS = path.resolve(__dirname, '../../../scripts/machine-host-pack.mjs');

type Hooks = {
  packedAppProblems(appOutDir: string, packed: { arch: string; packages: string[] }): string[];
  machOCpuTypes(head: Buffer): number[] | undefined;
  archName(arch: number): string;
  MACHINE_HOST_FILES: string[];
};
const hooks = async (): Promise<Hooks> => (await import(pathToFileURL(HOOKS).href)) as Hooks;

const SDK = '@anthropic-ai/claude-agent-sdk';
const NATIVE = `${SDK}-darwin-arm64`;
const CLAUDE_CODE = '@anthropic-ai/claude-code';
/** What the stage plans for darwin-arm64, as `planMachineStage` names it. */
const PACKAGES = [SDK, '@ff-labs/fff-node', 'ffi-rs', '@ff-labs/fff-bin-darwin-arm64'];
const ARM64 = { arch: 'arm64', packages: PACKAGES };

/** Mach-O CPU types. */
const CPU_ARM64 = 0x01_00_00_0c;
const CPU_X64 = 0x01_00_00_07;

/** A thin 64-bit Mach-O header for `cpu`, little-endian as both Macs write it. */
const thin = (cpu: number): Buffer => {
  const head = Buffer.alloc(32);
  head.writeUInt32LE(0xfe_ed_fa_cf, 0);
  head.writeUInt32LE(cpu, 4);
  return head;
};

/** A universal (fat) Mach-O header with one slice per CPU. */
const universal = (...cpus: number[]): Buffer => {
  const head = Buffer.alloc(8 + cpus.length * 20);
  head.writeUInt32BE(0xca_fe_ba_be, 0);
  head.writeUInt32BE(cpus.length, 4);
  cpus.forEach((cpu, slice) => head.writeUInt32BE(cpu, 8 + slice * 20));
  return head;
};

const made: string[] = [];
afterEach(() => {
  for (const dir of made.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

const write = (file: string, text: string | Buffer): void => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
};

/** A package's folder: its `package.json`, naming it `name`. */
const pkg = (dir: string, name: string): void =>
  write(path.join(dir, 'package.json'), JSON.stringify({ name }));

/**
 * An app as electron-builder lays it out in its `appOutDir`: Electron's framework (with the links
 * a framework holds), `app.asar` with the app's own `node_modules`, and the machine host in
 * `Contents/Resources/machine-host` with the packages the stage plans for arm64 and their native
 * builds. `asarHolds` adds files to the archive, by path.
 */
const packedApp = async (options: { asarHolds?: Record<string, string> } = {}) => {
  const appOutDir = fs.mkdtempSync(path.join(os.tmpdir(), 'consola-packed-'));
  made.push(appOutDir);
  const contents = path.join(appOutDir, 'Consola.app', 'Contents');
  const framework = path.join(contents, 'Frameworks', 'Electron Framework.framework');
  write(path.join(framework, 'Versions', 'A', 'Electron Framework'), thin(CPU_ARM64));
  fs.symlinkSync('A', path.join(framework, 'Versions', 'Current'));
  const appSource = fs.mkdtempSync(path.join(os.tmpdir(), 'consola-asar-'));
  made.push(appSource);
  write(path.join(appSource, 'package.json'), '{"name":"consola"}');
  pkg(path.join(appSource, 'node_modules', 'react'), 'react');
  for (const [file, text] of Object.entries(options.asarHolds ?? {})) {
    write(path.join(appSource, ...file.split('/')), text);
  }
  const resources = path.join(contents, 'Resources');
  fs.mkdirSync(resources, { recursive: true });
  await createPackage(appSource, path.join(resources, 'app.asar'));
  const host = path.join(resources, 'machine-host');
  for (const file of (await hooks()).MACHINE_HOST_FILES) write(path.join(host, file), '{}');
  const modules = path.join(host, 'node_modules');
  for (const name of PACKAGES) pkg(path.join(modules, name), name);
  write(path.join(modules, '@ff-labs', 'fff-bin-darwin-arm64', 'libfff_c.dylib'), thin(CPU_ARM64));
  write(path.join(modules, 'ffi-rs', 'ffi-rs.node'), universal(CPU_X64, CPU_ARM64));
  return { appOutDir, host, modules };
};

describe('the packed app check', () => {
  it('passes an app that carries the machine host, its packages and their native builds, and no Claude Code', async () => {
    const { appOutDir } = await packedApp();
    expect((await hooks()).packedAppProblems(appOutDir, ARM64)).toEqual([]);
  });

  it("fails on any of the SDK's own Claude Code executables, beside the machine host or in the archive", async () => {
    const { packedAppProblems } = await hooks();
    const beside = await packedApp();
    write(path.join(beside.modules, NATIVE, 'claude'), thin(CPU_ARM64));
    expect(packedAppProblems(beside.appOutDir, ARM64)).toContainEqual(
      `Consola.app/Contents/Resources/machine-host/node_modules/${NATIVE} is Claude Code (${NATIVE}), which Consola never ships: the SDK runs the person's own claude.`,
    );
    const inArchive = await packedApp({
      asarHolds: { [`node_modules/${NATIVE}/package.json`]: `{"name":"${NATIVE}"}` },
    });
    expect(packedAppProblems(inArchive.appOutDir, ARM64)).toEqual([
      `Consola.app/Contents/Resources/app.asar/node_modules/${NATIVE} is Claude Code (${NATIVE}), which Consola never ships: the SDK runs the person's own claude.`,
    ]);
  });

  it("fails on Claude Code by its package name, at any folder, and in the SDK's own folder", async () => {
    const { packedAppProblems } = await hooks();
    // An `npm:` alias, a dependency that pulls in the CLI, and the CLI the SDK once carried.
    const app = await packedApp();
    pkg(path.join(app.modules, 'claude-alias'), CLAUDE_CODE);
    write(path.join(app.modules, SDK, 'cli.js'), '#!/usr/bin/env node\n');
    expect(packedAppProblems(app.appOutDir, ARM64)).toEqual([
      `Consola.app/Contents/Resources/machine-host/node_modules/${SDK}/cli.js is Claude Code inside the Claude Agent SDK's folder, which Consola never ships: the SDK runs the person's own claude.`,
      `Consola.app/Contents/Resources/machine-host/node_modules/claude-alias is Claude Code (its package.json names ${CLAUDE_CODE}), which Consola never ships: the SDK runs the person's own claude.`,
    ]);
    const inArchive = await packedApp({
      asarHolds: {
        'node_modules/sprocket-tool/node_modules/@anthropic-ai/claude-code/package.json': `{"name":"${CLAUDE_CODE}"}`,
        'node_modules/claude-native/package.json': `{"name":"${NATIVE}"}`,
      },
    });
    expect(packedAppProblems(inArchive.appOutDir, ARM64)).toEqual([
      `Consola.app/Contents/Resources/app.asar/node_modules/claude-native is Claude Code (its package.json names ${NATIVE}), which Consola never ships: the SDK runs the person's own claude.`,
      `Consola.app/Contents/Resources/app.asar/node_modules/sprocket-tool/node_modules/${CLAUDE_CODE} is Claude Code (${CLAUDE_CODE}), which Consola never ships: the SDK runs the person's own claude.`,
    ]);
  });

  it("fails on a closed-source SDK anywhere but the machine host's node_modules (CON-221)", async () => {
    const { packedAppProblems } = await hooks();
    const reason = 'desktop main reaches it only through the machine host.';
    // In the archive, where main's own dependencies go, and nested in a package beside the host.
    const inArchive = await packedApp({
      asarHolds: {
        [`node_modules/${SDK}/package.json`]: `{"name":"${SDK}"}`,
        'node_modules/@cursor/sdk/package.json': '{"name":"@cursor/sdk"}',
      },
    });
    pkg(path.join(inArchive.modules, 'sprocket-tool', 'node_modules', SDK), SDK);
    expect(packedAppProblems(inArchive.appOutDir, ARM64)).toEqual([
      `Consola.app/Contents/Resources/app.asar/node_modules/${SDK} is ${SDK}, a closed-source SDK, outside the machine host's node_modules: ${reason}`,
      `Consola.app/Contents/Resources/app.asar/node_modules/@cursor/sdk is @cursor/sdk, a closed-source SDK, outside the machine host's node_modules: ${reason}`,
      `Consola.app/Contents/Resources/machine-host/node_modules/sprocket-tool/node_modules/${SDK} is ${SDK}, a closed-source SDK, outside the machine host's node_modules: ${reason}`,
    ]);
    // Under another name (an `npm:` alias), and a Cursor platform package beside the app.
    const aliased = await packedApp({
      asarHolds: { 'node_modules/agent/package.json': `{"name":"${SDK}"}` },
    });
    pkg(
      path.join(
        aliased.appOutDir,
        'Consola.app',
        'Contents',
        'Frameworks',
        '@cursor',
        'sdk-darwin-arm64',
      ),
      '@cursor/sdk-darwin-arm64',
    );
    expect(packedAppProblems(aliased.appOutDir, ARM64)).toEqual([
      `Consola.app/Contents/Frameworks/@cursor/sdk-darwin-arm64 is @cursor/sdk-darwin-arm64, a closed-source SDK, outside the machine host's node_modules: ${reason}`,
      `Consola.app/Contents/Resources/app.asar/node_modules/agent is ${SDK} (its package.json names it), a closed-source SDK under another name: ${reason}`,
    ]);
    // The Cursor SDK where the stage would carry it, once a host registers its harness, passes.
    const staged = await packedApp();
    pkg(path.join(staged.modules, '@cursor', 'sdk'), '@cursor/sdk');
    pkg(path.join(staged.modules, '@cursor', 'sdk-darwin-arm64'), '@cursor/sdk-darwin-arm64');
    expect(packedAppProblems(staged.appOutDir, ARM64)).toEqual([]);
  });

  it('fails on a machine host that is missing, missing the SDK or a planned package, or holds a link', async () => {
    const { packedAppProblems } = await hooks();
    const none = await packedApp();
    fs.rmSync(none.host, { recursive: true });
    expect(packedAppProblems(none.appOutDir, ARM64)).toEqual([
      expect.stringMatching(/^The app holds no machine host/),
    ]);
    const noSdk = await packedApp();
    fs.rmSync(path.join(noSdk.modules, SDK), { recursive: true });
    expect(packedAppProblems(noSdk.appOutDir, ARM64)).toEqual([
      `The machine host has no node_modules/${SDK}/package.json.`,
      `The machine host has no node_modules/${SDK}/sdk.mjs.`,
    ]);
    // A run-time package, and a native build the stage plans for the architecture.
    const noNatives = await packedApp();
    fs.rmSync(path.join(noNatives.modules, 'ffi-rs'), { recursive: true });
    fs.rmSync(path.join(noNatives.modules, '@ff-labs', 'fff-bin-darwin-arm64'), {
      recursive: true,
    });
    expect(packedAppProblems(noNatives.appOutDir, ARM64)).toEqual([
      'The machine host has no node_modules/ffi-rs/package.json.',
      'The machine host has no node_modules/@ff-labs/fff-bin-darwin-arm64/package.json.',
    ]);
    const linked = await packedApp();
    fs.symlinkSync(os.tmpdir(), path.join(linked.modules, 'elsewhere'));
    expect(packedAppProblems(linked.appOutDir, ARM64)).toEqual([
      expect.stringMatching(/^The machine host holds a link, node_modules\/elsewhere,/),
    ]);
  });

  it('fails on a native build in the machine host for another architecture', async () => {
    const { packedAppProblems } = await hooks();
    const app = await packedApp();
    const dylib = path.join(app.modules, '@ff-labs', 'fff-bin-darwin-arm64', 'libfff_c.dylib');
    write(dylib, thin(CPU_X64));
    write(
      path.join(app.modules, 'ffi-rs', 'linux.node'),
      Buffer.from('\x7fELF\x02\x01\x01', 'latin1'),
    );
    // A Java class file shares a universal file's magic number; text is no native build.
    const javaClass = Buffer.from([0xca, 0xfe, 0xba, 0xbe, 0x00, 0x00, 0x00, 0x41]);
    write(path.join(app.modules, SDK, 'Tool.class'), javaClass);
    expect(packedAppProblems(app.appOutDir, ARM64)).toEqual([
      "The machine host's node_modules/@ff-labs/fff-bin-darwin-arm64/libfff_c.dylib is built for x64, not arm64, the architecture this app is packed for: the stage took another Mac's native build.",
      "The machine host's node_modules/ffi-rs/linux.node is a Linux (ELF) build, which a Mac cannot load.",
    ]);
    // Packed for x64, the arm64 build fails and the universal one passes.
    write(dylib, thin(CPU_ARM64));
    fs.rmSync(path.join(app.modules, 'ffi-rs', 'linux.node'));
    expect(packedAppProblems(app.appOutDir, { arch: 'x64', packages: [SDK] })).toEqual([
      "The machine host's node_modules/@ff-labs/fff-bin-darwin-arm64/libfff_c.dylib is built for arm64, not x64, the architecture this app is packed for: the stage took another Mac's native build.",
    ]);
    expect(() => packedAppProblems(app.appOutDir, { arch: 'universal', packages: [] })).toThrow(
      /arm64 or x64/,
    );
  });

  it("reads a Mach-O file's architectures from its header", async () => {
    const { machOCpuTypes } = await hooks();
    expect(machOCpuTypes(thin(CPU_ARM64))).toEqual([CPU_ARM64]);
    expect(machOCpuTypes(universal(CPU_X64, CPU_ARM64))).toEqual([CPU_X64, CPU_ARM64]);
    const bigEndian = Buffer.alloc(8);
    bigEndian.writeUInt32BE(0xfe_ed_fa_ce, 0);
    bigEndian.writeUInt32BE(18, 4);
    expect(machOCpuTypes(bigEndian)).toEqual([18]);
    expect(machOCpuTypes(Buffer.from('{"name":"ffi-rs"}'))).toBeUndefined();
    expect(machOCpuTypes(Buffer.from([0xca, 0xfe, 0xba, 0xbe, 0, 0, 0, 0x41]))).toBeUndefined();
    // A universal header cut short is not read past its end.
    expect(machOCpuTypes(universal(CPU_X64, CPU_ARM64).subarray(0, 20))).toBeUndefined();
  });

  it('stages one Mac architecture at a time', async () => {
    const { archName } = await hooks();
    expect(archName(3)).toBe('arm64');
    expect(archName(1)).toBe('x64');
    // A universal build would merge both into one folder, which the stage does not lay out.
    expect(() => archName(4)).toThrow(/arm64 or x64, one at a time/);
  });
});
