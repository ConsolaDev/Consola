/**
 * A spike, run by hand and never in CI: what E2B does with a command whose starter went away.
 * From the repository's root (it takes about three minutes and starts two sandboxes on
 * Consola's E2B account, from the public `base` template, each with a lifetime of 600 s):
 *
 *   node --env-file=packages/sandbox/.env packages/sandbox/scripts/spike-orphaned-command.ts
 *
 * (Name `killed` or `released` after it to play that scenario alone.)
 *
 * It plays two scenarios. In each, a child of this process (the starter, `--starter`) creates a
 * sandbox and starts three commands in it: an echo server on the Unix socket /tmp/spike.sock, an
 * HTTP server on 8080, which it exposes, and a writer that prints 64 KiB lines as fast as it can,
 * counting them in /tmp/count, listened to. Once it has read 1 MiB, the starter goes away: killed
 * (SIGKILL) in the first scenario; released in the second, where it calls the SDK's `disconnect`
 * on each command and exits on its own. This process then attaches by id at +5 s and +60 s, and
 * once more at the end, and asks: (a) does the orphaned command keep running? (b) does /tmp/count
 * stop moving with nobody reading? (c) can a new handle's command reach the socket the first
 * made? (d) does a new handle expose 8080 at the same address with the same credential? (e) does
 * `writeFile` make missing folders?
 *
 * No tsconfig holds this file, so CI's typecheck never checks it. Check it by hand after a change,
 * from packages/sandbox:
 *
 *   pnpm exec tsc --noEmit --strict --module preserve --moduleResolution bundler --target es2023 \
 *     --lib es2023,dom --types node --skipLibCheck scripts/spike-orphaned-command.ts
 *
 * `E2B_API_KEY` is checked and never printed. The port's header values go from the starter to
 * this process over Node's IPC channel and are only compared, in memory: what is printed is the
 * header names and "same" or "different". Every sandbox is stopped at the end, whatever failed;
 * one this process could not stop (it was itself killed) is stopped by its lifetime. For the
 * design it answers to, see "Cloud · Design: Shared runner pools",
 * https://linear.app/consola/document/cloud-design-shared-runner-pools-fb3d4614cc38.
 */
// No tsconfig holds this file (the package's compiles src/ alone, as CommonJS), so the type-aware
// lint reads it in a project of its own, which has Node's types only through this reference.
/// <reference types="node" />
import { fork } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import { setTimeout as sleep } from 'node:timers/promises';
import { isSandboxError, sandboxesFrom } from '@consola/sandbox';
import type { Sandbox, Sandboxes } from '@consola/sandbox';
import { E2BProvider } from '@consola/sandbox/e2b';
import { Sandbox as E2BSdkSandbox } from 'e2b';

const TEMPLATE = 'base';
const LIFETIME_SECONDS = 600;
const MIB = 1024 * 1024;
const HTTP_PORT = 8080;
const CHECK_AT_SECONDS = [5, 60];
const STARTER_TIMEOUT_MS = 240_000;
/**
 * How long a released starter may stay alive after releasing everything before this process
 * kills it, and says so: a released starter is meant to end on its own.
 */
const RELEASED_EXIT_LIMIT_MS = 60_000;
/** The writer, as the task gives it: 64 KiB of `a` and a newline per line, counted in /tmp/count. */
const WRITER = String.raw`n=0; while :; do head -c 65536 /dev/zero | tr "\0" a; echo; n=$((n+1)); echo $n > /tmp/count; done`;
/** The paths `writeFile` is asked for, neither of whose folders is there beforehand. */
const WRITE_PATHS = ['/workspace/.consola/x/y.txt', '/tmp/spike-e/a/b/y.txt'];
/** Each process the starter leaves, found by `pgrep -f` (a bracket, so no pattern finds itself). */
const PROCESSES = [
  { name: 'writer', pattern: '[/]tmp/count' },
  { name: 'socket server', pattern: '[s]pike-sock-server' },
  { name: 'http server', pattern: '[s]pike-http' },
];

type Runtime = 'node' | 'python3';
type Mode = 'die' | 'release';

interface Scenario {
  readonly label: string;
  readonly mode: Mode;
}

