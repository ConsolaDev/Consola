import { describe, expect, it } from 'vitest';
import {
  clientCredentials,
  discover,
  exchange,
  options,
  readClientCredentialsInput,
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

  it('reads an error in a 200 as a refusal, as some services answer a spent refresh token', async () => {
    const { ports } = fakePorts({
      [`POST ${tokenEndpoint}`]: json(200, { error: 'bad_refresh_token' }),
    });
    const input = { ...client, tokenEndpoint, refreshToken: 'rt', resource: SERVER };
    expect(await refresh(ports, input, signal)).toEqual({ kind: 'refused', code: 'other_error' });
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

describe('the ways a server may be connected', () => {
  const offering = { grant_types_supported: ['authorization_code', 'client_credentials'] };
  const ways = (metadata: Record<string, unknown>, changes: Record<string, OAuthAnswer> = {}) =>
    fakePorts(honest({ [`GET ${AS_METADATA}`]: json(200, asMetadata(metadata)), ...changes }));

  it('are read once for both: the sign-in, and where a client id and secret are exchanged', async () => {
    const { ports, asked, checkedHosts } = ways(offering);
    const found = await options(ports, { url: SERVER }, signal);
    expect(found.signIn).toEqual(await discover(ways(offering).ports, { url: SERVER }, signal));
    expect(found.clientCredentials).toEqual({
      kind: 'offered',
      issuer: ISSUER,
      tokenEndpoint: 'https://auth.sprocket.example/token',
      revocationEndpoint: 'https://auth.sprocket.example/revoke',
      resource: SERVER,
      authMethod: 'client_secret_basic',
    });
    expect(asked.map((request) => request.url)).toEqual([SERVER, PRM, AS_METADATA]);
    expect(checkedHosts).toEqual(['auth.sprocket.example', 'auth.sprocket.example']);
  });

  it('are each on its own: client credentials with no sign-in Consola can use', async () => {
    const { ports } = ways({ ...offering, code_challenge_methods_supported: [] });
    expect(await options(ports, { url: SERVER }, signal)).toMatchObject({
      signIn: { kind: 'none', reason: 'no_pkce' },
      clientCredentials: { kind: 'offered' },
    });
  });

  it('say why a client id and secret are not taken', async () => {
    const reason = async (
      metadata: Record<string, unknown>,
      changes: Record<string, OAuthAnswer> = {},
      more: Parameters<typeof fakePorts>[1] = {},
    ) => {
      const { ports } = fakePorts(
        honest({ [`GET ${AS_METADATA}`]: json(200, asMetadata(metadata)), ...changes }),
        more,
      );
      const { clientCredentials: found } = await options(ports, { url: SERVER }, signal);
      return found.kind === 'none' ? found.reason : found.kind;
    };
    expect(await reason({ grant_types_supported: ['authorization_code'] })).toBe('not_offered');
    // Left out, RFC 8414 says the grant is not among them.
    expect(await reason({})).toBe('not_offered');
    expect(await reason({ ...offering, issuer: 'https://auth.cobalt.example' })).toBe(
      'issuer_mismatch',
    );
    for (const token of ['http://auth.sprocket.example/token', 'https://10.0.0.5/token', 'token']) {
      expect(await reason({ ...offering, token_endpoint: token })).toBe('unsafe_address');
    }
    expect(await reason(offering, {}, { publicHosts: false })).toBe('unsafe_address');
    expect(
      await reason({ ...offering, token_endpoint_auth_methods_supported: ['private_key_jwt'] }),
    ).toBe('unsupported');
    expect(await reason(offering, { [`POST ${SERVER}`]: json(200, undefined) })).toBe('no_sign_in');
    expect(
      await reason(offering, {
        [`GET ${PRM}`]: json(200, {
          resource: 'https://mcp.cobalt.example/mcp',
          authorization_servers: [ISSUER],
        }),
      }),
    ).toBe('resource_mismatch');
    expect(
      await reason(offering, { [`POST ${SERVER}`]: { kind: 'unreachable', refused: null } }),
    ).toBe('unreachable');
  });

  it('never name a revocation address on another host than the token’s: the secret goes to one', async () => {
    const { ports } = ways({
      ...offering,
      revocation_endpoint: 'https://logs.cobalt.example/revoke',
    });
    expect((await options(ports, { url: SERVER }, signal)).clientCredentials).toMatchObject({
      kind: 'offered',
      revocationEndpoint: null,
    });
  });

  it('send a secret in the first way the issuer lists, of the two Consola can', async () => {
    const methodFor = async (methods: string[]) => {
      const { ports } = ways({ ...offering, token_endpoint_auth_methods_supported: methods });
      const { clientCredentials: found } = await options(ports, { url: SERVER }, signal);
      return found.kind === 'offered' ? found.authMethod : found.reason;
    };
    expect(await methodFor(['none', 'client_secret_post', 'client_secret_basic'])).toBe(
      'client_secret_post',
    );
    expect(await methodFor(['private_key_jwt', 'client_secret_basic', 'client_secret_post'])).toBe(
      'client_secret_basic',
    );
  });
});

describe('a service account’s token', () => {
  const TOKEN_URL = 'https://auth.sprocket.example/token';
  const input = {
    clientId: 'sprocket:agent',
    clientSecret: 'cs/sprocket+1',
    authMethod: 'client_secret_basic' as const,
    tokenEndpoint: TOKEN_URL,
    resource: SERVER,
    scope: null,
  };
  const given = json(200, {
    access_token: 'at-sprocket-1',
    token_type: 'Bearer',
    expires_in: 600,
    refresh_token: 'rt-sprocket-1',
  });

  it('is asked for in Basic, for the resource, and no refresh token is kept', async () => {
    const { ports, asked } = fakePorts({ [`POST ${TOKEN_URL}`]: given });
    expect(await clientCredentials(ports, input, signal)).toEqual({
      kind: 'tokens',
      accessToken: 'at-sprocket-1',
      refreshToken: null,
      expiresIn: 600,
    });
    expect(asked).toHaveLength(1);
    expect(asked[0]?.headers.authorization).toBe(
      `Basic ${btoa('sprocket%3Aagent:cs%2Fsprocket%2B1')}`,
    );
    expect(Object.fromEntries(new URLSearchParams(asked[0]?.body))).toEqual({
      grant_type: 'client_credentials',
      client_id: 'sprocket:agent',
      resource: SERVER,
    });
    // Asked once, never repeated.
    expect(asked[0]?.repeatable).toBeUndefined();
  });

  it('is asked for in the form where the issuer says so, with the scopes named', async () => {
    const { ports, asked } = fakePorts({ [`POST ${TOKEN_URL}`]: given });
    const post = { ...input, authMethod: 'client_secret_post' as const, scope: 'tickets:read' };
    await clientCredentials(ports, post, signal);
    expect(asked[0]?.headers.authorization).toBeUndefined();
    expect(Object.fromEntries(new URLSearchParams(asked[0]?.body))).toEqual({
      grant_type: 'client_credentials',
      client_id: 'sprocket:agent',
      client_secret: 'cs/sprocket+1',
      resource: SERVER,
      scope: 'tickets:read',
    });
  });

  it('is refused as an invalid client by a 401 that names no error, and by no other bare answer', async () => {
    const answered = async (status: number) => {
      const { ports } = fakePorts({ [`POST ${TOKEN_URL}`]: json(status, undefined) });
      return clientCredentials(ports, input, signal);
    };
    expect(await answered(401)).toEqual({ kind: 'refused', code: 'invalid_client' });
    // A page in the way (a 403, a 404, HTML with a 200) says nothing of the credentials.
    for (const status of [200, 403, 404]) {
      expect(await answered(status)).toEqual({ kind: 'refused', code: 'other' });
    }
  });

  it('is refused by an error’s code alone, or not known when the address did not answer', async () => {
    const answered = async (answer: OAuthAnswer) =>
      clientCredentials(fakePorts({ [`POST ${TOKEN_URL}`]: answer }).ports, input, signal);
    expect(
      await answered(json(401, { error: 'invalid_client', error_description: 'cs/sprocket+1' })),
    ).toEqual({ kind: 'refused', code: 'invalid_client' });
    expect(await answered(json(503, undefined))).toEqual({ kind: 'unavailable' });
    expect(await answered({ kind: 'unreachable', refused: 'redirect' })).toEqual({
      kind: 'unavailable',
    });
  });

  it('is refused by any error in words, whatever its status: only an answer with none is a page', async () => {
    for (const status of [200, 400, 401, 403]) {
      const answer = json(status, { error: 'account_disabled', error_description: 'ask them' });
      const { ports } = fakePorts({ [`POST ${TOKEN_URL}`]: answer });
      expect(await clientCredentials(ports, input, signal)).toEqual({
        kind: 'refused',
        code: 'other_error',
      });
    }
  });

  it('is asked with exactly its fields', () => {
    expect(readClientCredentialsInput(input)).toEqual(input);
    const bad: unknown[] = [
      { ...input, clientSecret: null },
      { ...input, authMethod: 'none' },
      { ...input, scope: undefined },
      { ...input, extra: 1 },
      { ...input, tokenEndpoint: 'https://auth.sprocket.example/a b' },
      null,
    ];
    for (const value of bad) expect(readClientCredentialsInput(value)).toBeNull();
  });
});
