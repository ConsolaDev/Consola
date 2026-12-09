// @effect-diagnostics nodeBuiltinImport:off - Each sandbox is a folder and processes of this machine.
// @effect-diagnostics globalTimers:off - Plain Node: a stop waits on Node's timer for other processes to end.
/**
 * A `SandboxProvider` for tests only, whose sandboxes are this machine: a sandbox is a folder, and
 * the session template's start command (`consola-session-start`) is a process of a session host:
 * the stand-in (`standInHost.ts`), or the one a test names (`sessionHost`:
 * `@consola/cloud-session-e2e` names `@consola/host`'s `replaySession.ts`, the session command over
 * a replayed Claude), with an agent run's file and relay tokens file when the runner names them, as
 * the template's start script hands them on. It runs with the sandbox's variables over the few a local process needs of
 * the test machine's (`PATH`, its home, its temporary folder: `MACHINE_VARIABLES`), so only the
 * machine's fake CLIs are found and none of the runner's own variables (its secret, its keys)
 * reaches the sandbox, as none reaches a provider's. It reads the session's id, pass key and idle
 * minutes from the variables the runner gives a sandbox, as the template's start script does, and
 * gives the host `--follow-socket <tmpdir>/cls-<id>.sock`, as the start script gives it one. The
 * host listens on a free port of loopback, which `exposePort` answers as `http://127.0.0.1:<port>`.
 * The template's finish script (`consola-session-finish`, `SESSION_FINISH_ARGV`) sends the session
 * host SIGTERM, as the template's does, and answers 1 when no host runs; its follow script
 * (`consola-session-follow`, `SESSION_FOLLOW_ARGV`) runs the follow host a test names
 * (`followHost`) as `follow --socket <that path>`, and is not on the template (exit 127) when none
 * is named, as on a template made before it; `mv -f FROM TO` moves a file within the sandbox, as
 * its shell does (the runner puts a session's git token in place so, `GIT_TOKEN_MOVE_ARGV`).
 *
 * Every command is a process group of its own (`detached`), which outlives the process that
 * started it, as a sandbox's commands outlive a runner that dies. A released command
 * (`ProviderCommand.release`) runs on: its pipes are closed in this process, so the host's next
 * write fails (EPIPE, which it outlives), and its `wait` never settles. A sandbox's stop marks it
 * stopped, then sends each recorded group SIGTERM (but a host asked to finish), or SIGKILL with
 * `stopKillsForTests`, as a provider that ends a sandbox at once (E2B) would, and waits for every
 * group to end. With a `root`, each sandbox is `<root>/<id>/` with its record
 * (`SANDBOX_RECORD_FILE`, `localSandboxRecord.ts`), so a provider in another process on the same
 * root attaches to it by its id, starts commands in it and stops it, as another runner taking its
 * session over would; without one, its record is held in memory and only this provider reaches it.
 * With `recordEnvForTests`, and only then, the variables a sandbox was made with are written, as
 * JSON, to `LOCAL_SANDBOX_ENV_FILE` in its folder (readable by this user alone, gone with the
 * sandbox), so a test outside the runner's process can check what a sandbox was given.
 *
 * `bin.test.ts` runs a runner on it (`localRunner.ts`), and so does `@consola/cloud-session-e2e`,
 * against the built cell. It need not pass the whole sandbox contract; `sandboxesFrom` takes its
 * answers.
 */
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { SandboxError } from '@consola/sandbox';
import type {
  Command,
  CreateSandboxOptions,
  ProviderCommand,
  ProviderPort,
  ProviderSandbox,
  SandboxProvider,
} from '@consola/sandbox';
import { SESSION_TEMPLATE } from '@consola/runner-protocol';
import {
  SESSION_FINISH_ARGV,
  SESSION_FOLLOW_ARGV,
  SESSION_START_ARGV,
} from '../core/runnerDecisions.ts';
import { fileStore, memoryStore, writeRecord } from './localSandboxRecord.ts';
import type { LocalSandboxRecord, LocalSandboxStore } from './localSandboxRecord.ts';