const SCENARIOS: readonly Scenario[] = [
  { label: 'killed', mode: 'die' },
  { label: 'released', mode: 'release' },
];

interface RuntimeScripts {
  /** How the runtime takes a script: `node -e`, `python3 -c`. */
  readonly flag: string;
  readonly socketServer: string;
  /** Sends its one argument as a line, and prints the line that comes back. */
  readonly socketClient: string;
  readonly httpServer: string;
}

const SCRIPTS: Record<Runtime, RuntimeScripts> = {
  node: {
    flag: '-e',
    socketServer: String.raw`/*spike-sock-server*/
const net = require('node:net');
try { require('node:fs').unlinkSync('/tmp/spike.sock'); } catch {}
net.createServer((s) => {
  let b = '';
  s.setEncoding('utf8');
  s.on('data', (d) => {
    b += d;
    const i = b.indexOf('\n');
    if (i >= 0) s.end('echo:' + b.slice(0, i) + '\n');
  });
}).listen('/tmp/spike.sock', () => console.log('listening'));`,
    socketClient: String.raw`const c = require('node:net').connect('/tmp/spike.sock');
let b = '';
c.setEncoding('utf8');
c.setTimeout(10000, () => { console.error('timed out'); process.exit(2); });
c.on('error', (e) => { console.error(e.message); process.exit(1); });
c.on('connect', () => c.write(process.argv[1] + '\n'));
c.on('data', (d) => { b += d; });
c.on('end', () => { process.stdout.write(b); process.exit(0); });`,
    httpServer: String.raw`/*spike-http*/
require('node:http')
  .createServer((q, r) => r.end('spike-http ok\n'))
  .listen(8080, '0.0.0.0', () => console.log('listening'));`,
  },
  python3: {
    flag: '-c',
    socketServer: `#spike-sock-server
import os, socket
try:
    os.unlink('/tmp/spike.sock')
except FileNotFoundError:
    pass
s = socket.socket(socket.AF_UNIX)
s.bind('/tmp/spike.sock')
s.listen()
print('listening', flush=True)
while True:
    c, _ = s.accept()
    line = c.makefile('rb').readline()
    c.sendall(b'echo:' + line)
    c.close()`,
    socketClient: String.raw`import socket, sys
c = socket.socket(socket.AF_UNIX)
c.settimeout(10)
c.connect('/tmp/spike.sock')
c.sendall(sys.argv[1].encode() + b'\n')
print(c.makefile('rb').readline().decode(), end='')`,
    httpServer: String.raw`#spike-http
import http.server
class H(http.server.BaseHTTPRequestHandler):
    def do_GET(self):
        body = b'spike-http ok\n'
        self.send_response(200)
        self.send_header('Content-Length', str(len(body)))
        self.end_headers()
        self.wfile.write(body)
    def log_message(self, *args):
        pass
s = http.server.HTTPServer(('0.0.0.0', 8080), H)
print('listening', flush=True)
s.serve_forever()`,
  },
};

// ---- What the starter tells this process, over Node's IPC channel ----

interface Ready {
  readonly type: 'ready';
  readonly id: string;
  readonly runtime: Runtime;
  readonly url: string;
  /** The port's credential: compared in memory, never printed or written. */
  readonly headers: Readonly<Record<string, string>>;
}

type StarterMessage =
  | { readonly type: 'created'; readonly id: string }
  | Ready
  | { readonly type: 'gone'; readonly bytes: number };

function readStarterMessage(raw: unknown): StarterMessage | null {
  if (typeof raw !== 'object' || raw === null || !('type' in raw)) return null;
  const { type } = raw;
  if (type === 'created' && 'id' in raw && typeof raw.id === 'string') {
    return { type, id: raw.id };
  }
  if (type === 'gone' && 'bytes' in raw && typeof raw.bytes === 'number') {
    return { type, bytes: raw.bytes };
  }
  if (
    type === 'ready' &&
    'id' in raw &&
    typeof raw.id === 'string' &&
    'runtime' in raw &&
    (raw.runtime === 'node' || raw.runtime === 'python3') &&
    'url' in raw &&
    typeof raw.url === 'string' &&
    'headers' in raw &&
    isStringRecord(raw.headers)
  ) {
    return { type, id: raw.id, runtime: raw.runtime, url: raw.url, headers: raw.headers };
  }
  return null;
}

