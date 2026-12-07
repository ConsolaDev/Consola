import { describe, expect, it } from 'vitest';
import { relaySecrets } from './compose.js';
import { ConfigError, loadConfig } from './config.js';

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
