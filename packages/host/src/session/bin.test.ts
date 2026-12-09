// @effect-diagnostics nodeBuiltinImport:off - It starts the host with node and reads what it prints.
import { execFileSync, spawn } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import { generateKeyPairSync } from 'node:crypto';
import type { KeyObject } from 'node:crypto';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { connect, createServer } from 'node:net';
import type { Server } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { CommandId, ORCHESTRATION_V2_WS_METHODS, ThreadId } from '@consola/conversation';
import type { OrchestrationV2ThreadProjection } from '@consola/conversation';
import type * as Cause from 'effect/Cause';
import * as Clock from 'effect/Clock';
import * as Duration from 'effect/Duration';
import * as Effect from 'effect/Effect';
import * as Option from 'effect/Option';
import * as Queue from 'effect/Queue';
import * as Stream from 'effect/Stream';
import { HOST_LINE_TYPES } from '@consola/runner-protocol';
import { decodeJwt } from 'jose';
import { afterEach, describe, expect, it } from 'vite-plus/test';
import { DEV_PASS_SECONDS } from './adapters/devPass.ts';
import { HOST_END_WRITE_WAIT } from './adapters/hostOutput.ts';
import { RECORD_CATCH_UP } from './adapters/stdoutRecord.ts';
import {
  DEV_SESSION_ID,
  FOLLOW_FROM_VARIABLE,
  folderWarning,
  IDLE_CHECK_INTERVAL,
  parseFollowArgs,
  parseSessionArgs,
  readAgentRunFile,
  SHUTDOWN_GRACE,
  StartFailed,
  temporaryStateDir,
  UsageError,
} from './bin.ts';
import { isolateMachine } from '../testing/machine.ts';
import {
  printedRecord,
  printPoints,
  sealedPrintedRecord,
  sealedPrintedRecordTwice,
} from '../testing/conversationRecord.ts';
import { loadReplay, REPLAY_TITLE, sendMessage, statuses } from '../testing/replay.ts';
import { signCellPass } from '../testing/cellPass.ts';
import { connectHost } from '../testing/hostClient.ts';
import type { WireClient } from '../testing/hostClient.ts';
import { MCP_APP_REPLAY_FIXTURE, replayScrapeApp } from '../testing/mcpAppReplay.ts';

/**
 * Each test runs on a machine of its own (`./testing/machine.ts`): a temporary home, no CLI config
 * or login variables, and fake CLIs first on the PATH. Every host a test starts inherits that
 * environment, so the host's drivers only ever find the fakes.
 */
const machine = isolateMachine();

/** The command as the runner's sandbox starts it: the session host's entry, the package's bin. */
const BIN = join(import.meta.dirname, 'main.ts');
/** The same command, its Claude driver replaying one of t3's fixtures (test-only). */
const REPLAY_ENTRY = join(import.meta.dirname, '..', 'testing', 'replaySession.ts');

/**
 * How long after spawning a test signals a host it means to catch loading: past Node's own start
 * (tens of milliseconds), well before the program it loads has (seconds; `main.ts`).
 */
const EARLY_SIGNAL_MS = 400;
/** Starting node, loading t3 and hydrating its drivers takes seconds; under load, more. */
const LINE_TIMEOUT = Duration.seconds(60);
const TEST_TIMEOUT_MS = 150_000;

type Line = { readonly type: string } & Record<string, unknown>;
type Exited = { readonly code: number | null; readonly signal: NodeJS.Signals | null };

/** A host a test started: its stdout lines as they arrive, its stderr, and how it ended. */
type Host = {
  readonly pid: number;
  /** Every stdout line, as printed, the record's included. */
  readonly printed: readonly string[];
  /**
   * The next stdout line that is not the record's (`record-…`, read with `recordOf`), parsed;
   * dies when the host ends first or prints none in time.
   */
  readonly next: Effect.Effect<Line>;
  readonly stderr: () => string;
  readonly exited: Effect.Effect<Exited>;
  readonly signal: (signal: NodeJS.Signals) => void;
  /** Closes the test's end of the host's stdout: the host's next write meets a broken pipe. */
  readonly closeStdout: () => void;
  /** Closes the test's end of the host's stderr: its next log meets a broken pipe. */
  readonly closeStderr: () => void;
  /** Stops reading the host's stdout: once the pipe is full, the host's writes wait. */
  readonly stopReading: () => void;
};

/** Hosts still running when a test ends are killed, before the machine checks its record. */
const running = new Set<ChildProcess>();
afterEach(() => {
  for (const child of running) child.kill('SIGKILL');
  running.clear();
});

/** The test machine's environment (set on this process by `isolateMachine`), and `env` over it. */
const machineEnv = (env: NodeJS.ProcessEnv): NodeJS.ProcessEnv => ({ ...process.env, ...env });

/** The test machine's `PATH` with `dir` first. */
const pathWithFirst = (dir: string): string => `${dir}:${process.env.PATH ?? ''}`;

const parseLine = (printed: string): Line => JSON.parse(printed) as Line;

/** Whether a printed line is one of the session's record (`record-head`, `record-event`, …). */
const isRecordText = (printed: string): boolean => printed.startsWith('{"type":"record-');