function isStringRecord(value: unknown): value is Record<string, string> {
  return (
    typeof value === 'object' &&
    value !== null &&
    Object.values(value).every((entry) => typeof entry === 'string')
  );
}

// ---- Printing ----

function stamp(origin: number): string {
  return `[${((Date.now() - origin) / 1000).toFixed(1).padStart(6)} s]`;
}

/** One line of at most `max` characters, so a script or an output never spans the log. */
function oneLine(text: string, max = 120): string {
  const flat = text.replaceAll(/\s+/g, ' ').trim();
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
}

const KEY_STAND_IN = '[the E2B API key]';

/**
 * `text` with the E2B API key taken out, as `E2BProvider` takes it out of its errors: the calls
 * this script makes through E2B's SDK itself pass no provider, and their errors are its own.
 */
function withoutApiKey(text: string): string {
  const apiKey = process.env.E2B_API_KEY?.trim() ?? '';
  return apiKey === '' ? text : text.split(apiKey).join(KEY_STAND_IN);
}

/**
 * An error's code and words, the key taken out before anything is cut short (a `SandboxError`'s
 * message holds none; the SDK's might). No cause is read.
 */
function describe(error: unknown): string {
  if (isSandboxError(error)) return `${error.code}: ${oneLine(withoutApiKey(error.message), 200)}`;
  if (error instanceof AggregateError) return error.errors.map(describe).join('; ');
  if (error instanceof Error) return `${error.name}: ${oneLine(withoutApiKey(error.message), 200)}`;
  return oneLine(withoutApiKey(String(error)), 200);
}

function apiKeyOrExit(): string {
  const apiKey = process.env.E2B_API_KEY?.trim() ?? '';
  if (apiKey === '') {
    console.error(
      'E2B_API_KEY is not set: run with --env-file=packages/sandbox/.env (see .env.example).',
    );
    process.exit(2);
  }
  return apiKey;
}

// ---- The starter: a child that starts the commands, then goes away ----

interface Started {
  /** Settles with how the command ended, as far as this starter heard. */
  readonly ended: Promise<string>;
  /** Stops listening and leaves the command running: the SDK's `disconnect`. */
  release(): Promise<void>;
}

interface Starts {
  start(
    name: string,
    argv: readonly string[],
    onStdout: (chunk: string) => void,
    onStderr: (chunk: string) => void,
  ): Promise<Started>;
}

/** Commands started as a runner starts them, through `sandboxesFrom` and the E2B provider. */
function throughProvider(sandbox: Sandbox): Starts {
  return {
    async start(name, argv, onStdout, onStderr) {
      const running = await sandbox.start({ argv, keepOutput: false, onStdout, onStderr });
      return {
        ended: running.wait().then(
          (result) => `exited ${String(result.exitCode)}`,
          (error: unknown) => `failed: ${describe(error)}`,
        ),
        release: () =>
          Promise.reject(new Error(`The provider's handle cannot release the ${name}.`)),
      };
    },
  };
}

/**
 * Commands started through the SDK, whose handle can `disconnect`: the provider's cannot yet
 * (PR H's `release`). The command line is the provider's own (`commandLine.ts`), so the
 * commands are the same as in the scenario that kills the starter.
 */
async function throughSdk(sandboxId: string, apiKey: string): Promise<Starts> {
  // One second never lengthens the sandbox's lifetime (`E2BProvider`'s ATTACH_TIMEOUT_MS).
  const sdk = await E2BSdkSandbox.connect(sandboxId, { apiKey, timeoutMs: 1000 });
  return {
    async start(_name, argv, onStdout, onStderr) {
      const handle = await sdk.commands.run(argv.at(-1) ?? '', {
        background: true,
        shell: ['/bin/sh', '-c', 'exec "$@"', 'sh', ...argv.slice(0, -1)],
        onStdout,
        onStderr,
        retainOutput: false,
        timeoutMs: 0,
      });
      return {
        ended: handle.wait().then(
          () => 'exited 0',
          (error: unknown) => `ended: ${describe(error)}`,
        ),
        release: () => handle.disconnect(),
      };
    },
  };
}

