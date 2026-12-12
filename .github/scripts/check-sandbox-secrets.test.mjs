import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  checkSandboxSecrets,
  stripShellComments,
  stripTsComments,
} from './check-sandbox-secrets.mjs';

const SCRIPT_PATH = fileURLToPath(new URL('./check-sandbox-secrets.mjs', import.meta.url));
const REPO_ROOT = fileURLToPath(new URL('../..', import.meta.url));

/**
 * Returns a complete, valid minimal fixture repository passing all six rules, including realistic
 * constructs that must NOT trigger false positives (comments, `NO_LONGER_READ`, `unset GH_TOKEN
 * GITHUB_TOKEN`, non-runner OpenAPI schemas, `testing/` / `*.test.ts`, and `mintSession` sealing).
 */
function cleanFixtureFiles() {
  return {
    'packages/runner-protocol/src/pool.ts': `
// Never carry modelKey or gitToken or GitToken on the wire.
export type SessionRelay = { readonly url: string; readonly token: string };
export type SessionClaim = {
  readonly lease: number;
  readonly leaseExpiresAt: number;
  readonly start: SessionStart;
  readonly relay: SessionRelay;
  readonly takeover: null;
};
export type Renewal = { readonly leaseExpiresAt: number; readonly stop: boolean };
`,
    'packages/runner-protocol/src/messages.ts': `
/* SessionStart never carries modelKey or gitToken. */
export type SessionStart = {
  type: 'session.start';
  sessionId: string;
  workspaceId: string;
  harness: 'claude' | 'codex';
  passPublicKeyPem: string;
};
`,
    'packages/runner-protocol/src/agentRun.ts': `
export type AgentRun = {
  agent: string;
  prompt: string;
  agents: [];
  files: [];
};
`,
    'packages/runner-protocol/src/index.ts': `
export { type SessionClaim, type Renewal, type SessionRelay } from './pool.js';
export { type SessionStart } from './messages.js';
export { type AgentRun } from './agentRun.js';
`,
    'apps/cloud-api/openapi.json': JSON.stringify(
      {
        openapi: '3.1.0',
        paths: {
          '/api/model-keys': {
            put: {
              requestBody: {
                content: {
                  'application/json': {
                    schema: { $ref: '#/components/schemas/ModelKey' },
                  },
                },
              },
            },
          },
          '/api/runner/sessions/{sessionId}/claim': {
            post: {
              responses: {
                200: {
                  content: {
                    'application/json': {
                      schema: { $ref: '#/components/schemas/RunnerSessionClaim' },
                    },
                  },
                },
              },
            },
          },
          '/api/runner/sessions/{sessionId}/renew': {
            post: {
              responses: {
                200: {
                  content: {
                    'application/json': {
                      schema: { $ref: '#/components/schemas/RunnerRenewal' },
                    },
                  },
                },
              },
            },
          },
        },
        components: {
          schemas: {
            ModelKey: {
              type: 'object',
              properties: { modelKey: { type: 'string' } },
            },
            RunnerSessionRelay: {
              type: 'object',
              properties: { url: { type: 'string' }, token: { type: 'string' } },
            },
            RunnerSessionClaim: {
              type: 'object',
              properties: {
                lease: { type: 'integer' },
                relay: { $ref: '#/components/schemas/RunnerSessionRelay' },
              },
            },
            RunnerRenewal: {
              type: 'object',
              properties: { leaseExpiresAt: { type: 'integer' }, stop: { type: 'boolean' } },
            },
          },
        },
      },
      null,
      2,
    ),
    'apps/cloud-api/src/company/application/runnerClaims.ts': `
// Never return modelKey or gitToken on a claim or renewal.
export async function claimSession(ports, sessionId, call) {
  const modelKey = await ports.modelKeys.keyFor('ws', 'claude');
  if (modelKey === null) return { kind: 'ended' };
  const warmGitToken = { sealed: 'sealed-bytes', expiresAt: 100 };
  const minted = await ports.relay.mintSession({
    workspaceId: 'ws',
    sessionId,
    gitToken: warmGitToken,
  });
  const start = { type: 'session.start', sessionId, workspaceId: 'ws', harness: 'claude' };
  return {
    kind: 'claimed',
    claim: {
      lease: 1,
      leaseExpiresAt: 200,
      start,
      relay: { url: ports.relay.url, token: minted.token },
      takeover: null,
    },
  };
}
export async function renewSession() {
  return { kind: 'renewed', renewal: { leaseExpiresAt: 200, stop: false } };
}
`,
    'apps/cloud-api/src/company/adapters/http/runner.ts': `
// Never emit modelKey or gitToken.
export function registerRunnerRoutes(app) {
  return app;
}
`,
    'apps/cloud-api/src/company/adapters/http/runnerContract.ts': `
// Never declare modelKey or gitToken.
export const RUNNER_PATH_PREFIX = '/api/runner/';
`,
    'apps/runner/src/core/runnerDecisions.ts': `
// Never pass ANTHROPIC_API_KEY, OPENAI_API_KEY, CONSOLA_GIT_TOKEN_FILE, or /git-token.
export const NO_LONGER_READ = [
  'CONSOLA_RUNNER_REPOSITORIES',
  'GIT_TOKEN',
  'GH_TOKEN',
  'ANTHROPIC_API_KEY',
  'OPENAI_API_KEY',
] as const;

export function leftoverVariables(env) {
  return NO_LONGER_READ.filter((name) => name in env);
}

export function sandboxEnvFor(start, relay) {
  return {
    CONSOLA_RELAY_URL: relay.url,
    CONSOLA_RELAY_TOKEN: relay.token,
    ANTHROPIC_BASE_URL: \`\${relay.url}/model/claude\`,
    ANTHROPIC_AUTH_TOKEN: relay.token,
  };
}
`,
    'apps/runner/src/adapters/sandboxSessions.ts': `
// Relay coordinates only; never writeGitToken or /git-token.
export const makeSandboxSessions = () => ({});
`,
    'apps/runner/src/core/runnerDecisions.test.ts': `
// Tests may assert that ANTHROPIC_API_KEY, OPENAI_API_KEY, and /git-token are absent.
export const fixture = { ANTHROPIC_API_KEY: 'nope', path: '/workspace/.consola/git-token' };
`,
    'apps/runner/src/testing/standInHost.ts': `
export const ignoredInTesting = 'OPENAI_API_KEY CONSOLA_GIT_TOKEN_FILE writeGitToken';
`,
    'packages/host/sandbox-template/Dockerfile': `
# Never install ANTHROPIC_API_KEY, OPENAI_API_KEY, or GH_TOKEN.
FROM e2bdev/base:latest
ENV DISABLE_AUTOUPDATER=1
`,
    'packages/host/sandbox-template/consola-session-start': `#!/bin/sh
# Never read OPENAI_API_KEY, ANTHROPIC_API_KEY, GIT_TOKEN, or run codex login.
set -eu
relay_url="$CONSOLA_RELAY_URL"
case "$relay_url" in
  *\\#* ) exit 1 ;;
esac
sha="0123456789012345678901234567890123456789"
[ "\${#sha}" -eq 40 ]
exec node /opt/consola/consola-host.mjs session
`,
    'packages/host/sandbox-template/gh': `#!/bin/sh
# Unsets GH_TOKEN and GITHUB_TOKEN so gh only uses the relay.
if [ -n "\${CONSOLA_RELAY_URL-}" ]; then
  unset GH_TOKEN GITHUB_TOKEN # allowed explicit unset
  GH_ENTERPRISE_TOKEN="$CONSOLA_RELAY_TOKEN"
  export GH_ENTERPRISE_TOKEN
fi
exec /usr/local/lib/gh/gh "$@"
`,
    'packages/host/sandbox-template/README.md': `
README is ignored even when mentioning OPENAI_API_KEY, GIT_TOKEN, git-token, or codex login.
`,
    'packages/sandbox/src/domain/rules.ts': `
export const FORBIDDEN_SANDBOX_ENV_NAMES = ['ANTHROPIC_API_KEY', 'OPENAI_API_KEY'] as const;
const FORBIDDEN_SANDBOX_ENV_NAME_SET = new Set(FORBIDDEN_SANDBOX_ENV_NAMES);

export function envProblem(env) {
  if (env && FORBIDDEN_SANDBOX_ENV_NAME_SET.has('ANTHROPIC_API_KEY')) return null;
  return null;
}

export function createOptionsProblem(options) {
  return envProblem(options.env);
}

export function commandProblem(command) {
  return envProblem(command.env);
}

export function sandboxFileCredentialProblem(path, bytes) {
  return path && bytes ? null : null;
}
`,
    'packages/sandbox/src/application/sandboxes.ts': `
import { commandProblem, createOptionsProblem, sandboxFileCredentialProblem } from '../domain/rules';
export function sandboxesFrom() {
  return {
    create(options) {
      createOptionsProblem(options);
    },
    start(command) {
      commandProblem(command);
    },
    writeFile(path, bytes) {
      sandboxFileCredentialProblem(path, bytes);
    },
  };
}
`,
  };
}