/**
 * The runner's secret variables, and the ones it no longer reads (`core/runnerDecisions.ts`), for
 * a test outside this package that starts a runner over this provider: `@consola/cloud-session-e2e`
 * keeps the developer's own out of it.
 */
export { NO_LONGER_READ, RUNNER_SECRET_VARIABLES } from '../core/runnerDecisions.ts';
export { SANDBOX_RECORD_FILE } from './localSandboxRecord.ts';
export type { LocalSandboxRecord } from './localSandboxRecord.ts';

/**
 * Where, in a local sandbox's folder, the variables it was made with are written, as a JSON object
 * of names and values, when a test asks for it (`recordEnvForTests`): for
 * `@consola/cloud-session-e2e`, which reads that a session's sandbox got the workspace's model key
 * and no token. Never by default: they hold the model key, and `scripts/agent-run-smoke.ts` can run
 * `localRunner.ts` with a real one. A provider's sandbox writes no such file.
 */
export const LOCAL_SANDBOX_ENV_FILE = 'local-sandbox-env.json';

/** The session host a sandbox runs unless a test names another: a stand-in, with no agent. */
export const STAND_IN_HOST: readonly string[] = [join(import.meta.dirname, 'standInHost.ts')];

/**
 * What a local process takes of the test machine's environment: where its programs, its home and
 * its temporary files are, and nothing else. The runner's process holds its secret and every key;
 * a sandbox gets only what the runner gives it (`sandboxEnvFor`), over these.
 */
export const MACHINE_VARIABLES: readonly string[] = [
  'PATH',
  'HOME',
  'USERPROFILE',
  'XDG_CONFIG_HOME',
  'XDG_DATA_HOME',
  'XDG_STATE_HOME',
  'XDG_CACHE_HOME',
  'TMPDIR',
  'TMP',
  'TEMP',
  'LANG',
  'LC_ALL',
  'TZ',
];

/** `MACHINE_VARIABLES` from `machine`, the sandbox's variables over them. */
const localProcessEnv = (
  machine: NodeJS.ProcessEnv,
  sandbox: Readonly<Record<string, string>>,
): Record<string, string> => {
  const env: Record<string, string> = {};
  for (const name of MACHINE_VARIABLES) {
    const value = machine[name];
    if (value !== undefined) env[name] = value;
  }
  return { ...env, ...sandbox };
};

/** A local sandbox's id: `local-` and 8 hex digits, made at random, so two runners' never meet. */
const LOCAL_SANDBOX_ID = /^local-[0-9a-f]{8}$/;

/**
 * A follow socket's path takes fewer bytes than this: a Unix socket's path holds 103 (macOS's, with
 * its closing NUL), and the host refuses a longer one as a start failure.
 */
const FOLLOW_SOCKET_PATH_BYTES = 100;

const sameArgv = (argv: readonly string[], script: readonly string[]): boolean =>
  argv.length === script.length && argv.every((arg, index) => arg === script[index]);

/** Signals the process group `pid` leads; one that has ended is nothing. */
const signalGroup = (pid: number, signal: NodeJS.Signals): void => {
  try {
    process.kill(-pid, signal);
  } catch {
    // Ended: nothing of it runs.
  }
};

/** Whether anything of the process group `pid` leads still runs. */
const groupRuns = (pid: number): boolean => {
  try {
    process.kill(-pid, 0);
    return true;
  } catch {
    return false;
  }
};

/** Whether the process `pid` runs. */
const processRuns = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