async function starter(mode: Mode, origin: number): Promise<void> {
  const label = mode === 'die' ? 'killed' : 'released';
  const say = (text: string): void => {
    console.log(`${stamp(origin)} [starter, ${label}] ${text}`);
  };
  const send = (message: StarterMessage): Promise<void> =>
    new Promise((resolve, reject) => {
      if (!process.send) {
        reject(new Error('The starter needs an IPC channel: run the script without --starter.'));
        return;
      }
      process.send(message, (error: Error | null) => (error ? reject(error) : resolve()));
    });

  const apiKey = apiKeyOrExit();
  const sandboxes = sandboxesFrom(new E2BProvider({ apiKey }));
  const sandbox = await sandboxes.create({
    template: TEMPLATE,
    lifetimeSeconds: LIFETIME_SECONDS,
  });
  await send({ type: 'created', id: sandbox.id });
  say(`created sandbox ${sandbox.id} from ${TEMPLATE}, lifetime ${LIFETIME_SECONDS} s`);

  const found = await sandbox.run({
    argv: ['sh', '-c', 'command -v node; command -v python3; true'],
  });
  const paths = found.stdout.split('\n').filter((line) => line.trim() !== '');
  const runtime: Runtime | null = paths.some((path) => path.endsWith('/node'))
    ? 'node'
    : paths.some((path) => path.endsWith('/python3'))
      ? 'python3'
      : null;
  say(`found: ${paths.join(', ') || 'neither node nor python3'}; using ${String(runtime)}`);
  if (runtime === null) throw new Error('The template has neither node nor python3.');
  const scripts = SCRIPTS[runtime];

  const starts = mode === 'die' ? throughProvider(sandbox) : await throughSdk(sandbox.id, apiKey);
  const stderrOf =
    (name: string) =>
    (chunk: string): void => {
      say(`${name} stderr: ${oneLine(chunk)}`);
    };
  const startServer = async (name: string, argv: readonly string[]): Promise<Started> => {
    let listening = (): void => undefined;
    const isListening = new Promise<void>((resolve) => {
      listening = resolve;
    });
    let heard = '';
    const started = await starts.start(
      name,
      argv,
      (chunk) => {
        heard += chunk;
        if (heard.includes('listening')) listening();
      },
      stderrOf(name),
    );
    // Cleared once the race is decided: a timer left pending would keep the starter alive.
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timedOut = new Promise<string>((resolve) => {
      timer = setTimeout(() => resolve('did not say it listened in 30 s'), 30_000);
    });
    const outcome = await Promise.race([
      isListening.then(() => 'listening'),
      started.ended.then((how) => `ended before it listened (${how})`),
      timedOut,
    ]);
    clearTimeout(timer);
    say(`${name}: ${outcome}`);
    if (outcome !== 'listening') throw new Error(`The ${name} ${outcome}.`);
    return started;
  };

  const socketServer = await startServer('socket server', [
    runtime,
    scripts.flag,
    scripts.socketServer,
  ]);
  const httpServer = await startServer('http server', [runtime, scripts.flag, scripts.httpServer]);
  const port = await sandbox.exposePort(HTTP_PORT);
  const names = Object.keys(port.headers);
  say(
    `sandbox ${sandbox.id}: port ${HTTP_PORT} at ${port.url}, header names: ${names.join(', ') || '(none)'}`,
  );
  await send({
    type: 'ready',
    id: sandbox.id,
    runtime,
    url: port.url,
    headers: { ...port.headers },
  });

  let read = 0;
  let leaving = false;
  const commands: Array<{ name: string; started: Started }> = [
    { name: 'socket server', started: socketServer },
    { name: 'http server', started: httpServer },
  ];
  const goAway = async (): Promise<void> => {
    const bytes = read;
    if (mode === 'die') {
      say(`read ${bytes} bytes of the writer's output: asking to be killed`);
      await send({ type: 'gone', bytes });
      return;
    }
    for (const { name, started } of commands) {
      await started.release();
      say(`released the ${name} (disconnect)`);
    }
    say(`read ${bytes} bytes of the writer's output, released all three: leaving`);
    await send({ type: 'gone', bytes });
    // Nothing more to do: the process ends on its own once nothing holds it, which is part of
    // what the scenario asks. The parent kills it, and says so, if it never does.
    process.disconnect?.();
  };
  const writer = await starts.start(
    'writer',
    ['sh', '-c', WRITER],
    (chunk) => {
      read += chunk.length;
      if (read >= MIB && !leaving) {
        leaving = true;
        goAway().catch((error: unknown) => {
          say(`could not go away: ${describe(error)}`);
          process.exit(1);
        });
      }
    },
    stderrOf('writer'),
  );
  commands.unshift({ name: 'writer', started: writer });
  say('writer started, listened to');
  for (const { name, started } of commands) {
    void started.ended.then((how) => {
      say(`the ${name}'s wait settled: ${how}`);
    });
  }
}