/**
 * Materializes a temporary fixture repository with `overrides` merged on top of `cleanFixtureFiles()`.
 *
 * @param {import('node:test').TestContext} t
 * @param {Record<string, string | null>} [overrides]
 * @returns {string}
 */
function createFixtureRepo(t, overrides = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'check-sandbox-secrets-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const files = { ...cleanFixtureFiles(), ...overrides };
  for (const [relPath, content] of Object.entries(files)) {
    if (content === null) continue;
    const fullPath = join(dir, relPath);
    mkdirSync(dirname(fullPath), { recursive: true });
    writeFileSync(fullPath, content, 'utf8');
  }
  return dir;
}

test('real repository passes all six sandbox secret guardrails', () => {
  const result = checkSandboxSecrets(REPO_ROOT);
  assert.deepEqual(result.problems, []);
  assert.equal(result.ok, true);
});

test('clean fixture repo passes with zero false positives on comments, NO_LONGER_READ, unset, and non-runner routes', (t) => {
  const dir = createFixtureRepo(t);
  const result = checkSandboxSecrets(dir);
  assert.deepEqual(result.problems, []);
  assert.equal(result.ok, true);
});

// --- Rule 1: packages/runner-protocol ------------------------------------------------------------

test('Rule 1: catches adding modelKey back to SessionClaim', (t) => {
  const dir = createFixtureRepo(t, {
    'packages/runner-protocol/src/pool.ts': `
export type SessionClaim = {
  readonly lease: number;
  readonly modelKey: string;
};
export type Renewal = { readonly leaseExpiresAt: number; readonly stop: boolean };
`,
  });
  const result = checkSandboxSecrets(dir);
  assert.equal(result.ok, false);
  assert.ok(result.problems.some((p) => p.includes('SessionClaim') && p.includes('modelKey')));
});

