import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { misplaced, pointsAt, SHIPPED_FIELDS, TEST_ONLY } from './check-test-only-packages.mjs';

const KIT = '@consola/harness-testing';
const WHERE = { root: '/repo', folders: { [KIT]: 'packages/harness-testing' } };

test('a test-only package in devDependencies is where it belongs', () => {
  const manifests = [
    {
      path: 'packages/host/package.json',
      manifest: { dependencies: { effect: '4.1.6' }, devDependencies: { [KIT]: 'workspace:*' } },
    },
    {
      path: 'apps/runner/package.json',
      manifest: { devDependencies: { kit: 'link:../../packages/harness-testing' } },
    },
  ];
  assert.deepEqual(misplaced(manifests, WHERE), []);
});

test('a test-only package in any field that installs or ships with a package is refused', () => {
  const manifests = [
    { path: 'a/package.json', manifest: { dependencies: { [KIT]: 'workspace:*' } } },
    { path: 'b/package.json', manifest: { optionalDependencies: { [KIT]: 'workspace:*' } } },
    { path: 'c/package.json', manifest: { peerDependencies: { [KIT]: '*' } } },
    { path: 'd/package.json', manifest: { bundleDependencies: [KIT] } },
    { path: 'e/package.json', manifest: { bundledDependencies: [KIT] } },
  ];
  assert.deepEqual(misplaced(manifests, WHERE), [
    { path: 'a/package.json', field: 'dependencies', key: KIT, name: KIT },
    { path: 'b/package.json', field: 'optionalDependencies', key: KIT, name: KIT },
    { path: 'c/package.json', field: 'peerDependencies', key: KIT, name: KIT },
    { path: 'd/package.json', field: 'bundleDependencies', key: KIT, name: KIT },
    { path: 'e/package.json', field: 'bundledDependencies', key: KIT, name: KIT },
  ]);
});

test('an alias of a test-only package is refused, whatever it is called', () => {
  for (const specifier of [
    `workspace:${KIT}@*`,
    `workspace:${KIT}@^0.0.0`,
    `npm:${KIT}@*`,
    `npm:${KIT}`,
    ` npm:${KIT}@1.0.0 `,
  ]) {
    const manifests = [
      { path: 'packages/host/package.json', manifest: { dependencies: { kit: specifier } } },
    ];
    assert.deepEqual(
      misplaced(manifests, WHERE),
      [{ path: 'packages/host/package.json', field: 'dependencies', key: 'kit', name: KIT }],
      specifier,
    );
  }
});

test("a path to a test-only package's folder is refused, relative or absolute", () => {
  for (const specifier of [
    'link:../harness-testing',
    'link:../harness-testing/',
    'file:../harness-testing',
    'portal:../harness-testing',
    'workspace:../harness-testing',
    '../harness-testing',
    'file:/repo/packages/harness-testing',
    '/repo/packages/harness-testing',
    'link:../../packages/host/../harness-testing',
  ]) {
    const manifests = [
      { path: 'packages/host/package.json', manifest: { dependencies: { kit: specifier } } },
    ];
    assert.deepEqual(
      misplaced(manifests, WHERE),
      [{ path: 'packages/host/package.json', field: 'dependencies', key: 'kit', name: KIT }],
      specifier,
    );
  }
  // From another folder, the same package by its own relative path.
  assert.equal(
    pointsAt('link:../../../../packages/harness-testing', '/repo/apps/desktop/tests/fixture', {
      [KIT]: '/repo/packages/harness-testing',
    }),
    KIT,
  );
  // From the root's own manifest.
  assert.deepEqual(
    misplaced(
      [
        {
          path: 'package.json',
          manifest: { dependencies: { kit: 'link:packages/harness-testing' } },
        },
      ],
      WHERE,
    ),
    [{ path: 'package.json', field: 'dependencies', key: 'kit', name: KIT }],
  );
});

test('a specifier that points elsewhere is no listing of one', () => {
  for (const specifier of [
    'workspace:*',
    'workspace:^',
    '4.1.6',
    '^1.0.0',
    'npm:@consola/harness-testing-extra@1',
    `npm:${KIT}-extra`,
    'workspace:@consola/harness-core@*',
    'link:../harness-core',
    'link:../harness-testing/src',
    'file:../harness-testing.tgz',
    'harness-testing',
    'github:sprocket/harness-testing',
  ]) {
    const manifests = [
      { path: 'packages/host/package.json', manifest: { dependencies: { kit: specifier } } },
    ];
    assert.deepEqual(misplaced(manifests, WHERE), [], specifier);
  }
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
  assert.deepEqual(misplaced(manifests, WHERE), []);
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
