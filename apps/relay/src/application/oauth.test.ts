import { describe, expect, it } from 'vitest';
import {
  discover,
  exchange,
  readDiscoverInput,
  readExchangeInput,
  readRefreshInput,
  readRegisterInput,
  readRevokeInput,
  refresh,
  register,
  revoke,
} from './oauth.js';
import type { OAuthPorts } from './oauth.js';
import type { OAuthAnswer, OAuthRequest } from './ports.js';

/**
 * A sign-in's requests with a fake for every port: the addresses are sprocket's, made up, and an
 * answer is what a test sets for a method and an address. Nothing connects.
 */

const SERVER = 'https://mcp.sprocket.example/v2/mcp';
const PRM = 'https://mcp.sprocket.example/.well-known/oauth-protected-resource/v2/mcp';
const ISSUER = 'https://auth.sprocket.example/tenant';
const AS_METADATA = 'https://auth.sprocket.example/.well-known/oauth-authorization-server/tenant';
const signal = new AbortController().signal;

const json = (status: number, value: unknown, wwwAuthenticate: string | null = null) =>
  ({ kind: 'answered', status, wwwAuthenticate, json: value }) as const;

const asMetadata = (changes: Record<string, unknown> = {}) => ({
  issuer: ISSUER,
  authorization_endpoint: 'https://auth.sprocket.example/authorize',
  token_endpoint: 'https://auth.sprocket.example/token',
  registration_endpoint: 'https://auth.sprocket.example/register',
  revocation_endpoint: 'https://auth.sprocket.example/revoke',
  code_challenge_methods_supported: ['S256'],
  authorization_response_iss_parameter_supported: true,
  scopes_supported: ['tickets:read', 'offline_access'],
  ...changes,
});

/** Ports whose every request is answered from `answers` (404 otherwise), and recorded. */
function fakePorts(
  answers: Record<string, OAuthAnswer>,
  options: { publicHosts?: boolean; allowLoopback?: boolean } = {},
) {
  const asked: OAuthRequest[] = [];
  const checkedHosts: string[] = [];
  const ports: OAuthPorts = {
    http: async (request) => {
      asked.push(request);
      return answers[`${request.method} ${request.url}`] ?? json(404, undefined);
    },
    hostIsPublic: async (url) => {
      checkedHosts.push(url.hostname);
      return options.publicHosts ?? true;
    },
    rules: { allowLoopback: options.allowLoopback ?? false },
  };
  return { ports, asked, checkedHosts };
}

/** A server whose 401 names its metadata, and an issuer that keeps every rule. */
const honest = (changes: Record<string, OAuthAnswer> = {}): Record<string, OAuthAnswer> => ({
  [`POST ${SERVER}`]: json(
    401,
    undefined,
    `Bearer resource_metadata="${PRM}", scope="tickets:read"`,
  ),
  [`GET ${PRM}`]: json(200, { resource: SERVER, authorization_servers: [ISSUER] }),
  [`GET ${AS_METADATA}`]: json(200, asMetadata()),
  ...changes,
});

