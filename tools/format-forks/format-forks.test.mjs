import assert from 'node:assert/strict';
import { readdirSync } from 'node:fs';
import { describe, it } from 'node:test';
import { FORKS } from '../../oxlint.config.mts';
import { fixConfig, forkFolders, MECHANICAL_RULES, mergeTypeImports } from './format-forks.mjs';

describe('forkFolders', () => {
  it('reads packages/<name>/** globs, a * matching within one folder name', () => {
    const globs = ['packages/conversation/**', 'packages/harness-*/**'];
    const names = ['conversation', 'conversation-client', 'harness-pi', 'harness-acp', 'host'];
    assert.deepEqual(forkFolders(globs, names), [
      'packages/conversation',
      'packages/harness-acp',
      'packages/harness-pi',
    ]);
  });

  it('refuses a glob it cannot read as a package folder', () => {
    assert.throws(() => forkFolders(['packages/harness-*/src/**'], []), /packages\/<name>/);
  });

  it('finds every fork oxlint.config.mts names, and nothing else, in this repository', () => {
    const names = readdirSync(new URL('../../packages', import.meta.url));
    const folders = forkFolders(FORKS, names);
    assert.ok(folders.includes('packages/orchestration'));
    assert.ok(folders.includes('packages/harness-core'));
    assert.ok(!folders.includes('packages/host'));
    assert.ok(!folders.includes('packages/agent-ui'));
  });
});

describe('mergeTypeImports', () => {
  it('joins the type imports of one module into the first, names once each', () => {
    const before = [
      "import type { A } from 'x';",
      "import { b } from 'y';",
      "import type { B, A } from 'x';",
      "import type { C } from 'y';",
      '',
    ].join('\n');
    assert.equal(
      mergeTypeImports(before),
      [
        "import type { A, B } from 'x';",
        "import { b } from 'y';",
        "import type { C } from 'y';",
        '',
      ].join('\n'),
    );
  });

  it('leaves a lone type import, a default and a namespace import alone', () => {
    const text = [
      "import type { A } from 'x';",
      "import type X from 'x';",
      "import type * as Y from 'x';",
      '',
    ].join('\n');
    assert.equal(mergeTypeImports(text), text);
  });
});

describe('fixConfig', () => {
  it('turns every category off, so only the named rules run', () => {
    const config = fixConfig(MECHANICAL_RULES);
    assert.ok(Object.values(config.categories).every((level) => level === 'off'));
    assert.equal(config.rules, MECHANICAL_RULES);
  });
});
