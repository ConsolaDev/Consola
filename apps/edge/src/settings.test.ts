import { describe, expect, it } from 'vitest';
import { readSettings, SETTING_NAMES } from './settings.ts';
import type { SettingName } from './settings.ts';
import { API_ORIGIN, PROVIDER, settingsOf } from './testing/fakes.ts';

const PEM =
  '-----BEGIN PRIVATE KEY-----\nMIGHAgEAMBMGByqGSM49AgEGCCqGSM49AwEHBG0wawIBAQQg\n-----END PRIVATE KEY-----\n';

const problemsWith = (changes: Partial<Record<SettingName, string | undefined>>) => {
  const read = readSettings({ ...settingsOf(PEM), ...changes });
  return read.ok ? [] : read.problems;
};

describe("the edge's settings", () => {
  it('reads production-shaped settings', () => {
    const read = readSettings(settingsOf(PEM));
    expect(read).toEqual({
      ok: true,
      settings: {
        publicHost: 'app.consola.dev',
        relayHost: 'relay.consola.dev',
        sessionSuffix: '.consola.dev',
        linkSuffix: '.onconsola.dev',
        apiOrigin: API_ORIGIN,
        relayOrigin: 'https://consola-relay-abc123-ew.a.run.app',
        gatewayOrigin: 'https://consola-gateway-abc123-ew.a.run.app',
        google: {
          issuer: 'https://edge.consola.dev',
          subject: 'consola-edge-worker',
          keyId: 'edge-1',
          jwtAudience: `https://${PROVIDER}`,
          stsAudience: `//${PROVIDER}`,
          serviceAccount: 'consola-edge@consola-production.iam.gserviceaccount.com',
          idTokenAudience: 'consola-edge.consola-production',
        },
        privateKeyPem: PEM.trim(),
      },
    });
  });

  it('takes an origin with a slash at its end, and a template with one', () => {
    const read = readSettings({
      ...settingsOf(PEM),
      API_ORIGIN: `${API_ORIGIN}/`,
      SESSION_GATEWAY_URL: 'https://{session}.consola.dev/',
    });
    expect(read.ok && read.settings.apiOrigin).toBe(API_ORIGIN);
    expect(read.ok && read.settings.sessionSuffix).toBe('.consola.dev');
  });

  it('names every missing setting', () => {
    const read = readSettings({});
    expect(read.ok).toBe(false);
    expect(read.ok ? [] : read.problems).toEqual(
      SETTING_NAMES.map((setting) => ({ setting, problem: 'missing' })),
    );
    expect(problemsWith({ EDGE_SUBJECT: '   ' })).toEqual([
      { setting: 'EDGE_SUBJECT', problem: 'missing' },
    ]);
  });

  it.each([
    ['PUBLIC_URL', 'http://app.consola.dev'],
    ['PUBLIC_URL', 'https://app.consola.dev/app'],
    ['PUBLIC_URL', 'https://app.consola.dev?x=1'],
    ['PUBLIC_URL', 'https://user:pass@app.consola.dev'],
    ['RELAY_URL', 'relay.consola.dev'],
    ['API_ORIGIN', 'https://consola-api.a.run.app/v1'],
    ['GATEWAY_ORIGIN', 'https://localhost'],
    ['SESSION_GATEWAY_URL', 'https://{session}-x.consola.dev'],
    ['SESSION_GATEWAY_URL', 'https://s.{session}.consola.dev'],
    ['SESSION_GATEWAY_URL', 'http://{session}.consola.dev'],
    ['SESSION_GATEWAY_URL', 'https://{session}.consola.dev:8443'],
    ['SESSION_GATEWAY_URL', 'https://{session}.consola.dev/path'],
    ['SESSION_GATEWAY_URL', 'https://{link}.consola.dev'],
    ['SANDBOX_LINKS_URL', 'https://{session}.onconsola.dev'],
    ['SANDBOX_LINKS_URL', 'https://{link}.OnConsola.dev'],
    ['EDGE_ISSUER', 'edge.consola.dev'],
    ['EDGE_KEY_ID', 'edge 1'],
    ['EDGE_JWT_AUDIENCE', `//${PROVIDER}`],
    ['EDGE_STS_AUDIENCE', `https://${PROVIDER}`],
    ['EDGE_SERVICE_ACCOUNT', 'consola-edge'],
    ['EDGE_SERVICE_ACCOUNT', 'a/b@x.iam.gserviceaccount.com'],
    ['EDGE_ID_TOKEN_AUDIENCE', 'two words'],
    ['EDGE_PRIVATE_KEY', '-----BEGIN EC PRIVATE KEY-----\nAAAA\n-----END EC PRIVATE KEY-----'],
  ] as const)('refuses %s = %s, by name and never by value', (setting, value) => {
    const problems = problemsWith({ [setting]: value });
    expect(problems).toHaveLength(1);
    expect(problems[0]?.setting).toBe(setting);
    expect(JSON.stringify(problems)).not.toContain(value);
  });

  it('refuses a key with no base64 between its markers, and reads a long one at once', () => {
    const begin = '-----BEGIN PRIVATE KEY-----';
    const end = '-----END PRIVATE KEY-----';
    expect(problemsWith({ EDGE_PRIVATE_KEY: `${begin}\n \t\n${end}` })).toHaveLength(1);
    expect(problemsWith({ EDGE_PRIVATE_KEY: `${begin}\nAA=A\n${end}` })).toHaveLength(1);
    const started = performance.now();
    expect(problemsWith({ EDGE_PRIVATE_KEY: `${begin}${'\t'.repeat(200_000)}x` })).toHaveLength(1);
    expect(performance.now() - started).toBeLessThan(1000);
  });

  it('refuses one host for both the app and the relay', () => {
    expect(problemsWith({ RELAY_URL: 'https://app.consola.dev' })).toEqual([
      { setting: 'RELAY_URL', problem: 'must name another host than PUBLIC_URL' },
    ]);
  });

  it('keeps the values Google compares exactly as they are written', () => {
    const read = readSettings({ ...settingsOf(PEM), EDGE_ISSUER: 'https://edge.consola.dev/' });
    expect(read.ok && read.settings.google.issuer).toBe('https://edge.consola.dev/');
  });
});
