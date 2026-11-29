import { describe, expect, it } from 'vitest';
import {
  SOCKET_PATH_MAX_BYTES,
  fitsSocket,
  machineHostFolders,
  machineHostLogFile,
  machineHostProgram,
} from './hostProgram';

const facts = (overrides: Partial<Parameters<typeof machineHostProgram>[0]> = {}) => ({
  packaged: false,
  resourcesPath: '/Applications/Consola.app/Contents/Resources',
  appPath: '/work/consola/apps/desktop',
  execPath: '/Applications/Consola.app/Contents/MacOS/Consola',
  isTest: false,
  exists: () => true,
  ...overrides,
});

describe('machineHostProgram', () => {
  it("runs the installer's stage, from its own folder, on Electron's Node", () => {
    expect(machineHostProgram(facts({ packaged: true }))).toEqual({
      program: {
        command: '/Applications/Consola.app/Contents/MacOS/Consola',
        args: [
          '/Applications/Consola.app/Contents/Resources/machine-host/consola-machine-host.mjs',
        ],
        cwd: '/Applications/Consola.app/Contents/Resources/machine-host',
      },
    });
  });

  it("runs development's stage in dev-resources", () => {
    expect(machineHostProgram(facts())).toEqual({
      program: {
        command: '/Applications/Consola.app/Contents/MacOS/Consola',
        args: ['/work/consola/apps/desktop/dev-resources/machine-host/consola-machine-host.mjs'],
        cwd: '/work/consola/apps/desktop/dev-resources/machine-host',
      },
    });
  });

  it('says how to stage it when the stage is not there', () => {
    const located = machineHostProgram(facts({ exists: () => false }));
    expect(located).toEqual({ problem: expect.stringContaining('stage:machine-host') });
    expect(machineHostProgram(facts({ packaged: true, exists: () => false }))).toEqual({
      problem: expect.stringContaining('Reinstall Consola'),
    });
  });

  it('starts, in a test run, only the program the test names, never a stage', () => {
    expect(machineHostProgram(facts({ isTest: true }))).toEqual({
      problem: 'This test run starts no machine host.',
    });
    expect(
      machineHostProgram(facts({ isTest: true, testProgram: '/tmp/sprocket/replayMachine.ts' })),
    ).toEqual({
      program: {
        command: '/Applications/Consola.app/Contents/MacOS/Consola',
        args: ['/tmp/sprocket/replayMachine.ts'],
        cwd: '/tmp/sprocket',
      },
    });
    expect(machineHostProgram(facts({ isTest: true, testProgram: 'relative.ts' }))).toEqual({
      problem: expect.stringContaining('is not there'),
    });
  });
});

describe('machineHostFolders', () => {
  it('keeps the record in the profile and the socket in a short folder of its own', () => {
    const folders = machineHostFolders({
      userData: '/Users/sprocket/Library/Application Support/Consola Dev',
      tmpdir: '/var/folders/zz/zyxvpxvq6csfxvn_n0000000000000/T',
      uid: 501,
    });
    expect(folders.stateDir).toBe(
      '/Users/sprocket/Library/Application Support/Consola Dev/machine-host',
    );
    expect(folders.socketPath).toMatch(
      /^\/var\/folders\/zz\/zyxvpxvq6csfxvn_n0000000000000\/T\/consola-[0-9a-f]{12}\/host\.sock$/,
    );
    expect(fitsSocket(folders.socketPath)).toBe(true);
  });

  it('gives each profile its own socket, and the same one every launch', () => {
    const at = (userData: string) =>
      machineHostFolders({ userData, tmpdir: '/var/folders/zz/T', uid: 501 }).socketPath;
    expect(at('/Users/sprocket/Library/Application Support/Consola')).not.toBe(
      at('/Users/sprocket/Library/Application Support/Consola Dev'),
    );
    expect(at('/Users/sprocket/Library/Application Support/Consola')).toBe(
      at('/Users/sprocket/Library/Application Support/Consola'),
    );
  });

  it('falls back to /tmp, by the user id, when the temporary folder is too long for a socket', () => {
    const tmpdir = `/private/var/${'long-folder-name/'.repeat(6)}T`;
    const folders = machineHostFolders({ userData: '/Users/sprocket/Consola', tmpdir, uid: 501 });
    expect(folders.socketPath).toMatch(/^\/tmp\/consola-501-[0-9a-f]{12}\/host\.sock$/);
    expect(Buffer.byteLength(folders.socketPath)).toBeLessThanOrEqual(SOCKET_PATH_MAX_BYTES);
  });
});

describe('machineHostLogFile', () => {
  it("keeps the installed app's log in the system's logs, and a dev or test run's in its profile", () => {
    const logs = '/Users/sprocket/Library/Logs/Consola';
    const userData = '/Users/sprocket/Library/Application Support/Consola Test';
    expect(machineHostLogFile({ installed: true, logs, userData })).toBe(
      `${logs}/machine-host.log`,
    );
    expect(machineHostLogFile({ installed: false, logs, userData })).toBe(
      `${userData}/logs/machine-host.log`,
    );
  });
});
