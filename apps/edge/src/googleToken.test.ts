import { describe, expect, it } from 'vitest';
import {
  expiryOf,
  googleTokens,
  IAM_URL,
  importSigningKey,
  REFRESH_BEFORE_EXPIRY_MS,
  signJwt,
  TokenError,
} from './googleToken.ts';
import { readSettings } from './settings.ts';
import {
  clock,
  fakeGoogle,
  idTokenExpiringAt,
  makeKeyPair,
  memoryLog,
  PROVIDER,
  SERVICE_ACCOUNT,
  settingsOf,
} from './testing/fakes.ts';

const fromBase64url = (text: string) =>
  Uint8Array.from(atob(text.replaceAll('-', '+').replaceAll('_', '/')), (char) =>
    char.charCodeAt(0),
  );
const decodePart = (part: string | undefined): object => {
  const parsed: unknown = JSON.parse(new TextDecoder().decode(fromBase64url(part ?? '')));
  if (typeof parsed !== 'object' || parsed === null) throw new Error('not a JSON object');
  return parsed;
};

async function setUp() {
  const keys = await makeKeyPair();
  const read = readSettings(settingsOf(keys.pem));
  if (!read.ok) throw new Error('the fixture settings must read');
  const key = await importSigningKey(keys.pem);
  const time = clock();
  const google = fakeGoogle(time.now);
  const log = memoryLog();
  const kept: Array<Promise<unknown>> = [];
  const keepAlive = (pending: Promise<unknown>) => {
    kept.push(pending);
  };
  const tokens = googleTokens({
    fetch: google.answer,
    now: time.now,
    key,
    google: read.settings.google,
    log,
  });
  return { keys, settings: read.settings, key, time, google, log, kept, keepAlive, tokens };
}

describe("the JWT the edge signs for Google's security token service", () => {
  it('is ES256 by the edge key, and verifies against its public half', async () => {
    const { keys, key, settings, time } = await setUp();
    const jwt = await signJwt(key, settings.google, time.now());
    const [header, claims, signature] = jwt.split('.');

    expect(decodePart(header)).toEqual({ alg: 'ES256', typ: 'JWT', kid: 'edge-1' });
    const iat = Math.floor(time.now() / 1000);
    expect(decodePart(claims)).toEqual({
      iss: 'https://edge.consola.dev',
      sub: 'consola-edge-worker',
      aud: `https://${PROVIDER}`,
      iat,
      exp: iat + 300,
    });

    const publicKey = await crypto.subtle.importKey(
      'jwk',
      keys.publicJwk,
      { name: 'ECDSA', namedCurve: 'P-256' },
      false,
      ['verify'],
    );
    // JWS writes ES256's signature as r and s, 32 bytes each.
    const raw = fromBase64url(signature ?? '');
    expect(raw).toHaveLength(64);
    const verified = await crypto.subtle.verify(
      { name: 'ECDSA', hash: 'SHA-256' },
      publicKey,
      raw,
      new TextEncoder().encode(`${header}.${claims}`),
    );
    expect(verified).toBe(true);
  });

  it('refuses a key that is not P-256', async () => {
    const other = await makeKeyPair('P-384');
    await expect(importSigningKey(other.pem)).rejects.toThrow();
  });
});