// ---- This process: attaches by id and looks ----

interface StarterRun {
  readonly scenario: Scenario;
  readonly ready: Ready;
  /** Bytes the starter had read when it went away. */
  readonly bytes: number;
  /** When the starter's process ended. */
  readonly endedAt: number;
  readonly exit: string;
}

interface Reading {
  readonly at: string;
  readonly counts: string[];
  readonly running: string[];
  readonly echo: string;
  readonly url: string;
  readonly headers: string;
  readonly http: string;
  readonly writes: string[];
}

const created = new Set<string>();
const children = new Set<ChildProcess>();
const SELF = import.meta.filename;

function runStarter(scenario: Scenario, origin: number, say: (text: string) => void) {
  const child = fork(SELF, ['--starter', scenario.mode, String(origin)], {
    stdio: ['ignore', 'inherit', 'inherit', 'ipc'],
  });
  children.add(child);
  return new Promise<StarterRun>((resolve, reject) => {
    let ready: Ready | null = null;
    let bytes: number | null = null;
    let releasedAt: number | null = null;
    let lingering: ReturnType<typeof setTimeout> | undefined;
    let killedLingering = false;
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      reject(new Error(`The ${scenario.label} starter did not finish in time.`));
    }, STARTER_TIMEOUT_MS);
    child.on('message', (raw: unknown) => {
      const message = readStarterMessage(raw);
      if (message === null) {
        say('the starter sent a message this process cannot read');
        return;
      }
      if (message.type === 'created') created.add(message.id);
      if (message.type === 'ready') ready = message;
      if (message.type === 'gone') {
        bytes = message.bytes;
        if (scenario.mode === 'die') {
          say(`the starter read ${message.bytes} bytes: SIGKILL`);
          child.kill('SIGKILL');
        } else {
          releasedAt = Date.now();
          say(`the starter read ${message.bytes} bytes and released everything`);
          lingering = setTimeout(() => {
            killedLingering = true;
            say(
              `FINDING: the released starter was still alive ${RELEASED_EXIT_LIMIT_MS / 1000} s after releasing everything: SIGKILL`,
            );
            child.kill('SIGKILL');
          }, RELEASED_EXIT_LIMIT_MS);
        }
      }
    });
    child.on('error', (error) => {
      clearTimeout(timer);
      clearTimeout(lingering);
      reject(error);
    });
    child.on('exit', (code, signal) => {
      clearTimeout(timer);
      clearTimeout(lingering);
      const endedAt = Date.now();
      const after =
        releasedAt === null
          ? ''
          : `, ${((endedAt - releasedAt) / 1000).toFixed(1)} s after releasing${killedLingering ? ', killed by the safety kill' : ', on its own'}`;
      const exit = `${signal ?? `exit code ${String(code)}`}${after}`;
      say(`the starter's process ended: ${exit}`);
      if (ready !== null && bytes !== null) {
        resolve({ scenario, ready, bytes, endedAt, exit });
      } else {
        reject(new Error(`The ${scenario.label} starter ended (${exit}) before it was done.`));
      }
    });
  });
}

async function readCount(sandbox: Sandbox): Promise<string> {
  for (let attempt = 0; attempt < 5; attempt += 1) {
    try {
      // The writer truncates the file before it writes the next number.
      const text = (await sandbox.readTextFile('/tmp/count')).trim();
      if (text !== '') return text;
    } catch (error) {
      if (isSandboxError(error) && error.code === 'not-found') return 'missing';
      throw error;
    }
    await sleep(100);
  }
  return 'empty';
}