describe('discover', () => {
  it('reads the sign-in from the 401, the server’s metadata and its issuer’s', async () => {
    const { ports, asked, checkedHosts } = fakePorts(honest());
    expect(await discover(ports, { url: SERVER }, signal)).toEqual({
      kind: 'sign_in',
      resource: SERVER,
      issuer: ISSUER,
      authorizationEndpoint: 'https://auth.sprocket.example/authorize',
      tokenEndpoint: 'https://auth.sprocket.example/token',
      registrationEndpoint: 'https://auth.sprocket.example/register',
      revocationEndpoint: 'https://auth.sprocket.example/revoke',
      clientIdMetadataDocument: false,
      issPromised: true,
      authMethods: ['client_secret_basic'],
      scope: 'tickets:read offline_access',
    });
    // The first request carries no credential, and its body is not read.
    expect(asked[0]).toMatchObject({ method: 'POST', url: SERVER, readBody: false });
    expect(Object.keys(asked[0]?.headers ?? {})).not.toContain('authorization');
    // The sign-in page's host was checked: the relay never connects to it, a person's browser does.
    expect(checkedHosts).toEqual(['auth.sprocket.example']);
  });

  it('falls back to the well-known addresses when the 401 names none', async () => {
    const root = 'https://mcp.sprocket.example/.well-known/oauth-protected-resource';
    const { ports, asked } = fakePorts({
      ...honest(),
      [`POST ${SERVER}`]: json(401, undefined, 'Bearer realm="sprocket"'),
      [`GET ${PRM}`]: json(404, undefined),
      [`GET ${root}`]: json(200, {
        resource: 'https://mcp.sprocket.example',
        authorization_servers: [ISSUER],
      }),
    });
    const found = await discover(ports, { url: SERVER }, signal);
    expect(found).toMatchObject({ kind: 'sign_in', resource: 'https://mcp.sprocket.example' });
    expect(asked.map((request) => request.url)).toEqual([SERVER, PRM, root, AS_METADATA]);
  });

  it('finds no sign-in on a server that answers without one', async () => {
    const { ports } = fakePorts({ [`POST ${SERVER}`]: json(200, undefined) });
    expect(await discover(ports, { url: SERVER }, signal)).toEqual({
      kind: 'none',
      reason: 'no_sign_in',
    });
  });

  it('refuses a resource that is not the server’s (token for another server)', async () => {
    for (const resource of [
      'https://other.sprocket.example/v2/mcp',
      'https://mcp.sprocket.example/v3',
      'http://mcp.sprocket.example/v2/mcp',
    ]) {
      const { ports } = fakePorts(
        honest({ [`GET ${PRM}`]: json(200, { resource, authorization_servers: [ISSUER] }) }),
      );
      expect(await discover(ports, { url: SERVER }, signal)).toEqual({
        kind: 'none',
        reason: 'resource_mismatch',
      });
    }
  });

  it('refuses an issuer whose metadata names another issuer (mix-up)', async () => {
    const { ports } = fakePorts(
      honest({
        [`GET ${AS_METADATA}`]: json(200, asMetadata({ issuer: 'https://honest.example' })),
      }),
    );
    expect(await discover(ports, { url: SERVER }, signal)).toEqual({
      kind: 'none',
      reason: 'issuer_mismatch',
    });
  });

  it('refuses a sign-in page whose host is not public, without connecting to it (SSRF)', async () => {
    const { ports, asked } = fakePorts(honest(), { publicHosts: false });
    expect(await discover(ports, { url: SERVER }, signal)).toEqual({
      kind: 'none',
      reason: 'unsafe_address',
    });
    expect(asked.some((request) => request.url.includes('/authorize'))).toBe(false);
  });

  it('refuses a metadata address the 401 names that is not https (SSRF)', async () => {
    const { ports, asked } = fakePorts(
      honest({
        [`POST ${SERVER}`]: json(
          401,
          undefined,
          'Bearer resource_metadata="http://169.254.169.254/latest"',
        ),
      }),
    );
    expect(await discover(ports, { url: SERVER }, signal)).toEqual({
      kind: 'none',
      reason: 'unsafe_address',
    });
    expect(asked).toHaveLength(1);
  });

  it('says why when the guard refused a request (SSRF), and when nothing answered', async () => {
    const refusedBy = (refused: 'private_address' | 'redirect' | 'too_large' | null) =>
      fakePorts({ [`POST ${SERVER}`]: { kind: 'unreachable', refused } }).ports;
    expect(await discover(refusedBy('private_address'), { url: SERVER }, signal)).toEqual({
      kind: 'none',
      reason: 'unsafe_address',
    });
    expect(await discover(refusedBy('redirect'), { url: SERVER }, signal)).toEqual({
      kind: 'none',
      reason: 'unreachable',
    });
    expect(await discover(refusedBy('too_large'), { url: SERVER }, signal)).toEqual({
      kind: 'none',
      reason: 'unsupported',
    });
    expect(await discover(refusedBy(null), { url: SERVER }, signal)).toEqual({
      kind: 'none',
      reason: 'unreachable',
    });
  });

  it('refuses an address that is not https before asking anything', async () => {
    const { ports, asked } = fakePorts(honest());
    for (const url of ['http://mcp.sprocket.example/mcp', 'file:///etc/passwd', 'not an address']) {
      expect(await discover(ports, { url }, signal)).toEqual({
        kind: 'none',
        reason: 'unsafe_address',
      });
    }
    expect(asked).toEqual([]);
  });

  it('tries the next issuer a server lists when one cannot be read, and an issuer with a query never', async () => {
    const other = 'https://login.sprocket.example';
    const { ports } = fakePorts({
      ...honest(),
      [`GET ${PRM}`]: json(200, {
        resource: SERVER,
        authorization_servers: ['https://auth.sprocket.example/?tenant=a', ISSUER, other],
      }),
    });
    expect(await discover(ports, { url: SERVER }, signal)).toMatchObject({
      kind: 'sign_in',
      issuer: ISSUER,
    });
  });

  it('refuses an issuer that does not promise PKCE’s S256', async () => {
    const { ports } = fakePorts(
      honest({
        [`GET ${AS_METADATA}`]: json(
          200,
          asMetadata({ code_challenge_methods_supported: ['plain'] }),
        ),
      }),
    );
    expect(await discover(ports, { url: SERVER }, signal)).toEqual({
      kind: 'none',
      reason: 'no_pkce',
    });
  });
});

