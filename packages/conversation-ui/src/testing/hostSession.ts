// @effect-diagnostics nodeBuiltinImport:off - It starts the tests' host processes on a machine of its own.
// @effect-diagnostics globalTimers:off - A Vitest global setup, outside any Effect runtime.
/**
 * The browser tests' host (Vitest `globalSetup`, run in Node before any browser starts):
 * `@consola/host`'s own test entry, `consola-host session --dev` replaying t3's recorded Claude
 * `simple` fixture (`src/testing/replaySession.ts`), with its first message already sent
 * (`sendFixtureMessage.ts`), so the fixture's answer is in the thread before a page follows it.
 * With `--dev` the host prints a pass of its own, good for twelve hours, which the page signs in
 * with.
 *
 * Both processes run on a machine of their own, as the host's tests do (`@consola/host`'s
 * `AGENTS.md`, "Tests"): a temporary home, no CLI or API-key variable, and a `PATH` of fake
 * `claude`, `codex`, `opencode` and `pi`. A fake records its call and exits 1; teardown fails the
 * run unless every call saw this machine's home and no config folder, so no CLI of the
 * developer's can run.
 */
import { spawn } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  cliVariablesIn,
  homeVariables,
  pathWith,
  readCalls,
  writeFakeClis,
} from '@consola/host/src/testing/machine.ts';
import type { TestProject } from 'vite-plus/test/node';

import { HOST_SESSION_KEY } from './hostSessionKey.ts';
import type { ProvidedHost } from './hostSessionKey.ts';

const HOST_SRC = join(
  dirname(createRequire(import.meta.url).resolve('@consola/host/package.json')),
  'src',
);
const REPLAY_ENTRY = join(HOST_SRC, 'testing', 'replaySession.ts');
const SEND_ENTRY = fileURLToPath(new URL('./sendFixtureMessage.ts', import.meta.url));
const SESSION_ID = 'session-sprocket-conversation-ui';
const START_TIMEOUT_MS = 60_000;

let host: ChildProcess | undefined;

/** What the host prints on a line: its kind, and the port or pass it names. */
interface PrintedLine {
  readonly type: unknown;
  readonly port: unknown;
  readonly pass: unknown;
}

/** One line the host printed (all unknown, when it is not a JSON object). */
const readLine = (line: string): PrintedLine => {
  const parsed: unknown = JSON.parse(line);
  if (typeof parsed !== 'object' || parsed === null) {
    return { type: undefined, port: undefined, pass: undefined };
  }
  return {
    type: 'type' in parsed ? parsed.type : undefined,
    port: 'port' in parsed ? parsed.port : undefined,
    pass: 'pass' in parsed ? parsed.pass : undefined,
  };
};

let cleanUp: (() => void) | undefined;

const waitFor = <A>(promise: Promise<A>, what: string, output: () => string): Promise<A> =>
  new Promise<A>((resolve, reject) => {
    const timer = setTimeout(
      () => reject(new Error(`${what} did not finish in time.\n${output().slice(-4000)}`)),
      START_TIMEOUT_MS,
    );
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error: unknown) => {
        clearTimeout(timer);
        reject(error instanceof Error ? error : new Error(String(error)));
      },
    );
  });

export default async function setup(project: TestProject): Promise<() => Promise<void>> {
  const root = mkdtempSync(join(tmpdir(), 'consola-conversation-ui-host-'));
  const home = join(root, 'home');
  const bin = join(root, 'bin');
  const record = join(root, 'cli-calls.tsv');
  for (const dir of [home, bin]) mkdirSync(dir, { recursive: true });
  writeFileSync(record, '');
  writeFakeClis(bin, record);
  const env: NodeJS.ProcessEnv = { ...process.env };
  for (const name of cliVariablesIn(env)) delete env[name];
  Object.assign(env, homeVariables(home), { PATH: pathWith(bin) });
  cleanUp = () => rmSync(root, { recursive: true, force: true });

  let stderr = '';
  const child = spawn(
    process.execPath,
    [
      REPLAY_ENTRY,
      'simple',
      'full-access',
      'session',
      '--dev',
      '--session-id',
      SESSION_ID,
      '--harness',
      'claude',
      '--port',
      '0',
    ],
    { env, stdio: ['ignore', 'pipe', 'pipe'] },
  );
  host = child;
  child.stderr?.setEncoding('utf8');
  child.stderr?.on('data', (chunk: string) => {
    stderr += chunk;
  });
  const started = new Promise<{ port: number; pass: string }>((resolve, reject) => {
    let port: number | undefined;
    let buffered = '';
    child.stdout?.setEncoding('utf8');
    child.stdout?.on('data', (chunk: string) => {
      buffered += chunk;
      for (let newline = buffered.indexOf('\n'); newline !== -1; newline = buffered.indexOf('\n')) {
        const line = buffered.slice(0, newline);
        buffered = buffered.slice(newline + 1);
        const printed = readLine(line);
        if (printed.type === 'ready' && typeof printed.port === 'number') port = printed.port;
        if (printed.type === 'dev-pass' && port !== undefined && typeof printed.pass === 'string') {
          resolve({ port, pass: printed.pass });
        }
      }
    });
    child.once('exit', (code) => reject(new Error(`The host exited (${code}).\n${stderr}`)));
  });
  const { port, pass } = await waitFor(started, 'The host', () => stderr);

  // The fixture's first message, sent as t3's chat sends it, before any page follows the thread.
  let senderOutput = '';
  const sender = spawn(process.execPath, [SEND_ENTRY, String(port), pass, SESSION_ID], {
    env,
    stdio: ['ignore', 'ignore', 'pipe'],
  });
  sender.stderr?.setEncoding('utf8');
  sender.stderr?.on('data', (chunk: string) => {
    senderOutput += chunk;
  });
  const sent = new Promise<void>((resolve, reject) =>
    sender.once('exit', (code) =>
      code === 0
        ? resolve()
        : reject(new Error(`Sending the fixture's message failed (${code}).\n${senderOutput}`)),
    ),
  );
  await waitFor(sent, "Sending the fixture's message", () => senderOutput);

  const provided: ProvidedHost = {
    httpBaseUrl: `http://127.0.0.1:${port}`,
    pass,
    sessionId: SESSION_ID,
  };
  (project.provide as (key: string, value: ProvidedHost) => void)(HOST_SESSION_KEY, provided);

  return async () => {
    const running = host;
    if (running !== undefined && running.exitCode === null && running.signalCode === null) {
      const exited = new Promise<void>((resolve) => running.once('exit', () => resolve()));
      running.kill('SIGTERM');
      await exited;
    }
    const calls = readCalls(record);
    cleanUp?.();
    for (const call of calls) {
      if (call.home !== home || call.claudeConfigDir !== '' || call.codexHome !== '') {
        throw new Error(`A CLI ran outside the test's machine, in ${call.home}.`);
      }
    }
  };
}
