// The runner's part of `pnpm dev:cloud:all` (tools/dev-cloud.mjs): whether it starts, and how.
// Pure, so tools/dev-runner.test.mjs can check both without starting anything.
//
// The runner serves the shared pool ("Cloud · Design: Shared runner pools",
// https://linear.app/consola/document/cloud-design-shared-runner-pools-fb3d4614cc38): it calls the
// API's runner routes with the pool's token, and each session's claim carries a session relay
// token rather than raw credentials, so the API must run the pool (no RUNNER_WORKSPACE_ID), hold
// CONNECTION_SECRETS_KEY (to open a workspace's sealed model key for the relay), and configure the
// relay (RELAY_SECRET, RELAY_URL, RELAY_INTERNAL_URL).
import { effectiveEnv, RELAY_SETTINGS } from './dev-relay.mjs';

/** Where the runner's settings live. */
export const RUNNER_ENV = 'apps/runner/.env';
/** Where the runner's .env lived while the runner was a command of the host's. */
export const OLD_RUNNER_ENV = 'packages/host/.env';

/**
 * What dev:cloud:all says once the runner is to start: what a workspace needs before its sessions
 * start, since the pool offers a harness only with the workspace's key for it, and a repository
 * only from the workspace's GitHub installation.
 */
export const RUNNER_NEEDS_A_KEY =
  'each workspace needs a model key for its harness in Settings › Model keys, and GitHub connected for a session on a repository';

/**
 * The runner's .env file, relative to the repository's root: its own, else the one it had under
 * the host, else null. `exists` says whether a path relative to the root is there.
 */
export function runnerEnvFile(exists) {
  if (exists(RUNNER_ENV)) return RUNNER_ENV;
  if (exists(OLD_RUNNER_ENV)) return OLD_RUNNER_ENV;
  return null;
}

/**
 * Why the runner stays out, or null when it starts. `apiEnv` is apps/cloud-api/.env (the file
 * `apiEnvFile` names), read under the shell's environment, as the API reads it; `envFile` is
 * `runnerEnvFile`'s answer.
 */
export function runnerSkipped(apiEnv, apiEnvFile, envFile, flags, shellEnv = process.env) {
  if (flags.has('--no-runner')) return 'left out (--no-runner)';
  if (envFile === null) {
    // A worktree links the main checkout's .env files (pnpm link-env): a link to a .env that has
    // moved there reads as none, and linking again picks up its new place.
    return `skipped: no ${RUNNER_ENV} (copy its .env.example; in a worktree, pnpm link-env links the main checkout's)`;
  }
  const env = effectiveEnv(apiEnv, shellEnv);
  if (!env.RUNNER_SECRET) return `skipped: ${apiEnvFile} sets no RUNNER_SECRET`;
  if (env.RUNNER_WORKSPACE_ID) {
    return `skipped: ${apiEnvFile} still sets RUNNER_WORKSPACE_ID: remove it: the runner uses the shared pool now`;
  }
  if (!env.CONNECTION_SECRETS_KEY) {
    return `skipped: ${apiEnvFile} sets no CONNECTION_SECRETS_KEY, which the shared pool opens each workspace's model key with (pnpm --filter @consola/cloud-api secrets-key:generate makes one)`;
  }
  const missingRelay = RELAY_SETTINGS.filter((n) => !env[n]);
  if (missingRelay.length > 0) {
    return `skipped: ${apiEnvFile} sets no ${missingRelay.join(', ')}, which the shared pool needs for session relay tokens (set all three, see apps/relay/README.md)`;
  }
  return null;
}

/**
 * The runner's arguments to node: its .env, @consola/logging's tracing entry (as the runner's
 * `start` script loads it; by path, since node resolves `--import` from the root, which does not
 * depend on the package), its bin, and the API on loopback, whose runner routes it calls. No
 * --runner-id: it names itself, and need not keep one name across restarts.
 */
export function runnerArgs(envFile, apiPort) {
  return [
    `--env-file=${envFile}`,
    '--import',
    './packages/logging/dist/instrument.js',
    'apps/runner/src/main.ts',
    '--api-url',
    `http://127.0.0.1:${apiPort}`,
  ];
}
