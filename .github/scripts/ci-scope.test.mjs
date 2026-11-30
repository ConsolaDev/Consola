import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { SDK_RULES, SDK_RULES_READERS, scope } from './ci-scope.mjs';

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

test('a change to the cloud API checks the web app, the session gateway and the relay too, whose API types are generated from it', () => {
  for (const file of ['apps/cloud-api/openapi.json', 'apps/cloud-api/src/main.ts']) {
    assert.deepEqual(checks(pr([file], ['@consola/cloud-api'])), {
      desktop: false,
      website: false,
      packages: [
        '@consola/cloud-api',
        '@consola/cloud-web',
        '@consola/relay',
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

test('a change to no package checks no package', () => {
  const result = pr(['README.md', 'AGENTS.md', '.github/workflows/cla.yml']);
  assert.deepEqual(checks(result), { desktop: false, website: false, packages: [] });
  assert.equal(result.reason, 'This change affects no package.');
});

// The chat view and the copied t3code packages (vendor/t3code), which have
// jobs of their own.
const vendored = ['@t3tools/contracts', 't3'];
const withOwnJobs = [...all, '@consola/agent-ui', '@consola/host', ...vendored];
const jobs = ({ agentUi, vendor, packages }) => ({ agentUi, vendor, packages });

test('a push checks the chat view and the vendored packages in their own jobs', () => {
  assert.deepEqual(
    jobs(scope({ event: 'push', changedFiles: [], affected: [], all: withOwnJobs, vendored })),
    { agentUi: true, vendor: true, packages: [...everything.packages, '@consola/host'].sort() },
  );
});

test('a change to a vendored package runs the vendor job, never one job per copied package', () => {
  const result = scope({
    event: 'pull_request',
    changedFiles: ['vendor/t3code/packages/contracts/src/index.ts'],
    affected: ['@consola/agent-ui', '@consola/host', '@t3tools/contracts', 't3'],
    all: withOwnJobs,
    vendored,
  });
  assert.deepEqual(jobs(result), { agentUi: true, vendor: true, packages: ['@consola/host'] });
});

test('a change to the chat view alone runs its job and nothing vendored', () => {
  const result = scope({
    event: 'pull_request',
    changedFiles: ['packages/agent-ui/src/AgentChat.tsx'],
    affected: ['@consola/agent-ui'],
    all: withOwnJobs,
    vendored,
  });
  assert.deepEqual(jobs(result), { agentUi: true, vendor: false, packages: [] });
});

test('a change to the orchestration runs the vendor job, whose ssh launcher test runs its ssh helper by path', () => {
  const withSsh = [...withOwnJobs, '@consola/orchestration', '@t3tools/ssh'];
  const result = scope({
    event: 'pull_request',
    changedFiles: ['packages/orchestration/src/cloud/serviceProtocol.ts'],
    affected: ['@consola/host', '@consola/orchestration'],
    all: withSsh,
    vendored: [...vendored, '@t3tools/ssh'],
  });
  assert.deepEqual(jobs(result), {
    agentUi: false,
    vendor: true,
    packages: ['@consola/host', '@consola/orchestration'],
  });
  // Once `ssh` has left the copy (42.54), the rule names nothing.
  const withoutSsh = scope({
    event: 'pull_request',
    changedFiles: ['packages/orchestration/src/cloud/serviceProtocol.ts'],
    affected: ['@consola/host', '@consola/orchestration'],
    all: [...withOwnJobs, '@consola/orchestration'],
    vendored,
  });
  assert.deepEqual(jobs(withoutSsh), {
    agentUi: false,
    vendor: false,
    packages: ['@consola/host', '@consola/orchestration'],
  });
});

// The chat view's page tests read the desktop's and cloud-web's CSS as files
// (packages/agent-ui/src/testing/embeddingPages.ts), which the graph cannot see.
const onChatView = (changedFiles, affected) =>
  scope({ event: 'pull_request', changedFiles, affected, all: withOwnJobs, vendored });

test("a change to the desktop's CSS the chat view's page tests read checks the chat view", () => {
  for (const file of [
    'apps/desktop/src/renderer/styles/global.css',
    'apps/desktop/src/renderer/styles/themes/tokens.css',
    'apps/desktop/src/renderer/styles/themes/light.css',
  ]) {
    const result = onChatView([file], ['consola']);
    assert.equal(result.agentUi, true, file);
    assert.equal(result.desktop, true, file);
  }
});

test("a change to cloud-web's CSS, or to the Radix Themes it installs, checks the chat view", () => {
  for (const changedFiles of [
    ['apps/cloud-web/src/ui/styles.css'],
    ['apps/cloud-web/src/ui/Sessions.css'],
    ['apps/cloud-web/package.json', 'pnpm-lock.yaml'],
    // A lockfile-only update within cloud-web's range moves the Radix Themes stylesheet too.
    ['pnpm-lock.yaml'],
  ]) {
    const result = onChatView(changedFiles, ['@consola/cloud-web']);
    assert.deepEqual(jobs(result), {
      agentUi: true,
      vendor: false,
      packages: ['@consola/cloud-web'],
    });
  }
});

test("a change to the desktop or cloud-web elsewhere leaves the chat view's job out", () => {
  assert.equal(onChatView(['apps/desktop/src/main/index.ts'], ['consola']).agentUi, false);
  assert.equal(onChatView(['apps/cloud-web/src/main.tsx'], ['@consola/cloud-web']).agentUi, false);
  assert.equal(onChatView(['pnpm-lock.yaml'], ['consola']).agentUi, false);
});

test("every file of another app the chat view's page tests read is in the rule", () => {
  const pages = readFileSync(
    new URL('../../packages/agent-ui/src/testing/embeddingPages.ts', import.meta.url),
    'utf8',
  );
  const read = [...pages.matchAll(/read\('\.\.\/\.\.\/(apps\/[^']+)'\)/g)].map((match) => match[1]);
  assert.ok(read.length >= 4, `found only ${read.length} reads in embeddingPages.ts`);
  for (const file of read) {
    // A file in an app's node_modules is what its package.json (and the lockfile) installs.
    const changed = file.replace(/^(apps\/[^/]+)\/node_modules\/.*$/, '$1/package.json');
    const app = changed.startsWith('apps/desktop/') ? 'consola' : '@consola/cloud-web';
    assert.equal(onChatView([changed], [app]).agentUi, true, `${file} (as ${changed})`);
  }
});