test('Rule 1: catches adding gitToken back to Renewal', (t) => {
  const dir = createFixtureRepo(t, {
    'packages/runner-protocol/src/pool.ts': `
export type SessionClaim = { readonly lease: number };
export type Renewal = { readonly leaseExpiresAt: number; readonly stop: boolean; readonly gitToken?: string };
`,
  });
  const result = checkSandboxSecrets(dir);
  assert.equal(result.ok, false);
  assert.ok(result.problems.some((p) => p.includes('Renewal') && p.includes('gitToken')));
});

test('Rule 1: catches adding modelKey/gitToken to SessionStart or AgentRun and forbidden helper symbols', (t) => {
  const dir = createFixtureRepo(t, {
    'packages/runner-protocol/src/messages.ts': `
export type SessionStart = { type: 'session.start'; modelKey: string };
`,
    'packages/runner-protocol/src/agentRun.ts': `
export type AgentRun = { agent: string; gitToken?: string };
`,
    'packages/runner-protocol/src/index.ts': `
export { type GitToken, isGitToken, readGitToken, GIT_TOKEN_MAX, isModelKey, MODEL_KEY_MIN, MODEL_KEY_MAX } from './pool.js';
`,
  });
  const result = checkSandboxSecrets(dir);
  assert.equal(result.ok, false);
  assert.ok(result.problems.some((p) => p.includes('SessionStart') && p.includes('modelKey')));
  assert.ok(result.problems.some((p) => p.includes('AgentRun') && p.includes('gitToken')));
  for (const sym of [
    'GitToken',
    'isGitToken',
    'readGitToken',
    'GIT_TOKEN_MAX',
    'isModelKey',
    'MODEL_KEY_MIN',
    'MODEL_KEY_MAX',
  ]) {
    assert.ok(
      result.problems.some((p) => p.includes(sym)),
      `expected problem naming ${sym}`,
    );
  }
});

