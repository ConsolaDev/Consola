import {
  APP_DOCUMENT_GRANT_TYPE,
  appDocumentGrantClaims,
  PASS_TYPE,
  SANDBOX_LINK_GRANT_TYPE,
  sandboxLinkGrantClaims,
} from '@consola/runner-protocol';
import { describe, expect, it } from 'vitest';
import {
  CLEAR_LINK_COOKIE,
  fromLink,
  grantPage,
  judgeLinkCookie,
  judgeLinkGrant,
  keptSetCookies,
  LINK_COOKIE,
  LINK_COOKIE_SECONDS,
  LINK_COOKIE_TRIES,
  linkCookieClaims,
  linkCookieValues,
  linkLocation,
  mayReachLink,
  readLinkCookieClaims,
  readLinkGrant,
  sandboxLinkOfHost,
  setLinkCookie,
  towardLink,
  withoutGrant,
  withoutLinkCookie,
} from './sandboxLinks.js';
import { hostSuffixOf } from './sessionHost.js';

const SESSION = '0b6d2c1e-9d7a-4c55-8f3e-2a1b0c9d8e7f';
const OTHER = '7c1f0a52-3b8e-4d61-9a2f-5e4c3b2a1d0f';
const PORT = 5173;
const LINK = { sessionId: SESSION, port: PORT };
const NOW = 1_800_000_000;
const SANDBOX = 'https://5173-sbx.e2b.app';

/** What the edge (Cloudflare) and Cloud Run add to a request, with what a proxy says of the client. */
const EDGE_ADDED = {
  'cf-connecting-ip': '203.0.113.7',
  'cf-ipcountry': 'SE',
  'cf-ray': '8f1c2d3e4f5a6b7c-ARN',
  'cf-visitor': '{"scheme":"https"}',
  'cdn-loop': 'cloudflare; loops=1',
  'x-serverless-authorization': 'Bearer eyJhbGciOiJSUzI1NiJ9.eyJzdWIiOiJlZGdlIn0',
  'x-cloud-trace-context': '105445aa7843bc8bf206b12000100000/1;o=1',
  forwarded: 'for=203.0.113.7;proto=https',
  'x-forwarded-for': '203.0.113.7',
  'x-forwarded-proto': 'https',
  'x-real-ip': '203.0.113.7',
};

describe("a link's address", () => {
  it('reads the links template with its own placeholder', () => {
    expect(hostSuffixOf('http://{link}.links.localhost:3200', '{link}')).toBe('.links.localhost');
    expect(hostSuffixOf('http://{session}.links.localhost:3200', '{link}')).toBeNull();
  });

  it('names a session and a port by its host, and nothing else', () => {
    expect(sandboxLinkOfHost(`${SESSION}-5173.links.localhost`, '.links.localhost')).toEqual(LINK);
    expect(sandboxLinkOfHost(`${SESSION}-5173.apps.localhost`, '.links.localhost')).toBeNull();
    expect(sandboxLinkOfHost(`${SESSION}.links.localhost`, '.links.localhost')).toBeNull();
    expect(sandboxLinkOfHost(`a.${SESSION}-5173.links.localhost`, '.links.localhost')).toBeNull();
    expect(sandboxLinkOfHost(`${SESSION}-05173.links.localhost`, '.links.localhost')).toBeNull();
  });

  it("sends a visit with no cookie to the web app's page for the link", () => {
    expect(grantPage('http://localhost:5175', LINK)).toBe(
      `http://localhost:5175/#/links/${SESSION}/5173`,
    );
  });

  it('sends a first visit to the same place without its grant, never to another host', () => {
    expect(withoutGrant(new URL(`http://h.links.localhost/a/b?x=1&consola_link_grant=g&y=2`))).toBe(
      '/a/b?x=1&y=2',
    );
    expect(withoutGrant(new URL('http://h.links.localhost/?consola_link_grant=g'))).toBe('/');
    // A path that starts with `//` (or `/\`) would name another host as a Location.
    expect(
      withoutGrant(new URL('http://h.links.localhost//evil.test/x?consola_link_grant=g')),
    ).toBe('/evil.test/x');
    expect(
      withoutGrant(new URL(String.raw`http://h.links.localhost/\evil.test?consola_link_grant=g`)),
    ).toBe('/evil.test');
  });
});

