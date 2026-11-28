import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { misplaced, SHIPPED_FIELDS, TEST_ONLY } from './check-test-only-packages.mjs';

const KIT = '@consola/harness-testing';

test('a test-only package in devDependencies is where it belongs', () => {
  const manifests = [
    {
      path: 'packages/host/package.json',
      manifest: { dependencies: { effect: '4.1.6' }, devDependencies: { [KIT]: 'workspace:*' } },
    },
  ];
  assert.deepEqual(misplaced(manifests), []);
});

test('a test-only package in any field that installs or ships with a package is refused', () => {
  const manifests = [
    { path: 'a/package.json', manifest: { dependencies: { [KIT]: 'workspace:*' } } },
    { path: 'b/package.json', manifest: { optionalDependencies: { [KIT]: 'workspace:*' } } },
    { path: 'c/package.json', manifest: { peerDependencies: { [KIT]: '*' } } },
    { path: 'd/package.json', manifest: { bundleDependencies: [KIT] } },
    { path: 'e/package.json', manifest: { bundledDependencies: [KIT] } },
  ];
  assert.deepEqual(misplaced(manifests), [
    { path: 'a/package.json', field: 'dependencies', name: KIT },
    { path: 'b/package.json', field: 'optionalDependencies', name: KIT },
    { path: 'c/package.json', field: 'peerDependencies', name: KIT },
    { path: 'd/package.json', field: 'bundleDependencies', name: KIT },
    { path: 'e/package.json', field: 'bundledDependencies', name: KIT },
  ]);
});

test('every field but devDependencies counts as shipped', () => {
  assert.equal(SHIPPED_FIELDS.includes('devDependencies'), false);
  assert.equal(SHIPPED_FIELDS.includes('dependencies'), true);
});

test('other packages, and bundleDependencies: true, are no listing of one', () => {
  const manifests = [
    {
      path: 'a/package.json',
      manifest: {
        dependencies: { '@consola/harness-core': 'workspace:*' },
        bundleDependencies: true,
      },
    },
  ];
  assert.deepEqual(misplaced(manifests), []);
});

test('every test-only package says what it holds, and is a private package of the workspace', () => {
  assert.ok(Object.keys(TEST_ONLY).includes(KIT));
  for (const [name, reason] of Object.entries(TEST_ONLY)) {
    assert.ok(reason.length > 0, name);
  }
  const manifest = JSON.parse(
    readFileSync(new URL('../../packages/harness-testing/package.json', import.meta.url), 'utf8'),
  );
  assert.equal(manifest.name, KIT);
  assert.equal(manifest.private, true);
});
