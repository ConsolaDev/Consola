import { memoryLog } from '@consola/logging/testing';
import { createServer } from 'node:http';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import {
  createRelaySignIn,
  readDiscoverAnswer,
  readOptionsAnswer,
  readRegisterAnswer,
  readTokensAnswer,
} from './relaySignIn.js';
import { createSignInStateSigner, signInRandom } from './signInSecrets.js';

/**
 * The relay's sign-in routes as the app calls them, against a stand-in on loopback, and the
 * state's signer and PKCE. Every value is sprocket's, made up.
 */

const SECRET = 'sprocket-relay-secret-0123456789abcdef';
const servers: Server[] = [];
afterEach(async () => {
  for (const server of servers.splice(0)) {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

/** A stand-in answering every request with `answer`, recording what it was sent. */
async function standIn(
  answer: (path: string) => { status: number; body?: string; headers?: Record<string, string> },
) {
  const asked: Array<{ path: string; authorization: string | undefined; body: string }> = [];
  const server = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on('data', (chunk: Buffer) => chunks.push(chunk));
    request.on('end', () => {
      asked.push({
        path: request.url ?? '',
        authorization: request.headers.authorization,
        body: Buffer.concat(chunks).toString('utf8'),
      });
      const { status, body, headers } = answer(request.url ?? '');
      response.writeHead(status, headers).end(body);
    });
  });
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, asked };
}

describe('the relay’s sign-in routes', () => {
  it('are asked with the relay’s secret, the request’s fields as JSON, and read strictly', async () => {
    const relay = await standIn(() => ({
      status: 200,
      body: JSON.stringify({
        kind: 'tokens',
        accessToken: 'at-1',
        refreshToken: 'rt-1',
        expiresIn: 60,
      }),
    }));
    const logged = memoryLog();
    const signIn = createRelaySignIn({ internalUrl: relay.url, secret: SECRET, log: logged.log });
    const input = {
      clientId: 'c',
      clientSecret: null,
      authMethod: 'none' as const,
      tokenEndpoint: 'https://auth.sprocket.example/token',
      refreshToken: 'rt-0',
      resource: 'https://mcp.sprocket.example/mcp',
    };
    expect(await signIn.refresh(input)).toEqual({
      kind: 'tokens',
      accessToken: 'at-1',
      refreshToken: 'rt-1',
      expiresIn: 60,
    });
    expect(relay.asked).toEqual([
      {
        path: '/internal/oauth/refresh',
        authorization: `Bearer ${SECRET}`,
        body: JSON.stringify(input),
      },
    ]);
    expect(logged.messages()).toEqual([]);
  });

  it('are unavailable on a redirect, another status, an answer too large or of another shape, and say why by route alone', async () => {
    for (const answer of [
      { status: 302, headers: { location: 'http://169.254.169.254/' } },
      { status: 401 },
      { status: 200, body: 'x'.repeat(70 * 1024) },
      { status: 200, body: '<html>' },
      {
        status: 200,
        body: JSON.stringify({
          kind: 'tokens',
          accessToken: 'a\r\nx: y',
          refreshToken: null,
          expiresIn: null,
        }),
      },
    ]) {
      const relay = await standIn(() => answer);
      const logged = memoryLog();
      const signIn = createRelaySignIn({ internalUrl: relay.url, secret: SECRET, log: logged.log });
      expect(await signIn.discover('https://mcp.sprocket.example/mcp')).toEqual({
        kind: 'relay_unavailable',
      });
      expect(logged.messages()).toHaveLength(1);
      expect(logged.messages()[0]).toContain('discover');
      expect(logged.text()).not.toMatch(/sprocket|html|169\.254/);
    }
  });

  it('say whether a token was revoked', async () => {
    const relay = await standIn(() => ({
      status: 200,
      body: JSON.stringify({ kind: 'not_revoked' }),
    }));
    const signIn = createRelaySignIn({
      internalUrl: relay.url,
      secret: SECRET,
      log: memoryLog().log,
    });
    expect(
      await signIn.revoke({
        clientId: 'c',
        clientSecret: null,
        authMethod: 'none',
        revocationEndpoint: 'https://auth.sprocket.example/revoke',
        token: 't',
        tokenKind: 'refresh_token',
      }),
    ).toBe(false);
  });
});