// --- Rule 2: apps/cloud-api/openapi.json ---------------------------------------------------------

test('Rule 2: catches inline modelKey and gitToken properties on /api/runner/* routes', (t) => {
  const spec = JSON.parse(cleanFixtureFiles()['apps/cloud-api/openapi.json']);
  spec.paths['/api/runner/sessions/{sessionId}/claim'].post.responses[200].content[
    'application/json'
  ].schema = {
    type: 'object',
    properties: {
      lease: { type: 'integer' },
      modelKey: { type: 'string' },
    },
  };
  const dir = createFixtureRepo(t, {
    'apps/cloud-api/openapi.json': JSON.stringify(spec, null, 2),
  });
  const result = checkSandboxSecrets(dir);
  assert.equal(result.ok, false);
  assert.ok(result.problems.some((p) => p.includes('openapi.json') && p.includes('modelKey')));
});

test('Rule 2: catches gitToken and forbidden schema names transitively via $ref from /api/runner/*', (t) => {
  const spec = JSON.parse(cleanFixtureFiles()['apps/cloud-api/openapi.json']);
  spec.components.schemas.RunnerRenewal.properties.creds = {
    $ref: '#/components/schemas/NestedCreds',
  };
  spec.components.schemas.NestedCreds = {
    type: 'object',
    properties: {
      gitToken: { $ref: '#/components/schemas/RunnerGitToken' },
    },
  };
  spec.components.schemas.RunnerGitToken = {
    type: 'object',
    properties: { token: { type: 'string' } },
  };
  const dir = createFixtureRepo(t, {
    'apps/cloud-api/openapi.json': JSON.stringify(spec, null, 2),
  });
  const result = checkSandboxSecrets(dir);
  assert.equal(result.ok, false);
  assert.ok(result.problems.some((p) => p.includes('NestedCreds') && p.includes('gitToken')));
  assert.ok(result.problems.some((p) => p.includes('RunnerGitToken')));
});

// --- Rule 3: apps/cloud-api runner claims and routes ---------------------------------------------

test('Rule 3: catches returning modelKey or gitToken in runnerClaims.ts', (t) => {
  const dir = createFixtureRepo(t, {
    'apps/cloud-api/src/company/application/runnerClaims.ts': `
export async function claimSession(ports, sessionId) {
  const modelKey = await ports.modelKeys.keyFor('ws', 'claude');
  return {
    kind: 'claimed',
    claim: { lease: 1, modelKey: modelKey },
  };
}
export async function renewSession() {
  return { kind: 'renewed', renewal: { leaseExpiresAt: 200, stop: false, gitToken: { token: 'x' } } };
}
`,
  });
  const result = checkSandboxSecrets(dir);
  assert.equal(result.ok, false);
  assert.ok(result.problems.some((p) => p.includes('runnerClaims.ts') && p.includes('modelKey')));
  assert.ok(result.problems.some((p) => p.includes('runnerClaims.ts') && p.includes('gitToken')));
});

test('Rule 3: catches modelKey or gitToken declared in runnerContract.ts or runner.ts', (t) => {
  const dir = createFixtureRepo(t, {
    'apps/cloud-api/src/company/adapters/http/runnerContract.ts': `
export const RunnerClaim = { modelKey: 'string' };
`,
    'apps/cloud-api/src/company/adapters/http/runner.ts': `
export function sendRenewal(c, gitToken) { return c.json({ gitToken }); }
`,
  });
  const result = checkSandboxSecrets(dir);
  assert.equal(result.ok, false);
  assert.ok(result.problems.some((p) => p.includes('runnerContract.ts') && p.includes('modelKey')));
  assert.ok(result.problems.some((p) => p.includes('runner.ts') && p.includes('gitToken')));
});

// --- Rule 4: apps/runner/src/ production source --------------------------------------------------

