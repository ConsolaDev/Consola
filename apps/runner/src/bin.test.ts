// @effect-diagnostics nodeBuiltinImport:off - It starts the runner with node and reads what it prints.
import { execFileSync, spawn } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import { generateKeyPairSync } from 'node:crypto';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { get } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  conversationRecordHead,
  GIT_TOKEN_MAX,
  isRunnerId,
  REDACTED,
  RUNNER_SLOTS_MAX,
  SANDBOX_PROVIDER_PORTS,
} from '@consola/runner-protocol';
import type { SessionStart, SessionStatus, UpdateCall } from '@consola/runner-protocol';
import { memoryLog } from '@consola/logging/testing';
import { E2BProvider } from '@consola/sandbox/e2b';
import * as Clock from 'effect/Clock';
import * as Duration from 'effect/Duration';
import * as Effect from 'effect/Effect';
import * as Exit from 'effect/Exit';
import * as Fiber from 'effect/Fiber';
import { afterEach, describe, expect, it } from 'vite-plus/test';
import {
  DEFAULT_MAX_SESSION_MINUTES,
  parseRunnerArgs,
  productionProvider,
  RunnerFailed,
  runUntilStopped,
  StartFailed,
  UsageError,
} from './bin.ts';
import { effectLog } from './core/log.ts';
import {
  GIT_TOKEN_FILE,
  GIT_TOKEN_NEXT_FILE,
  NO_LONGER_READ,
  RUNNER_SECRET_VARIABLES,
} from './core/runnerDecisions.ts';
import { makeSessionSecrets } from './core/sessionSecrets.ts';
import {
  LocalProvider,
  MACHINE_VARIABLES,
  SANDBOX_RECORD_FILE,
  STAND_IN_HOST,
} from './testing/localProvider.ts';
import { madeUpGitToken } from './testing/gitTokens.ts';
import { StandInCell } from './testing/standInCell.ts';
import type { CellCall, StandInClaim } from './testing/standInCell.ts';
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

/** `ws`, which the runner once dialled the cell with, wherever pnpm installed it: none loads it. */
const WS = /\/node_modules\/ws\/|\/\.pnpm\/ws@/;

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

/** A line the runner logged on stderr, parsed. */
type Logged = { readonly level: string; readonly msg: string; readonly [field: string]: unknown };

/**
 * Every line a runner logged on stderr, parsed: it writes nothing there but its log's JSON lines,
 * each naming the runner as its service.
 */
const loggedBy = (runner: Runner): Logged[] =>
  runner
    .stderr()
    .split('\n')
    .filter((line) => line !== '')
    .map((line) => {
      const parsed = JSON.parse(line) as Logged;
      expect(parsed).toMatchObject({ service: 'runner', level: expect.any(String) });
      return parsed;
    });

/** What each line a runner logged says. */
const messagesOf = (runner: Runner): string[] => loggedBy(runner).map((line) => line.msg);

/** The one line a runner logged saying `msg`. */
const lineSaying = (runner: Runner, msg: string | RegExp): Logged | undefined =>
  loggedBy(runner).find((line) =>
    typeof msg === 'string' ? line.msg === msg : msg.test(line.msg),
  );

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

/** The runner's own secret, as the tests give it: it may never show on its stderr or stdout. */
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

/** What a session's claim brings: the workspace's model key and a git token, made up. */
const CLAIM_MODEL_KEY = 'sk-ant-sprocket-claim-0123456789';
/** In the shape of GitHub's stateless installation tokens: 520 characters (`madeUpGitToken`). */
const CLAIM_GIT_TOKEN = madeUpGitToken('claim');
/** Every secret a runner holding a session holds: none may reach its log or a call it makes. */
const SESSION_SECRETS = [RUNNER_SECRET, CLAIM_MODEL_KEY, CLAIM_GIT_TOKEN];

const RUNNER_ID = 'runner-sprocket-1';

/** The cell's runner routes on loopback (`testing/standInCell.ts`), for the test's life. */
const standInCell = Effect.acquireRelease(
  Effect.promise(async () => {
    // A poll is held for two seconds, not the cell's 25, so a runner asks again soon after a
    // session ends with its slot back.
    const cell = new StandInCell({ token: RUNNER_SECRET, pollHoldMs: 2000 });
    await cell.listen();
    return cell;
  }),
  (cell) => Effect.promise(() => cell.close()),
);

/**
 * A folder of the test's own, given to the runner as its `TMPDIR`: the local sandboxes are made in
 * it (`consola-local-sandbox-*`), so the test can read what the runner wrote into one. Its name is
 * short: each sandbox's follow socket goes in it too, and its path must take under 100 bytes.
 */
const temporaryFolder = Effect.acquireRelease(
  Effect.sync(() => mkdtempSync(join(tmpdir(), 'crt-'))),
  (folder) => Effect.sync(() => rmSync(folder, { recursive: true, force: true })),
);

