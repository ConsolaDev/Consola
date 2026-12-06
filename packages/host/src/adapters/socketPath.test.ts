// @effect-diagnostics nodeBuiltinImport:off - It makes sockets, links and folders on disk, and a process that dies holding a socket.
import { spawn } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  ORCHESTRATION_PROTOCOL_QUERY_PARAM,
  ORCHESTRATION_PROTOCOL_VERSION,
} from '@consola/conversation';
import * as Effect from 'effect/Effect';
import * as Exit from 'effect/Exit';
import { afterEach, describe, expect, it } from 'vite-plus/test';
import WebSocket from 'ws';
import type { ThreadHandle } from '../runtime/threadRuntime.ts';
import { hostEnvironment, listenHost } from './rpcServer.ts';
import type { HostAccess, ServedSession } from './rpcServer.ts';

/**
 * The core's server on a Unix socket: made `0600` in a `0700` folder, never over anything that is
 * not its own, and a socket admitted with no end (`until: null`, as the machine host admits its
 * one client) stays open.
 */

const made: string[] = [];
afterEach(() => {
  for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true });
});
/** A short folder of the test's own: a socket's path holds 103 bytes at most. */
const folder = (): string => {
  const dir = mkdtempSync(join(tmpdir(), 'sock-'));
  made.push(dir);
  return dir;
};

/** A session no call reaches: these tests open sockets and read nothing. */
const session: ServedSession = {
  sessionId: 'session-sprocket-socket',
  environment: hostEnvironment({
    sessionId: 'session-sprocket-socket',
    namesMachine: true,
    sideChats: false,
    subagentThreads: false,
  }),
  runtime: {} as ThreadHandle,
};

/** Every socket opens, served `session`, until it closes. */
const openAccess: HostAccess = {
  auth: {
    policy: 'desktop-managed-local',
    bootstrapMethods: [],
    sessionMethods: [],
    sessionCookieName: 't3_session',
  },
  verify: () => Effect.fail({ missing: true }),
  issueTicket: () => Effect.die('no tickets'),
  admitSocket: () => Effect.succeed({ admitted: true, session, until: null, sessionEnd: null }),
  redactedUrlParams: [],
};

const listenOn = (socketPath: string) =>
  listenHost({ address: { socketPath }, access: openAccess, httpSession: null });

const mode = (path: string) => lstatSync(path).mode & 0o777;

const openSocket = (socketPath: string) =>
  new Promise<WebSocket>((resolve, reject) => {
    const query = `${ORCHESTRATION_PROTOCOL_QUERY_PARAM}=${ORCHESTRATION_PROTOCOL_VERSION}`;
    const socket = new WebSocket(`ws+unix://${socketPath}:/ws?${query}`);
    socket.once('open', () => resolve(socket));
    socket.once('error', reject);
  });

/** A process that listens on `socketPath`, then is killed, leaving its socket behind. */
const leaveStaleSocket = (socketPath: string) =>
  new Promise<void>((resolve, reject) => {
    const child = spawn(
      process.execPath,
      [
        '-e',
        "require('node:net').createServer().listen(process.argv[1], () => process.stdout.write('up'))",
        socketPath,
      ],
      { stdio: ['ignore', 'pipe', 'inherit'] },
    );
    child.stdout.once('data', () => child.kill('SIGKILL'));
    child.once('exit', () => (existsSync(socketPath) ? resolve() : reject(new Error('no socket'))));
  });

describe('listenHost on a Unix socket', () => {
  it('makes its socket 0600 in a 0700 folder, keeps a socket it admitted with no end open, and removes the socket as it stops', async () => {
    const socketPath = join(folder(), 'host', 'machine.sock');
    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const listening = yield* listenOn(socketPath);
          expect(listening.port).toBe(0);
          expect(mode(join(socketPath, '..'))).toBe(0o700);
          expect(lstatSync(socketPath).isSocket()).toBe(true);
          expect(mode(socketPath)).toBe(0o600);

          const socket = yield* Effect.promise(() => openSocket(socketPath));
          // `until: null`: nothing closes it, however long it stays.
          yield* Effect.sleep('300 millis');
          expect(socket.readyState).toBe(WebSocket.OPEN);
          expect(listening.connectedClients()).toBe(1);
          socket.close();
          yield* Effect.promise(
            () => new Promise((resolve) => socket.once('close', () => resolve(undefined))),
          );
        }),
      ),
    );
    expect(existsSync(socketPath)).toBe(false);
  });

  it('refuses a folder of the user’s that others may open, and leaves it as it was', async () => {
    const dir = join(folder(), 'open');
    mkdirSync(dir, { mode: 0o755 });
    chmodSync(dir, 0o755);
    const exit = await Effect.runPromiseExit(Effect.scoped(listenOn(join(dir, 'machine.sock'))));
    expect(Exit.isFailure(exit) ? String(exit.cause) : 'listened').toMatch(
      /may be opened by other users/,
    );
    expect(mode(dir)).toBe(0o755);
    expect(existsSync(join(dir, 'machine.sock'))).toBe(false);
  });

  it('makes a missing folder private', async () => {
    const dir = join(folder(), 'made', 'socket');
    await Effect.runPromise(Effect.scoped(listenOn(join(dir, 'machine.sock'))));
    expect(mode(dir)).toBe(0o700);
  });

  it('takes over a socket a host that died left behind', async () => {
    const socketPath = join(folder(), 'machine.sock');
    await leaveStaleSocket(socketPath);
    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          yield* listenOn(socketPath);
          expect(mode(socketPath)).toBe(0o600);
        }),
      ),
    );
  });

  it('refuses a path that is not its own: a link, a file, a folder that is a link, a socket another host listens on', async () => {
    const refusedOn = (socketPath: string) =>
      Effect.runPromiseExit(Effect.scoped(listenOn(socketPath)));
    const reasonOf = (exit: Exit.Exit<unknown, unknown>) =>
      Exit.isFailure(exit) ? String(exit.cause) : 'listened';

    const dir = folder();
    const target = join(dir, 'target');
    writeFileSync(target, 'not a socket');
    symlinkSync(target, join(dir, 'link.sock'));
    expect(reasonOf(await refusedOn(join(dir, 'link.sock')))).toMatch(/symbolic link/);
    expect(existsSync(target)).toBe(true);

    expect(reasonOf(await refusedOn(target))).toMatch(/not a socket/);
    expect(existsSync(target)).toBe(true);

    const real = join(dir, 'real');
    mkdirSync(real, { mode: 0o700 });
    symlinkSync(real, join(dir, 'linked'));
    expect(reasonOf(await refusedOn(join(dir, 'linked', 'machine.sock')))).toMatch(
      /folder .* is a symbolic link/,
    );

    const socketPath = join(dir, 'machine.sock');
    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          yield* listenOn(socketPath);
          const second = yield* Effect.promise(() => refusedOn(socketPath));
          expect(reasonOf(second)).toMatch(/Another host is listening/);
          expect(lstatSync(socketPath).isSocket()).toBe(true);
        }),
      ),
    );
  });
});