test('Rule 4: catches ANTHROPIC_API_KEY and CONSOLA_GIT_TOKEN_FILE outside NO_LONGER_READ in runnerDecisions.ts', (t) => {
  const dir = createFixtureRepo(t, {
    'apps/runner/src/core/runnerDecisions.ts': `
export const NO_LONGER_READ = ['GIT_TOKEN', 'GH_TOKEN', 'ANTHROPIC_API_KEY', 'OPENAI_API_KEY'] as const;
export function leftoverVariables(env) {
  return NO_LONGER_READ.filter((name) => name in env);
}
export function sandboxEnvFor(start, relay) {
  return {
    ANTHROPIC_API_KEY: relay.token,
    CONSOLA_GIT_TOKEN_FILE: '/workspace/.consola/git-token',
  };
}
`,
  });
  const result = checkSandboxSecrets(dir);
  assert.equal(result.ok, false);
  assert.ok(
    result.problems.some(
      (p) => p.includes('runnerDecisions.ts') && p.includes('ANTHROPIC_API_KEY'),
    ),
  );
  assert.ok(
    result.problems.some(
      (p) => p.includes('runnerDecisions.ts') && p.includes('CONSOLA_GIT_TOKEN_FILE'),
    ),
  );
  assert.ok(
    result.problems.some((p) => p.includes('runnerDecisions.ts') && p.includes('/git-token')),
  );
});

test('Rule 4: catches reading NO_LONGER_READ by value or referencing writeGitToken in runner production files', (t) => {
  const dir = createFixtureRepo(t, {
    'apps/runner/src/core/runnerDecisions.ts': `
export const NO_LONGER_READ = ['ANTHROPIC_API_KEY', 'OPENAI_API_KEY'] as const;
export function leftoverVariables(env) {
  return NO_LONGER_READ.filter((name) => env[name] !== undefined);
}
`,
    'apps/runner/src/adapters/sandboxSessions.ts': `
export function writeGitToken() {
  return '/workspace/.consola/git-token';
}
`,
  });
  const result = checkSandboxSecrets(dir);
  assert.equal(result.ok, false);
  assert.ok(result.problems.some((p) => p.includes('NO_LONGER_READ')));
  assert.ok(
    result.problems.some((p) => p.includes('sandboxSessions.ts') && p.includes('writeGitToken')),
  );
  assert.ok(
    result.problems.some((p) => p.includes('sandboxSessions.ts') && p.includes('/git-token')),
  );
});

// --- Rule 5: packages/host/sandbox-template/ -----------------------------------------------------

test('Rule 5: catches $GIT_TOKEN, OPENAI_API_KEY, git-token, and codex login in consola-session-start', (t) => {
  const dir = createFixtureRepo(t, {
    'packages/host/sandbox-template/consola-session-start': `#!/bin/sh
echo "$GIT_TOKEN" > /workspace/.consola/git-token
printf '%s' "$OPENAI_API_KEY" | codex login --with-api-key
`,
  });
  const result = checkSandboxSecrets(dir);
  assert.equal(result.ok, false);
  for (const label of ['GIT_TOKEN', 'OPENAI_API_KEY', 'git-token', 'codex login']) {
    assert.ok(
      result.problems.some((p) => p.includes('consola-session-start') && p.includes(label)),
      `expected problem naming ${label}`,
    );
  }
});

test('Rule 5: catches reading or setting GH_TOKEN or GITHUB_TOKEN in gh wrapper while allowing pure unset', (t) => {
  const dir = createFixtureRepo(t, {
    'packages/host/sandbox-template/gh': `#!/bin/sh
unset GH_TOKEN GITHUB_TOKEN && echo "$GH_TOKEN"
curl -H "Authorization: Bearer \${GITHUB_TOKEN-}" https://api.github.com/user
`,
  });
  const result = checkSandboxSecrets(dir);
  assert.equal(result.ok, false);
  assert.equal(result.problems.length, 2);
  assert.ok(result.problems.every((p) => p.includes('gh:') && p.includes('GH_TOKEN')));
});

// --- Rule 6: packages/sandbox runtime guard ------------------------------------------------------

