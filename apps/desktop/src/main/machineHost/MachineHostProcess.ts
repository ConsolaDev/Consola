import { spawn as nodeSpawn } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';
import type { MachineHostProgram } from './hostProgram';

/**
 * The machine host as main runs it: one process, started when Consola starts and stopped when it
 * quits (outliving the app is CON-6). Main is its one client.
 *
 * - **Started with Electron's Node, from the person's login environment.** The program's command
 *   is `process.execPath` with `ELECTRON_RUN_AS_NODE=1`, over the login shell's environment
 *   (`LoginEnvironment`), so each session's CLI runs as it would in the person's terminal.
 * - **Ready when it says so.** Its one stdout line, `{"type":"ready","socket":"<path>"}`, naming
 *   the socket main asked for, is when it takes calls. Its logs go to a file of its own
 *   (`logFile`), never to a pipe of main's, which would break as main's process ends.
 * - **It ends with main.** It is given a stdin pipe main never writes and `--end-with-stdin`, so
 *   a Consola that crashed or was killed leaves no host holding the state folder's lock: the pipe
 *   closes and the host stops as on SIGTERM.
 * - **A host that ends unasked is started again**, after a pause that grows with each failure in
 *   a row (`RESTART_DELAYS_MS`), and is reset by a host that stayed up `STEADY_MS`. Every socket
 *   main relays closes with it, and each window's client asks again, resuming from its last
 *   sequence; `onExit` tells main to forget what it had open there.
 * - **A host that cannot start is given up on.** One that ends before its ready line
 *   `GIVE_UP_AFTER` times in a row (its socket folder someone else's, its state folder another
 *   host's) is not started again until Consola is: it is `failed`, and `problem` says why in
 *   words, with the host's own last word from its log.
 * - **Its log is capped.** Past `LOG_MAX_BYTES` it moves to `<name>.old.log` (one generation),
 *   at every start and every `LOG_CHECK_MS` while the host runs.
 */

/** The pauses before each start again, in a row; the last repeats. */
export const RESTART_DELAYS_MS: readonly number[] = [250, 1000, 2000, 5000, 10_000, 30_000];

/** A host that stayed up this long resets the pauses. */
export const STEADY_MS = 60_000;

/** How many starts in a row may end before the ready line before main stops starting it. */
export const GIVE_UP_AFTER = 5;

/** The size past which the host's log moves aside, once. */
export const LOG_MAX_BYTES = 5 * 1024 * 1024;

/** How often the log's size is looked at while the host runs. */
export const LOG_CHECK_MS = 10 * 60_000;

/** How the host's process says why it failed, on stderr (`@consola/host`'s `machine/bin.ts`). */
const HOST_FAILURE_PREFIX = 'consola-machine-host: ';

/** How long `stop` waits after SIGTERM before SIGKILL: past the host's own 15 s grace. */
export const STOP_GRACE_MS = 20_000;

/** The flag that stops the host once its stdin ends (`@consola/host`'s `machine/bin.ts`). */
export const END_WITH_STDIN_FLAG = '--end-with-stdin';

/** Why there is no host to call: it is starting, restarting, stopped or not there at all. */
export class MachineHostUnavailable extends Error {
  constructor(reason: string) {
    super(reason);
    this.name = 'MachineHostUnavailable';
  }
}

export type MachineHostState =
  | 'idle'
  | 'starting'
  | 'ready'
  | 'restarting'
  | 'stopped'
  | 'missing'
  | 'failed';

export interface MachineHostOptions {
  /** Read at every start, so a stage laid out after launch is found. */
  program: () => { program: MachineHostProgram } | { problem: string };
  stateDir: string;
  socketPath: string;
  /** The login environment; read at every start. May resolve asynchronously so startup does not block main. */
  env: () => NodeJS.ProcessEnv | Promise<NodeJS.ProcessEnv>;
  /** Where the host's stderr goes, appended; absent, its lines go to `log`. */
  logFile?: string;
  log?: (line: string) => void;
  spawn?: typeof nodeSpawn;
  restartDelaysMs?: readonly number[];
  steadyMs?: number;
  stopGraceMs?: number;
  giveUpAfter?: number;
  logMaxBytes?: number;
}

