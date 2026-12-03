// Starts all of Consola Cloud on this machine, for local development, in one terminal:
//
//   pnpm dev:cloud:all                    everything below
//   pnpm dev:cloud:all --no-runner        leave the runner out
//   pnpm dev:cloud:all --no-tunnel        leave the tunnel out
//   pnpm dev:cloud:all --no-relay         leave the relay out
//
//   api     apps/cloud-api on 127.0.0.1:3100, restarting on every edit (tsx watch). It is always on
//           127.0.0.1 here, whatever API_HOST says, since everything below looks for it there
//   web     apps/cloud-web on http://localhost:5175 (Vite)
//   gateway apps/session-gateway on the port of the API's SESSION_GATEWAY_URL (3200), restarting
//           on every edit: only when apps/cloud-api/.env sets GATEWAY_SECRET and
//           SESSION_GATEWAY_URL. Its settings come from that .env (the public half of
//           PASS_PRIVATE_KEY, never the private one), so it needs no .env of its own
//   runner  `consola-runner` (packages/runner), once the API answers: only when
//           packages/runner/.env exists and apps/cloud-api/.env sets RUNNER_SECRET (a runner's
//           .env still at packages/host/.env, where it lived before the runner was a package of
//           its own, is read there, with a line saying to move it)
//   relay   apps/relay on 3300 (the run door) and 3301 (the internal door), restarting on every
//           edit: only when apps/cloud-api/.env sets RELAY_SECRET, RELAY_URL and
//           RELAY_INTERNAL_URL. Its settings come from that .env, so it needs no .env of its own
//   tunnel  the Cloudflare tunnel that brings GitHub's and Slack's hooks to the API: only when
//           apps/cloud-api/.env sets CLOUDFLARE_TUNNEL_TOKEN and no cloudflared tunnel is
//           running already (one started by hand is left alone)
//
// The gateway and the relay listen on 127.0.0.1, or where a HOST in their own .env says (the
// relay's INTERNAL_HOST too), never where the shell's HOST does.
//
// It builds the workspace packages they load first (Turborepo's cache makes that quick after
// the first time). Each line is labelled with the process it came from. Ctrl+C stops everything
// it started; a second Ctrl+C kills what is left. Secrets are read from the .env files and never
// printed: the tunnel's token reaches cloudflared in its environment, never on its command line.
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { parseEnv } from 'node:util';
import { listenHost, relayEnv, relaySkipped } from './dev-relay.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const API_ENV = 'apps/cloud-api/.env';
const GATEWAY_ENV = 'apps/session-gateway/.env';
const RELAY_ENV = 'apps/relay/.env';
const RUNNER_ENV = 'packages/runner/.env';
/** Where the runner's .env lived while the runner was a command of the host's. */
const OLD_RUNNER_ENV = 'packages/host/.env';
const runnerEnvFile = existsSync(`${ROOT}/${RUNNER_ENV}`)
  ? RUNNER_ENV
  : existsSync(`${ROOT}/${OLD_RUNNER_ENV}`)
    ? OLD_RUNNER_ENV
    : null;

const flags = new Set(process.argv.slice(2));
const apiEnv = readEnv(API_ENV);
const port = apiEnv.PORT || '3100';

// ── Output ──────────────────────────────────────────────────────────────────────────────────

const useColor = process.stdout.isTTY;
const COLORS = { dev: 90, api: 36, web: 35, gateway: 32, runner: 33, tunnel: 34, relay: 95 };

function log(name, line) {
  const label = `[${name}]`.padEnd(9);
  const painted = useColor ? `\u001b[${COLORS[name]}m${label}\u001b[0m` : label;
  process.stdout.write(`${painted}${line}\n`);
}

const say = (line) => log('dev', line);

// ── What runs ───────────────────────────────────────────────────────────────────────────────

function readEnv(path) {
  const file = `${ROOT}/${path}`;
  return existsSync(file) ? parseEnv(readFileSync(file, 'utf8')) : {};
}

/** Why the runner stays out, or null when it starts. */
function runnerSkipped() {
  if (flags.has('--no-runner')) return 'left out (--no-runner)';
  if (runnerEnvFile === null) {
    // A worktree links the main checkout's .env files (pnpm link-env): a link to a .env that has
    // moved there reads as none, and linking again picks up its new place.
    return `skipped: no ${RUNNER_ENV} (copy its .env.example; in a worktree, pnpm link-env links the main checkout's)`;
  }
  if (!apiEnv.RUNNER_SECRET) return `skipped: ${API_ENV} sets no RUNNER_SECRET`;
  return null;
}

