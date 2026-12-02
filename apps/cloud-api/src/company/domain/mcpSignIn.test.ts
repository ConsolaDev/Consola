import { describe, expect, it } from 'vitest';
import {
  authorizationAddress,
  chooseClient,
  clientMetadataDocument,
  isSafeAddress,
  issuerAnswered,
  metadataDocumentAddress,
  noClientReason,
  readOAuthSettings,
  tokenFresh,
} from './mcpSignIn.js';
import type { SignInOffer } from './mcpSignIn.js';

/** A sign-in's rules alone. Every address is sprocket's, made up. */

const OFFER: SignInOffer = {
  resource: 'https://mcp.sprocket.example/mcp',
  issuer: 'https://auth.sprocket.example',
  authorizationEndpoint: 'https://auth.sprocket.example/authorize',
  tokenEndpoint: 'https://auth.sprocket.example/token',
  registrationEndpoint: 'https://auth.sprocket.example/register',
  revocationEndpoint: null,
  scope: 'tickets:read',
  clientIdMetadataDocument: true,
  issPromised: true,
  authMethods: ['client_secret_basic', 'none'],
};
const DOCUMENT = 'https://consola.sprocket.example/api/mcp-connections/oauth/client-metadata.json';
const CONFIGURED = {
  issuer: 'https://auth.sprocket.example',
  clientId: 'sprocket-by-hand',
  clientSecret: 'shh',
  authMethod: 'client_secret_basic' as const,
};

describe('the client a sign-in uses', () => {
  it('is the metadata document first, where the issuer takes one and the deployment serves one', () => {
    expect(chooseClient(OFFER, { metadataDocument: DOCUMENT, configured: [CONFIGURED] })).toEqual({
      kind: 'metadata_document',
      clientId: DOCUMENT,
    });
  });

  it('is then a client registered by hand for that very issuer, never another’s (confused deputy)', () => {
    const offer = { ...OFFER, clientIdMetadataDocument: false };
    expect(chooseClient(offer, { metadataDocument: DOCUMENT, configured: [CONFIGURED] })).toEqual({
      kind: 'configured',
      client: CONFIGURED,
    });
    // An issuer that names itself almost as the configured one gets no secret of it.
    for (const issuer of [
      'https://auth.sprocket.example/',
      'https://AUTH.sprocket.example',
      'https://evil.example',
    ]) {
      expect(
        chooseClient({ ...offer, issuer }, { metadataDocument: null, configured: [CONFIGURED] }),
      ).toEqual({
        kind: 'register',
        registrationEndpoint: OFFER.registrationEndpoint,
        authMethod: 'none',
      });
    }
  });

  it('is last one the issuer registers, public where it takes one, and none with no way', () => {
    const offer = { ...OFFER, clientIdMetadataDocument: false };
    expect(
      chooseClient(
        { ...offer, authMethods: ['client_secret_post'] },
        { metadataDocument: null, configured: [] },
      ),
    ).toEqual({
      kind: 'register',
      registrationEndpoint: OFFER.registrationEndpoint,
      authMethod: 'client_secret_post',
    });
    expect(
      chooseClient(
        { ...offer, registrationEndpoint: null },
        { metadataDocument: null, configured: [] },
      ),
    ).toBeNull();
    expect(
      chooseClient({ ...offer, authMethods: [] }, { metadataDocument: null, configured: [] }),
    ).toBeNull();
  });
});

describe('why a sign-in has no client', () => {
  it('is the deployment’s address, where the service takes only a document it can fetch', () => {
    const offer = { ...OFFER, registrationEndpoint: null };
    expect(noClientReason(offer, { metadataDocument: null })).toBe('needs_public_address');
    expect(noClientReason(offer, { metadataDocument: DOCUMENT })).toBe('no_client');
    expect(
      noClientReason({ ...offer, clientIdMetadataDocument: false }, { metadataDocument: null }),
    ).toBe('no_client');
  });
});