/** Where a log past its cap moves: `machine-host.log` → `machine-host.old.log`. */
export function oldLogOf(file: string): string {
  return file.endsWith('.log') ? `${file.slice(0, -'.log'.length)}.old.log` : `${file}.old`;
}

type Waiter = { resolve: (socketPath: string) => void; reject: (error: Error) => void };

function isPromiseLike<T>(value: T | Promise<T>): value is Promise<T> {
  return (
    typeof value === 'object' &&
    value !== null &&
    typeof (value as PromiseLike<T>).then === 'function'
  );
}

export class MachineHostProcess {
  private child: ChildProcess | null = null;
  private state: MachineHostState = 'idle';
  private problemWords = '';
  private failures = 0;
  /** Starts in a row that ended before their ready line. */
  private unready = 0;
  /** The host's last failure line on a stderr main reads (no log file). */
  private lastSaid: string | undefined;
  private restartTimer: NodeJS.Timeout | null = null;
  private logTimer: NodeJS.Timeout | null = null;
  private steadyTimer: NodeJS.Timeout | null = null;
  private readonly waiters = new Set<Waiter>();
  private readonly exitListeners = new Set<() => void>();
  private stopping: Promise<void> | null = null;
  private launchGeneration = 0;

  constructor(private readonly options: MachineHostOptions) {}

  public get status(): MachineHostState {
    return this.state;
  }

  /** The running host's process id, while there is one. */
  public get pid(): number | undefined {
    return this.child?.pid;
  }

  public get socketPath(): string {
    return this.options.socketPath;
  }

  /**
   * Whether the host cannot be counted on now: main gave up on it (`failed`), or its last start
   * ended before it was ready. A start that reaches its ready line clears it.
   */
  public get failing(): boolean {
    return this.state === 'failed' || this.unready > 0;
  }

  /** Why there is no host, in words, while it is `missing` or `failed`. */
  public get problem(): string | undefined {
    return this.state === 'missing' || this.state === 'failed' ? this.problemWords : undefined;
  }

  /** Starts the host, once; a host already starting or running is left as it is. */
  public start(): void {
    if (this.state !== 'idle' && this.state !== 'missing') return;
    this.launch();
  }

  /**
   * The socket, once the host is ready: at once when it is, else when it next says so, within
   * `timeoutMs`. Rejects with `MachineHostUnavailable` (in words) otherwise.
   */
  public ready(timeoutMs = 30_000): Promise<string> {
    if (this.state === 'ready') return Promise.resolve(this.options.socketPath);
    if (this.state === 'stopped') {
      return Promise.reject(new MachineHostUnavailable('Consola is quitting.'));
    }
    // A stage laid out since the last look is started now.
    if (this.state === 'missing') this.launch();
    if (this.state === 'missing' || this.state === 'failed') {
      return Promise.reject(new MachineHostUnavailable(this.problemWords));
    }
    return new Promise<string>((resolve, reject) => {
      const waiter: Waiter = {
        resolve: (socketPath) => {
          clearTimeout(timer);
          resolve(socketPath);
        },
        reject: (error) => {
          clearTimeout(timer);
          reject(error);
        },
      };
      const timer = setTimeout(() => {
        this.waiters.delete(waiter);
        reject(
          new MachineHostUnavailable(
            this.state === 'restarting'
              ? 'The machine host is starting again.'
              : 'The machine host is starting.',
          ),
        );
      }, timeoutMs);
      this.waiters.add(waiter);
    });
  }

  /** Calls `listener` each time a host that was ready ends; returns the unsubscribe. */
  public onExit(listener: () => void): () => void {
    this.exitListeners.add(listener);
    return () => this.exitListeners.delete(listener);
  }