export type LocalProviderOptions = {
  /**
   * The folder sandboxes are made in, each `<root>/<id>/` with its record
   * (`SANDBOX_RECORD_FILE`), so a provider in another process on the same root attaches to one,
   * starts commands in it and stops it by its id. Without it each sandbox is a temporary folder of
   * its own (`consola-local-sandbox-*`), its record held in this provider's memory alone.
   */
  readonly root?: string;
  /**
   * What node runs for the start script, before the session command's own flags (`session
   * --pass-public-key … --session-id … --follow-socket …`): `STAND_IN_HOST` unless a test names
   * another.
   */
  readonly sessionHost?: readonly string[];
  /**
   * What node runs for the follow script, before `follow --socket <path>`:
   * `@consola/cloud-session-e2e` names `@consola/host`'s `src/session/main.ts`. Without it the
   * follow script is not on the template (exit 127), as on one made before it: the stand-in host
   * has no follow socket.
   */
  readonly followHost?: readonly string[];
  /** The follow script is not on the template (exit 127) even with a follow host named. */
  readonly followMissingForTests?: boolean;
  /** Every sandbox's `stop` never returns and stops nothing, as a provider that hangs would. */
  readonly stopHangsForTests?: boolean;
  /** No sandbox's create ever returns, as a provider whose network call hangs. */
  readonly createHangsForTests?: boolean;
  /**
   * A sandbox's stop ends what it runs at once (SIGKILL), as E2B's destroys a sandbox, so a host
   * that was not asked to finish first prints nothing more.
   */
  readonly stopKillsForTests?: boolean;
  /**
   * Writes the variables each sandbox is made with (its model key among them) to
   * `LOCAL_SANDBOX_ENV_FILE` in its folder, for a test to read. Off unless a test asks.
   */
  readonly recordEnvForTests?: boolean;
};

export class LocalProvider implements SandboxProvider {
  /** The sandboxes this provider made, for a test to find their folders. */
  readonly sandboxes: Array<{ readonly id: string; readonly folder: string }> = [];
  private readonly options: LocalProviderOptions;
  /** Each sandbox's record without a root, by its id: no other process reaches it. */
  private readonly records = new Map<string, LocalSandboxStore>();
  /** The handle `create` made for each sandbox, by its id: a stop by id waits on what it started. */
  private readonly made = new Map<string, LocalSandbox>();

  constructor(options: LocalProviderOptions = {}) {
    this.options = options;
  }

  async create(options: CreateSandboxOptions): Promise<ProviderSandbox> {
    if (this.options.createHangsForTests === true) return new Promise(() => undefined);
    if (options.template !== SESSION_TEMPLATE) {
      throw new SandboxError('not-found', `There is no template named ${options.template}.`);
    }
    const { id, folder, followSocket } = this.makeFolder();
    const record: LocalSandboxRecord = {
      id,
      folder,
      env: { ...options.env },
      followSocket,
      stopped: false,
      pids: [],
      hostPid: null,
      finishing: false,
    };
    let store: LocalSandboxStore;
    if (this.options.root === undefined) {
      store = memoryStore(record);
      this.records.set(id, store);
    } else {
      writeRecord(folder, record);
      store = fileStore(folder);
    }
    this.sandboxes.push({ id, folder });
    if (this.options.recordEnvForTests === true) {
      writeFileSync(join(folder, LOCAL_SANDBOX_ENV_FILE), JSON.stringify(record.env), {
        mode: 0o600,
      });
    }
    const sandbox = new LocalSandbox(store, record, this.options);
    this.made.set(id, sandbox);
    return sandbox;
  }

  /**
   * A new handle on a sandbox this provider made, or, with a root, any provider on it made, in
   * this process or another: its commands are tracked in its record, as the first handle's are.
   */
  async attach(sandboxId: string): Promise<ProviderSandbox> {
    const store = this.storeOf(sandboxId);
    const record = store?.read();
    if (store === undefined || record === undefined || record.stopped) {
      throw new SandboxError('not-found', `There is no sandbox ${sandboxId} to attach to.`);
    }
    return new LocalSandbox(store, record, this.options);
  }

  /**
   * Stops it: through the handle `create` made, when this provider made it, else through a handle
   * on its record. One that is not there, or stopped, is nothing.
   */
  async stop(sandboxId: string): Promise<void> {
    const made = this.made.get(sandboxId);
    if (made !== undefined) return made.stop();
    const store = this.storeOf(sandboxId);
    const record = store?.read();
    if (store === undefined || record === undefined) return;
    await new LocalSandbox(store, record, this.options).stop();
  }

  private storeOf(sandboxId: string): LocalSandboxStore | undefined {
    const { root } = this.options;
    if (root === undefined) return this.records.get(sandboxId);
    return LOCAL_SANDBOX_ID.test(sandboxId) ? fileStore(join(root, sandboxId)) : undefined;
  }