/** Starts `node <script> <args>` with the test machine's environment (and `env` over it). */
const startHost = Effect.fn('startHost')(function* (
  script: string,
  args: readonly string[],
  env: NodeJS.ProcessEnv = {},
) {
  const lines = yield* Queue.unbounded<string, Cause.Done>();
  // The machine's PATH holds only fake CLIs and /usr/bin:/bin, so node is named by its path.
  const child = spawn(process.execPath, [script, ...args], {
    env: machineEnv(env),
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  running.add(child);
  const printed: string[] = [];
  let buffered = '';
  let stderr = '';
  child.stdout?.setEncoding('utf8');
  child.stdout?.on('data', (chunk: string) => {
    buffered += chunk;
    let newline = buffered.indexOf('\n');
    while (newline !== -1) {
      const printedLine = buffered.slice(0, newline);
      buffered = buffered.slice(newline + 1);
      printed.push(printedLine);
      if (!isRecordText(printedLine)) Queue.offerUnsafe(lines, printedLine);
      newline = buffered.indexOf('\n');
    }
  });
  child.stderr?.setEncoding('utf8');
  child.stderr?.on('data', (chunk: string) => {
    stderr += chunk;
  });
  const exited = new Promise<Exited>((resolve) => {
    child.on('exit', (code, signal) => {
      running.delete(child);
      Queue.endUnsafe(lines);
      resolve({ code, signal });
    });
  });
  const tail = () => `stderr:\n${stderr.slice(-4000)}`;
  if (child.pid === undefined) return yield* Effect.die(new Error('node did not start'));
  const host: Host = {
    pid: child.pid,
    printed,
    next: Queue.take(lines).pipe(
      Effect.map(parseLine),
      Effect.catch(() => Effect.die(new Error(`the host ended first; ${tail()}`))),
      Effect.timeoutOrElse({
        duration: LINE_TIMEOUT,
        orElse: () => Effect.die(new Error(`no line from the host in time; ${tail()}`)),
      }),
    ),
    stderr: () => stderr,
    exited: Effect.promise(() => exited),
    signal: (signal) => child.kill(signal),
    closeStdout: () => child.stdout?.destroy(),
    closeStderr: () => child.stderr?.destroy(),
    stopReading: () => {
      child.stdout?.removeAllListeners('data');
      child.stdout?.pause();
    },
  };
  return host;
});

/** Every line the host printed is one JSON object of a type the runner reads. */
const expectOnlyHostLines = (printed: readonly string[]) => {
  for (const each of printed) {
    const parsed = parseLine(each);
    expect(parsed).toMatchObject({ type: expect.any(String) });
    expect(HOST_LINE_TYPES).toContain(parsed.type);
  }
};

/** The types of the lines that are not the record's, in order. */
const typesOf = (printed: readonly string[]) =>
  printed.filter((each) => !isRecordText(each)).map((each) => parseLine(each).type);

/**
 * The session's record, which the host printed whole: in the protocol's order, its head naming
 * `sessionId`, and `record-done` counting its events. Answers the projection it seals to.
 */
const expectWholeRecord = (printed: readonly string[], sessionId: string) => {
  const record = printedRecord(printed);
  expect(record.inOrder).toBe(true);
  expect(record.after).toEqual([]);
  expect(record.head?.threadId).toBe(sessionId);
  expect(record.events.length).toBeGreaterThan(0);
  expect(record.done).toEqual({ copy: 'whole', events: record.events.length, appDocuments: 0 });
  const sealed = sealedPrintedRecord(record);
  expect(sealed.cutOff).toBeNull();
  return sealed.projection;
};

/** Whether `record-done` came before the host's `exit` line. */
const recordDoneBeforeExit = (printed: readonly string[]) => {
  const done = printed.findIndex((each) => each.startsWith('{"type":"record-done"'));
  const exit = printed.findIndex((each) => each.startsWith('{"type":"exit"'));
  return done !== -1 && exit !== -1 && done < exit;
};

/** A folder for the test, removed with its scope. */
const tempFolder = (prefix: string) =>
  Effect.acquireRelease(
    Effect.sync(() => mkdtempSync(join(tmpdir(), prefix))),
    (dir) => Effect.sync(() => rmSync(dir, { recursive: true, force: true })),
  );

/** t3's settings file in `stateDir`, with update checks off: the host asks no one online. */
const writeOfflineSettings = (stateDir: string) => {
  mkdirSync(join(stateDir, 'userdata'), { recursive: true });
  writeFileSync(
    join(stateDir, 'userdata', 'settings.json'),
    JSON.stringify({ enableProviderUpdateChecks: false }),
  );
};

const offlineState = tempFolder('consola-host-bin-state-').pipe(
  Effect.tap((stateDir) => Effect.sync(() => writeOfflineSettings(stateDir))),
);

/**
 * A `claude` that answers `--version` as an installed CLI, so t3 runs its capabilities probe; the
 * probe's `claude` records its pid and `HOME` in `pids` and stays running, as a CLI's would.
 */
const writeLongLivedClaude = (dir: string, pids: string) => {
  writeFileSync(pids, '');
  const claude = join(dir, 'claude');
  writeFileSync(
    claude,
    [
      '#!/bin/sh',
      'if [ "$1" = "--version" ]; then echo "2.1.0 (Claude Code)"; exit 0; fi',
      `printf '%s\\t%s\\n' "$$" "\${HOME-}" >> '${pids}'`,
      'exec sleep 120',
      '',
    ].join('\n'),
  );
  chmodSync(claude, 0o755);
};

const readPids = (pids: string) =>
  readFileSync(pids, 'utf8')
    .split('\n')
    .filter((row) => row.length > 0)
    .map((row) => {
      const [pid = '', home = ''] = row.split('\t');
      return { pid: Number(pid), home };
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

/** A port someone else already listens on, released with the scope. */
const takenPort = Effect.acquireRelease(
  Effect.callback<Server>((resume) => {
    const server = createServer().listen(0, '127.0.0.1', () => resume(Effect.succeed(server)));
  }),
  (server) =>
    Effect.callback<void>((resume) => {
      server.close(() => resume(Effect.void));
    }),
).pipe(
  Effect.map((server) => {
    const address = server.address();
    return typeof address === 'object' && address !== null ? address.port : 0;
  }),
);

/** A pass for `sessionId` signed with `privateKey` as the cell signs one. */
const signPass = (privateKey: KeyObject, sessionId: string) => signCellPass(privateKey, sessionId);

/** The thread's projection, as the first item of a fresh subscription carries it. */
const projectionOf = (client: WireClient, sessionId: string) =>
  client[ORCHESTRATION_V2_WS_METHODS.subscribeThread]({ threadId: ThreadId.make(sessionId) }).pipe(
    Stream.runHead,
    Effect.flatMap((first) =>
      Option.isSome(first) && first.value.kind === 'snapshot'
        ? Effect.succeed(first.value.projection)
        : Effect.die(new Error('The host sent no snapshot.')),
    ),
  );

/** Asks the host for the thread's projection until `done` holds for it, which it answers. */
const untilProjection = (
  client: WireClient,
  sessionId: string,
  done: (projection: OrchestrationV2ThreadProjection) => boolean,
) =>
  Effect.gen(function* () {
    while (true) {
      const projection = yield* projectionOf(client, sessionId);
      if (done(projection)) return projection;
      yield* Effect.sleep(Duration.millis(200));
    }
  }).pipe(
    Effect.timeoutOrElse({
      duration: LINE_TIMEOUT,
      orElse: () => Effect.die(new Error('the thread never got there')),
    }),
  );

describe('consola-host session', () => {
  it(
    "replaying t3's simple fixture: ready, dev-pass, then a message brings status and title lines",
    () =>
      Effect.gen(function* () {
        const { variant, text } = yield* loadReplay('simple');
        const sessionId = 'session-sprocket-bin';
        const host = yield* startHost(REPLAY_ENTRY, [
          'simple',
          'full-access',
          'session',
          '--dev',
          '--session-id',
          sessionId,
          '--harness',
          'claude',
          '--port',
          '0',
        ]);

        const ready = yield* host.next;
        expect(ready).toEqual({ type: 'ready', port: expect.any(Number) });
        const devPass = yield* host.next;
        expect(devPass).toEqual({
          type: 'dev-pass',
          pass: expect.any(String),
          expiresInSeconds: 43_200,
        });
        const pass = devPass.pass as string;
        const claims = decodeJwt(pass);
        expect(claims).toMatchObject({ sub: 'dev', ws: 'local', sid: sessionId });
        expect((claims.exp ?? 0) - (claims.iat ?? 0)).toBe(DEV_PASS_SECONDS);

        const { client } = yield* connectHost(ready.port as number, pass);
        const spec = { sessionId, harness: 'claude', cwd: '' } as const;
        yield* client[ORCHESTRATION_V2_WS_METHODS.dispatchCommand](
          sendMessage(spec, text, variant.modelSelection),
        );

        // The run works and ends, and t3 titles the thread: from the message's title seed at once,
        // then with the title its text generation gives. Each line is printed once, on a change.
        const seen: Line[] = [];
        const settled = () =>
          seen.some((each) => each.type === 'title' && each.title === REPLAY_TITLE) &&
          seen.filter((each) => each.type === 'status').at(-1)?.status === 'idle';
        while (!settled()) seen.push(yield* host.next);
        const statusLines = seen.filter((each) => each.type === 'status');
        expect(statusLines[0]).toEqual({ type: 'status', status: 'working' });
        expect(statusLines.at(-1)).toEqual({ type: 'status', status: 'idle' });
        for (const [index, each] of statusLines.entries()) {
          expect(each.status).not.toBe(statusLines[index - 1]?.status);
        }
        expect(seen.filter((each) => each.type === 'title')).toEqual([
          { type: 'title', title: text },
          { type: 'title', title: REPLAY_TITLE },
        ]);

        host.signal('SIGTERM');
        expect(yield* host.exited).toEqual({ code: 0, signal: null });
        expectOnlyHostLines(host.printed);
        // Its record, printed as it went and done on SIGTERM, seals to the turn it showed.
        const stored = expectWholeRecord(host.printed, sessionId);
        expect(stored?.thread.title).toBe(REPLAY_TITLE);
        expect(stored?.runs.map((run) => run.status)).toEqual(['completed']);
      }).pipe(Effect.scoped, Effect.runPromise),
    TEST_TIMEOUT_MS,
  );

  it(
    'stopped mid-turn, its record is whole to the thread’s end: the run t3 stopped as it shut down',
    () =>
      Effect.gen(function* () {
        const { variant, text } = yield* loadReplay('simple');
        const sessionId = 'session-sprocket-stopped-mid-turn';
        // Each recorded frame waits, so the turn is still running when the host is stopped.
        const host = yield* startHost(
          REPLAY_ENTRY,
          [
            'simple',
            'full-access',
            'session',
            '--dev',
            '--session-id',
            sessionId,
            '--harness',
            'claude',
            '--port',
            '0',
          ],
          { CONSOLA_TEST_REPLAY_PACE_MS: '700', CONSOLA_TEST_REPLAY_CUT_SHORT: '1' },
        );
        const ready = yield* host.next;
        const devPass = yield* host.next;
        const { client } = yield* connectHost(ready.port as number, devPass.pass as string);
        const spec = { sessionId, harness: 'claude', cwd: '' } as const;
        yield* client[ORCHESTRATION_V2_WS_METHODS.dispatchCommand](
          sendMessage(spec, text, variant.modelSelection),
        );
        // The run is under way once the record says so: the CLI took the turn and its answer is
        // streaming.
        yield* waitFor(
          () =>
            host.printed.some(
              (each) =>
                each.startsWith('{"type":"record-event"') &&
                each.includes('"type":"assistant_message"'),
            ),
          'the answer to stream',
        );

        host.signal('SIGTERM');
        expect(yield* host.exited).toEqual({ code: 0, signal: null });
        expectOnlyHostLines(host.printed);
        // What t3 stored as it stopped the run, before the thread closed, is in the record: the
        // run as it ended, never as it was running when the host was asked to stop.
        const stored = expectWholeRecord(host.printed, sessionId);
        const runs = stored?.runs.map((run) => run.status) ?? [];
        expect(runs).toEqual(['cancelled']);
        expect(stored?.runs[0]?.completedAt).not.toBeNull();
      }).pipe(Effect.scoped, Effect.runPromise),
    TEST_TIMEOUT_MS,
  );

  it(
    'stays up while a turn runs with no client connected, past its idle minutes',
    () =>
      Effect.gen(function* () {
        const { variant, text } = yield* loadReplay('turn_interrupt');
        const sessionId = 'session-sprocket-turn';
        const host = yield* startHost(REPLAY_ENTRY, [
          'turn_interrupt',
          'full-access',
          'session',
          '--dev',
          '--session-id',
          sessionId,
          '--harness',
          'claude',
          '--port',
          '0',
          // Three seconds with no client and no turn.
          '--idle-minutes',
          '0.05',
        ]);
        const ready = yield* host.next;
        const devPass = yield* host.next;
        // The fixture's turn runs until it is interrupted; the client that started it goes.
        yield* Effect.scoped(
          Effect.gen(function* () {
            const { client } = yield* connectHost(ready.port as number, devPass.pass as string);
            yield* client[ORCHESTRATION_V2_WS_METHODS.dispatchCommand](
              sendMessage({ sessionId, harness: 'claude', cwd: '' }, text, variant.modelSelection),
            );
          }),
        );
        yield* waitFor(
          () => host.printed.some((line) => line === '{"type":"status","status":"working"}'),
          'the turn to run',
        );
        // Over twice the idle minutes with no client: the running turn keeps the host up.
        yield* Effect.sleep(Duration.seconds(7));
        expect(typesOf(host.printed)).not.toContain('exit');

        // Interrupted, the turn ends, and the host is idle again: it exits on its own.
        yield* Effect.scoped(
          Effect.gen(function* () {
            const { client } = yield* connectHost(ready.port as number, devPass.pass as string);
            const first = yield* client[ORCHESTRATION_V2_WS_METHODS.subscribeThread]({
              threadId: ThreadId.make(sessionId),
            }).pipe(Stream.runHead);
            const runId =
              Option.isSome(first) && first.value.kind === 'snapshot'
                ? first.value.projection.runs[0]?.id
                : undefined;
            if (runId === undefined) return yield* Effect.die(new Error('no run to interrupt'));
            yield* client[ORCHESTRATION_V2_WS_METHODS.dispatchCommand]({
              type: 'run.interrupt',
              commandId: CommandId.make(`command:${sessionId}:interrupt-1`),
              threadId: ThreadId.make(sessionId),
              runId,
            });
          }),
        );
        expect(yield* host.exited).toEqual({ code: 0, signal: null });
        expect(typesOf(host.printed).at(-1)).toBe('exit');
        expectOnlyHostLines(host.printed);
        // The record is done before the host says it exits, and holds the interrupted turn.
        expect(recordDoneBeforeExit(host.printed)).toBe(true);
        const stored = expectWholeRecord(host.printed, sessionId);
        expect(stored?.runs.map((run) => run.status)).toEqual(['interrupted']);
      }).pipe(Effect.scoped, Effect.runPromise),
    TEST_TIMEOUT_MS,
  );

  it(
    "exits 1 with a message when the stream that keeps the thread's snapshot current ends",
    () =>
      Effect.gen(function* () {
        const sessionId = 'session-sprocket-stream';
        const host = yield* startHost(
          REPLAY_ENTRY,
          [
            'simple',
            'full-access',
            'session',
            '--dev',
            '--session-id',
            sessionId,
            '--harness',
            'claude',
            '--port',
            '0',
          ],
          { CONSOLA_TEST_EVENT_STREAM: 'ends' },
        );
        expect(yield* host.next).toMatchObject({ type: 'ready' });
        expect(yield* host.exited).toEqual({ code: 1, signal: null });
        // The last line on stderr says why: the runner reports it as the session's error.
        const lines = host.stderr().trimEnd().split('\n');
        expect(lines.at(-1)).toBe(
          `consola-host: Session ${sessionId} stopped: its thread's event stream ended, so what it shows would go stale.`,
        );
        expect(typesOf(host.printed)).not.toContain('exit');
        expectOnlyHostLines(host.printed);
        // A session that fails still says its record is done.
        expect(printedRecord(host.printed).done).not.toBeNull();
      }).pipe(Effect.scoped, Effect.runPromise),
    TEST_TIMEOUT_MS,
  );

  it(
    'exits 1, saying so, when its stop after an idle exit hangs past the grace',
    () =>
      Effect.gen(function* () {
        const host = yield* startHost(
          REPLAY_ENTRY,
          [
            'simple',
            'full-access',
            'session',
            '--dev',
            '--harness',
            'claude',
            '--port',
            '0',
            // Three seconds with no client and no turn.
            '--idle-minutes',
            '0.05',
          ],
          { CONSOLA_TEST_SESSION_STOP: 'hangs' },
        );
        expect(yield* host.next).toMatchObject({ type: 'ready' });
        expect(yield* host.next).toMatchObject({ type: 'dev-pass' });
        expect(yield* host.next).toEqual({ type: 'exit', reason: 'idle' });
        const exitedAt = yield* Clock.currentTimeMillis;
        const exited = yield* host.exited.pipe(
          Effect.timeoutOrElse({
            duration: Duration.seconds(40),
            orElse: () =>
              Effect.die(
                new Error(`the host never exited; stderr:\n${host.stderr().slice(-2000)}`),
              ),
          }),
        );
        expect(exited).toEqual({ code: 1, signal: null });
        expect(host.stderr()).toContain('consola-host: the session did not stop in time.');
        // The grace counts from the exit line, not from something later.
        const tookMs = (yield* Clock.currentTimeMillis) - exitedAt;
        expect(tookMs).toBeGreaterThan(14_000);
        expect(tookMs).toBeLessThan(25_000);
        expectOnlyHostLines(host.printed);
      }).pipe(Effect.scoped, Effect.runPromise),
    TEST_TIMEOUT_MS,
  );

  it(
    'a host whose stdout reader goes away keeps serving, and stops on SIGTERM',
    () =>
      Effect.gen(function* () {
        const { variant, text } = yield* loadReplay('simple');
        const sessionId = 'session-sprocket-reader-gone';
        const host = yield* startHost(REPLAY_ENTRY, [
          'simple',
          'full-access',
          'session',
          '--dev',
          '--session-id',
          sessionId,
          '--harness',
          'claude',
          '--port',
          '0',
        ]);
        const ready = yield* host.next;
        const devPass = yield* host.next;
        // The runner's end of stdout goes: every line the host writes from here meets a broken
        // pipe.
        host.closeStdout();

        const { client } = yield* connectHost(ready.port as number, devPass.pass as string);
        yield* client[ORCHESTRATION_V2_WS_METHODS.dispatchCommand](
          sendMessage({ sessionId, harness: 'claude', cwd: '' }, text, variant.modelSelection),
        );
        // The turn runs and is answered, its record and status lines going nowhere.
        const answered = yield* untilProjection(client, sessionId, (projection) =>
          statuses(projection).includes('completed'),
        );
        const answers = answered.turnItems.filter((item) => item.type === 'assistant_message');
        expect(answers.map((item) => item.type === 'assistant_message' && item.text)).toEqual([
          expect.stringContaining('fixture simple ok'),
        ]);

        host.signal('SIGTERM');
        const signalledAt = yield* Clock.currentTimeMillis;
        const exited = yield* host.exited.pipe(
          Effect.timeoutOrElse({
            duration: Duration.seconds(40),
            orElse: () =>
              Effect.die(
                new Error(`the host never exited; stderr:\n${host.stderr().slice(-2000)}`),
              ),
          }),
        );
        expect(exited).toEqual({ code: 0, signal: null });
        expect((yield* Clock.currentTimeMillis) - signalledAt).toBeLessThan(15_000);
        expect(host.stderr()).not.toContain('the session did not stop in time');
        expectOnlyHostLines(host.printed);
      }).pipe(Effect.scoped, Effect.runPromise),
    TEST_TIMEOUT_MS,
  );

  it(
    'a host whose runner goes away, its stdout and stderr with it, keeps serving, and stops on SIGTERM',
    () =>
      Effect.gen(function* () {
        const { variant, text } = yield* loadReplay('simple');
        const sessionId = 'session-sprocket-runner-gone';
        const socketPath = yield* followSocket;
        const host = yield* startHost(REPLAY_ENTRY, [
          'simple',
          'full-access',
          'session',
          '--dev',
          '--session-id',
          sessionId,
          '--harness',
          'claude',
          '--port',
          '0',
          '--follow-socket',
          socketPath,
        ]);
        const ready = yield* host.next;
        const devPass = yield* host.next;
        // The runner goes, and both its pipes with it, as a runner that dies takes them, or one
        // that lets the command go as it stops (a local sandbox's are its runner's): every line
        // and every log the host writes from here meets a broken pipe.
        host.closeStdout();
        host.closeStderr();
        // Each request on the follow socket that is no follow request is a warning on stderr.
        for (let refused = 0; refused < 20; refused += 1) yield* refusedFollower(socketPath);

        const { client } = yield* connectHost(ready.port as number, devPass.pass as string);
        yield* client[ORCHESTRATION_V2_WS_METHODS.dispatchCommand](
          sendMessage({ sessionId, harness: 'claude', cwd: '' }, text, variant.modelSelection),
        );
        // The turn runs and is answered, its lines and its logs going nowhere.
        const answered = yield* untilProjection(client, sessionId, (projection) =>
          statuses(projection).includes('completed'),
        );
        const answers = answered.turnItems.filter((item) => item.type === 'assistant_message');
        expect(answers.map((item) => item.type === 'assistant_message' && item.text)).toEqual([
          expect.stringContaining('fixture simple ok'),
        ]);
        for (let refused = 0; refused < 20; refused += 1) yield* refusedFollower(socketPath);

        host.signal('SIGTERM');
        const signalledAt = yield* Clock.currentTimeMillis;
        const exited = yield* host.exited.pipe(
          Effect.timeoutOrElse({
            duration: Duration.seconds(40),
            orElse: () => Effect.die(new Error('the host never exited')),
          }),
        );
        expect(exited).toEqual({ code: 0, signal: null });
        expect((yield* Clock.currentTimeMillis) - signalledAt).toBeLessThan(15_000);
      }).pipe(Effect.scoped, Effect.runPromise),
    TEST_TIMEOUT_MS,
  );

  /** The idle exit's idle minutes in that test: three seconds. */
  const UNREAD_IDLE_MINUTES = 0.05;

  /**
   * The longest an idle exit may take once the client has gone, its reader taking nothing: the
   * idle minutes and one idle check, the record's catch-up, up to three waits on the reader (the
   * printer's last line, `record-done`, `exit`), and the session's close after the `exit` line,
   * which the forced exit bounds (`SHUTDOWN_GRACE`). Past it, only the forced exit ends a host.
   */
  const UNREAD_IDLE_EXIT_MS =
    UNREAD_IDLE_MINUTES * 60_000 +
    Duration.toMillis(IDLE_CHECK_INTERVAL) +
    Duration.toMillis(RECORD_CATCH_UP) +
    3 * Duration.toMillis(HOST_END_WRITE_WAIT) +
    Duration.toMillis(SHUTDOWN_GRACE);

  it(
    'an idle exit is not held by a stdout nobody reads',
    () =>
      Effect.gen(function* () {
        const { variant, text } = yield* loadReplay(MCP_APP_REPLAY_FIXTURE);
        // The app's document is past a record chunk's 512 KiB, so the record's lines are far more
        // than a pipe holds.
        const files = yield* tempFolder('consola-host-bin-app-');
        const document = `<!doctype html><html><body>${'Sprocket scrape é€😀 '.repeat(40_000)}</body></html>`;
        expect(Buffer.byteLength(document)).toBeGreaterThan(512 * 1024);
        const appFile = join(files, 'app.json');
        writeFileSync(appFile, JSON.stringify(replayScrapeApp(document)));
        const sessionId = 'session-sprocket-unread';
        const host = yield* startHost(
          REPLAY_ENTRY,
          [
            MCP_APP_REPLAY_FIXTURE,
            'full-access',
            'session',
            '--dev',
            '--session-id',
            sessionId,
            '--harness',
            'claude',
            '--port',
            '0',
            '--idle-minutes',
            String(UNREAD_IDLE_MINUTES),
          ],
          { CONSOLA_TEST_MCP_APP: appFile },
        );
        const ready = yield* host.next;
        const devPass = yield* host.next;
        // From here nothing reads the host's stdout: once the pipe is full, a write waits.
        host.stopReading();

        // A client holds the host up while the turn runs, then goes.
        yield* Effect.scoped(
          Effect.gen(function* () {
            const { client } = yield* connectHost(ready.port as number, devPass.pass as string);
            yield* client[ORCHESTRATION_V2_WS_METHODS.dispatchCommand](
              sendMessage({ sessionId, harness: 'claude', cwd: '' }, text, variant.modelSelection),
            );
            yield* untilProjection(client, sessionId, (projection) =>
              statuses(projection).includes('completed'),
            );
          }),
        );
        const leftAt = yield* Clock.currentTimeMillis;
        const exited = yield* host.exited.pipe(
          Effect.timeoutOrElse({
            duration: Duration.millis(UNREAD_IDLE_EXIT_MS + 15_000),
            orElse: () =>
              Effect.die(
                new Error(`the host never exited; stderr:\n${host.stderr().slice(-2000)}`),
              ),
          }),
        );
        // It ends by itself, exit 0, never through the forced exit.
        expect(exited).toEqual({ code: 0, signal: null });
        expect(host.stderr()).not.toContain('the session did not stop in time');
        // And within what the waits above add up to: a generous bound, not a measure of speed.
        const tookMs = (yield* Clock.currentTimeMillis) - leftAt;
        expect(tookMs).toBeLessThan(UNREAD_IDLE_EXIT_MS);
      }).pipe(Effect.scoped, Effect.runPromise),
    TEST_TIMEOUT_MS + UNREAD_IDLE_EXIT_MS,
  );

  it(
    'exits 0, not by the signal, on a SIGTERM that comes while it is still loading, before ready',
    () =>
      Effect.gen(function* () {
        const cwd = yield* tempFolder('consola-host-bin-acme-');
        const host = yield* startHost(BIN, [
          'session',
          '--dev',
          '--harness',
          'claude',
          '--cwd',
          cwd,
          '--port',
          '0',
        ]);
        // Node runs the entry within this, and loading the program it imports takes seconds.
        yield* Effect.sleep(Duration.millis(EARLY_SIGNAL_MS));
        host.signal('SIGTERM');
        expect(yield* host.exited).toEqual({ code: 0, signal: null });
        // Stopped before it was ready: nothing on stdout, and no failure on stderr.
        expect(host.printed).toEqual([]);
        expect(host.stderr()).not.toMatch(/did not stop in time|Error/);
      }).pipe(Effect.scoped, Effect.runPromise),
    TEST_TIMEOUT_MS,
  );

  it(
    'as the runner starts it: ready and dev-pass, a socket that takes the pass, and SIGTERM ends it with no process left',
    () =>
      Effect.gen(function* () {
        const stateDir = yield* offlineState;
        const cwd = yield* tempFolder('consola-host-bin-acme-');
        const longLived = yield* tempFolder('consola-host-bin-cli-');
        const pids = join(longLived, 'pids.tsv');
        writeLongLivedClaude(longLived, pids);
        const host = yield* startHost(
          BIN,
          [
            'session',
            '--dev',
            '--harness',
            'claude',
            '--cwd',
            cwd,
            '--port',
            '0',
            '--state-dir',
            stateDir,
          ],
          { PATH: pathWithFirst(longLived) },
        );

        const ready = yield* host.next;
        const readyAt = Math.floor((yield* Clock.currentTimeMillis) / 1000);
        expect(ready).toEqual({ type: 'ready', port: expect.any(Number) });
        // One human line on stderr, naming the folder, before anything started.
        const warnings = host
          .stderr()
          .split('\n')
          .filter((line) => line.startsWith('consola-host: warning:'));
        expect(warnings).toEqual([folderWarning(cwd)]);
        expect(folderWarning(cwd)).toMatch(/project settings and hooks with no trust prompt/);
        expect(folderWarning(cwd)).toContain('refs/t3/orchestration-v2/checkpoints');
        const devPass = yield* host.next;
        expect(devPass).toMatchObject({ type: 'dev-pass', expiresInSeconds: 43_200 });
        const pass = devPass.pass as string;
        // Without `--session-id`, `--dev` serves `DEV_SESSION_ID`, and the pass names it.
        const claims = decodeJwt(pass);
        expect(claims).toMatchObject({ sid: DEV_SESSION_ID, sub: 'dev', ws: 'local' });
        // Signed as the host is about to listen, not before the CLI's slow start: it lasts the
        // twelve hours `expiresInSeconds` says from about the moment it is printed.
        expect(claims.iat).toBeGreaterThanOrEqual(readyAt - 3);
        expect(claims.iat).toBeLessThanOrEqual(readyAt);

        // t3's own client is let in and gets its first config snapshot.
        const connected = yield* connectHost(ready.port as number, pass);
        expect(connected.initialConfig.environment.environmentId).toBe(DEV_SESSION_ID);

        yield* waitFor(() => readPids(pids).length > 0, 'the long-lived claude to start');
        const cliPids = readPids(pids).map((record) => record.pid);
        for (const record of readPids(pids)) expect(record.home).toBe(machine.home());
        const children = descendantsOf(host.pid);
        expect(children).toEqual(expect.arrayContaining(cliPids));

        host.signal('SIGTERM');
        expect(yield* host.exited).toEqual({ code: 0, signal: null });
        // Nothing the host started outlives it.
        yield* waitFor(
          () => [...children, ...cliPids].every((pid) => !isAlive(pid)),
          'every process the host started to end',
          Duration.seconds(10),
        );
        expect(typesOf(host.printed)).toEqual(['ready', 'dev-pass']);
        expectOnlyHostLines(host.printed);
        expect(printedRecord(host.printed).done?.copy).toBe('whole');
      }).pipe(Effect.scoped, Effect.runPromise),
    TEST_TIMEOUT_MS,
  );

  it(
    "with the cell's key: no dev-pass, its pass is let in, and the host exits idle once no client has stayed",
    () =>
      Effect.gen(function* () {
        const stateDir = yield* offlineState;
        const cwd = yield* tempFolder('consola-host-bin-acme-');
        const keys = yield* tempFolder('consola-host-bin-key-');
        const { publicKey, privateKey } = generateKeyPairSync('ed25519');
        const keyFile = join(keys, 'cell.pem');
        writeFileSync(keyFile, publicKey.export({ type: 'spki', format: 'pem' }).toString());
        const sessionId = 'session-sprocket-idle';
        const idleMinutes = 0.1; // six seconds
        const host = yield* startHost(BIN, [
          'session',
          '--session-id',
          sessionId,
          '--harness',
          'claude',
          '--cwd',
          cwd,
          '--port',
          '0',
          '--pass-public-key',
          keyFile,
          '--idle-minutes',
          String(idleMinutes),
          '--state-dir',
          stateDir,
        ]);

        const ready = yield* host.next;
        expect(ready).toEqual({ type: 'ready', port: expect.any(Number) });
        const pass = yield* signPass(privateKey, sessionId);

        // A connected client holds the host past its idle time.
        yield* Effect.scoped(
          Effect.gen(function* () {
            yield* connectHost(ready.port as number, pass);
            yield* Effect.sleep(Duration.millis(idleMinutes * 60_000 + 3000));
            expect(typesOf(host.printed)).toEqual(['ready']);
          }),
        );

        // Once it has gone, the idle time runs from then: the host says so and ends.
        const leftAt = yield* Clock.currentTimeMillis;
        expect(yield* host.next).toEqual({ type: 'exit', reason: 'idle' });
        const exitedAt = yield* Clock.currentTimeMillis;
        expect(exitedAt - leftAt).toBeGreaterThanOrEqual(idleMinutes * 60_000 - 1000);
        expect(yield* host.exited).toEqual({ code: 0, signal: null });
        expect(typesOf(host.printed)).toEqual(['ready', 'exit']);
        expectOnlyHostLines(host.printed);
        expect(recordDoneBeforeExit(host.printed)).toBe(true);
        expectWholeRecord(host.printed, sessionId);
      }).pipe(Effect.scoped, Effect.runPromise),
    TEST_TIMEOUT_MS,
  );

  it(
    'refuses to start on a port already taken: a message on stderr, exit 1, nothing on stdout',
    () =>
      Effect.gen(function* () {
        const stateDir = yield* offlineState;
        const cwd = yield* tempFolder('consola-host-bin-acme-');
        const port = yield* takenPort;
        const host = yield* startHost(BIN, [
          'session',
          '--dev',
          '--harness',
          'claude',
          '--cwd',
          cwd,
          '--port',
          String(port),
          '--state-dir',
          stateDir,
        ]);
        expect(yield* host.exited).toEqual({ code: 1, signal: null });
        expect(host.printed).toEqual([]);
        expect(host.stderr()).toContain(`consola-host: Cannot listen on 127.0.0.1:${port}`);
        expect(host.stderr()).toContain('EADDRINUSE');
      }).pipe(Effect.scoped, Effect.runPromise),
    TEST_TIMEOUT_MS,
  );

  it.each([
    [
      'a harness it does not know',
      ['--harness', 'cursor'],
      /consola-host: --harness must be one of claude, codex, opencode, pi, acp\./,
    ],
    [
      'a folder that does not exist',
      ['--dev', '--cwd', '/nonexistent/acme'],
      /--cwd \/nonexistent\/acme is not a folder/,
    ],
    [
      'no --pass-public-key without --dev',
      [],
      /consola-host: --pass-public-key is required without --dev\./,
    ],
    [
      '--dev on an address that is not loopback',
      ['--dev', '--bind', '0.0.0.0'],
      /consola-host: --dev listens only on loopback \(127\.0\.0\.1, ::1 or localhost\), not on 0\.0\.0\.0\./,
    ],
    [
      'a key that is not an Ed25519 public key',
      ['--pass-public-key', 'NOT_A_PEM'],
      /consola-host: The pass public key is not an Ed25519 public key in SPKI PEM form\./,
    ],
  ])(
    'refuses to start on %s: a message on stderr, exit 1, nothing on stdout',
    (_case, extra, message) =>
      Effect.gen(function* () {
        const cwd = yield* tempFolder('consola-host-bin-acme-');
        const notAPem = join(cwd, 'not-a-key.pem');
        writeFileSync(notAPem, 'not a pem');
        const args = extra.map((arg) => (arg === 'NOT_A_PEM' ? notAPem : arg));
        const host = yield* startHost(BIN, [
          'session',
          '--session-id',
          'session-sprocket-refused',
          ...(args.includes('--harness') ? [] : ['--harness', 'claude']),
          ...(args.includes('--cwd') ? [] : ['--cwd', cwd]),
          ...args,
        ]);
        expect(yield* host.exited).toEqual({ code: 1, signal: null });
        expect(host.printed).toEqual([]);
        expect(host.stderr()).toMatch(message);
        expect(host.stderr()).not.toContain('not a pem');
      }).pipe(Effect.scoped, Effect.runPromise),
    TEST_TIMEOUT_MS,
  );
});

/** A socket path in a short folder of the test's own: a Unix socket's path holds 103 bytes. */
const followSocket = tempFolder('cf-').pipe(Effect.map((dir) => join(dir, 's', 'host.sock')));

/**
 * Connects to the follow socket at `socketPath`, writes a line that is no follow request, and
 * returns once the host has closed the socket (it logs a warning on stderr for each).
 */
const refusedFollower = (socketPath: string) =>
  Effect.callback<void>((resume) => {
    const socket = connect({ path: socketPath });
    const done = () => resume(Effect.void);
    socket.once('error', done);
    socket.once('close', done);
    socket.once('connect', () => socket.write('not a follow request\n'));
    return Effect.sync(() => socket.destroy());
  });

/** The point before any batch: a runner that copied nothing yet. */
const FROM_THE_START = { held: 0, bytes: 0, events: 0, appDocuments: 0 };

/** Whether a printed line is the record's `record-done`. */
const isRecordDone = (printed: string): boolean => printed.startsWith('{"type":"record-done"');

/** The record's `record-event` lines among `printed`. */
const recordEventsOf = (printed: readonly string[]) =>
  printed.filter((each) => each.startsWith('{"type":"record-event"'));

describe('consola-host follow', () => {
  it(
    'a follower takes the session over from a point: where it stands, then the record from the point and every line after; stdout gets no more',
    () =>
      Effect.gen(function* () {
        const { variant, messages } = yield* loadReplay('multi_turn');
        const [first = '', second = ''] = messages;
        const sessionId = 'session-sprocket-followed';
        const socketPath = yield* followSocket;
        const host = yield* startHost(
          REPLAY_ENTRY,
          [
            'multi_turn',
            'full-access',
            'session',
            '--dev',
            '--session-id',
            sessionId,
            '--harness',
            'claude',
            '--port',
            '0',
            '--follow-socket',
            socketPath,
          ],
          { CONSOLA_TEST_REPLAY_PACE_MS: '50' },
        );
        const ready = yield* host.next;
        const devPass = yield* host.next;
        const { client } = yield* connectHost(ready.port as number, devPass.pass as string);
        const spec = { sessionId, harness: 'claude', cwd: '' } as const;
        yield* client[ORCHESTRATION_V2_WS_METHODS.dispatchCommand](
          sendMessage(spec, first, variant.modelSelection),
        );
        // The first turn, read on stdout as the first runner read it, until it settles.
        const seen: Line[] = [];
        const settled = () =>
          seen.some((each) => each.type === 'title' && each.title === REPLAY_TITLE) &&
          seen.filter((each) => each.type === 'status').at(-1)?.status === 'idle';
        while (!settled()) seen.push(yield* host.next);

        // Where the cell's copy stands: the record lines the first runner read so far.
        const at = printPoints(host.printed).at(-1);
        if (at === undefined) return yield* Effect.die(new Error('stdout carried no record'));
        expect(at.point.events).toBeGreaterThan(0);
        const follower = yield* startHost(BIN, ['follow', '--socket', socketPath], {
          [FOLLOW_FROM_VARIABLE]: JSON.stringify(at.point),
        });
        // Where the session stands first, the same port, then the record from the point.
        expect(yield* follower.next).toEqual({ type: 'ready', port: ready.port });
        expect(yield* follower.next).toEqual({ type: 'status', status: 'idle' });
        expect(yield* follower.next).toEqual({ type: 'title', title: REPLAY_TITLE });
        expect(follower.printed.slice(0, 3).map((each) => parseLine(each).type)).toEqual([
          'ready',
          'status',
          'title',
        ]);
        // It catches up with what the thread stored: what stdout carried past the point, at
        // least, and from the point alone (the cell holds the head and the events before it).
        const pastThePoint = recordEventsOf(host.printed).length - at.point.events;
        yield* waitFor(
          () => recordEventsOf(follower.printed).length >= pastThePoint,
          'the follower to catch up',
        );
        expect(printedRecord(follower.printed).head).toBeNull();
        // Every line before the record's first is a state line, as told, and the record's lines,
        // when any came yet (the thread may have stored nothing past the point), come after them.
        const firstRecordLine = follower.printed.findIndex(isRecordText);
        const toldFirst =
          firstRecordLine === -1 ? follower.printed : follower.printed.slice(0, firstRecordLine);
        expect(typesOf(toldFirst)).toEqual(['ready', 'status', 'title']);
        expect(follower.printed.slice(toldFirst.length).every(isRecordText)).toBe(true);
        const stdoutLines = host.printed.length;

        // A second message's events reach the follower, and nothing reaches stdout.
        yield* client[ORCHESTRATION_V2_WS_METHODS.dispatchCommand](
          sendMessage(spec, second, variant.modelSelection, 2),
        );
        const heard: Line[] = [];
        while (heard.filter((each) => each.type === 'status').at(-1)?.status !== 'idle') {
          heard.push(yield* follower.next);
        }
        expect(heard.filter((each) => each.type === 'status')[0]).toEqual({
          type: 'status',
          status: 'working',
        });
        yield* waitFor(
          () =>
            recordEventsOf(follower.printed).some(
              (each) =>
                each.includes('"type":"assistant_message"') &&
                each.includes('second fixture turn complete'),
            ),
          'the second answer in the record',
        );

        // SIGTERM: the follower gets the record's end, and both exit 0.
        host.signal('SIGTERM');
        expect(yield* host.exited).toEqual({ code: 0, signal: null });
        expect(yield* follower.exited).toEqual({ code: 0, signal: null });
        expect(follower.printed.at(-1)?.startsWith('{"type":"record-done"')).toBe(true);
        expect(follower.stderr()).not.toMatch(/consola-host:/);
        expectOnlyHostLines(follower.printed);
        expect(typesOf(follower.printed).slice(0, 3)).toEqual(['ready', 'status', 'title']);
        // stdout got nothing after the takeover: no line, so no record-done either.
        expect(host.printed.length).toBe(stdoutLines);
        expect(host.printed.some(isRecordDone)).toBe(false);
        expectOnlyHostLines(host.printed);

        // stdout's record through the point joined to the follower's seals whole: both turns.
        const followed = printedRecord(follower.printed);
        expect(followed.done).toEqual({
          copy: 'whole',
          events: at.point.events + followed.events.length,
          appDocuments: 0,
        });
        const sealed = sealedPrintedRecordTwice(host.printed, at.lines, follower.printed);
        expect(sealed.cutOff).toBeNull();
        expect(sealed.projection?.runs.map((run) => run.status)).toEqual([
          'completed',
          'completed',
        ]);
        expect(sealed.projection?.thread.title).toBe(REPLAY_TITLE);
      }).pipe(Effect.scoped, Effect.runPromise),
    TEST_TIMEOUT_MS,
  );

  it(
    'a follower from the start gets the whole record, and hears the idle exit: record-done, then exit',
    () =>
      Effect.gen(function* () {
        const sessionId = 'session-sprocket-followed-idle';
        const socketPath = yield* followSocket;
        const host = yield* startHost(
          REPLAY_ENTRY,
          [
            'simple',
            'full-access',
            'session',
            '--dev',
            '--session-id',
            sessionId,
            '--harness',
            'claude',
            '--port',
            '0',
            '--follow-socket',
            socketPath,
            // Three seconds with no client and no turn.
            '--idle-minutes',
            '0.05',
          ],
          // No message is sent: the replay ends with its recording unplayed.
          { CONSOLA_TEST_REPLAY_CUT_SHORT: '1' },
        );
        const ready = yield* host.next;
        const devPass = yield* host.next;
        // A connected client holds the host up while the follower starts.
        const follower = yield* Effect.scoped(
          Effect.gen(function* () {
            yield* connectHost(ready.port as number, devPass.pass as string);
            const started = yield* startHost(BIN, ['follow', '--socket', socketPath], {
              [FOLLOW_FROM_VARIABLE]: JSON.stringify(FROM_THE_START),
            });
            expect(yield* started.next).toEqual({ type: 'ready', port: ready.port });
            expect(yield* started.next).toEqual({ type: 'status', status: 'idle' });
            expect(yield* started.next).toMatchObject({ type: 'title' });
            return started;
          }),
        );
        // Once the client has gone, the host exits idle, and says so to the follower.
        expect(yield* follower.next).toEqual({ type: 'exit', reason: 'idle' });
        expect(yield* host.exited).toEqual({ code: 0, signal: null });
        expect(yield* follower.exited).toEqual({ code: 0, signal: null });
        expectOnlyHostLines(follower.printed);
        expect(typesOf(follower.printed)).toEqual(['ready', 'status', 'title', 'exit']);
        expect(recordDoneBeforeExit(follower.printed)).toBe(true);
        expectWholeRecord(follower.printed, sessionId);
        // stdout said ready and the pass, and nothing after the follower came.
        expect(typesOf(host.printed)).toEqual(['ready', 'dev-pass']);
        expect(host.printed.some(isRecordDone)).toBe(false);
      }).pipe(Effect.scoped, Effect.runPromise),
    TEST_TIMEOUT_MS,
  );

  it(
    'with no session host listening it exits 1, saying so on stderr, with nothing on stdout',
    () =>
      Effect.gen(function* () {
        const socketPath = yield* followSocket;
        const follower = yield* startHost(BIN, ['follow', '--socket', socketPath], {
          [FOLLOW_FROM_VARIABLE]: JSON.stringify(FROM_THE_START),
        });
        expect(yield* follower.exited).toEqual({ code: 1, signal: null });
        expect(follower.printed).toEqual([]);
        expect(follower.stderr()).toContain(
          `consola-host: no session host is listening at ${socketPath}.`,
        );
      }).pipe(Effect.scoped, Effect.runPromise),
    TEST_TIMEOUT_MS,
  );

  it(
    'refuses a point it cannot read before it connects: exit 1, the variable named, its value never shown',
    () =>
      Effect.gen(function* () {
        const folder = yield* tempFolder('cf-');
        const socketPath = join(folder, 'host.sock');
        // Something listens there, and counts who connects.
        let connections = 0;
        yield* Effect.acquireRelease(
          Effect.callback<Server>((resume) => {
            const server = createServer((socket) => {
              connections += 1;
              socket.destroy();
            }).listen(socketPath, () => resume(Effect.succeed(server)));
          }),
          (server) => Effect.sync(() => server.close()),
        );
        const follower = yield* startHost(BIN, ['follow', '--socket', socketPath], {
          [FOLLOW_FROM_VARIABLE]:
            '{"held":"sprocket-marker","bytes":0,"events":0,"appDocuments":0}',
        });
        expect(yield* follower.exited).toEqual({ code: 1, signal: null });
        expect(follower.printed).toEqual([]);
        expect(follower.stderr()).toContain(`consola-host: ${FOLLOW_FROM_VARIABLE} is not`);
        expect(follower.stderr()).not.toContain('sprocket-marker');
        expect(connections).toBe(0);
      }).pipe(Effect.scoped, Effect.runPromise),
    TEST_TIMEOUT_MS,
  );
});

describe('temporaryStateDir', () => {
  it('is a folder of its own while the session runs, and is gone once it stops', () =>
    Effect.gen(function* () {
      const stateDir = yield* Effect.scoped(
        Effect.gen(function* () {
          const made = yield* temporaryStateDir;
          expect(statSync(made).isDirectory()).toBe(true);
          writeFileSync(join(made, 'left-behind.json'), '{}');
          return made;
        }),
      );
      expect(existsSync(stateDir)).toBe(false);
    }).pipe(Effect.runPromise));
});

describe('readAgentRunFile', () => {
  const TOKEN = `SprocketRelay${'k'.repeat(51)}`;
  const OTHER = `SprocketOther${'j'.repeat(51)}`;
  const run = {
    agent: 'orchestrator',
    prompt: 'Answer the Slack request from Sprocket.',
    agents: [{ name: 'reviewer', description: 'Reviews', instructions: 'Review it.' }],
    files: [],
  };
  const relay = {
    url: 'https://relay.sprocket.dev',
    agents: [
      { agent: 'orchestrator', servers: ['tracker'] },
      { agent: 'reviewer', servers: ['tracker', 'docs'] },
    ],
  };
  const TOKENS = { orchestrator: TOKEN, reviewer: OTHER };
  /** A run file and a tokens file in a folder of the test's own, as the runner writes them. */
  const written = (value: unknown, tokens: unknown = TOKENS) => {
    const dir = mkdtempSync(join(tmpdir(), 'consola-agent-run-'));
    const file = join(dir, 'agent-run.json');
    writeFileSync(file, `${JSON.stringify(value)}\n`);
    const tokensFile = join(dir, 'agent-run-relay-tokens');
    if (tokens !== null) {
      writeFileSync(tokensFile, typeof tokens === 'string' ? tokens : JSON.stringify(tokens));
    }
    return { file, tokensFile };
  };
  const read = (
    file: string,
    tokensFile: string | undefined,
    harness: 'claude' | 'codex' = 'claude',
  ) => Effect.runSync(Effect.result(readAgentRunFile(file, tokensFile, harness)));
  const problemOf = (result: ReturnType<typeof read>) => {
    if (result._tag !== 'Failure') throw new Error('it was read');
    expect(result.failure).toBeInstanceOf(StartFailed);
    for (const token of [TOKEN, OTHER]) expect(result.failure.message).not.toContain(token);
    return result.failure.message;
  };

  it('gives each agent its own token back, and deletes their file once read', () => {
    const { file, tokensFile } = written({ ...run, relay });
    expect(read(file, tokensFile)).toMatchObject({
      _tag: 'Success',
      success: {
        relay: {
          agents: [
            { agent: 'orchestrator', token: TOKEN, servers: ['tracker'] },
            { agent: 'reviewer', token: OTHER, servers: ['tracker', 'docs'] },
          ],
        },
      },
    });
    expect(existsSync(tokensFile)).toBe(false);
  });

  it('reads a run that names no server with no tokens file, as before', () => {
    const { file } = written(run, null);
    expect(read(file, undefined)).toMatchObject({ _tag: 'Success', success: run });
  });

  it('refuses a run that names servers when no tokens file is given', () => {
    const { file } = written({ ...run, relay }, null);
    expect(problemOf(read(file, undefined))).toMatch(/no --agent-run-relay-tokens file/);
  });

  it.each([
    ['its relay', { ...relay, token: TOKEN }],
    [
      "an agent's entry",
      { ...relay, agents: [{ ...relay.agents[0], token: TOKEN }, relay.agents[1]] },
    ],
  ])('refuses a run file that holds a token in %s: only the tokens file may', (_where, held) => {
    const { file, tokensFile } = written({ ...run, relay: held });
    expect(problemOf(read(file, tokensFile))).toMatch(/holds a token/);
    expect(existsSync(tokensFile)).toBe(false);
  });

  it('refuses tokens for a run that names no server, and deletes them all the same', () => {
    const { file, tokensFile } = written(run);
    expect(problemOf(read(file, tokensFile))).toMatch(/names no MCP server/);
    expect(existsSync(tokensFile)).toBe(false);
  });

  it.each([
    ['an agent with no token', { orchestrator: TOKEN }, /has no token/],
    ['a token for no agent of the relay', { ...TOKENS, tests: TOKEN }, /names an agent/],
    ['a token the protocol does not read as one', { ...TOKENS, reviewer: `${OTHER}x` }, /not an/],
    ['one token for two agents', { orchestrator: TOKEN, reviewer: TOKEN }, /gives a token twice/],
    ['a token that is no text', { ...TOKENS, reviewer: [OTHER] }, /not an agent run/],
    ['a bare token', TOKEN, /is not an agent's token/],
    ['a list of tokens', [TOKEN, OTHER], /is not an agent's token/],
  ])('refuses %s, never quoting one, and deletes their file', (_what, tokens, problem) => {
    const { file, tokensFile } = written({ ...run, relay }, tokens);
    expect(problemOf(read(file, tokensFile))).toMatch(problem);
    expect(existsSync(tokensFile)).toBe(false);
  });

  it('refuses servers on a harness whose agents do not reach them in the cloud', () => {
    const { file, tokensFile } = written({ ...run, relay });
    expect(problemOf(read(file, tokensFile, 'codex'))).toMatch(/only Claude's agents/);
    expect(existsSync(tokensFile)).toBe(false);
  });

  it('fails to start when the tokens file is not there', () => {
    const { file, tokensFile } = written({ ...run, relay }, null);
    expect(problemOf(read(file, tokensFile))).toMatch(/Cannot read the relay tokens file/);
  });
});

describe('parseSessionArgs', () => {
  const parse = (argv: readonly string[]) => Effect.runSync(parseSessionArgs(argv));
  const refusal = (argv: readonly string[]) => Effect.runSync(Effect.flip(parseSessionArgs(argv)));
  const required = [
    'session',
    '--session-id',
    'session-sprocket-1',
    '--harness',
    'codex',
    '--cwd',
    '/srv/acme',
    '--pass-public-key',
    '/etc/consola/cell.pem',
  ];

  it('defaults to port 7420 on 127.0.0.1, ten idle minutes and a fresh state folder', () => {
    expect(parse(required)).toEqual({
      spec: { sessionId: 'session-sprocket-1', harness: 'codex', cwd: '/srv/acme' },
      port: 7420,
      bind: '127.0.0.1',
      access: { type: 'key', publicKeyFile: '/etc/consola/cell.pem' },
      idleMinutes: 10,
      stateDir: null,
    });
  });

  it('takes every flag', () => {
    expect(
      parse([
        ...required,
        '--port',
        '0',
        '--bind',
        '0.0.0.0',
        '--idle-minutes',
        '2.5',
        '--state-dir',
        '/var/lib/consola-host',
      ]),
    ).toMatchObject({
      port: 0,
      bind: '0.0.0.0',
      idleMinutes: 2.5,
      stateDir: '/var/lib/consola-host',
    });
  });

  it('--dev needs no key and no session id, and ignores a key given', () => {
    expect(parse(['session', '--dev', '--harness', 'claude', '--cwd', '/srv/acme'])).toMatchObject({
      spec: { sessionId: DEV_SESSION_ID },
      access: { type: 'dev' },
    });
    expect(parse([...required, '--dev'])).toMatchObject({
      spec: { sessionId: 'session-sprocket-1' },
      access: { type: 'dev' },
    });
  });

  it.each(['127.0.0.1', '127.1.2.3', '::1', 'localhost'])('--dev may bind loopback %s', (bind) => {
    expect(parse([...required, '--dev', '--bind', bind])).toMatchObject({ bind });
  });

  it('resolves --cwd against the working folder', () => {
    expect(parse(['session', '--dev', '--harness', 'pi', '--cwd', 'acme']).spec.cwd).toBe(
      join(process.cwd(), 'acme'),
    );
  });

  it.each([
    ['no command', required.slice(1), /session/],
    ['another command', ['serve', ...required.slice(1)], /serve/],
    ['an extra argument', [...required, 'sprocket'], /sprocket/],
    ['an unknown flag', [...required, '--verbose'], /--verbose/],
    ['an unknown harness', [...required, '--harness', 'cursor'], /--harness/],
    ['no harness', required.filter((_, i) => i !== 3 && i !== 4), /--harness/],
    ['no folder', required.filter((_, i) => i !== 5 && i !== 6), /--cwd/],
    ['no session id', required.filter((_, i) => i !== 1 && i !== 2), /--session-id/],
    ['no key', required.slice(0, 7), /--pass-public-key/],
    ['a port out of range', [...required, '--port', '65536'], /--port/],
    ['a port that is not a number', [...required, '--port', 'acme'], /--port/],
    ['a negative port', [...required, '--port=-1'], /--port/],
    ['no idle minutes', [...required, '--idle-minutes', '0'], /--idle-minutes/],
    ['idle minutes that are not a number', [...required, '--idle-minutes', 'x'], /--idle-minutes/],
    ['an empty bind address', [...required, '--bind', ''], /--bind/],
    ['--dev on every address', [...required, '--dev', '--bind', '0.0.0.0'], /--dev listens only/],
    ['--dev on every IPv6 address', [...required, '--dev', '--bind', '::'], /--dev listens only/],
    [
      '--dev on a LAN address',
      [...required, '--dev', '--bind', '192.168.1.20'],
      /--dev listens only/,
    ],
    ['--dev on a name', [...required, '--dev', '--bind', 'acme.example'], /--dev listens only/],
    [
      'a relay token file with no agent run',
      [...required, '--agent-run-relay-tokens', '/workspace/.consola/agent-run-relay-tokens'],
      /--agent-run-relay-tokens needs --agent-run/,
    ],
    [
      'an empty relay token file',
      [...required, '--agent-run', '/run.json', '--agent-run-relay-tokens', ''],
      /--agent-run-relay-tokens must name a file/,
    ],
  ])('refuses %s', (_case, argv, message) => {
    const error = refusal(argv);
    expect(error).toBeInstanceOf(UsageError);
    expect(error.message).toMatch(message);
  });
});

describe('parseSessionArgs --follow-socket', () => {
  const required = [
    'session',
    '--session-id',
    'session-sprocket-1',
    '--harness',
    'claude',
    '--cwd',
    '/srv/acme',
    '--pass-public-key',
    '/etc/consola/cell.pem',
  ];

  it('takes the socket a follower reaches the session at, resolved', () => {
    expect(
      Effect.runSync(parseSessionArgs([...required, '--follow-socket', 'consola/host.sock'])),
    ).toMatchObject({ followSocket: join(process.cwd(), 'consola', 'host.sock') });
    expect(Effect.runSync(parseSessionArgs(required))).not.toHaveProperty('followSocket');
  });

  it('refuses an empty one', () => {
    const error = Effect.runSync(
      Effect.flip(parseSessionArgs([...required, '--follow-socket', ''])),
    );
    expect(error).toBeInstanceOf(UsageError);
    expect(error.message).toMatch(/--follow-socket/);
  });
});

describe('parseFollowArgs', () => {
  const point = { held: 2, bytes: 4096, events: 7, appDocuments: 1 };
  const env = { [FOLLOW_FROM_VARIABLE]: JSON.stringify(point) };
  const parse = (argv: readonly string[], given: NodeJS.ProcessEnv = env) =>
    Effect.runSync(parseFollowArgs(argv, given));
  const refusal = (argv: readonly string[], given: NodeJS.ProcessEnv = env) =>
    Effect.runSync(Effect.flip(parseFollowArgs(argv, given)));

  it('reads the socket and the point the record is printed again from', () => {
    expect(parse(['follow', '--socket', '/workspace/.consola/host.sock'])).toEqual({
      socketPath: '/workspace/.consola/host.sock',
      from: point,
    });
    expect(parse(['follow', '--socket', 'host.sock']).socketPath).toBe(
      join(process.cwd(), 'host.sock'),
    );
  });

  it.each([
    ['no socket', ['follow'], env, /--socket/],
    ['an empty socket', ['follow', '--socket', ''], env, /--socket/],
    ['an extra argument', ['follow', '--socket', '/s', 'sprocket'], env, /sprocket/],
    ['a flag of the session command', ['follow', '--socket', '/s', '--dev'], env, /--dev/],
    ['no point', ['follow', '--socket', '/s'], {}, /CONSOLA_FOLLOW_FROM is required/],
    [
      'a point that is not JSON',
      ['follow', '--socket', '/s'],
      { [FOLLOW_FROM_VARIABLE]: 'sprocket-marker' },
      /CONSOLA_FOLLOW_FROM is not JSON/,
    ],
    [
      'a point the protocol refuses',
      ['follow', '--socket', '/s'],
      { [FOLLOW_FROM_VARIABLE]: '{"held":0,"bytes":0,"events":3,"appDocuments":0}' },
      /CONSOLA_FOLLOW_FROM is not/,
    ],
    [
      'a point with a field of its own',
      ['follow', '--socket', '/s'],
      {
        [FOLLOW_FROM_VARIABLE]:
          '{"held":0,"bytes":0,"events":0,"appDocuments":0,"sprocket-marker":1}',
      },
      /CONSOLA_FOLLOW_FROM is not/,
    ],
  ])('refuses %s, never showing the value', (_case, argv, given, message) => {
    const error = refusal(argv, given);
    expect(error).toBeInstanceOf(UsageError);
    expect(error.message).toMatch(message);
    expect(error.message).not.toContain('sprocket-marker');
  });
});