  /**
   * Stops the host for good: SIGTERM (every session closes, then its composition), SIGKILL past
   * `stopGraceMs`. Resolves once it has exited. No start follows.
   */
  public stop(): Promise<void> {
    if (this.stopping) return this.stopping;
    this.state = 'stopped';
    this.launchGeneration += 1;
    this.clearTimers();
    this.rejectWaiters(new MachineHostUnavailable('Consola is quitting.'));
    const child = this.child;
    if (!child || child.exitCode !== null || child.signalCode !== null) {
      this.stopping = Promise.resolve();
      return this.stopping;
    }
    this.stopping = new Promise<void>((resolve) => {
      const kill = setTimeout(
        () => child.kill('SIGKILL'),
        this.options.stopGraceMs ?? STOP_GRACE_MS,
      );
      child.once('exit', () => {
        clearTimeout(kill);
        resolve();
      });
      child.kill('SIGTERM');
    });
    return this.stopping;
  }

  private launch(): void {
    const located = this.options.program();
    if ('problem' in located) {
      this.state = 'missing';
      this.problemWords = located.problem;
      this.log(`The machine host is not started: ${located.problem}`);
      this.rejectWaiters(new MachineHostUnavailable(located.problem));
      return;
    }
    this.state = this.failures > 0 ? 'restarting' : 'starting';
    const { program } = located;
    const generation = ++this.launchGeneration;
    let envResult: NodeJS.ProcessEnv | Promise<NodeJS.ProcessEnv>;
    try {
      envResult = this.options.env();
    } catch (error) {
      this.log(`The machine host did not start: ${String(error)}`);
      if (this.gaveUp()) return;
      this.scheduleRestart();
      return;
    }
    if (isPromiseLike(envResult)) {
      void envResult.then(
        (resolvedEnv) => {
          if (this.state === 'stopped' || this.launchGeneration !== generation) return;
          this.spawnChild(program, resolvedEnv);
        },
        (error: unknown) => {
          if (this.state === 'stopped' || this.launchGeneration !== generation) return;
          this.log(`The machine host did not start: ${String(error)}`);
          if (this.gaveUp()) return;
          this.scheduleRestart();
        },
      );
      return;
    }
    this.spawnChild(program, envResult);
  }

  private spawnChild(program: MachineHostProgram, baseEnv: NodeJS.ProcessEnv): void {
    const args = [
      ...program.args,
      '--state-dir',
      this.options.stateDir,
      '--socket',
      this.options.socketPath,
      END_WITH_STDIN_FLAG,
    ];
    const compileCache =
      !('NODE_COMPILE_CACHE' in baseEnv) && !('NODE_DISABLE_COMPILE_CACHE' in baseEnv)
        ? this.defaultCompileCache()
        : undefined;
    const env: NodeJS.ProcessEnv = {
      ...(compileCache ? { NODE_COMPILE_CACHE: compileCache } : {}),
      ...baseEnv,
      ELECTRON_RUN_AS_NODE: '1',
    };
    const stderr = this.openLog();
    let child: ChildProcess;
    try {
      child = (this.options.spawn ?? nodeSpawn)(program.command, args, {
        cwd: program.cwd,
        env,
        stdio: ['pipe', 'pipe', stderr ?? 'pipe'],
      });
    } catch (error) {
      if (stderr !== undefined) fs.closeSync(stderr);
      this.log(`The machine host did not start: ${String(error)}`);
      if (this.gaveUp()) return;
      this.scheduleRestart();
      return;
    }
    // The child holds its own copy of the log's descriptor.
    if (stderr !== undefined) fs.closeSync(stderr);
    this.child = child;
    let ready = false;
    let stdout = '';
    child.stdout?.setEncoding('utf8');
    child.stdout?.on('data', (chunk: string) => {
      if (ready) {
        this.log(`The machine host wrote on stdout: ${chunk.trim()}`);
        return;
      }
      stdout += chunk;
      const end = stdout.indexOf('\n');
      if (end === -1) return;
      const line = stdout.slice(0, end);
      if (!this.isReadyLine(line)) {
        this.log(`The machine host's first line was not its ready line: ${line.slice(0, 200)}`);
        child.kill('SIGTERM');
        return;
      }
      ready = true;
      this.becameReady();
    });
    child.stderr?.setEncoding('utf8');
    child.stderr?.on('data', (chunk: string) => {
      for (const line of chunk.split('\n')) {
        if (line.trim() === '') continue;
        if (line.startsWith(HOST_FAILURE_PREFIX)) this.lastSaid = line;
        this.log(line);
      }
    });
    // Nothing is ever written; an error on it is the host's end, which `exit` reports.
    child.stdin?.on('error', () => undefined);
    child.once('error', (error) => this.log(`The machine host failed: ${error.message}`));
    child.once('exit', (code, signal) => this.exited(child, ready, code, signal));
  }

