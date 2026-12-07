// @effect-diagnostics nodeBuiltinImport:off - It starts the tests' host processes on a machine of its own.
// @effect-diagnostics globalTimers:off - A Vitest global setup, outside any Effect runtime.
/**
 * The browser tests' hosts (Vitest `globalSetup`, run in Node before any browser starts), each
 * `@consola/host`'s own test entry, `consola-host session --dev` replaying t3's recorded Claude
 * `simple` fixture (`src/testing/replaySession.ts`):
 *
 * - the timeline's, with its first message already sent (`sendFixtureMessage.ts`), so the
 *   fixture's answer is in the thread before a page follows it (`HOST_SESSION_KEY`);
 * - the composer's, whose thread has no message yet: the page's composer sends the fixture's
 *   message, whose text and model `sendFixtureMessage.ts --describe` prints
 *   (`COMPOSER_HOST_KEY`).
 *
 * With `--dev` a host prints a pass of its own, good for twelve hours, which the page signs in
 * with.
 *
 * Every process runs on a machine of its own, as the host's tests do (`@consola/host`'s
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

import { MCP_APP_REPLAY_FIXTURE } from '@consola/host/src/testing/mcpAppReplay.ts';
import { holdAppDocumentRegistry } from './appDocumentRegistry.ts';
import { holdAppMessageSender } from './appMessage.ts';
import { startAppDocumentServer } from './appDocuments.ts';
import type { AppDocumentServer } from './appDocuments.ts';
import { REPLAY_APP } from './replayApp.ts';
import { APP_HOST_KEY, COMPOSER_HOST_KEY, HOST_SESSION_KEY } from './hostSessionKey.ts';
import type { ProvidedAppHost, ProvidedComposerHost, ProvidedHost } from './hostSessionKey.ts';

const HOST_SRC = join(
  dirname(createRequire(import.meta.url).resolve('@consola/host/package.json')),
  'src',
);
const REPLAY_ENTRY = join(HOST_SRC, 'testing', 'replaySession.ts');
const SEND_ENTRY = fileURLToPath(new URL('./sendFixtureMessage.ts', import.meta.url));
const SESSION_ID = 'session-sprocket-conversation-ui';
const COMPOSER_SESSION_ID = 'session-sprocket-conversation-ui-composer';
const APP_SESSION_ID = 'session-sprocket-conversation-ui-app';
const START_TIMEOUT_MS = 60_000;

const hosts: ChildProcess[] = [];
let appDocuments: AppDocumentServer | undefined;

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

/** Starts a replay host for `sessionId`, and answers once it printed its port and its pass. */
async function startHost(
  env: NodeJS.ProcessEnv,
  sessionId: string,
  fixture = 'simple',
): Promise<ProvidedHost> {
  let stderr = '';
  const child = spawn(
    process.execPath,
    [
      REPLAY_ENTRY,
      fixture,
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
    { env, stdio: ['ignore', 'pipe', 'pipe'] },
  );
  hosts.push(child);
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
  return { httpBaseUrl: `http://127.0.0.1:${port}`, pass, sessionId };
}

/** Runs `sendFixtureMessage.ts` with `args`, and answers what it printed. */
async function runSender(env: NodeJS.ProcessEnv, args: readonly string[]): Promise<string> {
  let stdout = '';
  let stderr = '';
  const sender = spawn(process.execPath, [SEND_ENTRY, ...args], {
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  sender.stdout?.setEncoding('utf8');
  sender.stdout?.on('data', (chunk: string) => {
    stdout += chunk;
  });
  sender.stderr?.setEncoding('utf8');
  sender.stderr?.on('data', (chunk: string) => {
    stderr += chunk;
  });
  const done = new Promise<string>((resolve, reject) =>
    sender.once('exit', (code) =>
      code === 0
        ? resolve(stdout)
        : reject(new Error(`The fixture's sender failed (${code}).\n${stderr}`)),
    ),
  );
  return waitFor(done, "The fixture's sender", () => stderr);
}

/** The fixture's message as `--describe` printed it. */
function readDescription(printed: string): Pick<ProvidedComposerHost, 'text' | 'modelSelection'> {
  const parsed: unknown = JSON.parse(printed.trim());
  if (
    typeof parsed === 'object' &&
    parsed !== null &&
    'text' in parsed &&
    typeof parsed.text === 'string' &&
    'modelSelection' in parsed &&
    typeof parsed.modelSelection === 'object' &&
    parsed.modelSelection !== null &&
    'instanceId' in parsed.modelSelection &&
    typeof parsed.modelSelection.instanceId === 'string' &&
    'model' in parsed.modelSelection &&
    typeof parsed.modelSelection.model === 'string'
  ) {
    return {
      text: parsed.text,
      modelSelection: {
        instanceId: parsed.modelSelection.instanceId,
        model: parsed.modelSelection.model,
      },
    };
  }
  throw new Error(`The fixture's description is unreadable: ${printed}`);
}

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

  // A third host replays an MCP app (`@consola/host`'s `testing/mcpAppReplay.ts`): its stand-in
  // server, and a state folder of the test's, where the orchestration saves the app's document
  // and the document server reads it.
  const appState = join(root, 'app-state');
  mkdirSync(appState, { recursive: true });
  const appServerFile = join(root, 'mcp-app.json');
  writeFileSync(appServerFile, JSON.stringify(REPLAY_APP));
  const appEnv: NodeJS.ProcessEnv = {
    ...env,
    CONSOLA_TEST_MCP_APP: appServerFile,
    CONSOLA_TEST_STATE_DIR: appState,
  };
  const [timelineHost, composerHost, appHost, description, documents] = await Promise.all([
    startHost(env, SESSION_ID),
    startHost(env, COMPOSER_SESSION_ID),
    startHost(appEnv, APP_SESSION_ID, MCP_APP_REPLAY_FIXTURE),
    runSender(env, ['--describe']).then(readDescription),
    startAppDocumentServer(appState),
  ]);
  appDocuments = documents;
  // A browser test registers an app of its own with it through the config's command.
  holdAppDocumentRegistry(documents);
  // The fixture's first message, sent as t3's chat sends it, before any page follows the thread.
  const port = new URL(timelineHost.httpBaseUrl).port;
  await runSender(env, [port, timelineHost.pass, timelineHost.sessionId]);
  // The app host's message waits for its test (`appMessage.ts`), sent once: the replay plays it
  // only once.
  const appPort = new URL(appHost.httpBaseUrl).port;
  let appMessage: Promise<void> | undefined;
  holdAppMessageSender(() => {
    appMessage ??= runSender(env, [
      appPort,
      appHost.pass,
      appHost.sessionId,
      MCP_APP_REPLAY_FIXTURE,
    ]).then(() => undefined);
    return appMessage;
  });

  const provide = project.provide as (key: string, value: unknown) => void;
  provide(HOST_SESSION_KEY, timelineHost);
  provide(COMPOSER_HOST_KEY, { ...composerHost, ...description } satisfies ProvidedComposerHost);
  provide(APP_HOST_KEY, {
    ...appHost,
    appDocumentsOrigin: documents.origin,
  } satisfies ProvidedAppHost);

  return async () => {
    holdAppDocumentRegistry(undefined);
    holdAppMessageSender(undefined);
    await appDocuments?.close();
    await Promise.all(
      hosts.map(async (running) => {
        if (running.exitCode !== null || running.signalCode !== null) return;
        const exited = new Promise<void>((resolve) => running.once('exit', () => resolve()));
        running.kill('SIGTERM');
        await exited;
      }),
    );
    const calls = readCalls(record);
    cleanUp?.();
    for (const call of calls) {
      if (call.home !== home || call.claudeConfigDir !== '' || call.codexHome !== '') {
        throw new Error(`A CLI ran outside the test's machine, in ${call.home}.`);
      }
    }
  };
}