describe("a link's grant", () => {
  const claims = sandboxLinkGrantClaims({
    personId: 'person-1',
    sessionId: SESSION,
    port: 5173,
    issuedAt: NOW,
    lifetimeSeconds: 60,
  });

  it('is read only under its own type, never a pass or an app document grant', () => {
    expect(readLinkGrant(SANDBOX_LINK_GRANT_TYPE, claims)).toEqual(claims);
    expect(readLinkGrant(PASS_TYPE, claims)).toBeNull();
    expect(readLinkGrant(APP_DOCUMENT_GRANT_TYPE, claims)).toBeNull();
    const document = appDocumentGrantClaims({
      personId: 'person-1',
      sessionId: SESSION,
      attachmentId: 'att-1',
      issuedAt: NOW,
      lifetimeSeconds: 60,
    });
    expect(readLinkGrant(SANDBOX_LINK_GRANT_TYPE, document)).toBeNull();
  });

  it('opens its own link, in its time, and no other', () => {
    expect(judgeLinkGrant(claims, LINK, NOW + 1)).toEqual({ ok: true });
    expect(judgeLinkGrant(claims, { ...LINK, sessionId: 'other' }, NOW)).toEqual({
      ok: false,
      reason: 'wrong-session',
    });
    expect(judgeLinkGrant(claims, { ...LINK, port: 3000 }, NOW)).toEqual({
      ok: false,
      reason: 'wrong-port',
    });
    expect(judgeLinkGrant(claims, LINK, NOW + 60)).toEqual({ ok: false, reason: 'expired' });
    expect(judgeLinkGrant(claims, LINK, NOW - 120)).toEqual({
      ok: false,
      reason: 'not-yet-valid',
    });
  });
});

describe("the gateway's cookie", () => {
  it('names the link, the person and an hour', () => {
    const claims = linkCookieClaims(LINK, 'person-1', NOW);
    expect(claims).toEqual({ sid: SESSION, port: 5173, sub: 'person-1', exp: NOW + 3600 });
    expect(LINK_COOKIE_SECONDS).toBe(3600);
    expect(readLinkCookieClaims(JSON.parse(JSON.stringify(claims)))).toEqual(claims);
    expect(judgeLinkCookie(claims, LINK, NOW)).toBe(true);
    expect(judgeLinkCookie(claims, { ...LINK, port: 3000 }, NOW)).toBe(false);
    expect(judgeLinkCookie(claims, { ...LINK, sessionId: 'other' }, NOW)).toBe(false);
    expect(judgeLinkCookie(claims, LINK, NOW + 3600)).toBe(false);
  });

  it.each([
    ['not an object', 'x'],
    ['an extra field', { sid: SESSION, port: 1, sub: 'p', exp: 1, aud: 'x' }],
    ['no person', { sid: SESSION, port: 1, sub: '', exp: 1 }],
    ['port 0', { sid: SESSION, port: 0, sub: 'p', exp: 1 }],
    ['a time as text', { sid: SESSION, port: 1, sub: 'p', exp: '1' }],
  ])('reads no claims from %s', (_name, value) => {
    expect(readLinkCookieClaims(value)).toBeNull();
  });

  it('is HttpOnly, Secure, Lax and the host’s alone', () => {
    expect(setLinkCookie('v.m')).toBe(
      `${LINK_COOKIE}=v.m; Path=/; Max-Age=3600; HttpOnly; Secure; SameSite=Lax`,
    );
    expect(LINK_COOKIE.startsWith('__Host-')).toBe(true);
    expect(CLEAR_LINK_COOKIE).toMatch(/Max-Age=0/);
  });

  it('is read by its exact name, a few at most, and never sent on to the sandbox', () => {
    expect(linkCookieValues(`a=1; ${LINK_COOKIE}=v.m; b=2`)).toEqual(['v.m']);
    expect(linkCookieValues(`__host-consola-link=x; a=1`)).toEqual([]);
    expect(linkCookieValues(null)).toEqual([]);
    const many = Array.from({ length: 10 }, (_, at) => `${LINK_COOKIE}=v${at}`).join('; ');
    expect(linkCookieValues(many)).toHaveLength(LINK_COOKIE_TRIES);
    expect(withoutLinkCookie(`a=1; ${LINK_COOKIE}=v.m; b=2`)).toBe('a=1; b=2');
    expect(withoutLinkCookie(`__HOST-CONSOLA-LINK=v`)).toBeNull();
    expect(withoutLinkCookie(null)).toBeNull();
  });
});

