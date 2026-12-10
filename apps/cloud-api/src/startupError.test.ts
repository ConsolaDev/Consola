import { describe, expect, it } from 'vitest';
import type { CloudConfig } from './config.js';
import { describeStartupFailure } from './startupError.js';

const config: CloudConfig = {
  databaseUrl: 'postgres://consola:s3cret%2Fsprocket@db.sprocket.test:5432/consola_cloud',
  authSecret: 'sprocket-test-secret-that-is-long-enough-to-sign-with',
  publicUrl: 'http://localhost:5175',
  host: '127.0.0.1',
  port: 3100,
  trustedProxies: [],
  region: 'eu',
  allowedEmailDomains: null,
  google: { clientId: 'sprocket-test-client-id', clientSecret: 'sprocket-test-client-secret' },
  githubSignIn: {
    clientId: 'Ov23liSprocketSignIn',
    clientSecret: 'sprocket-test-github-sign-in-secret',
  },
  github: {
    clientId: 'Iv23liSprocketTest',
    clientSecret: 'sprocket-test-github-client-secret',
    slug: 'consola-dev',
    privateKeyPath: '/keys/github-app.pem',
  },
  githubApiUrl: null,
  githubPublicCatalogToken: null,
  githubWebhookSecret: 'sprocket-test-webhook-secret-0123456789',
  runner: null,
  gateway: null,
  relay: null,
  email: null,
  connectionSecretsKey: 'c3Byb2NrZXQtY29ubmVjdGlvbi1zZWNyZXRzLWtleSE=',
  slackPublicUrl: 'http://localhost:5175',
  sandboxHosts: { suffixes: ['e2b.app'], local: false },
  relayLoopback: false,
  mcpOAuthClients: [
    {
      issuer: 'https://auth.sprocket.example',
      clientId: 'sprocket-client',
      clientSecret: 'sprocket-test-mcp-client-secret',
      authMethod: 'client_secret_basic',
    },
  ],
};

