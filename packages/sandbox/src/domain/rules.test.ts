import { describe, expect, it } from 'vitest';
import type { Command } from './sandbox';
import {
  commandProblem,
  createOptionsProblem,
  envProblem,
  exitCodeProblem,
  exposedUrlProblem,
  FORBIDDEN_SANDBOX_ENV_NAMES,
  lifetimeProblem,
  nameProblem,
  pathProblem,
  portProblem,
  RAW_CREDENTIAL_PATTERNS,
  rawCredentialKind,
  sandboxFileCredentialProblem,
  sandboxIdProblem,
} from './rules';

describe('the request rules', () => {
  it.each([
    [{ template: 'base' }, null],
    [{ template: 'base', env: { CI: '1' } }, null],
    [{ template: '' }, /template/],
    [{ template: '   ' }, /template/],
    [{ template: 7 }, /template/],
    [null, /template/],
    [{ template: 'base', env: { '1X': 'a' } }, /not a variable name/],
    [{ template: 'base', lifetimeSeconds: 3600 }, null],
    [{ template: 'base', lifetimeSeconds: 0 }, /lifetime/],
    [{ template: 'base', lifetimeSeconds: '60' }, /lifetime/],
    [{ template: 'base', publicPorts: true }, null],
    [{ template: 'base', publicPorts: false }, null],
    [{ template: 'base', publicPorts: 'yes' }, /public ports/],
  ])('create options %j: %s', (options, problem) => {
    const found = createOptionsProblem(options as never);
    if (problem === null) expect(found).toBeNull();
    else expect(found).toMatch(problem);
  });

  it.each([
    [undefined, null],
    [{}, null],
    [{ PATH: '/bin', _under: 'x', A1: '' }, null],
    [[], /object/],
    [null, /object/],
    [{ 'A-B': 'x' }, /not a variable name/],
    [{ 'A B': 'x' }, /not a variable name/],
    [{ '': 'x' }, /not a variable name/],
    [{ A: 1 }, /string value/],
    [{ A: 'a\u0000b' }, /NUL/],
  ])('env %j: %s', (env, problem) => {
    const found = envProblem(env);
    if (problem === null) expect(found).toBeNull();
    else expect(found).toMatch(problem);
  });

  const listener = () => undefined;
  it.each<[unknown, RegExp | null]>([
    [{ argv: ['printf', 'x'] }, null],
    [{ argv: ['sh', '-c', 'echo $HOME'], cwd: '/tmp', env: { A: 'b' }, onStdout: listener }, null],
    [{ argv: ['printf', ''] }, null],
    [{ argv: [] }, /program to run/],
    [{ argv: [''] }, /program to run/],
    [{ argv: 'printf x' }, /program to run/],
    [null, /program to run/],
    [{ argv: ['printf', 3] }, /Argument 1 is not a string/],
    [{ argv: ['printf', 'a\u0000'] }, /Argument 1 holds a NUL/],
    [{ argv: ['pwd'], cwd: 'relative' }, /folder.*absolute/],
    [{ argv: ['pwd'], env: { 'NOT OK': 'x' } }, /not a variable name/],
    [{ argv: ['pwd'], onStderr: 'loud' }, /onStderr is not a function/],
    [{ argv: ['pwd'], keepOutput: false }, null],
    [{ argv: ['pwd'], keepOutput: 'no' }, /keepOutput is true or false/],
  ])('command %j: %s', (command, problem) => {
    const found = commandProblem(command as Command);
    if (problem === null) expect(found).toBeNull();
    else expect(found).toMatch(problem);
  });

  it.each([
    ['/tmp/a.txt', null],
    ['/', null],
    ['tmp/a.txt', /absolute/],
    ['', /absolute/],
    [undefined, /absolute/],
    ['/tmp/a\u0000', /NUL/],
  ])('path %j: %s', (path, problem) => {
    const found = pathProblem(path);
    if (problem === null) expect(found).toBeNull();
    else expect(found).toMatch(problem);
  });

  it.each([
    [1, true],
    [7420, true],
    [65_535, true],
    [0, false],
    [65_536, false],
    [-1, false],
    [80.5, false],
    ['80', false],
    [Number.NaN, false],
  ])('port %j is a port: %s', (port, valid) => {
    expect(portProblem(port) === null).toBe(valid);
  });

  it.each([
    [1, true],
    [300, true],
    [86_400, true],
    [0, false],
    [-1, false],
    [1.5, false],
    [Number.POSITIVE_INFINITY, false],
    [Number.NaN, false],
    [2 ** 60, false],
    ['60', false],
    [undefined, false],
  ])('lifetime %j is one: %s', (lifetime, valid) => {
    expect(lifetimeProblem(lifetime) === null).toBe(valid);
  });

  it.each([
    ['sbx-1', null],
    ['', /Attaching needs the id of a sandbox/],
    ['   ', /Attaching needs the id/],
    [7, /Attaching needs the id/],
    [undefined, /Attaching needs the id/],
  ])('sandbox id %j: %s', (sandboxId, problem) => {
    const found = sandboxIdProblem('Attaching', sandboxId);
    if (problem === null) expect(found).toBeNull();
    else expect(found).toMatch(problem);
  });
});

