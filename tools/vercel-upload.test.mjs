import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { uploadedOf } from './vercel-upload.mjs';

const script = new URL('./vercel-upload.mjs', import.meta.url).pathname;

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
      'vendor/t3code/tsconfig.base.json',
    ]) {
      assert.ok(existsSync(join(folder, file)), `${file} is uploaded`);
    }
    assert.ok(!existsSync(join(folder, 'apps/desktop/src/main')), 'main is not uploaded');
    assert.ok(!existsSync(join(folder, 'apps/cloud-api')), 'the cloud API is not uploaded');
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
