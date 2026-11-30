import { generateKeyPairSync } from 'node:crypto';
import { PASS_TYPE, passClaims } from '@consola/runner-protocol';
import { CompactSign } from 'jose';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { makePassKeys, signGrant, signLinkGrant, signPass } from '../testing/passes.js';
import { createAddressTags, GATEWAY_ADDRESS_INFO } from './address/addressTags.js';
import { createAppDocuments, createSandboxLinks, createSessionApi } from './api/sessionApi.js';
import { createLinkCookies, LINK_COOKIE_INFO } from './cookie/linkCookies.js';
import {
  createGrantVerifier,
  createLinkGrantVerifier,
  createPassVerifier,
  PassKeyInvalid,
} from './pass/passVerifier.js';

const SECRET = 'sprocket-gateway-secret-0123456789abcdef';

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('the pass verifier', () => {
  it('takes a pass the API signed, and nothing else', async () => {
    const keys = makePassKeys();
    const verifier = await createPassVerifier(keys.publicJwk);
    const pass = await signPass(keys, { sessionId: 's-1', issuedAt: 1000 });
    expect(await verifier.verify(pass)).toMatchObject({ sid: 's-1', sub: 'person-1', iat: 1000 });
    expect(await verifier.verify(await signPass(makePassKeys(), { sessionId: 's-1' }))).toBeNull();
    expect(
      await verifier.verify(await signPass(keys, { sessionId: 's-1', typ: 'JWT' })),
    ).toBeNull();
    expect(await verifier.verify('a.b.c')).toBeNull();
    expect(await verifier.verify('')).toBeNull();
    // An unsigned token, `none`, never checks.
    const claims = passClaims({
      personId: 'p',
      workspaceId: 'w',
      sessionId: 's-1',
      issuedAt: 1000,
      lifetimeSeconds: 60,
    });
    const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');
    const unsigned = `${encode({ alg: 'none', typ: PASS_TYPE })}.${encode(claims)}.`;
    expect(await verifier.verify(unsigned)).toBeNull();
    // Nor one signed with HMAC under the public key's bytes.
    const hmac = await new CompactSign(new TextEncoder().encode(JSON.stringify(claims)))
      .setProtectedHeader({ alg: 'HS256', typ: PASS_TYPE })
      .sign(new TextEncoder().encode(String(keys.publicJwk.x)));
    expect(await verifier.verify(hmac)).toBeNull();
  });

  it('takes a grant for an app document the API signed, never a pass, and a grant is no pass', async () => {
    const keys = makePassKeys();
    const grants = await createGrantVerifier(keys.publicJwk);
    const passes = await createPassVerifier(keys.publicJwk);
    const grant = await signGrant(keys, { sessionId: 's-1', attachmentId: 'a-1', issuedAt: 1000 });
    expect(await grants.verify(grant)).toMatchObject({
      sid: 's-1',
      att: 'a-1',
      sub: 'person-1',
      iat: 1000,
      exp: 1060,
    });
    expect(await passes.verify(grant)).toBeNull();
    expect(await grants.verify(await signPass(keys, { sessionId: 's-1' }))).toBeNull();
    // Another key, another `typ`, and a grant's claims under a pass's `typ`.
    expect(
      await grants.verify(
        await signGrant(makePassKeys(), { sessionId: 's-1', attachmentId: 'a-1' }),
      ),
    ).toBeNull();
    expect(
      await grants.verify(
        await signGrant(keys, { sessionId: 's-1', attachmentId: 'a-1', typ: PASS_TYPE }),
      ),
    ).toBeNull();
    expect(await grants.verify('a.b.c')).toBeNull();
    await expect(
      createGrantVerifier(generateKeyPairSync('ed25519').privateKey.export({ format: 'jwk' })),
    ).rejects.toBeInstanceOf(PassKeyInvalid);
  });

  it('refuses a key with a private part, or of another kind, naming no key', async () => {
    const privateJwk = generateKeyPairSync('ed25519').privateKey.export({ format: 'jwk' });
    const x25519 = generateKeyPairSync('x25519').publicKey.export({ format: 'jwk' });
    for (const key of [privateJwk, x25519, { kty: 'OKP', crv: 'Ed25519' }, {}]) {
      const refusal = await createPassVerifier(key as Record<string, unknown>).catch(
        (error: unknown) => error,
      );
      expect(refusal).toBeInstanceOf(PassKeyInvalid);
      expect(String((refusal as Error).message)).not.toContain(
        String((key as { x?: string }).x ?? 'none'),
      );
    }
  });
});