describe('the relay’s answers', () => {
  const offer = {
    kind: 'sign_in',
    resource: 'https://mcp.sprocket.example/mcp',
    issuer: 'https://auth.sprocket.example',
    authorizationEndpoint: 'https://auth.sprocket.example/authorize',
    tokenEndpoint: 'https://auth.sprocket.example/token',
    registrationEndpoint: null,
    revocationEndpoint: null,
    scope: null,
    clientIdMetadataDocument: true,
    issPromised: false,
    authMethods: ['none'],
  };

  it('are read with exactly their fields', () => {
    expect(readDiscoverAnswer(offer)).toEqual(offer);
    expect(readDiscoverAnswer({ ...offer, extra: 1 })).toBeNull();
    expect(readDiscoverAnswer({ ...offer, authMethods: ['private_key_jwt'] })).toBeNull();
    expect(readDiscoverAnswer({ kind: 'none', reason: 'no_pkce' })).toEqual({
      kind: 'none',
      reason: 'no_pkce',
    });
    expect(readDiscoverAnswer({ kind: 'none', reason: 'no_client' })).toBeNull();
    expect(readDiscoverAnswer({ kind: 'none', reason: 'needs_public_address' })).toBeNull();
    expect(readRegisterAnswer({ kind: 'refused', code: 'invalid_redirect_uri' })).toEqual({
      kind: 'refused',
      code: 'invalid_redirect_uri',
    });
    expect(
      readRegisterAnswer({
        kind: 'registered',
        clientId: 'c',
        clientSecret: null,
        authMethod: 'client_secret_basic',
        secretExpiresAt: null,
      }),
    ).toBeNull();
    expect(readTokensAnswer({ kind: 'refused', code: 'Visit https://evil.example' })).toBeNull();
    expect(
      readTokensAnswer({ kind: 'tokens', accessToken: 'a', refreshToken: null, expiresIn: 0 }),
    ).toBeNull();
  });

  it('of each way in are read with exactly their fields', () => {
    const service = {
      kind: 'offered',
      issuer: 'https://auth.sprocket.example',
      tokenEndpoint: 'https://auth.sprocket.example/token',
      revocationEndpoint: null,
      resource: 'https://mcp.sprocket.example/mcp',
      authMethod: 'client_secret_post',
    };
    const options = { kind: 'options', signIn: offer, clientCredentials: service };
    expect(readOptionsAnswer(options)).toEqual(options);
    const none = { kind: 'none', reason: 'not_offered' };
    expect(readOptionsAnswer({ ...options, clientCredentials: none })).toEqual({
      ...options,
      clientCredentials: none,
    });
    for (const wrong of [
      { ...options, extra: 1 },
      { ...options, signIn: { kind: 'relay_unavailable' } },
      { ...options, clientCredentials: { kind: 'none', reason: 'no_pkce' } },
      { ...options, clientCredentials: { ...service, authMethod: 'none' } },
      { ...options, clientCredentials: { ...service, tokenEndpoint: 'not-an-address' } },
      { ...options, clientCredentials: { ...service, clientSecret: 'x' } },
      offer,
      null,
    ]) {
      expect(readOptionsAnswer(wrong)).toBeNull();
    }
  });
});

describe('a sign-in’s state and PKCE', () => {
  const state = { signInId: 'sign-in-1', expiresAt: 1_796_000_600 };

  it('reads back only a state it signed, whole and unchanged', () => {
    const signer = createSignInStateSigner('sprocket-auth-secret-that-is-long-enough-to-derive');
    const token = signer.sign(state);
    // The id, the expiry and their MAC, and nothing else.
    expect(token).toMatch(/^sign-in-1\.1796000600\.[A-Za-z0-9_-]{43}$/);
    expect(signer.read(token)).toEqual(state);
    const [id = '', expiresAt = '', mac = ''] = token.split('.');
    expect(signer.read(`sign-in-2.${expiresAt}.${mac}`)).toBeNull();
    expect(signer.read(`${id}.1796000601.${mac}`)).toBeNull();
    expect(signer.read(`${id}.${expiresAt}.`)).toBeNull();
    expect(signer.read(`${id}.${mac}`)).toBeNull();
    expect(signer.read(`${token}.x`)).toBeNull();
    expect(signer.read('x'.repeat(2000))).toBeNull();
    // Another secret's signer reads none of it.
    expect(
      createSignInStateSigner('another-secret-that-is-long-enough-to-derive-x').read(token),
    ).toBeNull();
  });

  it('makes a verifier PKCE allows and its S256 challenge, and ids that never repeat', () => {
    const { verifier, challenge } = signInRandom.pkce();
    expect(verifier).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(challenge).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(signInRandom.pkce().verifier).not.toBe(verifier);
    expect(signInRandom.signInId()).not.toBe(signInRandom.signInId());
  });
});