describe('the answer rules', () => {
  it.each([
    [0, true],
    [127, true],
    [null, true],
    [-1, false],
    [1.5, false],
    [undefined, false],
    ['0', false],
  ])('exit code %j is one: %s', (exitCode, valid) => {
    expect(exitCodeProblem(exitCode) === null).toBe(valid);
  });

  it.each([
    ['https://7420-abc.e2b.app', true],
    ['http://localhost:7420', true],
    ['https://7420-abc.e2b.app/path', true],
    ['wss://7420-abc.e2b.app', false],
    ['ftp://files.test', false],
    ['7420-abc.e2b.app', false],
    ['', false],
    [undefined, false],
  ])('exposed address %j is one: %s', (url, valid) => {
    expect(exposedUrlProblem(url) === null).toBe(valid);
  });

  it.each([
    ['sbx-1', true],
    ['', false],
    ['  ', false],
    [42, false],
  ])('name %j is one: %s', (name, valid) => {
    expect(nameProblem('an id', name) === null).toBe(valid);
  });
});

// Assembled at runtime so synthetic test fixtures do not trip static secret scanners.
const joinParts = (...parts: string[]): string => parts.join('');

const SAMPLE_RAW_CREDENTIALS: ReadonlyArray<readonly [string, string, string]> = [
  [
    'Anthropic API key',
    joinParts('sk-ant-', 'api03-sprocketTestKey0123456789'),
    'Anthropic API key',
  ],
  ['OpenAI project key', joinParts('sk-proj-', 'sprocketTestKey0123456789'), 'OpenAI API key'],
  [
    'OpenAI service account key',
    joinParts('sk-svcacct-', 'sprocketTestKey0123456789'),
    'OpenAI API key',
  ],
  ['OpenAI admin key', joinParts('sk-admin-', 'sprocketTestKey0123456789'), 'OpenAI API key'],
  [
    'OpenAI legacy key',
    joinParts('sk-', 'sprocketKey01234', 'T3BlbkFJ', 'sprocketKey01234'),
    'OpenAI API key',
  ],
  [
    'GitHub installation token',
    joinParts('ghs_', 'sprocketInstallToken0123456789'),
    'GitHub token',
  ],
  [
    'GitHub personal access token',
    joinParts('ghp_', 'sprocketPersonalToken0123456789'),
    'GitHub token',
  ],
  ['GitHub OAuth token', joinParts('gho_', 'sprocketOAuthToken0123456789'), 'GitHub token'],
  ['GitHub user-to-server token', joinParts('ghu_', 'sprocketUserToken0123456789'), 'GitHub token'],
  [
    'GitHub fine-grained token',
    joinParts('github_pat_', 'sprocketFineGrained0123456789'),
    'GitHub fine-grained token',
  ],
];

const VALID_RELAY_TOKEN = 'r9K4mPq2Xv8nLw7zJc3bYt6hFd1sAe5gUq0iOj9kMn2pQr4wSx6yVz8aBc1dEf3g';

