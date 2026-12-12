import { describe, expect, it } from 'vitest';
import { relaySecrets } from './compose.js';
import { ConfigError, DEFAULT_SESSION_UPSTREAMS, loadConfig } from './config.js';

const SECRET = 'sprocket-relay-secret-0123456789abcdef';

const valid = {
  RELAY_SECRET: SECRET,
  API_URL: 'http://127.0.0.1:3100',
};

function problemsOf(env: Record<string, string | undefined>): string[] {
  try {
    loadConfig(env);
  } catch (error) {
    if (error instanceof ConfigError) return error.problems;
    throw error;
  }
  throw new Error('expected loadConfig to throw');
}

describe('loadConfig', () => {
  it('defaults the hosts and ports, keeping INTERNAL_HOST on loopback even when HOST is set', () => {
    expect(loadConfig(valid)).toEqual({
      secret: SECRET,
      apiUrl: 'http://127.0.0.1:3100',
      host: '127.0.0.1',
      runPort: 3300,
      internalHost: '127.0.0.1',
      internalPort: 3301,
      allowLoopback: false,
      upstreams: DEFAULT_SESSION_UPSTREAMS,
    });
    expect(
      loadConfig({ ...valid, HOST: '0.0.0.0', RUN_PORT: '4300', INTERNAL_PORT: '4301' }),
    ).toMatchObject({
      host: '0.0.0.0',
      runPort: 4300,
      internalHost: '127.0.0.1',
      internalPort: 4301,
    });
    expect(loadConfig({ ...valid, HOST: '0.0.0.0', INTERNAL_HOST: '   ' })).toMatchObject({
      host: '0.0.0.0',
      internalHost: '127.0.0.1',
    });
    expect(loadConfig({ ...valid, HOST: '0.0.0.0', INTERNAL_HOST: ' 10.0.0.5 ' })).toMatchObject({
      host: '0.0.0.0',
      internalHost: '10.0.0.5',
    });
    expect(loadConfig({ ...valid, RUN_PORT: '0', INTERNAL_PORT: '0' })).toMatchObject({
      runPort: 0,
      internalPort: 0,
    });
  });

  it('refuses a short secret', () => {
    expect(problemsOf({ ...valid, RELAY_SECRET: 'sprocket-short' })).toEqual([
      expect.stringMatching(/^RELAY_SECRET: must be at least 32 printable characters/),
    ]);
    expect(problemsOf({ ...valid, RELAY_SECRET: `${SECRET} with spaces` })).toEqual([
      expect.stringMatching(/^RELAY_SECRET: /),
    ]);
    expect(problemsOf({ ...valid, RELAY_SECRET: undefined })).toEqual([
      expect.stringMatching(/^RELAY_SECRET: is required/),
    ]);
  });

  it('takes loopback as true or false, as the API does', () => {
    expect(loadConfig({ ...valid, RELAY_ALLOW_LOOPBACK: 'true' }).allowLoopback).toBe(true);
    expect(loadConfig({ ...valid, RELAY_ALLOW_LOOPBACK: 'false' }).allowLoopback).toBe(false);
    expect(loadConfig({ ...valid, RELAY_ALLOW_LOOPBACK: undefined }).allowLoopback).toBe(false);
    expect(loadConfig({ ...valid, RELAY_ALLOW_LOOPBACK: '' }).allowLoopback).toBe(false);
    for (const value of ['1', '0', 'yes', 'TRUE', 'True']) {
      expect(problemsOf({ ...valid, RELAY_ALLOW_LOOPBACK: value })).toEqual([
        expect.stringMatching(/^RELAY_ALLOW_LOOPBACK: must be true or false/),
      ]);
    }
  });

  it('needs the API as an origin', () => {
    for (const value of [undefined, 'ftp://api', 'http://127.0.0.1:3100/api', 'not a url']) {
      expect(problemsOf({ ...valid, API_URL: value })).toEqual([
        expect.stringMatching(/^API_URL: /),
      ]);
    }
    expect(loadConfig({ ...valid, API_URL: 'https://api.sprocket.example/' }).apiUrl).toBe(
      'https://api.sprocket.example',
    );
  });

  it('gives each door a port of its own', () => {
    expect(problemsOf({ ...valid, RUN_PORT: '3300', INTERNAL_PORT: '3300' })).toEqual([
      expect.stringMatching(/^INTERNAL_PORT: must differ from RUN_PORT/),
    ]);
    expect(problemsOf({ ...valid, RUN_PORT: 'x', INTERNAL_PORT: '70000' })).toEqual([
      expect.stringMatching(/^RUN_PORT: /),
      expect.stringMatching(/^INTERNAL_PORT: /),
    ]);
  });

  it('names every problem at once, never quoting the secret', () => {
    const problems = problemsOf({
      RELAY_SECRET: 'short secret',
      API_URL: 'ftp://api',
      RUN_PORT: '-1',
      INTERNAL_PORT: '1.5',
      RELAY_ALLOW_LOOPBACK: 'yes',
    });
    expect(problems.map((problem) => problem.split(':')[0])).toEqual([
      'RELAY_SECRET',
      'API_URL',
      'RUN_PORT',
      'INTERNAL_PORT',
      'RELAY_ALLOW_LOOPBACK',
    ]);
    expect(problems.join('\n')).not.toContain('short secret');
  });

  it('accepts loopback upstream overrides only when RELAY_ALLOW_LOOPBACK=true', () => {
    const overrides = {
      RELAY_ANTHROPIC_URL: 'http://127.0.0.1:4101/',
      RELAY_OPENAI_URL: 'http://[::1]:4102',
      RELAY_GITHUB_GIT_URL: 'https://localhost:4103',
      RELAY_GITHUB_API_URL: 'http://localhost:4104/',
    };
    expect(loadConfig({ ...valid, RELAY_ALLOW_LOOPBACK: 'true', ...overrides }).upstreams).toEqual({
      anthropic: 'http://127.0.0.1:4101',
      openai: 'http://[::1]:4102',
      githubGit: 'https://localhost:4103',
      githubApi: 'http://localhost:4104',
    });

    // Any override is refused when RELAY_ALLOW_LOOPBACK is false or unset.
    for (const flag of [undefined, '', 'false']) {
      for (const [name, value] of Object.entries(overrides)) {
        const problems = problemsOf({ ...valid, RELAY_ALLOW_LOOPBACK: flag, [name]: value });
        expect(problems).toEqual([
          expect.stringMatching(
            new RegExp(`^${name}: may be set only when RELAY_ALLOW_LOOPBACK=true`),
          ),
        ]);
      }
    }
  });

  it('refuses non-loopback or dirty upstream override URLs and never quotes credentials', () => {
    const badUrls = [
      'https://api.anthropic.com',
      'https://evil.example',
      'http://127.0.0.2:8080',
      'http://0.0.0.0:8080',
      'http://10.0.0.5:8080',
      'http://169.254.169.254',
      'ftp://127.0.0.1:8080',
      'http://127.0.0.1:8080/v1',
      'http://127.0.0.1:8080?token=secret-value',
      'http://127.0.0.1:8080#frag',
      'http://user:super-secret@127.0.0.1:8080',
      'http://:super-secret@127.0.0.1:8080',
      'not-a-url',
    ];
    for (const envName of [
      'RELAY_ANTHROPIC_URL',
      'RELAY_OPENAI_URL',
      'RELAY_GITHUB_GIT_URL',
      'RELAY_GITHUB_API_URL',
    ] as const) {
      for (const bad of badUrls) {
        const problems = problemsOf({
          ...valid,
          RELAY_ALLOW_LOOPBACK: 'true',
          [envName]: bad,
        });
        expect([envName, bad, problems]).toEqual([
          envName,
          bad,
          [
            expect.stringMatching(
              new RegExp(`^${envName}: must be a clean http or https loopback origin`),
            ),
          ],
        ]);
        expect(problems.join('\n')).not.toContain('super-secret');
        expect(problems.join('\n')).not.toContain('secret-value');
      }
    }
  });
});

describe('the secrets the logger scrubs', () => {
  /** Names that look secret but hold no secret, each with its reason. None yet. */
  const NOT_SECRET: Record<string, string> = {};
  const LOOKS_SECRET = /secret|key|token|password|credential/i;

  it('hold every field of the configuration whose name looks secret', () => {
    const config = loadConfig(valid);
    const listed = relaySecrets(config)();
    const secretLooking = Object.keys(config).filter(
      (name) => LOOKS_SECRET.test(name) && !(name in NOT_SECRET),
    );
    expect(secretLooking).toContain('secret');
    for (const name of secretLooking) {
      const value = config[name as keyof typeof config];
      expect([name, listed.includes(String(value))]).toEqual([name, true]);
    }
  });
});
