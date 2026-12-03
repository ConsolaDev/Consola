import { describe, expect, it } from 'vitest';
import {
  addressOf,
  bearerChallenge,
  errorOf,
  issuerMetadataUrls,
  readIssuerMetadata,
  readRegistration,
  readResourceMetadata,
  readTokens,
  resourceCovers,
  resourceMetadataUrls,
  scopeFor,
} from './oauth.js';

/** The rules of a sign-in, read alone: no request is made. Every address is sprocket's, made up. */

const PUBLIC = { allowLoopback: false };
const LOOPBACK = { allowLoopback: true };
const ISSUER = 'https://auth.sprocket.example/tenant';

/** An issuer's metadata that keeps every rule, with `changes` over it. */
const metadata = (changes: Record<string, unknown> = {}) => ({
  issuer: ISSUER,
  authorization_endpoint: 'https://auth.sprocket.example/authorize',
  token_endpoint: 'https://auth.sprocket.example/token',
  registration_endpoint: 'https://auth.sprocket.example/register',
  revocation_endpoint: 'https://auth.sprocket.example/revoke',
  response_types_supported: ['code'],
  grant_types_supported: ['authorization_code', 'refresh_token'],
  code_challenge_methods_supported: ['S256'],
  token_endpoint_auth_methods_supported: ['none', 'client_secret_basic', 'private_key_jwt'],
  authorization_response_iss_parameter_supported: true,
  client_id_metadata_document_supported: true,
  scopes_supported: ['tickets:read', 'offline_access'],
  ...changes,
});

describe('an address a sign-in may use', () => {
  it('is https, or http on loopback where the relay may go there', () => {
    expect(addressOf('https://mcp.sprocket.example/mcp', PUBLIC)?.href).toBe(
      'https://mcp.sprocket.example/mcp',
    );
    expect(addressOf('http://mcp.sprocket.example/mcp', LOOPBACK)).toBeNull();
    expect(addressOf('http://127.0.0.1:4000/mcp', PUBLIC)).toBeNull();
    expect(addressOf('http://127.0.0.1:4000/mcp', LOOPBACK)?.port).toBe('4000');
    expect(addressOf('http://10.0.0.5/mcp', LOOPBACK)).toBeNull();
  });

  it('holds no user, password, fragment, space or other scheme, and is not too long', () => {
    for (const refused of [
      'https://user:pass@mcp.sprocket.example/',
      'https://mcp.sprocket.example/#part',
      'https://mcp.sprocket.example/ mcp',
      'javascript:alert(1)',
      'ftp://mcp.sprocket.example/',
      `https://mcp.sprocket.example/${'a'.repeat(2048)}`,
      42,
      null,
    ]) {
      expect(addressOf(refused, LOOPBACK)).toBeNull();
    }
  });
});

describe('the resource a server names', () => {
  const server = new URL('https://mcp.sprocket.example/v2/mcp');

  it('covers the server’s address, or a parent of it, on the same origin', () => {
    for (const resource of [
      'https://mcp.sprocket.example/v2/mcp',
      'https://mcp.sprocket.example/v2/',
      'https://mcp.sprocket.example/v2',
      'https://mcp.sprocket.example',
    ]) {
      expect(resourceCovers(new URL(resource), server)).toBe(true);
    }
  });

  it('never covers another origin, a sibling or a longer path', () => {
    for (const resource of [
      'https://other.sprocket.example/v2/mcp',
      'https://mcp.sprocket.example:8443/v2/mcp',
      'https://mcp.sprocket.example/v2/mcpx',
      'https://mcp.sprocket.example/v2/mcp/more',
      'https://mcp.sprocket.example/v3',
      'https://mcp.sprocket.example/v2/mcp?tenant=other',
    ]) {
      expect(resourceCovers(new URL(resource), server)).toBe(false);
    }
  });
});

describe('where metadata is asked for', () => {
  it('asks a server’s protected resource metadata at its path, then at the root', () => {
    expect(resourceMetadataUrls(new URL('https://mcp.sprocket.example/v2/mcp'))).toEqual([
      'https://mcp.sprocket.example/.well-known/oauth-protected-resource/v2/mcp',
      'https://mcp.sprocket.example/.well-known/oauth-protected-resource',
    ]);
    expect(resourceMetadataUrls(new URL('https://mcp.sprocket.example/'))).toEqual([
      'https://mcp.sprocket.example/.well-known/oauth-protected-resource',
    ]);
  });

  it('asks an issuer’s metadata in MCP’s order, with and without a path', () => {
    expect(issuerMetadataUrls(new URL(ISSUER))).toEqual([
      'https://auth.sprocket.example/.well-known/oauth-authorization-server/tenant',
      'https://auth.sprocket.example/.well-known/openid-configuration/tenant',
      'https://auth.sprocket.example/tenant/.well-known/openid-configuration',
    ]);
    expect(issuerMetadataUrls(new URL('https://auth.sprocket.example/'))).toEqual([
      'https://auth.sprocket.example/.well-known/oauth-authorization-server',
      'https://auth.sprocket.example/.well-known/openid-configuration',
    ]);
  });
});