async function whatRuns(sandbox: Sandbox): Promise<string[]> {
  const result = await sandbox.run({
    argv: [
      'sh',
      '-c',
      'for p in "$@"; do if out=$(pgrep -f -- "$p"); then echo "running (pids" $out")"; else echo "not running (pgrep exit $?)"; fi; done',
      'sh',
      ...PROCESSES.map(({ pattern }) => pattern),
    ],
  });
  const lines = result.stdout.split('\n').filter((line) => line !== '');
  return PROCESSES.map(({ name }, index) => `${name}: ${lines[index] ?? '(no answer)'}`);
}

/** The writer's pipeline, the servers and envd, with each one's state and where it waits. */
async function processTable(sandbox: Sandbox): Promise<string[]> {
  const result = await sandbox.run({ argv: ['ps', '-eo', 'pid,ppid,stat,rss,wchan:22,args'] });
  if (result.exitCode !== 0) return [`ps exited ${String(result.exitCode)}`];
  const [header = '', ...rows] = result.stdout.split('\n');
  const wanted = rows.filter((row) => /envd|\/tmp\/count|spike|head -c|\btr\b/.test(row));
  return [header, ...wanted].map((row) => oneLine(row, 110));
}

function sameHeaders(
  first: Readonly<Record<string, string>>,
  second: Readonly<Record<string, string>>,
): boolean {
  const names = Object.keys(first);
  return (
    names.length === Object.keys(second).length &&
    names.every((name) => second[name] !== undefined && first[name] === second[name])
  );
}

async function writeChecks(sandbox: Sandbox, say: (text: string) => void): Promise<string[]> {
  const before = await sandbox.run({
    argv: [
      'sh',
      '-c',
      'echo "user: $(id -un)"; for d in "$@"; do if [ -d "$d" ]; then echo "$d: there"; else echo "$d: not there"; fi; done',
      'sh',
      '/workspace',
      '/workspace/.consola',
      '/tmp/spike-e',
    ],
  });
  say(`before writing: ${oneLine(before.stdout, 200)}`);
  const outcomes: string[] = [];
  for (const path of WRITE_PATHS) {
    const text = `written by the spike to ${path}\n`;
    try {
      await sandbox.writeFile(path, text);
      const back = await sandbox.readTextFile(path);
      outcomes.push(`${path}: written, read back ${back === text ? 'the same' : 'different'}`);
    } catch (error) {
      outcomes.push(`${path}: refused, ${describe(error)}`);
    }
  }
  const after = await sandbox.run({
    argv: [
      'sh',
      '-c',
      'ls -ld /workspace /workspace/.consola /workspace/.consola/x /tmp/spike-e/a/b 2>&1',
    ],
  });
  for (const line of after.stdout.split('\n').filter((row) => row !== '')) {
    say(`after writing: ${oneLine(line)}`);
  }
  return outcomes;
}