/** A session's claim on `sprocket/catalog-portal`, with the made-up key and token. */
const claimOf = (sessionId: string): StandInClaim => {
  const { publicKey } = generateKeyPairSync('ed25519');
  const start: SessionStart = {
    type: 'session.start',
    sessionId,
    workspaceId: 'workspace-sprocket',
    repository: 'sprocket/catalog-portal',
    harness: 'claude',
    passPublicKeyPem: publicKey.export({ type: 'spki', format: 'pem' }).toString(),
  };
  return {
    start,
    modelKey: CLAIM_MODEL_KEY,
    gitToken: { token: CLAIM_GIT_TOKEN, expiresAt: 4_102_444_800 },
  };
};

/** The first of the cell's calls `pick` answers for, once it comes. */
const awaitCall = <A>(
  cell: StandInCell,
  what: string,
  pick: (call: CellCall) => A | undefined,
): Effect.Effect<A> =>
  Effect.gen(function* () {
    for (;;) {
      for (const call of cell.calls) {
        const found = pick(call);
        if (found !== undefined) return found;
      }
      yield* Effect.sleep(Duration.millis(50));
    }
  }).pipe(
    Effect.timeoutOrElse({
      duration: LINE_TIMEOUT,
      orElse: () => Effect.die(new Error(`timed out waiting for ${what}`)),
    }),
  );

/** The update `sessionId`'s runner said with `status`, once it comes. */
const updateWith = (cell: StandInCell, sessionId: string, status: SessionStatus) =>
  awaitCall(cell, `${sessionId} ${status}`, (call) =>
    call.route === 'update' && call.sessionId === sessionId && call.call.update.status === status
      ? call.call
      : undefined,
  );

/**
 * What the runner said about `sessionId`, in order, a word each: its routes, an update by its
 * status (`sandbox` for the one that names the sandbox and says nothing more), renewals left out.
 */
const callsAbout = (cell: StandInCell, sessionId: string): string[] =>
  cell.calls.flatMap((call) => {
    if (call.route === 'work' || call.route === 'renew' || call.sessionId !== sessionId) return [];
    if (call.route !== 'update') return [call.route];
    return [call.call.update.status ?? (call.call.sandboxId === undefined ? 'update' : 'sandbox')];
  });

/**
 * What the runner said about `sessionId` (`callsAbout`): the claim, then the update naming the
 * sandbox (said before the start script runs), then `between` in any order (the updates and the
 * record go by senders of their own), then the release, once, last.
 */
const expectSaid = (cell: StandInCell, sessionId: string, between: readonly string[]) => {
  const said = callsAbout(cell, sessionId);
  expect(said.slice(0, 2)).toEqual(['claim', 'sandbox']);
  expect(said.slice(2, -1).sort()).toEqual([...between].sort());
  expect(said.at(-1)).toBe('release');
};

/** The updates the runner said about `sessionId`, in order. */
const updatesOf = (cell: StandInCell, sessionId: string): UpdateCall[] =>
  cell.calls.flatMap((call) =>
    call.route === 'update' && call.sessionId === sessionId ? [call.call] : [],
  );

/** No secret a session's runner holds is on its stderr or in a call it made; nothing refused. */
const expectNoSecret = (runner: Runner, cell: StandInCell) => {
  const sent = JSON.stringify(cell.calls);
  for (const secret of [...SESSION_SECRETS, ...RUNNER_SECRETS]) {
    expect(runner.stderr()).not.toContain(secret);
    expect(sent).not.toContain(secret);
  }
  expect(runner.printed).toEqual([]);
  expect(loggedBy(runner).length).toBeGreaterThan(0);
  expect(cell.refusals).toEqual([]);
};

/** The status of `GET <url>`, or the error's code when nothing answers. */
const statusOf = (url: string) =>
  Effect.callback<number | string>((resume) => {
    get(url, (response) => {
      response.resume();
      resume(Effect.succeed(response.statusCode ?? 0));
    }).on('error', (error: NodeJS.ErrnoException) => resume(Effect.succeed(error.code ?? 'error')));
  });

/** Sandboxes whose stand-in host prints its session's record. */
const RECORDING_HOST = JSON.stringify([...STAND_IN_HOST, '--record']);
/** Sandboxes whose stand-in host prints a record whose head names another session's thread. */
const SPOILING_HOST = JSON.stringify([
  ...STAND_IN_HOST,
  '--record-thread',
  'session-sprocket-someone-else',
]);

