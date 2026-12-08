import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { createPrivateKey, createPublicKey } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { parseEnv } from 'node:util';
import { composeEnv, SHELL_ONLY } from './compose-env.mjs';

const SCRIPT = fileURLToPath(new URL('./compose-env.mjs', import.meta.url));
const COMPOSE = readFileSync(new URL('../compose.yaml', import.meta.url), 'utf8');

/** The variables compose.yaml reads from its .env: every `${NAME…}` in it. */
const composeReads = new Set([...COMPOSE.matchAll(/\$\{([A-Z0-9_]+)/g)].map((m) => m[1]));

/** The variables a file names, set (`NAME=`) or left for the person to set (`# NAME=`). */
const named = (text) => new Set([...text.matchAll(/^(?:# )?([A-Z0-9_]+)=/gm)].map((m) => m[1]));

const SECRETS = [
  'BETTER_AUTH_SECRET',
  'RUNNER_SECRET',
  'GATEWAY_SECRET',
  'RELAY_SECRET',
  'CONNECTION_SECRETS_KEY',
  'SESSION_SECRETS_KEY',
];

test('the file names every variable compose.yaml reads, and none it does not', () => {
  const text = composeEnv();
  const inFile = named(text);
  for (const name of composeReads) {
    if (SHELL_ONLY.includes(name)) {
      assert.ok(!inFile.has(name), `${name} is the shell's, never the file's`);
    } else {
      assert.ok(inFile.has(name), `compose.yaml reads ${name}, which the file never names`);
    }
  }
  for (const name of inFile) {
    assert.ok(composeReads.has(name), `the file names ${name}, which compose.yaml never reads`);
  }
});

test('its secrets are fresh, apart and as the services take them', () => {
  const first = parseEnv(composeEnv());
  const second = parseEnv(composeEnv());
  const values = SECRETS.map((name) => first[name]);
  assert.equal(new Set(values).size, values.length, 'no two secrets are the same');
  for (const name of SECRETS) {
    assert.match(first[name], /^[\x21-\x7e]{44}$/, name);
    assert.equal(Buffer.from(first[name], 'base64').length, 32, name);
    assert.notEqual(first[name], second[name], `${name} is made anew each time`);
  }
});

test("the database's password is fresh, random and goes into a URL as it is", () => {
  const first = parseEnv(composeEnv()).POSTGRES_PASSWORD;
  const second = parseEnv(composeEnv()).POSTGRES_PASSWORD;
  // Hex alone: DATABASE_URL carries it with nothing escaped. Long and random: the API scrubs it
  // from every log line, so a word (compose's own `consola`) would be hidden wherever it appears.
  assert.match(first, /^[0-9a-f]{48}$/);
  assert.notEqual(first, second, 'it is made anew each time');
  assert.equal(new URL(`postgres://consola:${first}@postgres:5432/db`).password, first);
});

test('compose hands the API the password Postgres is made with, and `consola` with no .env', () => {
  assert.match(COMPOSE, /POSTGRES_PASSWORD: \$\{POSTGRES_PASSWORD:-consola\}/);
  assert.match(
    COMPOSE,
    /DATABASE_URL: postgres:\/\/consola:\$\{POSTGRES_PASSWORD:-consola\}@postgres:5432\/consola_cloud/,
  );
});

test("Postgres keeps its data in its major version's own volume, where the image keeps it", () => {
  const major = /^ {4}image: postgres:(\d+)\b/m.exec(COMPOSE)?.[1];
  assert.ok(major, 'compose.yaml runs postgres:<major>');
  // No major version opens the data another wrote, so moving up must never mount the old volume.
  const volume = `consola-cloud-postgres-${major}`;
  assert.match(COMPOSE, new RegExp(`^ {6}- ${volume}:/var/lib/postgresql$`, 'm'));
  assert.match(COMPOSE, new RegExp(`^ {2}${volume}:$`, 'm'));
});

test("the gateway's key is the public half of the API's, and holds no private part", () => {
  const env = parseEnv(composeEnv());
  const privateJwk = JSON.parse(env.PASS_PRIVATE_KEY);
  const publicJwk = JSON.parse(env.PASS_PUBLIC_KEY);
  assert.equal(privateJwk.crv, 'Ed25519');
  assert.ok(privateJwk.d, 'the API signs with the private key');
  assert.deepEqual(Object.keys(publicJwk).sort(), ['crv', 'kty', 'x']);
  const derived = createPublicKey(createPrivateKey({ key: privateJwk, format: 'jwk' }));
  assert.deepEqual(derived.export({ format: 'jwk' }), publicJwk);
});

test('it writes the file for its owner alone, never replaces one, and prints no secret', () => {
  const folder = mkdtempSync(join(tmpdir(), 'consola-compose-env-'));
  try {
    const out = join(folder, '.env');
    const printed = execFileSync(process.execPath, [SCRIPT, '--out', out], { encoding: 'utf8' });
    const env = parseEnv(readFileSync(out, 'utf8'));
    assert.equal(statSync(out).mode & 0o777, 0o600);
    for (const name of [...SECRETS, 'PASS_PRIVATE_KEY', 'POSTGRES_PASSWORD']) {
      assert.ok(!printed.includes(env[name]), `${name} is not printed`);
    }

    writeFileSync(out, 'KEPT=1\n');
    const again = spawnSync(process.execPath, [SCRIPT, '--out', out], { encoding: 'utf8' });
    assert.equal(again.status, 1);
    assert.match(again.stderr, /is there already/);
    assert.equal(readFileSync(out, 'utf8'), 'KEPT=1\n');
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});