test('Rule 6: catches deleting sandboxFileCredentialProblem invocation from sandboxes.ts', (t) => {
  const dir = createFixtureRepo(t, {
    'packages/sandbox/src/application/sandboxes.ts': `
import { commandProblem, createOptionsProblem, sandboxFileCredentialProblem } from '../domain/rules';
export function sandboxesFrom() {
  return {
    create(options) { createOptionsProblem(options); },
    start(command) { commandProblem(command); },
    writeFile(path, bytes) {
      // sandboxFileCredentialProblem(path, bytes);
      return [path, bytes];
    },
  };
}
`,
  });
  const result = checkSandboxSecrets(dir);
  assert.equal(result.ok, false);
  assert.ok(
    result.problems.some(
      (p) => p.includes('sandboxes.ts') && p.includes('sandboxFileCredentialProblem'),
    ),
  );
});

test('Rule 6: catches removing FORBIDDEN_SANDBOX_ENV_NAMES or envProblem wiring from rules.ts', (t) => {
  const dir = createFixtureRepo(t, {
    'packages/sandbox/src/domain/rules.ts': `
export function envProblem() { return null; }
export function createOptionsProblem() { return null; }
export function commandProblem() { return null; }
export function sandboxFileCredentialProblem() { return null; }
`,
  });
  const result = checkSandboxSecrets(dir);
  assert.equal(result.ok, false);
  assert.ok(result.problems.some((p) => p.includes('FORBIDDEN_SANDBOX_ENV_NAMES')));
  assert.ok(result.problems.some((p) => p.includes('createOptionsProblem')));
  assert.ok(result.problems.some((p) => p.includes('commandProblem')));
});

// --- CLI behavior & comment strippers ------------------------------------------------------------

test('CLI exits 0 on real repo and exits 1 printing problems to stderr on a failing fixture repo', (t) => {
  const okRun = spawnSync(process.execPath, [SCRIPT_PATH], {
    cwd: REPO_ROOT,
    encoding: 'utf8',
  });
  assert.equal(okRun.status, 0, okRun.stderr);

  const badDir = createFixtureRepo(t, {
    'apps/runner/src/adapters/sandboxSessions.ts': `export const bad = 'ANTHROPIC_API_KEY';\n`,
  });
  const badRun = spawnSync(process.execPath, [SCRIPT_PATH], {
    cwd: badDir,
    encoding: 'utf8',
  });
  assert.equal(badRun.status, 1);
  assert.ok(badRun.stderr.includes('ANTHROPIC_API_KEY'));
  assert.ok(badRun.stderr.includes('sandboxSessions.ts'));
});

test('stripTsComments and stripShellComments preserve URLs, regexes, and shell escapes while stripping comments', () => {
  const ts = `
const url = 'https://github.com/sprocket/catalog-portal'; // modelKey comment
const re = /\`([^\`]*)\`/; /* gitToken block */
const tpl = \`hello \${/* ANTHROPIC_API_KEY */ 1 + 2}\`;
`;
  const strippedTs = stripTsComments(ts);
  assert.ok(strippedTs.includes('https://github.com/sprocket/catalog-portal'));
  assert.ok(strippedTs.includes('/`([^`]*)`/'));
  assert.ok(!strippedTs.includes('modelKey'));
  assert.ok(!strippedTs.includes('gitToken'));
  assert.ok(!strippedTs.includes('ANTHROPIC_API_KEY'));

  const sh = [
    '#!/bin/sh',
    '# OPENAI_API_KEY comment',
    String.raw`case "$x" in *\#*) echo "ok # kept" ;; esac # GIT_TOKEN`,
    'echo "${#sha}" $# "${x#prefix}"',
  ].join('\n');
  const strippedSh = stripShellComments(sh);
  assert.ok(!strippedSh.includes('OPENAI_API_KEY'));
  assert.ok(!strippedSh.includes('GIT_TOKEN'));
  assert.ok(strippedSh.includes(String.raw`*\#*`));
  assert.ok(strippedSh.includes('"ok # kept"'));
  assert.ok(strippedSh.includes('${#sha}'));
  assert.ok(strippedSh.includes('$#'));
  assert.ok(strippedSh.includes('${x#prefix}'));
});
