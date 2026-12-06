// @effect-diagnostics nodeBuiltinImport:off - It reads what a local sandbox wrote on this machine.
// @effect-diagnostics globalTimers:off - Plain promises: it waits on processes in real time.
// @effect-diagnostics globalDate:off - A wait's bound is wall-clock time.
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vite-plus/test';
import { SESSION_TEMPLATE, isSandboxId } from '@consola/runner-protocol';
import type { ProviderCommand, ProviderSandbox } from '@consola/sandbox';
import {
  FOLLOW_FROM_VARIABLE,
  GIT_TOKEN_FILE,
  RUNNER_SECRET_VARIABLES,
  SESSION_FINISH_ARGV,
  SESSION_FOLLOW_ARGV,
  SESSION_START_ARGV,
} from '../core/runnerDecisions.ts';
import {
  LOCAL_SANDBOX_ENV_FILE,
  LocalProvider,
  SANDBOX_RECORD_FILE,
  STAND_IN_HOST,
} from './localProvider.ts';

/** The runner's own variables, as its process holds them: none may reach a sandbox. */
const RUNNER_VARIABLES: Record<string, string> = {
  CONSOLA_RUNNER_SECRET: 'runner-secret-sprocket-0123456789abcdef',
  CONSOLA_RUNNER_REPOSITORIES: 'sprocket/catalog-portal',
  GIT_TOKEN: 'ghp_sprocketRunnerToken0123456789',
  ANTHROPIC_API_KEY: 'sk-ant-sprocket-runner-0123456789',
  OPENAI_API_KEY: 'sk-openai-sprocket-runner-0123456789',
};

/** A sandbox's own variables, as `sandboxEnvFor` gives a claude session. */
const SANDBOX_VARIABLES: Record<string, string> = {
  CONSOLA_SESSION_ID: 'session-sprocket-local-1',
  CONSOLA_HARNESS: 'claude',
  GIT_TOKEN: 'ghp_sprocketSandboxToken0123456789',
  ANTHROPIC_API_KEY: 'sk-ant-sprocket-sandbox-0123456789',
};

/** A point to follow from, as a runner taking a session over hands `consola-session-follow`. */
const FOLLOW_FROM = JSON.stringify({ held: 2, bytes: 512, events: 3, appDocuments: 0 });

/** A program that prints, as JSON, the arguments and the variables it was started with. */
const PRINTS_ITS_START: readonly string[] = [
  '-e',
  'process.stdout.write(JSON.stringify({ argv: process.argv.slice(1), env: process.env }));',
];

/**
 * A program that runs until it is signalled: each 20 ms it counts in `ticks`, a file in its
 * working folder, and says the count on stdout, which may be gone (its reader let it go).
 */
const TICKS: readonly string[] = [
  '-e',
  [
    "const fs = require('node:fs');",
    "process.stdout.on('error', () => undefined);",
    'let n = 0;',
    "setInterval(() => { n += 1; fs.writeFileSync('ticks', String(n)); process.stdout.write(`tick ${n}\\n`); }, 20);",
  ].join(' '),
];

/**
 * A program that runs until SIGTERM, then takes 400 ms to end, as a host finishing would. It says
 * `listening` once SIGTERM is its own.
 */
const ENDS_SLOWLY: readonly string[] = [
  '-e',
  [
    "process.on('SIGTERM', () => setTimeout(() => process.exit(0), 400));",
    'setInterval(() => undefined, 1000);',
    "process.stdout.write('listening');",
  ].join(' '),
];

const parseEnv = (printed: string): Record<string, string> =>
  Object.fromEntries(
    printed
      .split('\n')
      .filter((row) => row.includes('='))
      .map((row) => [row.slice(0, row.indexOf('=')), row.slice(row.indexOf('=') + 1)]),
  );

/** The roots a test made: each removed after it, every process group its records name ended. */
const roots: string[] = [];

const newRoot = (): string => {
  const root = mkdtempSync(join(tmpdir(), 'clp-'));
  roots.push(root);
  return root;
};