describe('register', () => {
  const input = {
    registrationEndpoint: 'https://auth.sprocket.example/register',
    redirectUri: 'https://consola.sprocket.example/api/mcp-connections/oauth/callback',
    clientName: 'Consola',
    clientUri: 'https://consola.sprocket.example',
    authMethod: 'none' as const,
    scope: 'tickets:read',
  };

  it('registers a web client for the callback, and reads the client it made', async () => {
    const { ports, asked } = fakePorts({
      [`POST ${input.registrationEndpoint}`]: json(201, {
        client_id: 'client-sprocket',
        token_endpoint_auth_method: 'none',
      }),
    });
    expect(await register(ports, input, signal)).toEqual({
      kind: 'registered',
      clientId: 'client-sprocket',
      clientSecret: null,
      authMethod: 'none',
      secretExpiresAt: null,
    });
    expect(JSON.parse(asked[0]?.body ?? '')).toEqual({
      client_name: 'Consola',
      client_uri: 'https://consola.sprocket.example',
      redirect_uris: [input.redirectUri],
      grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code'],
      token_endpoint_auth_method: 'none',
      application_type: 'web',
      scope: 'tickets:read',
    });
  });

  it('says a refusal by OAuth’s code alone, and a 503 as unavailable', async () => {
    const refused = fakePorts({
      [`POST ${input.registrationEndpoint}`]: json(400, {
        error: 'invalid_redirect_uri',
        error_description: 'Visit https://evil.example to fix this',
      }),
    }).ports;
    expect(await register(refused, input, signal)).toEqual({
      kind: 'refused',
      code: 'invalid_redirect_uri',
    });
    const down = fakePorts({ [`POST ${input.registrationEndpoint}`]: json(503, undefined) }).ports;
    expect(await register(down, input, signal)).toEqual({ kind: 'unavailable' });
  });
});