async function look(
  sandboxes: Sandboxes,
  run: StarterRun,
  label: string,
  writes: boolean,
  say: (text: string) => void,
): Promise<Reading> {
  const since = (): string => `+${((Date.now() - run.endedAt) / 1000).toFixed(1)} s`;
  const sandbox = await sandboxes.attach(run.ready.id);
  say(`${label}: attached to ${run.ready.id} by id at ${since()}`);
  const counts = [`${await readCount(sandbox)} at ${since()}`];
  say(`${label}: /tmp/count = ${counts[0]}`);

  const running = await whatRuns(sandbox);
  for (const line of running) say(`${label}: ${line}`);
  for (const line of await processTable(sandbox)) say(`${label}: ps | ${line}`);

  const { flag, socketClient } = SCRIPTS[run.ready.runtime];
  const message = `hello-${run.scenario.label}-${label}`;
  const client = await sandbox.run({ argv: [run.ready.runtime, flag, socketClient, message] });
  const echo =
    client.exitCode === 0 && client.stdout.trim() === `echo:${message}`
      ? `echoed "${client.stdout.trim()}"`
      : `failed: exit ${String(client.exitCode)}, out "${oneLine(client.stdout)}", err "${oneLine(client.stderr)}"`;
  say(`${label}: socket client (a new handle's command) ${echo}`);

  const port = await sandbox.exposePort(HTTP_PORT);
  const url = port.url === run.ready.url ? 'same' : `different (${port.url})`;
  const headers = `${sameHeaders(port.headers, run.ready.headers) ? 'same' : 'different'} (names: ${Object.keys(port.headers).join(', ') || 'none'})`;
  say(`${label}: port ${HTTP_PORT} from the new handle: url ${url}; header values ${headers}`);
  let http: string;
  try {
    const response = await fetch(port.url, {
      headers: port.headers,
      signal: AbortSignal.timeout(20_000),
    });
    http = `HTTP ${response.status} "${oneLine(await response.text(), 60)}"`;
  } catch (error) {
    http = `request failed: ${describe(error)}`;
  }
  say(`${label}: GET ${HTTP_PORT} with the new handle's headers: ${http}`);

  const writeOutcomes = writes ? await writeChecks(sandbox, say) : [];
  for (const outcome of writeOutcomes) say(`${label}: writeFile ${outcome}`);

  counts.push(`${await readCount(sandbox)} at ${since()}`);
  say(`${label}: /tmp/count = ${counts[1]}`);
  return { at: label, counts, running, echo, url, headers, http, writes: writeOutcomes };
}

/**
 * At the very end, after every reading of /tmp/count: what envd itself lists, and whether a new
 * handle can follow the orphaned writer's output again (`commands.connect`), which would also
 * drain a writer blocked on its output.
 */
async function reconnect(run: StarterRun, apiKey: string, say: (text: string) => void) {
  const sdk = await E2BSdkSandbox.connect(run.ready.id, { apiKey, timeoutMs: 1000 });
  const listed = await sdk.commands.list();
  for (const entry of listed) {
    say(`envd lists pid ${entry.pid}: ${oneLine([entry.cmd, ...entry.args].join(' '), 90)}`);
  }
  const writer = listed.find(({ args }) => args.some((arg) => arg.includes('/tmp/count')));
  if (writer === undefined) {
    say('envd lists no writer: nothing to reconnect to');
    return;
  }
  const readCountNow = async (): Promise<string> =>
    (await sdk.files.read('/tmp/count')).trim() || 'empty';
  // Whether envd holds what a slow reader has not taken yet: its resident memory, in KiB.
  const envdRss = async (): Promise<string> =>
    `${(await sdk.commands.run('ps -o rss= -C envd', { timeoutMs: 10_000 })).stdout.trim()} KiB`;
  const before = await readCountNow();
  const rss = [await envdRss()];
  let bytes = 0;
  const handle = await sdk.commands.connect(writer.pid, {
    onStdout: (chunk) => {
      bytes += chunk.length;
    },
    retainOutput: false,
    timeoutMs: 0,
  });
  const ended = handle.wait().then(
    () => 'exited 0',
    (error: unknown) => describe(error),
  );
  await sleep(1500);
  rss.push(await envdRss());
  await sleep(1500);
  rss.push(await envdRss());
  await handle.disconnect();
  const after = await readCountNow();
  say(
    `reconnected to the writer (pid ${writer.pid}) for 3 s: ${bytes} bytes arrived; /tmp/count ${before} before, ${after} after; envd's RSS ${rss.join(' -> ')}`,
  );
  void ended.then((how) => {
    say(`the reconnected handle's wait settled: ${how}`);
  });
}

async function stopAll(sandboxes: Sandboxes, say: (text: string) => void): Promise<void> {
  for (const child of children) {
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
  }
  for (const id of created) {
    try {
      await sandboxes.stop(id);
    } catch (error) {
      say(`sandbox ${id}: stopping failed: ${describe(error)}`);
    }
    let state = 'still running after its stop';
    for (let attempt = 0; attempt < 5; attempt += 1) {
      try {
        await sandboxes.attach(id);
      } catch (error) {
        state =
          isSandboxError(error) && error.code === 'not-found'
            ? 'stopped (attaching by id now says not-found)'
            : `unknown, attaching says ${describe(error)}`;
        break;
      }
      await sleep(2000);
    }
    say(`sandbox ${id}: ${state}`);
  }
}