describe('the sandbox credential rules', () => {
  it('covers every pattern in RAW_CREDENTIAL_PATTERNS', () => {
    for (const { pattern } of RAW_CREDENTIAL_PATTERNS) {
      expect(SAMPLE_RAW_CREDENTIALS.some(([, value]) => pattern.test(value))).toBe(true);
    }
  });

  it.each(SAMPLE_RAW_CREDENTIALS)(
    'recognises %s as a raw credential',
    (_label, value, expectedKind) => {
      expect(rawCredentialKind(value)).toBe(expectedKind);
      expect(rawCredentialKind(`wrapped ${value} inside text`)).toBe(expectedKind);
    },
  );

  it.each([
    ['a 64-char base64url relay token', VALID_RELAY_TOKEN],
    [
      'another base64url relay token with - and _',
      'AbCdEf0123456789-_ZyXwVu9876543210-_MnOpQr456789-_StUvWx01234567',
    ],
    ['short ghs_ mention', 'GitHub tokens start with "ghs_" or "ghp_".'],
    ['short ghs_ suffix under 12 chars', 'ghs_12345678901'],
    ['short sk-ant- mention', 'Anthropic keys start with "sk-ant-".'],
    ['short sk-ant- suffix under 12 chars', 'sk-ant-12345678901'],
    ['short sk-proj- mention', 'OpenAI project keys start with sk-proj-short'],
    ['short github_pat_ mention', 'Fine-grained tokens start with github_pat_short'],
    ['legacy marker with short sides', joinParts('sk-', 'short12345', 'T3BlbkFJ', 'short12345')],
    ['ordinary prose', 'Clone sprocket/catalog-portal through the relay.'],
  ])('does not flag %s', (_label, value) => {
    expect(rawCredentialKind(value)).toBeNull();
  });

  it.each<[string, string]>(
    FORBIDDEN_SANDBOX_ENV_NAMES.flatMap(
      (name): Array<[string, string]> => [
        [name, 'uppercase'],
        [name.toLowerCase(), 'lowercase'],
      ],
    ),
  )('refuses forbidden env var %s (%s) without quoting its value', (name, _casing) => {
    const secret = 'sensitive-sprocket-value-9999';
    const problem = envProblem({ [name]: secret });
    expect(problem).toContain(`"${name}"`);
    expect(problem).toContain('relay');
    expect(problem).not.toContain(secret);
    expect(envProblem({ [name]: '' })).toContain(`"${name}"`);
  });

  it.each(SAMPLE_RAW_CREDENTIALS)(
    'refuses %s in an arbitrary env var without quoting the secret',
    (_label, secret, expectedKind) => {
      const problem = envProblem({ MY_CUSTOM_VAR: secret });
      expect(problem).toContain('"MY_CUSTOM_VAR"');
      expect(problem).toContain(expectedKind);
      expect(problem).not.toContain(secret);
    },
  );

  it('allows relay tokens and benign documentation values in env', () => {
    expect(
      envProblem({
        CONSOLA_RELAY_TOKEN: VALID_RELAY_TOKEN,
        ANTHROPIC_AUTH_TOKEN: VALID_RELAY_TOKEN,
        DOC_NOTE: 'Never pass sk-ant- or ghs_ tokens into a sandbox.',
      }),
    ).toBeNull();
  });

  it.each([
    '/workspace/.consola/git-token',
    '/workspace/.consola/git-token.next',
    '/workspace/.consola/git-token.tmp',
    '/git-token',
    '/workspace/.consola/sub/../git-token',
    '/workspace/.consola//git-token.next',
    '/home/user/.codex/auth.json',
    '/home/user/.codex/./auth.json',
    '/home/user/.claude/.credentials.json',
    '/.codex/auth.json',
    '/.claude/.credentials.json',
  ])('refuses credential file path %s without quoting file contents', (path) => {
    const content = 'opaque-credential-payload-12345';
    const problem = sandboxFileCredentialProblem(path, new TextEncoder().encode(content));
    expect(problem).toContain(`"${path}"`);
    expect(problem).toContain('relay');
    expect(problem).not.toContain(content);
  });

  it.each(SAMPLE_RAW_CREDENTIALS)(
    'refuses %s in written file bytes without quoting the secret',
    (_label, secret, expectedKind) => {
      const problem = sandboxFileCredentialProblem(
        '/workspace/config.json',
        new TextEncoder().encode(JSON.stringify({ token: secret })),
      );
      expect(problem).toContain('"/workspace/config.json"');
      expect(problem).toContain(expectedKind);
      expect(problem).not.toContain(secret);
    },
  );

  it('refuses a raw credential embedded alongside non-UTF-8 binary bytes', () => {
    const secret = 'ghp_sprocketBinaryToken0123456789';
    const secretBytes = new TextEncoder().encode(secret);
    const binary = new Uint8Array([0xff, 0xfe, ...secretBytes, 0x80, 0xff]);
    const problem = sandboxFileCredentialProblem('/workspace/blob.bin', binary);
    expect(problem).toContain('"/workspace/blob.bin"');
    expect(problem).toContain('GitHub token');
    expect(problem).not.toContain(secret);
  });

  it('allows benign paths, relay tokens, short doc prefixes, and clean binary files', () => {
    const encode = (text: string) => new TextEncoder().encode(text);
    expect(
      sandboxFileCredentialProblem(
        '/workspace/docs/git-token-guide.md',
        encode('Mention "ghs_" and "sk-ant-".'),
      ),
    ).toBeNull();
    expect(
      sandboxFileCredentialProblem('/workspace/my-git-token', encode(VALID_RELAY_TOKEN)),
    ).toBeNull();
    expect(
      sandboxFileCredentialProblem('/home/user/.codex/config.toml', encode('model = "gpt-5"')),
    ).toBeNull();
    expect(
      sandboxFileCredentialProblem('/home/user/.claude/settings.json', encode('{}')),
    ).toBeNull();
    expect(
      sandboxFileCredentialProblem(
        '/workspace/image.bin',
        new Uint8Array([0xff, 0xfe, 0x00, 0x80]),
      ),
    ).toBeNull();
  });
});
