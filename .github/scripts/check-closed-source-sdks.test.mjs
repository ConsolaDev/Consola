import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { SDK_HARNESSES, sdkOfPackage } from '../../tools/closed-source-sdks.mjs';
import {
  DEPENDENCY_FIELDS,
  namesInLicenseException,
  sdkListingProblems,
  sdkNamed,
} from './check-closed-source-sdks.mjs';
import { CLOSED_SOURCE_SDKS } from './check-licenses.mjs';

const CLAUDE = '@anthropic-ai/claude-agent-sdk';
const CURSOR = '@cursor/sdk';

/** The two harnesses as they declare their SDKs. */
const harnesses = () => [
  {
    path: 'packages/harness-claude/package.json',
    manifest: { name: '@consola/harness-claude', dependencies: { [CLAUDE]: '0.3.321' } },
  },
  {
    path: 'packages/harness-cursor/package.json',
    manifest: { name: '@consola/harness-cursor', dependencies: { [CURSOR]: '1.4.2' } },
  },
];

test('each harness declaring its own SDK in dependencies is where it belongs', () => {
  assert.deepEqual(sdkListingProblems(harnesses()), []);
});

test('another package naming an SDK, in any field, is refused', () => {
  for (const field of DEPENDENCY_FIELDS) {
    const value = field.startsWith('bundle') ? [CLAUDE] : { [CLAUDE]: '*' };
    const manifests = [
      ...harnesses(),
      { path: 'packages/host/package.json', manifest: { name: '@consola/host', [field]: value } },
    ];
    assert.deepEqual(
      sdkListingProblems(manifests),
      [
        `packages/host/package.json lists ${CLAUDE} in ${field}. Only @consola/harness-claude depends on it: reach it through that harness.`,
      ],
      field,
    );
  }
});

test('an SDK under an alias, or one of its platform packages, is the SDK', () => {
  assert.equal(sdkNamed('sdk', `npm:${CURSOR}@1.4.2`), CURSOR);
  assert.equal(sdkNamed('sdk', ` npm:${CLAUDE} `), CLAUDE);
  assert.equal(sdkNamed(`${CURSOR}-darwin-arm64`, '1.4.2'), CURSOR);
  assert.equal(sdkNamed('react', 'npm:react@19'), null);
  const manifests = [
    ...harnesses(),
    {
      path: 'apps/desktop/package.json',
      manifest: {
        name: 'consola',
        dependencies: { agent: `npm:${CLAUDE}@0.3.321` },
        optionalDependencies: { [`${CURSOR}-darwin-arm64`]: '1.4.2' },
      },
    },
  ];
  assert.deepEqual(sdkListingProblems(manifests), [
    `apps/desktop/package.json lists ${CLAUDE} (as agent) in dependencies. Only @consola/harness-claude depends on it: reach it through that harness.`,
    `apps/desktop/package.json lists ${CURSOR} (as ${CURSOR}-darwin-arm64) in optionalDependencies. Only @consola/harness-cursor depends on it: reach it through that harness.`,
  ]);
});

test('a harness that bundles its SDK, or declares it anywhere but dependencies, is refused', () => {
  const [claude, cursor] = harnesses();
  const bundles = {
    ...claude,
    manifest: { ...claude.manifest, bundleDependencies: true },
  };
  const devOnly = {
    ...cursor,
    manifest: { name: '@consola/harness-cursor', devDependencies: { [CURSOR]: '1.4.2' } },
  };
  assert.deepEqual(sdkListingProblems([bundles, devOnly]), [
    `packages/harness-claude/package.json lists ${CLAUDE} in bundleDependencies. @consola/harness-claude drives it: list it under its own name in dependencies alone, so nothing bundles a copy of it.`,
    `packages/harness-cursor/package.json does not list ${CURSOR} in dependencies, though @consola/harness-cursor drives it: declare it, so it installs with the harness.`,
    `packages/harness-cursor/package.json lists ${CURSOR} in devDependencies. @consola/harness-cursor drives it: list it under its own name in dependencies alone, so nothing bundles a copy of it.`,
  ]);
});

test('a harness missing from the workspace is named, so the check never guards nothing', () => {
  assert.deepEqual(sdkListingProblems(harnesses().slice(0, 1)), [
    `@consola/harness-cursor, which drives ${CURSOR}, is not in the workspace: update SDK_HARNESSES in tools/closed-source-sdks.mjs.`,
  ]);
});

test("the SDKs' three lists name the same SDKs: SDK_HARNESSES, CLOSED_SOURCE_SDKS and LICENSE-EXCEPTION", () => {
  const sdks = Object.keys(SDK_HARNESSES).sort();
  // The licence check names each SDK and the platform packages of it that install.
  for (const name of Object.keys(CLOSED_SOURCE_SDKS)) {
    assert.ok(sdkOfPackage(name) !== null, `${name} is in CLOSED_SOURCE_SDKS but no SDK's`);
  }
  for (const sdk of sdks) {
    assert.ok(sdk in CLOSED_SOURCE_SDKS, `${sdk} is not in CLOSED_SOURCE_SDKS`);
  }
  const exception = readFileSync(new URL('../../LICENSE-EXCEPTION', import.meta.url), 'utf8');
  assert.deepEqual(namesInLicenseException(exception), sdks);
});