async function main(scenarios: readonly Scenario[]): Promise<void> {
  const origin = Date.now();
  const say = (text: string): void => {
    console.log(`${stamp(origin)} ${text}`);
  };
  const apiKey = apiKeyOrExit();
  say('E2B_API_KEY is set');
  const sandboxes = sandboxesFrom(new E2BProvider({ apiKey }));
  let stopping: Promise<void> | null = null;
  const stop = (): Promise<void> => {
    stopping ??= stopAll(sandboxes, say);
    return stopping;
  };
  for (const signal of ['SIGINT', 'SIGTERM'] as const) {
    process.once(signal, () => {
      say(`${signal}: stopping every sandbox first`);
      void stop().finally(() => process.exit(130));
    });
  }

  let failed = false;
  const runs: Array<{ run: StarterRun; readings: Reading[] }> = [];
  try {
    for (const scenario of scenarios) {
      const scenarioSay = (text: string): void => {
        say(`[${scenario.label}] ${text}`);
      };
      const run = await runStarter(scenario, origin, scenarioSay);
      const readings: Reading[] = [];
      for (const [index, seconds] of CHECK_AT_SECONDS.entries()) {
        await sleep(Math.max(0, run.endedAt + seconds * 1000 - Date.now()));
        readings.push(await look(sandboxes, run, `+${seconds} s`, index === 0, scenarioSay));
      }
      runs.push({ run, readings });
    }
    for (const { run, readings } of runs) {
      const scenarioSay = (text: string): void => {
        say(`[${run.scenario.label}] ${text}`);
      };
      const sandbox = await sandboxes.attach(run.ready.id);
      const since = `+${((Date.now() - run.endedAt) / 1000).toFixed(1)} s`;
      const count = await readCount(sandbox);
      const running = await whatRuns(sandbox);
      scenarioSay(`end: /tmp/count = ${count} at ${since}; ${running.join('; ')}`);
      readings.push({
        at: `end (${since})`,
        counts: [`${count} at ${since}`],
        running,
        echo: '(not asked)',
        url: '(not asked)',
        headers: '(not asked)',
        http: '(not asked)',
        writes: [],
      });
      try {
        await reconnect(run, apiKey, scenarioSay);
      } catch (error) {
        scenarioSay(`reconnecting failed: ${describe(error)}`);
      }
    }

    for (const { run, readings } of runs) {
      say(
        `== ${run.scenario.label}: sandbox ${run.ready.id}, ${run.ready.runtime}; the starter read ${run.bytes} bytes, then ended (${run.exit}) ==`,
      );
      for (const reading of readings) {
        say(`  ${reading.at}: (a) ${reading.running.join('; ')}`);
        say(`  ${reading.at}: (b) /tmp/count ${reading.counts.join(', then ')}`);
        if (reading.echo === '(not asked)') continue;
        say(`  ${reading.at}: (c) ${reading.echo}`);
        say(`  ${reading.at}: (d) url ${reading.url}; headers ${reading.headers}; ${reading.http}`);
        for (const outcome of reading.writes) say(`  ${reading.at}: (e) ${outcome}`);
      }
    }
  } catch (error) {
    failed = true;
    say(`the spike failed: ${describe(error)}`);
  } finally {
    await stop();
  }
  process.exit(failed ? 1 : 0);
}

if (process.argv[2] === '--starter') {
  const mode = process.argv[3];
  const origin = Number(process.argv[4]);
  if ((mode !== 'die' && mode !== 'release') || !Number.isFinite(origin)) {
    console.error('Usage: --starter die|release <origin ms>, from the spike itself.');
    process.exit(2);
  }
  starter(mode, origin).catch((error: unknown) => {
    console.error(`[starter] failed: ${describe(error)}`);
    process.exit(1);
  });
} else {
  // The scenarios named, or both.
  const named = process.argv.slice(2);
  const scenarios = SCENARIOS.filter(({ label }) => named.length === 0 || named.includes(label));
  if (named.some((label) => !SCENARIOS.some((scenario) => scenario.label === label))) {
    console.error(
      `Name no scenario, or some of: ${SCENARIOS.map(({ label }) => label).join(', ')}.`,
    );
    process.exit(2);
  }
  await main(scenarios);
}
