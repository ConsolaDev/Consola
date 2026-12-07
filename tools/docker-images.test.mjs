// Holds the cloud's images to the repository's pins and to what every image promises: each
// Dockerfile in a package's own folder (every one an app's today, apps/<app>/Dockerfile; one in
// packages/<name>/ is held too, since CI builds it as well) builds on engines.node's Node with
// packageManager's pnpm and the root's Turborepo, from exact base images, for its own package,
// refuses to build without the commit it is of, names it in its labels, and runs as a user that
// is not root. The other places that name Node or pnpm (CI's setup, the release build, Vercel's
// commands) are held to the same pins (AGENTS.md, the Node pin).
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const read = (path) => readFileSync(join(ROOT, path), 'utf8');

const manifest = JSON.parse(read('package.json'));
const NODE = manifest.engines.node;
const PNPM = manifest.packageManager.replace(/^pnpm@/, '');
const TURBO = manifest.devDependencies.turbo;

/** Every Dockerfile in a package's own folder, with that package's name. */
const DOCKERFILES = ['apps', 'packages'].flatMap((group) =>
  readdirSync(join(ROOT, group), { withFileTypes: true })
    .filter(
      (entry) => entry.isDirectory() && existsSync(join(ROOT, group, entry.name, 'Dockerfile')),
    )
    .map((entry) => {
      const folder = `${group}/${entry.name}`;
      return {
        path: `${folder}/Dockerfile`,
        text: read(`${folder}/Dockerfile`),
        name: JSON.parse(read(`${folder}/package.json`)).name,
      };
    }),
);

/** A Dockerfile's stages, each its `FROM` image and its lines up to the next one. */
function stagesOf(text) {
  return text
    .split(/^(?=FROM )/m)
    .filter((part) => part.startsWith('FROM '))
    .map((part) => ({ image: /^FROM (\S+)/.exec(part)[1], text: part }));
}

test('every service of the cloud has its Dockerfile', () => {
  assert.deepEqual(DOCKERFILES.map((file) => file.name).sort(), [
    '@consola/cloud-api',
    '@consola/cloud-web',
    '@consola/relay',
    '@consola/runner',
    '@consola/session-gateway',
  ]);
});

test("every Dockerfile's Node, pnpm and Turborepo are the repository's pins", () => {
  for (const { path, text } of DOCKERFILES) {
    const nodes = [...text.matchAll(/^FROM node:(\S+?)-/gm)].map((match) => match[1]);
    assert.ok(nodes.length > 0, `${path} builds on Node`);
    for (const version of nodes) assert.equal(version, NODE, `${path}: FROM node:${version}`);
    for (const [, version] of text.matchAll(/\bpnpm@(\S+)/g)) {
      assert.equal(version, PNPM, `${path}: pnpm@${version}, where packageManager is ${PNPM}`);
    }
    for (const [, version] of text.matchAll(/\bturbo@(\S+)/g)) {
      assert.equal(version, TURBO, `${path}: turbo@${version}, where the root has ${TURBO}`);
    }
  }
});

test('the other places that name Node or pnpm name the pins', () => {
  for (const path of ['.github/actions/setup/action.yml', '.github/workflows/release.yml']) {
    const versions = [...read(path).matchAll(/node-version: (\S+)/g)].map((match) => match[1]);
    assert.ok(versions.length > 0, `${path} names Node`);
    for (const version of versions) assert.equal(version, NODE, `${path}: node-version ${version}`);
  }
  const vercel = JSON.parse(read('vercel.json'));
  for (const command of [vercel.installCommand, vercel.buildCommand]) {
    for (const [, version] of command.matchAll(/\bpnpm@(\S+)/g)) {
      assert.equal(version, PNPM, `vercel.json: pnpm@${version}`);
    }
  }
  for (const [, version] of read('tools/compose-env.mjs').matchAll(/\bnode:(\S+?)-/g)) {
    assert.equal(version, NODE, `tools/compose-env.mjs: node:${version}`);
  }
});

test('every base image is an exact version', () => {
  for (const { path, text } of DOCKERFILES) {
    for (const { image } of stagesOf(text)) {
      assert.match(
        image,
        /^[a-z0-9./-]+:\d+\.\d+\.\d+(-[a-z0-9.-]+)?(@sha256:[0-9a-f]{64})?$/,
        `${path}: FROM ${image}`,
      );
    }
  }
});

test('every Dockerfile builds its own package', () => {
  for (const { path, text, name } of DOCKERFILES) {
    const pruned = [...text.matchAll(/turbo prune (\S+)/g)].map((match) => match[1]);
    assert.deepEqual(pruned, [name], `${path} prunes the workspace to ${name}`);
    for (const [, filter] of text.matchAll(/--filter '?([^'\s]+)'?/g)) {
      assert.ok([name, `${name}...`].includes(filter), `${path}: --filter ${filter}`);
    }
  }
});

test('every image refuses to build without its whole commit, and names it with its licence', () => {
  for (const { path, text } of DOCKERFILES) {
    const [first] = stagesOf(text);
    assert.match(first.text, /ARG CONSOLA_COMMIT\n/, `${path}: its first stage takes the commit`);
    assert.match(
      first.text,
      /case "\$CONSOLA_COMMIT" in \*\[!0-9a-f\]\*\|''\) false ;; esac && \[ "\$\{#CONSOLA_COMMIT\}" -eq 40 \]/,
      `${path}: its first stage refuses a commit that is not 40 hexadecimal characters`,
    );
    const last = stagesOf(text).at(-1).text;
    assert.match(last, /org\.opencontainers\.image\.revision="\$\{CONSOLA_COMMIT\}"/, path);
    assert.match(
      last,
      /org\.opencontainers\.image\.source="https:\/\/github\.com\/ConsolaDev\/Consola"/,
      path,
    );
    assert.match(last, /org\.opencontainers\.image\.licenses="AGPL-3\.0-only"/, path);
  }
});

test('every image runs as a user that is not root', () => {
  for (const { path, text } of DOCKERFILES) {
    const users = [
      ...stagesOf(text)
        .at(-1)
        .text.matchAll(/^USER (\S+)/gm),
    ].map((m) => m[1]);
    assert.ok(users.length > 0, `${path}: its last stage names a user`);
    assert.ok(!['root', '0'].includes(users.at(-1)), `${path} runs as ${users.at(-1)}`);
  }
});

test('no build reads a .env, a key or local data', () => {
  const ignored = read('.dockerignore').split('\n');
  for (const pattern of ['**/.env', '**/.env.*', '!**/.env.example', '**/.data', '**/*.pem']) {
    assert.ok(ignored.includes(pattern), `.dockerignore lists ${pattern}`);
  }
});