  /**
   * The V8 bytecode compile cache inside `stateDir`, once `stateDir` is confirmed to be our own
   * private (`0700`) folder.
   *
   * Node creates `NODE_COMPILE_CACHE` (and its parents) with the default umask (`0755`) before the
   * host's `prepareStateFolder` runs, which refuses a `stateDir` others may open. Creating a
   * missing `stateDir` at `0700` here keeps warm-start bytecode caching working on fresh installs
   * while leaving any existing path (a link, another user's folder, or a `0755` folder) untouched
   * for `prepareStateFolder` to check.
   */
  private defaultCompileCache(): string | undefined {
    const dir = this.options.stateDir;
    const cacheDir = path.join(dir, 'compile-cache');
    try {
      const stat = fs.lstatSync(dir);
      if (!stat.isDirectory()) return undefined;
      if (process.platform !== 'win32') {
        const uid = typeof process.getuid === 'function' ? process.getuid() : undefined;
        if (uid !== undefined && stat.uid !== uid) return undefined;
        if ((stat.mode & 0o077) !== 0) return undefined;
      }
      return cacheDir;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') return undefined;
    }
    try {
      fs.mkdirSync(path.dirname(dir), { recursive: true });
      fs.mkdirSync(dir, { mode: 0o700 });
      if (process.platform !== 'win32') fs.chmodSync(dir, 0o700);
      return cacheDir;
    } catch {
      return undefined;
    }
  }

  private isReadyLine(line: string): boolean {
    try {
      const parsed: unknown = JSON.parse(line);
      return (
        typeof parsed === 'object' &&
        parsed !== null &&
        (parsed as Record<string, unknown>).type === 'ready' &&
        (parsed as Record<string, unknown>).socket === this.options.socketPath
      );
    } catch {
      return false;
    }
  }

  private becameReady(): void {
    if (this.state === 'stopped') return;
    this.state = 'ready';
    this.unready = 0;
    if (this.options.logFile && !this.logTimer) {
      this.logTimer = setInterval(() => this.capLog(), LOG_CHECK_MS);
      this.logTimer.unref();
    }
    this.steadyTimer = setTimeout(() => {
      this.failures = 0;
    }, this.options.steadyMs ?? STEADY_MS);
    for (const waiter of [...this.waiters]) waiter.resolve(this.options.socketPath);
    this.waiters.clear();
  }

  private exited(
    child: ChildProcess,
    wasReady: boolean,
    code: number | null,
    signal: NodeJS.Signals | null,
  ): void {
    if (this.child === child) this.child = null;
    if (this.steadyTimer) clearTimeout(this.steadyTimer);
    this.steadyTimer = null;
    if (this.logTimer) clearInterval(this.logTimer);
    this.logTimer = null;
    if (wasReady) {
      for (const listener of this.exitListeners) {
        try {
          listener();
        } catch (error) {
          this.log(`A listener of the machine host's end failed: ${String(error)}`);
        }
      }
    }
    if (this.state === 'stopped') return;
    if (!wasReady && this.gaveUp()) return;
    this.log(`The machine host ended (${signal ?? `code ${code}`}); starting it again.`);
    this.scheduleRestart();
  }

