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
      appDocuments: null,
      links: null,
      forwardedHostHeader: null,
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

  it("reads the app documents' origin and the web app's, both or neither", () => {
    expect(
      loadConfig({
        ...valid,
        APP_DOCUMENTS_URL: 'http://{session}.apps.localhost:3200/',
        WEB_URL: 'http://localhost:5175/',
      }).appDocuments,
    ).toEqual({
      template: 'http://{session}.apps.localhost:3200',
      hostSuffix: '.apps.localhost',
      webOrigin: 'http://localhost:5175',
    });
    expect(
      problemsOf({ ...valid, APP_DOCUMENTS_URL: 'http://{session}.apps.localhost:3200' }),
    ).toEqual([expect.stringMatching(/^WEB_URL: /)]);
    expect(problemsOf({ ...valid, WEB_URL: 'http://localhost:5175' })).toEqual([
      expect.stringMatching(/^APP_DOCUMENTS_URL: is required when WEB_URL is set/),
    ]);
    expect(
      problemsOf({
        ...valid,
        APP_DOCUMENTS_URL: 'http://{session}.sessions.localhost:3200',
        WEB_URL: 'http://localhost:5175',
      }),
    ).toEqual([expect.stringMatching(/^APP_DOCUMENTS_URL: must name another host/)]);
    expect(
      problemsOf({ ...valid, APP_DOCUMENTS_URL: 'http://apps.localhost', WEB_URL: 'ftp://web' }),
    ).toEqual([
      expect.stringMatching(/^APP_DOCUMENTS_URL: must be/),
      expect.stringMatching(/^WEB_URL: /),
    ]);
  });

  it("reads the sandbox links' origin with the web app's, on a host of their own", () => {
    expect(
      loadConfig({
        ...valid,
        SANDBOX_LINKS_URL: 'http://{link}.links.localhost:3200/',
        WEB_URL: 'http://localhost:5175',
      }),
    ).toMatchObject({
      appDocuments: null,
      links: {
        template: 'http://{link}.links.localhost:3200',
        hostSuffix: '.links.localhost',
        webOrigin: 'http://localhost:5175',
      },
    });
    // Beside app documents, the one web app's origin serves both.
    expect(
      loadConfig({
        ...valid,
        APP_DOCUMENTS_URL: 'http://{session}.apps.localhost:3200',
        SANDBOX_LINKS_URL: 'http://{link}.links.localhost:3200',
        WEB_URL: 'http://localhost:5175',
      }).links?.hostSuffix,
    ).toBe('.links.localhost');
    expect(
      problemsOf({ ...valid, SANDBOX_LINKS_URL: 'http://{link}.links.localhost:3200' }),
    ).toEqual([expect.stringMatching(/^WEB_URL: /)]);
    expect(
      problemsOf({
        ...valid,
        SANDBOX_LINKS_URL: 'http://{session}.links.localhost:3200',
        WEB_URL: 'http://localhost:5175',
      }),
    ).toEqual([expect.stringMatching(/^SANDBOX_LINKS_URL: must be/)]);
    for (const taken of [
      'http://{link}.sessions.localhost:3200',
      'http://{link}.apps.localhost:3200',
      // Under or above a suffix of theirs: a host would be read as one or the other.
      'http://{link}.localhost:3200',
      'http://{link}.x.sessions.localhost:3200',
    ]) {
      expect(
        problemsOf({
          ...valid,
          APP_DOCUMENTS_URL: 'http://{session}.apps.localhost:3200',
          SANDBOX_LINKS_URL: taken,
          WEB_URL: 'http://localhost:5175',
        }),
      ).toEqual([expect.stringMatching(/^SANDBOX_LINKS_URL: must name another host/)]);
    }
    // The web app's host is never a link's.
    expect(
      problemsOf({
        ...valid,
        SANDBOX_LINKS_URL: 'https://{link}.links.sprocket.test',
        WEB_URL: 'https://app.links.sprocket.test',
      }),
    ).toEqual([expect.stringMatching(/^SANDBOX_LINKS_URL: must not hold the web app/)]);
  });

  it('reads FORWARDED_HOST_HEADER as a header name, lowercase, and never host', () => {
    expect(loadConfig({ ...valid, FORWARDED_HOST_HEADER: ' X-Consola-Host ' })).toMatchObject({
      forwardedHostHeader: 'x-consola-host',
    });
    expect(loadConfig({ ...valid, FORWARDED_HOST_HEADER: '' }).forwardedHostHeader).toBeNull();
    for (const notAName of ['x consola host', 'x-consola-host:', 'x-consola-host: a', 'x/host']) {
      expect(problemsOf({ ...valid, FORWARDED_HOST_HEADER: notAName })).toEqual([
        expect.stringMatching(/^FORWARDED_HOST_HEADER: must be the name of a header/),
      ]);
    }
    for (const host of ['host', 'Host', 'HOST']) {
      expect(problemsOf({ ...valid, FORWARDED_HOST_HEADER: host })).toEqual([
        expect.stringMatching(/^FORWARDED_HOST_HEADER: must not be host/),
      ]);
    }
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