  /**
   * A new sandbox's id, its folder, made `0700` (`<root>/<id>/`, or a temporary folder of its
   * own), and its follow socket's path. Refused, with nothing made, when that path is too long.
   */
  private makeFolder(): { id: string; folder: string; followSocket: string } {
    for (;;) {
      const id = `local-${randomBytes(4).toString('hex')}`;
      if (this.made.has(id)) continue;
      const followSocket = join(tmpdir(), `cls-${id}.sock`);
      const bytes = Buffer.byteLength(followSocket);
      if (bytes >= FOLLOW_SOCKET_PATH_BYTES) {
        throw new SandboxError(
          'invalid',
          `A local sandbox's follow socket would be ${followSocket}, ${bytes} bytes; it needs fewer than ${FOLLOW_SOCKET_PATH_BYTES}, so give the runner a shorter temporary folder (TMPDIR).`,
        );
      }
      const { root } = this.options;
      if (root === undefined) {
        return {
          id,
          folder: mkdtempSync(join(tmpdir(), 'consola-local-sandbox-')),
          followSocket,
        };
      }
      mkdirSync(root, { recursive: true });
      const folder = join(root, id);
      try {
        mkdirSync(folder, { mode: 0o700 });
      } catch (error) {
        // Another provider on the root made one by that id: another id.
        if (error instanceof Error && 'code' in error && error.code === 'EEXIST') continue;
        throw error;
      }
      // `mkdir`'s mode is masked by the umask, so it is set again.
      chmodSync(folder, 0o700);
      return { id, folder, followSocket };
    }
  }
}

/**
 * A command this handle started and still speaks for: whether the handle ended it (so its end is
 * a signal's, null), and whether it was let go (`release`), after which its end is never told.
 */
type Running = {
  readonly pid: number | undefined;
  readonly ended: Promise<number | null>;
  /** The process has exited, whatever its output: `kill` ends nothing more. */
  exited: boolean;
  killed: boolean;
  released: boolean;
};

class LocalSandbox implements ProviderSandbox {
  readonly id: string;
  private readonly folder: string;
  private readonly env: Readonly<Record<string, string>>;
  private readonly followSocket: string;
  private readonly store: LocalSandboxStore;
  private readonly options: LocalProviderOptions;
  private readonly running = new Set<Running>();

  constructor(store: LocalSandboxStore, record: LocalSandboxRecord, options: LocalProviderOptions) {
    this.id = record.id;
    this.folder = record.folder;
    this.env = record.env;
    this.followSocket = record.followSocket;
    this.store = store;
    this.options = options;
  }

  /** Stopped, from this handle or another, or gone with its folder. */
  private get stopped(): boolean {
    return this.store.read()?.stopped ?? true;
  }

  private ensureRunning(): void {
    if (this.stopped) {
      throw new SandboxError('not-running', `Local sandbox ${this.id} has stopped.`);
    }
  }

  private pathOf(path: string): string {
    return join(this.folder, path);
  }

  /**
   * The finish script's work: SIGTERM to the session's host, whichever handle started it, if it
   * runs. Answers its exit code.
   */
  private finishSessionHost(): number {
    const pid = this.store.read()?.hostPid ?? null;
    if (pid === null) return 1;
    const own = [...this.running].find((entry) => entry.pid === pid);
    if (own === undefined ? !processRuns(pid) : own.exited) return 1;
    if (own !== undefined) own.killed = true;
    this.store.update((record) => ({ ...record, finishing: true }));
    try {
      process.kill(pid, 'SIGTERM');
      return 0;
    } catch {
      return 1;
    }
  }

  /**
   * Records `pid` in the sandbox, so a stop from any process signals its group; the session's
   * host as the one the finish script signals. False when the sandbox stopped meanwhile.
   */
  private track(pid: number, isSessionHost: boolean): boolean {
    const tracking = { done: false };
    this.store.update((record) => {
      if (record.stopped) return record;
      tracking.done = true;
      return {
        ...record,
        pids: [...record.pids, pid],
        ...(isSessionHost ? { hostPid: pid, finishing: false } : {}),
      };
    });
    return tracking.done;
  }

