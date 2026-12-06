import assert from 'node:assert/strict';
import { test } from 'node:test';
import { listenHost, relayEnv, relaySkipped } from './dev-relay.mjs';

const all = {
  RELAY_SECRET: 'x'.repeat(32),
  RELAY_URL: 'https://relay-dev.consola.dev',
  RELAY_INTERNAL_URL: 'http://127.0.0.1:3301',
};
const file = 'apps/cloud-api/.env';

test('the relay starts when the API sets all three of its settings', () => {
  assert.equal(relaySkipped(all, file, new Set(), {}), null);
});

test('the relay stays out, naming what is missing, when any of the three is not set', () => {
  assert.equal(
    relaySkipped({}, file, new Set(), {}),
    'skipped: apps/cloud-api/.env sets no RELAY_SECRET, RELAY_URL, RELAY_INTERNAL_URL (set all three, see apps/relay/README.md)',
  );
  assert.match(
    relaySkipped({ ...all, RELAY_URL: '' }, file, new Set(), {}),
    /sets no RELAY_URL \(/,
  );
});

test('--no-relay leaves it out', () => {
  assert.equal(relaySkipped(all, file, new Set(['--no-relay']), {}), 'left out (--no-relay)');
});

test("the relay's environment names the API's port, its own two doors and the secret", () => {
  assert.deepEqual(relayEnv(all, '3100', {}), {
    RELAY_SECRET: all.RELAY_SECRET,
    API_URL: 'http://127.0.0.1:3100',
    HOST: '127.0.0.1',
    RUN_PORT: '3300',
    INTERNAL_HOST: '127.0.0.1',
    INTERNAL_PORT: '3301',
    RELAY_ALLOW_LOOPBACK: 'false',
  });
});

test("RELAY_ALLOW_LOOPBACK goes through as the API's file has it", () => {
  assert.equal(
    relayEnv({ ...all, RELAY_ALLOW_LOOPBACK: 'true' }, '3100', {}).RELAY_ALLOW_LOOPBACK,
    'true',
  );
});

test('a setting exported in the shell counts as the API sees it: it wins over the file', () => {
  assert.equal(relaySkipped({}, file, new Set(), all), null);
  const shell = { RELAY_SECRET: 'y'.repeat(32), RELAY_ALLOW_LOOPBACK: 'true' };
  const env = relayEnv(all, '3100', shell);
  assert.equal(env.RELAY_SECRET, shell.RELAY_SECRET);
  assert.equal(env.RELAY_ALLOW_LOOPBACK, 'true');
});

test('an empty RELAY_ALLOW_LOOPBACK is false', () => {
  assert.equal(
    relayEnv({ ...all, RELAY_ALLOW_LOOPBACK: '' }, '3100', {}).RELAY_ALLOW_LOOPBACK,
    'false',
  );
});

test("the relay listens where its own .env says, never where the shell's HOST does", () => {
  const shell = { HOST: 'x86_64-apple-darwin13.4.0', INTERNAL_HOST: '10.1.2.3' };
  const env = relayEnv({ ...all, HOST: '10.1.2.4' }, '3100', shell, {});
  assert.deepEqual([env.HOST, env.INTERNAL_HOST], ['127.0.0.1', '127.0.0.1']);
  const own = relayEnv(all, '3100', shell, { HOST: '0.0.0.0', INTERNAL_HOST: '::1' });
  assert.deepEqual([own.HOST, own.INTERNAL_HOST], ['0.0.0.0', '::1']);
  assert.equal(listenHost({ HOST: '' }, 'HOST'), '127.0.0.1');
});
