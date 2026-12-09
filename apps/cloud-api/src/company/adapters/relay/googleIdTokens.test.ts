import { createServer } from 'node:http';
import type { IncomingMessage, Server, ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import {
  IDENTITY_PATH,
  REFRESH_BEFORE_EXPIRY_SECONDS,
  createGoogleIdTokens,
  expiryOf,
} from './googleIdTokens.js';

// The metadata server, stood in for by a `node:http` server on loopback: Google's own is never
// asked. What the token source asks it, how long it keeps a token, and every way it can fail.

const AUDIENCE = 'https://relay-internal-sprocket.a.run.app';
const NOW = 1_800_000_000;

/** A JWT's shape with `exp` in its payload: a stand-in, signed by nobody. */
const tokenExpiringAt = (exp: number, tag = 'x') =>
  [
    Buffer.from(JSON.stringify({ alg: 'RS256' })).toString('base64url'),
    Buffer.from(JSON.stringify({ aud: AUDIENCE, exp })).toString('base64url'),
    Buffer.from(`sprocket-signature-${tag}`).toString('base64url'),
  ].join('.');

type Asked = { url: string; headers: IncomingMessage['headers'] };
type Answer = (response: ServerResponse) => void;

let server: Server | null = null;
const asked: Asked[] = [];

/** A stand-in on a free port that answers each request with the next of `answers`. */
async function standIn(...answers: Answer[]): Promise<string> {
  asked.length = 0;
  server = createServer((request, response) => {
    asked.push({ url: request.url ?? '', headers: request.headers });
    const answer = answers.shift();
    if (answer) answer(response);
  });
  await new Promise<void>((resolve) => server?.listen(0, '127.0.0.1', resolve));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

const text =
  (status: number, body: string): Answer =>
  (response) => {
    response.writeHead(status, { 'content-type': 'application/text' });
    response.end(body);
  };

afterEach(async () => {
  const closing = server;
  server = null;
  if (closing) {
    closing.closeAllConnections();
    await new Promise<void>((resolve) => closing.close(() => resolve()));
  }
});

function clockAt(seconds: number) {
  const clock = { now: seconds, nowSeconds: () => clock.now };
  return clock;
}

describe("the API's Google ID tokens", () => {
  it('asks the metadata server for a token for the audience, as Google asks to be asked', async () => {
    const token = tokenExpiringAt(NOW + 3600);
    const at = await standIn(text(200, token));
    const tokens = createGoogleIdTokens({
      audience: AUDIENCE,
      clock: clockAt(NOW),
      metadataServer: at,
    });
    expect(await tokens.idToken()).toEqual({ ok: true, token });
    expect(asked).toHaveLength(1);
    const url = new URL(asked[0]?.url ?? '', at);
    expect(url.pathname).toBe(IDENTITY_PATH);
    expect(Object.fromEntries(url.searchParams)).toEqual({ audience: AUDIENCE, format: 'full' });
    expect(asked[0]?.headers['metadata-flavor']).toBe('Google');
    expect(tokens.heldTokens()).toEqual([token]);
  });

  it('keeps a token until five minutes before it expires, then asks again', async () => {
    const first = tokenExpiringAt(NOW + 3600, 'first');
    const second = tokenExpiringAt(NOW + 7200, 'second');
    const at = await standIn(text(200, first), text(200, second));
    const clock = clockAt(NOW);
    const tokens = createGoogleIdTokens({ audience: AUDIENCE, clock, metadataServer: at });
    expect(await tokens.idToken()).toEqual({ ok: true, token: first });
    clock.now = NOW + 3600 - REFRESH_BEFORE_EXPIRY_SECONDS - 1;
    expect(await tokens.idToken()).toEqual({ ok: true, token: first });
    expect(asked).toHaveLength(1);
    clock.now = NOW + 3600 - REFRESH_BEFORE_EXPIRY_SECONDS;
    expect(await tokens.idToken()).toEqual({ ok: true, token: second });
    expect(asked).toHaveLength(2);
  });

  it('shares one fetch between callers who ask at once', async () => {
    const token = tokenExpiringAt(NOW + 3600);
    let release = () => undefined as void;
    const released = new Promise<void>((resolve) => {
      release = resolve;
    });
    // The first ask is answered only once all three callers are waiting.
    const at = await standIn((response) => {
      void released.then(() => text(200, token)(response));
    });
    const tokens = createGoogleIdTokens({
      audience: AUDIENCE,
      clock: clockAt(NOW),
      metadataServer: at,
    });
    const all = Promise.all([tokens.idToken(), tokens.idToken(), tokens.idToken()]);
    await expect.poll(() => asked.length).toBe(1);
    release();
    expect(await all).toEqual([
      { ok: true, token },
      { ok: true, token },
      { ok: true, token },
    ]);
    expect(asked).toHaveLength(1);
  });

  it.each([
    ['a refusal', text(403, 'Forbidden'), /^the metadata server answered 403$/],
    ['what is no JWT', text(200, 'not-a-token'), /what is no ID token/],
    ['a JWT with no expiry', text(200, 'eyJhbGciOiJSUzI1NiJ9.e30.c2lnbmF0dXJl'), /no ID token/],
    ['an expired token', text(200, tokenExpiringAt(NOW - 1)), /a token that has expired/],
    ['an answer past its cap', text(200, 'x'.repeat(20_000)), /more than a token/],
  ])('answers why for %s, keeps nothing and asks again next time', async (_what, first, why) => {
    const token = tokenExpiringAt(NOW + 3600);
    const at = await standIn(first, text(200, token));
    const tokens = createGoogleIdTokens({
      audience: AUDIENCE,
      clock: clockAt(NOW),
      metadataServer: at,
    });
    const failed = await tokens.idToken();
    expect(failed).toEqual({ ok: false, why: expect.stringMatching(why) });
    expect(tokens.heldTokens()).toEqual([]);
    expect(await tokens.idToken()).toEqual({ ok: true, token });
    expect(asked).toHaveLength(2);
  });

  it('answers why when no metadata server answers, with the cause', async () => {
    const at = await standIn(text(200, ''));
    await new Promise<void>((resolve) => server?.close(() => resolve()));
    server = null;
    const tokens = createGoogleIdTokens({
      audience: AUDIENCE,
      clock: clockAt(NOW),
      metadataServer: at,
    });
    const answer = await tokens.idToken();
    expect(answer).toMatchObject({
      ok: false,
      why: expect.stringContaining('works only on Google Cloud'),
    });
    expect(answer.ok ? null : answer.err).toBeInstanceOf(Error);
  });

  it('reads a JWT payload’s exp, and nothing that is no JWT', () => {
    expect(expiryOf(tokenExpiringAt(NOW))).toBe(NOW);
    expect(expiryOf('a.b')).toBeNull();
    expect(expiryOf('a.b.c.d')).toBeNull();
    expect(expiryOf(`a.${Buffer.from('"exp"').toString('base64url')}.c`)).toBeNull();
    expect(expiryOf(`a.${Buffer.from('{"exp":"soon"}').toString('base64url')}.c`)).toBeNull();
    expect(expiryOf(`a.${Buffer.from('{not json').toString('base64url')}.c`)).toBeNull();
  });
});