  /** `pid` has ended: out of the record, unless the sandbox is stopping, which reads it. */
  private forget(pid: number): void {
    this.store.update((record) =>
      record.stopped || !record.pids.includes(pid)
        ? record
        : {
            ...record,
            pids: record.pids.filter((each) => each !== pid),
            hostPid: record.hostPid === pid ? null : record.hostPid,
            finishing: record.hostPid === pid ? false : record.finishing,
          },
    );
  }

  /**
   * `mv -f FROM TO` within the sandbox's folder, as its shell runs it: exit 0, or 1 with mv's
   * complaint when there is nothing to move. Null for any other command.
   */
  private moved(argv: readonly string[]): { exitCode: number; stderr: string } | null {
    const [program, force, from, to] = argv;
    if (argv.length !== 4 || program !== 'mv' || force !== '-f') return null;
    if (from === undefined || to === undefined) return null;
    try {
      mkdirSync(dirname(this.pathOf(to)), { recursive: true });
      renameSync(this.pathOf(from), this.pathOf(to));
      return { exitCode: 0, stderr: '' };
    } catch {
      return { exitCode: 1, stderr: `mv: cannot move ${from} to ${to}\n` };
    }
  }

  async start(command: Command): Promise<ProviderCommand> {
    this.ensureRunning();
    const env = localProcessEnv(process.env, { ...this.env, ...command.env });
    const isSessionStart = sameArgv(command.argv, SESSION_START_ARGV);
    const followHost =
      this.options.followMissingForTests === true ? undefined : this.options.followHost;
    const isFollow = followHost !== undefined && sameArgv(command.argv, SESSION_FOLLOW_ARGV);
    const isPrintenv = command.argv.length === 1 && command.argv[0] === 'printenv';
    const finished = sameArgv(command.argv, SESSION_FINISH_ARGV) ? this.finishSessionHost() : null;
    const moved = this.moved(command.argv);
    const keyFile = this.pathOf('pass-public-key.pem');
    if (isSessionStart) writeFileSync(keyFile, env.CONSOLA_PASS_PUBLIC_KEY ?? '');
    // `printenv` prints the command's variables, a line each, as a sandbox's would; `mv -f` has
    // moved its file already. Anything else but the template's scripts is not on it, as in a
    // shell: exit 127.
    const argv = isSessionStart
      ? [
          ...(this.options.sessionHost ?? STAND_IN_HOST),
          'session',
          '--pass-public-key',
          keyFile,
          '--session-id',
          env.CONSOLA_SESSION_ID ?? '',
          '--harness',
          'claude',
          '--port',
          '0',
          '--idle-minutes',
          env.CONSOLA_SESSION_IDLE_MINUTES ?? '10',
          // An agent run, as the start script hands it on: its file, and its relay tokens'.
          ...(env.CONSOLA_AGENT_RUN === undefined
            ? []
            : ['--agent-run', this.pathOf(env.CONSOLA_AGENT_RUN)]),
          ...(env.CONSOLA_AGENT_RUN_RELAY_TOKENS_FILE === undefined
            ? []
            : ['--agent-run-relay-tokens', this.pathOf(env.CONSOLA_AGENT_RUN_RELAY_TOKENS_FILE)]),
          '--follow-socket',
          this.followSocket,
        ]
      : isFollow
        ? [...followHost, 'follow', '--socket', this.followSocket]
        : isPrintenv
          ? [
              '-e',
              'for (const [name, value] of Object.entries(process.env)) process.stdout.write(`${name}=${value}\\n`);',
            ]
          : finished !== null
            ? ['-e', `process.exit(${finished})`]
            : moved !== null
              ? [
                  '-e',
                  `process.stderr.write(${JSON.stringify(moved.stderr)}); process.exit(${moved.exitCode})`,
                ]
              : [
                  '-e',
                  `process.stderr.write(${JSON.stringify(`${command.argv[0]}: not found\n`)}); process.exit(127)`,
                ];
    // A process group of its own: it outlives this process, and a stop from any process ends it
    // with all it started.
    const child = spawn(process.execPath, argv, {
      cwd: this.folder,
      env,
      stdio: ['ignore', 'pipe', 'pipe'],
      detached: true,
    });
    const { pid } = child;
    if (pid !== undefined && !this.track(pid, isSessionStart)) {
      signalGroup(pid, 'SIGKILL');
      throw new SandboxError('not-running', `Local sandbox ${this.id} has stopped.`);
    }
    let resolveEnded: (code: number | null) => void = () => undefined;
    const entry: Running = {
      pid,
      ended: new Promise<number | null>((resolve) => {
        resolveEnded = resolve;
      }),
      exited: false,
      killed: false,
      released: false,
    };
    child.stdout?.setEncoding('utf8');
    child.stderr?.setEncoding('utf8');
    child.stdout?.on('data', (chunk: string) => {
      if (!entry.released) command.onStdout?.(chunk);
    });
    child.stderr?.on('data', (chunk: string) => {
      if (!entry.released) command.onStderr?.(chunk);
    });
    child.on('exit', () => {
      entry.exited = true;
    });
    // `close` comes once its output is all read, so every chunk reaches a listener first. A
    // released command's end is told to no one: the handle no longer speaks for it.
    child.on('close', (code, signal) => {
      this.running.delete(entry);
      if (entry.released) return;
      if (pid !== undefined) this.forget(pid);
      resolveEnded(entry.killed || signal !== null || this.stopped ? null : code);
    });
    child.on('error', () => {
      if (!entry.released) resolveEnded(127);
    });
    this.running.add(entry);
    return {
      wait: () => entry.ended,
      kill: async () => {
        if (entry.released || entry.exited || pid === undefined) return;
        entry.killed = true;
        signalGroup(pid, 'SIGTERM');
        await entry.ended;
      },
      release: async () => {
        if (entry.released || !this.running.has(entry)) return;
        entry.released = true;
        this.running.delete(entry);
        // Its pipes close here: nothing more of it is read, and its next write fails (EPIPE).
        child.stdout?.destroy();
        child.stderr?.destroy();
        child.unref();
      },
    };
  }

