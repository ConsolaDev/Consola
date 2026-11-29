import { createHash } from 'node:crypto';
import * as path from 'node:path';

/**
 * Where the machine host's program is, and where it keeps its record and its socket.
 *
 * - Packaged, the installer carries the host as `@consola/host`'s stage
 *   (`scripts/stage-machine.ts`, 42.34): `Contents/Resources/machine-host/`, outside the asar
 *   archive, its bundle beside the packages it loads.
 * - In development the same stage is laid out in `apps/desktop/dev-resources/machine-host/`
 *   (`pnpm run stage:machine-host`, which `pnpm run dev` runs first).
 * - A test run starts only the program the test names (`CONSOLA_TEST_MACHINE_HOST`), never the
 *   stage, as it runs no CLI the test did not provide.
 *
 * Either way it runs on Electron's own Node (`ELECTRON_RUN_AS_NODE`), as `process.execPath`.
 */

/** The bundle's file name in a stage (`@consola/host`'s `scripts/bundle-machine.ts`). */
export const MACHINE_HOST_BUNDLE = 'consola-machine-host.mjs';

/** The stage's folder, in the app's resources and in development's `dev-resources/`. */
export const MACHINE_HOST_FOLDER = 'machine-host';

/** The longest Unix socket path the host takes: a `sockaddr_un`'s, less its terminator. */
export const SOCKET_PATH_MAX_BYTES = 103;

/** A program to start the host with: the command, the arguments before the host's own, its folder. */
export interface MachineHostProgram {
  command: string;
  args: string[];
  cwd: string;
}

/** What locating the program reads of the running app. */
export interface ProgramFacts {
  packaged: boolean;
  /** `process.resourcesPath`. */
  resourcesPath: string;
  /** `app.getAppPath()`: `apps/desktop` in development. */
  appPath: string;
  /** `process.execPath`: Electron's binary, run as Node. */
  execPath: string;
  /** A test run of the app (`test-mode.ts`). */
  isTest: boolean;
  /** In a test run, the host's entry the test names (`CONSOLA_TEST_MACHINE_HOST`). */
  testProgram?: string;
  exists: (file: string) => boolean;
}

/** The program to start, or why there is none, in words. */
export function machineHostProgram(
  facts: ProgramFacts,
): { program: MachineHostProgram } | { problem: string } {
  if (facts.isTest) {
    const entry = facts.testProgram;
    if (!entry) return { problem: 'This test run starts no machine host.' };
    if (!path.isAbsolute(entry) || !facts.exists(entry)) {
      return { problem: `The test's machine host ${entry} is not there.` };
    }
    return { program: { command: facts.execPath, args: [entry], cwd: path.dirname(entry) } };
  }
  const folder = facts.packaged
    ? path.join(facts.resourcesPath, MACHINE_HOST_FOLDER)
    : path.join(facts.appPath, 'dev-resources', MACHINE_HOST_FOLDER);
  const bundle = path.join(folder, MACHINE_HOST_BUNDLE);
  if (!facts.exists(bundle)) {
    return {
      problem: facts.packaged
        ? `The machine host is missing from this install (${bundle}). Reinstall Consola.`
        : `The machine host is not staged (${bundle}). Run \`pnpm --filter consola stage:machine-host\`.`,
    };
  }
  return { program: { command: facts.execPath, args: [bundle], cwd: folder } };
}

/** Where the host keeps its record, and the socket main reaches it on. */
export interface MachineHostFolders {
  /** `<userData>/machine-host`, which the host makes private (`0700`) and locks. */
  stateDir: string;
  /** A short path of the host's own, so it fits a Unix socket's address. */
  socketPath: string;
}

/**
 * The host's folders for this profile. The state folder sits in Consola's own, one per profile
 * (the installed app, development and tests each have their own `userData`), since one host locks
 * one state folder. The socket cannot: under `~/Library/Application Support/` a socket path runs
 * close to `SOCKET_PATH_MAX_BYTES` for a short user name. So it goes in a folder of its own in the
 * user's temporary folder (`$TMPDIR` on a Mac, which is the user's alone), named by the profile,
 * and, should that still be too long, in `/tmp`, by the user's id too. The host makes the folder
 * `0700` and refuses one others may open, so a folder someone else made there stops the start
 * rather than exposing the socket.
 */
export function machineHostFolders(input: {
  userData: string;
  tmpdir: string;
  uid: number;
}): MachineHostFolders {
  const profile = createHash('sha256').update(input.userData).digest('hex').slice(0, 12);
  const preferred = path.join(input.tmpdir, `consola-${profile}`, 'host.sock');
  const socketPath = fitsSocket(preferred)
    ? preferred
    : path.join('/tmp', `consola-${input.uid}-${profile}`, 'host.sock');
  return { stateDir: path.join(input.userData, MACHINE_HOST_FOLDER), socketPath };
}

/**
 * Where the host's stderr is kept: the installed app's in the system's logs folder
 * (`~/Library/Logs/Consola/`); a development or test run's in its own profile
 * (`<userData>/logs/`), so it never writes the person's own log.
 */
export function machineHostLogFile(input: {
  /** The installed app: packaged, and no test run. */
  installed: boolean;
  /** `app.getPath('logs')`. */
  logs: string;
  userData: string;
}): string {
  const folder = input.installed ? input.logs : path.join(input.userData, 'logs');
  return path.join(folder, 'machine-host.log');
}

export function fitsSocket(socketPath: string): boolean {
  return Buffer.byteLength(socketPath, 'utf8') <= SOCKET_PATH_MAX_BYTES;
}