describe('consola-runner', () => {
  it(
    "runs a session from its claim in a local sandbox: polls with the pool's token, claims at the number offered, names the sandbox, writes the git token's file, says running at the host's address and copies the record out; on SIGTERM leaves it running for another runner to take over, saying no end, sealing nothing, letting no lease go, and exits 0",
    () =>
      Effect.gen(function* () {
        const cell = yield* standInCell;
        const folder = yield* temporaryFolder;
        // Its sandboxes are on a root another provider reaches, as another runner's would.
        const root = join(folder, 'sandboxes');
        const runner = yield* startRunner(
          LOCAL_RUNNER,
          ['--api-url', cell.url, '--runner-id', RUNNER_ID, '--idle-minutes', '5'],
          {
            ...RUNNER_ENV,
            TMPDIR: folder,
            CONSOLA_TEST_SANDBOX_ROOT: root,
            CONSOLA_TEST_SESSION_HOST: RECORDING_HOST,
          },
        );
        // The long poll, with the pool's token: the cell refuses a call without it.
        expect(
          yield* awaitCall(cell, 'a poll', (call) =>
            call.route === 'work' ? call.query : undefined,
          ),
        ).toEqual({
          runnerId: RUNNER_ID,
          slots: 10,
          harnesses: ['claude', 'codex'],
          takeovers: true,
        });

        const sessionId = 'session-sprocket-runner-1';
        cell.offerStart(claimOf(sessionId), 3);
        expect(
          yield* awaitCall(cell, 'the claim', (call) =>
            call.route === 'claim' ? call : undefined,
          ),
        ).toEqual({ route: 'claim', sessionId, call: { runnerId: RUNNER_ID, lease: 3 } });

        const ready = yield* updateWith(cell, sessionId, 'running');
        expect(ready.lease).toBe(3);
        const hostUrl = ready.update.hostUrl ?? '';
        expect(hostUrl).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
        // The session's host listens where the runner said: the stand-in answers.
        expect(yield* statusOf(`${hostUrl}/.well-known/consola/environment`)).toBe(200);
        // Its first update names the sandbox, and says nothing else.
        expect(updatesOf(cell, sessionId)[0]).toEqual({
          runnerId: RUNNER_ID,
          lease: 3,
          sandboxId: expect.stringMatching(/^local-[0-9a-f]{8}$/),
          update: { type: 'session.update', sessionId },
        });
        // The claim's token is in the sandbox's file, moved into place whole.
        const sandboxId = updatesOf(cell, sessionId)[0]?.sandboxId ?? '';
        const sandbox = join(root, sandboxId);
        expect(readFileSync(join(sandbox, GIT_TOKEN_FILE), 'utf8')).toBe(`${CLAIM_GIT_TOKEN}\n`);
        expect(existsSync(join(sandbox, GIT_TOKEN_NEXT_FILE))).toBe(false);

        // The head and the events the host printed after `ready`, in the record's first batch.
        expect(
          yield* awaitCall(cell, 'the first batch', (call) =>
            call.route === 'batch' ? call.call : undefined,
          ),
        ).toEqual({
          runnerId: RUNNER_ID,
          lease: 3,
          batch: {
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
          },
        });
        const inSandbox = descendantsOf(runner.pid);
        expect(inSandbox.length).toBeGreaterThan(0);
        // Whatever happens below, the test ends what ran in the sandbox.
        yield* Effect.addFinalizer(() =>
          Effect.promise(() => new LocalProvider({ root }).stop(sandboxId)),
        );

        runner.signal('SIGTERM');
        expect(yield* runner.exited).toEqual({ code: 0, signal: null });
        // Left for another runner: no end said, no seal, its lease not let go (it runs out at the
        // cell, which offers the session for takeover).
        const said = callsAbout(cell, sessionId);
        expect(said.slice(0, 2)).toEqual(['claim', 'sandbox']);
        expect(said.slice(2).sort()).toEqual(['batch', 'running']);
        expect(updatesOf(cell, sessionId).map((call) => call.update.status)).toEqual([
          undefined,
          'running',
        ]);
        expect(messagesOf(runner)).toContain(
          `session ${sessionId}: left for another runner to take over; its sandbox ${sandboxId} is left running`,
        );
        // Its host runs on, and its sandbox was never stopped.
        expect(yield* statusOf(`${hostUrl}/.well-known/consola/environment`)).toBe(200);
        expect(inSandbox.some(isAlive)).toBe(true);
        expect(
          JSON.parse(readFileSync(join(sandbox, SANDBOX_RECORD_FILE), 'utf8')) as unknown,
        ).toMatchObject({ id: sandboxId, stopped: false });

        // Stopped by its id, as the runner that takes it over would, nothing of it is left.
        yield* Effect.promise(() => new LocalProvider({ root }).stop(sandboxId));
        yield* waitFor(() => inSandbox.every((pid) => !isAlive(pid)), 'no process left');
        expectNoSecret(runner, cell);
      }).pipe(Effect.scoped, Effect.runPromise),
    TEST_TIMEOUT_MS,
  );

  it(
    "asks no sandbox to stop on SIGTERM: it leaves its session and exits 0 at once, though a sandbox's stop would never return",
    () =>
      Effect.gen(function* () {
        const cell = yield* standInCell;
        const runner = yield* startRunner(
          LOCAL_RUNNER,
          ['--api-url', cell.url, '--runner-id', RUNNER_ID],
          { ...RUNNER_ENV, CONSOLA_TEST_SANDBOX_STOP: 'hangs' },
        );
        const sessionId = 'session-sprocket-runner-3';
        cell.offerStart(claimOf(sessionId));
        yield* updateWith(cell, sessionId, 'running');
        // Its sandbox never stops, so the test ends what ran in it.
        const inSandbox = descendantsOf(runner.pid);
        yield* Effect.addFinalizer(() =>
          Effect.sync(() => {
            for (const pid of inSandbox) if (isAlive(pid)) process.kill(pid, 'SIGKILL');
          }),
        );

        const signalledAt = yield* Clock.currentTimeMillis;
        runner.signal('SIGTERM');
        const exited = yield* runner.exited.pipe(
          Effect.timeoutOrElse({
            duration: Duration.seconds(40),
            orElse: () =>
              Effect.die(new Error(`the runner did not exit; stderr:\n${runner.stderr()}`)),
          }),
        );
        // Exit 0, long before its grace: it waited on no stop, and on no lease.
        expect(exited).toEqual({ code: 0, signal: null });
        expect((yield* Clock.currentTimeMillis) - signalledAt).toBeLessThan(10_000);
        expect(runner.stderr()).not.toMatch(/did not stop in time/);
        expect(callsAbout(cell, sessionId)).toEqual(['claim', 'sandbox', 'running']);
        expectNoSecret(runner, cell);
      }).pipe(Effect.scoped, Effect.runPromise),
    TEST_TIMEOUT_MS,
  );

  it(
    "waits for the lease of a session that ended to be let go until 13 s into its stop, then leaves it to the cell's sweep and exits 0 within its grace",
    () =>
      Effect.gen(function* () {
        const cell = yield* standInCell;
        const runner = yield* startRunner(
          LOCAL_RUNNER,
          ['--api-url', cell.url, '--runner-id', RUNNER_ID],
          RUNNER_ENV,
        );
        const sessionId = 'session-sprocket-runner-4';
        cell.offerStart(claimOf(sessionId));
        yield* updateWith(cell, sessionId, 'running');
        // The cell keeps no release: the lease stays the runner's, however often it asks.
        cell.unavailable.add('release');
        // Its session ended before the runner stops: its lease is the one left to let go.
        cell.stop(sessionId);
        yield* updateWith(cell, sessionId, 'stopped');
        yield* awaitCall(cell, 'a release', (call) =>
          call.route === 'release' ? call : undefined,
        );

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
        expect(exited).toEqual({ code: 0, signal: null });
        // It waited for the release until 13 s into its stop; exit 0 with no word of the forced
        // exit says it stopped within its grace.
        expect(tookMs).toBeGreaterThan(12_000);
        expect(
          lineSaying(runner, `not let go within 13s, left to the cell's sweep: ${sessionId}`),
        ).toMatchObject({ level: 'warn' });
        expect(runner.stderr()).not.toMatch(/did not stop in time/);
        const said = callsAbout(cell, sessionId);
        expect(said.slice(0, 4)).toEqual(['claim', 'sandbox', 'running', 'stopped']);
        expect(said.slice(4).every((word) => word === 'release')).toBe(true);
        expect(said.length).toBeGreaterThan(4);
        expectNoSecret(runner, cell);
      }).pipe(Effect.scoped, Effect.runPromise),
    TEST_TIMEOUT_MS,
  );

  it(
    'exits 0 at once on SIGTERM though a sandbox it asked for is never made: the create is left to finish',
    () =>
      Effect.gen(function* () {
        const cell = yield* standInCell;
        const runner = yield* startRunner(
          LOCAL_RUNNER,
          ['--api-url', cell.url, '--runner-id', RUNNER_ID],
          { ...RUNNER_ENV, CONSOLA_TEST_SANDBOX_CREATE: 'hangs' },
        );
        const sessionId = 'session-sprocket-runner-3';
        cell.offerStart(claimOf(sessionId));
        yield* waitFor(
          () => runner.stderr().includes(`session ${sessionId}: starting`),
          'the runner to start making the sandbox',
        );

        // Its create would outlast the grace (it is bounded by the 60 s a provider's call gets),
        // but the runner leaves it, waiting for nothing.
        const signalledAt = yield* Clock.currentTimeMillis;
        runner.signal('SIGTERM');
        const exited = yield* runner.exited.pipe(
          Effect.timeoutOrElse({
            duration: Duration.seconds(40),
            orElse: () =>
              Effect.die(new Error(`the runner did not exit; stderr:\n${runner.stderr()}`)),
          }),
        );
        expect(exited).toEqual({ code: 0, signal: null });
        expect((yield* Clock.currentTimeMillis) - signalledAt).toBeLessThan(10_000);
        expect(messagesOf(runner)).toContain(
          `session ${sessionId}: left for another runner to take over before its sandbox was made`,
        );
        expect(callsAbout(cell, sessionId)).toEqual(['claim']);
        expectNoSecret(runner, cell);
      }).pipe(Effect.scoped, Effect.runPromise),
    TEST_TIMEOUT_MS,
  );

  it(
    'exits 1 past its 15 s grace, saying so, when stopping never ends',
    () =>
      Effect.gen(function* () {
        // The runner's process around a program that, interrupted, never ends: the forced exit is
        // all that ends it.
        const program = [
          `const { runRunnerProcess, runnerLog } = await import(${JSON.stringify(pathToFileURL(join(SRC, 'bin.ts')).href)});`,
          "const Effect = await import('effect/Effect');",
          'const log = runnerLog({ values: () => [], version: () => 0 });',
          "Effect.runSync(log.info('ready'));",
          'runRunnerProcess(Effect.never.pipe(Effect.onInterrupt(() => Effect.never)), log);',
        ].join('\n');
        const runner = yield* startRunner('--input-type=module', ['--eval', program], {}, []);
        yield* waitFor(() => runner.stderr().includes('"ready"'), 'the program to run');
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
        expect(lineSaying(runner, 'the runner did not stop in time.')).toMatchObject({
          level: 'error',
        });
        expect(tookMs).toBeGreaterThan(14_000);
        expect(tookMs).toBeLessThan(25_000);
      }).pipe(Effect.scoped, Effect.runPromise),
    TEST_TIMEOUT_MS,
  );

  it(
    'writes a log line whole before it returns, so one said just before process.exit is never lost',
    () =>
      Effect.gen(function* () {
        // About eight times a pipe's buffer: `process.stderr.write` on a pipe, asynchronous on
        // macOS, loses all but its first 64 KiB or so to the exit. Touching `process.stderr` first
        // makes fd 2 non-blocking, as anything in the runner touching it would, so a full pipe
        // refuses the write (EAGAIN) until the reader takes what it holds. Words, not one long run
        // of letters, which the log's scrub reads in time quadratic in its length.
        const words = 60_000;
        const program = [
          `const { runnerLog } = await import(${JSON.stringify(pathToFileURL(join(SRC, 'bin.ts')).href)});`,
          "const Effect = await import('effect/Effect');",
          "process.stderr.write('');",
          'const log = runnerLog({ values: () => [], version: () => 0 });',
          `Effect.runSync(log.error('sprocket '.repeat(${words})));`,
          'process.exit(1);',
        ].join('\n');
        const runner = yield* startRunner('--input-type=module', ['--eval', program], {}, []);
        expect(yield* runner.exited).toEqual({ code: 1, signal: null });
        const [line, ...more] = loggedBy(runner);
        expect(more).toEqual([]);
        expect(line?.level).toBe('error');
        expect(line?.msg).toBe('sprocket '.repeat(words));
      }).pipe(Effect.scoped, Effect.runPromise),
    TEST_TIMEOUT_MS,
  );

  it(
    'loads no agent code and no socket as it starts: no orchestration, harness, agent SDK, host, t3 package or ws, beside its log',
    () =>
      Effect.gen(function* () {
        const cell = yield* standInCell;
        const folder = yield* temporaryFolder;
        const record = join(folder, 'modules.txt');
        writeFileSync(record, '');
        // The real bin, on E2B (its provider is made, and calls nothing until a session starts).
        const runner = yield* startRunner(
          BIN,
          ['--api-url', cell.url, '--runner-id', RUNNER_ID],
          {
            ...RUNNER_ENV,
            E2B_API_KEY: 'e2b_sprocket_0123456789',
            CONSOLA_TEST_MODULE_RECORD: record,
          },
          ['--import', RECORD_MODULES],
        );
        expect(
          yield* awaitCall(cell, 'a poll', (call) =>
            call.route === 'work' ? call.query.runnerId : undefined,
          ),
        ).toBe(RUNNER_ID);
        runner.signal('SIGTERM');
        expect(yield* runner.exited).toEqual({ code: 0, signal: null });

        const loaded = readFileSync(record, 'utf8')
          .split('\n')
          .filter((url) => url !== '');
        // The record holds what the runner is made of: it works.
        expect(loaded.some((url) => url.endsWith('/apps/runner/src/bin.ts'))).toBe(true);
        expect(loaded.some((url) => url.includes('/packages/runner-protocol/dist/'))).toBe(true);
        expect(loaded.some((url) => url.includes('/packages/sandbox/dist/'))).toBe(true);
        expect(loaded.some((url) => url.includes('/node_modules/openapi-fetch/'))).toBe(true);
        // Its log: `@consola/logging`, with pino and OpenTelemetry's API beneath it.
        expect(loaded.some((url) => url.includes('/packages/logging/dist/'))).toBe(true);
        expect(loaded.some((url) => url.includes('/node_modules/pino/'))).toBe(true);
        expect(loaded.some((url) => url.includes('/node_modules/@opentelemetry/api/'))).toBe(true);
        expect(loaded.filter((url) => AGENT_CODE.some((pattern) => pattern.test(url)))).toEqual([]);
        expect(loaded.filter((url) => WS.test(url))).toEqual([]);
        expect(runner.printed).toEqual([]);
        expect(runner.stderr()).not.toContain(RUNNER_SECRET);
      }).pipe(Effect.scoped, Effect.runPromise),
    TEST_TIMEOUT_MS,
  );

  it(
    'exits 0 on a SIGTERM that comes while it loads, as once it runs',
    () =>
      Effect.gen(function* () {
        const cell = yield* standInCell;
        const runner = yield* startRunner(BIN, ['--api-url', cell.url, '--runner-id', RUNNER_ID], {
          ...RUNNER_ENV,
          E2B_API_KEY: 'e2b_sprocket_0123456789',
        });
        yield* Effect.sleep(Duration.millis(EARLY_SIGNAL_MS));
        runner.signal('SIGTERM');
        expect(yield* runner.exited).toEqual({ code: 0, signal: null });
        expect(runner.printed).toEqual([]);
      }).pipe(Effect.scoped, Effect.runPromise),
    TEST_TIMEOUT_MS,
  );

  it.each<[string, string[], NodeJS.ProcessEnv, RegExp]>([
    ['no secret', [], { CONSOLA_RUNNER_SECRET: '' }, /^CONSOLA_RUNNER_SECRET is not set/],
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
    ['no sandbox provider to run on', [], {}, /^No sandbox provider is configured/],
  ])(
    'refuses to start on %s: an error line on stderr, exit 1, nothing on stdout, no secret said',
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
        expect(lineSaying(runner, message)).toMatchObject({ level: 'error' });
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
        const said = messagesOf(runner).join('\n');
        for (const name of NO_LONGER_READ) {
          if (name in LEFTOVER_ENV) {
            expect(
              lineSaying(runner, new RegExp(`^${name} is set but no longer read`)),
            ).toMatchObject({ level: 'warn' });
          }
        }
        expect(said).toMatch(/CONSOLA_RUNNER_SECRET is not set/);
        expect(said).not.toMatch(/GH_TOKEN is set/);
        expect(runner.printed).toEqual([]);
        for (const secret of RUNNER_SECRETS) expect(runner.stderr()).not.toContain(secret);
      }).pipe(Effect.scoped, Effect.runPromise),
    TEST_TIMEOUT_MS,
  );
});

