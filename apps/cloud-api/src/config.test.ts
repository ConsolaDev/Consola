import { isIP } from 'node:net';
import { describe, expect, it } from 'vitest';
import {
  ConfigError,
  DEFAULT_HOST,
  hostInUrl,
  loadConfig,
  secretsOf,
  seedProbeHosts,
  seedRefusal,
} from './config.js';
import type { CloudConfig } from './config.js';

const valid = {
  DATABASE_URL: 'pglite:memory',
  BETTER_AUTH_SECRET: 'x'.repeat(32),
  PUBLIC_URL: 'http://localhost:5175',
  GOOGLE_CLIENT_ID: 'id.apps.googleusercontent.com',
  GOOGLE_CLIENT_SECRET: 's',
};

function failureOf(env: Record<string, string | undefined>): ConfigError {
  try {
    loadConfig(env);
  } catch (error) {
    if (error instanceof ConfigError) return error;
    throw error;
  }
  throw new Error('expected loadConfig to throw');
}

describe('loadConfig', () => {
  it('loads a full environment', () => {
    expect(loadConfig(valid)).toEqual({
      databaseUrl: 'pglite:memory',
      authSecret: 'x'.repeat(32),
      publicUrl: 'http://localhost:5175',
      host: DEFAULT_HOST,
      port: 3100,
      trustedProxies: [],
      region: 'eu',
      allowedEmailDomains: null,
      google: { clientId: 'id.apps.googleusercontent.com', clientSecret: 's' },
      githubSignIn: null,
      github: null,
      githubApiUrl: null,
      githubPublicCatalogToken: null,
      githubWebhookSecret: null,
      runner: null,
      gateway: null,
      relay: null,
      email: null,
      connectionSecretsKey: null,
      slackPublicUrl: 'http://localhost:5175',
      sandboxHosts: { suffixes: ['e2b.app'], local: false },
      relayLoopback: false,
      mcpOAuthClients: [],
    });
  });

  it('reads GITHUB_PUBLIC_CATALOG_TOKEN, null when unset or empty, and rejects whitespace without echoing it', () => {
    expect(
      loadConfig({ ...valid, GITHUB_PUBLIC_CATALOG_TOKEN: 'ghp_publicCatalogToken123' })
        .githubPublicCatalogToken,
    ).toBe('ghp_publicCatalogToken123');
    expect(
      loadConfig({ ...valid, GITHUB_PUBLIC_CATALOG_TOKEN: '' }).githubPublicCatalogToken,
    ).toBeNull();
    const bad = 'ghp_secret with spaces';
    const error = failureOf({ ...valid, GITHUB_PUBLIC_CATALOG_TOKEN: bad });
    expect(error.message).toMatch(/GITHUB_PUBLIC_CATALOG_TOKEN/);
    expect(error.message).not.toContain(bad);
  });

  it('reads RELAY_ALLOW_LOOPBACK, false when unset or empty', () => {
    expect(loadConfig({ ...valid, RELAY_ALLOW_LOOPBACK: 'true' }).relayLoopback).toBe(true);
    expect(loadConfig({ ...valid, RELAY_ALLOW_LOOPBACK: '' }).relayLoopback).toBe(false);
    expect(() => loadConfig({ ...valid, RELAY_ALLOW_LOOPBACK: 'yes' })).toThrow(
      /RELAY_ALLOW_LOOPBACK/,
    );
  });

  describe("the sessions' host addresses", () => {
    it('are under e2b.app, with no local sandboxes, when unset or empty', () => {
      const expected = { suffixes: ['e2b.app'], local: false };
      expect(loadConfig(valid).sandboxHosts).toEqual(expected);
      expect(
        loadConfig({ ...valid, SANDBOX_HOST_SUFFIXES: '', LOCAL_SANDBOXES: '' }).sandboxHosts,
      ).toEqual(expected);
    });

    it('read a comma list of host names, lowercased, and LOCAL_SANDBOXES', () => {
      expect(
        loadConfig({
          ...valid,
          SANDBOX_HOST_SUFFIXES: ' E2B.app, sandboxes.sprocket.example ,',
          LOCAL_SANDBOXES: 'true',
        }).sandboxHosts,
      ).toEqual({ suffixes: ['e2b.app', 'sandboxes.sprocket.example'], local: true });
    });

    it.each([
      ['a scheme', 'https://e2b.app'],
      ['a port', 'e2b.app:443'],
      ['a leading dot', '.e2b.app'],
      ['one label', 'localhost'],
      ['an IP address', '10.0.0.7'],
    ])('refuse a suffix with %s', (_, suffix) => {
      expect(failureOf({ ...valid, SANDBOX_HOST_SUFFIXES: suffix }).problems).toEqual([
        'SANDBOX_HOST_SUFFIXES: must be host names separated by commas, such as e2b.app, with no scheme, port or leading dot',
      ]);
    });

    it('refuse LOCAL_SANDBOXES that is not true or false', () => {
      expect(failureOf({ ...valid, LOCAL_SANDBOXES: 'yes' }).problems).toEqual([
        'LOCAL_SANDBOXES: must be true or false',
      ]);
    });
  });

  describe("GitHub's API address", () => {
    it('is null when unset or empty', () => {
      expect(loadConfig(valid).githubApiUrl).toBeNull();
      expect(loadConfig({ ...valid, GITHUB_API_URL: '' }).githubApiUrl).toBeNull();
    });

    it('is refused without LOCAL_SANDBOXES=true, whatever its scheme', () => {
      for (const GITHUB_API_URL of ['https://ghe.sprocket.example', 'http://127.0.0.1:4010']) {
        const { problems } = failureOf({ ...valid, GITHUB_API_URL });
        expect(problems).toHaveLength(1);
        expect(problems[0]).toMatch(/^GITHUB_API_URL: .*tests/);
        expect(problems[0]).not.toContain(GITHUB_API_URL);
      }
    });

    it('takes an https origin with LOCAL_SANDBOXES=true, and keeps only the origin', () => {
      const local = { ...valid, LOCAL_SANDBOXES: 'true' };
      expect(
        loadConfig({ ...local, GITHUB_API_URL: 'https://ghe.sprocket.example' }).githubApiUrl,
      ).toBe('https://ghe.sprocket.example');
      expect(
        loadConfig({ ...local, GITHUB_API_URL: 'https://ghe.sprocket.example:8443/' }).githubApiUrl,
      ).toBe('https://ghe.sprocket.example:8443');
    });

    it('takes http on loopback with LOCAL_SANDBOXES=true', () => {
      for (const url of ['http://127.0.0.1:4010', 'http://localhost:4010', 'http://[::1]:4010']) {
        expect(
          loadConfig({ ...valid, GITHUB_API_URL: url, LOCAL_SANDBOXES: 'true' }).githubApiUrl,
        ).toBe(url);
      }
    });

    it.each([
      ['another scheme', 'ftp://x.example'],
      ['http off loopback', 'http://ghe.sprocket.example'],
      ['no URL', 'not a url'],
      ['a path', 'https://ghe.sprocket.example/api/v3'],
      ['a query', 'https://ghe.sprocket.example/?a=1'],
      ['a hash', 'https://ghe.sprocket.example/#a'],
      ['a username', 'https://sprocket-user@ghe.sprocket.example'],
      ['a password', 'https://sprocket-user:sprocket-pass@ghe.sprocket.example'],
    ])('refuse %s, never quoting the value', (_, value) => {
      const { problems } = failureOf({
        ...valid,
        GITHUB_API_URL: value,
        LOCAL_SANDBOXES: 'true',
      });
      expect(problems).toHaveLength(1);
      expect(problems[0]).toMatch(/^GITHUB_API_URL: /);
      expect(problems[0]).not.toContain('sprocket-pass');
      expect(problems[0]).not.toContain('sprocket-user');
      expect(problems[0]).not.toContain(value);
    });
  });

  describe('the region', () => {
    it('is eu when unset or empty', () => {
      expect(loadConfig(valid).region).toBe('eu');
      expect(loadConfig({ ...valid, REGION: '' }).region).toBe('eu');
    });

    it('reads REGION', () => {
      expect(loadConfig({ ...valid, REGION: 'us' }).region).toBe('us');
    });

    it('refuses a region that is not listed', () => {
      for (const region of ['EU', 'ap', 'eu-west']) {
        const failure = failureOf({ ...valid, REGION: region });
        expect(failure.problems).toEqual([expect.stringMatching(/^REGION: must be one of eu, us/)]);
      }
    });
  });

  it('ignores the settings the two apps it replaced read', () => {
    const old = {
      CELL_TOKEN_PRIVATE_KEY: 'not-a-key',
      CELL_URL_EU: 'acme-cell',
      CELL_PUBLIC_KEY_EU: 'nope',
      CLOUD_GLOBAL_URL: 'ftp://global.sprocket.test',
    };
    expect(loadConfig({ ...valid, ...old })).toEqual(loadConfig(valid));
  });

  describe("the GitHub App's webhook secret", () => {
    const secret = 'sprocket-webhook-secret-0123456789abcdef';

    it('is read as it is, whatever else is set', () => {
      expect(loadConfig({ ...valid, GITHUB_WEBHOOK_SECRET: secret }).githubWebhookSecret).toBe(
        secret,
      );
    });

    it('is optional, and an empty one counts as unset', () => {
      expect(loadConfig({ ...valid, GITHUB_WEBHOOK_SECRET: '' }).githubWebhookSecret).toBeNull();
    });

    it('is refused when shorter than 32 characters, without being quoted', () => {
      const failure = failureOf({ ...valid, GITHUB_WEBHOOK_SECRET: 'sprocket-short' });
      expect(failure.problems).toEqual([
        expect.stringMatching(/^GITHUB_WEBHOOK_SECRET: must be at least 32 characters/),
      ]);
      expect(failure.message).not.toContain('sprocket-short');
    });
  });

  describe("the GitHub App's settings", () => {
    const app = {
      GITHUB_APP_CLIENT_ID: 'Iv23liSprocketTest',
      GITHUB_APP_CLIENT_SECRET: 'sprocket-client-secret',
      GITHUB_APP_SLUG: 'consola-dev',
      GITHUB_APP_PRIVATE_KEY_PATH: '/keys/github-app.pem',
    };

    it('reads all four', () => {
      expect(loadConfig({ ...valid, ...app }).github).toEqual({
        clientId: 'Iv23liSprocketTest',
        clientSecret: 'sprocket-client-secret',
        slug: 'consola-dev',
        privateKeyPath: '/keys/github-app.pem',
      });
    });

    it('are optional together, and an empty one counts as unset', () => {
      const empty = Object.fromEntries(Object.keys(app).map((name) => [name, '']));
      expect(loadConfig({ ...valid, ...empty, GITHUB_APP_ID: '' }).github).toBeNull();
    });

    it('do not need the app ID or the webhook secret', () => {
      expect(
        loadConfig({ ...valid, ...app, GITHUB_APP_ID: '', GITHUB_WEBHOOK_SECRET: '' }).github,
      ).not.toBeNull();
    });

    it('refuse a half-set app, naming each one missing', () => {
      const failure = failureOf({ ...valid, GITHUB_APP_SLUG: 'consola-dev' });
      expect(failure.problems).toEqual([
        expect.stringMatching(/^GITHUB_APP_CLIENT_ID: is required once any/),
        expect.stringMatching(/^GITHUB_APP_CLIENT_SECRET: is required once any/),
        expect.stringMatching(/^GITHUB_APP_PRIVATE_KEY_PATH: is required once any/),
      ]);
    });

    it('refuse a slug that is not one, alongside the other problems', () => {
      const failure = failureOf({
        ...valid,
        ...app,
        GITHUB_APP_SLUG: 'https://github.com/apps/consola-dev',
        BETTER_AUTH_SECRET: 'short',
      });
      expect(failure.problems).toEqual([
        expect.stringContaining('BETTER_AUTH_SECRET'),
        expect.stringMatching(/^GITHUB_APP_SLUG: must be the name in the app's address/),
      ]);
    });

    it('never quote the client secret', () => {
      const failure = failureOf({ ...valid, GITHUB_APP_CLIENT_SECRET: 'sprocket-secret-value' });
      expect(failure.message).not.toContain('sprocket-secret-value');
    });
  });

  describe('API_HOST', () => {
    it('is 127.0.0.1 when unset, empty or whitespace-only', () => {
      expect(loadConfig(valid).host).toBe('127.0.0.1');
      expect(loadConfig({ ...valid, API_HOST: '' }).host).toBe('127.0.0.1');
      expect(loadConfig({ ...valid, API_HOST: '   \t ' }).host).toBe('127.0.0.1');
    });

    it('is the only setting read: a HOST, which some shells export, changes nothing', () => {
      expect(loadConfig({ ...valid, HOST: '0.0.0.0' }).host).toBe('127.0.0.1');
      expect(loadConfig({ ...valid, HOST: 'not a host' }).host).toBe('127.0.0.1');
      expect(loadConfig({ ...valid, HOST: '0.0.0.0', API_HOST: '::1' }).host).toBe('::1');
    });

    const addresses = [
      '0.0.0.0',
      '127.0.0.1',
      '10.1.2.3',
      '::',
      '::1',
      'fe80::1',
      'fe80::1%eth0',
      '::ffff:10.0.0.1',
      '2001:db8:0:0:0:0:0:7',
    ];

    it.each(addresses)('reads the address %s as it is', (host) => {
      expect(isIP(host)).not.toBe(0);
      expect(loadConfig({ ...valid, API_HOST: host }).host).toBe(host);
    });

    it.each([
      [' 0.0.0.0 ', '0.0.0.0'],
      ['localhost', 'localhost'],
      ['api.internal', 'api.internal'],
      ['api_1.consola_default', 'api_1.consola_default'],
      ['api.internal.', 'api.internal.'],
      ['3com.internal', '3com.internal'],
      ['10.internal', '10.internal'],
    ])('reads %s as %s', (raw, expected) => {
      expect(loadConfig({ ...valid, API_HOST: raw }).host).toBe(expected);
    });

    it.each([
      ['inner whitespace', '127.0.0.1 0.0.0.0'],
      ['a tab inside', '0.0.0.0\t1'],
      ['a scheme', 'http://0.0.0.0'],
      ['a port', '0.0.0.0:3100'],
      ['a hostname with a port', 'localhost:3100'],
      ['a path', 'localhost/api'],
      ['a query', 'localhost?x=1'],
      ['brackets around IPv6', '[::1]'],
      ['an out-of-range IPv4', '999.999.999.999'],
      ['an empty label', 'foo..bar'],
      ['two trailing dots', 'foo..'],
      ['only a dot', '.'],
      ['a label that starts with a dash', '-foo.bar'],
      ['a bare zero, which binds 0.0.0.0', '0'],
      ['a bare number', '3100'],
      ['a leading zero in an IPv4', '010.0.0.1'],
      ['a hex IPv4', '0x7f.1'],
      ['a hex last label', 'foo.0x7f'],
      ['an empty hex last label', 'foo.0x'],
      ['a short IPv4', '127.1'],
      ['a numeric last label', 'foo.1'],
      ['a trailing dot after an IPv4', '127.0.0.1.'],
      ['an IPv6 with two gaps', '1::2::3'],
      ['an empty zone', 'fe80::1%'],
      ['a zone with a path', 'fe80::1%eth0/x'],
      ['a zone on an IPv4', '10.0.0.1%eth0'],
      ['a zone on a name', 'localhost%eth0'],
    ])('refuses an API_HOST with %s', (_what, host) => {
      const failure = failureOf({ ...valid, API_HOST: host });
      expect(failure.problems).toEqual([
        'API_HOST: must be a host name or IP address with no scheme, port or spaces',
      ]);
    });

    it.each([
      ['127.0.0.1', '127.0.0.1'],
      ['localhost', 'localhost'],
      ['::1', '[::1]'],
      ['fe80::1%eth0', '[fe80::1%25eth0]'],
    ])('%s is written in an address as %s', (host, expected) => {
      expect(hostInUrl(host)).toBe(expected);
    });
  });

  describe('ALLOWED_EMAIL_DOMAINS', () => {
    it('lets every verified address in when unset or empty', () => {
      expect(loadConfig(valid).allowedEmailDomains).toBeNull();
      expect(loadConfig({ ...valid, ALLOWED_EMAIL_DOMAINS: '' }).allowedEmailDomains).toBeNull();
    });

    it('reads domains separated by commas, lowercase', () => {
      expect(
        loadConfig({ ...valid, ALLOWED_EMAIL_DOMAINS: ' Sprocket.test, cog-wheel.example.test ,' })
          .allowedEmailDomains,
      ).toEqual(['sprocket.test', 'cog-wheel.example.test']);
    });

    it('refuses a list that names no domain, rather than let nobody in', () => {
      expect(failureOf({ ...valid, ALLOWED_EMAIL_DOMAINS: ' , ' }).problems).toEqual([
        'ALLOWED_EMAIL_DOMAINS: names no domain: list one at least, or leave it unset to let every verified address in',
      ]);
    });

    it('refuses an address, naming it', () => {
      expect(
        failureOf({ ...valid, ALLOWED_EMAIL_DOMAINS: 'sprocket.test,@cogwheel.test' }).problems,
      ).toEqual(['ALLOWED_EMAIL_DOMAINS: "@cogwheel.test" is an address: write its domain alone']);
    });

    it.each([
      'sprocket',
      'sprocket.test/',
      'https://sprocket.test',
      '-sprocket.test',
      'sprocket..test',
      'sprocket test',
    ])('refuses %s, naming it', (entry) => {
      expect(failureOf({ ...valid, ALLOWED_EMAIL_DOMAINS: entry }).problems).toEqual([
        `ALLOWED_EMAIL_DOMAINS: "${entry}" is not a domain such as example.com`,
      ]);
    });
  });

  describe('TRUSTED_PROXIES', () => {
    it('is none when unset, empty or only commas and spaces', () => {
      expect(loadConfig(valid).trustedProxies).toEqual([]);
      expect(loadConfig({ ...valid, TRUSTED_PROXIES: '' }).trustedProxies).toEqual([]);
      expect(loadConfig({ ...valid, TRUSTED_PROXIES: ' , ' }).trustedProxies).toEqual([]);
    });

    it('reads addresses and ranges separated by commas', () => {
      expect(
        loadConfig({
          ...valid,
          TRUSTED_PROXIES: ' 10.0.0.0/8,192.0.2.7 , 2001:db8::1,fd00::/8, ',
        }).trustedProxies,
      ).toEqual(['10.0.0.0/8', '192.0.2.7', '2001:db8::1', 'fd00::/8']);
    });

    it.each([
      'proxy.internal',
      '10.0.0.0/33',
      '10.0.0.0/',
      '10.0.0.0/8/8',
      '10.0.0/8',
      '010.0.0.1',
      '10.0.0.1:443',
      'fd00::/129',
      '[fd00::1]',
      'fe80::1%eth0',
      '10.0.0.1 10.0.0.2',
    ])('refuses %s, naming it', (entry) => {
      const failure = failureOf({ ...valid, TRUSTED_PROXIES: `192.0.2.7,${entry}` });
      expect(failure.problems).toEqual([
        `TRUSTED_PROXIES: "${entry}" is not an IP address or a range of them (such as 10.0.4.0/28)`,
      ]);
    });

    it.each(['0.0.0.0/0', '10.0.0.0/0', '::/0', 'fd00::/0', '::ffff:0.0.0.0/0'])(
      'refuses %s, which trusts everybody',
      (entry) => {
        const failure = failureOf({ ...valid, TRUSTED_PROXIES: entry });
        expect(failure.problems).toEqual([
          `TRUSTED_PROXIES: "${entry}" trusts every address: name your own proxies alone`,
        ]);
      },
    );

    it.each(['::ffff:10.0.0.1', '::ffff:a00:1', '::ffff:10.0.0.0/104', '::ffff:0a00:0000/8'])(
      'refuses %s, an IPv4 address written as IPv6',
      (entry) => {
        const failure = failureOf({ ...valid, TRUSTED_PROXIES: entry });
        expect(failure.problems).toEqual([
          `TRUSTED_PROXIES: "${entry}" is an IPv4 address written as IPv6: write it as IPv4`,
        ]);
      },
    );

    it.each([
      ['64:ff9b::10.0.0.1', '64:ff9b::a00:1'],
      ['64:ff9b::10.0.0.0/120', '64:ff9b::a00:0/120'],
      ['::10.0.0.1', '::a00:1'],
      ['2001:DB8:0:0:0:0:0:1', '2001:db8::1'],
      // Better Auth reads this one, as written, as the IPv4 address 1.2.3.4.
      ['2001:db8:0:0:0:ffff:1.2.3.4', '2001:db8::ffff:102:304'],
    ])('reads the IPv6 %s in its one spelling, %s', (entry, expected) => {
      const config = loadConfig({ ...valid, TRUSTED_PROXIES: entry });
      expect(config.trustedProxies).toEqual([expected]);
    });

    it('names every entry that is wrong', () => {
      expect(failureOf({ ...valid, TRUSTED_PROXIES: 'a,10.0.0.0/8,::/0' }).problems).toEqual([
        'TRUSTED_PROXIES: "a" is not an IP address or a range of them (such as 10.0.4.0/28)',
        'TRUSTED_PROXIES: "::/0" trusts every address: name your own proxies alone',
      ]);
    });
  });

  describe('PORT', () => {
    it('reads PORT when set', () => {
      expect(loadConfig({ ...valid, PORT: '4000' }).port).toBe(4000);
    });

    it('takes an empty PORT as unset', () => {
      expect(loadConfig({ ...valid, PORT: '' }).port).toBe(3100);
    });

    it('refuses a port out of range, or no number', () => {
      for (const port of ['0', '65536', '31.5', 'abc']) {
        const failure = failureOf({ ...valid, PORT: port });
        expect(failure.problems).toEqual([expect.stringMatching(/^PORT: /)]);
      }
    });
  });

  it('drops a trailing slash from PUBLIC_URL', () => {
    expect(loadConfig({ ...valid, PUBLIC_URL: 'http://localhost:5175/' }).publicUrl).toBe(
      'http://localhost:5175',
    );
  });

  it('refuses PUBLIC_URL with a path', () => {
    const failure = failureOf({ ...valid, PUBLIC_URL: 'http://localhost:5175/app' });
    expect(failure.problems.join('\n')).toContain('PUBLIC_URL');
  });

  it('accepts postgres, postgresql and pglite database URLs', () => {
    for (const url of [
      'postgres://u:p@localhost:5432/cloud',
      'postgresql://u:p@localhost:5432/cloud',
      'pglite:memory',
      'pglite:./.data/cloud-db',
    ]) {
      expect(loadConfig({ ...valid, DATABASE_URL: url }).databaseUrl).toBe(url);
    }
  });

  it('refuses an unknown database scheme', () => {
    const failure = failureOf({ ...valid, DATABASE_URL: 'mysql://x' });
    expect(failure.problems).toEqual([expect.stringMatching(/^DATABASE_URL: /)]);
  });

  it('refuses a short secret', () => {
    const failure = failureOf({ ...valid, BETTER_AUTH_SECRET: 'x'.repeat(31) });
    expect(failure.problems.join('\n')).toContain('BETTER_AUTH_SECRET');
  });

  it('ignores the organisation settings an older .env still has', () => {
    expect(loadConfig({ ...valid, ORG_NAME: 'Sprocket', ORG_SLUG: 'Sprocket Inc' })).toEqual(
      loadConfig(valid),
    );
  });

  it('names every problem at once', () => {
    const failure = failureOf({ REGION: 'ap' });
    for (const name of [
      'DATABASE_URL',
      'BETTER_AUTH_SECRET',
      'PUBLIC_URL',
      'GOOGLE_CLIENT_ID',
      'GOOGLE_CLIENT_SECRET',
      'REGION',
    ]) {
      expect(failure.problems.some((p) => p.startsWith(`${name}:`))).toBe(true);
      expect(failure.message).toContain(name);
    }
  });
});

// Stand-ins, never real credentials: a runner secret, a pass key's JWK on one line, and a
// session secrets key (32 bytes in base64).
const SECRET = 'sprocket-runner-secret-0123456789abcdef';
const JWK = { kty: 'OKP', crv: 'Ed25519', x: 'x-of-the-key', d: 'd-of-the-key' };
const SESSION_KEY = 'c3Byb2NrZXQtc2Vzc2lvbi1zZWNyZXRzLWtleS0wMTI=';
const CONNECTION_KEY = 'c3Byb2NrZXQtY29ubmVjdGlvbi1zZWNyZXRzLWtleSE=';
const PREVIOUS = 'sprocket-runner-previous-0123456789abcdef';
// The runner's three settings, and the key that opens each claim's sealed model key.
const runner = {
  RUNNER_SECRET: SECRET,
  PASS_PRIVATE_KEY: JSON.stringify(JWK),
  SESSION_SECRETS_KEY: SESSION_KEY,
  CONNECTION_SECRETS_KEY: CONNECTION_KEY,
};

describe('loadConfig, the runner and its passes', () => {
  it('has no runner when none of its three settings is set, or each is empty', () => {
    expect(loadConfig(valid).runner).toBeNull();
    expect(
      loadConfig({
        ...valid,
        RUNNER_SECRET: '',
        RUNNER_WORKSPACE_ID: '',
        PASS_PRIVATE_KEY: '',
        SESSION_SECRETS_KEY: '',
      }).runner,
    ).toBeNull();
  });

  it("reads the shared pool's runner, the key as the JSON object it holds, with the pool defaults", () => {
    const expected = {
      secrets: [SECRET],
      passPrivateKey: JWK,
      sessionSecretsKey: SESSION_KEY,
      pool: { maxSessionsPerWorkspace: 5, startWaitSeconds: 900, leaseSeconds: 90 },
    };
    expect(loadConfig({ ...valid, ...runner }).runner).toEqual(expected);
    // An empty RUNNER_WORKSPACE_ID, as an older `.env` leaves it, is unset.
    expect(loadConfig({ ...valid, ...runner, RUNNER_WORKSPACE_ID: '' }).runner).toEqual(expected);
  });

  it.each([
    ['beside the runner', runner],
    ['alone', {}],
  ])('refuses a leftover RUNNER_WORKSPACE_ID %s, naming it', (_what, settings) => {
    const failure = failureOf({ ...valid, ...settings, RUNNER_WORKSPACE_ID: 'acme' });
    expect(failure.problems).toEqual([
      'RUNNER_WORKSPACE_ID: no longer read: the shared pool serves every workspace (remove it)',
    ]);
  });

  it("reads the pool's settings, the wait in seconds, and both secrets in order", () => {
    const { runner: read } = loadConfig({
      ...valid,
      ...runner,
      RUNNER_SECRET_PREVIOUS: PREVIOUS,
      SHARED_POOL_MAX_SESSIONS: '100',
      SHARED_POOL_START_WAIT_MINUTES: '120',
      RUNNER_LEASE_SECONDS: '6',
    });
    expect(read?.secrets).toEqual([SECRET, PREVIOUS]);
    expect(read?.pool).toEqual({
      maxSessionsPerWorkspace: 100,
      startWaitSeconds: 7200,
      leaseSeconds: 6,
    });
  });

  it('refuses the runner without CONNECTION_SECRETS_KEY, naming it', () => {
    const failure = failureOf({ ...valid, ...runner, CONNECTION_SECRETS_KEY: undefined });
    expect(failure.problems).toEqual([expect.stringMatching(/^CONNECTION_SECRETS_KEY: /)]);
  });

  it.each([
    ['SHARED_POOL_MAX_SESSIONS', '0'],
    ['SHARED_POOL_MAX_SESSIONS', '101'],
    ['SHARED_POOL_MAX_SESSIONS', '2.5'],
    ['SHARED_POOL_START_WAIT_MINUTES', '0'],
    ['SHARED_POOL_START_WAIT_MINUTES', '121'],
    ['RUNNER_LEASE_SECONDS', '5'],
    ['RUNNER_LEASE_SECONDS', '601'],
    ['RUNNER_LEASE_SECONDS', 'soon'],
  ])('refuses %s=%s', (name, value) => {
    const failure = failureOf({ ...valid, ...runner, [name]: value });
    expect(failure.problems).toEqual([expect.stringMatching(new RegExp(`^${name}: `))]);
  });

  it.each([
    ['equal to RUNNER_SECRET', { RUNNER_SECRET_PREVIOUS: SECRET }, 'RUNNER_SECRET'],
    [
      'equal to GATEWAY_SECRET',
      {
        RUNNER_SECRET_PREVIOUS: PREVIOUS,
        GATEWAY_SECRET: PREVIOUS,
        SESSION_GATEWAY_URL: 'https://{session}.sessions.sprocket.test',
      },
      'GATEWAY_SECRET',
    ],
    [
      'equal to RELAY_SECRET',
      {
        RUNNER_SECRET_PREVIOUS: PREVIOUS,
        RELAY_SECRET: PREVIOUS,
        RELAY_URL: 'https://relay.sprocket.test',
        RELAY_INTERNAL_URL: 'https://relay.internal.sprocket.test',
      },
      'RELAY_SECRET',
    ],
  ])('refuses a RUNNER_SECRET_PREVIOUS %s, never quoting it', (_what, extra, other) => {
    const failure = failureOf({ ...valid, ...runner, ...extra });
    expect(failure.problems).toContainEqual(
      expect.stringMatching(
        new RegExp(`^RUNNER_SECRET_PREVIOUS: must not be the same value as ${other}`),
      ),
    );
    expect(failure.message).not.toContain(PREVIOUS);
    expect(failure.message).not.toContain(SECRET);
  });

  it('refuses a RUNNER_SECRET_PREVIOUS that is not a header-safe secret, never quoting it', () => {
    const failure = failureOf({
      ...valid,
      ...runner,
      RUNNER_SECRET_PREVIOUS: 'sprocket previous secret 0123456789abcdef',
    });
    expect(failure.problems).toEqual([expect.stringMatching(/^RUNNER_SECRET_PREVIOUS: /)]);
    expect(failure.message).not.toContain('sprocket previous secret');
  });

  it('refuses a RUNNER_SECRET_PREVIOUS with no RUNNER_SECRET', () => {
    const failure = failureOf({ ...valid, RUNNER_SECRET_PREVIOUS: PREVIOUS });
    expect(failure.problems).toContainEqual(expect.stringMatching(/^RUNNER_SECRET_PREVIOUS: /));
    expect(failure.message).not.toContain(PREVIOUS);
  });

  it.each([['RUNNER_SECRET'], ['PASS_PRIVATE_KEY'], ['SESSION_SECRETS_KEY']] as const)(
    'refuses the other two without %s, so no session starts without a key',
    (left) => {
      for (const unset of [undefined, '']) {
        const failure = failureOf({ ...valid, ...runner, [left]: unset });
        expect(failure.problems).toEqual([expect.stringMatching(new RegExp(`^${left}: `))]);
        expect(failure.message).not.toContain(SECRET);
        expect(failure.message).not.toContain('d-of-the-key');
        expect(failure.message).not.toContain(SESSION_KEY);
      }
    },
  );

  it('refuses one of the three alone, naming the two it needs', () => {
    const failure = failureOf({ ...valid, RUNNER_SECRET: SECRET });
    expect(failure.problems).toEqual([
      expect.stringMatching(/^PASS_PRIVATE_KEY: .*all three/),
      expect.stringMatching(/^SESSION_SECRETS_KEY: /),
    ]);
    expect(failure.message).not.toContain(SECRET);
  });

  it.each([
    ['too short', 'c3Byb2NrZXQ='],
    ['not base64', `${'!'.repeat(43)}=`],
  ])('refuses a SESSION_SECRETS_KEY that is %s, never quoting it', (_what, key) => {
    const failure = failureOf({ ...valid, ...runner, SESSION_SECRETS_KEY: key });
    expect(failure.problems).toEqual([expect.stringMatching(/^SESSION_SECRETS_KEY: /)]);
    expect(failure.message).not.toContain(key);
  });

  it.each([
    ['shorter than 32 characters', 'short-secret'],
    ['with a space', 'sprocket runner secret 0123456789abcdef'],
    ['with a character no header carries', 'sprocket-runner-secret-0123456789abcdéf'],
  ])('refuses a RUNNER_SECRET %s, never quoting it', (_what, secret) => {
    const failure = failureOf({ ...valid, ...runner, RUNNER_SECRET: secret });
    expect(failure.problems).toEqual([expect.stringMatching(/^RUNNER_SECRET: /)]);
    expect(failure.message).not.toContain(secret);
  });

  it.each([
    ['not JSON', '{"kty":"OKP","d":"d-of-the-key"'],
    ['a JSON list', JSON.stringify([JWK])],
    ['a JSON string', JSON.stringify('d-of-the-key')],
    ['JSON null', 'null'],
  ])('refuses a PASS_PRIVATE_KEY that is %s, never quoting it', (_what, key) => {
    const failure = failureOf({ ...valid, ...runner, PASS_PRIVATE_KEY: key });
    expect(failure.problems).toEqual([expect.stringMatching(/^PASS_PRIVATE_KEY: /)]);
    expect(failure.message).not.toContain('d-of-the-key');
  });

  it("names the runner's problems beside every other", () => {
    const failure = failureOf({ ...valid, BETTER_AUTH_SECRET: 'short', RUNNER_SECRET: SECRET });
    expect(failure.problems).toEqual([
      expect.stringMatching(/^BETTER_AUTH_SECRET: /),
      expect.stringMatching(/^PASS_PRIVATE_KEY: /),
      expect.stringMatching(/^SESSION_SECRETS_KEY: /),
    ]);
  });
});

describe('loadConfig, the session gateway', () => {
  const GATEWAY_SECRET = 'sprocket-gateway-secret-0123456789abcdef';

  it('has no gateway when neither of its settings is set, or each is empty', () => {
    expect(loadConfig(valid).gateway).toBeNull();
    expect(
      loadConfig({ ...valid, GATEWAY_SECRET: '', SESSION_GATEWAY_URL: '' }).gateway,
    ).toBeNull();
  });

  it.each([
    ['https://{session}.sessions.sprocket.example', 'https://{session}.sessions.sprocket.example'],
    ['http://{session}.sessions.localhost:3200', 'http://{session}.sessions.localhost:3200'],
    ['https://{session}.sessions.sprocket.example/', 'https://{session}.sessions.sprocket.example'],
    [' http://{session}.sessions.localhost:3200 ', 'http://{session}.sessions.localhost:3200'],
  ])('reads %s with its secret', (url, addressTemplate) => {
    expect(loadConfig({ ...valid, GATEWAY_SECRET, SESSION_GATEWAY_URL: url }).gateway).toEqual({
      secret: GATEWAY_SECRET,
      addressTemplate,
      appDocumentsTemplate: null,
      sandboxLinksTemplate: null,
    });
  });

  it.each([
    ['https://{session}.apps.sprocket.example', 'https://{session}.apps.sprocket.example'],
    ['http://{session}.apps.localhost:3200/', 'http://{session}.apps.localhost:3200'],
  ])('reads APP_DOCUMENTS_URL %s beside the gateway', (url, appDocumentsTemplate) => {
    expect(
      loadConfig({
        ...valid,
        GATEWAY_SECRET,
        SESSION_GATEWAY_URL: 'http://{session}.sessions.localhost:3200',
        APP_DOCUMENTS_URL: url,
      }).gateway,
    ).toEqual({
      secret: GATEWAY_SECRET,
      addressTemplate: 'http://{session}.sessions.localhost:3200',
      appDocumentsTemplate,
      sandboxLinksTemplate: null,
    });
    expect(
      loadConfig({
        ...valid,
        GATEWAY_SECRET,
        SESSION_GATEWAY_URL: 'http://{session}.sessions.localhost:3200',
        APP_DOCUMENTS_URL: '',
      }).gateway?.appDocumentsTemplate,
    ).toBeNull();
  });

  it.each([
    [
      'without the gateway',
      { APP_DOCUMENTS_URL: 'https://{session}.apps.sprocket.example' },
      /^APP_DOCUMENTS_URL: needs GATEWAY_SECRET and SESSION_GATEWAY_URL/,
    ],
    [
      "on the sessions' own host",
      {
        GATEWAY_SECRET,
        SESSION_GATEWAY_URL: 'http://{session}.sessions.localhost:3200',
        APP_DOCUMENTS_URL: 'http://{session}.sessions.localhost:3300',
      },
      /^APP_DOCUMENTS_URL: must name another host than SESSION_GATEWAY_URL/,
    ],
    [
      'that is no template',
      {
        GATEWAY_SECRET,
        SESSION_GATEWAY_URL: 'http://{session}.sessions.localhost:3200',
        APP_DOCUMENTS_URL: 'https://apps.sprocket.example',
      },
      /^APP_DOCUMENTS_URL: must be an http or https origin/,
    ],
  ])('refuses APP_DOCUMENTS_URL %s', (_what, env, problem) => {
    expect(failureOf({ ...valid, ...env }).problems).toEqual([expect.stringMatching(problem)]);
  });

  it.each([
    ['https://{link}.links.sprocket.example', 'https://{link}.links.sprocket.example'],
    ['http://{link}.links.localhost:3200/', 'http://{link}.links.localhost:3200'],
  ])('reads SANDBOX_LINKS_URL %s beside the gateway', (url, sandboxLinksTemplate) => {
    const gateway = {
      ...valid,
      GATEWAY_SECRET,
      SESSION_GATEWAY_URL: 'http://{session}.sessions.localhost:3200',
      APP_DOCUMENTS_URL: 'http://{session}.apps.localhost:3200',
    };
    expect(loadConfig({ ...gateway, SANDBOX_LINKS_URL: url }).gateway).toEqual({
      secret: GATEWAY_SECRET,
      addressTemplate: 'http://{session}.sessions.localhost:3200',
      appDocumentsTemplate: 'http://{session}.apps.localhost:3200',
      sandboxLinksTemplate,
    });
    expect(
      loadConfig({ ...gateway, SANDBOX_LINKS_URL: '' }).gateway?.sandboxLinksTemplate,
    ).toBeNull();
  });

  it.each([
    [
      'without the gateway',
      { SANDBOX_LINKS_URL: 'https://{link}.links.sprocket.example' },
      /^SANDBOX_LINKS_URL: needs GATEWAY_SECRET and SESSION_GATEWAY_URL/,
    ],
    [
      "on the sessions' own host",
      {
        GATEWAY_SECRET,
        SESSION_GATEWAY_URL: 'http://{session}.sessions.localhost:3200',
        SANDBOX_LINKS_URL: 'http://{link}.sessions.localhost:3300',
      },
      /^SANDBOX_LINKS_URL: must name another host than SESSION_GATEWAY_URL and APP_DOCUMENTS_URL/,
    ],
    [
      "on app documents' host",
      {
        GATEWAY_SECRET,
        SESSION_GATEWAY_URL: 'http://{session}.sessions.localhost:3200',
        APP_DOCUMENTS_URL: 'http://{session}.apps.localhost:3200',
        SANDBOX_LINKS_URL: 'http://{link}.apps.localhost:3200',
      },
      /^SANDBOX_LINKS_URL: must name another host than SESSION_GATEWAY_URL and APP_DOCUMENTS_URL/,
    ],
    [
      "with the sessions' placeholder",
      {
        GATEWAY_SECRET,
        SESSION_GATEWAY_URL: 'http://{session}.sessions.localhost:3200',
        SANDBOX_LINKS_URL: 'http://{session}.links.localhost:3200',
      },
      /^SANDBOX_LINKS_URL: must be an http or https origin whose host starts with \{link\}\./,
    ],
    [
      'that is no template',
      {
        GATEWAY_SECRET,
        SESSION_GATEWAY_URL: 'http://{session}.sessions.localhost:3200',
        SANDBOX_LINKS_URL: 'https://links.sprocket.example',
      },
      /^SANDBOX_LINKS_URL: must be an http or https origin/,
    ],
  ])('refuses SANDBOX_LINKS_URL %s', (_what, env, problem) => {
    expect(failureOf({ ...valid, ...env }).problems).toEqual([expect.stringMatching(problem)]);
  });

  it.each([
    ['no placeholder', 'https://sessions.sprocket.example'],
    ['the placeholder twice', 'https://{session}.{session}.sprocket.example'],
    ['the placeholder after the first label', 'https://s.{session}.sprocket.example'],
    ['the placeholder as the whole host', 'https://{session}'],
    ['the placeholder inside a label', 'https://x{session}.sessions.sprocket.example'],
    ['a path', 'https://{session}.sessions.sprocket.example/chat'],
    ['a query', 'https://{session}.sessions.sprocket.example?x=1'],
    ['another scheme', 'wss://{session}.sessions.sprocket.example'],
    ['capitals, which a browser would change', 'https://{session}.Sessions.sprocket.example'],
  ])('refuses a SESSION_GATEWAY_URL with %s', (_what, url) => {
    expect(failureOf({ ...valid, GATEWAY_SECRET, SESSION_GATEWAY_URL: url }).problems).toEqual([
      expect.stringMatching(/^SESSION_GATEWAY_URL: /),
    ]);
  });

  it('refuses either setting without the other, never quoting the secret', () => {
    const withoutUrl = failureOf({ ...valid, GATEWAY_SECRET });
    expect(withoutUrl.problems).toEqual([
      expect.stringMatching(/^SESSION_GATEWAY_URL: is required when GATEWAY_SECRET is set/),
    ]);
    expect(withoutUrl.message).not.toContain(GATEWAY_SECRET);
    expect(
      failureOf({ ...valid, SESSION_GATEWAY_URL: 'https://{session}.sessions.sprocket.example' })
        .problems,
    ).toEqual([expect.stringMatching(/^GATEWAY_SECRET: is required/)]);
  });

  it.each([
    ['shorter than 32 characters', 'short-secret'],
    ['with a space', 'sprocket gateway secret 0123456789abcdef'],
  ])('refuses a GATEWAY_SECRET %s, never quoting it', (_what, secret) => {
    const failure = failureOf({
      ...valid,
      GATEWAY_SECRET: secret,
      SESSION_GATEWAY_URL: 'https://{session}.sessions.sprocket.example',
    });
    expect(failure.problems).toEqual([expect.stringMatching(/^GATEWAY_SECRET: /)]);
    expect(failure.message).not.toContain(secret);
  });
});

describe('loadConfig, the relay', () => {
  const RELAY_SECRET = 'sprocket-relay-secret-0123456789abcdef';
  const relay = {
    RELAY_SECRET,
    RELAY_URL: 'https://relay.sprocket.example/',
    RELAY_INTERNAL_URL: 'http://127.0.0.1:3301',
  };

  it('has no relay when none of its settings is set, or each is empty', () => {
    expect(loadConfig(valid).relay).toBeNull();
    expect(
      loadConfig({ ...valid, RELAY_SECRET: '', RELAY_URL: '', RELAY_INTERNAL_URL: '' }).relay,
    ).toBeNull();
  });

  it('reads all three, each address as an origin', () => {
    expect(loadConfig({ ...valid, ...relay }).relay).toEqual({
      secret: RELAY_SECRET,
      url: 'https://relay.sprocket.example',
      internalUrl: 'http://127.0.0.1:3301',
      internalIdToken: null,
      runDoorProblem: null,
    });
  });

  it('reads RELAY_INTERNAL_ID_TOKEN beside them: google, or unset when empty', () => {
    const internal = { ...relay, RELAY_INTERNAL_URL: 'https://relay-internal-sprocket.a.run.app' };
    expect(
      loadConfig({ ...valid, ...internal, RELAY_INTERNAL_ID_TOKEN: 'google' }).relay,
    ).toMatchObject({
      internalUrl: 'https://relay-internal-sprocket.a.run.app',
      internalIdToken: 'google',
    });
    expect(
      loadConfig({ ...valid, ...internal, RELAY_INTERNAL_ID_TOKEN: '' }).relay?.internalIdToken,
    ).toBeNull();
  });

  it.each(['Google', 'aws', 'true'])(
    'refuses a RELAY_INTERNAL_ID_TOKEN of %s, saying what it may be',
    (value) => {
      expect(failureOf({ ...valid, ...relay, RELAY_INTERNAL_ID_TOKEN: value }).problems).toEqual([
        expect.stringMatching(/^RELAY_INTERNAL_ID_TOKEN: must be google \(/),
      ]);
    },
  );

  it('refuses RELAY_INTERNAL_ID_TOKEN with no relay to sign calls to', () => {
    expect(failureOf({ ...valid, RELAY_INTERNAL_ID_TOKEN: 'google' }).problems).toEqual([
      expect.stringMatching(/^RELAY_INTERNAL_ID_TOKEN: needs RELAY_INTERNAL_URL/),
    ]);
  });

  it('refuses one without the others, never quoting the secret', () => {
    const alone = failureOf({ ...valid, RELAY_SECRET });
    expect(alone.problems).toEqual([
      expect.stringMatching(
        /^RELAY_URL: is required when RELAY_SECRET is set: a relay needs all three/,
      ),
      expect.stringMatching(/^RELAY_INTERNAL_URL: is required when RELAY_SECRET is set/),
    ]);
    expect(alone.message).not.toContain(RELAY_SECRET);
    expect(
      failureOf({
        ...valid,
        RELAY_URL: relay.RELAY_URL,
        RELAY_INTERNAL_URL: relay.RELAY_INTERNAL_URL,
      }).problems,
    ).toEqual([expect.stringMatching(/^RELAY_SECRET: is required/)]);
  });

  it('refuses a secret it shares with the gateway or the runner, never quoting it', () => {
    const gateway = failureOf({
      ...valid,
      ...relay,
      GATEWAY_SECRET: RELAY_SECRET,
      SESSION_GATEWAY_URL: 'https://{session}.sessions.sprocket.example',
    });
    expect(gateway.problems).toEqual([
      expect.stringMatching(/^RELAY_SECRET: must not be the same value as GATEWAY_SECRET/),
    ]);
    const shared = failureOf({ ...valid, ...relay, ...runner, RUNNER_SECRET: RELAY_SECRET });
    expect(shared.problems).toEqual([
      expect.stringMatching(/^RELAY_SECRET: must not be the same value as RUNNER_SECRET/),
    ]);
    expect(gateway.message + shared.message).not.toContain(RELAY_SECRET);
  });

  it.each(['http://127.0.0.1:3300', 'http://localhost:3300', 'https://relay-dev.consola.dev'])(
    'takes a RELAY_URL of %s',
    (url) => {
      const local = { ...valid, ...relay, RELAY_URL: url, LOCAL_SANDBOXES: 'true' };
      expect(loadConfig(local).relay?.url).toBe(url);
    },
  );

  it.each(['http://127.0.0.1:3300', 'http://localhost:3300', 'https://localhost:3300'])(
    'takes a RELAY_URL of %s when sandboxes are not on this machine, saying no run reaches it',
    (url) => {
      for (const LOCAL_SANDBOXES of ['', 'false']) {
        const taken = loadConfig({ ...valid, ...relay, RELAY_URL: url, LOCAL_SANDBOXES }).relay;
        expect(taken?.url).toBe(url);
        expect(taken?.runDoorProblem).toMatch(/^RELAY_URL names this machine/);
      }
      const local = loadConfig({ ...valid, ...relay, RELAY_URL: url, LOCAL_SANDBOXES: 'true' });
      expect(local.relay?.runDoorProblem).toBeNull();
    },
  );

  it.each([
    ['RELAY_SECRET', 'short-secret'],
    ['RELAY_SECRET', 'sprocket relay secret 0123456789abcdef'],
    ['RELAY_URL', 'https://relay.sprocket.example/mcp'],
    // A run sends its token there: plain http only on this machine.
    ['RELAY_URL', 'http://relay.sprocket.example'],
    ['RELAY_INTERNAL_URL', '127.0.0.1:3301'],
  ])('refuses a %s of %s, never quoting it', (name, value) => {
    const failure = failureOf({ ...valid, ...relay, [name]: value });
    expect(failure.problems).toEqual([expect.stringMatching(new RegExp(`^${name}: `))]);
    if (name === 'RELAY_SECRET') expect(failure.message).not.toContain(value);
  });
});

describe('loadConfig, MCP sign-in clients registered by hand', () => {
  const clients = (value: unknown) =>
    loadConfig({ ...valid, MCP_OAUTH_CLIENTS: JSON.stringify(value) }).mcpOAuthClients;

  it('is none when unset or empty', () => {
    expect(loadConfig(valid).mcpOAuthClients).toEqual([]);
    expect(loadConfig({ ...valid, MCP_OAUTH_CLIENTS: '' }).mcpOAuthClients).toEqual([]);
  });

  it('reads each client, bound to its issuer, its method following its secret', () => {
    expect(
      clients([
        { issuer: 'https://auth.sprocket.example', clientId: 'public-1' },
        {
          issuer: 'https://auth.tracker.example/t',
          clientId: 'c-2',
          clientSecret: 'sprocket-s3cret',
        },
        {
          issuer: 'https://auth.board.example',
          clientId: 'c-3',
          clientSecret: 'board-s3cret',
          authMethod: 'client_secret_post',
        },
      ]),
    ).toEqual([
      {
        issuer: 'https://auth.sprocket.example',
        clientId: 'public-1',
        clientSecret: null,
        authMethod: 'none',
      },
      {
        issuer: 'https://auth.tracker.example/t',
        clientId: 'c-2',
        clientSecret: 'sprocket-s3cret',
        authMethod: 'client_secret_basic',
      },
      {
        issuer: 'https://auth.board.example',
        clientId: 'c-3',
        clientSecret: 'board-s3cret',
        authMethod: 'client_secret_post',
      },
    ]);
  });

  it('refuses what it cannot read, an issuer twice, an issuer not https, and never quotes a secret', () => {
    for (const value of [
      'not json',
      JSON.stringify({ issuer: 'https://a.example', clientId: 'c' }),
      JSON.stringify([{ issuer: 'http://a.example', clientId: 'c' }]),
      JSON.stringify([{ issuer: 'https://a.example?x=1', clientId: 'c' }]),
      JSON.stringify([{ issuer: 'https://a.example', clientId: 'c', extra: true }]),
      JSON.stringify([
        {
          issuer: 'https://a.example',
          clientId: 'c',
          authMethod: 'none',
          clientSecret: 'sprocket-leak',
        },
      ]),
      JSON.stringify([
        { issuer: 'https://a.example', clientId: 'c', authMethod: 'client_secret_basic' },
      ]),
      JSON.stringify([
        { issuer: 'https://a.example', clientId: 'c' },
        { issuer: 'https://a.example', clientId: 'd', clientSecret: 'sprocket-leak' },
      ]),
    ]) {
      let message = '';
      try {
        loadConfig({ ...valid, MCP_OAUTH_CLIENTS: value });
      } catch (error) {
        message = error instanceof Error ? error.message : String(error);
      }
      expect(message).toMatch(/MCP_OAUTH_CLIENTS/);
      expect(message).not.toContain('sprocket-leak');
    }
  });
});

describe('the connection secrets key', () => {
  // 32 bytes in base64: a stand-in, never a real key.
  const KEY = 'c3Byb2NrZXQtY29ubmVjdGlvbi1zZWNyZXRzLWtleSE=';

  it('is null when unset or empty: then Slack is off', () => {
    expect(loadConfig(valid).connectionSecretsKey).toBeNull();
    expect(loadConfig({ ...valid, CONNECTION_SECRETS_KEY: '' }).connectionSecretsKey).toBeNull();
  });

  it('reads 32 bytes in base64', () => {
    expect(loadConfig({ ...valid, CONNECTION_SECRETS_KEY: KEY }).connectionSecretsKey).toBe(KEY);
  });

  it.each([
    ['too short', 'c3Byb2NrZXQ='],
    ['too long', `${KEY.slice(0, -1)}AAAA`],
    ['not base64', `${'!'.repeat(43)}=`],
  ])('refuses one that is %s, never quoting it', (_what, key) => {
    const failure = failureOf({ ...valid, CONNECTION_SECRETS_KEY: key });
    expect(failure.problems).toEqual([expect.stringMatching(/^CONNECTION_SECRETS_KEY: /)]);
    expect(failure.message).not.toContain(key);
  });
});

describe("Slack's public address", () => {
  it('is PUBLIC_URL when SLACK_PUBLIC_URL is unset or empty', () => {
    expect(loadConfig(valid).slackPublicUrl).toBe('http://localhost:5175');
    expect(loadConfig({ ...valid, SLACK_PUBLIC_URL: '' }).slackPublicUrl).toBe(
      'http://localhost:5175',
    );
  });

  it('reads SLACK_PUBLIC_URL, a tunnel’s address, without its slash', () => {
    expect(
      loadConfig({ ...valid, SLACK_PUBLIC_URL: 'https://sprocket-dev.trycloudflare.com/' })
        .slackPublicUrl,
    ).toBe('https://sprocket-dev.trycloudflare.com');
  });

  it('refuses one with a path', () => {
    const failure = failureOf({ ...valid, SLACK_PUBLIC_URL: 'https://sprocket.test/api' });
    expect(failure.problems).toEqual([expect.stringMatching(/^SLACK_PUBLIC_URL: /)]);
  });
});

describe('seedRefusal', () => {
  it('lets the demo seed write to a local PGlite folder only', () => {
    expect(seedRefusal('pglite:./.data/cloud-db')).toBeNull();
    for (const url of [
      'postgres://consola@localhost:5432/cloud',
      'postgresql://consola@db.example.com/cloud',
      'pglite:memory',
      'pglite:',
    ]) {
      expect([url, seedRefusal(url)]).toEqual([url, expect.any(String)]);
    }
  });
});

describe('seedProbeHosts', () => {
  it('asks both loopbacks, whatever the configured host is', () => {
    expect(seedProbeHosts('10.1.2.3')).toEqual(['127.0.0.1', '::1', '10.1.2.3']);
    expect(seedProbeHosts('localhost')).toEqual(['127.0.0.1', '::1', 'localhost']);
    expect(seedProbeHosts('fe80::1%eth0')).toEqual(['127.0.0.1', '::1', 'fe80::1%eth0']);
  });

  it('asks each host once', () => {
    expect(seedProbeHosts('127.0.0.1')).toEqual(['127.0.0.1', '::1']);
    expect(seedProbeHosts('::1')).toEqual(['127.0.0.1', '::1']);
  });

  it('asks loopback for a host that means every address', () => {
    expect(seedProbeHosts('0.0.0.0')).toEqual(['127.0.0.1', '::1']);
    expect(seedProbeHosts('::')).toEqual(['127.0.0.1', '::1']);
  });
});

describe('loadConfig, GitHub sign-in', () => {
  const GITHUB_SIGN_IN_CLIENT_ID = 'Ov23liSprocketSignIn';
  const GITHUB_SIGN_IN_CLIENT_SECRET = 'sprocket-github-sign-in-secret-0123456789';

  it('has no GitHub sign-in when neither setting is set, or each is empty', () => {
    expect(loadConfig(valid).githubSignIn).toBeNull();
    expect(
      loadConfig({ ...valid, GITHUB_SIGN_IN_CLIENT_ID: '', GITHUB_SIGN_IN_CLIENT_SECRET: '' })
        .githubSignIn,
    ).toBeNull();
  });

  it('reads both together', () => {
    expect(
      loadConfig({ ...valid, GITHUB_SIGN_IN_CLIENT_ID, GITHUB_SIGN_IN_CLIENT_SECRET }).githubSignIn,
    ).toEqual({ clientId: GITHUB_SIGN_IN_CLIENT_ID, clientSecret: GITHUB_SIGN_IN_CLIENT_SECRET });
  });

  it('names the missing one, never quoting the secret', () => {
    const withoutId = failureOf({ ...valid, GITHUB_SIGN_IN_CLIENT_SECRET });
    expect(withoutId.problems).toEqual([
      expect.stringMatching(
        /^GITHUB_SIGN_IN_CLIENT_ID: is required when GITHUB_SIGN_IN_CLIENT_SECRET is set/,
      ),
    ]);
    expect(withoutId.message).not.toContain(GITHUB_SIGN_IN_CLIENT_SECRET);
    expect(failureOf({ ...valid, GITHUB_SIGN_IN_CLIENT_ID }).problems).toEqual([
      expect.stringMatching(
        /^GITHUB_SIGN_IN_CLIENT_SECRET: is required when GITHUB_SIGN_IN_CLIENT_ID is set/,
      ),
    ]);
  });

  it('is apart from the GitHub App, which connects repositories', () => {
    const config = loadConfig({ ...valid, GITHUB_SIGN_IN_CLIENT_ID, GITHUB_SIGN_IN_CLIENT_SECRET });
    expect(config.github).toBeNull();
  });
});

describe('loadConfig, email', () => {
  const RESEND_API_KEY = 're_sprocket_secret_key_0123456789';
  const EMAIL_FROM = 'Sprocket <invites@sprocket.example>';

  it('has no email when neither setting is set, or each is empty', () => {
    expect(loadConfig(valid).email).toBeNull();
    expect(loadConfig({ ...valid, RESEND_API_KEY: '', EMAIL_FROM: '' }).email).toBeNull();
  });

  it('reads both together', () => {
    expect(loadConfig({ ...valid, RESEND_API_KEY, EMAIL_FROM }).email).toEqual({
      resendApiKey: RESEND_API_KEY,
      from: EMAIL_FROM,
    });
  });

  it('names the missing one, never quoting the key', () => {
    const withoutFrom = failureOf({ ...valid, RESEND_API_KEY });
    expect(withoutFrom.problems).toEqual([
      expect.stringMatching(/^EMAIL_FROM: is required when RESEND_API_KEY is set/),
    ]);
    expect(withoutFrom.message).not.toContain(RESEND_API_KEY);
    expect(failureOf({ ...valid, EMAIL_FROM }).problems).toEqual([
      expect.stringMatching(/^RESEND_API_KEY: is required when EMAIL_FROM is set/),
    ]);
  });
});

describe('secretsOf', () => {
  /** Every setting set, each secret a stand-in of its own. */
  const FULL: CloudConfig = {
    databaseUrl: 'postgres://consola:s3cret%2Fsprocket@db.sprocket.test:5432/consola_cloud',
    authSecret: 'sprocket-auth-secret-that-is-long-enough-to-sign-with',
    publicUrl: 'http://localhost:5175',
    host: DEFAULT_HOST,
    port: 3100,
    trustedProxies: ['10.0.0.0/8'],
    allowedEmailDomains: ['sprocket.test'],
    region: 'eu',
    google: { clientId: 'sprocket-google-client-id', clientSecret: 'sprocket-google-secret' },
    githubSignIn: { clientId: 'Ov23liSprocket', clientSecret: 'sprocket-sign-in-secret' },
    github: {
      clientId: 'Iv23liSprocket',
      clientSecret: 'sprocket-github-app-secret',
      slug: 'consola-dev',
      privateKeyPath: '/keys/github-app.pem',
    },
    githubWebhookSecret: 'sprocket-webhook-secret-0123456789',
    githubPublicCatalogToken: 'sprocket-public-catalog-token-0123456789',
    githubApiUrl: null,
    runner: {
      secrets: ['sprocket-runner-secret-0123456789', 'sprocket-runner-previous-0123456789'],
      pool: { maxSessionsPerWorkspace: 5, startWaitSeconds: 900, leaseSeconds: 90 },
      passPrivateKey: { kty: 'OKP', crv: 'Ed25519', x: 'public-part', d: 'sprocket-private-d' },
      sessionSecretsKey: 'c3Byb2NrZXQtc2Vzc2lvbi1zZWNyZXRzLWtleS0wMTI=',
    },
    gateway: {
      secret: 'sprocket-gateway-secret-0123456789',
      addressTemplate: 'https://{session}.sessions.sprocket.test',
      appDocumentsTemplate: 'https://{session}.apps.sprocket.test',
      sandboxLinksTemplate: 'https://{link}.sprocket-links.test',
    },
    relay: {
      secret: 'sprocket-relay-secret-0123456789',
      url: 'https://relay.sprocket.test',
      internalUrl: 'http://127.0.0.1:3301',
      internalIdToken: 'google',
      runDoorProblem: null,
    },
    email: { resendApiKey: 're_sprocket_0123456789', from: 'invites@sprocket.test' },
    connectionSecretsKey: 'c3Byb2NrZXQtY29ubmVjdGlvbi1zZWNyZXRzLWtleSE=',
    slackPublicUrl: 'http://localhost:5175',
    sandboxHosts: { suffixes: ['e2b.app'], local: false },
    relayLoopback: false,
    mcpOAuthClients: [
      {
        issuer: 'https://auth.sprocket.test',
        clientId: 'sprocket-mcp-client',
        clientSecret: 'sprocket-mcp-client-secret',
        authMethod: 'client_secret_basic',
      },
      {
        issuer: 'https://other.sprocket.test',
        clientId: 'sprocket-public-client',
        clientSecret: null,
        authMethod: 'none',
      },
    ],
  };

  /** A setting's name that looks like a secret's. */
  const LOOKS_SECRET = /secret|key|token|password|credential/i;

  /** The settings whose names look secret and are not, each with why. */
  const NOT_SECRET: Record<string, string> = {
    privateKeyPath:
      "where the GitHub App's key is, not the key: compose adds the key it reads to the logger's secrets",
    passPrivateKey:
      'a JWK, an object: its private part `d` is listed (below), and the rest (`kty`, `crv`, `x`) is public',
    internalIdToken:
      "which kind of ID token the relay probe asks for (`google`), not a token: the token is fetched as it runs, and compose adds the one it holds to the logger's secrets",
  };

  /** Each setting whose name looks secret, by its path, with what it holds. */
  function namedSecret(value: unknown, path: string[] = []): Array<[string, unknown]> {
    if (typeof value !== 'object' || value === null || Array.isArray(value)) return [];
    return Object.entries(value).flatMap(
      ([name, held]): Array<[string, unknown]> => [
        ...(LOOKS_SECRET.test(name) && !(name in NOT_SECRET)
          ? [[[...path, name].join('.'), held] as [string, unknown]]
          : []),
        ...namedSecret(held, [...path, name]),
      ],
    );
  }

  it('lists every setting whose name looks secret, but those named with why', () => {
    const listed = secretsOf(FULL);
    const unlisted = namedSecret(FULL).filter(([, held]) => {
      const values: unknown[] = Array.isArray(held) ? held : [held];
      return values.some((value) => typeof value !== 'string' || !listed.includes(value));
    });
    expect(unlisted.map(([path]) => path)).toEqual([]);
    expect(namedSecret(FULL).length).toBeGreaterThanOrEqual(11);
  });

  it("lists the database's address, its password as written and decoded, and the pass key's private part", () => {
    expect(secretsOf(FULL)).toEqual(
      expect.arrayContaining([
        FULL.databaseUrl,
        's3cret%2Fsprocket',
        's3cret/sprocket',
        'sprocket-private-d',
      ]),
    );
  });

  it("lists each MCP client's secret, and nothing of a client that has none", () => {
    const listed = secretsOf(FULL);
    expect(listed).toContain('sprocket-mcp-client-secret');
    expect(listed).not.toContain('sprocket-public-client');
  });

  it('lists only what is set, longest first', () => {
    const bare = loadConfig(valid);
    expect(secretsOf(bare)).toEqual([bare.authSecret, 'pglite:memory', 's']);
  });
});
