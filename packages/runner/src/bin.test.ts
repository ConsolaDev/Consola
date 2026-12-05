// @effect-diagnostics nodeBuiltinImport:off - It starts the runner with node and reads what it prints.
import { execFileSync, spawn } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import { generateKeyPairSync } from 'node:crypto';
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { get } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  conversationRecordHead,
  isRunnerId,
  REDACTED,
  RUNNER_SLOTS_MAX,
  SANDBOX_PROVIDER_PORTS,
} from '@consola/runner-protocol';
import { E2BProvider } from '@consola/sandbox/e2b';
import type * as Cause from 'effect/Cause';
import * as Clock from 'effect/Clock';
import * as Duration from 'effect/Duration';
import * as Effect from 'effect/Effect';
import * as Queue from 'effect/Queue';
import { afterEach, describe, expect, it } from 'vite-plus/test';
import { WebSocketServer } from 'ws';
import type { WebSocket } from 'ws';
import {
  DEFAULT_MAX_SESSION_MINUTES,
  parseRunnerArgs,
  productionProvider,
  StartFailed,
  UsageError,
} from './bin.ts';
import { NO_LONGER_READ, RUNNER_SECRET_VARIABLES, scrubSecrets } from './core/runnerDecisions.ts';
import { MACHINE_VARIABLES, STAND_IN_HOST } from './testing/localProvider.ts';
import { STAND_IN_RECORD_STARTED_AT, standInRecordEvents } from './testing/standInRecord.ts';

const SRC = import.meta.dirname;
/** The runner as production starts it: the package's bin, on E2B. */
const BIN = join(SRC, 'main.ts');
/** The same command, its sandboxes local processes of the stand-in host (test-only). */
const LOCAL_RUNNER = join(SRC, 'testing', 'localRunner.ts');
/** A preload that records every module a process loads (test-only). */
const RECORD_MODULES = pathToFileURL(join(SRC, 'testing', 'recordModules.ts')).href;

/**
 * How long after spawning a test signals a runner it means to catch loading: past Node's own
 * start (tens of milliseconds), and about as long as the program takes to load (`main.ts`).
 */
const EARLY_SIGNAL_MS = 400;
/** Starting node and the runner takes a moment; under load, far more. */
const LINE_TIMEOUT = Duration.seconds(60);
const TEST_TIMEOUT_MS = 150_000;

/**
 * Modules no runner loads, by the URL a module loads from: t3's packages and server files, the
 * agent SDKs, the host, and the agent packages the t3 fork makes (the orchestration, the harnesses,
 * the protocol clients, the conversation packages and the chat view).
 */
const AGENT_CODE: readonly RegExp[] = [
  /@t3tools[/+]/,
  /@anthropic-ai[/+]claude-agent-sdk/,
  /@cursor[/+]sdk/,
  /\/packages\/(?:host|orchestration|conversation[^/]*|harness-[^/]+|acp-protocol|codex-protocol)\//,
  /@consola[/+](?:host|orchestration|conversation[^/]*|harness-[^/]+|acp-protocol|codex-protocol)[/@]/,
];

type Exited = { readonly code: number | null; readonly signal: NodeJS.Signals | null };

/** A runner a test started: its stdout lines as they arrive, its stderr, and how it ended. */
type Runner = {
  readonly pid: number;
  /** Every stdout line, as printed (the runner prints none). */
  readonly printed: readonly string[];
  readonly stderr: () => string;
  readonly exited: Effect.Effect<Exited>;
  readonly signal: (signal: NodeJS.Signals) => void;
};

/** Runners still running when a test ends are killed. */
const running = new Set<ChildProcess>();
afterEach(() => {
  for (const child of running) child.kill('SIGKILL');
  running.clear();
});

/**
 * What a runner a test starts is given: only `MACHINE_VARIABLES` of this process (where programs,
 * the home and the temporary folder are), then `env`. No variable of the developer's shell (a key,
 * a token, a `CONSOLA_` setting) reaches it.
 */
const runnerEnv = (env: NodeJS.ProcessEnv): NodeJS.ProcessEnv => {
  const machine: NodeJS.ProcessEnv = {};
  for (const name of MACHINE_VARIABLES) {
    const value = process.env[name];
    if (value !== undefined) machine[name] = value;
  }
  return { ...machine, ...env };
};