describe('consola-runner and a claim it cannot read', () => {
  it(
    'gives the claim up at once, tells the cell why, naming the field alone, and starts nothing',
    () =>
      Effect.gen(function* () {
        const cell = yield* standInCell;
        const folder = yield* temporaryFolder;
        const runner = yield* startRunner(
          LOCAL_RUNNER,
          ['--api-url', cell.url, '--runner-id', RUNNER_ID],
          { ...RUNNER_ENV, TMPDIR: folder },
        );
        yield* awaitCall(cell, 'a poll', (call) => (call.route === 'work' ? call : undefined));
        // A token past even the generous cap: the runner's reader refuses the claim, as it refused
        // every claim with GitHub's stateless tokens while the cap was 255.
        const sessionId = 'session-sprocket-unreadable';
        const unreadable = `${CLAIM_GIT_TOKEN}${'x'.repeat(GIT_TOKEN_MAX)}`;
        const claim = claimOf(sessionId);
        cell.offerStart({ ...claim, gitToken: { token: unreadable, expiresAt: 4_102_444_800 } }, 3);
        expect(
          yield* awaitCall(cell, 'the give-up', (call) =>
            call.route === 'giveUp' ? call : undefined,
          ),
        ).toEqual({
          route: 'giveUp',
          sessionId,
          call: {
            runnerId: RUNNER_ID,
            lease: 3,
            reason: 'claim_unreadable',
            field: 'gitToken.token',
          },
        });
        // Claimed once, never again, and nothing started or said of the session.
        yield* Effect.sleep(Duration.millis(1500));
        expect(callsAbout(cell, sessionId)).toEqual(['claim', 'giveUp']);
        expect(runner.stderr()).toContain(
          `gave up the claim of session ${sessionId} at lease 3: its answer could not be read, and the cell ends the session`,
        );
        runner.signal('SIGTERM');
        expect(yield* runner.exited).toEqual({ code: 0, signal: null });
        expect(runner.stderr()).not.toContain(unreadable.slice(0, 40));
        expectNoSecret(runner, cell);
      }).pipe(Effect.scoped, Effect.runPromise),
    TEST_TIMEOUT_MS,
  );
});

