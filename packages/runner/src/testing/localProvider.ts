// @effect-diagnostics nodeBuiltinImport:off - Each sandbox is a folder and processes of this machine.
/**
 * A `SandboxProvider` for tests only, whose sandboxes are this machine: a sandbox is a temporary
 * folder, and the session template's start command (`consola-session-start`) is a process of a
 * session host: the stand-in (`standInHost.ts`), or the one a test names (`sessionHost`:
 * `@consola/cloud-session-e2e` names `@consola/host`'s `replaySession.ts`, the session command over
 * a replayed Claude), with an agent run's file and relay tokens file when the runner names them, as
 * the template's start script hands them on. It runs with the sandbox's variables over the few a local process needs of
 * the test machine's (`PATH`, its home, its temporary folder: `MACHINE_VARIABLES`), so only the
 * machine's fake CLIs are found and none of the runner's own variables (its secret, its keys)
 * reaches the sandbox, as none reaches a provider's. It reads the session's id, pass key and idle
 * minutes from the variables the runner gives a sandbox, as the template's start script does, and
 * listens on a free port of loopback, which `exposePort` answers as `http://127.0.0.1:<port>`.
 * The template's finish script (`consola-session-finish`, `SESSION_FINISH_ARGV`) sends the session
 * host SIGTERM, as the template's does, and answers 1 when no host runs; `mv -f FROM TO` moves a
 * file within the sandbox, as its shell does (the runner puts a session's git token in place so,
 * `GIT_TOKEN_MOVE_ARGV`); a sandbox's stop sends
 * SIGTERM to what still runs that was not asked to finish, or SIGKILL with `stopKillsForTests`,
 * as a provider that ends a sandbox at once (E2B) would. With `recordEnvForTests`, and only then,
 * the variables a sandbox was made with are written, as JSON, to `LOCAL_SANDBOX_ENV_FILE` in its
 * folder (readable by this user alone, gone with the sandbox), so a test outside the runner's
 * process can check what a sandbox was given.
 *
 * `bin.test.ts` runs a runner on it (`localRunner.ts`), and so does `@consola/cloud-session-e2e`,
 * against the built cell. It need not pass the whole sandbox contract; `sandboxesFrom` takes its
 * answers.
 */
import { spawn } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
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
import { SESSION_FINISH_ARGV, SESSION_START_ARGV } from '../core/runnerDecisions.ts';

/**
 * The runner's secret variables, and the ones it no longer reads (`core/runnerDecisions.ts`), for
 * a test outside this package that starts a runner over this provider: `@consola/cloud-session-e2e`
 * keeps the developer's own out of it.
 */
export { NO_LONGER_READ, RUNNER_SECRET_VARIABLES } from '../core/runnerDecisions.ts';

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

/** What the provider started, for a test to check that nothing outlives its sandbox. */
export type LocalSandboxRecord = {
  readonly id: string;
  readonly folder: string;
  /** The pids of every process started in it. */
  readonly pids: number[];
  stopped: boolean;
};

export type LocalProviderOptions = {
  /**
   * What node runs for the start script, before the session command's own flags (`session
   * --pass-public-key … --session-id …`): `STAND_IN_HOST` unless a test names another.
   */
  readonly sessionHost?: readonly string[];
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
  readonly sandboxes: LocalSandboxRecord[] = [];
  private readonly options: LocalProviderOptions;
  /** The handle each sandbox was made with, by its id, for `attach` and `stop` by id. */
  private readonly handles = new Map<string, LocalSandbox>();

  constructor(options: LocalProviderOptions = {}) {
    this.options = options;
  }

  async create(options: CreateSandboxOptions): Promise<ProviderSandbox> {
    if (this.options.createHangsForTests === true) return new Promise(() => undefined);
    if (options.template !== SESSION_TEMPLATE) {
      throw new SandboxError('not-found', `There is no template named ${options.template}.`);
    }
    const record: LocalSandboxRecord = {
      id: `local-${this.sandboxes.length + 1}`,
      folder: mkdtempSync(join(tmpdir(), 'consola-local-sandbox-')),
      pids: [],
      stopped: false,
    };
    this.sandboxes.push(record);
    if (this.options.recordEnvForTests === true) {
      writeFileSync(
        join(record.folder, LOCAL_SANDBOX_ENV_FILE),
        JSON.stringify({ ...options.env }),
        { mode: 0o600 },
      );
    }
    const sandbox = new LocalSandbox(
      record,
      { ...options.env },
      this.options.sessionHost ?? STAND_IN_HOST,
      this.options.stopHangsForTests === true,
      this.options.stopKillsForTests === true,
    );
    this.handles.set(record.id, sandbox);
    return sandbox;
  }

  /** The handle `create` made: a local sandbox's processes are this process's children. */
  async attach(sandboxId: string): Promise<ProviderSandbox> {
    const sandbox = this.handles.get(sandboxId);
    if (sandbox === undefined || sandbox.stopped) {
      throw new SandboxError('not-found', `There is no sandbox ${sandboxId} to attach to.`);
    }
    return sandbox;
  }

  /** Stops it through the handle `create` made; one it never made, or stopped, is nothing. */
  async stop(sandboxId: string): Promise<void> {
    await this.handles.get(sandboxId)?.stop();
  }
}