describe('exchange, refresh and revoke', () => {
  const client = {
    clientId: 'client:sprocket',
    clientSecret: 's3cr+t',
    authMethod: 'client_secret_basic' as const,
  };
  const tokenEndpoint = 'https://auth.sprocket.example/token';

  it('exchanges a code with its verifier, the redirect and the resource, the client in Basic', async () => {
    const { ports, asked } = fakePorts({
      [`POST ${tokenEndpoint}`]: json(200, {
        access_token: 'at-1',
        token_type: 'Bearer',
        expires_in: 3600,
        refresh_token: 'rt-1',
      }),
    });
    const answer = await exchange(
      ports,
      {
        ...client,
        tokenEndpoint,
        code: 'code-1',
        codeVerifier: 'v'.repeat(43),
        redirectUri: 'https://consola.sprocket.example/cb',
        resource: SERVER,
      },
      signal,
    );
    expect(answer).toEqual({
      kind: 'tokens',
      accessToken: 'at-1',
      refreshToken: 'rt-1',
      expiresIn: 3600,
    });
    const sent = asked[0];
    expect(sent?.headers.authorization).toBe(`Basic ${btoa('client%3Asprocket:s3cr%2Bt')}`);
    // Its id in the form too, its secret never: servers on MCP's Python SDK refuse a client in
    // Basic whose form does not name it.
    expect(Object.fromEntries(new URLSearchParams(sent?.body ?? ''))).toEqual({
      grant_type: 'authorization_code',
      code: 'code-1',
      redirect_uri: 'https://consola.sprocket.example/cb',
      code_verifier: 'v'.repeat(43),
      resource: SERVER,
      client_id: 'client:sprocket',
    });
  });

  it('refreshes for the same resource, and a public client names itself in the form', async () => {
    const { ports, asked } = fakePorts({
      [`POST ${tokenEndpoint}`]: json(400, { error: 'invalid_grant' }),
    });
    const answer = await refresh(
      ports,
      {
        clientId: 'public',
        clientSecret: null,
        authMethod: 'none',
        tokenEndpoint,
        refreshToken: 'rt-1',
        resource: SERVER,
      },
      signal,
    );
    expect(answer).toEqual({ kind: 'refused', code: 'invalid_grant' });
    expect(asked[0]?.headers.authorization).toBeUndefined();
    expect(Object.fromEntries(new URLSearchParams(asked[0]?.body ?? ''))).toEqual({
      grant_type: 'refresh_token',
      refresh_token: 'rt-1',
      resource: SERVER,
      client_id: 'public',
    });
  });

  it('reads tokens that are not Bearer as a refusal, never a success', async () => {
    const { ports } = fakePorts({
      [`POST ${tokenEndpoint}`]: json(200, { access_token: 'x', token_type: 'mac' }),
    });
    const answer = await refresh(
      ports,
      { ...client, tokenEndpoint, refreshToken: 'rt', resource: SERVER },
      signal,
    );
    expect(answer).toEqual({ kind: 'refused', code: 'other' });
  });

  it('revokes as far as the server answers', async () => {
    const revocationEndpoint = 'https://auth.sprocket.example/revoke';
    const ok = fakePorts({ [`POST ${revocationEndpoint}`]: json(200, undefined) });
    expect(
      await revoke(
        ok.ports,
        { ...client, revocationEndpoint, token: 'rt-1', tokenKind: 'refresh_token' },
        signal,
      ),
    ).toEqual({ kind: 'revoked' });
    expect(Object.fromEntries(new URLSearchParams(ok.asked[0]?.body ?? ''))).toEqual({
      token: 'rt-1',
      token_type_hint: 'refresh_token',
      client_id: 'client:sprocket',
    });
    const down = fakePorts({
      [`POST ${revocationEndpoint}`]: { kind: 'unreachable', refused: null },
    });
    expect(
      await revoke(
        down.ports,
        { ...client, revocationEndpoint, token: 'rt-1', tokenKind: 'refresh_token' },
        signal,
      ),
    ).toEqual({ kind: 'not_revoked' });
  });
});

describe('the bodies the API sends', () => {
  const identity = { clientId: 'c', clientSecret: null, authMethod: 'none' };

  it('are read exactly, with no field more or less', () => {
    expect(readDiscoverInput({ url: SERVER })).toEqual({ url: SERVER });
    expect(readDiscoverInput({ url: SERVER, extra: 1 })).toBeNull();
    expect(readDiscoverInput({})).toBeNull();
    expect(readDiscoverInput({ url: 'a b' })).toBeNull();
    expect(
      readRegisterInput({
        registrationEndpoint: 'https://a.example/r',
        redirectUri: 'https://c.example/cb',
        clientName: 'Consola',
        clientUri: 'https://c.example',
        authMethod: 'none',
        scope: null,
      }),
    ).not.toBeNull();
    expect(
      readRegisterInput({
        registrationEndpoint: 'https://a.example/r',
        redirectUri: 'https://c.example/cb',
        clientName: 'Consola',
        clientUri: 'https://c.example',
        authMethod: 'private_key_jwt',
        scope: null,
      }),
    ).toBeNull();
  });

  it('take a verifier PKCE allows, and a token a header can carry', () => {
    const exchangeBody = {
      ...identity,
      tokenEndpoint: 'https://a.example/t',
      code: 'code',
      codeVerifier: 'v'.repeat(43),
      redirectUri: 'https://c.example/cb',
      resource: SERVER,
    };
    expect(readExchangeInput(exchangeBody)).not.toBeNull();
    expect(readExchangeInput({ ...exchangeBody, codeVerifier: 'short' })).toBeNull();
    expect(readExchangeInput({ ...exchangeBody, code: 'a\nb' })).toBeNull();
    expect(
      readRefreshInput({
        ...identity,
        tokenEndpoint: 'https://a.example/t',
        refreshToken: 'r',
        resource: SERVER,
      }),
    ).not.toBeNull();
    expect(
      readRevokeInput({
        ...identity,
        revocationEndpoint: 'https://a.example/v',
        token: 't',
        tokenKind: 'id_token',
      }),
    ).toBeNull();
  });
});
