// Holds the cloud's images to the repository's pins and to what every image promises: each
// Dockerfile in a package's own folder (every one an app's today, apps/<app>/Dockerfile; one in
// packages/<name>/ is held too, since CI builds it as well) builds on engines.node's Node with
// packageManager's pnpm and the root's Turborepo, the two installed from tools/image-tools's
// lockfile, each tarball checked against its sha512, from base images and a frontend pinned by
// digest, for its own package, refuses to build without the commit it is of, names it in its
// labels, and runs as a user that is not root. The other places that name Node or pnpm (CI's setup, the release build, Vercel's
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

/** The tools every image is built with, and the lockfile npm ci checks their tarballs against. */
const TOOLS = JSON.parse(read('tools/image-tools/package.json'));
const TOOLS_LOCK = JSON.parse(read('tools/image-tools/package-lock.json'));
const TOOLS_INSTALL = [
  'COPY tools/image-tools/package.json tools/image-tools/package-lock.json /image-tools/',
  'RUN npm ci --prefix /image-tools --no-audit --no-fund --no-update-notifier',
  'ENV PATH=/image-tools/node_modules/.bin:$PATH',
].join('\n');

/** How to move a pinned image to what its tag names now, for the messages below. */
const BUMP = "docker buildx imagetools inspect <image>:<tag> --format '{{json .Manifest.Digest}}'";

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

test("the tools every image is built with are the repository's pins", () => {
  assert.deepEqual(
    TOOLS.dependencies,
    { pnpm: PNPM, turbo: TURBO },
    "tools/image-tools/package.json names packageManager's pnpm and the root's turbo",
  );
  assert.deepEqual(
    TOOLS.allowScripts,
    { [`pnpm@${PNPM}`]: true },
    "tools/image-tools/package.json lets pnpm's install script run, for that version alone",
  );
  const root = TOOLS_LOCK.packages[''];
  assert.deepEqual(
    root.dependencies,
    TOOLS.dependencies,
    'tools/image-tools/package-lock.json is stale: run npm install --package-lock-only there',
  );
  assert.equal(TOOLS_LOCK.packages['node_modules/pnpm']?.version, PNPM);
  assert.equal(TOOLS_LOCK.packages['node_modules/turbo']?.version, TURBO);
});

test('every tool an image is built with is checked against its sha512', () => {
  const entries = Object.entries(TOOLS_LOCK.packages).filter(([key]) => key !== '');
  assert.ok(entries.length > 0, 'tools/image-tools/package-lock.json locks the tools');
  for (const [key, entry] of entries) {
    assert.match(
      entry.resolved ?? '',
      /^https:\/\/registry\.npmjs\.org\//,
      `${key} comes from npm`,
    );
    assert.match(entry.integrity ?? '', /^sha512-[A-Za-z0-9+/]+={0,2}$/, `${key} has its sha512`);
  }
  for (const { path, text } of DOCKERFILES) {
    assert.doesNotMatch(
      text,
      /\bnpm (install|i|add)\b|(^|[\s;&|(])npx\s/m,
      `${path} installs nothing unchecked`,
    );
    for (const stage of stagesOf(text)) {
      if (!/\b(turbo|pnpm) /.test(stage.text.replaceAll(/^#.*$/gm, ''))) continue;
      assert.ok(
        stage.text.includes(TOOLS_INSTALL),
        `${path}: the stage FROM ${stage.image} runs turbo or pnpm, so it installs them from tools/image-tools`,
      );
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

test('every base image is an exact version, pinned by its digest', () => {
  const digests = new Map();
  for (const { path, text } of DOCKERFILES) {
    for (const { image } of stagesOf(text)) {
      assert.match(
        image,
        /^[a-z0-9./-]+:\d+\.\d+\.\d+(-[a-z0-9.-]+)?@sha256:[0-9a-f]{64}$/,
        `${path}: FROM ${image} names an exact tag and its digest (${BUMP})`,
      );
      const [tag, digest] = image.split('@');
      digests.set(tag, [...(digests.get(tag) ?? []), `${digest} (${path})`]);
    }
  }
  for (const [tag, pins] of digests) {
    assert.equal(
      new Set(pins.map((pin) => pin.split(' ')[0])).size,
      1,
      `${tag} is pinned to one digest everywhere: ${pins.join(', ')}`,
    );
  }
});

test("CI's services are exact versions pinned by their digests, its Postgres compose's major", () => {
  const images = [...read('.github/workflows/ci.yml').matchAll(/^\s+image: (\S+)\s*$/gm)].map(
    (match) => match[1],
  );
  assert.ok(images.length > 0, 'ci.yml runs a service');
  for (const image of images) {
    assert.match(
      image,
      /^[a-z0-9./-]+:\d+(\.\d+)+(-[a-z0-9.-]+)?@sha256:[0-9a-f]{64}$/,
      `ci.yml: image ${image} names an exact tag and its digest (${BUMP})`,
    );
  }
  // Compose names the major version production runs, so the API is tested on that version.
  const major = /^\s+image: postgres:(\d+)\s*$/m.exec(read('compose.yaml'))?.[1];
  assert.ok(major, "compose.yaml's Postgres names its major version");
  const postgres = images.filter((image) => image.startsWith('postgres:'));
  assert.ok(postgres.length > 0, 'ci.yml runs Postgres');
  for (const image of postgres) {
    assert.equal(image.split(/[:.]/)[1], major, `ci.yml: ${image}, where compose runs ${major}`);
  }
});

test("every Dockerfile's frontend is one exact version, pinned by its digest", () => {
  const frontends = DOCKERFILES.map(({ path, text }) => {
    const first = text.split('\n')[0];
    assert.match(
      first,
      /^# syntax=docker\/dockerfile:\d+\.\d+\.\d+@sha256:[0-9a-f]{64}$/,
      `${path}: its first line names an exact frontend and its digest (${BUMP})`,
    );
    return first;
  });
  assert.equal(new Set(frontends).size, 1, 'every Dockerfile names the same frontend');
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
  for (const pattern of ['.env*', '**/.env*', '!**/.env.example', '**/.data', '**/*.pem']) {
    assert.ok(ignored.includes(pattern), `.dockerignore lists ${pattern}`);
  }
  assert.ok(
    ignored.indexOf('!**/.env.example') > ignored.indexOf('**/.env*'),
    '.dockerignore lets .env.example back in after it leaves every .env* out',
  );
});
