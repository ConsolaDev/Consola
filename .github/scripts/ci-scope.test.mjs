import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { IMAGE_INPUTS, SDK_RULES, SDK_RULES_READERS, scope } from './ci-scope.mjs';

const all = [
  '@consola/automation-engine',
  '@consola/cloud-api',
  '@consola/cloud-web',
  '@consola/factory-spec',
  '@consola/website',
  'consola',
];
const everything = {
  desktop: true,
  website: true,
  packages: [
    '@consola/automation-engine',
    '@consola/cloud-api',
    '@consola/cloud-web',
    '@consola/factory-spec',
  ],
};
const pr = (changedFiles, affected = []) =>
  scope({ event: 'pull_request', changedFiles, affected, all });
const checks = ({ desktop, website, packages }) => ({ desktop, website, packages });

test('a push to main checks everything', () => {
  assert.deepEqual(
    checks(scope({ event: 'push', changedFiles: [], affected: [], all })),
    everything,
  );
});

test('a change to the cloud API checks the web app, the session gateway, the relay and the runner too, whose API types are generated from it', () => {
  for (const file of ['apps/cloud-api/openapi.json', 'apps/cloud-api/src/main.ts']) {
    assert.deepEqual(checks(pr([file], ['@consola/cloud-api'])), {
      desktop: false,
      website: false,
      packages: [
        '@consola/cloud-api',
        '@consola/cloud-web',
        '@consola/relay',
        '@consola/runner',
        '@consola/session-gateway',
      ],
    });
  }
});

test('a change to the relay alone checks only the relay', () => {
  assert.deepEqual(checks(pr(['apps/relay/src/config.ts'], ['@consola/relay'])), {
    desktop: false,
    website: false,
    packages: ['@consola/relay'],
  });
});

test('a change to the desktop checks the website too, whose demo is its renderer', () => {
  assert.deepEqual(checks(pr(['apps/desktop/src/shared/constants.ts'], ['consola'])), {
    desktop: true,
    website: true,
    packages: [],
  });
});

test('a change to where the closed-source SDKs may go checks every build that reads it', () => {
  for (const file of SDK_RULES) {
    assert.deepEqual(checks(pr([file])), {
      desktop: true,
      website: true,
      packages: ['@consola/cloud-web', '@consola/conversation-ui'],
    });
  }
});

test('no package but those the rule names reads where the closed-source SDKs may go', () => {
  const root = new URL('../..', import.meta.url).pathname;
  // An import of it, or a script that runs it: a comment that names it reads nothing.
  const reads = /(?:from\s+|import\(\s*|node\s+)['"]?[^'"\s]*tools\/closed-source-sdks\.mjs/;
  const readers = execFileSync(
    'git',
    ['grep', '-l', 'closed-source-sdks', '--', 'apps', 'packages'],
    {
      cwd: root,
      encoding: 'utf8',
    },
  )
    .split('\n')
    .filter((file) => file !== '' && reads.test(readFileSync(join(root, file), 'utf8')));
  assert.ok(readers.length >= 4, `found only ${readers.length} readers`);
  for (const file of readers) {
    let folder = dirname(join(root, file));
    while (!existsSync(join(folder, 'package.json'))) folder = dirname(folder);
    const { name } = JSON.parse(readFileSync(join(folder, 'package.json'), 'utf8'));
    assert.ok(
      SDK_RULES_READERS.includes(name),
      `${file} is ${name}'s, which SDK_RULES_READERS leaves out`,
    );
  }
});

test('a change to what every image build reads checks every package that builds an image', () => {
  const images = [
    '@consola/cloud-api',
    '@consola/cloud-web',
    '@consola/relay',
    '@consola/runner',
    '@consola/session-gateway',
  ];
  for (const file of IMAGE_INPUTS) {
    assert.deepEqual(
      checks(scope({ event: 'pull_request', changedFiles: [file], affected: [], all, images })),
      { desktop: false, website: false, packages: images },
    );
  }
});

test("a package's own Dockerfile is left to Turborepo", () => {
  const change = {
    event: 'pull_request',
    changedFiles: ['apps/cloud-web/Dockerfile'],
    affected: ['@consola/cloud-web'],
    all,
    images: ['@consola/cloud-api', '@consola/cloud-web'],
  };
  assert.deepEqual(checks(scope(change)), {
    desktop: false,
    website: false,
    packages: ['@consola/cloud-web'],
  });
});

test('a change to a shared package checks the packages that depend on it', () => {
  assert.deepEqual(
    checks(
      pr(
        ['packages/factory-spec/src/index.ts'],
        ['@consola/automation-engine', '@consola/factory-spec', 'consola'],
      ),
    ),
    {
      desktop: true,
      website: true,
      packages: ['@consola/automation-engine', '@consola/factory-spec'],
    },
  );
});

test('a change to what every check depends on checks everything', () => {
  for (const file of [
    '.github/workflows/ci.yml',
    '.github/actions/setup/action.yml',
    '.github/scripts/ci-scope.mjs',
    'package.json',
    'pnpm-workspace.yaml',
    'patches/@xterm__xterm@6.0.0.patch',
    'tsconfig.base.json',
    'turbo.json',
  ]) {
    assert.deepEqual(checks(pr([file])), everything, file);
  }
});

test("a package's own package.json is left to Turborepo", () => {
  assert.deepEqual(checks(pr(['apps/cloud-web/package.json'], ['@consola/cloud-web'])), {
    desktop: false,
    website: false,
    packages: ['@consola/cloud-web'],
  });
});

test("the website's deploy settings check the website", () => {
  assert.deepEqual(checks(pr(['vercel.json'])), { desktop: false, website: true, packages: [] });
});

test("the Website job's copy of what Vercel uploads checks the website", () => {
  assert.deepEqual(checks(pr(['tools/vercel-upload.mjs'])), {
    desktop: false,
    website: true,
    packages: [],
  });
});

test("the first half of Vercel's install checks the website", () => {
  assert.deepEqual(checks(pr(['tools/vercel-prune.mjs'])), {
    desktop: false,
    website: true,
    packages: [],
  });
});

test('a change to no package checks no package', () => {
  const result = pr(['README.md', 'AGENTS.md', '.github/workflows/cla.yml']);
  assert.deepEqual(checks(result), { desktop: false, website: false, packages: [] });
  assert.equal(result.reason, 'This change affects no package.');
});
