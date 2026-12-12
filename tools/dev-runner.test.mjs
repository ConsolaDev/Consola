import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  OLD_RUNNER_ENV,
  RUNNER_ENV,
  RUNNER_NEEDS_A_KEY,
  runnerArgs,
  runnerEnvFile,
  runnerSkipped,
} from './dev-runner.mjs';

const pool = {
  RUNNER_SECRET: 'x'.repeat(32),
  CONNECTION_SECRETS_KEY: `${'k'.repeat(43)}=`,
  RELAY_SECRET: 'r'.repeat(32),
  RELAY_URL: 'https://relay-dev.consola.dev',
  RELAY_INTERNAL_URL: 'http://127.0.0.1:3301',
};
const file = 'apps/cloud-api/.env';
const none = new Set();

test('the runner starts when the API runs the pool: RUNNER_SECRET, CONNECTION_SECRETS_KEY, relay settings and no RUNNER_WORKSPACE_ID', () => {
  assert.equal(runnerSkipped(pool, file, RUNNER_ENV, none, {}), null);
  assert.equal(
    runnerSkipped({ ...pool, RUNNER_WORKSPACE_ID: '' }, file, RUNNER_ENV, none, {}),
    null,
  );
});

test('--no-runner leaves it out', () => {
  assert.equal(
    runnerSkipped(pool, file, RUNNER_ENV, new Set(['--no-runner']), {}),
    'left out (--no-runner)',
  );
});

test('the runner stays out with no .env of its own, saying how to make one', () => {
  assert.equal(
    runnerSkipped(pool, file, null, none, {}),
    "skipped: no apps/runner/.env (copy its .env.example; in a worktree, pnpm link-env links the main checkout's)",
  );
});

test('the runner stays out when the API sets no RUNNER_SECRET', () => {
  assert.equal(
    runnerSkipped({ ...pool, RUNNER_SECRET: '' }, file, RUNNER_ENV, none, {}),
    'skipped: apps/cloud-api/.env sets no RUNNER_SECRET',
  );
});

test("the runner stays out while the API still sets RUNNER_WORKSPACE_ID, the socket's mode", () => {
  assert.equal(
    runnerSkipped(
      { ...pool, RUNNER_WORKSPACE_ID: 'workspace-sprocket' },
      file,
      RUNNER_ENV,
      none,
      {},
    ),
    'skipped: apps/cloud-api/.env still sets RUNNER_WORKSPACE_ID: remove it: the runner uses the shared pool now',
  );
});

test('the runner stays out when the API sets no CONNECTION_SECRETS_KEY, which the pool needs', () => {
  assert.match(
    runnerSkipped({ ...pool, CONNECTION_SECRETS_KEY: '' }, file, RUNNER_ENV, none, {}),
    /^skipped: apps\/cloud-api\/\.env sets no CONNECTION_SECRETS_KEY, which the shared pool opens each workspace's model key with/,
  );
});

test('the runner stays out when the API misses any relay setting, which the pool needs for session relay tokens', () => {
  assert.equal(
    runnerSkipped(
      { ...pool, RELAY_SECRET: '', RELAY_URL: '', RELAY_INTERNAL_URL: '' },
      file,
      RUNNER_ENV,
      none,
      {},
    ),
    'skipped: apps/cloud-api/.env sets no RELAY_SECRET, RELAY_URL, RELAY_INTERNAL_URL, which the shared pool needs for session relay tokens (set all three, see apps/relay/README.md)',
  );
  assert.match(
    runnerSkipped({ ...pool, RELAY_URL: '' }, file, RUNNER_ENV, none, {}),
    /^skipped: apps\/cloud-api\/\.env sets no RELAY_URL, which the shared pool needs for session relay tokens/,
  );
});

test('a setting exported in the shell counts as the API sees it: it wins over the file', () => {
  assert.equal(runnerSkipped({}, file, RUNNER_ENV, none, pool), null);
  assert.match(
    runnerSkipped(pool, file, RUNNER_ENV, none, { RUNNER_WORKSPACE_ID: 'workspace-sprocket' }),
    /still sets RUNNER_WORKSPACE_ID/,
  );
});

test("the runner reads its own .env, else the host's old one, else none", () => {
  assert.equal(
    runnerEnvFile(() => true),
    RUNNER_ENV,
  );
  assert.equal(
    runnerEnvFile((path) => path === OLD_RUNNER_ENV),
    OLD_RUNNER_ENV,
  );
  assert.equal(
    runnerEnvFile(() => false),
    null,
  );
});

test("the runner loads the tracing entry, calls the API's address on loopback, and names no runner id", () => {
  assert.deepEqual(runnerArgs(RUNNER_ENV, '3100'), [
    '--env-file=apps/runner/.env',
    '--import',
    './packages/logging/dist/instrument.js',
    'apps/runner/src/main.ts',
    '--api-url',
    'http://127.0.0.1:3100',
  ]);
  assert.equal(runnerArgs(RUNNER_ENV, '3100').includes('--runner-id'), false);
  assert.equal(runnerArgs(RUNNER_ENV, '3100').includes('--cell-url'), false);
});

test('the line said as the runner starts names a model key for each harness, and GitHub', () => {
  assert.match(RUNNER_NEEDS_A_KEY, /Settings › Model keys/);
  // A key for the harness a session runs on, whichever it is: not Anthropic's alone.
  assert.match(RUNNER_NEEDS_A_KEY, /model key for its harness/);
  assert.doesNotMatch(RUNNER_NEEDS_A_KEY, /Anthropic/);
  // A session on a repository needs the workspace's GitHub connected.
  assert.match(RUNNER_NEEDS_A_KEY, /GitHub connected/);
});
