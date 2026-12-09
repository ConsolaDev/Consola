// @effect-diagnostics nodeBuiltinImport:off - The wiring reads the command line, the key file and the folders it is given.
/**
 * `consola-host session`: runs one Consola session's thread and serves it to t3's chat UI.
 *
 *   consola-host session --session-id <id> --harness <claude|codex|opencode|pi|acp> --cwd <dir>
 *     [--port <n, default 7420>] [--bind <addr, default 127.0.0.1>]
 *     --pass-public-key <PEM file> | --dev
 *     [--idle-minutes <n, default 10>] [--state-dir <dir>]
 *     [--agent-run <JSON file> [--agent-run-relay-tokens <file>]] [--follow-socket <path>]
 *
 * It prints JSON lines on stdout and nothing else (`HostLine`,
 * `adapters/stdoutEvents.ts`, and the session's record, `adapters/stdoutRecord.ts`), all through
 * one output (`adapters/hostOutput.ts`), which a reader that goes away never holds up: the runner
 * (`@consola/runner`) starts it in a sandbox and reads them. t3's logs and every error go to stderr. It exits 0 after
 * `{"type":"exit","reason":"idle"}`, or on SIGTERM or SIGINT once the session has stopped; 1, with
 * a message on stderr and nothing on stdout, when it cannot start. With `--follow-socket`, a
 * runner that takes the session over gets its lines there in stdout's place
 * (`adapters/followServer.ts`).
 *
 *   CONSOLA_FOLLOW_FROM=<RecordCopyPoint as JSON> consola-host follow --socket <path>
 *
 * `consola-host follow` is that runner's end: it asks the session host at `<path>` for the lines
 * again, from the point where the cell's copy of the record stands, and copies what it gets to
 * stdout until the host closes the socket (exit 0); 1, with a message on stderr and nothing on
 * stdout, when nothing listens there or its point is refused.
 *
 * This is the session host's wiring, where the shared core (`src/core/`, `src/runtime/`,
 * `src/adapters/`) and the session program's rings (`core/`, `runtime/` and `adapters/` beside it)
 * meet. It is the session program's alone: the session host's entry (`main.ts`, the package's bin
 * and the bundle's entry, `scripts/bundle.ts`) loads it, and no ring reaches it. `runSession`
 * takes the runtime as a parameter, and `main` (which the entry calls) passes the production one.
 * A test entry (`src/testing/replaySession.ts`) runs the same command over a replaying runtime;
 * nothing here can reach a test seam.
 */
import { mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import * as NodeRuntime from '@effect/platform-node/NodeRuntime';
import * as Cause from 'effect/Cause';
import * as Clock from 'effect/Clock';
import * as Context from 'effect/Context';
import * as Duration from 'effect/Duration';
import * as Effect from 'effect/Effect';
import * as Exit from 'effect/Exit';
import * as Fiber from 'effect/Fiber';
import type * as Layer from 'effect/Layer';
import * as Logger from 'effect/Logger';
import * as Schema from 'effect/Schema';
import * as Scope from 'effect/Scope';
import { readAgentRun, readRecordCopyPoint } from '@consola/runner-protocol';
import type { AgentRun, RecordCopyPoint } from '@consola/runner-protocol';
import { makeDevAccess } from './adapters/devPass.ts';
import type { DevAccess } from './adapters/devPass.ts';
import { FollowFailed, followSessionHost, listenForFollowers } from './adapters/followServer.ts';
import { HOST_END_WRITE_WAIT, makeHostOutput, stdoutSink } from './adapters/hostOutput.ts';
import { PassKeyInvalid, parsePassKey } from './adapters/passVerifier.ts';
import { makeSessionSpeaker } from './adapters/sessionLines.ts';
import { listenSessionHost } from './adapters/sessionServer.ts';
import { prepareSocketPath } from '../adapters/socketPath.ts';
import type { SocketPathRefused } from '../adapters/socketPath.ts';
import type { HostListening } from '../adapters/rpcServer.ts';
import { currentStatus, reportAgentRun, reportSession } from './adapters/stdoutEvents.ts';
import { followRecord } from './adapters/stdoutRecord.ts';
import { isLoopback } from './core/bind.ts';
import { isIdle } from './core/idle.ts';
import type { SessionHostSpec } from './core/sessionHostSpec.ts';
import type { SessionSpec } from '../core/sessionSpec.ts';
import { openSession } from './runtime/agentRunSession.ts';
import type { SessionHandle } from './runtime/agentRunSession.ts';
import type { SandboxLinkRequester } from './runtime/sandboxLinks.ts';
import * as ThreadRuntime from '../runtime/threadRuntime.ts';

export const DEFAULT_PORT = 7420;
/** Only this machine, unless the caller asks for more: the host never binds wider by itself. */
export const DEFAULT_BIND = '127.0.0.1';

/** Spec §8.2: a session stops after ten minutes without a turn or a connected client. */
export const DEFAULT_IDLE_MINUTES = 10;

/** The session a `--dev` host serves when no `--session-id` is given. */
export const DEV_SESSION_ID = 'dev-session';

const HARNESSES: ReadonlyArray<SessionSpec['harness']> = [
  'claude',
  'codex',
  'opencode',
  'pi',
  'acp',
];

/** The variable `consola-host follow` reads its point from: a `RecordCopyPoint` as JSON. */
export const FOLLOW_FROM_VARIABLE = 'CONSOLA_FOLLOW_FROM';

const USAGE = `Usage:
  consola-host session --session-id <id> --harness <${HARNESSES.join('|')}> --cwd <dir>
    [--port <n, default ${DEFAULT_PORT}; 0 for any free port>] [--bind <address, default ${DEFAULT_BIND}>]
    --pass-public-key <Ed25519 public key, SPKI PEM file> | --dev
    [--idle-minutes <n, default ${DEFAULT_IDLE_MINUTES}>] [--state-dir <dir, default a temporary one>]
    [--agent-run <JSON file: an agent run, which the host starts itself; never with --dev>]
    [--agent-run-relay-tokens <file: its agents' relay tokens, read once and deleted>]
    [--follow-socket <path: a Unix socket where a runner that takes the session over follows it>]

  ${FOLLOW_FROM_VARIABLE}=<where the record's copy stands, as JSON> consola-host follow --socket <path>

  --dev makes a key pair in memory, ignores --pass-public-key, defaults --session-id to
  ${DEV_SESSION_ID}, and prints a pass for the session after "ready".`;

/** The command line did not say what to run. `problem` names what is wrong, never a secret. */
export class UsageError extends Schema.TaggedError<UsageError>()('UsageError', {
  problem: Schema.String,
}) {
  override get message(): string {
    return this.problem;
  }
}

/** The session could not start: a folder, a key file or the address it was given. */
export class StartFailed extends Schema.TaggedError<StartFailed>()('StartFailed', {
  problem: Schema.String,
}) {
  override get message(): string {
    return this.problem;
  }
}

/** What `consola-host session` was asked to run. */
export type SessionArgs = {
  readonly spec: SessionSpec;
  readonly port: number;
  readonly bind: string;
  /** `dev`: a key pair made in memory and a pass printed; `key`: the cell's public key file. */
  readonly access:
    | { readonly type: 'dev' }
    | { readonly type: 'key'; readonly publicKeyFile: string };
  /** Minutes without a turn or a client before the host stops by itself (fractions allowed). */
  readonly idleMinutes: number;
  /** Where t3's state and settings live; `null` is a temporary folder, removed at exit. */
  readonly stateDir: string | null;
  /** `--agent-run`: the JSON file of an agent run (`AgentRun`), read as the session starts. */
  readonly agentRunFile?: string;
  /**
   * `--agent-run-relay-tokens`: the file the runner wrote the run's relay tokens in, one for each
   * agent that names an MCP server, and nothing else. Read once as the session starts, and deleted.
   */
  readonly agentRunRelayTokensFile?: string;
  /** `--follow-socket`: where a runner that takes the session over follows it. */
  readonly followSocket?: string;
};

/** Why `--agent-run` never runs with `--dev`, on the person's own machine. */
export const AGENT_RUN_NEEDS_SANDBOX =
  '--agent-run cannot run with --dev: an agent run is unattended and in full access, so it runs only in a sandbox.';

const isHarness = (value: string): value is SessionSpec['harness'] =>
  (HARNESSES as readonly string[]).includes(value);

/** Reads `session` and its flags (`argv` without node and the script). */
export const parseSessionArgs = (argv: readonly string[]): Effect.Effect<SessionArgs, UsageError> =>
  Effect.gen(function* () {
    const refuse = (problem: string) => Effect.fail(new UsageError({ problem }));
    const parsed = yield* Effect.try({
      try: () =>
        parseArgs({
          args: [...argv],
          strict: true,
          allowPositionals: true,
          options: {
            'session-id': { type: 'string' },
            harness: { type: 'string' },
            cwd: { type: 'string' },
            port: { type: 'string' },
            bind: { type: 'string' },
            'pass-public-key': { type: 'string' },
            'idle-minutes': { type: 'string' },
            'state-dir': { type: 'string' },
            dev: { type: 'boolean' },
            'agent-run': { type: 'string' },
            'agent-run-relay-tokens': { type: 'string' },
            'follow-socket': { type: 'string' },
          },
        }),
      catch: (error) =>
        new UsageError({ problem: error instanceof Error ? error.message : String(error) }),
    });
    const [command, ...extra] = parsed.positionals;
    if (command !== 'session') {
      return yield* refuse(
        command === undefined
          ? 'Name the command: consola-host session (or follow).'
          : `Unknown command ${command}; the commands are session and follow.`,
      );
    }
    if (extra.length > 0) return yield* refuse(`Unexpected argument ${extra.join(' ')}.`);

    const values = parsed.values;
    const dev = values.dev === true;
    const sessionId = values['session-id'] ?? (dev ? DEV_SESSION_ID : undefined);
    if (sessionId === undefined || sessionId === '') {
      return yield* refuse('--session-id is required (or --dev).');
    }
    const harness = values.harness;
    if (harness === undefined || !isHarness(harness)) {
      return yield* refuse(`--harness must be one of ${HARNESSES.join(', ')}.`);
    }
    if (values.cwd === undefined || values.cwd === '') return yield* refuse('--cwd is required.');

    const port = values.port ?? String(DEFAULT_PORT);
    if (!/^\d{1,5}$/.test(port) || Number(port) > 65_535) {
      return yield* refuse('--port must be a whole number from 0 to 65535.');
    }
    const bind = values.bind ?? DEFAULT_BIND;
    if (bind === '') return yield* refuse('--bind must name an address.');
    if (dev && !isLoopback(bind)) {
      return yield* refuse(
        `--dev listens only on loopback (127.0.0.1, ::1 or localhost), not on ${bind}.`,
      );
    }
    const idleMinutes = Number(values['idle-minutes'] ?? DEFAULT_IDLE_MINUTES);
    if (!Number.isFinite(idleMinutes) || idleMinutes <= 0) {
      return yield* refuse('--idle-minutes must be a number of minutes above 0.');
    }
    const publicKeyFile = values['pass-public-key'];
    if (!dev && (publicKeyFile === undefined || publicKeyFile === '')) {
      return yield* refuse('--pass-public-key is required without --dev.');
    }
    const agentRunFile = values['agent-run'];
    if (agentRunFile !== undefined && dev) return yield* refuse(AGENT_RUN_NEEDS_SANDBOX);
    if (agentRunFile === '') return yield* refuse('--agent-run must name a file.');
    const relayTokenFile = values['agent-run-relay-tokens'];
    if (relayTokenFile !== undefined && agentRunFile === undefined) {
      return yield* refuse('--agent-run-relay-tokens needs --agent-run.');
    }
    if (relayTokenFile === '') return yield* refuse('--agent-run-relay-tokens must name a file.');
    const followSocket = values['follow-socket'];
    if (followSocket === '') return yield* refuse('--follow-socket must name a socket.');

    const args: SessionArgs = {
      spec: { sessionId, harness, cwd: resolve(values.cwd) },
      port: Number(port),
      bind,
      access: dev || publicKeyFile === undefined ? { type: 'dev' } : { type: 'key', publicKeyFile },
      idleMinutes,
      stateDir: values['state-dir'] === undefined ? null : resolve(values['state-dir']),
      ...(agentRunFile === undefined ? {} : { agentRunFile: resolve(agentRunFile) }),
      ...(relayTokenFile === undefined ? {} : { agentRunRelayTokensFile: resolve(relayTokenFile) }),
    };
    if (followSocket === undefined) return args;
    const following: SessionArgs = { ...args, followSocket: resolve(followSocket) };
    return following;
  });

/** `text` parsed as JSON, or why not. */
const parsedJson = (
  text: string,
): { readonly ok: true; readonly value: unknown } | { readonly ok: false } => {
  try {
    return { ok: true, value: JSON.parse(text) };
  } catch {
    return { ok: false };
  }
};

/** What `consola-host follow` was asked to follow. */
export type FollowArgs = {
  readonly socketPath: string;
  /** Where the cell's copy of the record stands: the host prints it again from here. */
  readonly from: RecordCopyPoint;
};

/**
 * Reads `follow` and its flag (`argv` without node and the script), and its point from
 * `CONSOLA_FOLLOW_FROM` in `env`, read with the protocol's `readRecordCopyPoint`. A refusal names
 * the variable, never what it held.
 */
export const parseFollowArgs = (
  argv: readonly string[],
  env: NodeJS.ProcessEnv = process.env,
): Effect.Effect<FollowArgs, UsageError> =>
  Effect.gen(function* () {
    const refuse = (problem: string) => Effect.fail(new UsageError({ problem }));
    const parsed = yield* Effect.try({
      try: () =>
        parseArgs({
          args: [...argv],
          strict: true,
          allowPositionals: true,
          options: { socket: { type: 'string' } },
        }),
      catch: (error) =>
        new UsageError({ problem: error instanceof Error ? error.message : String(error) }),
    });
    const [command, ...extra] = parsed.positionals;
    if (command !== 'follow') return yield* refuse('Name the command: consola-host follow.');
    if (extra.length > 0) return yield* refuse(`Unexpected argument ${extra.join(' ')}.`);
    const socket = parsed.values.socket;
    if (socket === undefined || socket === '') {
      return yield* refuse("--socket is required: the session host's follow socket.");
    }
    const text = env[FOLLOW_FROM_VARIABLE];
    if (text === undefined || text === '') {
      return yield* refuse(
        `${FOLLOW_FROM_VARIABLE} is required: where the cell's copy of the record stands, as JSON.`,
      );
    }
    const json = parsedJson(text);
    if (!json.ok) return yield* refuse(`${FOLLOW_FROM_VARIABLE} is not JSON.`);
    const point = readRecordCopyPoint(json.value);
    if (!point.ok) {
      return yield* refuse(
        `${FOLLOW_FROM_VARIABLE} is not where a record's copy stands (held, bytes, events and appDocuments).`,
      );
    }
    const args: FollowArgs = { socketPath: resolve(socket), from: point.value };
    return args;
  });

/** The key every pass is checked against and, with `--dev`, the pass to print. */
type Access = { readonly publicKeyPem: string; readonly devPass: DevAccess | null };

/**
 * The cell's pass key, read and checked before the session starts, so a missing or misconfigured
 * key costs no CLI start. `listenSessionHost` parses it again as it binds.
 */
const readPassKey = (file: string): Effect.Effect<Access, StartFailed | PassKeyInvalid> =>
  Effect.try({
    try: () => readFileSync(file, 'utf8'),
    catch: () => new StartFailed({ problem: `Cannot read the pass public key file ${file}.` }),
  }).pipe(
    Effect.tap(parsePassKey),
    Effect.map((publicKeyPem) => ({ publicKeyPem, devPass: null })),
  );

/**
 * The run's relay tokens, each agent's by its name, from the file the runner wrote them in
 * (`--agent-run-relay-tokens`), which is deleted as soon as it is read, before any CLI starts, so
 * no agent of the run finds it there. A file that cannot be read, deleted or understood is a start
 * failure: the host never starts with the tokens left where an agent could read them. No reason
 * holds a token.
 */
const takeRelayTokens = (
  file: string,
): Effect.Effect<Readonly<Record<string, unknown>>, StartFailed> =>
  Effect.gen(function* () {
    const text = yield* Effect.try({
      try: () => readFileSync(file, 'utf8'),
      catch: () => new StartFailed({ problem: `Cannot read the relay tokens file ${file}.` }),
    });
    yield* Effect.try({
      try: () => rmSync(file),
      catch: () =>
        new StartFailed({
          problem: `Cannot delete the relay tokens file ${file}; the host does not start with it left there.`,
        }),
    });
    const json = parsedJson(text);
    if (!json.ok || !isPlainObject(json.value)) {
      return yield* new StartFailed({
        problem: `The relay tokens file ${file} is not an agent's token for each agent.`,
      });
    }
    return json.value;
  });

const isPlainObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** Why an agent run's relay is no run's own: it holds a token, which only the tokens file may. */
const RELAY_FILE_HOLDS_TOKEN = 'its `relay` holds a token, which only the relay tokens file may';

/**
 * A run file's `relay` with each agent's token put back, or why the two files do not match. What is
 * not the shape the protocol reads is left as it is, for `readAgentRun` to refuse.
 */
const relayWithTokens = (
  relay: unknown,
  tokens: Readonly<Record<string, unknown>>,
):
  | { readonly ok: true; readonly relay: unknown }
  | { readonly ok: false; readonly reason: string } => {
  if (!isPlainObject(relay) || !Array.isArray(relay.agents)) return { ok: true, relay };
  if ('token' in relay) return { ok: false, reason: RELAY_FILE_HOLDS_TOKEN };
  const named = new Set<string>();
  const agents: unknown[] = [];
  for (const each of relay.agents as unknown[]) {
    if (!isPlainObject(each)) {
      agents.push(each);
      continue;
    }
    if ('token' in each) return { ok: false, reason: RELAY_FILE_HOLDS_TOKEN };
    const { agent } = each;
    if (typeof agent !== 'string' || !Object.hasOwn(tokens, agent)) {
      return { ok: false, reason: 'an agent of its `relay` has no token in the relay tokens file' };
    }
    named.add(agent);
    agents.push({ ...each, token: tokens[agent] });
  }
  if (Object.keys(tokens).some((agent) => !named.has(agent))) {
    return { ok: false, reason: 'the relay tokens file names an agent its `relay` does not' };
  }
  return { ok: true, relay: { ...relay, agents } };
};

/**
 * An agent run's file (`--agent-run`), read with the protocol's `readAgentRun` before any CLI
 * starts: a file that cannot be read, is not JSON or is no agent run is a start failure. The
 * reason names a field, never what the file held. A run whose agents name MCP servers has its
 * `relay` there without the tokens, which come from `tokensFile` (read once, and deleted), and runs
 * only on Claude, the one harness whose agents reach servers in the cloud.
 */
export const readAgentRunFile = (
  file: string,
  tokensFile: string | undefined,
  harness: SessionSpec['harness'],
): Effect.Effect<AgentRun, StartFailed> =>
  Effect.gen(function* () {
    const tokens = tokensFile === undefined ? undefined : yield* takeRelayTokens(tokensFile);
    const text = yield* Effect.try({
      try: () => readFileSync(file, 'utf8'),
      catch: () => new StartFailed({ problem: `Cannot read the agent run file ${file}.` }),
    });
    const json = parsedJson(text);
    if (!json.ok) {
      return yield* new StartFailed({ problem: `The agent run file ${file} is not JSON.` });
    }
    const notARun = (reason: string) =>
      new StartFailed({ problem: `The agent run file ${file} is not an agent run: ${reason}.` });
    let value = json.value;
    if (isPlainObject(value) && 'relay' in value) {
      if (tokens === undefined) {
        return yield* new StartFailed({
          problem: `The agent run file ${file} names MCP servers, and no --agent-run-relay-tokens file was given.`,
        });
      }
      const put = relayWithTokens(value.relay, tokens);
      if (!put.ok) return yield* notARun(put.reason);
      value = { ...value, relay: put.relay };
    } else if (tokens !== undefined) {
      return yield* notARun('relay tokens were given for a run that names no MCP server');
    }
    const read = readAgentRun(value);
    if (!read.ok) return yield* notARun(read.reason);
    if (read.value.relay !== undefined && harness !== 'claude') {
      return yield* new StartFailed({
        problem: `The agent run names MCP servers, which only Claude's agents reach in the cloud, and it runs on ${harness}.`,
      });
    }
    return read.value;
  });

/** A dev host's key pair and pass, made as it is about to listen, so the pass lasts its time. */
const devAccess = (sessionId: string): Effect.Effect<Access> =>
  makeDevAccess(sessionId).pipe(
    Effect.map((devPass) => ({ publicKeyPem: devPass.publicKeyPem, devPass })),
  );

const isFolder = (path: string): boolean => {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
};

const folderMustExist = (cwd: string): Effect.Effect<void, StartFailed> =>
  Effect.suspend(() =>
    isFolder(cwd)
      ? Effect.void
      : Effect.fail(new StartFailed({ problem: `--cwd ${cwd} is not a folder.` })),
  );

/** The follow socket's path could not be listened on: a start failure, saying why. */
const followSocketRefused =
  (path: string) =>
  (refused: SocketPathRefused): StartFailed =>
    new StartFailed({ problem: `Cannot listen for followers at ${path}: ${refused.reason}` });

/** The innermost message of an error and the errors that caused it (`EADDRINUSE`, say). */
const innermostMessage = (error: unknown): string => {
  let current = error;
  while (current instanceof Error && current.cause !== undefined) current = current.cause;
  return current instanceof Error ? current.message : String(current);
};

/**
 * The one human line the host writes as it starts (on stderr, before any CLI runs): what a turn
 * does to the session's folder (`AGENTS.md`, "What a turn does"). Only trusted folders should be
 * given; checking that is the runner's (Track A), not the host's.
 */
export const folderWarning = (cwd: string): string =>
  `consola-host: warning: turns in ${cwd} load its project settings and hooks with no trust ` +
  `prompt (Claude: .claude/settings.json, .claude/settings.local.json), and t3 writes checkpoint ` +
  `refs (refs/t3/orchestration-v2/checkpoints) and objects into its git repository.`;

/** A state folder of the session's own, removed when the session stops. */
export const temporaryStateDir = Effect.acquireRelease(
  Effect.sync(() => mkdtempSync(join(tmpdir(), 'consola-host-state-'))),
  (stateDir) => Effect.sync(() => rmSync(stateDir, { recursive: true, force: true })),
);

/** How often the host asks whether it is idle. */
export const IDLE_CHECK_INTERVAL = Duration.seconds(1);

/**
 * Returns once the host is idle (`isIdle`): no client connected and no turn running, with nothing
 * done for `idleMinutes`. A client counts as activity while it is connected, so the idle time runs
 * from the last moment one was; the host counts as active when it becomes ready.
 */
const untilIdle = (
  handle: SessionHandle,
  listening: HostListening,
  idleMinutes: number,
): Effect.Effect<void> =>
  Effect.gen(function* () {
    let clientSeenAt = yield* Clock.currentTimeMillis;
    while (true) {
      yield* Effect.sleep(IDLE_CHECK_INTERVAL);
      const nowMs = yield* Clock.currentTimeMillis;
      const connectedClients = listening.connectedClients();
      if (connectedClients > 0) clientSeenAt = nowMs;
      const idle = isIdle({
        lastActivityMs: Math.max(handle.lastActivityMs(), clientSeenAt),
        connectedClients,
        // Every thread of an agent run: a dispatched agent's turn, or a report on its way.
        turnRunning: currentStatus(handle) === 'working',
        nowMs,
        idleMinutes,
      });
      if (idle) return;
    }
  });

/**
 * What the program does as it begins to stop, whatever stops it (idle, a failure, a signal). Under
 * `runHostProcess` it arms the forced exit, `SHUTDOWN_GRACE` later, so stopping that hangs (a
 * provider session's, say) cannot keep the process alive; anywhere else (a test running the
 * program in its own process) it does nothing.
 */
export const HostStopping = Context.Reference<Effect.Effect<void>>('@consola/host/HostStopping', {
  defaultValue: () => Effect.void,
});

/** Arms what the program does as it begins to stop (`HostStopping`). */
const beginStopping = Effect.gen(function* () {
  const stopping = yield* HostStopping;
  yield* stopping;
});

/**
 * How a session is opened beyond its arguments: `consolaApps: false` gives a session that is no
 * agent run no MCP server (`openSession`), as a replay's recording has none.
 */
export type SessionOptions = { readonly consolaApps?: boolean };

/** Builds the session's runtime over its state folder: `ThreadRuntime.layer` in production. */
export type RuntimeFor = (
  options: ThreadRuntime.ThreadRuntimeOptions,
) => Layer.Layer<ThreadRuntime.ThreadRuntime>;

/**
 * Runs one session until it is idle: opens its thread on `runtimeFor`'s runtime, serves it, prints
 * `ready` (and, with `--dev`, the pass), then the session's record and `title` and `status` lines
 * as they change, and `record-done` then `exit` when it is idle. Everything it starts (the server,
 * the thread, the provider session and the CLI it runs) stops when it returns or is interrupted,
 * `HostStopping` first, and the record's `record-done` before the rest. Every line goes through
 * one output, stdout's (`makeHostOutput`): a reader that goes away drops the lines after it, and
 * one that takes nothing holds up `record-done` and `exit` only `HOST_END_WRITE_WAIT` each.
 */
export const runSession = (
  args: SessionArgs,
  runtimeFor: RuntimeFor,
  options?: SessionOptions,
): Effect.Effect<
  void,
  StartFailed | PassKeyInvalid | ThreadRuntime.ThreadRuntimeError | ThreadRuntime.ThreadStreamEnded
> =>
  Effect.gen(function* () {
    // Where every line goes: stdout, whose broken pipe never ends the process, or a follower in
    // its place. Each line of the session's is said through the speaker, which keeps what was
    // said for a follower.
    const output = yield* makeHostOutput(stdoutSink());
    const speaker = yield* makeSessionSpeaker(output);
    const say = speaker.say;
    const cellKey =
      args.access.type === 'key' ? yield* readPassKey(args.access.publicKeyFile) : null;
    const spec: SessionHostSpec =
      args.agentRunFile === undefined
        ? args.spec
        : {
            ...args.spec,
            agentRun: yield* readAgentRunFile(
              args.agentRunFile,
              args.agentRunRelayTokensFile,
              args.spec.harness,
            ),
          };
    yield* folderMustExist(spec.cwd);
    // The follow socket's path is checked before any CLI starts: one the host cannot listen on
    // is a start failure.
    const followSocket = args.followSocket;
    if (followSocket !== undefined) {
      yield* prepareSocketPath(followSocket).pipe(
        Effect.mapError(followSocketRefused(followSocket)),
      );
    }
    yield* Effect.sync(() => process.stderr.write(`${folderWarning(spec.cwd)}\n`));
    const stateDir = args.stateDir ?? (yield* temporaryStateDir);
    // A session a cell started (a runner reads its lines) gives sandbox links: the agent's ask is
    // a `sandbox-link` line, which the runner reads; a `--dev` host has no runner to hear one.
    const served: { port: number | null } = { port: null };
    const links: SandboxLinkRequester | undefined =
      cellKey === null
        ? undefined
        : {
            hostPort: () => served.port,
            ask: (port) => say({ type: 'sandbox-link', port }),
          };
    const handle = yield* openSession(spec, { ...options, links }).pipe(
      Effect.provide(runtimeFor({ stateDir })),
    );
    const access = cellKey ?? (yield* devAccess(args.spec.sessionId));
    const listening = yield* listenSessionHost({
      port: args.port,
      host: args.bind,
      sessionId: args.spec.sessionId,
      publicKeyPem: access.publicKeyPem,
      dev: access.devPass !== null,
      runtime: handle,
    }).pipe(
      Effect.catchTag('HostListenError', (error) =>
        Effect.fail(
          new StartFailed({
            problem: `Cannot listen on ${args.bind}:${args.port}: ${innermostMessage(error.cause)}.`,
          }),
        ),
      ),
    );

    // Consola's MCP credentials name the port `/mcp` is served on, now known, and no link may
    // name it.
    served.port = listening.port;
    if (handle.mcp !== null) yield* handle.mcp.setPort(listening.port);
    const agentRun = handle.agentRun;

    // What `ready` says, read before it is written: a retitle after it is the report's to say.
    const said = { status: 'idle' as const, title: handle.snapshot().thread.title };
    yield* speaker.sayReady(listening.port, said);
    if (access.devPass !== null) {
      yield* say({
        type: 'dev-pass',
        pass: access.devPass.pass,
        expiresInSeconds: access.devPass.expiresInSeconds,
      });
    }
    // The session's record, for the runner to copy out: its `record-done` is printed as the
    // session stops, however it stops (this scope's close does it, before the thread closes), by
    // the printer printing then: stdout's, or the last follower's.
    const record = yield* followRecord({
      handle,
      sessionId: args.spec.sessionId,
      write: output.write,
      letGo: output.letGo,
    });
    // Followers, in a scope of their own, closed before the record's end however the session
    // ends: no takeover comes during it. A child of this scope, made after the record, so on a
    // signal or a failure it closes first.
    const followers = yield* Scope.fork(yield* Scope.Scope);
    if (followSocket !== undefined) {
      yield* listenForFollowers({
        socketPath: followSocket,
        speaker,
        output,
        followFrom: record.followFrom,
      }).pipe(Scope.provide(followers), Effect.mapError(followSocketRefused(followSocket)));
    }
    const reporting = yield* reportSession(handle, say, said).pipe(Effect.forkScoped);
    // An agent run: its report as it changes, and its prompt, which the host sends itself (past
    // the client command policy, `src/core/commandPolicy.ts`, which governs RPC clients alone).
    const reportingRun =
      agentRun === null ? null : yield* reportAgentRun(agentRun, say).pipe(Effect.forkScoped);
    if (agentRun !== null) {
      yield* agentRun.start.pipe(
        Effect.tapCause((cause) => Effect.logError('The agent run’s prompt was refused.', cause)),
        Effect.mapError(
          () => new StartFailed({ problem: 'The agent run could not send its prompt.' }),
        ),
      );
    }
    // Idle, or a thread whose snapshot would go stale (`ended`): the session fails, exit 1.
    yield* Effect.raceFirst(untilIdle(handle, listening, args.idleMinutes), handle.ended);
    yield* Fiber.interrupt(reporting);
    if (reportingRun !== null) yield* Fiber.interrupt(reportingRun);
    // No follower takes over from here: the record's end and the exit line go to the reader now.
    yield* Scope.close(followers, Exit.void);
    yield* record.done;
    // A reader that takes nothing holds the exit up this long at most; one let go, not at all.
    yield* say({ type: 'exit', reason: 'idle' }).pipe(
      Effect.timeoutOrElse({ duration: HOST_END_WRITE_WAIT, orElse: () => Effect.void }),
    );
  }).pipe(
    // However the session ends (idle, a failure, a signal), the forced exit is armed before
    // anything it started is closed, so a stop that hangs cannot keep the process alive.
    Effect.onExit(() => beginStopping),
    Effect.scoped,
  );

/**
 * `consola-host follow …`: `argv` and `CONSOLA_FOLLOW_FROM` read, then the session host's lines
 * followed from that point (`followSessionHost`), copied to stdout.
 */
export const followCommand = (
  argv: readonly string[],
  env: NodeJS.ProcessEnv = process.env,
): Effect.Effect<void, UsageError | FollowFailed> =>
  parseFollowArgs(argv, env).pipe(Effect.flatMap((args) => followSessionHost(args)));

/**
 * The host's command, by its word: `consola-host follow …` (`followCommand`), else
 * `consola-host session …`: `argv` parsed, then the session run over `runtimeFor`.
 */
export const sessionCommand = (
  argv: readonly string[],
  runtimeFor: RuntimeFor,
  options?: SessionOptions,
): Effect.Effect<
  void,
  | UsageError
  | StartFailed
  | FollowFailed
  | PassKeyInvalid
  | ThreadRuntime.ThreadRuntimeError
  | ThreadRuntime.ThreadStreamEnded
> =>
  argv[0] === 'follow'
    ? followCommand(argv)
    : parseSessionArgs(argv).pipe(Effect.flatMap((args) => runSession(args, runtimeFor, options)));

/**
 * How long the session may take to stop once it began to (a signal, a failure, or the idle exit
 * once its `exit` line is said) before the host gives up.
 */
export const SHUTDOWN_GRACE = Duration.seconds(15);

/** What stderr says when the host stops on a failure. */
const describeFailure = (cause: Cause.Cause<unknown>): string => {
  const error = Cause.squash(cause);
  if (Schema.is(UsageError)(error)) return `${error.message}\n\n${USAGE}`;
  if (
    Schema.is(StartFailed)(error) ||
    Schema.is(FollowFailed)(error) ||
    Schema.is(PassKeyInvalid)(error) ||
    Schema.is(ThreadRuntime.ThreadStreamEnded)(error)
  ) {
    return error.message;
  }
  return Cause.pretty(cause);
};

/**
 * Runs `program` as the host's process. Every Effect log goes to stderr. SIGTERM and SIGINT
 * interrupt it, which stops everything it started; then the process exits 0. It exits 0 when
 * `program` ends, and 1 with a message on stderr when it fails. Stopping, from a signal or once
 * `program` says it began to stop (`HostStopping`), may take `SHUTDOWN_GRACE`: past it the process
 * exits 1, saying the session did not stop in time.
 */
export const runHostProcess = <E>(program: Effect.Effect<void, E>): void => {
  let armed = false;
  // The process exits from `teardown` either way, so this timer never keeps it alive.
  const armForcedExit = () => {
    if (armed) return;
    armed = true;
    Effect.runFork(
      Effect.sleep(SHUTDOWN_GRACE).pipe(
        Effect.andThen(
          Effect.sync(() =>
            process.stderr.write('consola-host: the session did not stop in time.\n', () =>
              process.exit(1),
            ),
          ),
        ),
      ),
    );
  };
  process.once('SIGTERM', armForcedExit);
  process.once('SIGINT', armForcedExit);
  // A runner that goes away takes stderr's reader with it, as it takes stdout's (a local
  // sandbox's pipes are its runner's): a log written then meets a broken pipe, which with no
  // listener is an unhandled 'error' that ends the host. With this one the log is dropped.
  process.stderr.on('error', () => {});
  NodeRuntime.runMain(
    program.pipe(
      Effect.provideService(Logger.LogToStderr, true),
      Effect.provideService(HostStopping, Effect.sync(armForcedExit)),
    ),
    {
      disableErrorReporting: true,
      teardown: (exit) => {
        if (Exit.isSuccess(exit) || Cause.hasInterruptsOnly(exit.cause)) {
          process.exit(0);
          return;
        }
        process.stderr.write(`consola-host: ${describeFailure(exit.cause)}\n`, () =>
          process.exit(1),
        );
      },
    },
  );
};

/**
 * The host's process for `argv`: a session on the production runtime. `main.ts`, the bin, calls
 * it once it has loaded this module, its early signal handlers swapped for `runHostProcess`'s.
 */
export const main = (argv: readonly string[]): void => {
  runHostProcess(sessionCommand(argv, ThreadRuntime.layer));
};