type Record_ = {
  readonly id: string;
  readonly folder: string;
  readonly env: Record<string, string>;
  readonly followSocket: string;
  readonly stopped: boolean;
  readonly pids: number[];
};

const recordIn = (root: string, id: string): Record_ =>
  JSON.parse(readFileSync(join(root, id, SANDBOX_RECORD_FILE), 'utf8')) as Record_;

const groupRuns = (pid: number): boolean => {
  try {
    process.kill(-pid, 0);
    return true;
  } catch {
    return false;
  }
};

afterEach(() => {
  vi.unstubAllEnvs();
  for (const root of roots.splice(0)) {
    for (const id of readdirSync(root)) {
      try {
        for (const pid of recordIn(root, id).pids) {
          if (groupRuns(pid)) process.kill(-pid, 'SIGKILL');
        }
      } catch {
        // No record: nothing of it runs.
      }
    }
    rmSync(root, { recursive: true, force: true });
  }
});

const until = async (check: () => boolean, what: string, timeoutMs = 20_000): Promise<void> => {
  const by = Date.now() + timeoutMs;
  while (!check()) {
    if (Date.now() > by) throw new Error(`timed out waiting for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
};

/** What `promise` has settled with after `ms`, or `'pending'`. */
const settledWithin = async <T>(promise: Promise<T>, ms: number): Promise<T | 'pending'> =>
  Promise.race([promise, new Promise<'pending'>((resolve) => setTimeout(resolve, ms, 'pending'))]);

/** Runs `argv` to its end in `sandbox`: its exit code and what it printed. */
const run = async (
  sandbox: ProviderSandbox,
  argv: readonly string[],
  env?: Record<string, string>,
): Promise<{ exitCode: number | null; stdout: string; stderr: string }> => {
  let stdout = '';
  let stderr = '';
  const command = await sandbox.start({
    argv: [...argv],
    ...(env === undefined ? {} : { env }),
    onStdout: (chunk) => {
      stdout += chunk;
    },
    onStderr: (chunk) => {
      stderr += chunk;
    },
  });
  return { exitCode: await command.wait(), stdout, stderr };
};

/** The session's start in `sandbox`, and what it printed so far, as it prints it. */
const startSession = async (
  sandbox: ProviderSandbox,
): Promise<{ command: ProviderCommand; printed: () => string }> => {
  let printed = '';
  const command = await sandbox.start({
    argv: [...SESSION_START_ARGV],
    onStdout: (chunk) => {
      printed += chunk;
    },
  });
  return { command, printed: () => printed };
};

const TEST_TIMEOUT_MS = 60_000;

describe('LocalProvider', () => {
  it("runs a sandbox's commands with its own variables over the machine's PATH and home, and none of the runner's", async () => {
    for (const [name, value] of Object.entries(RUNNER_VARIABLES)) vi.stubEnv(name, value);
    const provider = new LocalProvider();
    const sandbox = await provider.create({ template: SESSION_TEMPLATE, env: SANDBOX_VARIABLES });
    const { exitCode, stdout: printed } = await run(sandbox, ['printenv']);
    expect(exitCode).toBe(0);
    await sandbox.stop();

    const env = parseEnv(printed);
    expect(env).toMatchObject(SANDBOX_VARIABLES);
    expect(env.PATH).toBe(process.env.PATH);
    expect(env.HOME).toBe(process.env.HOME);
    for (const name of [...RUNNER_SECRET_VARIABLES, 'CONSOLA_RUNNER_REPOSITORIES']) {
      expect(env[name], name).toBe(SANDBOX_VARIABLES[name]);
    }
    for (const value of Object.values(RUNNER_VARIABLES)) expect(printed).not.toContain(value);
  });

  it('moves a file within the sandbox with mv -f, as the shell of a sandbox would, and runs nothing else but the template', async () => {
    const provider = new LocalProvider();
    const sandbox = await provider.create({ template: SESSION_TEMPLATE, env: SANDBOX_VARIABLES });
    const exitOf = async (argv: readonly string[]) => {
      const { exitCode, stderr } = await run(sandbox, argv);
      return { exitCode, stderr };
    };
    const next = `${GIT_TOKEN_FILE}.next`;
    await sandbox.writeFile(next, new TextEncoder().encode('ghs_sprocketOld0123\n'));
    expect(await exitOf(['mv', '-f', next, GIT_TOKEN_FILE])).toEqual({ exitCode: 0, stderr: '' });
    // Moved over a file that is there, as a fresh token replaces the last.
    await sandbox.writeFile(next, new TextEncoder().encode('ghs_sprocketFresh0123\n'));
    expect((await exitOf(['mv', '-f', next, GIT_TOKEN_FILE])).exitCode).toBe(0);
    expect(new TextDecoder().decode(await sandbox.readFile(GIT_TOKEN_FILE))).toBe(
      'ghs_sprocketFresh0123\n',
    );
    await expect(sandbox.readFile(next)).rejects.toThrow(/no file/);
    // Nothing to move: mv's own failure.
    expect((await exitOf(['mv', '-f', next, GIT_TOKEN_FILE])).exitCode).toBe(1);
    // Any other command, mv without -f included, is not on the template.
    expect((await exitOf(['mv', next, GIT_TOKEN_FILE])).exitCode).toBe(127);
    expect((await exitOf(['cat', GIT_TOKEN_FILE])).exitCode).toBe(127);
    await sandbox.stop();
  });

  it('writes no variable of a sandbox into its folder unless a test asks', async () => {
    const provider = new LocalProvider();
    const { id } = await provider.create({ template: SESSION_TEMPLATE, env: SANDBOX_VARIABLES });
    const folder = provider.sandboxes[0]?.folder ?? '';
    expect(existsSync(folder)).toBe(true);
    expect(existsSync(join(folder, LOCAL_SANDBOX_ENV_FILE))).toBe(false);
    // With no root, nothing takes it over from another process: no record on disk either.
    expect(existsSync(join(folder, SANDBOX_RECORD_FILE))).toBe(false);
    await provider.stop(id);
  });

  it("writes the variables a sandbox was made with into its folder when a test asks, for this user alone, and none of the runner's", async () => {
    for (const [name, value] of Object.entries(RUNNER_VARIABLES)) vi.stubEnv(name, value);
    const provider = new LocalProvider({ recordEnvForTests: true });
    const { id } = await provider.create({ template: SESSION_TEMPLATE, env: SANDBOX_VARIABLES });
    const folder = provider.sandboxes[0]?.folder ?? '';
    const file = join(folder, LOCAL_SANDBOX_ENV_FILE);
    expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual(SANDBOX_VARIABLES);
    expect(statSync(file).mode & 0o777).toBe(0o600);
    await provider.stop(id);
    // Gone with the sandbox.
    expect(existsSync(file)).toBe(false);
  });

  it(
    "names each sandbox local- and 8 hex digits, and another provider on the same root attaches to it and runs commands with the sandbox's variables",
    async () => {
      for (const [name, value] of Object.entries(RUNNER_VARIABLES)) vi.stubEnv(name, value);
      const root = newRoot();
      const maker = new LocalProvider({ root });
      const made = await maker.create({ template: SESSION_TEMPLATE, env: SANDBOX_VARIABLES });
      const other = await maker.create({ template: SESSION_TEMPLATE, env: SANDBOX_VARIABLES });
      for (const { id } of [made, other]) {
        expect(id).toMatch(/^local-[0-9a-f]{8}$/);
        // A takeover's claim carries it: the protocol reads it as a sandbox's id.
        expect(isSandboxId(id)).toBe(true);
      }
      expect(other.id).not.toBe(made.id);

      // Its record: what another process needs to reach it, for this user alone, in its folder.
      const folder = join(root, made.id);
      const file = join(folder, SANDBOX_RECORD_FILE);
      expect(statSync(folder).mode & 0o777).toBe(0o700);
      expect(statSync(file).mode & 0o777).toBe(0o600);
      expect(recordIn(root, made.id)).toMatchObject({
        id: made.id,
        folder,
        env: SANDBOX_VARIABLES,
        followSocket: join(tmpdir(), `cls-${made.id}.sock`),
        stopped: false,
        pids: [],
      });
      const written = readFileSync(file, 'utf8');
      for (const value of Object.values(RUNNER_VARIABLES)) {
        if (!Object.values(SANDBOX_VARIABLES).includes(value)) expect(written).not.toContain(value);
      }

      // Another provider, as in another runner's process, on the same root.
      const taker = new LocalProvider({ root });
      const attached = await taker.attach(made.id);
      expect(attached.id).toBe(made.id);
      const { exitCode, stdout: printed } = await run(attached, ['printenv']);
      expect(exitCode).toBe(0);
      expect(parseEnv(printed)).toMatchObject(SANDBOX_VARIABLES);
      for (const value of Object.values(RUNNER_VARIABLES)) {
        if (!Object.values(SANDBOX_VARIABLES).includes(value)) expect(printed).not.toContain(value);
      }
      // The same folder: what one handle writes, the other moves and reads.
      await made.writeFile(
        `${GIT_TOKEN_FILE}.next`,
        new TextEncoder().encode('ghs_sprocket0123\n'),
      );
      expect(
        (await run(attached, ['mv', '-f', `${GIT_TOKEN_FILE}.next`, GIT_TOKEN_FILE])).exitCode,
      ).toBe(0);
      expect(new TextDecoder().decode(await made.readFile(GIT_TOKEN_FILE))).toBe(
        'ghs_sprocket0123\n',
      );
      // A command seen to end leaves the record: a stop signals only what may still run.
      expect(recordIn(root, made.id).pids).toEqual([]);
      // Nothing that is not a local sandbox's id reaches the root.
      await expect(taker.attach('../escape')).rejects.toMatchObject({ code: 'not-found' });
      await expect(taker.attach('local-00000000')).rejects.toMatchObject({ code: 'not-found' });

      await taker.stop(made.id);
      await maker.stop(other.id);
      expect(existsSync(folder)).toBe(false);
      await expect(maker.attach(made.id)).rejects.toMatchObject({ code: 'not-found' });
      // Stopping one that has stopped does nothing.
      await maker.stop(made.id);
    },
    TEST_TIMEOUT_MS,
  );

  it(
    "starts the session's host with --follow-socket <tmpdir>/cls-<id>.sock after its other flags, and refuses a sandbox whose socket's path would take 100 bytes",
    async () => {
      const root = newRoot();
      const provider = new LocalProvider({ root, sessionHost: PRINTS_ITS_START });
      const sandbox = await provider.create({ template: SESSION_TEMPLATE, env: SANDBOX_VARIABLES });
      const { exitCode, stdout } = await run(sandbox, SESSION_START_ARGV);
      expect(exitCode).toBe(0);
      const followSocket = join(tmpdir(), `cls-${sandbox.id}.sock`);
      expect((JSON.parse(stdout) as { argv: string[] }).argv).toEqual([
        'session',
        '--pass-public-key',
        join(root, sandbox.id, 'pass-public-key.pem'),
        '--session-id',
        SANDBOX_VARIABLES.CONSOLA_SESSION_ID,
        '--harness',
        'claude',
        '--port',
        '0',
        '--idle-minutes',
        '10',
        '--follow-socket',
        followSocket,
      ]);
      await sandbox.stop();

      // A Unix socket's path holds 103 bytes: a temporary folder of 75 leaves 99, one of 76 none.
      vi.stubEnv('TMPDIR', `/${'s'.repeat(74)}`);
      const fits = await provider.create({ template: SESSION_TEMPLATE, env: SANDBOX_VARIABLES });
      expect(Buffer.byteLength(recordIn(root, fits.id).followSocket)).toBe(99);
      await fits.stop();
      vi.stubEnv('TMPDIR', `/${'s'.repeat(75)}`);
      await expect(
        provider.create({ template: SESSION_TEMPLATE, env: SANDBOX_VARIABLES }),
      ).rejects.toMatchObject({ code: 'invalid' });
      // Refused before anything was made.
      expect(readdirSync(root)).toEqual([]);
    },
    TEST_TIMEOUT_MS,
  );

  it(
    "leaves a released command running, unheard and never settled, and another provider's stop by id ends it",
    async () => {
      const root = newRoot();
      const maker = new LocalProvider({ root, sessionHost: TICKS });
      const sandbox = await maker.create({ template: SESSION_TEMPLATE, env: SANDBOX_VARIABLES });
      const session = await startSession(sandbox);
      await until(() => session.printed().includes('tick 3'), 'the session to tick');
      const [pid] = recordIn(root, sandbox.id).pids;
      if (pid === undefined) throw new Error('the session was not recorded');
      const ticks = async () => Number(new TextDecoder().decode(await sandbox.readFile('ticks')));

      await session.command.release();
      const heard = session.printed();
      const before = await ticks();
      await until(() => groupRuns(pid), 'the session to run');
      await new Promise((resolve) => setTimeout(resolve, 300));
      // It runs on: it counts on, though nothing of what it says reaches the listener.
      expect(await ticks()).toBeGreaterThan(before);
      expect(session.printed()).toBe(heard);
      expect(await settledWithin(session.command.wait(), 100)).toBe('pending');
      // Released twice, or killed once released: nothing.
      await session.command.release();
      await session.command.kill();
      const afterKill = await ticks();
      await new Promise((resolve) => setTimeout(resolve, 200));
      expect(await ticks()).toBeGreaterThan(afterKill);

      // Another runner's provider stops the sandbox by its id: its recorded groups end.
      await new LocalProvider({ root }).stop(sandbox.id);
      expect(groupRuns(pid)).toBe(false);
      expect(existsSync(join(root, sandbox.id))).toBe(false);
      expect(await settledWithin(session.command.wait(), 100)).toBe('pending');
      await expect(maker.attach(sandbox.id)).rejects.toMatchObject({ code: 'not-found' });
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'tracks the commands another provider starts on an attached sandbox, so the stop by id of the one that made it ends them, marking it stopped first',
    async () => {
      const root = newRoot();
      const maker = new LocalProvider({ root });
      const { id } = await maker.create({ template: SESSION_TEMPLATE, env: SANDBOX_VARIABLES });
      const taker = new LocalProvider({ root, followHost: ENDS_SLOWLY });
      const attached = await taker.attach(id);
      let said = '';
      const follow = await attached.start({
        argv: [...SESSION_FOLLOW_ARGV],
        env: { [FOLLOW_FROM_VARIABLE]: FOLLOW_FROM },
        onStdout: (chunk) => {
          said += chunk;
        },
      });
      await until(() => said.includes('listening'), 'the follow command to listen for SIGTERM');
      const [pid] = recordIn(root, id).pids;
      if (pid === undefined) throw new Error('the follow command was not recorded');

      const stopping = maker.stop(id);
      // Marked stopped before what runs in it has ended: no one attaches to it meanwhile.
      await until(() => recordIn(root, id).stopped, 'the record to say stopped');
      expect(groupRuns(pid)).toBe(true);
      await expect(taker.attach(id)).rejects.toMatchObject({ code: 'not-found' });
      await expect(attached.start({ argv: ['printenv'] })).rejects.toMatchObject({
        code: 'not-running',
      });
      await stopping;
      expect(groupRuns(pid)).toBe(false);
      expect(await follow.wait()).toBeNull();
      expect(existsSync(join(root, id))).toBe(false);
    },
    TEST_TIMEOUT_MS,
  );

  it(
    "runs consola-session-follow as the follow host named, with follow --socket <the sandbox's socket>, the sandbox's variables and the command's CONSOLA_FOLLOW_FROM, and none of the runner's",
    async () => {
      for (const [name, value] of Object.entries(RUNNER_VARIABLES)) vi.stubEnv(name, value);
      const root = newRoot();
      const { id } = await new LocalProvider({ root }).create({
        template: SESSION_TEMPLATE,
        env: SANDBOX_VARIABLES,
      });
      const attached = await new LocalProvider({ root, followHost: PRINTS_ITS_START }).attach(id);
      const { exitCode, stdout } = await run(attached, SESSION_FOLLOW_ARGV, {
        [FOLLOW_FROM_VARIABLE]: FOLLOW_FROM,
      });
      expect(exitCode).toBe(0);
      const started = JSON.parse(stdout) as { argv: string[]; env: Record<string, string> };
      expect(started.argv).toEqual(['follow', '--socket', join(tmpdir(), `cls-${id}.sock`)]);
      expect(started.env).toMatchObject({ ...SANDBOX_VARIABLES, CONSOLA_FOLLOW_FROM: FOLLOW_FROM });
      expect(started.env.PATH).toBe(process.env.PATH);
      for (const name of [
        'CONSOLA_RUNNER_SECRET',
        'CONSOLA_RUNNER_REPOSITORIES',
        'OPENAI_API_KEY',
      ]) {
        expect(started.env[name], name).toBeUndefined();
      }
      await attached.stop();
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'exits 127 for consola-session-follow, not found, with no follow host named, or with followMissingForTests, as a template built before it',
    async () => {
      const root = newRoot();
      for (const options of [
        { root },
        { root, followHost: PRINTS_ITS_START, followMissingForTests: true },
      ]) {
        const provider = new LocalProvider(options);
        const sandbox = await provider.create({
          template: SESSION_TEMPLATE,
          env: SANDBOX_VARIABLES,
        });
        expect(
          await run(sandbox, SESSION_FOLLOW_ARGV, { [FOLLOW_FROM_VARIABLE]: FOLLOW_FROM }),
        ).toEqual({ exitCode: 127, stdout: '', stderr: 'consola-session-follow: not found\n' });
        await sandbox.stop();
      }
    },
    TEST_TIMEOUT_MS,
  );

  it(
    "asks the session's host to finish from another provider: SIGTERM to the host one provider started, then 1 once none runs",
    async () => {
      const root = newRoot();
      const maker = new LocalProvider({ root, sessionHost: [...STAND_IN_HOST, '--record'] });
      const sandbox = await maker.create({ template: SESSION_TEMPLATE, env: SANDBOX_VARIABLES });
      const session = await startSession(sandbox);
      await until(() => session.printed().includes('"type":"ready"'), 'the stand-in to be ready');

      const attached = await new LocalProvider({ root }).attach(sandbox.id);
      expect((await run(attached, SESSION_FINISH_ARGV)).exitCode).toBe(0);
      // The host finishes: it says its record's last word, and ends by itself.
      expect(await session.command.wait()).toBe(0);
      expect(session.printed()).toContain('"type":"record-done"');
      expect((await run(attached, SESSION_FINISH_ARGV)).exitCode).toBe(1);
      await attached.stop();
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'has the stand-in host end by itself once idle for its idle minutes, as the real host does: its record-done and exit lines, then exit 0',
    async () => {
      const root = newRoot();
      const provider = new LocalProvider({ root, sessionHost: [...STAND_IN_HOST, '--record'] });
      // Under a second of idling: a host whose runner went away ends, and no process outlives it.
      const sandbox = await provider.create({
        template: SESSION_TEMPLATE,
        env: { ...SANDBOX_VARIABLES, CONSOLA_SESSION_IDLE_MINUTES: '0.01' },
      });
      const session = await startSession(sandbox);
      await until(() => session.printed().includes('"type":"ready"'), 'the stand-in to be ready');
      expect(await settledWithin(session.command.wait(), 10_000)).toBe(0);
      const lines = session
        .printed()
        .trim()
        .split('\n')
        .map((line) => JSON.parse(line) as { type: string });
      expect(lines.at(0)?.type).toBe('ready');
      expect(lines.slice(-2)).toEqual([
        expect.objectContaining({ type: 'record-done', copy: 'whole' }),
        { type: 'exit', reason: 'idle' },
      ]);
      await sandbox.stop();
    },
    TEST_TIMEOUT_MS,
  );
});
