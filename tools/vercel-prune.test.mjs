import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { childrenOf, foldersToRemove, workspaceDirsOf } from './vercel-prune.mjs';

const script = new URL('./vercel-prune.mjs', import.meta.url).pathname;

function write(path, text = '') {
  mkdirSync(join(path, '..'), { recursive: true });
  writeFileSync(path, text);
}

/**
 * A checkout shaped as Vercel leaves this one: a package, a folder the deletion left empty, one
 * that holds only a cached node_modules, and a file where a package could be.
 */
function vercelCheckout() {
  // realpath: macOS's tmpdir is a link, and a script run through one does not know itself.
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'vercel-prune-')));
  write(join(root, 'pnpm-workspace.yaml'), 'packages:\n  - apps/*\n  - packages/*\n');
  write(join(root, 'apps/website/package.json'), '{}');
  mkdirSync(join(root, 'apps/cloud-api/src/domain'), { recursive: true });
  write(join(root, 'packages/kit/package.json'), '{}');
  write(join(root, 'packages/kit/node_modules/.bin/vite'));
  write(join(root, 'packages/host/node_modules/.bin/tsc'));
  mkdirSync(join(root, 'packages/host/src'));
  write(join(root, 'packages/README.md'), 'not a package');
  return root;
}

test('the workspace folders are the parents in pnpm-workspace.yaml’s packages list', () => {
  const yaml = [
    '# The workspace.',
    'packages:',
    '  - apps/*',
    "  - 'packages/*'",
    '',
    '  # Tools too.',
    '  - tools/scripts/* # a comment',
    '',
    'catalog:',
    '  effect: 4.1.6',
  ].join('\n');
  assert.deepEqual(workspaceDirsOf(yaml), ['apps', 'packages', 'tools/scripts']);
  assert.deepEqual(workspaceDirsOf('packages:\n- apps/*\nonlyBuilt: []\n'), ['apps']);
});

test('a packages list this cannot read throws, rather than leave a kind of entry unpruned', () => {
  for (const entry of ['apps/**', 'apps', '!apps/legacy', 'apps/web-*', '../outside/*', '/abs/*']) {
    assert.throws(
      () => workspaceDirsOf(`packages:\n  - apps/*\n  - ${entry}\n`),
      /cannot read/,
      entry,
    );
  }
  assert.throws(() => workspaceDirsOf('catalog:\n  effect: 4.1.6\n'), /packages/);
  assert.throws(() => workspaceDirsOf('packages: [apps/*]\n'), /packages/);
  assert.throws(() => workspaceDirsOf('packages:\ncatalog:\n'), /packages/);
});

test('a folder with no package.json goes, whether empty or holding a cached node_modules', () => {
  const children = [
    { path: 'apps/website', folder: true, manifest: true, file: null },
    { path: 'apps/cloud-api', folder: true, manifest: false, file: null },
    { path: 'packages/host', folder: true, manifest: false, file: null },
    { path: 'packages/README.md', folder: false, manifest: false, file: null },
  ];
  assert.deepEqual(foldersToRemove(children), ['apps/cloud-api', 'packages/host']);
  assert.deepEqual(foldersToRemove(children.slice(0, 1)), []);
});

test('a folder with no package.json and a file of its own is never removed: it throws', () => {
  assert.throws(
    () =>
      foldersToRemove([
        { path: 'apps/cloud-api', folder: true, manifest: false, file: null },
        { path: 'packages/draft', folder: true, manifest: false, file: 'packages/draft/src/a.ts' },
      ]),
    /packages\/draft\/src\/a\.ts/,
  );
});

test('the children are read from the folders, a node_modules counting as no file', () => {
  const root = vercelCheckout();
  try {
    assert.deepEqual(childrenOf(root, ['apps', 'packages', 'missing']), [
      { path: 'apps/cloud-api', folder: true, manifest: false, file: null },
      { path: 'apps/website', folder: true, manifest: true, file: null },
      { path: 'packages/README.md', folder: false, manifest: false, file: null },
      { path: 'packages/host', folder: true, manifest: false, file: null },
      { path: 'packages/kit', folder: true, manifest: true, file: null },
    ]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

/** Runs a copy of the script from `root`'s tools folder, as Vercel's install does. */
function prune(root) {
  mkdirSync(join(root, 'tools'), { recursive: true });
  copyFileSync(script, join(root, 'tools/vercel-prune.mjs'));
  return execFileSync(process.execPath, [join(root, 'tools/vercel-prune.mjs')], {
    cwd: root,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  });
}

test('run, it removes the folders with no package.json and keeps everything else', () => {
  const root = vercelCheckout();
  try {
    const said = prune(root);
    assert.match(said, /Removed 2 workspace folders with no package\.json/);
    assert.match(said, /apps\/cloud-api, packages\/host/);
    assert.ok(!existsSync(join(root, 'apps/cloud-api')));
    assert.ok(!existsSync(join(root, 'packages/host')));
    assert.ok(existsSync(join(root, 'apps/website/package.json')));
    assert.ok(existsSync(join(root, 'packages/kit/node_modules/.bin/vite')));
    assert.equal(readFileSync(join(root, 'packages/README.md'), 'utf8'), 'not a package');
    assert.match(prune(root), /Removed no workspace folder/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('run, it removes nothing when a folder with no package.json holds a file of its own', () => {
  const root = vercelCheckout();
  try {
    write(join(root, 'packages/draft/src/index.ts'), 'export {};');
    assert.throws(() => prune(root), /packages\/draft\/src\/index\.ts/);
    assert.ok(existsSync(join(root, 'apps/cloud-api')));
    assert.ok(existsSync(join(root, 'packages/draft/src/index.ts')));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
