import { describe, expect, it } from 'vitest';
import { ConfigError, loadConfig } from './config.js';

const SECRET = 'sprocket-gateway-secret-0123456789abcdef';
const PUBLIC_JWK = { kty: 'OKP', crv: 'Ed25519', x: 'x-of-the-key' };

const valid = {
  GATEWAY_SECRET: SECRET,
  API_URL: 'http://127.0.0.1:3100',
  SESSION_GATEWAY_URL: 'http://{session}.sessions.localhost:3200',
  PASS_PUBLIC_KEY: JSON.stringify(PUBLIC_JWK),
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
  it('reads a full environment, on 127.0.0.1:3200 unless told otherwise', () => {
    expect(loadConfig(valid)).toEqual({
      secret: SECRET,
      apiUrl: 'http://127.0.0.1:3100',
      addressTemplate: 'http://{session}.sessions.localhost:3200',
      hostSuffix: '.sessions.localhost',
      passPublicKey: PUBLIC_JWK,
      port: 3200,
      host: '127.0.0.1',
    });
    expect(loadConfig({ ...valid, PORT: '0', HOST: '0.0.0.0' })).toMatchObject({
      port: 0,
      host: '0.0.0.0',
    });
  });

  it('names every problem at once, never quoting the secret or the key', () => {
    const problems = problemsOf({
      GATEWAY_SECRET: 'short secret',
      API_URL: 'ftp://api',
      SESSION_GATEWAY_URL: 'http://sessions.localhost',
      PASS_PUBLIC_KEY: JSON.stringify({ ...PUBLIC_JWK, d: 'd-of-the-key' }),
      PORT: 'x',
    });
    expect(problems.map((problem) => problem.split(':')[0])).toEqual([
      'GATEWAY_SECRET',
      'API_URL',
      'SESSION_GATEWAY_URL',
      'PASS_PUBLIC_KEY',
      'PORT',
    ]);
    expect(problems.join('\n')).not.toContain('short secret');
    expect(problems.join('\n')).not.toContain('d-of-the-key');
  });

  it('needs the secret, and a key with no private part', () => {
    expect(problemsOf({ ...valid, GATEWAY_SECRET: undefined })).toEqual([
      expect.stringMatching(/^GATEWAY_SECRET: is required/),
    ]);
    expect(problemsOf({ ...valid, PASS_PUBLIC_KEY: 'not json' })).toEqual([
      expect.stringMatching(/^PASS_PUBLIC_KEY: /),
    ]);
  });
});