/** Why the gateway stays out, or null when it starts. */
function gatewaySkipped() {
  if (!apiEnv.GATEWAY_SECRET || !apiEnv.SESSION_GATEWAY_URL) {
    return `skipped: ${API_ENV} sets no GATEWAY_SECRET and SESSION_GATEWAY_URL (passes name sandboxes' own addresses)`;
  }
  if (!apiEnv.PASS_PRIVATE_KEY) return `skipped: ${API_ENV} sets no PASS_PRIVATE_KEY`;
  return null;
}

/**
 * The gateway's environment, from the API's .env: its secret, where sessions are reached, where
 * the API is, and the public half of the pass key alone (its "d" left out).
 */
function gatewayEnv() {
  let publicKey = '';
  try {
    const { kty, crv, x } = JSON.parse(apiEnv.PASS_PRIVATE_KEY);
    publicKey = JSON.stringify({ kty, crv, x });
  } catch {
    // The gateway names the problem as it starts; nothing here quotes the key.
  }
  const template = apiEnv.SESSION_GATEWAY_URL;
  let gatewayPort = '3200';
  try {
    gatewayPort = new URL(template.replace('{session}', 's')).port || '3200';
  } catch {
    // Likewise.
  }
  return {
    GATEWAY_SECRET: apiEnv.GATEWAY_SECRET,
    SESSION_GATEWAY_URL: template,
    API_URL: `http://127.0.0.1:${port}`,
    PASS_PUBLIC_KEY: publicKey,
    HOST: listenHost(readEnv(GATEWAY_ENV), 'HOST'),
    PORT: gatewayPort,
    // Saved MCP app documents, each session's on an origin of its own, framed by the web app
    // alone: both or neither, as the API sets APP_DOCUMENTS_URL.
    ...(apiEnv.APP_DOCUMENTS_URL
      ? { APP_DOCUMENTS_URL: apiEnv.APP_DOCUMENTS_URL, WEB_URL: apiEnv.PUBLIC_URL ?? '' }
      : {}),
    // Sandbox links (42.49, CON-217), each on an origin of its own, a visit with no cookie sent
    // to the web app to be granted one: as the API sets SANDBOX_LINKS_URL.
    ...(apiEnv.SANDBOX_LINKS_URL
      ? { SANDBOX_LINKS_URL: apiEnv.SANDBOX_LINKS_URL, WEB_URL: apiEnv.PUBLIC_URL ?? '' }
      : {}),
  };
}

/** Why the tunnel stays out, or null when it starts. */
function tunnelSkipped() {
  if (flags.has('--no-tunnel')) return 'left out (--no-tunnel)';
  if (!apiEnv.CLOUDFLARE_TUNNEL_TOKEN) return `skipped: ${API_ENV} sets no CLOUDFLARE_TUNNEL_TOKEN`;
  if (spawnSync('cloudflared', ['--version']).error) {
    return 'skipped: cloudflared is not installed (brew install cloudflared)';
  }
  const running = spawnSync('pgrep', ['-f', 'cloudflared tunnel'], { encoding: 'utf8' });
  if (running.status === 0) {
    return `already running (pid ${running.stdout.trim().split('\n').join(', ')}), left alone`;
  }
  return null;
}

// ── Processes ───────────────────────────────────────────────────────────────────────────────

const children = new Map();
let stopping = false;
let exitCode = 0;

/**
 * Starts `command` in a process group of its own, so stopping it stops everything it started
 * (pnpm, then tsx, then node). When an `essential` one ends by itself, everything stops.
 */
function start(name, command, args, { env = {}, essential = false } = {}) {
  const childEnv = { ...process.env, ...env };
  // Piped output loses colour unless asked for.
  if (useColor) childEnv.FORCE_COLOR = '1';
  const child = spawn(command, args, {
    cwd: ROOT,
    detached: true,
    stdio: ['ignore', 'pipe', 'pipe'],
    env: childEnv,
  });
  children.set(name, child);
  for (const stream of [child.stdout, child.stderr]) {
    createInterface({ input: stream }).on('line', (line) => log(name, line));
  }
  child.on('error', (error) => log(name, `could not start: ${error.message}`));
  child.on('close', (code, signal) => {
    children.delete(name);
    if (stopping) {
      if (children.size === 0) process.exit(exitCode);
      return;
    }
    log(name, `exited (${signal ?? `code ${code}`})`);
    if (essential) stop(code || 1);
  });
}

