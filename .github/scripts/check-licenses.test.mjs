import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { FORKS } from '../../oxlint.config.mts';
import { forkFolders } from '../../tools/format-forks/format-forks.mjs';
import { allows, CLOSED_SOURCE_SDKS, refusals } from './check-licenses.mjs';

/**
 * The SHA-256 of t3code's `LICENSE` (MIT, "Copyright (c) 2026 T3 Tools Inc."), as it was at the
 * last copy of t3 (t3's `c1bc3845`), which every package forked out of it keeps verbatim (root
 * `AGENTS.md`, "Licensing").
 */
const T3_LICENSE_SHA256 = '935d8f2af0c703f9c39517ee57cc4930b19d02d533be930b63f0e82f93614b43';

test('permissive and GPL-3.0-compatible licences are allowed', () => {
  for (const license of ['MIT', 'Apache-2.0', 'BSD-3-Clause', 'MPL-2.0', 'GPL-3.0-only', 'ISC']) {
    assert.equal(allows(license), true, license);
  }
});

test('GPL-2.0-only, an unknown licence and a missing one are refused', () => {
  for (const license of ['GPL-2.0-only', 'GPL-2.0', 'SSPL-1.0', 'Unknown', 'UNLICENSED', '']) {
    assert.equal(allows(license), false, license);
  }
});

test('an OR passes when one alternative does, an AND only when every part does', () => {
  assert.equal(allows('(MIT OR CC0-1.0)'), true);
  assert.equal(allows('GPL-2.0-only OR MIT'), true);
  assert.equal(allows('(Apache-2.0 AND MIT)'), true);
  assert.equal(allows('MIT AND GPL-2.0-only'), false);
});

test('identifiers match without regard to case, as SPDX matches them', () => {
  assert.equal(allows('apache-2.0'), true);
  assert.equal(allows('mit OR gpl-2.0-only'), true);
  assert.equal(allows('gpl-2.0-only'), false);
});

test('a trailing + reads as "or later"', () => {
  assert.equal(allows('GPL-2.0+'), true);
  assert.equal(allows('LGPL-2.1+'), true);
});

test('refusals lists each refused package with its licence', () => {
  const report = {
    MIT: [{ name: 'fine', versions: ['1.0.0'] }],
    'GPL-2.0-only': [{ name: 'copyleft', versions: ['2.0.0', '2.1.0'] }],
    Unknown: [{ name: 'unlabelled', versions: ['0.1.0'] }],
  };
  assert.deepEqual(refusals(report), [
    { name: 'copyleft', versions: ['2.0.0', '2.1.0'], license: 'GPL-2.0-only' },
    { name: 'unlabelled', versions: ['0.1.0'], license: 'Unknown' },
  ]);
});

test('a closed-source agent SDK is not refused, and says where it goes', () => {
  const report = {
    Unknown: [
      { name: '@cursor/sdk', versions: ['1.4.2'] },
      { name: 'unlabelled', versions: ['0.1.0'] },
    ],
  };
  assert.deepEqual(refusals(report), [
    { name: 'unlabelled', versions: ['0.1.0'], license: 'Unknown' },
  ]);
  for (const [name, reason] of Object.entries(CLOSED_SOURCE_SDKS)) {
    assert.ok(reason.length > 0, name);
  }
});

test("every package forked out of t3code keeps t3's LICENSE verbatim, and says MIT", () => {
  const root = new URL('../..', import.meta.url).pathname;
  const forks = forkFolders(FORKS, readdirSync(join(root, 'packages')));
  assert.ok(forks.length >= 19, `found only ${forks.length} forks`);
  for (const fork of forks) {
    const license = readFileSync(join(root, fork, 'LICENSE'));
    assert.equal(createHash('sha256').update(license).digest('hex'), T3_LICENSE_SHA256, fork);
    const manifest = JSON.parse(readFileSync(join(root, fork, 'package.json'), 'utf8'));
    assert.equal(manifest.license, 'MIT', fork);
  }
});