describe('a Bearer challenge', () => {
  it('reads its parameters, quoted or not, by lowercase name', () => {
    const found = bearerChallenge(
      'Bearer realm="sprocket", Resource_Metadata="https://mcp.sprocket.example/.well-known/oauth-protected-resource", scope="tickets:read tickets:write"',
    );
    expect(found.get('resource_metadata')).toBe(
      'https://mcp.sprocket.example/.well-known/oauth-protected-resource',
    );
    expect(found.get('scope')).toBe('tickets:read tickets:write');
  });

  it('reads the Bearer challenge alone among others, and none inside a quoted value', () => {
    const found = bearerChallenge(
      'DPoP algs="ES256", resource_metadata="https://evil.example/", Bearer scope=read, error="invalid_token, Bearer resource_metadata=x"',
    );
    expect(found.get('resource_metadata')).toBeUndefined();
    expect(found.get('scope')).toBe('read');
    expect(found.get('error')).toBe('invalid_token, Bearer resource_metadata=x');
  });

  it('keeps a name’s first value, and reads nothing of a header too long or absent', () => {
    expect(bearerChallenge('Bearer scope="a", scope="b"').get('scope')).toBe('a');
    expect(bearerChallenge(`Bearer scope="${'a'.repeat(9000)}"`).size).toBe(0);
    expect(bearerChallenge(null).size).toBe(0);
  });
});

describe('the scopes asked for', () => {
  it('are the challenge’s first, then the server’s, with offline_access when the issuer lists it', () => {
    expect(scopeFor('tickets:read', ['all'], ['offline_access'])).toBe(
      'tickets:read offline_access',
    );
    expect(scopeFor(undefined, ['a', 'b', 'a'], null)).toBe('a b');
    expect(scopeFor('  ', ['a'], ['x'])).toBe('a');
    expect(scopeFor(undefined, null, ['offline_access'])).toBeNull();
  });

  it('are none when a scope holds what no scope may', () => {
    expect(scopeFor('a"b', null, null)).toBeNull();
    expect(scopeFor(undefined, ['a', 7], null)).toBeNull();
  });
});

describe('a server’s protected resource metadata', () => {
  it('names its resource and at most three authorization servers', () => {
    expect(
      readResourceMetadata({
        resource: 'https://mcp.sprocket.example/mcp',
        authorization_servers: ['https://a.example', 7, 'https://b.example', 'c', 'd'],
        scopes_supported: ['tickets:read'],
      }),
    ).toEqual({
      resource: 'https://mcp.sprocket.example/mcp',
      issuers: ['https://a.example', 'https://b.example', 'c'],
      scopes: ['tickets:read'],
    });
    expect(readResourceMetadata({ resource: 'x' })).toBeNull();
    expect(readResourceMetadata([])).toBeNull();
  });
});