function signalAll(signal) {
  for (const child of children.values()) {
    try {
      process.kill(-child.pid, signal);
    } catch {
      // Its group is gone already.
    }
  }
}

function stop(code = 0) {
  if (stopping) {
    say('killing what is left');
    signalAll('SIGKILL');
    process.exit(code);
  }
  stopping = true;
  exitCode = code;
  if (children.size === 0) process.exit(code);
  say('stopping…');
  signalAll('SIGTERM');
  setTimeout(() => stop(code), 10_000).unref();
}

async function apiAnswers() {
  const url = `http://127.0.0.1:${port}/api/health`;
  for (let tries = 0; tries < 120 && !stopping; tries++) {
    try {
      if ((await fetch(url)).ok) return true;
    } catch {
      // Not listening yet.
    }
    await new Promise((resolve) => setTimeout(resolve, 1000));
  }
  return false;
}

// ── Start ───────────────────────────────────────────────────────────────────────────────────

if (!existsSync(`${ROOT}/${API_ENV}`)) {
  say(`no ${API_ENV}: copy apps/cloud-api/.env.example and fill it in (apps/cloud-api/README.md)`);
  process.exit(1);
}

const runnerWhy = runnerSkipped();
const tunnelWhy = tunnelSkipped();
const gatewayWhy = gatewaySkipped();
const relayWhy = relaySkipped(apiEnv, API_ENV, flags);

say('building the packages the apps load…');
const build = spawnSync(
  'pnpm',
  [
    'exec',
    'turbo',
    'run',
    'build',
    '--filter=@consola/cloud-api^...',
    '--filter=@consola/cloud-web^...',
    ...(gatewayWhy ? [] : ['--filter=@consola/session-gateway^...']),
    ...(runnerWhy ? [] : ['--filter=@consola/runner^...']),
    ...(relayWhy ? [] : ['--filter=@consola/relay^...']),
    '--output-logs=errors-only',
  ],
  { cwd: ROOT, stdio: 'inherit' },
);
if (build.status !== 0) process.exit(build.status ?? 1);

process.on('SIGINT', () => stop(0));
process.on('SIGTERM', () => stop(0));
process.on('exit', () => signalAll('SIGKILL'));

say(`web     http://localhost:5175`);
say(`api     http://127.0.0.1:${port}`);
say(`gateway ${gatewayWhy ?? `${apiEnv.SESSION_GATEWAY_URL} (each session at its own address)`}`);
say(`relay   ${relayWhy ?? 'http://127.0.0.1:3300 (run door), 3301 (internal door)'}`);
say(`runner  ${runnerWhy ?? 'starts once the API answers'}`);
if (!runnerWhy && runnerEnvFile === OLD_RUNNER_ENV) {
  say(
    `runner  reads ${OLD_RUNNER_ENV}: move it to ${RUNNER_ENV}, where the runner's settings live now`,
  );
}
say(`tunnel  ${tunnelWhy ?? `starting (${apiEnv.CLOUDFLARE_TUNNEL_HOSTNAME || 'named tunnel'})`}`);

start('api', 'pnpm', ['--filter', '@consola/cloud-api', 'run', 'dev'], {
  essential: true,
  // Over the .env's, which the API's loader never lets replace a variable that is set.
  env: { API_HOST: '127.0.0.1' },
});
start('web', 'pnpm', ['--filter', '@consola/cloud-web', 'run', 'dev'], { essential: true });

if (!gatewayWhy) {
  start('gateway', 'pnpm', ['--filter', '@consola/session-gateway', 'run', 'dev'], {
    env: gatewayEnv(),
  });
}

if (!relayWhy) {
  start('relay', 'pnpm', ['--filter', '@consola/relay', 'run', 'dev'], {
    env: relayEnv(apiEnv, port, process.env, readEnv(RELAY_ENV)),
  });
}

if (!tunnelWhy) {
  start('tunnel', 'cloudflared', ['tunnel', '--no-autoupdate', '--grace-period', '2s', 'run'], {
    env: { TUNNEL_TOKEN: apiEnv.CLOUDFLARE_TUNNEL_TOKEN },
  });
}

if (!runnerWhy) {
  if (await apiAnswers()) {
    start('runner', process.execPath, [
      `--env-file=${runnerEnvFile}`,
      'packages/runner/src/main.ts',
      '--cell-url',
      `ws://127.0.0.1:${port}/api/runner`,
      '--runner-id',
      'demo-runner',
    ]);
  } else if (!stopping) {
    say(`the API never answered on ${port}/api/health, so the runner was not started`);
  }
}