describe("consola-runner and a session's record", () => {
  it(
    "seals the record its session's host printed whole when the cell stops the session, then says stopped, lets the lease go and polls again with its slot back",
    () =>
      Effect.gen(function* () {
        const cell = yield* standInCell;
        const runner = yield* startRunner(
          LOCAL_RUNNER,
          ['--api-url', cell.url, '--runner-id', RUNNER_ID, '--slots', '2'],
          {
            ...RUNNER_ENV,
            CONSOLA_TEST_SESSION_HOST: RECORDING_HOST,
            CONSOLA_TEST_SANDBOX_STOP: 'kills',
          },
        );
        const sessionId = 'session-sprocket-runner-rec';
        cell.offerStart(claimOf(sessionId));
        yield* updateWith(cell, sessionId, 'running');
        yield* awaitCall(cell, 'the first batch', (call) =>
          call.route === 'batch' ? call.call : undefined,
        );

        // The cell's stop: the host asked to finish, its last word, then the sandbox's stop and
        // the seal, the end the runner's own, and the lease let go.
        cell.stop(sessionId);
        yield* awaitCall(cell, 'the release', (call) =>
          call.route === 'release' ? call : undefined,
        );
        expect(
          yield* awaitCall(cell, 'the seal', (call) =>
            call.route === 'seal' ? call.call.seal : undefined,
          ),
        ).toMatchObject({ type: 'record.seal', sessionId, sequence: 1, end: { cutOff: null } });
        expectSaid(cell, sessionId, ['running', 'batch', 'seal', 'stopped']);
        // Held no more, so its slot is free again.
        const releasedAt = cell.calls.findIndex((call) => call.route === 'release');
        yield* waitFor(
          () =>
            cell.calls.some(
              (call, index) =>
                index > releasedAt && call.route === 'work' && call.query.slots === 2,
            ),
          'a poll with both slots free',
        );

        runner.signal('SIGTERM');
        expect(yield* runner.exited).toEqual({ code: 0, signal: null });
        expectNoSecret(runner, cell);
      }).pipe(Effect.scoped, Effect.runPromise),
    TEST_TIMEOUT_MS,
  );

  it(
    "sends nothing of a record whose head names another session's thread, and says why in its log",
    () =>
      Effect.gen(function* () {
        const cell = yield* standInCell;
        const runner = yield* startRunner(
          LOCAL_RUNNER,
          ['--api-url', cell.url, '--runner-id', RUNNER_ID],
          { ...RUNNER_ENV, CONSOLA_TEST_SESSION_HOST: SPOILING_HOST },
        );
        const sessionId = 'session-sprocket-runner-spoiled';
        cell.offerStart(claimOf(sessionId));
        yield* updateWith(cell, sessionId, 'running');
        yield* waitFor(
          () => runner.stderr().includes(`session ${sessionId}: its record's copy is dropped`),
          'the copy to be dropped',
        );
        cell.stop(sessionId);
        yield* awaitCall(cell, 'the release', (call) =>
          call.route === 'release' ? call : undefined,
        );
        expect(callsAbout(cell, sessionId)).toEqual([
          'claim',
          'sandbox',
          'running',
          'stopped',
          'release',
        ]);
        runner.signal('SIGTERM');
        expect(yield* runner.exited).toEqual({ code: 0, signal: null });
        expectNoSecret(runner, cell);
      }).pipe(Effect.scoped, Effect.runPromise),
    TEST_TIMEOUT_MS,
  );
});