describe('an address a person is sent to', () => {
  it('is https at a host name, or loopback in development', () => {
    expect(isSafeAddress('https://auth.sprocket.example/authorize?x=1', { loopback: false })).toBe(
      true,
    );
    expect(isSafeAddress('http://localhost:5175/cb', { loopback: true })).toBe(true);
    for (const refused of [
      'http://auth.sprocket.example/authorize',
      'https://10.0.0.5/authorize',
      'https://[fd00::1]/authorize',
      'http://localhost:5175/cb',
      'https://127.0.0.1/authorize',
      'https://user:pw@auth.sprocket.example/',
      'https://auth.sprocket.example/#x',
      'javascript:alert(1)',
      'not an address',
    ]) {
      expect([refused, isSafeAddress(refused, { loopback: false })]).toEqual([refused, false]);
    }
  });

  it('carries every parameter of the request as the app’s own, over any the page named (open redirect)', () => {
    const address = authorizationAddress(
      'https://auth.sprocket.example/authorize?tenant=sprocket&redirect_uri=https://evil.example&state=theirs',
      {
        clientId: 'client-1',
        redirectUri: 'https://consola.sprocket.example/api/mcp-connections/oauth/callback',
        state: 'ours',
        codeChallenge: 'challenge',
        resource: OFFER.resource,
        scope: null,
      },
      { loopback: false },
    );
    const url = new URL(address ?? '');
    expect(url.origin).toBe('https://auth.sprocket.example');
    expect(Object.fromEntries(url.searchParams)).toEqual({
      tenant: 'sprocket',
      redirect_uri: 'https://consola.sprocket.example/api/mcp-connections/oauth/callback',
      state: 'ours',
      response_type: 'code',
      client_id: 'client-1',
      code_challenge: 'challenge',
      code_challenge_method: 'S256',
      resource: OFFER.resource,
    });
  });

  it('is none for a sign-in page that is not one (SSRF in a browser)', () => {
    const request = {
      clientId: 'c',
      redirectUri: 'https://c.example/cb',
      state: 's',
      codeChallenge: 'x',
      resource: OFFER.resource,
      scope: 'a',
    };
    expect(
      authorizationAddress('http://192.168.1.1/authorize', request, { loopback: true }),
    ).toBeNull();
    expect(
      authorizationAddress('https://169.254.169.254/', request, { loopback: false }),
    ).toBeNull();
  });
});

describe('iss', () => {
  it('follows MCP’s table, compared as text', () => {
    const issuer = 'https://auth.sprocket.example';
    expect(issuerAnswered(issuer, true, issuer)).toBe(true);
    expect(issuerAnswered(issuer, true, undefined)).toBe(false);
    expect(issuerAnswered(issuer, false, undefined)).toBe(true);
    expect(issuerAnswered(issuer, false, 'https://evil.example')).toBe(false);
    for (const near of [
      `${issuer}/`,
      'https://AUTH.sprocket.example',
      'https://auth.sprocket.example:443',
    ]) {
      expect(issuerAnswered(issuer, true, near)).toBe(false);
    }
  });
});

describe('the metadata document', () => {
  it('is served only at an https origin an issuer can reach', () => {
    expect(metadataDocumentAddress('https://consola.sprocket.example')).toBe(DOCUMENT);
    expect(metadataDocumentAddress('http://localhost:5175')).toBeNull();
    expect(metadataDocumentAddress('https://localhost:5175')).toBeNull();
  });

  it('names itself, the callback alone, and no secret', () => {
    expect(clientMetadataDocument('https://consola.sprocket.example')).toEqual({
      client_id: DOCUMENT,
      client_name: 'Consola',
      client_uri: 'https://consola.sprocket.example',
      redirect_uris: ['https://consola.sprocket.example/api/mcp-connections/oauth/callback'],
      grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code'],
      token_endpoint_auth_method: 'none',
    });
  });
});

describe('a token’s life', () => {
  it('is refreshed two minutes before its end, and used when its end is not said', () => {
    const now = Date.parse('2026-12-02T10:00:00.000Z') / 1000;
    expect(tokenFresh('2026-12-02T10:05:00.000Z', now)).toBe(true);
    expect(tokenFresh('2026-12-02T10:01:59.000Z', now)).toBe(false);
    expect(tokenFresh('2026-12-02T09:00:00.000Z', now)).toBe(false);
    expect(tokenFresh(null, now)).toBe(true);
    expect(tokenFresh('garbled', now)).toBe(false);
  });
});

describe('a stored sign-in', () => {
  it('is read whole or not at all', () => {
    const stored = {
      issuer: OFFER.issuer,
      authorizationEndpoint: OFFER.authorizationEndpoint,
      tokenEndpoint: OFFER.tokenEndpoint,
      revocationEndpoint: null,
      resource: OFFER.resource,
      scope: null,
      issPromised: false,
      client: { kind: 'registered', clientId: 'c', authMethod: 'none' },
    };
    expect(readOAuthSettings(stored)).toEqual(stored);
    expect(
      readOAuthSettings({ ...stored, client: { ...stored.client, kind: 'other' } }),
    ).toBeNull();
    expect(readOAuthSettings({ ...stored, tokenEndpoint: 7 })).toBeNull();
    expect(readOAuthSettings(null)).toBeNull();
  });
});
