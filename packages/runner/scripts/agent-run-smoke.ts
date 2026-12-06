// @effect-diagnostics nodeBuiltinImport:off - A tool a person runs: it plays the cell on loopback.
// @effect-diagnostics globalDate:off - It stamps its lines and passes with the wall clock.
// @effect-diagnostics globalTimers:off - Plain Node, no Effect: its timers are Node's.
/**
 * Plays the cell for one agent run, against the real runner, from the repository's root:
 *
 *   node --env-file=packages/runner/.env packages/runner/scripts/agent-run-smoke.ts \
 *     --repository <owner/name> --agent-run <file.json> [--harness claude] [--timeout-minutes 45]
 *
 * It listens on a free loopback port as the cell's runner routes (`src/testing/standInCell.ts`:
 * the seven calls of the shared pool, the bearer `CONSOLA_RUNNER_SECRET`), starts the runner
 * (`consola-runner --api-url http://127.0.0.1:<port>`) against it, and offers it one session's
 * start carrying the agent run read from the file (`readAgentRun`), with a fresh session id and a
 * fresh Ed25519 key, whose private half signs the passes it prints. The session's claim brings the
 * harness's key and a git token for the repository, which this tool reads from its own environment
 * (`ANTHROPIC_API_KEY` for claude, `OPENAI_API_KEY` for codex, and `GIT_TOKEN`: lines of the
 * `.env` the runner itself never reads), as cloud-api's claim brings the workspace's; the runner's
 * environment gets none of them. Each update is one line on stdout; once the session runs, the
 * host's socket address, the session's id and a fresh pass, for a client to watch the chat with,
 * again every four minutes (a pass lives five) and on SIGUSR1. On the run's `done` or `failed`,
 * the session's end, the timeout or Ctrl-C it asks the runner to stop the session, waits for its
 * end, stops the runner (SIGTERM) and exits: 0 for `done`, 1 otherwise. What it prints is scrubbed
 * of the runner's secrets (`RUNNER_SECRET_VARIABLES`), the key and the token; a pass is printed on
 * purpose.
 */