  /**
   * Counts a start that ended before its ready line; past `GIVE_UP_AFTER` in a row, stops
   * starting the host, says why, and tells every waiter. True when it gave up.
   */
  private gaveUp(): boolean {
    this.unready += 1;
    if (this.unready < (this.options.giveUpAfter ?? GIVE_UP_AFTER)) return false;
    this.state = 'failed';
    const said = this.lastHostWord();
    const log = this.options.logFile ? ` Its log is ${this.options.logFile}.` : '';
    this.problemWords = `The machine host stopped before it was ready ${this.unready} times in a row, so Consola no longer starts it${said ? `: ${said}` : '.'} Quit and open Consola again to try once more.${log}`;
    this.log(this.problemWords);
    this.rejectWaiters(new MachineHostUnavailable(this.problemWords));
    return true;
  }

  /** The host's own last word on why it failed (`consola-machine-host: …`), from its log. */
  private lastHostWord(): string | undefined {
    let text = this.lastSaid ?? '';
    const file = this.options.logFile;
    if (file) {
      try {
        const size = fs.statSync(file).size;
        const length = Math.min(size, 8192);
        const buffer = Buffer.alloc(length);
        const fd = fs.openSync(file, 'r');
        try {
          fs.readSync(fd, buffer, 0, length, size - length);
        } finally {
          fs.closeSync(fd);
        }
        text = buffer.toString('utf8');
      } catch {
        // No log to read: the reason stays the count alone.
      }
    }
    const line = text
      .split('\n')
      .reverse()
      .find((candidate) => candidate.startsWith(HOST_FAILURE_PREFIX));
    return line?.slice(HOST_FAILURE_PREFIX.length).trim().slice(0, 400);
  }

  /** Moves a log past `LOG_MAX_BYTES` to `<name>.old.log`, replacing the one there. */
  private capLog(): void {
    const file = this.options.logFile;
    if (!file) return;
    try {
      if (fs.statSync(file).size <= (this.options.logMaxBytes ?? LOG_MAX_BYTES)) return;
      // Copied, then emptied in place: the running host keeps appending to the same file.
      fs.copyFileSync(file, oldLogOf(file));
      fs.truncateSync(file, 0);
    } catch {
      // None yet, or unreadable: nothing to cap.
    }
  }

  private scheduleRestart(): void {
    if (this.state === 'stopped') return;
    this.state = 'restarting';
    const delays = this.options.restartDelaysMs ?? RESTART_DELAYS_MS;
    const delay = delays[Math.min(this.failures, delays.length - 1)] ?? 1000;
    this.failures += 1;
    this.restartTimer = setTimeout(() => {
      this.restartTimer = null;
      this.launch();
    }, delay);
  }

  private openLog(): number | undefined {
    const file = this.options.logFile;
    if (!file) return undefined;
    this.capLog();
    try {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      return fs.openSync(file, 'a', 0o600);
    } catch (error) {
      this.log(`The machine host's log ${file} cannot be opened: ${String(error)}`);
      return undefined;
    }
  }

  private clearTimers(): void {
    if (this.restartTimer) clearTimeout(this.restartTimer);
    if (this.steadyTimer) clearTimeout(this.steadyTimer);
    if (this.logTimer) clearInterval(this.logTimer);
    this.restartTimer = null;
    this.steadyTimer = null;
    this.logTimer = null;
  }

  private rejectWaiters(error: Error): void {
    for (const waiter of [...this.waiters]) waiter.reject(error);
    this.waiters.clear();
  }

  private log(line: string): void {
    (this.options.log ?? ((text: string) => console.info(`[machine host] ${text}`)))(line);
  }
}