describe('describeStartupFailure', () => {
  it('hides an MCP sign-in client’s secret', () => {
    const failure = new Error('cannot use sprocket-test-mcp-client-secret here');
    expect(describeStartupFailure(failure, config)).toBe('cannot use <hidden> here');
  });

  it('is the first line of the message', () => {
    const failure = new Error("EEXIST: file already exists, mkdir '/dev/null'\n    at mkdirSync");
    expect(describeStartupFailure(failure, config)).toBe(
      "EEXIST: file already exists, mkdir '/dev/null'",
    );
  });

  it("reads the database's answer out of a failed query", () => {
    const failure = new Error('Failed query: CREATE SCHEMA IF NOT EXISTS "drizzle"\nparams: ', {
      cause: new Error('connect ECONNREFUSED 127.0.0.1:5432'),
    });
    expect(describeStartupFailure(failure, config)).toBe('connect ECONNREFUSED 127.0.0.1:5432');
  });

  it('reads a connection refused on every address of a host', () => {
    // What node-postgres rejects with for `localhost` when nothing listens: no message of its own.
    const refused = new AggregateError(
      [
        new Error('connect ECONNREFUSED ::1:5432'),
        new Error('connect ECONNREFUSED 127.0.0.1:5432'),
      ],
      '',
    );
    const failure = new Error('Failed query: CREATE SCHEMA IF NOT EXISTS "drizzle"\nparams: ', {
      cause: refused,
    });
    expect(describeStartupFailure(failure, config)).toBe('connect ECONNREFUSED ::1:5432');
  });

  it('never shows the database URL or a secret', () => {
    const failure = new Error(
      `could not use ${config.databaseUrl} (client ${config.google.clientSecret}, ${config.authSecret})`,
    );
    const line = describeStartupFailure(failure, config);
    expect(line).toBe('could not use <hidden> (client <hidden>, <hidden>)');
  });

  it("never shows the database's password, encoded or not", () => {
    const failure = new Error('password s3cret%2Fsprocket, decoded s3cret/sprocket');
    expect(describeStartupFailure(failure, config)).toBe('password <hidden>, decoded <hidden>');
  });

  it("never shows the GitHub App's client secret", () => {
    const failure = new Error(`GitHub refused ${config.github?.clientSecret}`);
    expect(describeStartupFailure(failure, config)).toBe('GitHub refused <hidden>');
    expect(describeStartupFailure(failure, { ...config, github: null })).toContain('refused');
  });

  it("never shows the GitHub sign-in app's client secret", () => {
    const failure = new Error(`GitHub refused ${config.githubSignIn?.clientSecret}`);
    expect(describeStartupFailure(failure, config)).toBe('GitHub refused <hidden>');
    expect(describeStartupFailure(failure, { ...config, githubSignIn: null })).toContain(
      'sprocket-test-github-sign-in-secret',
    );
  });

  it("never shows the GitHub App's webhook secret", () => {
    const failure = new Error(`could not check with ${config.githubWebhookSecret}`);
    expect(describeStartupFailure(failure, config)).toBe('could not check with <hidden>');
    const unset = { ...config, githubWebhookSecret: null };
    expect(describeStartupFailure(failure, unset)).toContain('could not check');
  });

  it("never shows the runner's secrets (the rotated-out one too), the pass key's private part or the session secrets key", () => {
    const secret = 'sprocket-runner-secret-0123456789abcdef';
    const previous = 'sprocket-runner-previous-0123456789abcdef';
    const d = 'private-part-of-the-pass-key-0123456789abc';
    const sessionSecretsKey = 'c3Byb2NrZXQtc2Vzc2lvbi1zZWNyZXRzLWtleS0wMTI=';
    const withRunner: CloudConfig = {
      ...config,
      runner: {
        secrets: [secret, previous],
        pool: { maxSessionsPerWorkspace: 5, startWaitSeconds: 900, leaseSeconds: 90 },
        passPrivateKey: { kty: 'OKP', crv: 'Ed25519', x: 'public-part', d },
        sessionSecretsKey,
      },
    };
    const failure = new Error(
      `refused ${secret} and ${previous} with {"d":"${d}"} sealed by ${sessionSecretsKey}`,
    );
    expect(describeStartupFailure(failure, withRunner)).toBe(
      'refused <hidden> and <hidden> with {"d":"<hidden>"} sealed by <hidden>',
    );
  });

  it("never shows the email's API key", () => {
    const resendApiKey = 're_sprocket_secret_key_0123456789';
    const withEmail = { ...config, email: { resendApiKey, from: 'invites@sprocket.example' } };
    const failure = new Error(`resend refused ${resendApiKey}`);
    expect(describeStartupFailure(failure, withEmail)).toBe('resend refused <hidden>');
  });

  it("never shows the gateway's secret", () => {
    const secret = 'sprocket-gateway-secret-0123456789abcdef';
    const withGateway: CloudConfig = {
      ...config,
      gateway: {
        secret,
        addressTemplate: 'https://{session}.sessions.sprocket.test',
        appDocumentsTemplate: null,
        sandboxLinksTemplate: null,
      },
    };
    const failure = new Error(`the gateway presented ${secret}`);
    expect(describeStartupFailure(failure, withGateway)).toBe('the gateway presented <hidden>');
  });

  it("never shows the relay's secret", () => {
    const secret = 'sprocket-relay-secret-0123456789abcdef';
    const withRelay: CloudConfig = {
      ...config,
      relay: {
        secret,
        url: 'https://relay.sprocket.test',
        internalUrl: 'http://127.0.0.1:3301',
        internalIdToken: null,
        runDoorProblem: null,
      },
    };
    const failure = new Error(`the relay presented ${secret}`);
    expect(describeStartupFailure(failure, withRelay)).toBe('the relay presented <hidden>');
  });

  it('never shows the connection secrets key', () => {
    const failure = new Error(`could not seal with ${config.connectionSecretsKey}`);
    expect(describeStartupFailure(failure, config)).toBe('could not seal with <hidden>');
  });

  it('says something for a failure with no message', () => {
    expect(describeStartupFailure(new Error(''), config)).toBe('An unexpected error occurred.');
    expect(describeStartupFailure('boom', config)).toBe('boom');
  });
});