/**
 * A command still running, whether the runner ended it (so its end is a signal's, null), and
 * whether it is the session's host, which the finish script signals.
 */
type Running = {
  readonly child: ChildProcess;
  readonly ended: Promise<number | null>;
  readonly isSessionHost: boolean;
  killed: boolean;
  /** Sent SIGTERM by the finish script: it is finishing, and a stop sends it nothing more. */
  finishing: boolean;
};

class LocalSandbox implements ProviderSandbox {
  readonly id: string;
  private readonly record: LocalSandboxRecord;
  private readonly env: Readonly<Record<string, string>>;
  private readonly running = new Set<Running>();
  private readonly sessionHost: readonly string[];
  private readonly stopHangs: boolean;
  private readonly stopKills: boolean;

  constructor(
    record: LocalSandboxRecord,
    env: Readonly<Record<string, string>>,
    sessionHost: readonly string[],
    stopHangs: boolean,
    stopKills: boolean,
  ) {
    this.id = record.id;
    this.record = record;
    this.env = env;
    this.sessionHost = sessionHost;
    this.stopHangs = stopHangs;
    this.stopKills = stopKills;
  }

  /** The finish script's work: SIGTERM to the session's host, if one runs. Answers its exit code. */
  private finishSessionHost(): number {
    const host = [...this.running].find(
      (entry) =>
        entry.isSessionHost && entry.child.exitCode === null && entry.child.signalCode === null,
    );
    if (host === undefined) return 1;
    host.killed = true;
    host.finishing = true;
    host.child.kill('SIGTERM');
    return 0;
  }

  get stopped(): boolean {
    return this.record.stopped;
  }

  private ensureRunning(): void {
    if (this.record.stopped) {
      throw new SandboxError('not-running', `Local sandbox ${this.id} has stopped.`);
    }
  }

  private pathOf(path: string): string {
    return join(this.record.folder, path);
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
    const isSessionStart =
      command.argv.length === SESSION_START_ARGV.length &&
      command.argv.every((arg, index) => arg === SESSION_START_ARGV[index]);
    const isPrintenv = command.argv.length === 1 && command.argv[0] === 'printenv';
    const isFinish =
      command.argv.length === SESSION_FINISH_ARGV.length &&
      command.argv.every((arg, index) => arg === SESSION_FINISH_ARGV[index]);
    const finished = isFinish ? this.finishSessionHost() : null;
    const moved = this.moved(command.argv);
    const keyFile = this.pathOf('pass-public-key.pem');
    if (isSessionStart) writeFileSync(keyFile, env.CONSOLA_PASS_PUBLIC_KEY ?? '');
    // `printenv` prints the command's variables, a line each, as a sandbox's would; `mv -f` has
    // moved its file already. Anything else but the start script is not on this template, as in
    // a shell: exit 127.
    const argv = isSessionStart
      ? [
          ...this.sessionHost,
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
        ]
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
    const child = spawn(process.execPath, argv, {
      cwd: this.record.folder,
      env,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    if (child.pid !== undefined) this.record.pids.push(child.pid);
    child.stdout?.setEncoding('utf8');
    child.stderr?.setEncoding('utf8');
    child.stdout?.on('data', (chunk: string) => command.onStdout?.(chunk));
    child.stderr?.on('data', (chunk: string) => command.onStderr?.(chunk));
    let resolveEnded: (code: number | null) => void = () => undefined;
    const entry: Running = {
      child,
      ended: new Promise<number | null>((resolve) => {
        resolveEnded = resolve;
      }),
      isSessionHost: isSessionStart,
      killed: false,
      finishing: false,
    };
    // `close` comes once its output is all read, so every chunk reaches a listener first.
    child.on('close', (code, signal) =>
      resolveEnded(entry.killed || signal !== null ? null : code),
    );
    child.on('error', () => resolveEnded(127));
    this.running.add(entry);
    void entry.ended.then(() => this.running.delete(entry));
    return {
      wait: () => entry.ended,
      kill: async () => {
        if (child.exitCode !== null || child.signalCode !== null) return;
        entry.killed = true;
        child.kill('SIGTERM');
        await entry.ended;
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
    if (this.stopHangs) return new Promise<void>(() => undefined);
    if (this.record.stopped) return;
    this.record.stopped = true;
    // The session host stops on SIGTERM within its own grace, as a sandbox's would be stopped;
    // one the finish script signalled is finishing already. With `stopKillsForTests`, everything
    // ends at once, as in a sandbox its provider destroys.
    const ending = [...this.running].map(async (entry) => {
      if (entry.child.exitCode === null && entry.child.signalCode === null) {
        entry.killed = true;
        if (this.stopKills) entry.child.kill('SIGKILL');
        else if (!entry.finishing) entry.child.kill('SIGTERM');
      }
      await entry.ended;
    });
    await Promise.all(ending);
    rmSync(this.record.folder, { recursive: true, force: true });
  }
}