describe('runUntilStopped', () => {
  /** A key the runner holds until its stop lets the session go. */
  const HELD_KEY = 'sk-ant-sprocket-held-0123456789';

  it.each<['copies' | 'work', readonly string[]]>([
    // The work is let go of before the stop; the copies go on through it, to the scope's close.
    ['copies', ['work ended', 'stop']],
    ['work', ['stop', 'copies ended']],
  ])(
    'ends the runner when its %s die: its stop, then a failure scrubbed of the secrets it held as it failed',
    (dying, order) =>
      Effect.gen(function* () {
        const happened: string[] = [];
        const held = [HELD_KEY];
        // A moment in, so both have begun.
        const dies = Effect.sleep(Duration.millis(20)).pipe(
          Effect.andThen(Effect.die(new Error(`a ${dying} broke on ${HELD_KEY}`))),
        );
        const waits = (what: string) =>
          Effect.never.pipe(Effect.ensuring(Effect.sync(() => happened.push(`${what} ended`))));
        const exit = yield* runUntilStopped({
          work: dying === 'work' ? dies : waits('work'),
          copies: dying === 'copies' ? dies : waits('copies'),
          // The stop lets the session go, and its key with it: the failure was scrubbed before.
          stop: Effect.sync(() => {
            happened.push('stop');
            held.length = 0;
          }),
          secrets: () => held,
        }).pipe(Effect.scoped, Effect.exit);
        // The scope's close asks the copies to end, and does not wait for them.
        yield* Effect.sleep(Duration.millis(50));

        expect(happened).toEqual(order);
        expect(Exit.isFailure(exit)).toBe(true);
        if (!Exit.isFailure(exit)) return;
        const failed = exit.cause.reasons
          .map((reason) => (reason._tag === 'Fail' ? reason.error : undefined))
          .find((error) => error !== undefined);
        expect(failed).toBeInstanceOf(RunnerFailed);
        expect(failed?.message).toContain(`a ${dying} broke on ${REDACTED}`);
        expect(failed?.message).not.toContain(HELD_KEY);
      }).pipe(Effect.runPromise),
  );

  it('runs its stop on an interrupt while the copies go on, and ends them only with its scope', () =>
    Effect.gen(function* () {
      let ticks = 0;
      const during: number[] = [];
      const copies = Effect.forever(
        Effect.sleep(Duration.millis(5)).pipe(Effect.andThen(Effect.sync(() => (ticks += 1)))),
      );
      const stop = Effect.gen(function* () {
        during.push(ticks);
        yield* Effect.sleep(Duration.millis(200));
        during.push(ticks);
      });
      const running = yield* runUntilStopped({
        work: Effect.never,
        copies,
        stop,
        secrets: () => [],
      }).pipe(Effect.scoped, Effect.forkChild);
      yield* Effect.sleep(Duration.millis(50));
      yield* Fiber.interrupt(running);

      // The copies ticked all through the stop, and not once after the scope closed.
      const [began = 0, ended = 0] = during;
      expect(ended).toBeGreaterThan(began);
      // The scope's close asks them to end, and does not wait: let the ask land first.
      yield* Effect.sleep(Duration.millis(20));
      const afterwards = ticks;
      yield* Effect.sleep(Duration.millis(50));
      expect(ticks).toBe(afterwards);
      expect(Exit.hasInterrupts(yield* Fiber.await(running))).toBe(true);
    }).pipe(Effect.runPromise));
});