describe('the address tags', () => {
  it('check a tag made as the API makes it, and nothing else, in WebCrypto', async () => {
    const { createHmac, hkdfSync } = await import('node:crypto');
    const tagOf = (secret: string, sessionId: string) =>
      createHmac(
        'sha256',
        Buffer.from(hkdfSync('sha256', secret, Buffer.alloc(0), GATEWAY_ADDRESS_INFO, 32)),
      )
        .update(sessionId)
        .digest('hex')
        .slice(0, 20);
    const tags = await createAddressTags(SECRET);
    expect(await tags.verify('s-1', tagOf(SECRET, 's-1'))).toBe(true);
    expect(await tags.verify('s-2', tagOf(SECRET, 's-1'))).toBe(false);
    expect(await tags.verify('s-1', tagOf('another-secret-sprocket-0123456789abcdef', 's-1'))).toBe(
      false,
    );
    expect(await tags.verify('s-1', '')).toBe(false);
  });
});

describe('the API client', () => {
  /** `fetch` answering `answer` for every call, each call recorded. */
  function stubFetch(answer: () => Response | Promise<Response>) {
    const calls: Request[] = [];
    vi.stubGlobal('fetch', async (input: URL, init: RequestInit) => {
      calls.push(new Request(input, init));
      return answer();
    });
    return calls;
  }
  const api = () => createSessionApi({ apiUrl: 'http://127.0.0.1:3100', secret: SECRET });
  const json = (status: number, value: unknown) =>
    new Response(JSON.stringify(value), {
      status,
      headers: { 'content-type': 'application/json' },
    });

  it('asks for a route with its secret, and reads it as a host’s', async () => {
    const calls = stubFetch(() =>
      json(200, {
        hostUrl: 'https://7420-sbx.e2b.app',
        headers: { 'e2b-traffic-access-token': 't' },
      }),
    );
    expect(await api().route('s/1')).toEqual({
      kind: 'route',
      route: { hostUrl: 'https://7420-sbx.e2b.app', headers: { 'e2b-traffic-access-token': 't' } },
    });
    expect(calls[0]?.url).toBe('http://127.0.0.1:3100/api/gateway/sessions/s%2F1/route');
    expect(calls[0]?.headers.get('authorization')).toBe(`Bearer ${SECRET}`);
    expect(calls[0]?.redirect).toBe('error');
  });

  it.each([
    ['a 404', () => json(404, { error: 'not_found' }), 'unknown'],
    ['a 401', () => json(401, { error: 'gateway_refused' }), 'unavailable'],
    ['a 503', () => json(503, { error: 'unavailable' }), 'unavailable'],
    ['no answer', () => Promise.reject(new TypeError('fetch failed')), 'unavailable'],
    [
      'an address that is no host’s',
      () => json(200, { hostUrl: 'http://10.0.0.7', headers: {} }),
      'unavailable',
    ],
    [
      'headers no host has',
      () => json(200, { hostUrl: 'https://h.e2b.app', headers: { host: 'x' } }),
      'unavailable',
    ],
    ['no JSON', () => new Response('<html>', { status: 200 }), 'unavailable'],
  ])('reads %s as %s', async (_what, answer, kind) => {
    stubFetch(answer);
    expect(await api().route('s-1')).toEqual({ kind });
  });

  describe("an ended session's saved app document", () => {
    const HTML = '<!doctype html><p>Sprocket’s catalog</p>';
    const entry = async (text = HTML) => ({
      attachmentId: 's-1-html-1',
      sha256: Array.from(
        new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text))),
        (byte) => byte.toString(16).padStart(2, '0'),
      ).join(''),
      bytes: new TextEncoder().encode(text).byteLength,
      csp: { connectDomains: ['https://catalog-portal.sprocket.test'] },
    });
    const documents = () => createAppDocuments({ apiUrl: 'http://127.0.0.1:3100', secret: SECRET });

    it('is asked for with its secret, and handed on only once its bytes are its entry’s', async () => {
      const kept = await entry();
      const calls = stubFetch(() => json(200, { ...kept, text: HTML }));
      expect(await documents().appDocument('s-1', 's-1-html-1', 'person-1')).toEqual({
        kind: 'document',
        document: { entry: kept, html: HTML },
      });
      expect(calls[0]?.url).toBe(
        'http://127.0.0.1:3100/api/gateway/sessions/s-1/app-documents/s-1-html-1?personId=person-1',
      );
      expect(calls[0]?.headers.get('authorization')).toBe(`Bearer ${SECRET}`);
      expect(calls[0]?.redirect).toBe('error');
    });

    it('hands on a document that starts with a byte order mark, its hash checked with it', async () => {
      // t3 keeps a document's leading U+FEFF; the hash covers it, so nothing on the way drops it.
      const marked = `\uFEFF${HTML}`;
      const kept = await entry(marked);
      stubFetch(() => json(200, { ...kept, text: marked }));
      expect(await documents().appDocument('s-1', 's-1-html-1', 'person-1')).toEqual({
        kind: 'document',
        document: { entry: kept, html: marked },
      });
    });

    it('refuses a document that is not the one its entry names, and never hands it on', async () => {
      const kept = await entry();
      for (const [answer, reason] of [
        [{ ...kept, text: HTML.replace('Sprocket', 'Sprockex') }, 'SHA-256'],
        [{ ...kept, text: `${HTML} ` }, 'long'],
        [{ ...kept, attachmentId: 's-1-html-2', text: HTML }, 'another attachment'],
        [{ ...kept, sha256: 'not-a-digest', text: HTML }, 'its entry'],
      ] as const) {
        stubFetch(() => json(200, answer));
        const read = await documents().appDocument('s-1', 's-1-html-1', 'person-1');
        expect(read.kind).toBe('refused');
        expect(read.kind === 'refused' ? read.reason : '').toContain(reason);
        expect(JSON.stringify(read)).not.toContain('catalog');
      }
    });

    it.each([
      ['a 404', () => json(404, { error: 'not_found' }), 'unknown'],
      ['a 401', () => json(401, { error: 'gateway_refused' }), 'unavailable'],
      ['no answer', () => Promise.reject(new TypeError('fetch failed')), 'unavailable'],
      ['no text', () => json(200, { attachmentId: 's-1-html-1' }), 'unavailable'],
      ['no JSON', () => new Response('<html>', { status: 200 }), 'unavailable'],
    ])('reads %s as %s', async (_what, answer, kind) => {
      stubFetch(answer);
      expect(await documents().appDocument('s-1', 's-1-html-1', 'person-1')).toEqual({ kind });
    });
  });

  it('checks sockets in one call, and rejects an answer it cannot read', async () => {
    const calls = stubFetch(() =>
      json(200, { sockets: [{ sessionId: 's-1', personId: 'p-1', keep: false }] }),
    );
    expect(await api().checkSockets([{ sessionId: 's-1', personId: 'p-1' }])).toEqual([
      { sessionId: 's-1', personId: 'p-1', keep: false },
    ]);
    expect(await calls[0]?.json()).toEqual({ sockets: [{ sessionId: 's-1', personId: 'p-1' }] });
    stubFetch(() => json(200, { sockets: [{ sessionId: 's-1', keep: 'no' }] }));
    await expect(api().checkSockets([])).rejects.toThrow();
    stubFetch(() => json(503, { error: 'unavailable' }));
    await expect(api().checkSockets([])).rejects.toThrow();
  });

  describe("a sandbox link's route", () => {
    const links = () => createSandboxLinks({ apiUrl: 'http://127.0.0.1:3100', secret: SECRET });

    it('is asked for the person, with its secret, and read as a sandbox port’s', async () => {
      const calls = stubFetch(() =>
        json(200, {
          url: 'https://5173-sbx.e2b.app',
          headers: { 'e2b-traffic-access-token': 't' },
        }),
      );
      expect(await links().route('s-1', 5173, 'person 1')).toEqual({
        kind: 'link',
        route: { url: 'https://5173-sbx.e2b.app', headers: { 'e2b-traffic-access-token': 't' } },
      });
      expect(calls[0]?.url).toBe(
        'http://127.0.0.1:3100/api/gateway/sessions/s-1/links/5173?personId=person%201',
      );
      expect(calls[0]?.headers.get('authorization')).toBe(`Bearer ${SECRET}`);
      expect(calls[0]?.redirect).toBe('error');
    });

    it.each([
      ['a 404', () => json(404, { error: 'not_found' }), 'refused'],
      ['a 401', () => json(401, { error: 'gateway_refused' }), 'unavailable'],
      ['a 503', () => json(503, { error: 'unavailable' }), 'unavailable'],
      ['no answer', () => Promise.reject(new TypeError('fetch failed')), 'unavailable'],
      [
        'an address that is no origin',
        () => json(200, { url: 'https://h/x', headers: {} }),
        'unavailable',
      ],
      [
        'headers a browser sets',
        () => json(200, { url: 'https://h.e2b.app', headers: { cookie: 'x' } }),
        'unavailable',
      ],
    ])('reads %s as %s', async (_what, answer, kind) => {
      stubFetch(answer);
      expect(await links().route('s-1', 5173, 'person-1')).toEqual({ kind });
    });
  });
});

