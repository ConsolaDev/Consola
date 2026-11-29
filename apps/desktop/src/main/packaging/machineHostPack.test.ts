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
  packedAppProblems(appOutDir: string): string[];
  archName(arch: number): string;
  MACHINE_HOST_FILES: string[];
};
const hooks = async (): Promise<Hooks> => (await import(pathToFileURL(HOOKS).href)) as Hooks;

const SDK = '@anthropic-ai/claude-agent-sdk';
const NATIVE = `${SDK}-darwin-arm64`;

const made: string[] = [];
afterEach(() => {
  for (const dir of made.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

const write = (file: string, text: string): void => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
};

/**
 * An app as electron-builder lays it out in its `appOutDir`: Electron's framework (with the links
 * a framework holds), `app.asar` with the app's own `node_modules`, and the machine host in
 * `Contents/Resources/machine-host`. `asarHolds` adds packages to the archive.
 */
const packedApp = async (options: { asarHolds?: string[] } = {}) => {
  const appOutDir = fs.mkdtempSync(path.join(os.tmpdir(), 'consola-packed-'));
  made.push(appOutDir);
  const contents = path.join(appOutDir, 'Consola.app', 'Contents');
  const framework = path.join(contents, 'Frameworks', 'Electron Framework.framework');
  write(path.join(framework, 'Versions', 'A', 'Electron Framework'), 'binary');
  fs.symlinkSync('A', path.join(framework, 'Versions', 'Current'));
  const appSource = fs.mkdtempSync(path.join(os.tmpdir(), 'consola-asar-'));
  made.push(appSource);
  write(path.join(appSource, 'package.json'), '{"name":"consola"}');
  for (const name of ['react', ...(options.asarHolds ?? [])]) {
    write(path.join(appSource, 'node_modules', name, 'package.json'), `{"name":"${name}"}`);
  }
  const resources = path.join(contents, 'Resources');
  fs.mkdirSync(resources, { recursive: true });
  await createPackage(appSource, path.join(resources, 'app.asar'));
  const host = path.join(resources, 'machine-host');
  for (const file of (await hooks()).MACHINE_HOST_FILES) write(path.join(host, file), '{}');
  return { appOutDir, host };
};

describe('the packed app check', () => {
  it('passes an app that carries the machine host and the SDK JavaScript, and no Claude Code', async () => {
    const { appOutDir } = await packedApp();
    expect((await hooks()).packedAppProblems(appOutDir)).toEqual([]);
  });

  it("fails on any of the SDK's own Claude Code executables, beside the machine host or in the archive", async () => {
    const { packedAppProblems } = await hooks();
    const beside = await packedApp();
    write(path.join(beside.host, 'node_modules', NATIVE, 'claude'), 'binary');
    expect(packedAppProblems(beside.appOutDir)).toContainEqual(
      expect.stringMatching(
        /^Consola\.app\/Contents\/Resources\/machine-host\/node_modules\/@anthropic-ai\/claude-agent-sdk-darwin-arm64 is one of the Claude Agent SDK's own Claude Code executables/,
      ),
    );
    const inArchive = await packedApp({ asarHolds: [NATIVE] });
    expect(packedAppProblems(inArchive.appOutDir)).toContainEqual(
      expect.stringMatching(
        /^Consola\.app\/Contents\/Resources\/app\.asar\/node_modules\/@anthropic-ai\/claude-agent-sdk-darwin-arm64 is one/,
      ),
    );
  });

  it('fails on a machine host that is missing, missing the SDK, or holds a link', async () => {
    const { packedAppProblems } = await hooks();
    const none = await packedApp();
    fs.rmSync(none.host, { recursive: true });
    expect(packedAppProblems(none.appOutDir)).toEqual([
      expect.stringMatching(/^The app holds no machine host/),
    ]);
    const noSdk = await packedApp();
    fs.rmSync(path.join(noSdk.host, 'node_modules', SDK), { recursive: true });
    expect(packedAppProblems(noSdk.appOutDir)).toEqual([
      `The machine host has no node_modules/${SDK}/package.json.`,
      `The machine host has no node_modules/${SDK}/sdk.mjs.`,
    ]);
    const linked = await packedApp();
    fs.symlinkSync(os.tmpdir(), path.join(linked.host, 'node_modules', 'elsewhere'));
    expect(packedAppProblems(linked.appOutDir)).toEqual([
      expect.stringMatching(/^The machine host holds a link, node_modules\/elsewhere,/),
    ]);
  });

  it('stages one Mac architecture at a time', async () => {
    const { archName } = await hooks();
    expect(archName(3)).toBe('arm64');
    expect(archName(1)).toBe('x64');
    // A universal build would merge both into one folder, which the stage does not lay out.
    expect(() => archName(4)).toThrow(/arm64 or x64, one at a time/);
  });
});
