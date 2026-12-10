import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { MachineHostProcess, MachineHostUnavailable, oldLogOf } from './MachineHostProcess';

/**
 * A stand-in for the machine host: it records each start (its arguments and the variables main
 * sets) and prints the ready line for the socket it was given, then behaves as `FAKE_HOST` says:
 * `serve` until SIGTERM, `crash` a moment after it is ready, `garble` its first line, `stubborn`
 * (ignore SIGTERM), or `refused` (say why on stderr, as the host does, and exit before its ready
 * line).
 */
const FAKE_HOST = `
import { appendFileSync } from 'node:fs';
const argv = process.argv.slice(2);
const socket = argv[argv.indexOf('--socket') + 1];
appendFileSync(process.env.FAKE_HOST_RECORD, JSON.stringify({
  argv,
  electronAsNode: process.env.ELECTRON_RUN_AS_NODE ?? null,
  compileCache: process.env.NODE_COMPILE_CACHE ?? null,
  disableCompileCache: process.env.NODE_DISABLE_COMPILE_CACHE ?? null,
  login: process.env.SPROCKET_LOGIN ?? null,
  cwd: process.cwd(),
}) + '\\n');
const mode = process.env.FAKE_HOST;
if (mode === 'refused') {
  process.stderr.write("consola-machine-host: The socket's folder /tmp/consola-501-sprocket belongs to another user.\\n");
  process.exit(1);
}
if (mode === 'garble') process.stdout.write('hello\\n');
else process.stdout.write(JSON.stringify({ type: 'ready', socket }) + '\\n');
if (mode === 'stubborn') process.on('SIGTERM', () => undefined);
else process.on('SIGTERM', () => process.exit(0));
if (mode === 'crash') setTimeout(() => process.exit(3), 50);
setInterval(() => undefined, 1000);
`;