import { spawn } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import { generateKeyPairSync, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import {
  HARNESSES,
  isModelKey,
  isRepository,
  PASS_MAX_LIFETIME_SECONDS,
  PASS_TYPE,
  passClaims,
  readAgentRun,
} from '@consola/runner-protocol';
import type {
  AgentRun,
  AgentRunReport,
  Harness,
  SessionStart,
  SessionUpdate,
} from '@consola/runner-protocol';
import { SignJWT } from 'jose';
import {
  HARNESS_API_KEYS,
  NO_LONGER_READ,
  scrubSecrets,
  secretValuesOf,
} from '../src/core/runnerDecisions.ts';
import { StandInCell } from '../src/testing/standInCell.ts';

const PACKAGE = join(import.meta.dirname, '..');
const RUNNER_ID = 'agent-run-smoke';
/** A fresh pass this often: a pass lives `PASS_MAX_LIFETIME_SECONDS` (five minutes). */
const PASS_EVERY_MS = 4 * 60 * 1000;
/** How long the session's end may take after the cell's stop, and the runner's after SIGTERM. */
const STOP_WAIT_MS = 60_000;
const RUNNER_EXIT_WAIT_MS = 20_000;

const USAGE = `node --env-file=packages/runner/.env packages/runner/scripts/agent-run-smoke.ts \\
  --repository <owner/name> --agent-run <file.json> [--harness claude] [--timeout-minutes 45]`;

const secrets = secretValuesOf(process.env);
const say = (text: string) => process.stdout.write(`${scrubSecrets(text, secrets)}\n`);
const note = (text: string) =>
  process.stderr.write(`agent-run-smoke: ${scrubSecrets(text, secrets)}\n`);
const refuse = (problem: string): never => {
  note(problem);
  process.stderr.write(`usage: ${USAGE}\n`);
  process.exit(2);
};
const time = () => new Date().toISOString().slice(11, 19);

const { values } = (() => {
  try {
    return parseArgs({
      args: process.argv.slice(2),
      strict: true,
      options: {
        repository: { type: 'string' },
        'agent-run': { type: 'string' },
        harness: { type: 'string', default: 'claude' },
        'timeout-minutes': { type: 'string', default: '45' },
        // Undocumented: another runner's entry, `src/testing/localRunner.ts` to try this tool.
        runner: { type: 'string' },
      },
    });
  } catch (error) {
    return refuse(error instanceof Error ? error.message : String(error));
  }
})();

const repository = isRepository(values.repository)
  ? values.repository
  : refuse('--repository must be owner/name.');
const harness: Harness =
  HARNESSES.find((each) => each === values.harness) ??
  refuse(`--harness must be one of ${HARNESSES.join(', ')}.`);
const timeoutMinutes = Number(values['timeout-minutes']);
if (!Number.isFinite(timeoutMinutes) || timeoutMinutes <= 0) {
  refuse('--timeout-minutes must be a number of minutes above 0.');
}
const runFile = values['agent-run'] ?? refuse('--agent-run is required.');
const agentRun: AgentRun = (() => {
  let json: unknown;
  try {
    json = JSON.parse(readFileSync(runFile, 'utf8'));
  } catch (error) {
    return refuse(
      `${runFile} is not a JSON file: ${error instanceof Error ? error.message : error}`,
    );
  }
  const read = readAgentRun(json);
  return read.ok ? read.value : refuse(`${runFile} is not an agent run: ${read.reason}`);
})();
const secret = process.env.CONSOLA_RUNNER_SECRET ?? '';
if (secret === '') refuse('CONSOLA_RUNNER_SECRET is not set: the runner and this cell share it.');
const keyVariable = HARNESS_API_KEYS[harness];
const modelKey = process.env[keyVariable] ?? '';
if (!isModelKey(modelKey)) {
  refuse(`${keyVariable} is not set to a key: the session's claim brings it to the runner.`);
}
const gitToken = process.env.GIT_TOKEN ?? '';
if (gitToken === '') {
  refuse(`GIT_TOKEN is not set: the session's claim brings a token for ${repository}.`);
}
secrets.push(modelKey, gitToken);
const runnerEntry = resolve(values.runner ?? join(PACKAGE, 'src', 'main.ts'));

const sessionId = `agent-run-smoke-${randomUUID()}`;
const keys = generateKeyPairSync('ed25519');
const passPublicKeyPem = keys.publicKey.export({ type: 'spki', format: 'pem' }).toString();

/** A pass for the session, signed as the cell's `passSigner` signs one. */
const signPass = async (): Promise<string> => {
  const claims = passClaims({
    personId: 'agent-run-smoke',
    workspaceId: 'agent-run-smoke',
    sessionId,
    issuedAt: Math.floor(Date.now() / 1000),
    lifetimeSeconds: PASS_MAX_LIFETIME_SECONDS,
  });
  return new SignJWT({ ...claims })
    .setProtectedHeader({ alg: 'EdDSA', typ: PASS_TYPE })
    .sign(keys.privateKey);
};

/** The session's host as a client dials it: its address, over ws: or wss:. */
const socketAddressOf = (hostUrl: string): string => hostUrl.replace(/^http/, 'ws');

let hostUrl: string | null = null;
const printWatchUrl = async () => {
  if (hostUrl === null) return;
  const pass = await signPass();
  say(
    `[${time()}] watch (pass for 5 minutes): host ${socketAddressOf(hostUrl)} session ${sessionId} pass ${pass}`,
  );
};

const describeReport = (report: AgentRunReport): string => {
  const agents = (report.agents ?? []).map(
    (agent) =>
      `${agent.agent}(${agent.id}) ${agent.status}${agent.summary === undefined ? '' : `: ${oneLine(agent.summary, 120)}`}`,
  );
  return `agent run ${report.state}${agents.length === 0 ? '' : `; agents: ${agents.join(', ')}`}`;
};

const oneLine = (text: string, max: number): string => {
  const line = text.replaceAll(/\s+/g, ' ').trim();
  return line.length <= max ? line : `${line.slice(0, max - 1)}…`;
};

/** One readable line (or a few, for a run's last summary) per update. */
const printUpdate = (update: SessionUpdate, sandboxId: string | undefined) => {
  const parts: string[] = [];
  if (sandboxId !== undefined) parts.push(`in sandbox ${sandboxId}`);
  if (update.status !== undefined) parts.push(`status ${update.status}`);
  if (update.hostUrl !== undefined) parts.push(`at ${update.hostUrl}`);
  if (update.title !== undefined) parts.push(`title "${update.title}"`);
  if (update.error !== undefined) parts.push(`error: ${update.error}`);
  if (update.agentRun !== undefined) parts.push(describeReport(update.agentRun));
  say(`[${time()}] ${parts.join(' | ') || '(an empty update)'}`);
  const report = update.agentRun;
  if (report !== undefined && (report.state === 'done' || report.state === 'failed')) {
    say(`--- summary (${report.state}) ---`);
    say(report.summary ?? '(no summary)');
    for (const agent of report.agents ?? []) {
      if (agent.summary !== undefined) {
        say(`--- ${agent.agent} (${agent.id}, ${agent.status}) ---\n${agent.summary}`);
      }
    }
    say('---');
  }
};

// The cell: one runner, admitted with the shared secret, offered one session.
const cell = new StandInCell({ token: secret });
const apiUrl = await cell.listen();

const start: SessionStart = {
  type: 'session.start',
  sessionId,
  workspaceId: 'agent-run-smoke',
  repository,
  harness,
  passPublicKeyPem,
  agentRun,
};
let started = false;
/** Set once the session's end is heard (`stopped` or `failed`). */
let ended: { status: string; error?: string } | null = null;
const endListeners: Array<() => void> = [];
const heardEnd = (end: { status: string; error?: string }) => {
  if (ended !== null) return;
  ended = end;
  for (const listener of endListeners.splice(0)) listener();
};
let finishing = false;

cell.onCall((call) => {
  if (call.route === 'claim' && call.sessionId === sessionId) started = true;
  // A record's batch or seal is acknowledged by the stand-in, which keeps no record.
  if (call.route !== 'update' || call.sessionId !== sessionId) return;
  const update = call.call.update;
  printUpdate(update, call.call.sandboxId);
  if (update.status === 'running' && update.hostUrl !== undefined) {
    const first = hostUrl === null;
    hostUrl = update.hostUrl;
    if (first) void printWatchUrl();
  }
  if (update.status === 'stopped' || update.status === 'failed') {
    heardEnd(
      update.error === undefined
        ? { status: update.status }
        : { status: update.status, error: update.error },
    );
    void finish(`the session ${update.status}`, 1);
    return;
  }
  const state = update.agentRun?.state;
  if (state === 'done') void finish('the agent run is done', 0);
  if (state === 'failed') void finish('the agent run failed', 1);
});

note(`starting session ${sessionId} (${harness}, ${repository}, agent ${agentRun.agent})`);
cell.offerStart({
  start,
  modelKey,
  gitToken: {
    token: gitToken,
    // Past this tool's timeout: the stand-in brings no fresh token on a renewal.
    expiresAt: Math.floor(Date.now() / 1000) + Math.ceil(timeoutMinutes + 60) * 60,
  },
});

/** The runner's environment: this one's, but for what only a claim may bring it. */
const runnerEnv: NodeJS.ProcessEnv = { ...process.env };
for (const name of NO_LONGER_READ) delete runnerEnv[name];

note(`listening as the cell at ${apiUrl}; starting the runner (${runnerEntry})`);
const runner: ChildProcess = spawn(
  process.execPath,
  [
    runnerEntry,
    '--api-url',
    apiUrl,
    '--runner-id',
    RUNNER_ID,
    '--harnesses',
    harness,
    // A backstop: the sandbox's own cap, a few minutes past this tool's timeout.
    '--max-session-minutes',
    String(Math.ceil(timeoutMinutes) + 5),
  ],
  { env: runnerEnv, stdio: ['ignore', 'inherit', 'inherit'] },
);
let runnerExited = false;
const runnerExit = new Promise<number | null>((exited) =>
  runner.once('exit', (code) => {
    runnerExited = true;
    exited(code);
    if (!finishing) void finish(`the runner exited (${code ?? 'signal'})`, 1);
  }),
);

const within = <A>(promise: Promise<A>, ms: number): Promise<A | 'late'> =>
  Promise.race([promise, new Promise<'late'>((late) => setTimeout(() => late('late'), ms))]);

/** Stops the session (unless it ended), then the runner, then exits with `code`. */
async function finish(why: string, code: number): Promise<void> {
  if (finishing) return;
  finishing = true;
  note(`${why}; stopping`);
  if (started && ended === null) {
    cell.stop(sessionId);
    const heard = await within(new Promise<void>((done) => endListeners.push(done)), STOP_WAIT_MS);
    if (heard === 'late') note(`the session did not end within ${STOP_WAIT_MS / 1000} s`);
  }
  if (!runnerExited) {
    runner.kill('SIGTERM');
    if ((await within(runnerExit, RUNNER_EXIT_WAIT_MS)) === 'late') {
      note('the runner did not stop in time; killing it');
      runner.kill('SIGKILL');
      await runnerExit;
    }
  }
  await cell.close();
  process.exit(code);
}

const passTimer = setInterval(() => void printWatchUrl(), PASS_EVERY_MS);
passTimer.unref();
setTimeout(
  () => void finish(`no end within ${timeoutMinutes} minutes`, 1),
  timeoutMinutes * 60 * 1000,
).unref();
process.on('SIGUSR1', () => void printWatchUrl());
process.on('SIGINT', () => void finish('interrupted', 1));
process.on('SIGTERM', () => void finish('terminated', 1));