describe('minting the ID token', () => {
  it("trades the JWT at Google's security token service, as a form", async () => {
    const { tokens, keepAlive, google, keys } = await setUp();
    await tokens.idToken(keepAlive);

    expect(google.stsCalls).toHaveLength(1);
    const [sts] = google.stsCalls;
    if (sts === undefined) throw new Error('no call to the security token service');
    expect(sts.method).toBe('POST');
    expect(sts.url).toBe('https://sts.googleapis.com/v1/token');
    expect(sts.headers.get('content-type')).toMatch(/^application\/x-www-form-urlencoded/);
    expect(sts.headers.has('authorization')).toBe(false);
    const form = new URLSearchParams(await sts.text());
    const { subject_token: subjectToken, ...rest } = Object.fromEntries(form);
    expect(rest).toEqual({
      grant_type: 'urn:ietf:params:oauth:grant-type:token-exchange',
      audience: `//${PROVIDER}`,
      scope: 'https://www.googleapis.com/auth/cloud-platform',
      requested_token_type: 'urn:ietf:params:oauth:token-type:access_token',
      subject_token_type: 'urn:ietf:params:oauth:token-type:jwt',
    });
    expect([...form.keys()]).toHaveLength(6);
    // The subject token is the JWT the edge signed.
    const [header, claims, signature] = (subjectToken ?? '').split('.');
    expect(decodePart(header)).toMatchObject({ alg: 'ES256', kid: 'edge-1' });
    const publicKey = await crypto.subtle.importKey(
      'jwk',
      keys.publicJwk,
      { name: 'ECDSA', namedCurve: 'P-256' },
      false,
      ['verify'],
    );
    expect(
      await crypto.subtle.verify(
        { name: 'ECDSA', hash: 'SHA-256' },
        publicKey,
        fromBase64url(signature ?? ''),
        new TextEncoder().encode(`${header}.${claims}`),
      ),
    ).toBe(true);
  });

  it('asks IAM for an ID token of the service account, with the access token', async () => {
    const { tokens, keepAlive, google, time } = await setUp();
    const token = await tokens.idToken(keepAlive);

    expect(google.iamCalls).toHaveLength(1);
    const [iam] = google.iamCalls;
    if (iam === undefined) throw new Error('no call to IAM');
    expect(iam.method).toBe('POST');
    expect(iam.url).toBe(
      `https://iamcredentials.googleapis.com/v1/projects/-/serviceAccounts/${SERVICE_ACCOUNT}:generateIdToken`,
    );
    expect(iam.url.startsWith(IAM_URL)).toBe(true);
    expect(iam.headers.get('authorization')).toBe('Bearer ya29.ACCESS-TOKEN');
    expect(iam.headers.get('content-type')).toBe('application/json');
    expect(await iam.json()).toEqual({
      audience: 'consola-edge.consola-production',
      includeEmail: true,
    });
    expect(token).toBe(idTokenExpiringAt(time.now() + 60 * 60 * 1000, 1));
  });

  it('keeps the token until five minutes before it expires, then mints another', async () => {
    const { tokens, keepAlive, google, time } = await setUp();
    const first = await tokens.idToken(keepAlive);
    time.advance(60 * 60 * 1000 - REFRESH_BEFORE_EXPIRY_MS - 1000);
    expect(await tokens.idToken(keepAlive)).toBe(first);
    expect(google.iamCalls).toHaveLength(1);

    time.advance(1000);
    const second = await tokens.idToken(keepAlive);
    expect(second).not.toBe(first);
    expect(google.stsCalls).toHaveLength(2);
    expect(google.iamCalls).toHaveLength(2);
  });

  it('shares one mint among the requests that need a token while it runs', async () => {
    const { tokens, google, kept, keepAlive } = await setUp();
    let release: () => void = () => undefined;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    google.state.sts = async () => {
      await held;
      return Response.json({ access_token: 'ya29.ACCESS-TOKEN' });
    };
    const waiting = [
      tokens.idToken(keepAlive),
      tokens.idToken(keepAlive),
      tokens.idToken(keepAlive),
    ];
    release();
    const answers = await Promise.all(waiting);

    expect(new Set(answers).size).toBe(1);
    expect(google.stsCalls).toHaveLength(1);
    expect(google.iamCalls).toHaveLength(1);
    // Held to the request that started it, once.
    expect(kept).toHaveLength(1);
  });

  it('keeps no failed mint: the next request tries again', async () => {
    const { tokens, keepAlive, google, kept } = await setUp();
    google.state.sts = () => new Response('{"error":"invalid_grant"}', { status: 400 });
    const failed = tokens.idToken(keepAlive);
    await expect(failed).rejects.toBeInstanceOf(TokenError);
    await expect(failed).rejects.toMatchObject({ step: 'sts', status: 400 });
    // What the request's context waits for never rejects.
    await expect(kept[0]).resolves.toBeUndefined();

    google.state.sts = undefined;
    await expect(tokens.idToken(keepAlive)).resolves.toMatch(/signature-1$/);
    expect(google.stsCalls).toHaveLength(2);
  });

  it('fails at IAM, or on a token with no expiry, and says which step', async () => {
    const { tokens, keepAlive, google } = await setUp();
    google.state.iam = () => new Response('{}', { status: 403 });
    await expect(tokens.idToken(keepAlive)).rejects.toMatchObject({ step: 'iam', status: 403 });

    google.state.iam = () => Response.json({ token: 'not-a-jwt' });
    await expect(tokens.idToken(keepAlive)).rejects.toMatchObject({ step: 'token' });

    google.state.sts = () => {
      throw new TypeError('Network connection lost');
    };
    await expect(tokens.idToken(keepAlive)).rejects.toMatchObject({ step: 'sts' });
  });

  it('logs the step and the status, never a token, the JWT or an address', async () => {
    const { tokens, keepAlive, google, log, time } = await setUp();
    await tokens.idToken(keepAlive);
    time.advance(60 * 60 * 1000);
    google.state.iam = () => new Response('{"token":"leaked"}', { status: 500 });
    await tokens.idToken(keepAlive).catch(() => undefined);

    const logged = log.lines.join('\n');
    expect(log.lines.map((line) => JSON.parse(line) as unknown)).toEqual([
      { level: 'info', message: 'google id token minted', validForSeconds: 3600 },
      { level: 'error', message: 'google id token not minted', step: 'iam', status: 500 },
    ]);
    for (const secret of ['ya29', 'signature-', 'leaked', 'googleapis', 'eyJ', 'BEGIN']) {
      expect(logged).not.toContain(secret);
    }
  });
});

describe("reading an ID token's expiry", () => {
  it('reads exp from the payload, and nothing from what is not a JWT', () => {
    const exp = Date.UTC(2026, 11, 9, 13, 0, 0);
    expect(expiryOf(idTokenExpiringAt(exp, 1))).toBe(exp);
    expect(expiryOf('nope')).toBeNull();
    expect(expiryOf('a.!!!.c')).toBeNull();
    expect(expiryOf(`a.${btoa('{"exp":"soon"}')}.c`)).toBeNull();
  });
});