  async readFile(path: string): Promise<Uint8Array> {
    this.ensureRunning();
    try {
      return new Uint8Array(readFileSync(this.pathOf(path)));
    } catch {
      throw new SandboxError('not-found', `There is no file at ${path}.`);
    }
  }

  async writeFile(path: string, content: Uint8Array): Promise<void> {
    this.ensureRunning();
    mkdirSync(dirname(this.pathOf(path)), { recursive: true });
    writeFileSync(this.pathOf(path), content);
  }

  async exposePort(port: number): Promise<ProviderPort> {
    this.ensureRunning();
    // Loopback needs no credential: a local sandbox's ports are open to this machine.
    return { url: `http://127.0.0.1:${port}` };
  }

  async stop(): Promise<void> {
    if (this.options.stopHangsForTests === true) return new Promise<void>(() => undefined);
    const stopping = { mine: false };
    const record = this.store.update((now) => {
      if (now.stopped) return now;
      stopping.mine = true;
      return { ...now, stopped: true };
    });
    if (record === undefined || !stopping.mine) return;
    // The session host stops on SIGTERM within its own grace, as a sandbox's would be stopped;
    // one the finish script signalled is finishing already. With `stopKillsForTests`, everything
    // ends at once, as in a sandbox its provider destroys.
    for (const entry of this.running) if (!entry.exited) entry.killed = true;
    for (const pid of record.pids) {
      if (this.options.stopKillsForTests === true) signalGroup(pid, 'SIGKILL');
      else if (!(record.finishing && pid === record.hostPid)) signalGroup(pid, 'SIGTERM');
    }
    await Promise.all([...this.running].map((entry) => entry.ended));
    // What another process started, or this one let go, is no child to wait on here.
    while (record.pids.some(groupRuns)) await new Promise((resolve) => setTimeout(resolve, 25));
    rmSync(this.folder, { recursive: true, force: true });
    // Left behind by a host that did not end by itself.
    rmSync(this.followSocket, { force: true });
  }
}