const made: string[] = [];
const hosts: MachineHostProcess[] = [];
afterEach(async () => {
  await Promise.all(hosts.splice(0).map((host) => host.stop()));
  for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function baseProcessEnv(): NodeJS.ProcessEnv {
  const { NODE_COMPILE_CACHE: _cache, NODE_DISABLE_COMPILE_CACHE: _disable, ...rest } = process.env;
  return rest;
}

function setUp(
  mode: string,
  overrides: Partial<ConstructorParameters<typeof MachineHostProcess>[0]> = {},
) {
  const dir = mkdtempSync(join(tmpdir(), 'consola-mh-'));
  made.push(dir);
  const script = join(dir, 'fake-host.mjs');
  writeFileSync(script, FAKE_HOST);
  const record = join(dir, 'starts.jsonl');
  const lines: string[] = [];
  const baseEnv = (): NodeJS.ProcessEnv => ({
    ...baseProcessEnv(),
    SPROCKET_LOGIN: 'from the login shell',
    FAKE_HOST: mode,
    FAKE_HOST_RECORD: record,
  });
  const options: ConstructorParameters<typeof MachineHostProcess>[0] = {
    program: () => ({ program: { command: process.execPath, args: [script], cwd: dir } }),
    stateDir: join(dir, 'state'),
    socketPath: join(dir, 's', 'host.sock'),
    env: baseEnv,
    log: (line) => lines.push(line),
    restartDelaysMs: [20, 20],
    stopGraceMs: 500,
    ...overrides,
  };
  const host = new MachineHostProcess(options);
  hosts.push(host);
  const starts = () =>
    existsSync(record)
      ? readFileSync(record, 'utf8')
          .trim()
          .split('\n')
          .map(
            (line) =>
              JSON.parse(line) as {
                argv: string[];
                electronAsNode: string | null;
                compileCache: string | null;
                disableCompileCache: string | null;
                login: string | null;
                cwd: string;
              },
          )
      : [];
  return { dir, host, starts, lines, options, baseEnv };
}

const until = async (check: () => boolean, ms = 10_000) => {
  const end = Date.now() + ms;
  while (!check()) {
    if (Date.now() > end) throw new Error('timed out');
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
};

describe('MachineHostProcess', () => {
  it("starts the host on Electron's Node, from the login environment, and is ready on its ready line", async () => {
    const { dir, host, starts } = setUp('serve');
    host.start();
    await expect(host.ready()).resolves.toBe(join(dir, 's', 'host.sock'));
    expect(host.status).toBe('ready');
    const [start] = starts();
    expect(start).toEqual({
      argv: [
        '--state-dir',
        join(dir, 'state'),
        '--socket',
        join(dir, 's', 'host.sock'),
        '--end-with-stdin',
      ],
      electronAsNode: '1',
      compileCache: join(dir, 'state', 'compile-cache'),
      disableCompileCache: null,
      login: 'from the login shell',
      cwd: expect.stringContaining('consola-mh-'),
    });
    if (process.platform !== 'win32') {
      expect(lstatSync(join(dir, 'state')).mode & 0o777).toBe(0o700);
    }
    // Ready asked again answers at once.
    await expect(host.ready(1)).resolves.toBe(join(dir, 's', 'host.sock'));
  });

  it('starts a host that ended unasked again, and tells main it ended', async () => {
    const { host, starts } = setUp('crash');
    let ended = 0;
    host.onExit(() => {
      ended += 1;
    });
    host.start();
    await host.ready();
    await until(() => starts().length >= 2 && ended >= 1);
    expect(ended).toBeGreaterThanOrEqual(1);
  });

  it('stops a host whose first line is not its ready line, and starts it again', async () => {
    const { host, starts, lines } = setUp('garble');
    host.start();
    await until(() => starts().length >= 2);
    expect(lines.some((line) => line.includes('was not its ready line'))).toBe(true);
    await expect(host.ready(50)).rejects.toBeInstanceOf(MachineHostUnavailable);
  });

  it('stops for good on stop: SIGTERM, no start after, and ready refuses', async () => {
    const { host, starts } = setUp('serve');
    host.start();
    await host.ready();
    const pid = host.pid;
    await host.stop();
    expect(host.status).toBe('stopped');
    expect(pid).toBeDefined();
    expect(() => process.kill(pid as number, 0)).toThrow();
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(starts()).toHaveLength(1);
    await expect(host.ready()).rejects.toThrow('Consola is quitting.');
  });

  it('kills a host that does not stop within its grace', async () => {
    const { host } = setUp('stubborn', { stopGraceMs: 200 });
    host.start();
    await host.ready();
    const pid = host.pid as number;
    await host.stop();
    expect(() => process.kill(pid, 0)).toThrow();
  });

  it('gives up on a host that cannot start, saying why in its own last words', async () => {
    for (const withLog of [false, true]) {
      const { dir, options, starts } = setUp('refused');
      const logFile = join(dir, 'logs', 'machine-host.log');
      const host = new MachineHostProcess({
        ...options,
        giveUpAfter: 3,
        ...(withLog ? { logFile } : {}),
      });
      hosts.push(host);
      const waiting = host.ready(10_000);
      host.start();
      await expect(waiting).rejects.toThrow(MachineHostUnavailable);
      expect(host.status).toBe('failed');
      expect(host.failing).toBe(true);
      expect(host.problem).toBe(
        `The machine host stopped before it was ready 3 times in a row, so Consola no longer starts it: The socket's folder /tmp/consola-501-sprocket belongs to another user. Quit and open Consola again to try once more.${withLog ? ` Its log is ${logFile}.` : ''}`,
      );
      await expect(host.ready()).rejects.toThrow('3 times in a row');
      // It is not started again.
      await new Promise((resolve) => setTimeout(resolve, 200));
      expect(starts()).toHaveLength(3);
    }
  });

  it('is failing from a start that ends before it is ready until a start is ready', async () => {
    let launches = 0;
    const seen: boolean[] = [];
    const { options, baseEnv } = setUp('refused');
    const flaky: MachineHostProcess = new MachineHostProcess({
      ...options,
      env: () => {
        launches += 1;
        return { ...baseEnv(), FAKE_HOST: launches === 1 ? 'refused' : 'serve' };
      },
      // As it schedules the start again: the first start ended before its ready line.
      log: (line) => {
        if (line.includes('starting it again')) seen.push(flaky.failing);
      },
    });
    hosts.push(flaky);
    expect(flaky.failing).toBe(false);
    flaky.start();
    expect(flaky.failing).toBe(false);
    await flaky.ready();
    expect(seen).toEqual([true]);
    expect(flaky.failing).toBe(false);
  });

  it('caps its log: past the cap it moves to the old log, at a start', async () => {
    const { dir, options } = setUp('serve');
    const logFile = join(dir, 'logs', 'machine-host.log');
    const host = new MachineHostProcess({ ...options, logFile, logMaxBytes: 1024 });
    hosts.push(host);
    mkdirSync(join(dir, 'logs'));
    writeFileSync(logFile, 'sprocket\n'.repeat(400));
    host.start();
    await host.ready();
    expect(oldLogOf(logFile)).toBe(join(dir, 'logs', 'machine-host.old.log'));
    expect(readFileSync(oldLogOf(logFile), 'utf8')).toBe('sprocket\n'.repeat(400));
    expect(statSync(logFile).size).toBeLessThan(1024);
  });

  it('says why when there is no program, and starts one that appears later', async () => {
    let there = false;
    const { dir, starts, options } = setUp('serve');
    const script = join(dir, 'fake-host.mjs');
    const later = new MachineHostProcess({
      ...options,
      program: () =>
        there
          ? { program: { command: process.execPath, args: [script], cwd: dir } }
          : { problem: 'The machine host is not staged.' },
      log: () => undefined,
    });
    hosts.push(later);
    later.start();
    expect(later.status).toBe('missing');
    await expect(later.ready()).rejects.toThrow('The machine host is not staged.');
    there = true;
    await expect(later.ready()).resolves.toBe(join(dir, 's', 'host.sock'));
    expect(starts()).toHaveLength(1);
  });

  it('lets callers override NODE_COMPILE_CACHE or disable it with NODE_DISABLE_COMPILE_CACHE', async () => {
    const { dir, starts, options, baseEnv } = setUp('serve');
    const customCache = join(dir, 'custom-cache');
    const custom = new MachineHostProcess({
      ...options,
      env: () => ({ ...baseEnv(), NODE_COMPILE_CACHE: customCache }),
    });
    hosts.push(custom);
    custom.start();
    await custom.ready();
    expect(starts()[0]?.compileCache).toBe(customCache);
    await custom.stop();

    const disabledSetup = setUp('serve');
    const disabled = new MachineHostProcess({
      ...disabledSetup.options,
      env: () => ({ ...disabledSetup.baseEnv(), NODE_DISABLE_COMPILE_CACHE: '1' }),
    });
    hosts.push(disabled);
    disabled.start();
    await disabled.ready();
    expect(disabledSetup.starts()[0]?.compileCache).toBeNull();
    expect(disabledSetup.starts()[0]?.disableCompileCache).toBe('1');
  });

  it('leaves an existing world-readable stateDir untouched and omits default NODE_COMPILE_CACHE', async () => {
    if (process.platform === 'win32') return;
    const { dir, starts, options } = setUp('serve');
    mkdirSync(options.stateDir, { recursive: true });
    chmodSync(options.stateDir, 0o755);
    const host = new MachineHostProcess(options);
    hosts.push(host);
    host.start();
    await host.ready();
    expect(lstatSync(join(dir, 'state')).mode & 0o777).toBe(0o755);
    expect(starts()[0]?.compileCache).toBeNull();
  });

  it('waits for an async env without blocking start, and does not spawn if stopped first', async () => {
    const { dir, starts, options, baseEnv } = setUp('serve');
    let resolveEnv!: (env: NodeJS.ProcessEnv) => void;
    const asyncHost = new MachineHostProcess({
      ...options,
      env: () =>
        new Promise<NodeJS.ProcessEnv>((resolve) => {
          resolveEnv = resolve;
        }),
    });
    hosts.push(asyncHost);
    asyncHost.start();
    expect(asyncHost.status).toBe('starting');
    expect(asyncHost.pid).toBeUndefined();
    const waiting = asyncHost.ready();
    resolveEnv(baseEnv());
    await expect(waiting).resolves.toBe(join(dir, 's', 'host.sock'));
    expect(starts()).toHaveLength(1);

    const stoppedSetup = setUp('serve');
    let resolveStoppedEnv!: (env: NodeJS.ProcessEnv) => void;
    const stoppedHost = new MachineHostProcess({
      ...stoppedSetup.options,
      env: () =>
        new Promise<NodeJS.ProcessEnv>((resolve) => {
          resolveStoppedEnv = resolve;
        }),
    });
    hosts.push(stoppedHost);
    stoppedHost.start();
    await stoppedHost.stop();
    resolveStoppedEnv(stoppedSetup.baseEnv());
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(stoppedSetup.starts()).toHaveLength(0);
    expect(stoppedHost.pid).toBeUndefined();
  });
});