/** Starts `node [nodeArgs] <script> <args>` with `runnerEnv(env)`. */
const startRunner = Effect.fn('startRunner')(function* (
  script: string,
  args: readonly string[],
  env: NodeJS.ProcessEnv,
  nodeArgs: readonly string[] = [],
) {
  const child = spawn(process.execPath, [...nodeArgs, script, ...args], {
    env: runnerEnv(env),
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  running.add(child);
  const printed: string[] = [];
  let stderr = '';
  child.stdout?.setEncoding('utf8');
  child.stdout?.on('data', (chunk: string) => {
    printed.push(...chunk.split('\n').filter((line) => line !== ''));
  });
  child.stderr?.setEncoding('utf8');
  child.stderr?.on('data', (chunk: string) => {
    stderr += chunk;
  });
  const exited = new Promise<Exited>((resolve) => {
    child.on('exit', (code, signal) => {
      running.delete(child);
      resolve({ code, signal });
    });
  });
  if (child.pid === undefined) return yield* Effect.die(new Error('node did not start'));
  const runner: Runner = {
    pid: child.pid,
    printed,
    stderr: () => stderr,
    exited: Effect.promise(() => exited),
    signal: (signal) => child.kill(signal),
  };
  return runner;
});

/** The pids of every process below `pid`, now. */
const descendantsOf = (pid: number): number[] => {
  const table = execFileSync('ps', ['-A', '-o', 'pid=', '-o', 'ppid='], { encoding: 'utf8' })
    .split('\n')
    .map((row) => row.trim().split(/\s+/).map(Number))
    .filter((row): row is [number, number] => row.length === 2 && row.every(Number.isFinite));
  const found: number[] = [];
  const queue = [pid];
  while (queue.length > 0) {
    const parent = queue.shift();
    for (const [child, ppid] of table) {
      if (ppid === parent && !found.includes(child)) {
        found.push(child);
        queue.push(child);
      }
    }
  }
  return found;
};

const isAlive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

const waitFor = (check: () => boolean, what: string, timeout: Duration.Input = LINE_TIMEOUT) =>
  Effect.gen(function* () {
    while (!check()) yield* Effect.sleep(Duration.millis(50));
  }).pipe(
    Effect.timeoutOrElse({
      duration: timeout,
      orElse: () => Effect.die(new Error(`timed out waiting for ${what}`)),
    }),
  );

/** The runner's secrets, as the tests give them: none may show on its stderr or stdout. */
const RUNNER_SECRET = 'runner-secret-sprocket-0123456789abcdef';
const RUNNER_GIT_TOKEN = 'ghp_sprocketRunnerToken0123456789';
const RUNNER_ANTHROPIC_KEY = 'sk-ant-sprocket-runner-0123456789';
const RUNNER_SECRETS = [RUNNER_SECRET, RUNNER_GIT_TOKEN, RUNNER_ANTHROPIC_KEY];
const RUNNER_ENV: NodeJS.ProcessEnv = { CONSOLA_RUNNER_SECRET: RUNNER_SECRET };
/** Variables an earlier runner read, still set: named on stderr, never read, never printed. */
const LEFTOVER_ENV: NodeJS.ProcessEnv = {
  GIT_TOKEN: RUNNER_GIT_TOKEN,
  ANTHROPIC_API_KEY: RUNNER_ANTHROPIC_KEY,
};

type Frame = Record<string, unknown>;

/** A cell's runner socket on a free port of loopback, which hands the test what the runner says. */
const fakeRunnerCell = Effect.gen(function* () {
  const frames = yield* Queue.unbounded<Frame, Cause.Done>();
  const server = yield* Effect.acquireRelease(
    Effect.callback<WebSocketServer>((resume) => {
      const wss: WebSocketServer = new WebSocketServer({
        host: '127.0.0.1',
        port: 0,
        path: '/api/runner',
      });
      wss.on('listening', () => resume(Effect.succeed(wss)));
    }),
    (wss) =>
      Effect.callback<void>((resume) => {
        for (const client of wss.clients) client.terminate();
        wss.close(() => resume(Effect.void));
      }),
  );
  const sockets: WebSocket[] = [];
  const authorizations: string[] = [];
  const closes: number[] = [];
  server.on('connection', (socket, request) => {
    sockets.push(socket);
    authorizations.push(request.headers.authorization ?? '');
    socket.on('message', (data) => Queue.offerUnsafe(frames, JSON.parse(String(data)) as Frame));
    socket.on('close', (code) => closes.push(code));
  });
  const { port } = server.address() as AddressInfo;
  return {
    url: `ws://127.0.0.1:${port}/api/runner`,
    next: Queue.take(frames).pipe(
      Effect.timeoutOrElse({
        duration: LINE_TIMEOUT,
        orElse: () => Effect.die(new Error('no frame from the runner in time')),
      }),
      Effect.orDie,
    ),
    send: (message: unknown) => sockets.at(-1)?.send(JSON.stringify(message)),
    close: (code: number, reason: string) => sockets.at(-1)?.close(code, reason),
    authorizations,
    closes,
  };
});

/** The status of `GET <url>`, or the error's code when nothing answers. */
const statusOf = (url: string) =>
  Effect.callback<number | string>((resume) => {
    get(url, (response) => {
      response.resume();
      resume(Effect.succeed(response.statusCode ?? 0));
    }).on('error', (error: NodeJS.ErrnoException) => resume(Effect.succeed(error.code ?? 'error')));
  });

describe('consola-runner', () => {
  // G6: rewired on the pool
  it.skip(
    "runs a session in a local sandbox: hello, running at the host's address, then on SIGTERM stopped, exit 0 and nothing left",
    () =>
      Effect.gen(function* () {
        const cell = yield* fakeRunnerCell;
        const runner = yield* startRunner(
          LOCAL_RUNNER,
          ['--cell-url', cell.url, '--runner-id', 'runner-sprocket-1', '--idle-minutes', '5'],
          RUNNER_ENV,
        );
        expect(yield* cell.next).toEqual({
          type: 'hello',
          runnerId: 'runner-sprocket-1',
          repositories: ['sprocket/catalog-portal'],
          harnesses: ['claude'],
          runningSessionIds: [],
          endedSessions: [],
          copyingSessionIds: [],
        });
        expect(cell.authorizations).toEqual([`Bearer ${RUNNER_SECRET}`]);

        const { publicKey } = generateKeyPairSync('ed25519');
        const sessionId = 'session-sprocket-runner-1';
        cell.send({
          type: 'session.start',
          sessionId,
          workspaceId: 'workspace-sprocket',
          repository: 'sprocket/catalog-portal',
          harness: 'claude',
          passPublicKeyPem: publicKey.export({ type: 'spki', format: 'pem' }).toString(),
        });
        const running = yield* cell.next;
        expect(running).toMatchObject({ type: 'session.update', sessionId, status: 'running' });
        const hostUrl = String(running.hostUrl);
        expect(hostUrl).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
        // The session's host listens where the runner said: the stand-in answers.
        expect(yield* statusOf(`${hostUrl}/.well-known/consola/environment`)).toBe(200);
        const inSandbox = descendantsOf(runner.pid);
        expect(inSandbox.length).toBeGreaterThan(0);

        runner.signal('SIGTERM');
        expect(yield* cell.next).toEqual({ type: 'session.update', sessionId, status: 'stopped' });
        expect(yield* runner.exited).toEqual({ code: 0, signal: null });
        yield* waitFor(() => inSandbox.every((pid) => !isAlive(pid)), 'no process left');
        yield* waitFor(() => cell.closes.length > 0, 'the socket closed');
        expect(cell.closes).toEqual([1001]);
        expect(runner.printed).toEqual([]);
        for (const secret of RUNNER_SECRETS) expect(runner.stderr()).not.toContain(secret);
      }).pipe(Effect.scoped, Effect.runPromise),
    TEST_TIMEOUT_MS,
  );

  // G6: rewired on the pool
  it.skip(
    'stops, and exits 1 saying why, once another runner with its secret replaced it (4000)',
    () =>
      Effect.gen(function* () {
        const cell = yield* fakeRunnerCell;
        const runner = yield* startRunner(
          LOCAL_RUNNER,
          ['--cell-url', cell.url, '--runner-id', 'runner-sprocket-1'],
          RUNNER_ENV,
        );
        expect(yield* cell.next).toMatchObject({ type: 'hello' });
        cell.close(4000, 'another socket of the runner said hello');
        expect(yield* runner.exited).toEqual({ code: 1, signal: null });
        expect(runner.stderr()).toMatch(/consola-runner: Another runner connected to the cell/);
        expect(cell.authorizations).toHaveLength(1);
        for (const secret of RUNNER_SECRETS) expect(runner.stderr()).not.toContain(secret);
      }).pipe(Effect.scoped, Effect.runPromise),
    TEST_TIMEOUT_MS,
  );

  // G6: rewired on the pool
  it.skip(
    "says the session's end on SIGTERM and exits 0 within its 15 s grace, though a sandbox never stops",
    () =>
      Effect.gen(function* () {
        const cell = yield* fakeRunnerCell;
        const runner = yield* startRunner(
          LOCAL_RUNNER,
          ['--cell-url', cell.url, '--runner-id', 'runner-sprocket-1'],
          { ...RUNNER_ENV, CONSOLA_TEST_SANDBOX_STOP: 'hangs' },
        );
        expect(yield* cell.next).toMatchObject({ type: 'hello' });
        const { publicKey } = generateKeyPairSync('ed25519');
        const sessionId = 'session-sprocket-runner-3';
        cell.send({
          type: 'session.start',
          sessionId,
          workspaceId: 'workspace-sprocket',
          repository: 'sprocket/catalog-portal',
          harness: 'claude',
          passPublicKeyPem: publicKey.export({ type: 'spki', format: 'pem' }).toString(),
        });
        expect(yield* cell.next).toMatchObject({ sessionId, status: 'running' });
        // Its sandbox never stops, so the test ends what ran in it.
        const inSandbox = descendantsOf(runner.pid);
        yield* Effect.addFinalizer(() =>
          Effect.sync(() => {
            for (const pid of inSandbox) if (isAlive(pid)) process.kill(pid, 'SIGKILL');
          }),
        );

        const signalledAt = yield* Clock.currentTimeMillis;
        runner.signal('SIGTERM');
        expect(yield* cell.next).toEqual({ type: 'session.update', sessionId, status: 'stopped' });
        const exited = yield* runner.exited.pipe(
          Effect.timeoutOrElse({
            duration: Duration.seconds(40),
            orElse: () =>
              Effect.die(new Error(`the runner did not exit; stderr:\n${runner.stderr()}`)),
          }),
        );
        const tookMs = (yield* Clock.currentTimeMillis) - signalledAt;
        expect(exited).toEqual({ code: 0, signal: null });
        expect(tookMs).toBeLessThan(15_000);
        expect(runner.stderr()).not.toMatch(/did not stop in time/);
        yield* waitFor(() => cell.closes.length > 0, 'the socket closed');
        expect(cell.closes).toEqual([1001]);
        expect(runner.printed).toEqual([]);
        for (const secret of RUNNER_SECRETS) expect(runner.stderr()).not.toContain(secret);
      }).pipe(Effect.scoped, Effect.runPromise),
    TEST_TIMEOUT_MS,
  );

  // G6: rewired on the pool
  it.skip(
    'exits 1 past its 15 s grace, saying so, when a sandbox it asked for is never made',
    () =>
      Effect.gen(function* () {
        const cell = yield* fakeRunnerCell;
        const runner = yield* startRunner(
          LOCAL_RUNNER,
          ['--cell-url', cell.url, '--runner-id', 'runner-sprocket-1'],
          { ...RUNNER_ENV, CONSOLA_TEST_SANDBOX_CREATE: 'hangs' },
        );
        expect(yield* cell.next).toMatchObject({ type: 'hello' });
        const { publicKey } = generateKeyPairSync('ed25519');
        const sessionId = 'session-sprocket-runner-3';
        cell.send({
          type: 'session.start',
          sessionId,
          workspaceId: 'workspace-sprocket',
          repository: 'sprocket/catalog-portal',
          harness: 'claude',
          passPublicKeyPem: publicKey.export({ type: 'spki', format: 'pem' }).toString(),
        });
        yield* waitFor(
          () => runner.stderr().includes(`session ${sessionId}: starting`),
          'the runner to start making the sandbox',
        );

        // Its create outlasts the grace (it is bounded by the 60 s a provider's call gets), so
        // only the forced exit ends the process.
        const signalledAt = yield* Clock.currentTimeMillis;
        runner.signal('SIGTERM');
        const exited = yield* runner.exited.pipe(
          Effect.timeoutOrElse({
            duration: Duration.seconds(40),
            orElse: () =>
              Effect.die(new Error(`the runner did not exit; stderr:\n${runner.stderr()}`)),
          }),
        );
        const tookMs = (yield* Clock.currentTimeMillis) - signalledAt;
        expect(exited).toEqual({ code: 1, signal: null });
        expect(runner.stderr()).toContain('consola-runner: the runner did not stop in time.');
        expect(tookMs).toBeGreaterThan(14_000);
        expect(tookMs).toBeLessThan(25_000);
        expect(runner.printed).toEqual([]);
        for (const secret of RUNNER_SECRETS) expect(runner.stderr()).not.toContain(secret);
      }).pipe(Effect.scoped, Effect.runPromise),
    TEST_TIMEOUT_MS,
  );

  // G6: rewired on the pool
  it.skip(
    'exits 1 saying why within its 15 s grace once replaced (4000), though a sandbox never stops',
    () =>
      Effect.gen(function* () {
        const cell = yield* fakeRunnerCell;
        const runner = yield* startRunner(
          LOCAL_RUNNER,
          ['--cell-url', cell.url, '--runner-id', 'runner-sprocket-1'],
          { ...RUNNER_ENV, CONSOLA_TEST_SANDBOX_STOP: 'hangs' },
        );
        expect(yield* cell.next).toMatchObject({ type: 'hello' });
        const { publicKey } = generateKeyPairSync('ed25519');
        const sessionId = 'session-sprocket-runner-2';
        cell.send({
          type: 'session.start',
          sessionId,
          workspaceId: 'workspace-sprocket',
          repository: 'sprocket/catalog-portal',
          harness: 'claude',
          passPublicKeyPem: publicKey.export({ type: 'spki', format: 'pem' }).toString(),
        });
        expect(yield* cell.next).toMatchObject({ sessionId, status: 'running' });
        // Its sandbox never stops, so the test ends what ran in it.
        const inSandbox = descendantsOf(runner.pid);
        yield* Effect.addFinalizer(() =>
          Effect.sync(() => {
            for (const pid of inSandbox) if (isAlive(pid)) process.kill(pid, 'SIGKILL');
          }),
        );

        const replacedAt = yield* Clock.currentTimeMillis;
        cell.close(4000, 'another socket of the runner said hello');
        const exited = yield* runner.exited.pipe(
          Effect.timeoutOrElse({
            duration: Duration.seconds(40),
            orElse: () =>
              Effect.die(new Error(`the runner did not exit; stderr:\n${runner.stderr()}`)),
          }),
        );
        const tookMs = (yield* Clock.currentTimeMillis) - replacedAt;
        expect(exited).toEqual({ code: 1, signal: null });
        expect(runner.stderr()).toMatch(/consola-runner: Another runner connected to the cell/);
        // Its stop bounded by the shutdown's 10 s, not the 30 s a stop gets while running.
        expect(tookMs).toBeLessThan(15_000);
        expect(runner.stderr()).not.toMatch(/did not stop in time/);
        expect(runner.printed).toEqual([]);
        for (const secret of RUNNER_SECRETS) expect(runner.stderr()).not.toContain(secret);
      }).pipe(Effect.scoped, Effect.runPromise),
    TEST_TIMEOUT_MS,
  );

  // G6: rewired on the pool
  it.skip(
    'loads no agent code as it starts: no orchestration, harness, agent SDK, host or t3 package',
    () =>
      Effect.gen(function* () {
        const cell = yield* fakeRunnerCell;
        const folder = yield* Effect.acquireRelease(
          Effect.sync(() => mkdtempSync(join(tmpdir(), 'consola-runner-modules-'))),
          (dir) => Effect.sync(() => rmSync(dir, { recursive: true, force: true })),
        );
        const record = join(folder, 'modules.txt');
        writeFileSync(record, '');
        // The real bin, on E2B (its provider is made, and dials nothing until a session starts).
        const runner = yield* startRunner(
          BIN,
          ['--cell-url', cell.url, '--runner-id', 'runner-sprocket-1'],
          {
            ...RUNNER_ENV,
            E2B_API_KEY: 'e2b_sprocket_0123456789',
            CONSOLA_TEST_MODULE_RECORD: record,
          },
          ['--import', RECORD_MODULES],
        );
        expect(yield* cell.next).toMatchObject({ type: 'hello', runnerId: 'runner-sprocket-1' });
        runner.signal('SIGTERM');
        expect(yield* runner.exited).toEqual({ code: 0, signal: null });

        const loaded = readFileSync(record, 'utf8')
          .split('\n')
          .filter((url) => url !== '');
        // The record holds what the runner is made of: it works.
        expect(loaded.some((url) => url.endsWith('/packages/runner/src/bin.ts'))).toBe(true);
        expect(loaded.some((url) => url.includes('/packages/runner-protocol/dist/'))).toBe(true);
        expect(loaded.some((url) => url.includes('/packages/sandbox/dist/'))).toBe(true);
        expect(loaded.some((url) => url.includes('/node_modules/ws/'))).toBe(true);
        expect(loaded.filter((url) => AGENT_CODE.some((pattern) => pattern.test(url)))).toEqual([]);
        expect(runner.printed).toEqual([]);
      }).pipe(Effect.scoped, Effect.runPromise),
    TEST_TIMEOUT_MS,
  );

  // G6: rewired on the pool
  it.skip(
    'exits 0 on a SIGTERM that comes while it loads, as once it runs',
    () =>
      Effect.gen(function* () {
        const cell = yield* fakeRunnerCell;
        const runner = yield* startRunner(
          BIN,
          ['--cell-url', cell.url, '--runner-id', 'runner-sprocket-1'],
          { ...RUNNER_ENV, E2B_API_KEY: 'e2b_sprocket_0123456789' },
        );
        yield* Effect.sleep(Duration.millis(EARLY_SIGNAL_MS));
        runner.signal('SIGTERM');
        expect(yield* runner.exited).toEqual({ code: 0, signal: null });
        expect(runner.printed).toEqual([]);
      }).pipe(Effect.scoped, Effect.runPromise),
    TEST_TIMEOUT_MS,
  );

  it.each<[string, string[], NodeJS.ProcessEnv, RegExp]>([
    [
      'no secret',
      [],
      { CONSOLA_RUNNER_SECRET: '' },
      /consola-runner: CONSOLA_RUNNER_SECRET is not set/,
    ],
    ['no --api-url', ['--no-api-url'], {}, /--api-url is required/],
    [
      'a socket address, which the runner no longer dials',
      ['--api-url', 'wss://api.sprocket.test/api/runner'],
      {},
      /--api-url takes the API's address over https:/,
    ],
    [
      'http: to a host that is not loopback',
      ['--api-url', 'http://api.sprocket.test'],
      {},
      /--api-url may use http: only to this machine's loopback/,
    ],
    [
      'a runner id that is no id',
      ['--runner-id', 'runner sprocket'],
      {},
      /--runner-id must be letters, digits/,
    ],
    ['no sandbox provider to run on', [], {}, /consola-runner: No sandbox provider is configured/],
    [
      'a runner not wired to the pool yet',
      [],
      { E2B_API_KEY: 'e2b_sprocket_0123456789' },
      /consola-runner: The runner is not wired to the pool yet/,
    ],
  ])(
    'refuses to start on %s: a message on stderr, exit 1, nothing on stdout, no secret said',
    (_case, extra, env, message) =>
      Effect.gen(function* () {
        const withDefaults = [
          ...(extra.includes('--api-url') || extra.includes('--no-api-url')
            ? []
            : ['--api-url', 'http://127.0.0.1:9']),
          ...extra.filter((arg) => arg !== '--no-api-url'),
        ];
        const runner = yield* startRunner(BIN, withDefaults, {
          ...RUNNER_ENV,
          ...LEFTOVER_ENV,
          ...env,
        });
        expect(yield* runner.exited).toEqual({ code: 1, signal: null });
        expect(runner.printed).toEqual([]);
        expect(runner.stderr()).toMatch(message);
        for (const secret of RUNNER_SECRETS) expect(runner.stderr()).not.toContain(secret);
      }).pipe(Effect.scoped, Effect.runPromise),
    TEST_TIMEOUT_MS,
  );

  it(
    'names a variable it no longer reads beside a start failure, and never its value',
    () =>
      Effect.gen(function* () {
        const runner = yield* startRunner(BIN, ['--api-url', 'http://127.0.0.1:9'], {
          ...LEFTOVER_ENV,
          CONSOLA_RUNNER_SECRET: '',
        });
        expect(yield* runner.exited).toEqual({ code: 1, signal: null });
        const said = runner.stderr();
        for (const name of NO_LONGER_READ) {
          if (name in LEFTOVER_ENV) expect(said).toMatch(`${name} is set but no longer read`);
        }
        expect(said).toMatch(/CONSOLA_RUNNER_SECRET is not set/);
        expect(said).not.toMatch(/GH_TOKEN is set/);
        expect(runner.printed).toEqual([]);
        for (const secret of RUNNER_SECRETS) expect(said).not.toContain(secret);
      }).pipe(Effect.scoped, Effect.runPromise),
    TEST_TIMEOUT_MS,
  );
});

describe("consola-runner and a session's record", () => {
  /** Sandboxes whose stand-in host prints its session's record. */
  const RECORDING_HOST = JSON.stringify([...STAND_IN_HOST, '--record']);
  /** Sandboxes whose stand-in host prints a record whose head names another session's thread. */
  const SPOILING_HOST = JSON.stringify([
    ...STAND_IN_HOST,
    '--record-thread',
    'session-sprocket-someone-else',
  ]);

  const startOn = (cell: { send: (message: unknown) => void }, sessionId: string) => {
    const { publicKey } = generateKeyPairSync('ed25519');
    cell.send({
      type: 'session.start',
      sessionId,
      workspaceId: 'workspace-sprocket',
      repository: 'sprocket/catalog-portal',
      harness: 'claude',
      passPublicKeyPem: publicKey.export({ type: 'spki', format: 'pem' }).toString(),
    });
  };

  /** Every frame up to and including the session's end. */
  const untilEnd = Effect.fn('untilEnd')(function* (
    cell: { next: Effect.Effect<Frame> },
    sessionId: string,
  ) {
    const frames: Frame[] = [];
    for (;;) {
      const frame = yield* cell.next;
      frames.push(frame);
      if (frame.sessionId === sessionId && frame.status === 'stopped') return frames;
    }
  });

  // G6: rewired on the pool
  it.skip(
    "copies the record its session's host prints out to the cell, seals it when the session stops, and sends what the cell did not acknowledge again after the next hello",
    () =>
      Effect.gen(function* () {
        const cell = yield* fakeRunnerCell;
        const runner = yield* startRunner(
          LOCAL_RUNNER,
          ['--cell-url', cell.url, '--runner-id', 'runner-sprocket-1'],
          // A sandbox's stop ends the host at once, as E2B's does: the record is whole only
          // because the runner asks the host to finish first.
          {
            ...RUNNER_ENV,
            CONSOLA_TEST_SESSION_HOST: RECORDING_HOST,
            CONSOLA_TEST_SANDBOX_STOP: 'kills',
          },
        );
        expect(yield* cell.next).toMatchObject({ type: 'hello', copyingSessionIds: [] });
        const sessionId = 'session-sprocket-runner-rec';
        startOn(cell, sessionId);
        expect(yield* cell.next).toMatchObject({ sessionId, status: 'running' });
        // The head and the events the host printed after `ready`, in the record's first batch.
        expect(yield* cell.next).toEqual({
          type: 'record.batch',
          sessionId,
          sequence: 0,
          part: {
            head: conversationRecordHead({
              threadId: sessionId,
              startedAt: STAND_IN_RECORD_STARTED_AT,
            }),
            events: standInRecordEvents(sessionId),
            appDocuments: [],
          },
        });
        cell.send({ type: 'record.ack', sessionId, sequence: 0 });

        // The cell's stop: the host asked to finish, its last word, then the sandbox's stop and
        // the seal, the end the runner's own.
        cell.send({ type: 'session.stop', sessionId });
        const [seal, ...rest] = yield* untilEnd(cell, sessionId);
        expect(seal).toMatchObject({
          type: 'record.seal',
          sessionId,
          sequence: 1,
          end: { cutOff: null },
        });
        expect(rest).toEqual([{ type: 'session.update', sessionId, status: 'stopped' }]);

        // The seal unacknowledged when the socket goes: listed, and sent again, after the hello.
        cell.close(1011, 'the cell restarts');
        expect(yield* cell.next).toMatchObject({
          type: 'hello',
          runningSessionIds: [],
          copyingSessionIds: [sessionId],
        });
        expect(yield* cell.next).toEqual(seal);
        cell.send({ type: 'record.ack', sessionId, sequence: 1 });

        runner.signal('SIGTERM');
        expect(yield* runner.exited).toEqual({ code: 0, signal: null });
        expect(runner.printed).toEqual([]);
        for (const secret of RUNNER_SECRETS) expect(runner.stderr()).not.toContain(secret);
      }).pipe(Effect.scoped, Effect.runPromise),
    TEST_TIMEOUT_MS,
  );

  // G6: rewired on the pool
  it.skip(
    "sends nothing of a record whose head names another session's thread, and says why in its log",
    () =>
      Effect.gen(function* () {
        const cell = yield* fakeRunnerCell;
        const runner = yield* startRunner(
          LOCAL_RUNNER,
          ['--cell-url', cell.url, '--runner-id', 'runner-sprocket-1'],
          { ...RUNNER_ENV, CONSOLA_TEST_SESSION_HOST: SPOILING_HOST },
        );
        expect(yield* cell.next).toMatchObject({ type: 'hello' });
        const sessionId = 'session-sprocket-runner-spoiled';
        startOn(cell, sessionId);
        expect(yield* cell.next).toMatchObject({ sessionId, status: 'running' });
        yield* waitFor(
          () => runner.stderr().includes(`session ${sessionId}: its record's copy is dropped`),
          'the copy to be dropped',
        );
        cell.send({ type: 'session.stop', sessionId });
        expect(yield* untilEnd(cell, sessionId)).toEqual([
          { type: 'session.update', sessionId, status: 'stopped' },
        ]);
        runner.signal('SIGTERM');
        expect(yield* runner.exited).toEqual({ code: 0, signal: null });
      }).pipe(Effect.scoped, Effect.runPromise),
    TEST_TIMEOUT_MS,
  );
});

describe('parseRunnerArgs', () => {
  const flags = ['--api-url', 'https://api.sprocket.test', '--runner-id', 'r-1'];
  const parse = (argv: readonly string[], env: NodeJS.ProcessEnv = RUNNER_ENV) =>
    Effect.runSync(parseRunnerArgs(argv, env));
  const refusal = (argv: readonly string[], env: NodeJS.ProcessEnv = RUNNER_ENV) =>
    Effect.runSync(Effect.flip(parseRunnerArgs(argv, env)));

  it('reads its flags and environment, with ten slots, both harnesses, ten idle minutes and an eight-hour cap by default', () => {
    const args = parse(flags);
    const { secrets, ...rest } = args;
    expect(rest).toEqual({
      apiUrl: 'https://api.sprocket.test',
      runnerId: 'r-1',
      secret: RUNNER_SECRET,
      slots: 10,
      harnesses: ['claude', 'codex'],
      idleMinutes: 10,
      maxSessionMinutes: DEFAULT_MAX_SESSION_MINUTES,
      template: 'consola-session',
    });
    expect(secrets.values()).toEqual([RUNNER_SECRET]);
    expect(DEFAULT_MAX_SESSION_MINUTES).toBe(480);
  });

  it('names itself runner-<12 hex> without --runner-id, a new one each start', () => {
    const first = parse(flags.slice(0, 2)).runnerId;
    expect(first).toMatch(/^runner-[0-9a-f]{12}$/);
    expect(isRunnerId(first)).toBe(true);
    expect(parse(flags.slice(0, 2)).runnerId).not.toBe(first);
  });

  it('starts sessions from the template CONSOLA_SESSION_TEMPLATE names, and refuses a name no template has', () => {
    expect(
      parse(flags, { ...RUNNER_ENV, CONSOLA_SESSION_TEMPLATE: 'consola-session-orchestrator' })
        .template,
    ).toBe('consola-session-orchestrator');
    const refused = refusal(flags, { ...RUNNER_ENV, CONSOLA_SESSION_TEMPLATE: 'Consola Session' });
    expect(refused._tag).toBe('StartFailed');
    expect(refused.message).toContain('CONSOLA_SESSION_TEMPLATE');
  });

  it('takes its slots, harnesses and minutes', () => {
    const args = parse([
      ...flags,
      '--slots',
      String(RUNNER_SLOTS_MAX),
      '--harnesses',
      'codex',
      '--idle-minutes',
      '2.5',
      '--max-session-minutes',
      '30',
    ]);
    expect(args.slots).toBe(RUNNER_SLOTS_MAX);
    expect(args.harnesses).toEqual(['codex']);
    expect(args.idleMinutes).toBe(2.5);
    expect(args.maxSessionMinutes).toBe(30);
  });

  it('reads no key or token from its environment: leftovers change nothing and join no secret', () => {
    const lines: string[] = [];
    const args = Effect.runSync(
      parseRunnerArgs(flags, { ...RUNNER_ENV, ...LEFTOVER_ENV, OPENAI_API_KEY: '' }, (line) =>
        lines.push(line),
      ),
    );
    expect(args.secrets.values()).toEqual([RUNNER_SECRET]);
    expect(args.harnesses).toEqual(['claude', 'codex']);
    expect(lines).toHaveLength(3);
    for (const name of ['GIT_TOKEN', 'ANTHROPIC_API_KEY', 'OPENAI_API_KEY']) {
      expect(lines.join('\n')).toContain(`${name} is set but no longer read`);
    }
    for (const secret of RUNNER_SECRETS) expect(lines.join('\n')).not.toContain(secret);
  });

  it('takes the value of every variable in RUNNER_SECRET_VARIABLES out of what it says', () => {
    const values = Object.fromEntries(
      RUNNER_SECRET_VARIABLES.map((name) => [name, `sprocket-${name.toLowerCase()}-0123456789`]),
    );
    const args = parse(flags, { ...RUNNER_ENV, ...values });
    for (const [name, value] of Object.entries(values)) {
      expect(args.secrets.values(), name).toContain(value);
      expect(scrubSecrets(`${name}=${value}`, args.secrets.values())).toBe(`${name}=${REDACTED}`);
    }
  });

  it('holds a session’s key and token only while the session is held', () => {
    const { secrets } = parse(flags);
    secrets.add('session-sprocket-1', ['sk-ant-sprocket-claim', 'ghp_sprocketClaimToken']);
    expect(scrubSecrets('sk-ant-sprocket-claim', secrets.values())).toBe(REDACTED);
    secrets.forget('session-sprocket-1');
    expect(scrubSecrets('sk-ant-sprocket-claim', secrets.values())).toBe('sk-ant-sprocket-claim');
  });

  it('lists in RUNNER_SECRET_VARIABLES every secret variable the runner reads for its value', () => {
    // Every `env.NAME` (or `env['NAME']`) in the runner's own source. The names it no longer
    // reads (`NO_LONGER_READ`) are looked at for presence alone, in `runnerDecisions.ts` through
    // `name in env`, so none is read by `env.NAME` anywhere.
    const read = new Set<string>();
    for (const file of readdirSync(SRC, { recursive: true, encoding: 'utf8' })) {
      if (!file.endsWith('.ts') || file.endsWith('.test.ts') || file.startsWith('testing')) {
        continue;
      }
      const source = readFileSync(join(SRC, file), 'utf8');
      for (const match of source.matchAll(/\benv(?:\.|\[['"])([A-Z][A-Z0-9_]*)/g)) {
        if (match[1] !== undefined) read.add(match[1]);
      }
    }
    const secretNamed = [...read].filter(
      (name) => /(SECRET|TOKEN|_KEY)$/.test(name) && !name.includes('PUBLIC'),
    );
    expect(secretNamed).toEqual(expect.arrayContaining(['CONSOLA_RUNNER_SECRET']));
    for (const name of secretNamed) {
      expect(RUNNER_SECRET_VARIABLES, `${name} is read for its value`).toContain(name);
    }
    for (const name of NO_LONGER_READ) {
      expect(read, `${name} is read for its value`).not.toContain(name);
    }
  });

  it.each([
    ['no --api-url', ['--runner-id', 'r-1'], /--api-url is required/],
    [
      'an http address to another host',
      ['--api-url', 'http://api.sprocket.test', '--runner-id', 'r-1'],
      /loopback/,
    ],
    [
      'a socket address',
      ['--api-url', 'wss://api.sprocket.test/api/runner'],
      /no longer dials a socket/,
    ],
    [
      'credentials in the address',
      ['--api-url', 'https://r:s3cret@api.sprocket.test', '--runner-id', 'r-1'],
      /credentials/,
    ],
    ['a path in the address', ['--api-url', 'https://api.sprocket.test/api'], /no path/],
    ['a runner id that is no id', [...flags.slice(0, 2), '--runner-id', 'a b'], /--runner-id/],
    ['no slots', [...flags, '--slots', '0'], /--slots/],
    ['too many slots', [...flags, '--slots', String(RUNNER_SLOTS_MAX + 1)], /--slots/],
    ['fractional slots', [...flags, '--slots', '2.5'], /--slots/],
    ['an unknown harness', [...flags, '--harnesses', 'claude,gemini'], /gemini/],
    ['a harness twice', [...flags, '--harnesses', 'claude,claude'], /twice/],
    ['no harness', [...flags, '--harnesses', ''], /--harnesses/],
    [
      'the old --cell-url',
      ['--cell-url', 'wss://x.test/api/runner', '--runner-id', 'r-1'],
      /--cell-url/,
    ],
    ['an unknown flag', [...flags, '--verbose'], /--verbose/],
    ['an extra argument', [...flags, 'sprocket'], /sprocket/],
    ["the host's old command word", ['runner', ...flags], /Unexpected argument runner/],
    ['no idle minutes', [...flags, '--idle-minutes', '0'], /--idle-minutes/],
    ['no lifetime', [...flags, '--max-session-minutes', 'x'], /--max-session-minutes/],
  ])('refuses %s as usage', (_case, argv, message) => {
    const error = refusal(argv);
    expect(error).toBeInstanceOf(UsageError);
    expect(error.message).toMatch(message);
    expect(error.message).not.toContain('s3cret');
  });

  it('refuses a secret with a space, without quoting it', () => {
    const error = refusal(flags, { ...RUNNER_ENV, CONSOLA_RUNNER_SECRET: 'sprocket secret 01' });
    expect(error).toBeInstanceOf(StartFailed);
    expect(error.message).toMatch(/printable characters with no space/);
    expect(error.message).not.toContain('sprocket secret');
  });
});

describe('productionProvider', () => {
  it("is E2B's, with the key the runner's environment holds, and none without one", async () => {
    expect(await productionProvider({ E2B_API_KEY: 'e2b_sprocket_0123456789' })).toBeInstanceOf(
      E2BProvider,
    );
    expect(await productionProvider({})).toBeNull();
    expect(await productionProvider({ E2B_API_KEY: '' })).toBeNull();
    expect(await productionProvider({ E2B_API_KEY: '  ' })).toBeNull();
  });

  it("reserves no port the protocol leaves out, so the host refuses the agent every port E2B's services hold", async () => {
    const provider = await productionProvider({ E2B_API_KEY: 'e2b_sprocket_0123456789' });
    const reserved = provider?.reservedPorts ?? [];
    expect(reserved.length).toBeGreaterThan(0);
    for (const port of reserved) expect(SANDBOX_PROVIDER_PORTS).toContain(port);
  });

  it('holds E2B_API_KEY among the secrets the runner scrubs', () => {
    expect(RUNNER_SECRET_VARIABLES).toContain('E2B_API_KEY');
    const args = Effect.runSync(
      parseRunnerArgs(['--api-url', 'https://api.sprocket.test', '--runner-id', 'r-1'], {
        ...RUNNER_ENV,
        E2B_API_KEY: 'e2b_sprocket_0123456789',
      }),
    );
    expect(args.secrets.values()).toContain('e2b_sprocket_0123456789');
  });
});