describe("a link's grant verifier", () => {
  it('takes a link grant the API signed, never a pass or an app document grant', async () => {
    const keys = makePassKeys();
    const verifier = await createLinkGrantVerifier(keys.publicJwk);
    const grant = await signLinkGrant(keys, { sessionId: 's-1', port: 5173, issuedAt: 1000 });
    expect(await verifier.verify(grant)).toMatchObject({ sid: 's-1', port: 5173, sub: 'person-1' });
    expect(await verifier.verify(await signPass(keys, { sessionId: 's-1' }))).toBeNull();
    expect(
      await verifier.verify(await signGrant(keys, { sessionId: 's-1', attachmentId: 'a' })),
    ).toBeNull();
    expect(
      await verifier.verify(await signLinkGrant(makePassKeys(), { sessionId: 's-1', port: 1 })),
    ).toBeNull();
    expect(
      await verifier.verify(await signLinkGrant(keys, { sessionId: 's-1', port: 1, typ: 'JWT' })),
    ).toBeNull();
    // A link's grant is no pass, and no app document's grant.
    expect(await (await createPassVerifier(keys.publicJwk)).verify(grant)).toBeNull();
    expect(await (await createGrantVerifier(keys.publicJwk)).verify(grant)).toBeNull();
  });
});

describe("a link's cookie", () => {
  const claims = { sid: 's-1', port: 5173, sub: 'person-1', exp: 1_800_000_000 };

  it('is read back only as the gateway made it, under a key of its own', async () => {
    const cookies = await createLinkCookies(SECRET);
    const value = await cookies.make(claims);
    expect(value).toMatch(/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/);
    expect(await cookies.read(value)).toEqual(claims);
    // Another gateway secret makes another key.
    expect(await (await createLinkCookies(`${SECRET}-other`)).read(value)).toBeNull();
    // Its MAC is HKDF's key over the first part, as the module says.
    const [payload = '', mac = ''] = value.split('.');
    const material = await crypto.subtle.importKey(
      'raw',
      new TextEncoder().encode(SECRET),
      'HKDF',
      false,
      ['deriveBits'],
    );
    const bits = await crypto.subtle.deriveBits(
      {
        name: 'HKDF',
        hash: 'SHA-256',
        salt: new Uint8Array(),
        info: new TextEncoder().encode(LINK_COOKIE_INFO),
      },
      material,
      256,
    );
    const key = await crypto.subtle.importKey(
      'raw',
      bits,
      { name: 'HMAC', hash: 'SHA-256' },
      false,
      ['sign'],
    );
    const expected = Buffer.from(
      await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(payload)),
    ).toString('base64url');
    expect(mac).toBe(expected);
    // Its address tags' key is another.
    expect(LINK_COOKIE_INFO).not.toBe(GATEWAY_ADDRESS_INFO);
  });

  it('refuses a changed, forged or malformed value', async () => {
    const cookies = await createLinkCookies(SECRET);
    const value = await cookies.make(claims);
    const [payload = '', mac = ''] = value.split('.');
    const other = Buffer.from(JSON.stringify({ ...claims, sub: 'person-2' })).toString('base64url');
    expect(await cookies.read(`${other}.${mac}`)).toBeNull();
    expect(await cookies.read(`${payload}.${mac.slice(1)}`)).toBeNull();
    expect(await cookies.read(payload)).toBeNull();
    expect(await cookies.read(`${value}.x`)).toBeNull();
    expect(await cookies.read('')).toBeNull();
    expect(await cookies.read(`${'a'.repeat(2000)}.b`)).toBeNull();
    // Signed, but no claims the rules read.
    const junk = Buffer.from(JSON.stringify({ sid: 's-1' })).toString('base64url');
    const forged = await createLinkCookies(SECRET);
    expect(await forged.read(`${junk}.${mac}`)).toBeNull();
  });
});