describe("what crosses a link's way", () => {
  it('takes the gateway’s cookie and the hop’s headers out, and adds the sandbox’s', () => {
    const incoming = new Headers({
      cookie: `theme=dark; ${LINK_COOKIE}=v.m`,
      host: `${SESSION}-5173.links.localhost`,
      'x-forwarded-for': '203.0.113.9',
      connection: 'keep-alive, x-hop',
      'x-hop': '1',
      'accept-encoding': 'gzip',
      accept: 'text/html',
      authorization: 'Basic cGFnZTpvd24=',
    });
    const toward = towardLink(incoming, { 'e2b-traffic-access-token': 'tok-sprocket' });
    expect(Object.fromEntries(toward)).toEqual({
      accept: 'text/html',
      authorization: 'Basic cGFnZTpvd24=',
      cookie: 'theme=dark',
      'e2b-traffic-access-token': 'tok-sprocket',
      'accept-encoding': 'identity',
    });
  });

  it('carries nothing the edge or Cloud Run added, nor what a proxy says of the client', () => {
    const incoming = new Headers({ accept: 'text/html', ...EDGE_ADDED });
    expect(Object.fromEntries(towardLink(incoming, {}))).toEqual({
      accept: 'text/html',
      'accept-encoding': 'identity',
    });
  });

  it("keeps the page's own cookies, never the gateway's or one for every link's host", () => {
    expect(
      keptSetCookies([
        'preview=1; Path=/',
        `${LINK_COOKIE}=forged; Path=/; Secure`,
        '__HOST-Consola-Link=forged',
        'everywhere=1; Domain=links.localhost; Path=/',
        'also=1; Path=/;  domain =.localhost',
        // No name: sent back as `__Host-consola-link=x`, which reads as the gateway's.
        `=${LINK_COOKIE}=x; Path=/`,
        ' =nameless',
      ]),
    ).toEqual(['preview=1; Path=/']);
  });

  describe('mayReachLink', () => {
    const link = { sessionId: SESSION, port: PORT };
    const suffix = '.links.localhost';
    const from = (headers: Record<string, string>, method = 'GET') =>
      mayReachLink(method, new Headers(headers), link, suffix);

    it('lets the link’s own page, no page, and a browser that sends no fetch metadata through', () => {
      expect(from({})).toBe(true);
      expect(from({ 'sec-fetch-site': 'same-origin' }, 'POST')).toBe(true);
      expect(from({ 'sec-fetch-site': 'none' })).toBe(true);
    });

    it('lets a visit through from anywhere, but only a GET or HEAD one of the window itself', () => {
      expect(from({ 'sec-fetch-site': 'cross-site', 'sec-fetch-mode': 'navigate' })).toBe(true);
      expect(
        from({
          'sec-fetch-site': 'cross-site',
          'sec-fetch-mode': 'navigate',
          'sec-fetch-dest': 'document',
        }),
      ).toBe(true);
      expect(from({ 'sec-fetch-site': 'same-site', 'sec-fetch-mode': 'navigate' }, 'HEAD')).toBe(
        true,
      );
      expect(from({ 'sec-fetch-site': 'same-site', 'sec-fetch-mode': 'navigate' }, 'POST')).toBe(
        false,
      );
      // Another session's page framing the link: a navigation, but of a frame.
      const another = `http://${OTHER}-${PORT}.links.localhost:3200`;
      for (const dest of ['iframe', 'frame', 'embed', 'object']) {
        const framed = {
          'sec-fetch-site': 'same-site',
          'sec-fetch-mode': 'navigate',
          'sec-fetch-dest': dest,
        };
        expect(from(framed), dest).toBe(false);
        expect(from({ ...framed, referer: `${another}/` }), dest).toBe(false);
      }
      // The same session's page on another port may frame it.
      expect(
        from({
          'sec-fetch-site': 'same-site',
          'sec-fetch-mode': 'navigate',
          'sec-fetch-dest': 'iframe',
          referer: `http://${SESSION}-3000.links.localhost:3200/`,
        }),
      ).toBe(true);
    });

    it('lets a page of the same session through, by `Origin`, or by `Referer` without one', () => {
      const sameSession = `http://${SESSION}-3000.links.localhost:3200`;
      expect(from({ 'sec-fetch-site': 'same-site', origin: sameSession }, 'POST')).toBe(true);
      expect(from({ 'sec-fetch-site': 'same-site', referer: `${sameSession}/a?b` })).toBe(true);
    });

    it('refuses everything else: another session’s page, another site, a hidden sender', () => {
      const another = `http://${OTHER}-${PORT}.links.localhost:3200`;
      const refused: Array<Record<string, string>> = [
        { 'sec-fetch-site': 'same-site', origin: another },
        { 'sec-fetch-site': 'same-site', referer: `${another}/` },
        // An `Origin` is read before a `Referer`, which could say otherwise.
        {
          'sec-fetch-site': 'same-site',
          origin: another,
          referer: `http://${SESSION}-1.links.localhost/`,
        },
        { 'sec-fetch-site': 'same-site', origin: 'null' },
        { 'sec-fetch-site': 'same-site' },
        { 'sec-fetch-site': 'cross-site', origin: 'http://localhost:5175' },
        { 'sec-fetch-site': 'same-site', origin: 'http://links.localhost' },
        { 'sec-fetch-site': 'same-site', origin: `file://${SESSION}-1.links.localhost` },
        { 'sec-fetch-site': 'same-site', origin: 'not a url' },
      ];
      for (const headers of refused) {
        expect(from(headers, 'POST'), JSON.stringify(headers)).toBe(false);
      }
    });
  });

  it("puts a redirect to the sandbox's own address on the link's, and leaves others", () => {
    expect(linkLocation(`${SANDBOX}/login?next=/`, SANDBOX)).toBe('/login?next=/');
    expect(linkLocation(`${SANDBOX}//evil.test`, SANDBOX)).toBe('/evil.test');
    expect(linkLocation('https://accounts.sprocket.test/', SANDBOX)).toBe(
      'https://accounts.sprocket.test/',
    );
    expect(linkLocation('/relative', SANDBOX)).toBe('/relative');
  });

  it("brings back the page's headers, without the provider's or the server's", () => {
    const answer = new Headers();
    answer.append('content-type', 'text/html');
    answer.append('server', 'vite');
    answer.append('e2b-sandbox-id', 'sbx');
    answer.append('x-e2b-port', '5173');
    answer.append('location', `${SANDBOX}/landed`);
    answer.append('set-cookie', 'preview=1; Path=/');
    answer.append('set-cookie', `${LINK_COOKIE}=forged`);
    const back = fromLink(answer, SANDBOX);
    expect(back.get('content-type')).toBe('text/html');
    expect(back.get('location')).toBe('/landed');
    expect(back.has('server')).toBe(false);
    expect(back.has('e2b-sandbox-id')).toBe(false);
    expect(back.has('x-e2b-port')).toBe(false);
    expect(back.getSetCookie()).toEqual(['preview=1; Path=/']);
  });
});