describe('parseRunnerArgs', () => {
  const flags = ['--api-url', 'https://api.sprocket.test', '--runner-id', 'r-1'];
  const quiet = () => effectLog(memoryLog().log);
  const parse = (argv: readonly string[], env: NodeJS.ProcessEnv = RUNNER_ENV) =>
    Effect.runSync(parseRunnerArgs(argv, env, quiet()));
  const refusal = (argv: readonly string[], env: NodeJS.ProcessEnv = RUNNER_ENV) =>
    Effect.runSync(Effect.flip(parseRunnerArgs(argv, env, quiet())));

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
    const logged = memoryLog({ service: 'runner' });
    const args = Effect.runSync(
      parseRunnerArgs(
        flags,
        { ...RUNNER_ENV, ...LEFTOVER_ENV, OPENAI_API_KEY: '' },
        effectLog(logged.log),
      ),
    );
    expect(args.secrets.values()).toEqual([RUNNER_SECRET]);
    expect(args.harnesses).toEqual(['claude', 'codex']);
    expect(logged.lines().map((line) => line.level)).toEqual(['warn', 'warn', 'warn']);
    for (const name of ['GIT_TOKEN', 'ANTHROPIC_API_KEY', 'OPENAI_API_KEY']) {
      expect(logged.messages().join('\n')).toContain(`${name} is set but no longer read`);
    }
    for (const secret of RUNNER_SECRETS) expect(logged.text()).not.toContain(secret);
  });

  it('takes the value of every variable in RUNNER_SECRET_VARIABLES out of what it says', () => {
    const values = Object.fromEntries(
      RUNNER_SECRET_VARIABLES.map((name) => [name, `sprocket-${name.toLowerCase()}-0123456789`]),
    );
    const args = parse(flags, { ...RUNNER_ENV, ...values });
    // The runner's log reads the set it was made with (`main`): the same pipeline, in memory.
    const logged = memoryLog({ service: 'runner', secrets: () => args.secrets.values() });
    for (const [name, value] of Object.entries(values)) {
      expect(args.secrets.values(), name).toContain(value);
      logged.log.warn(`${name}=${value}`, {
        err: new Error(`refused ${encodeURIComponent(value)}`),
      });
    }
    expect(logged.messages()).toEqual(Object.keys(values).map((name) => `${name}=${REDACTED}`));
    for (const value of Object.values(values)) expect(logged.text()).not.toContain(value);
  });

  it('holds a session’s key and token only while the session is held', () => {
    const { secrets } = parse(flags);
    const logged = memoryLog({ service: 'runner', secrets: () => secrets.values() });
    // Of no credential's shape, which the log takes out whatever the set holds.
    secrets.add('session-sprocket-1', ['sprocket-claim-model-key', 'sprocket-claim-git-token']);
    logged.log.info('sprocket-claim-model-key');
    secrets.forget('session-sprocket-1');
    logged.log.info('sprocket-claim-model-key');
    expect(logged.messages()).toEqual([REDACTED, 'sprocket-claim-model-key']);
  });

  it('fills the secret set its caller hands it, which the log reads, and holds every secret-named field of what it read', () => {
    const secrets = makeSessionSecrets(['sprocket-e2b-0123456789', RUNNER_SECRET]);
    const env = { ...RUNNER_ENV, E2B_API_KEY: 'sprocket-e2b-0123456789' };
    const args = Effect.runSync(parseRunnerArgs(flags, env, quiet(), secrets));
    expect(args.secrets).toBe(secrets);
    // A new field whose name says it is secret joins the set the log is scrubbed of, or this
    // fails. `secrets` is the set itself.
    const secretNamed = Object.entries(args).filter(
      ([name]) => /secret|key|token|password|credential/i.test(name) && name !== 'secrets',
    );
    expect(secretNamed.map(([name]) => name)).toEqual(['secret']);
    for (const [name, value] of secretNamed) {
      expect(typeof value, name).toBe('string');
      expect(args.secrets.values(), name).toContain(value);
    }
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
      parseRunnerArgs(
        ['--api-url', 'https://api.sprocket.test', '--runner-id', 'r-1'],
        { ...RUNNER_ENV, E2B_API_KEY: 'e2b_sprocket_0123456789' },
        effectLog(memoryLog().log),
      ),
    );
    expect(args.secrets.values()).toContain('e2b_sprocket_0123456789');
  });
});
