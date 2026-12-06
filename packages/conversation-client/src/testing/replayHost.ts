// @effect-diagnostics nodeBuiltinImport:off - It starts a host process on a machine of its own.
/**
 * A session's host for the tests: `@consola/host`'s own test entry (`src/testing/replaySession.ts`),
 * `consola-host session --dev` replaying t3's recorded Claude `simple` fixture instead of running
 * a CLI, as the host's `bin.test.ts` starts it. It listens
 * on loopback and prints its port and its own pass (`dev-pass`), which the client signs in with.
 *
 * The host runs on a machine of its own (`@consola/host`'s `AGENTS.md`, "Tests"): a temporary
 * home, no CLI or API-key variable, and a `PATH` of fake `claude`, `codex`, `opencode` and `pi`
 * before `/usr/bin:/bin`. A fake records its call and exits 1; `stop` fails unless every call saw
 * this machine's home and no config folder, so no CLI of the developer's can run.
 */
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import {
  cliVariablesIn,
  homeVariables,
  pathWith,
  readCalls,
  writeFakeClis,
} from '@consola/host/src/testing/machine.ts';
import * as Effect from 'effect/Effect';

const HOST_SRC = join(
  dirname(createRequire(import.meta.url).resolve('@consola/host/package.json')),
  'src',
);
const REPLAY_ENTRY = join(HOST_SRC, 'testing', 'replaySession.ts');
const START_TIMEOUT_MS = 60_000;

/** What the `simple` fixture's Claude answers (`claude_transcript.ndjson`). */
export const ASSISTANT_TEXT = 'fixture simple ok';

export interface ReplayHost {
  readonly sessionId: string;
  readonly port: number;
  /**
   * The host's own pass, good for twelve hours (`--dev`); empty for a host that takes the passes
   * a cell signs (`passPublicKeyFile`), which prints none.
   */
  readonly pass: string;
  readonly httpBaseUrl: string;
  /** Ends the session now (SIGTERM) and waits for the host to exit. */
  readonly stop: Effect.Effect<void>;
  /**
   * The session's record as the host kept it when it stopped (`keepRecord`): its JSON text, or
   * null when there is none (the host was not asked to keep it, or has not stopped).
   */
  readonly keptRecord: Effect.Effect<string | null>;
}

/**
 * Starts a replay host for `sessionId` in the caller's scope, which stops it (SIGTERM) and checks
 * the machine's CLI calls as it closes. With `passPublicKeyFile` (an Ed25519 public key, SPKI PEM)
 * it is no `--dev` host: it takes the passes that key's private half signs, as a cloud session's
 * host takes the cell's, and prints no pass of its own. With `paceMs`, each of the fixture's
 * recorded frames waits that long before it is emitted (`CONSOLA_TEST_REPLAY_PACE_MS`), so a turn
 * streams for a while. With `keepRecord`, the host keeps its thread as an ended session's whole
 * record as it stops (`CONSOLA_TEST_RECORD_FILE`, `replaySession.ts`), which `keptRecord` reads. With
 * `fixture`, it replays that recording of t3's in place of `simple`.
 */
export const startReplayHost = Effect.fn('startReplayHost')(function* (
  sessionId: string,
  options: {
    readonly passPublicKeyFile?: string;
    readonly paceMs?: number;
    readonly keepRecord?: boolean;
    readonly fixture?: string;
  } = {},
) {
  const keyed = options.passPublicKeyFile !== undefined;
  const root = mkdtempSync(join(tmpdir(), 'consola-conversation-client-host-'));
  const home = join(root, 'home');
  const bin = join(root, 'bin');
  const record = join(root, 'cli-calls.tsv');
  const recordFile = join(root, 'conversation-record.json');
  for (const dir of [home, bin]) mkdirSync(dir, { recursive: true });
  writeFileSync(record, '');
  writeFakeClis(bin, record);
  const env: NodeJS.ProcessEnv = { ...process.env };
  for (const name of cliVariablesIn(env)) delete env[name];
  Object.assign(env, homeVariables(home), { PATH: pathWith(bin) });
  if (options.paceMs !== undefined) env.CONSOLA_TEST_REPLAY_PACE_MS = String(options.paceMs);
  if (options.keepRecord === true) env.CONSOLA_TEST_RECORD_FILE = recordFile;

  const child = spawn(
    process.execPath,
    [
      REPLAY_ENTRY,
      options.fixture ?? 'simple',
      'full-access',
      'session',
      ...(options.passPublicKeyFile === undefined
        ? ['--dev']
        : ['--pass-public-key', options.passPublicKeyFile]),
      '--session-id',
      sessionId,
      '--harness',
      'claude',
      '--port',
      '0',
    ],
    { env, stdio: ['ignore', 'pipe', 'pipe'] },
  );
  const exited = new Promise<void>((resolve) => child.once('exit', () => resolve()));
  let stderr = '';
  child.stderr.setEncoding('utf8');
  child.stderr.on('data', (chunk: string) => {
    stderr += chunk;
  });
  yield* Effect.addFinalizer(() =>
    Effect.promise(async () => {
      if (child.exitCode === null && child.signalCode === null) child.kill('SIGTERM');
      await exited;
      const calls = readCalls(record);
      rmSync(root, { recursive: true, force: true });
      for (const call of calls) {
        if (call.home !== home || call.claudeConfigDir !== '' || call.codexHome !== '') {
          throw new Error(`A CLI ran outside the test's machine, in ${call.home}.`);
        }
      }
    }),
  );

  const started = new Promise<{ port: number; pass: string }>((resolve, reject) => {
    let port: number | undefined;
    let buffered = '';
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk: string) => {
      buffered += chunk;
      for (let newline = buffered.indexOf('\n'); newline !== -1; newline = buffered.indexOf('\n')) {
        const line = buffered.slice(0, newline);
        buffered = buffered.slice(newline + 1);
        const printed = JSON.parse(line) as { type?: string; port?: number; pass?: string };
        if (printed.type === 'ready') port = printed.port;
        if (keyed && port !== undefined) resolve({ port, pass: '' });
        if (printed.type === 'dev-pass' && port !== undefined && printed.pass !== undefined) {
          resolve({ port, pass: printed.pass });
        }
      }
    });
    child.once('exit', (code) => reject(new Error(`The host exited (${code}).\n${stderr}`)));
  });
  const { port, pass } = yield* Effect.promise(() => started).pipe(
    Effect.timeoutOrElse({
      duration: START_TIMEOUT_MS,
      orElse: () =>
        Effect.die(new Error(`The host did not start in time.\n${stderr.slice(-4000)}`)),
    }),
  );
  const host: ReplayHost = {
    sessionId,
    port,
    pass,
    httpBaseUrl: `http://127.0.0.1:${port}`,
    stop: Effect.promise(async () => {
      if (child.exitCode === null && child.signalCode === null) child.kill('SIGTERM');
      await exited;
    }),
    keptRecord: Effect.sync(() =>
      existsSync(recordFile) ? readFileSync(recordFile, 'utf8') : null,
    ),
  };
  return host;
});
