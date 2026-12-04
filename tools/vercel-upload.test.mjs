import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { leftFoldersOf, uploadedOf } from './vercel-upload.mjs';

const script = new URL('./vercel-upload.mjs', import.meta.url).pathname;

/** Every file under `folder`, at any depth: a folder holding only folders holds none. */
const filesUnder = (folder) =>
  readdirSync(folder, { recursive: true, withFileTypes: true }).filter(
    (entry) => !entry.isDirectory(),
  );

test('the upload is every file under an input, and no file that only shares its prefix', () => {
  const vercelignore = ['*', '!a.json', '!apps', '!apps/web', '!apps/web/src', '!apps/web/src/**'];
  assert.deepEqual(
    uploadedOf(
      [
        'a.json',
        'a.json.bak',
        'apps/web/package.json',
        'apps/web/src/main.ts',
        'apps/web/src/deep/view.tsx',
        'apps/web/srcs/other.ts',
      ],
      vercelignore.join('\n'),
    ),
    ['a.json', 'apps/web/src/main.ts', 'apps/web/src/deep/view.tsx'],
  );
});

test('the folders left are those of every file left out, their parents included', () => {
  assert.deepEqual(
    leftFoldersOf(
      [
        'README.md',
        'apps/web/package.json',
        'apps/web/src/main.ts',
        'apps/api/package.json',
        'apps/api/src/deep/routes.ts',
        'packages/kit/package.json',
      ],
      ['apps/web/package.json', 'apps/web/src/main.ts'],
    ),
    ['apps', 'apps/api', 'apps/api/src', 'apps/api/src/deep', 'packages', 'packages/kit'],
  );
  assert.deepEqual(leftFoldersOf(['a.json', 'apps/web/x.ts'], ['a.json', 'apps/web/x.ts']), []);
});

test('run, it copies the real upload into an empty folder: the site and what it bundles', () => {
  const folder = mkdtempSync(join(tmpdir(), 'vercel-upload-'));
  try {
    execFileSync(process.execPath, [script, folder], { stdio: 'ignore' });
    for (const file of [
      '.vercelignore',
      'pnpm-lock.yaml',
      'apps/website/package.json',
      'apps/desktop/src/renderer/App.tsx',
      'packages/conversation-ui/package.json',
      'tsconfig.base.json',
    ]) {
      assert.ok(existsSync(join(folder, file)), `${file} is uploaded`);
    }
    // Vercel deletes the files it leaves out but keeps their folders, empty.
    for (const left of ['apps/desktop/src/main', 'apps/cloud-api', 'packages/host']) {
      assert.ok(existsSync(join(folder, left)), `${left} is there, as on Vercel`);
      assert.deepEqual(filesUnder(join(folder, left)), [], `${left} holds no file`);
    }
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});

test('run, it refuses a folder that already holds something', () => {
  const folder = mkdtempSync(join(tmpdir(), 'vercel-upload-'));
  try {
    writeFileSync(join(folder, 'left-over'), '');
    assert.throws(() => execFileSync(process.execPath, [script, folder], { stdio: 'ignore' }));
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});