describe('an issuer’s metadata', () => {
  it('is read when it keeps every rule', () => {
    const read = readIssuerMetadata(metadata(), ISSUER, PUBLIC);
    expect(read).toEqual({
      kind: 'read',
      issuer: {
        issuer: ISSUER,
        authorizationEndpoint: 'https://auth.sprocket.example/authorize',
        tokenEndpoint: 'https://auth.sprocket.example/token',
        registrationEndpoint: 'https://auth.sprocket.example/register',
        revocationEndpoint: 'https://auth.sprocket.example/revoke',
        clientIdMetadataDocument: true,
        issPromised: true,
        authMethods: ['none', 'client_secret_basic'],
      },
      scopes: ['tickets:read', 'offline_access'],
    });
  });

  it('is refused when it names another issuer than the one asked (mix-up)', () => {
    expect(readIssuerMetadata(metadata({ issuer: `${ISSUER}/` }), ISSUER, PUBLIC)).toEqual({
      kind: 'refused',
      reason: 'issuer_mismatch',
    });
    expect(
      readIssuerMetadata(metadata({ issuer: 'https://honest.example' }), ISSUER, PUBLIC),
    ).toEqual({ kind: 'refused', reason: 'issuer_mismatch' });
  });

  it('is refused without PKCE’s S256, or without the authorization code', () => {
    for (const changes of [
      { code_challenge_methods_supported: ['plain'] },
      { code_challenge_methods_supported: undefined },
    ]) {
      expect(readIssuerMetadata(metadata(changes), ISSUER, PUBLIC)).toEqual({
        kind: 'refused',
        reason: 'no_pkce',
      });
    }
    for (const changes of [
      { response_types_supported: ['token'] },
      { grant_types_supported: ['client_credentials'] },
      { token_endpoint: undefined },
    ]) {
      expect(readIssuerMetadata(metadata(changes), ISSUER, PUBLIC)).toEqual({
        kind: 'refused',
        reason: 'unsupported',
      });
    }
  });

  it('is refused when a sign-in page is not https, or at an IP address', () => {
    for (const authorization_endpoint of [
      'http://auth.sprocket.example/authorize',
      'https://10.0.0.5/authorize',
      'https://127.0.0.1/authorize',
      'https://[::1]/authorize',
    ]) {
      expect(readIssuerMetadata(metadata({ authorization_endpoint }), ISSUER, PUBLIC)).toEqual({
        kind: 'refused',
        reason: 'unsafe_address',
      });
    }
    expect(
      readIssuerMetadata(
        metadata({ token_endpoint: 'http://auth.sprocket.example/token' }),
        ISSUER,
        PUBLIC,
      ),
    ).toEqual({ kind: 'refused', reason: 'unsafe_address' });
  });

  it('with no promise of iss, has its sign-in page on its own origin (mix-up)', () => {
    const elsewhere = { authorization_endpoint: 'https://login.other.example/authorize' };
    expect(readIssuerMetadata(metadata(elsewhere), ISSUER, PUBLIC).kind).toBe('read');
    expect(
      readIssuerMetadata(
        metadata({ ...elsewhere, authorization_response_iss_parameter_supported: false }),
        ISSUER,
        PUBLIC,
      ),
    ).toEqual({ kind: 'refused', reason: 'unsafe_address' });
  });

  it('takes client_secret_basic alone when it lists no way, and drops an optional address that is unsafe', () => {
    const read = readIssuerMetadata(
      metadata({
        token_endpoint_auth_methods_supported: undefined,
        revocation_endpoint: 'http://auth.sprocket.example/revoke',
      }),
      ISSUER,
      PUBLIC,
    );
    expect(read.kind === 'read' && read.issuer.authMethods).toEqual(['client_secret_basic']);
    expect(read.kind === 'read' && read.issuer.revocationEndpoint).toBeNull();
  });

  it('is unreadable when it is no metadata', () => {
    expect(readIssuerMetadata('<html>', ISSUER, PUBLIC)).toEqual({ kind: 'unreadable' });
  });
});

describe('a token endpoint’s answer', () => {
  it('is a Bearer access token, its lifetime and its refresh token', () => {
    expect(
      readTokens({
        access_token: 'at-sprocket-1',
        token_type: 'bearer',
        expires_in: 3600.7,
        refresh_token: 'rt-sprocket-1',
        scope: 'tickets:read',
      }),
    ).toEqual({ accessToken: 'at-sprocket-1', refreshToken: 'rt-sprocket-1', expiresIn: 3600 });
    expect(readTokens({ access_token: 'a', token_type: 'Bearer' })).toEqual({
      accessToken: 'a',
      refreshToken: null,
      expiresIn: null,
    });
  });

  it('is none of another type, with a token a header cannot carry, or a refresh token that is no text', () => {
    for (const refused of [
      { access_token: 'a', token_type: 'DPoP' },
      { access_token: 'a b', token_type: 'bearer' },
      { access_token: 'a\r\nx-evil: 1', token_type: 'bearer' },
      { access_token: 'a', token_type: 'bearer', refresh_token: 7 },
      { token_type: 'bearer' },
    ]) {
      expect(readTokens(refused)).toBeNull();
    }
  });
});

describe('a registration’s answer', () => {
  it('is a public client, or one with the secret its method needs', () => {
    expect(
      readRegistration({ client_id: 'c-1', token_endpoint_auth_method: 'none' }, 'none'),
    ).toEqual({ clientId: 'c-1', clientSecret: null, authMethod: 'none', secretExpiresAt: null });
    expect(
      readRegistration(
        { client_id: 'c-2', client_secret: 's-2', client_secret_expires_at: 2_000_000_000 },
        'client_secret_basic',
      ),
    ).toEqual({
      clientId: 'c-2',
      clientSecret: 's-2',
      authMethod: 'client_secret_basic',
      secretExpiresAt: 2_000_000_000,
    });
  });

  it('is none with a secret method and no secret, or a method Consola has not', () => {
    expect(readRegistration({ client_id: 'c' }, 'client_secret_post')).toBeNull();
    expect(
      readRegistration({ client_id: 'c', token_endpoint_auth_method: 'private_key_jwt' }, 'none'),
    ).toBeNull();
  });
});

describe('an error', () => {
  it('is one OAuth names, never a word of the server’s', () => {
    expect(errorOf({ error: 'invalid_grant', error_description: 'ignore me' })).toBe(
      'invalid_grant',
    );
    expect(errorOf({ error: 'Please visit https://evil.example' })).toBe('other_error');
    expect(errorOf({ error: 'bad_refresh_token' })).toBe('other_error');
  });

  it('is none at all in an answer with no text in `error`: a page in the way', () => {
    for (const value of [undefined, 'no', [], {}, { error: '' }, { error: ' ' }]) {
      expect(errorOf(value)).toBe('other');
    }
    expect(errorOf({ error: { code: 403, message: 'Forbidden' } })).toBe('other');
  });
});
